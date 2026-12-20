import { Agent, CLIENT_VERSION, normalizeToken } from '../../../../xyzw-proto.js';
import ANSWER_BANK from '../../../../answer.json' with { type: 'json' };
import { accountIdentity } from '../../../../../account-identity.js';
import { STANDALONE_MOBILE } from '../../lib/buildMode.js';
import { refreshAccountTokenFromBin } from '../../lib/tokens.js';
import {
  BATTLE_PASS_CLAIM_LIMIT,
  DEFAULT_ACTIVITY_REGISTRY,
  clubPurchaseAllowed,
  discoverClubGoods,
  discoverActivities,
  freeBattlePasses,
  isActiveBattlePass,
  isBattlePassNoRewardError,
  isBattlePassSoftNoRewardError,
  readDailyBossState,
  scanFreeGoods,
  verifyBattlePassClaims,
  verifyFreeClaims,
} from '../../shared/activity-registry.js';
import {
  attachPageTransport,
  createPageProtocolMonitor,
  pageTransport,
} from './transport.js';
import { loadAutomationSettings } from './automationSettings.js';
import { clearCheckpoint, hashedCheckpointKey, readCheckpoint, writeCheckpoint } from '../../shared/checkpoint.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ACCOUNT_LOCK_TTL_MS = 5 * 60 * 1000;
const ACCOUNT_LOCK_RENEW_MS = 60 * 1000;
const DEFAULT_CHECKPOINT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export class TaskCancelledError extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'TaskCancelledError';
    this.cancelled = true;
  }
}

export class StudyAnswerNeedsReviewError extends Error {
  constructor(questions = []) {
    super(`有 ${questions.length} 道题未匹配题库，已在提交答案前暂停，请先补录答案`);
    this.name = 'StudyAnswerNeedsReviewError';
    this.needsAnswerReview = true;
    this.safetyStop = true;
    this.questions = questions;
  }
}

function taskOptions(value, defaults = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...defaults, ...value };
  return { ...defaults, limit: value ?? defaults.limit };
}

function checkpointNow(options) {
  const value = Number(options?.now?.());
  return Number.isFinite(value) ? value : Date.now();
}

function throwIfCancelled(options) {
  if (options?.signal?.aborted) throw new TaskCancelledError();
}

async function waitForTaskControl(options) {
  throwIfCancelled(options);
  if (typeof options?.isPaused !== 'function') return;
  let reported = false;
  while (options.isPaused()) {
    if (!reported) {
      options.onPaused?.();
      reported = true;
    }
    await sleep(200);
    throwIfCancelled(options);
  }
  if (reported) options.onResumed?.();
}

async function openTaskCheckpoint(agent, task, options = {}) {
  const key = options.checkpoint === false
    ? ''
    : await hashedCheckpointKey(task, agent?._xyzwCheckpointIdentity);
  return {
    key,
    task,
    storageOverride: options.checkpointStorage ?? agent?._xyzwCheckpointStorage,
    now: options.now,
    maxAgeMs: Math.max(60_000, Number(options.checkpointMaxAgeMs) || DEFAULT_CHECKPOINT_MAX_AGE_MS),
  };
}

function readTaskCheckpoint(checkpoint) {
  if (!checkpoint?.key) return null;
  const saved = readCheckpoint(checkpoint.key, { storageOverride: checkpoint.storageOverride });
  if (!saved || saved.task !== checkpoint.task || saved.status !== 'active') return null;
  const now = checkpointNow(checkpoint);
  const lastConfirmedAt = Number(saved.lastConfirmedAt || 0);
  if (!lastConfirmedAt || now - lastConfirmedAt > checkpoint.maxAgeMs) {
    clearCheckpoint(checkpoint.key, { storageOverride: checkpoint.storageOverride });
    return null;
  }
  return saved;
}

function saveTaskCheckpoint(checkpoint, value) {
  if (!checkpoint?.key) return false;
  return writeCheckpoint(checkpoint.key, {
    task: checkpoint.task,
    status: 'active',
    ...value,
    lastConfirmedAt: checkpointNow(checkpoint),
  }, { storageOverride: checkpoint.storageOverride, now: () => checkpointNow(checkpoint) });
}

function clearTaskCheckpoint(checkpoint) {
  if (!checkpoint?.key) return false;
  return clearCheckpoint(checkpoint.key, { storageOverride: checkpoint.storageOverride });
}

function checkpointShouldSurvive(error, agent) {
  if (error?.cancelled) return false;
  return Boolean(error?.checkpointPreserve || error?.safetyStop || error?.reconnectRecommended || isConnectionFailure(error, agent));
}

export class AccountSafetyStopError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AccountSafetyStopError';
    this.safetyStop = true;
  }
}

export class TaskConnectionRecovery extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'TaskConnectionRecovery';
    Object.assign(this, details);
    this.reconnectRecommended = true;
  }
}

export function isConnectionFailure(error, agent = null) {
  if (error?.reconnectRecommended) return true;
  if (error?.safetyStop || error?.connectionBusy) return false;
  if (agent && agent.connected === false) return true;
  const text = typeof error === 'string'
    ? error
    : String(error?.message || error?.error || '');
  return /WebSocket\s*(?:未连接|连接错误|连接超时|被关闭)|连接已关闭|请求超时|WS\s*断开|网络不通|主动关闭|socket\s*(?:closed|is not open)|ECONN(?:RESET|REFUSED|ABORTED)/i.test(text);
}

function lockOwner() {
  const uuid = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `console:${uuid}`;
}

async function accountLockRequest(action, body) {
  let response;
  try {
    response = await fetch(`/api/account-lock/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AccountSafetyStopError('本地服务未响应。为避免账号重复连接，本次操作已停止');
  }

  let payload = {};
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok || payload.ok === false) {
    const holder = payload.holder;
    const details = holder
      ? `（${holder.source || '其他连接'}，预计 ${holder.expiresAt ? new Date(holder.expiresAt).toLocaleTimeString('zh-CN', { hour12: false }) : '稍后'}释放）`
      : '';
    const error = new AccountSafetyStopError(`${payload.error || '无法获取账号连接租约'}${details}`);
    error.connectionBusy = Boolean(holder);
    throw error;
  }
  return payload;
}

async function acquireRoleLease(account, source = '任务控制台', options = {}) {
  const identity = accountIdentity(account);
  if (STANDALONE_MOBILE) return acquireLocalRoleLease(identity, source);
  const owner = lockOwner();
  const waitMs = Math.max(0, Number(options.waitMs || 0));
  const pollMs = Math.max(250, Number(options.pollMs || 750));
  const deadline = Date.now() + waitMs;
  while (true) {
    try {
      await accountLockRequest('acquire', {
        identity,
        owner,
        ttlMs: ACCOUNT_LOCK_TTL_MS,
        source,
      });
      break;
    } catch (error) {
      if (!error.connectionBusy || Date.now() >= deadline) throw error;
      await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    }
  }

  const lease = { identity, owner, lost: false, timer: null };
  lease.timer = window.setInterval(async () => {
    try {
      await accountLockRequest('renew', { identity, owner, ttlMs: ACCOUNT_LOCK_TTL_MS });
    } catch {
      lease.lost = true;
    }
  }, ACCOUNT_LOCK_RENEW_MS);
  return lease;
}

async function releaseRoleLease(lease) {
  if (!lease) return;
  if (lease.native) {
    if (lease.timer) window.clearInterval(lease.timer);
    try {
      const result = nativeLeaseCall('release', { identity: lease.identity, owner: lease.owner });
      if (result?.ok === false) lease.lost = true;
    } catch (_) {
      // The native lease expires automatically.
    }
    return;
  }
  if (lease.local) {
    lease.release?.();
    return;
  }
  if (lease.timer) window.clearInterval(lease.timer);
  try {
    await accountLockRequest('release', { identity: lease.identity, owner: lease.owner });
  } catch (_) {
    // The lease expires automatically when the page closes or the server stops.
  }
}

function nativeLeaseBridge() {
  const bridge = globalThis.XyzwNativeLease;
  return bridge && typeof bridge.acquire === 'function' ? bridge : null;
}

function nativeLeaseCall(method, payload) {
  const bridge = nativeLeaseBridge();
  if (!bridge || typeof bridge[method] !== 'function') {
    throw new Error('Android 原生账号租约接口不可用');
  }
  const result = bridge[method](JSON.stringify(payload));
  if (typeof result !== 'string') return result || {};
  try { return JSON.parse(result); } catch (_) { return { ok: false, error: 'Android 原生账号租约返回了无效 JSON' }; }
}

function nativeLeaseError(result, fallback) {
  const holder = result?.holder;
  const details = holder
    ? `（${holder.source || '其他连接'}，预计 ${holder.expiresAt ? new Date(holder.expiresAt).toLocaleTimeString('zh-CN', { hour12: false }) : '稍后'}释放）`
    : '';
  const error = new AccountSafetyStopError(`${result?.error || fallback}${details}`);
  error.connectionBusy = Boolean(holder);
  return error;
}

/**
 * Android has two WebViews on different loopback origins, so browser locks
 * cannot protect one role. Use the process-wide native lease first and keep
 * navigator.locks only as a browser-only fallback.
 */
async function acquireLocalRoleLease(identity, source = '任务控制台') {
  if (nativeLeaseBridge()) {
    const owner = lockOwner();
    const result = nativeLeaseCall('acquire', {
      identity,
      owner,
      ttlMs: ACCOUNT_LOCK_TTL_MS,
      source,
    });
    if (!result?.ok) throw nativeLeaseError(result, '无法获取账号连接租约');
    const lease = { identity, owner, native: true, lost: false, timer: null };
    lease.timer = window.setInterval(() => {
      try {
        const renewed = nativeLeaseCall('renew', { identity, owner, ttlMs: ACCOUNT_LOCK_TTL_MS });
        if (!renewed?.ok) lease.lost = true;
      } catch (_) {
        lease.lost = true;
      }
    }, ACCOUNT_LOCK_RENEW_MS);
    return lease;
  }

  const lease = { identity, owner: lockOwner(), local: true, lost: false, release: null };
  if (!navigator.locks?.request) return lease;

  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  let granted = false;
  navigator.locks.request(`xyzw-account:${identity}`, { ifAvailable: true }, (lock) => {
    started();
    if (!lock) return undefined;
    granted = true;
    return new Promise((resolve) => { lease.release = resolve; });
  }).catch(() => {
    lease.lost = true;
  });
  await ready;
  if (!granted) throw new AccountSafetyStopError('该账号正在被另一个任务页使用，本次操作已停止');
  return lease;
}

export function createAgent(account) {
  const agent = new Agent(normalizeToken(account.token), { onLog: () => {} });
  let mode = 'normal';
  try { mode = loadAutomationSettings().cautiousMode ? 'cautious' : 'normal'; } catch (_) {}
  agent._xyzwCheckpointIdentity = {
    roleId: String(account.roleId || ''),
    uid: String(account.uid || ''),
    id: String(account.id || ''),
    name: String(account.name || ''),
  };
  return attachPageTransport(agent, { mode, monitor: createPageProtocolMonitor() });
}

export async function withRole(account, callback, timeoutOrOptions = 20000) {
  const options = timeoutOrOptions && typeof timeoutOrOptions === 'object' ? timeoutOrOptions : {};
  const timeout = Number(options.timeout ?? timeoutOrOptions) || 20000;
  const source = String(options.source || '任务控制台').slice(0, 60);
  const leaseWaitMs = Math.max(0, Number(options.leaseWaitMs || 0));
  let agent = createAgent(account);
  let lease = null;
  try {
    lease = await acquireRoleLease(account, source, { waitMs: leaseWaitMs });
    agent._xyzwLease = lease;
    let body;
    try {
      await agent.connect(timeout);
      body = await sendCommand(agent, 'role_getroleinfo', ROLE_REQUEST, timeout);
    } catch (error) {
      if (!isConnectionFailure(error, agent)) throw error;
      agent.close();
      try {
        await refreshAccountTokenFromBin(account);
      } catch (refreshError) {
        throw refreshError;
      }
      agent = createAgent(account);
      agent._xyzwLease = lease;
      await agent.connect(timeout);
      body = await sendCommand(agent, 'role_getroleinfo', ROLE_REQUEST, timeout);
    }
    const result = await callback(agent, body.role || body || {});
    pageTransport(agent).assertCanSend();
    return result;
  } finally {
    agent?.close();
    await releaseRoleLease(lease);
  }
}

export async function sendCommand(agent, command, body = {}, timeout = 15000) {
  return pageTransport(agent).send(command, body, timeout);
}

export async function testAccount(account) {
  return withRole(account, async (_agent, role) => role);
}

async function claimSaltIfRequested(agent, onlyRenew) {
  if (onlyRenew) return false;
  try {
    await sendCommand(agent, 'bottlehelper_claim', {}, 10000);
    return true;
  } catch (error) {
    if (!/未|没有|不存在|暂无可领取|not/i.test(String(error.message || ''))) throw error;
    return false;
  }
}

export async function runHangup(agent) {
  await sendCommand(agent, 'system_claimhangupreward', {}, 10000);
  return true;
}

async function readLegacyState(agent) {
  const body = await sendCommand(agent, 'legacy_getinfo', {}, 15000);
  return body.roleLegacy || body || null;
}

export async function runLegacyAutoClaim(agent) {
  const roleLegacy = await readLegacyState(agent);
  if (!roleLegacy?.scheduleId) return { ok: true, skipped: true, message: '当前没有开放的功法活动' };

  if (Number(roleLegacy.hangUpBeginTime || 0) <= 0) {
    await sendCommand(agent, 'legacy_beginhangup', {}, 12000);
    return { ok: true, skipped: false, claimed: false, message: '功法探索已启动' };
  }

  try {
    await sendCommand(agent, 'legacy_claimhangup', {}, 12000);
  } catch (error) {
    if (/未开放|未开启/.test(String(error.message || ''))) {
      return { ok: true, skipped: true, claimed: false, message: '功法活动当前未开放领取，保留当前探索计时' };
    }
    if (/200020|出了点小问题|时间|奖励/.test(String(error.message || ''))) {
      return { ok: true, skipped: true, claimed: false, message: '功法探索奖励尚未满足领取条件' };
    }
    throw error;
  }

  await sleep(500);
  const latest = await readLegacyState(agent);
  if (latest && Number(latest.hangUpBeginTime || 0) <= 0) {
    await sendCommand(agent, 'legacy_beginhangup', {}, 12000);
  }
  return { ok: true, skipped: false, claimed: true, message: '功法探索奖励已领取并重新开始计时' };
}

function activeHangupHelpers(role) {
  return (role?.hangUp?.helpFriend || []).filter(Boolean);
}

export async function runHangupWithHelpers(agent, role) {
  let currentRole = role;
  await sendCommand(agent, 'system_claimhangupreward', {}, 12000);
  await sleep(500);
  // 领取奖励可能重置旧加钟席位，先回读再计算真实缺口。
  try { currentRole = await readRole(agent); } catch {}

  let helpers = activeHangupHelpers(currentRole);
  let added = 0;
  for (let index = helpers.length; index < 4; index += 1) {
    const result = await sendNoReply(agent, 'system_mysharecallback', { isSkipShareCard: true, type: 2 }, 2800);
    added += 1;
    if (result.role) currentRole = result.role;
    helpers = activeHangupHelpers(currentRole);
    await sleep(350);
  }

  await sendCommand(agent, 'system_claimhangupreward', {}, 12000);
  await sleep(450);
  try { currentRole = await readRole(agent); } catch {}
  helpers = activeHangupHelpers(currentRole);
  return {
    ok: true,
    added,
    helperCount: helpers.length,
    message: `已领取挂机奖励，好友加钟 ${helpers.length}/4 人${added ? `（本次发送 ${added} 次）` : ''}`,
    role: currentRole,
  };
}

export async function resetSaltTimer(agent, role, { onlyRenew = true } = {}) {
  let currentRole = role;
  try {
    const body = await sendCommand(agent, 'bottlehelper_stop', { bottleType: -1 }, 12000);
    if (body?.role) currentRole = { ...currentRole, ...body.role };
  } catch (error) {
    if (!/未|没有|不存在|not/i.test(String(error.message || ''))) throw error;
  }
  await sleep(700);
  const body = await sendCommand(agent, 'bottlehelper_start', { bottleType: -1 }, 15000);
  if (body?.role) currentRole = { ...currentRole, ...body.role };
  await sleep(500);
  try { currentRole = await readRole(agent); } catch {}
  const stopTime = Number(currentRole?.bottleHelpers?.helperStopTime || 0);
  const remain = Math.max(0, stopTime - Math.floor(Date.now() / 1000));
  const claimed = await claimSaltIfRequested(agent, onlyRenew);
  const restartMessage = remain > 0
    ? `盐罐已重启，当前计时剩余 ${formatDuration(remain)}`
    : '盐罐重启后未返回有效剩余时间';
  const claimMessage = onlyRenew
    ? '未领取罐子'
    : claimed
      ? '已领取可用罐子'
      : '暂无可领取罐子';
  return {
    ok: remain > 0,
    remain,
    claimed,
    message: `${restartMessage}；${claimMessage}`,
    role: currentRole,
  };
}

export async function runSaltClaim(agent) {
  try {
    await sendCommand(agent, 'bottlehelper_claim', {}, 12000);
    await sleep(350);
    return {
      ok: true,
      claimed: true,
      message: '已领取当前可领取的盐罐奖励',
    };
  } catch (error) {
    if (/未|没有|不存在|暂无可领取|not/i.test(String(error.message || ''))) {
      return {
        ok: true,
        skipped: true,
        claimed: false,
        message: '当前没有可领取的盐罐奖励',
      };
    }
    throw error;
  }
}

export async function runDailyMaintenance(agent, role) {
  const items = [];
  let currentRole = role;

  try {
    const result = await runLegacyAutoClaim(agent);
    items.push({ key: 'legacy', label: '功法探索领取', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'legacy', label: '功法探索领取', ok: false, message: error.message });
  }

  try {
    const result = await runHangupWithHelpers(agent, currentRole);
    currentRole = result.role || currentRole;
    items.push({ key: 'hangup', label: '挂机奖励与好友加钟', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'hangup', label: '挂机奖励与好友加钟', ok: false, message: error.message });
  }

  try {
    const result = await resetSaltTimer(agent, currentRole);
    currentRole = result.role || currentRole;
    items.push({ key: 'salt', label: '盐罐重置计时', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'salt', label: '盐罐重置计时', ok: false, message: error.message });
  }

  const failed = items.filter((item) => !item.ok);
  return {
    ok: failed.length === 0,
    status: failed.length ? '部分完成' : '成功',
    detail: items.map((item) => item.message).join('；'),
    items,
    role: currentRole,
  };
}

async function prepareArenaBattle(agent) {
  let battleVersion = null;
  let selfRoleId = null;
  try {
    const battle = await sendCommand(agent, 'fight_startlevel', {}, 15000);
    battleVersion = battle?.battleData?.version || battle?.version || null;
    selfRoleId = battle?.battleData?.leftTeam?.roleId || null;
  } catch (error) {
    if (error?.safetyStop) throw error;
    // Some accounts can challenge directly without the preview battle version.
  }
  return { battleVersion, selfRoleId };
}

async function readArenaTargets(agent) {
  try {
    return await sendCommand(agent, 'arena_getareatarget', {}, 8000);
  } catch (error) {
    if (error?.safetyStop) throw error;
    // Some servers do not answer the target endpoint; the nearby rank list works as a fallback.
    return sendCommand(agent, 'arena_getarearank', {}, 8000);
  }
}

function pickArenaTargetId(targets, selfRoleId) {
  const candidates = targets?.rankList || targets?.roleList || targets?.targets || targets?.targetList || targets?.list || [];
  const selfRank = Number(candidates.find((item) => Number(item.roleId) === Number(selfRoleId))?.rank || 0);
  const candidate = selfRank
    ? candidates.find((item) => Number(item.rank) > selfRank) || candidates.at(-1)
    : candidates[0];
  return candidate?.roleId || candidate?.id || targets?.targetId || targets?.roleId || null;
}

export function normalizeArenaCount(value, fallback = 3) {
  if (value == null || value === '') return fallback;
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(99, number));
}

export async function runArena(agent, count = 3) {
  count = normalizeArenaCount(count);
  const hour = new Date().getHours();
  if (hour < 6 || hour >= 22) {
    throw new Error('竞技场仅在 06:00–22:00 开放，当前时段无法挑战');
  }
  const { battleVersion, selfRoleId } = await prepareArenaBattle(agent);
  let completed = 0;
  for (let index = 0; index < count; index += 1) {
    await sendCommand(agent, 'arena_startarea', battleVersion ? { battleVersion } : {}, 10000);
    const targets = await readArenaTargets(agent);
    const targetId = pickArenaTargetId(targets, selfRoleId);
    if (!targetId) break;
    try {
      await sendCommand(agent, 'fight_startareaarena', { ...(battleVersion ? { battleVersion } : {}), targetId }, 15000);
      completed += 1;
    } catch (error) {
      const latest = await readRole(agent).catch(() => null);
      if (getArenaDailyCount(latest, 3) > 0) completed += 1;
      else throw error;
    }
  }
  return completed;
}

export function getArenaDailyCount(role, target = 3) {
  const raw = role?.dailyTask?.complete?.[13] ?? role?.dailyTask?.complete?.['13'];
  if (raw === -1 || raw === '-1') return Math.max(0, Number(target) || 3);
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function arenaRemainingToGoal(role, goal = 3) {
  const normalizedGoal = normalizeArenaCount(goal);
  const current = getArenaDailyCount(role, Math.min(3, normalizedGoal));
  return { current, goal: normalizedGoal, remaining: Math.max(0, normalizedGoal - current) };
}

export async function runTower(agent, role, limitOrOptions = 300) {
  const options = taskOptions(limitOrOptions, { limit: 300 });
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(options.limit) || 300)));
  const checkpoint = await openTaskCheckpoint(agent, 'tower', options);
  const saved = readTaskCheckpoint(checkpoint);
  let currentRole = role;
  let climbed = Math.min(safeLimit, Math.floor(Number(saved?.climbed) || 0));
  let noProgress = Math.max(0, Math.floor(Number(saved?.noProgress) || 0));
  let attempts = Math.max(0, Math.floor(Number(saved?.attempts) || 0));
  const startedAt = Number(saved?.startedAt) || checkpointNow(options);

  if (saved) {
    try {
      // A resumed task always trusts the current server role. Saved energy and
      // tower ids are informational only and are never used as task state.
      currentRole = await readRole(agent);
    } catch (error) {
      error.checkpointPreserve = true;
      throw error;
    }
  }

  let energy = Number(currentRole?.tower?.energy || 0);
  try {
    while (energy > 0 && climbed < safeLimit) {
      await waitForTaskControl(options);
      const towerId = Number(currentRole?.tower?.id || 0);
      const rewardId = Math.floor(Math.max(0, towerId - 1) / 10) + 1;
      if (towerId > 0 && towerId % 10 === 0 && !currentRole?.tower?.reward?.[rewardId]) {
        await sendNoReply(agent, 'tower_claimreward', { rewardId }, 1800);
        throwIfCancelled(options);
        const body = await sendCommand(agent, 'role_getroleinfo', ROLE_REQUEST, 15000);
        currentRole = body.role || currentRole;
        energy = Number(currentRole?.tower?.energy || 0);
        if (!currentRole?.tower?.reward?.[rewardId]) throw new Error(`咸将塔第 ${rewardId} 座奖励领取失败`);
        if (energy <= 0) break;
      }

      const beforeEnergy = energy;
      const beforeTowerId = Number(currentRole?.tower?.id || 0);
      let fightError = null;
      let body = null;
      try {
        body = await sendCommand(agent, 'fight_starttower', {}, 15000);
      } catch (error) {
        if (error?.safetyStop) throw error;
        if (isConnectionFailure(error, agent)) throw error;
        fightError = error;
      }

      throwIfCancelled(options);
      let roleRefreshed = false;
      if (body?.role?.tower) {
        // The command already returned authoritative tower state. The page
        // transport still enforces the safe interval before the next command.
        currentRole = {
          ...currentRole,
          ...body.role,
          tower: { ...(currentRole?.tower || {}), ...(body.role.tower || {}) },
        };
        roleRefreshed = true;
      } else {
        try {
          currentRole = await readRole(agent);
          roleRefreshed = true;
        } catch (error) {
          if (error?.safetyStop) throw error;
          if (isConnectionFailure(error, agent)) throw error;
          if (fightError) throw fightError;
        }
      }
      if (!roleRefreshed) {
        // A successful request is not proof that the tower advanced. Stop
        // instead of guessing when authoritative role state is unavailable.
        if (fightError) throw fightError;
        throw new Error('咸将塔战斗后无法确认服务器状态，已停止本轮任务');
      }
      energy = Math.max(0, Number(currentRole?.tower?.energy ?? beforeEnergy));

      attempts += 1;
      const progressed = energy < beforeEnergy || Number(currentRole?.tower?.id || 0) !== beforeTowerId;
      if (progressed) {
        climbed += 1;
        noProgress = 0;
      } else {
        noProgress += 1;
      }
      saveTaskCheckpoint(checkpoint, {
        attempts,
        climbed,
        noProgress,
        energy,
        towerId: Number(currentRole?.tower?.id || 0),
        startedAt,
      });
      if (noProgress >= 3) throw new Error(`咸将塔连续 3 次没有推进，剩余 ${energy} 次体力`);
    }
    clearTaskCheckpoint(checkpoint);
    return climbed;
  } catch (error) {
    if (!checkpointShouldSurvive(error, agent)) clearTaskCheckpoint(checkpoint);
    throw error;
  }
}

function evotowerFromBody(body) {
  const role = body?.role || {};
  return body?.evoTower
    || body?.evotower
    || body?.tower
    || role?.evoTower
    || role?.evotower
    || (body?.energy != null ? body : null);
}

function evotowerSnapshot(body) {
  const evoTower = evotowerFromBody(body);
  return {
    available: Boolean(evoTower),
    evoTower: evoTower || null,
    raw: body,
    energy: Math.max(0, Number(evoTower?.energy || 0)),
    towerId: Number(evoTower?.towerId ?? evoTower?.clientTowerId ?? 0),
    rewardTowerId: Number(evoTower?.rewardTowerId || 0),
  };
}

export function evotowerNeedsReward(evoTower) {
  const towerId = Number(evoTower?.towerId || 0);
  if (towerId <= 0) return false;
  const unlockedRewardCount = Math.floor(towerId / 10);
  const claimedRewardCount = Number(
    evoTower?.rewardTowerId
    ?? evoTower?.claimedRewardTowerId
    ?? evoTower?.rewardId
    ?? 0,
  );
  return Number.isFinite(claimedRewardCount) && unlockedRewardCount > claimedRewardCount;
}

async function claimEvotowerRewardIfNeeded(agent, snapshot) {
  if (!snapshot?.evoTower || !evotowerNeedsReward(snapshot.evoTower)) {
    return { snapshot, claimed: 0, pending: false, error: null };
  }

  let current = snapshot;
  let claimed = 0;
  let claimError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await sendCommand(agent, 'evotower_claimreward', {}, 12000);
      const inline = evotowerSnapshot(response);
      if (inline.available) {
        current = inline;
      } else {
        await sleep(attempt ? 1100 : 700);
        current = await getEvotowerState(agent);
        if (current.error) {
          claimError = new Error(`宝箱领取后状态读取失败：${current.error}`);
          break;
        }
      }
      claimed += 1;
      if (!current.available || !evotowerNeedsReward(current.evoTower)) break;
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) throw error;
      claimError = error;
      break;
    }
  }
  return {
    snapshot: current,
    claimed,
    pending: Boolean(current.evoTower && evotowerNeedsReward(current.evoTower)),
    error: claimError || (current.evoTower && evotowerNeedsReward(current.evoTower)
      ? new Error('怪异咸将塔宝箱状态领取后仍未更新')
      : null),
  };
}

export async function getEvotowerState(agent) {
  try {
    const body = await sendCommand(agent, 'evotower_getinfo', {}, 12000);
    return evotowerSnapshot(body);
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (isConnectionFailure(error, agent)) throw error;
    return { available: false, evoTower: null, energy: 0, towerId: 0, error: error.message };
  }
}

export async function runEvotower(agent, limitOrOptions = 100) {
  const options = taskOptions(limitOrOptions, { limit: 100 });
  const safeLimit = Math.max(1, Math.min(300, Math.floor(Number(options.limit) || 100)));
  const checkpoint = await openTaskCheckpoint(agent, 'evotower', options);
  const saved = readTaskCheckpoint(checkpoint);
  let settled = false;
  const complete = (result) => {
    settled = true;
    return result;
  };

  try {
    // Always read the live tower first. Checkpoint counters never override
    // server energy, tower id or reward state.
    let snapshot = await getEvotowerState(agent);
    if (snapshot.error) {
      return complete({
        ok: false,
        skipped: true,
        available: false,
        climbed: 0,
        message: `怪异咸将塔状态读取失败：${snapshot.error}`,
      });
    }
    if (!snapshot.available) {
      return complete({
        ok: true,
        skipped: true,
        available: false,
        climbed: 0,
        message: '怪异咸将塔本周未开放，已跳过',
      });
    }

    let rewardClaims = Math.max(0, Math.floor(Number(saved?.rewardClaims) || 0));
    let rewardError = null;
    let climbed = Math.min(safeLimit, Math.floor(Number(saved?.climbed) || 0));
    let noProgress = Math.max(0, Math.floor(Number(saved?.noProgress) || 0));
    let attempts = Math.max(0, Math.floor(Number(saved?.attempts) || 0));
    const startedAt = Number(saved?.startedAt) || checkpointNow(options);
    const persist = () => saveTaskCheckpoint(checkpoint, {
      attempts,
      climbed,
      noProgress,
      rewardClaims,
      energy: snapshot.available ? snapshot.energy : 0,
      towerId: Number(snapshot.towerId || 0),
      startedAt,
    });
    const claimPendingReward = async () => {
      throwIfCancelled(options);
      const result = await claimEvotowerRewardIfNeeded(agent, snapshot);
      snapshot = result.snapshot;
      rewardClaims += result.claimed;
      if (result.error && !rewardError) rewardError = result.error;
      if (result.claimed) persist();
      return result;
    };

    await claimPendingReward();
    let energy = snapshot.available ? snapshot.energy : 0;
    if (energy <= 0) {
      return complete({
        ok: !rewardError,
        skipped: true,
        available: true,
        climbed,
        energy,
        rewardClaims,
        resumed: Boolean(saved),
        message: `怪异咸将塔当前没有可用体力，已领取宝箱 ${rewardClaims} 个${rewardError ? `；宝箱领取失败：${rewardError.message}` : ''}`,
      });
    }

    while (energy > 0 && climbed < safeLimit) {
      await waitForTaskControl(options);
      const before = energy;
      const beforeTowerId = Number(snapshot.towerId || 0);
      let fightError = null;
      let fightBody = null;
      try {
        await sendCommand(agent, 'evotower_readyfight', {}, 12000);
        fightBody = await sendCommand(agent, 'evotower_fight', {
          battleNum: 1,
          winNum: 1,
          isSkip: false,
          isAuto: false,
        }, 20000);
      } catch (error) {
        if (error?.safetyStop) throw error;
        if (isConnectionFailure(error, agent)) throw error;
        fightError = error;
      }

      throwIfCancelled(options);
      const inline = evotowerSnapshot(fightBody);
      if (inline.available) {
        snapshot = inline;
      } else {
        await sleep(1000);
        snapshot = await getEvotowerState(agent);
        if (snapshot.error) throw new Error(`怪异咸将塔战斗后状态读取失败：${snapshot.error}`);
      }
      await claimPendingReward();
      energy = snapshot.available ? snapshot.energy : Math.max(0, fightError ? before : before - 1);
      attempts += 1;
      const progressed = energy < before || Number(snapshot.towerId || 0) !== beforeTowerId;
      if (progressed) {
        climbed += 1;
        noProgress = 0;
      } else {
        noProgress += 1;
      }
      persist();
      if (noProgress >= 3) {
        return complete({
          ok: Boolean(!rewardError),
          skipped: false,
          available: true,
          climbed,
          energy,
          rewardClaims,
          resumed: Boolean(saved),
          message: `连续 3 次没有推进，剩余 ${energy} 次体力，已领取宝箱 ${rewardClaims} 个${fightError ? `；战斗：${fightError.message}` : ''}${rewardError ? `；宝箱领取失败：${rewardError.message}` : ''}`,
        });
      }
    }

    const limitReached = energy > 0 && climbed >= safeLimit;
    return complete({
      ok: !rewardError,
      available: true,
      skipped: false,
      climbed,
      energy,
      towerId: snapshot.towerId,
      rewardClaims,
      limitReached,
      resumed: Boolean(saved),
      message: limitReached
        ? `怪异咸将塔达到 ${safeLimit} 次安全上限，剩余体力 ${energy}；已领取宝箱 ${rewardClaims} 个${rewardError ? `；宝箱领取失败：${rewardError.message}` : ''}`
        : `怪异咸将塔完成 ${climbed} 次，剩余体力 ${energy}，已领取宝箱 ${rewardClaims} 个${rewardError ? `；宝箱领取失败：${rewardError.message}` : ''}`,
    });
  } catch (error) {
    if (!checkpointShouldSurvive(error, agent)) clearTaskCheckpoint(checkpoint);
    throw error;
  } finally {
    if (settled) clearTaskCheckpoint(checkpoint);
  }
}

export async function runTowers(agent, role) {
  const items = [];
  try {
    const climbed = await runTower(agent, role);
    items.push({ key: 'normalTower', label: '咸将塔', ok: true, climbed, message: `咸将塔完成 ${climbed} 次` });
  } catch (error) {
    items.push({ key: 'normalTower', label: '咸将塔', ok: false, message: error.message });
  }
  try {
    const result = await runEvotower(agent);
    items.push({ key: 'evoTower', label: '怪异咸将塔', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'evoTower', label: '怪异咸将塔', ok: false, message: error.message });
  }

  const failed = items.filter((item) => !item.ok);
  let latestRole = role;
  try { latestRole = await readRole(agent); } catch {}
  return {
    ok: failed.length === 0,
    status: failed.length ? '部分完成' : '成功',
    detail: items.map((item) => item.message).join('；'),
    items,
    role: latestRole,
  };
}

export async function runFreeFishing(agent, count = 3) {
  let completed = 0;
  for (let index = 0; index < count; index += 1) {
    await sendNoReply(agent, 'artifact_lottery', { type: 1, lotteryNumber: 1, newFree: true }, 2000);
    completed += 1;
    await sleep(180);
  }
  return completed;
}

export const MONTHLY_ACTIVITY_TARGETS = Object.freeze({
  normalCapture: 320,
  arena: 240,
});

export const MONTHLY_ACTIVITY_OPTIONS = Object.freeze([
  {
    key: 'normalCapture',
    label: '捕获达标（仅普通捕获）',
    target: MONTHLY_ACTIVITY_TARGETS.normalCapture,
    unit: '次',
    description: '只调用普通捕获，逐批补齐到 320 次；不会调用高级捕获。',
  },
  {
    key: 'arena',
    label: '咸神争霸一次性补全',
    target: MONTHLY_ACTIVITY_TARGETS.arena,
    unit: '积分',
    description: '按稳定节奏逐场挑战，胜负都会累计积分，直到本月 240 分打满。',
  },
]);

const NORMAL_CAPTURE_TYPE = 1;
const MONTHLY_CAPTURE_BATCH_SIZE = 10;
const MONTHLY_CAPTURE_PACE_MS = 1200;
const MONTHLY_ARENA_PACE_MS = 1800;
const MONTHLY_ARENA_MAX_BATTLES = 300;
const MONTHLY_CAPTURE_SESSION_BATCHES = 16;
const MONTHLY_ARENA_SESSION_BATTLES = 36;

export function createDefaultMonthlyActivityOptions() {
  return Object.fromEntries(MONTHLY_ACTIVITY_OPTIONS.map((item) => [item.key, true]));
}

function monthlyProgressNumber(node) {
  const value = typeof node === 'object' && node !== null ? node.num ?? node.count ?? node.value : node;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function normalizeMonthlyActivityProgress(payload = {}) {
  const activity = payload?.activity || payload?.body?.activity || payload?.body || payload || {};
  const monthInfo = activity.myMonthInfo || {};
  const captureNode = monthInfo['2'] ?? monthInfo[2];
  return {
    normalCapture: Math.min(MONTHLY_ACTIVITY_TARGETS.normalCapture, monthlyProgressNumber(captureNode)),
    arena: Math.min(MONTHLY_ACTIVITY_TARGETS.arena, monthlyProgressNumber(activity.myArenaInfo)),
  };
}

export async function loadMonthlyActivity(agent) {
  const response = await sendCommand(agent, 'activity_get', {}, 10000);
  return normalizeMonthlyActivityProgress(response);
}

function monthlyConnectionRecovery(message, cause, details = {}) {
  const recovery = new TaskConnectionRecovery(message, details);
  recovery.cause = cause;
  return recovery;
}

async function fillMonthlyNormalCapture(agent, initial, onProgress, options = {}) {
  const target = MONTHLY_ACTIVITY_TARGETS.normalCapture;
  const sessionBatchLimit = Math.max(1, Number(options.sessionBatchLimit || MONTHLY_CAPTURE_SESSION_BATCHES));
  const checkpoint = options.checkpoint || null;
  const saved = readTaskCheckpoint(checkpoint);
  let current = initial;
  // `performed` is the cross-session total. `batches` is intentionally local
  // to this connection so a resumed task gets a fresh session window.
  let performed = Math.max(0, Math.floor(Number(saved?.performed) || 0));
  let batches = 0;
  const startedAt = Number(saved?.startedAt) || checkpointNow(options);
  const persist = () => saveTaskCheckpoint(checkpoint, {
    attempts: performed,
    performed,
    current,
    target,
    startedAt,
  });
  const fail = (result) => {
    clearTaskCheckpoint(checkpoint);
    return result;
  };
  if (current >= target) {
    clearTaskCheckpoint(checkpoint);
    return { ok: true, current, target, performed, message: `普通捕获已满 ${current}/${target}` };
  }

  while (current < target) {
    await waitForTaskControl(options);
    const batch = Math.min(MONTHLY_CAPTURE_BATCH_SIZE, target - current);
    try {
      // Type 1 is the normal capture pool. Keep this fixed so this task can never use advanced capture.
      await sendCommand(agent, 'artifact_lottery', {
        type: NORMAL_CAPTURE_TYPE,
        lotteryNumber: batch,
        newFree: true,
      }, 15000);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) {
        throw monthlyConnectionRecovery(
          `普通捕获已确认 ${current}/${target}，连接中断，切换新连接后继续`,
          error,
          { current, target, performed },
        );
      }
      return fail({
        ok: false,
        current,
        target,
        performed,
        message: `普通捕获在 ${current}/${target} 停止：${error.message}`,
      });
    }

    performed += batch;
    throwIfCancelled(options);
    await sleep(MONTHLY_CAPTURE_PACE_MS);
    let latest;
    try {
      latest = await loadMonthlyActivity(agent);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) {
        throw monthlyConnectionRecovery(
          `普通捕获已确认 ${current}/${target}，刷新进度时连接中断，切换新连接后继续`,
          error,
          { current, target, performed },
        );
      }
      return fail({
        ok: false,
        current,
        target,
        performed,
        message: `普通捕获已发送，但刷新进度失败：${error.message}`,
      });
    }
    if (latest.normalCapture <= current) {
      return fail({
        ok: false,
        current,
        target,
        performed,
        message: `普通捕获进度停在 ${current}/${target}，请检查普通鱼竿或剩余次数`,
      });
    }
    current = latest.normalCapture;
    batches += 1;
    persist();
    onProgress?.({ key: 'normalCapture', current, target, performed });
    if (current < target && batches >= sessionBatchLimit) {
      throw monthlyConnectionRecovery(
        `普通捕获已推进到 ${current}/${target}，主动切换新连接继续`,
        null,
        { current, target, performed, sessionRotation: true },
      );
    }
  }

  clearTaskCheckpoint(checkpoint);
  return { ok: true, current, target, performed, message: `普通捕获已补全 ${current}/${target}` };
}

async function fillMonthlyArena(agent, initial, onProgress, options = {}) {
  const target = MONTHLY_ACTIVITY_TARGETS.arena;
  const sessionBattleLimit = Math.max(1, Number(options.sessionBattleLimit || MONTHLY_ARENA_SESSION_BATTLES));
  const checkpoint = options.checkpoint || null;
  const saved = readTaskCheckpoint(checkpoint);
  let current = initial;
  // `battles` is the cross-session total; `sessionBattles` controls only the
  // current connection rotation window.
  let battles = Math.max(0, Math.floor(Number(saved?.battles) || 0));
  let sessionBattles = 0;
  const startedAt = Number(saved?.startedAt) || checkpointNow(options);
  const persist = () => saveTaskCheckpoint(checkpoint, {
    attempts: battles,
    battles,
    current,
    target,
    startedAt,
  });
  const fail = (result) => {
    clearTaskCheckpoint(checkpoint);
    return result;
  };
  if (current >= target) {
    clearTaskCheckpoint(checkpoint);
    return { ok: true, current, target, battles, message: `咸神争霸已满 ${current}/${target}` };
  }

  const hour = new Date().getHours();
  if (hour < 6 || hour >= 22) {
    clearTaskCheckpoint(checkpoint);
    return fail({
      ok: false,
      current,
      target,
      battles,
      message: `咸神争霸当前 ${current}/${target}，竞技场仅在 06:00–22:00 开放`,
    });
  }

  const { battleVersion, selfRoleId } = await prepareArenaBattle(agent);
  if (isConnectionFailure(null, agent)) {
    throw monthlyConnectionRecovery('读取竞技场状态时连接中断，切换新连接后继续', null, { current, target, battles });
  }
  try {
    await sendCommand(agent, 'arena_startarea', battleVersion ? { battleVersion } : {}, 10000);
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (isConnectionFailure(error, agent)) {
      throw monthlyConnectionRecovery('开始咸神争霸时连接中断，切换新连接后继续', error, { current, target, battles });
    }
    return fail({
      ok: false,
      current,
      target,
      battles,
      message: `咸神争霸开始失败：${error.message}`,
    });
  }

  let stopReason = '';
  while (current < target && battles < MONTHLY_ARENA_MAX_BATTLES && sessionBattles < MONTHLY_ARENA_MAX_BATTLES) {
    await waitForTaskControl(options);
    const now = new Date().getHours();
    if (now < 6 || now >= 22) {
      stopReason = '已到竞技场关闭时间';
      break;
    }

    let targetId = null;
    try {
      const targets = await readArenaTargets(agent);
      targetId = pickArenaTargetId(targets, selfRoleId);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) {
        throw monthlyConnectionRecovery('获取竞技场目标时连接中断，切换新连接后继续', error, { current, target, battles });
      }
      stopReason = `获取竞技场目标失败：${error.message}`;
      break;
    }
    if (!targetId) {
      stopReason = '当前没有可挑战的竞技场目标';
      break;
    }

    let fightError = null;
    try {
      await sendCommand(agent, 'fight_startareaarena', {
        ...(battleVersion ? { battleVersion } : {}),
        targetId,
      }, 20000);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) {
        throw monthlyConnectionRecovery('竞技场战斗后连接中断，切换新连接并核对真实积分', error, { current, target, battles });
      }
      fightError = error;
    }
    battles += 1;
    sessionBattles += 1;
    throwIfCancelled(options);

    await sleep(MONTHLY_ARENA_PACE_MS);
    let latest;
    try {
      latest = await loadMonthlyActivity(agent);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) {
        throw monthlyConnectionRecovery('战斗后刷新月度积分时连接中断，切换新连接后继续', error, { current, target, battles });
      }
      stopReason = `战斗后刷新月度积分失败：${error.message}`;
      break;
    }

    if (latest.arena <= current) {
      await sleep(2200);
      try {
        latest = await loadMonthlyActivity(agent);
      } catch (error) {
        if (error?.safetyStop) throw error;
        if (isConnectionFailure(error, agent)) {
          throw monthlyConnectionRecovery('再次刷新月度积分时连接中断，切换新连接后继续', error, { current, target, battles });
        }
        stopReason = `战斗后刷新月度积分失败：${error.message}`;
        break;
      }
    }
    if (latest.arena <= current) {
      stopReason = fightError
        ? `竞技场对决失败：${fightError.message}`
        : '月度积分没有增加，可能挑战次数不足或目标已失效';
      break;
    }

    current = latest.arena;
    persist();
    onProgress?.({ key: 'arena', current, target, battles });
    if (current < target && sessionBattles >= sessionBattleLimit) {
      throw monthlyConnectionRecovery(
        `咸神争霸已推进到 ${current}/${target}，主动切换新连接继续`,
        null,
        { current, target, battles, sessionRotation: true },
      );
    }
  }

  if (current >= target) {
    clearTaskCheckpoint(checkpoint);
    return { ok: true, current, target, battles, message: `咸神争霸已补满 ${current}/${target}，共挑战 ${battles} 场` };
  }
  if (!stopReason && battles >= MONTHLY_ARENA_MAX_BATTLES) {
    stopReason = `达到 ${MONTHLY_ARENA_MAX_BATTLES} 场安全上限`;
  }
  return fail({
    ok: false,
    current,
    target,
    battles,
    message: `咸神争霸在 ${current}/${target} 停止：${stopReason || '月度积分未达到上限'}`,
  });
}

export async function runMonthlyActivityFill(agent, role, options = {}) {
  const settings = { ...createDefaultMonthlyActivityOptions(), ...options };
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  if (!settings.normalCapture && !settings.arena) throw new Error('请至少选择一个月度活动');

  const checkpoints = {};
  if (settings.normalCapture) checkpoints.normalCapture = await openTaskCheckpoint(agent, 'monthly-capture', options);
  if (settings.arena) checkpoints.arena = await openTaskCheckpoint(agent, 'monthly-arena', options);

  let progress;
  try {
    progress = await loadMonthlyActivity(agent);
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (isConnectionFailure(error, agent)) {
      throw monthlyConnectionRecovery('读取月度活动进度时连接中断，切换新连接后继续', error);
    }
    throw error;
  }
  const items = [];

  if (settings.normalCapture) {
    let result;
    try {
      result = await fillMonthlyNormalCapture(agent, progress.normalCapture, onProgress, {
        sessionBatchLimit: options.sessionCaptureBatches,
        checkpoint: checkpoints.normalCapture,
        now: options.now,
        signal: options.signal,
        isPaused: options.isPaused,
        onPaused: options.onPaused,
        onResumed: options.onResumed,
      });
    } catch (error) {
      if (error?.cancelled) clearTaskCheckpoint(checkpoints.normalCapture);
      throw error;
    }
    progress = { ...progress, normalCapture: result.current };
    items.push({ key: 'normalCapture', label: '捕获达标', ok: result.ok, message: result.message, ...result });
  }

  if (settings.arena) {
    let result;
    try {
      result = await fillMonthlyArena(agent, progress.arena, onProgress, {
        sessionBattleLimit: options.sessionArenaBattles,
        checkpoint: checkpoints.arena,
        now: options.now,
        signal: options.signal,
        isPaused: options.isPaused,
        onPaused: options.onPaused,
        onResumed: options.onResumed,
      });
    } catch (error) {
      if (error?.cancelled) clearTaskCheckpoint(checkpoints.arena);
      throw error;
    }
    progress = { ...progress, arena: result.current };
    items.push({ key: 'arena', label: '咸神争霸', ok: result.ok, message: result.message, ...result });
  }

  try {
    progress = await loadMonthlyActivity(agent);
  } catch {
    // Keep the last confirmed progress if the final refresh has no response.
  }
  let latestRole = role;
  try { latestRole = await readRole(agent); } catch {}

  const failed = items.filter((item) => !item.ok);
  return {
    ok: failed.length === 0,
    status: failed.length ? (failed.length === items.length ? '失败' : '部分完成') : '成功',
    detail: items.map((item) => item.message).join('；'),
    items,
    progress,
    role: latestRole,
  };
}

// 每日咸王按星期轮换固定 BOSS（周日~周六）；role.bossId 是其他系统字段，不能用于每日挑战。
export const DAILY_BOSS_BY_WEEKDAY = Object.freeze([9904, 9905, 9901, 9902, 9903, 9904, 9905]);

export function dailyBossIdForRole(role, nowMs = Date.now()) {
  const dailyTime = Number(role?.dailyTask?.dailyTime || 0);
  const timestamp = dailyTime > 0 ? dailyTime : Math.floor(nowMs / 1000);
  // 游戏按北京时间划分自然日。
  const dayOfWeek = new Date((timestamp + 8 * 3600) * 1000).getUTCDay();
  return DAILY_BOSS_BY_WEEKDAY[dayOfWeek] || DAILY_BOSS_BY_WEEKDAY[0];
}

export async function loadDailyBossState(agent, role) {
  const bossId = dailyBossIdForRole(role);
  try {
    const state = await sendCommand(agent, 'boss_getstate', { bossId }, 12000);
    return {
      bossId,
      bossIdKnown: true,
      stateAvailable: Boolean(state && typeof state === 'object' && Object.keys(state).length > 0),
      state,
      readOnly: false,
      reason: '每日咸王按星期自动匹配当天 BOSS',
    };
  } catch (error) {
    if (error?.safetyStop) throw error;
    return {
      bossId,
      bossIdKnown: true,
      stateAvailable: false,
      state: null,
      readOnly: false,
      reason: '每日咸王按星期自动匹配当天 BOSS',
      error: error.message || String(error),
    };
  }
}

function validateDailyBossBattle(response, expectedRoleId) {
  const battle = response?.battleData;
  if (!battle || typeof battle !== 'object') throw new Error('每日咸王开战响应缺少 battleData');
  const mode = Number(battle.mode);
  if (mode !== 5) throw new Error(`每日咸王开战响应模式异常：${mode || '未知'}`);
  const battleRoleId = String(battle.leftTeam?.roleId || '').trim();
  const expected = String(expectedRoleId || '').trim();
  if (expected && battleRoleId && expected !== battleRoleId) {
    throw new Error(`每日咸王开战角色不一致：期望 ${expected}，响应 ${battleRoleId}`);
  }
  return { id: String(battle.id || ''), mode, version: Number(battle.version || 0) };
}

export async function runDailyBoss(agent, role, count = 1) {
  const state = await loadDailyBossState(agent, role);
  const requested = Math.max(1, Math.min(3, Math.floor(Number(count) || 1)));

  const attempts = [];
  let latestState = state;
  let completed = 0;
  for (let index = 0; index < requested; index += 1) {
    try {
      const response = await sendCommand(agent, 'fight_startboss', { bossId: state.bossId }, 15000);
      const battle = validateDailyBossBattle(response, role?.roleId || role?.id);
      completed += 1;
      attempts.push({ ok: true, ...battle });
      await sleep(350);
      try {
        latestState = await loadDailyBossState(agent, role);
      } catch (error) {
        if (error?.safetyStop) throw error;
        attempts[attempts.length - 1].readbackError = error.message;
      }
    } catch (error) {
      if (error?.safetyStop) throw error;
      attempts.push({ ok: false, message: error.message });
      break;
    }
  }

  const failed = attempts.filter((attempt) => attempt.ok !== true).length;
  return {
    ok: failed === 0 && completed === requested,
    skipped: false,
    completed,
    requested,
    bossId: state.bossId,
    readOnly: false,
    state: latestState,
    attempts,
    message: failed
      ? `BOSS ${state.bossId} 完成 ${completed}/${requested} 次，已停止：${attempts.find((attempt) => attempt.ok !== true)?.message || '开战失败'}`
      : `BOSS ${state.bossId} 已完成 ${completed}/${requested} 次挑战并回读状态`,
  };
}

export async function loadBattlePassState(agent) {
  const response = await sendCommand(agent, 'activity_get', {}, 10000);
  const discovered = discoverActivities(response);
  if (!discovered.ok) throw new Error(discovered.validation?.message || '活动数据结构已变化');
  return { passes: freeBattlePasses(response), discovered, loadedAt: new Date().toISOString() };
}

function chinaDayStartSeconds(nowMs = Date.now()) {
  const shifted = nowMs + 8 * 3600 * 1000;
  const dayStartShifted = Math.floor(shifted / 86400000) * 86400000;
  return Math.floor((dayStartShifted - 8 * 3600 * 1000) / 1000);
}

export async function runTreasureFreeReward(agent, role) {
  const before = await sendCommand(agent, 'collection_goodslist', {}, 12000);
  const beforeTime = Number(before?.storeInfo?.freeRewardTime || 0);
  const dailyStart = Number(role?.dailyTask?.dailyTime || 0) || chinaDayStartSeconds();
  if (beforeTime >= dailyStart) {
    return {
      ok: true,
      skipped: true,
      label: '珍宝阁珍品福利',
      message: '今日珍宝阁免费珍品福利已领取',
    };
  }
  try {
    await sendCommand(agent, 'collection_claimfreereward', {}, 12000);
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (/已领取|已经领取|领取过|已领完|重复领取/.test(String(error?.message || error || ''))) {
      return {
        ok: true,
        skipped: true,
        label: '珍宝阁珍品福利',
        message: '今日珍宝阁免费珍品福利已领取',
      };
    }
    throw error;
  }
  await sleep(400);
  const after = await sendCommand(agent, 'collection_goodslist', {}, 12000);
  const afterTime = Number(after?.storeInfo?.freeRewardTime || 0);
  const verified = afterTime > beforeTime || afterTime >= dailyStart;
  return {
    ok: verified,
    skipped: false,
    label: '珍宝阁珍品福利',
    message: verified ? '已领取珍宝阁免费珍品福利' : '领取请求已发送，但未确认免费福利状态更新',
  };
}

export async function claimBattlePassRewards(agent, actIds = null) {
  const before = await sendCommand(agent, 'activity_get', {}, 10000);
  const discovered = discoverActivities(before);
  if (!discovered.ok) throw new Error(discovered.validation?.message || '活动数据结构已变化');
  const requested = Array.isArray(actIds) ? new Set(actIds.map(Number)) : null;
  const passes = discovered.battlePasses.filter((pass) => (
    isActiveBattlePass(pass)
    && !pass.purchased && !pass.purchased2 && !pass.purchased3
    && (!requested || requested.has(pass.actId))
  ));
  if (!passes.length) {
    return {
      ok: true,
      actIds: [],
      rewardCount: 0,
      claimCount: 0,
      claims: [],
      skipped: [],
      failures: [],
      message: '当前没有可领取的免费通行证奖励',
    };
  }

  const claims = [];
  const skipped = [];
  const failures = [];
  for (const pass of passes) {
    let claimCount = 0;
    let rewardCount = 0;
    let stopReason = '';
    let hardFailed = false;
    let reachedLimit = true;
    for (let index = 0; index < BATTLE_PASS_CLAIM_LIMIT; index += 1) {
      try {
        const response = await sendCommand(agent, 'activity_recyclewarorderrewardclaim', { actId: pass.actId }, 10000);
        claimCount += 1;
        rewardCount += Array.isArray(response.reward) ? response.reward.length : 0;
        await sleep(120);
      } catch (error) {
        if (error?.safetyStop) throw error;
        reachedLimit = false;
        if (isBattlePassNoRewardError(error)) {
          stopReason = '没有可领取的奖励';
          break;
        }
        if (isBattlePassSoftNoRewardError(error)) {
          stopReason = claimCount ? '后续暂无可领取' : '暂无可领取';
          break;
        }
        failures.push(`通行证 ${pass.actId}：${error?.message || '领取失败'}`);
        hardFailed = true;
        break;
      }
    }
    if (reachedLimit) {
      failures.push(`通行证 ${pass.actId}：连续领取达到上限 ${BATTLE_PASS_CLAIM_LIMIT} 次，已停止`);
    }
    if (claimCount > 0) {
      claims.push({ actId: pass.actId, rewardCount, claimCount, stopReason });
    } else if (!hardFailed) {
      skipped.push({ actId: pass.actId, reason: stopReason || '暂无可领取' });
    }
  }

  const after = await sendCommand(agent, 'activity_get', {}, 10000);
  const verifiedClaims = verifyBattlePassClaims(before, after, claims);
  for (const row of verifiedClaims) {
    if (!row.verified) failures.push(`通行证 ${row.actId} 领取后状态未更新`);
  }
  const confirmed = verifiedClaims.filter((row) => row.verified);
  const rewardCount = confirmed.reduce((total, row) => total + row.rewardCount, 0);
  const claimCount = confirmed.reduce((total, row) => total + (row.claimCount || 0), 0);
  let message;
  if (confirmed.length) {
    message = `已检查 ${passes.length} 个免费通行证，领取 ${rewardCount} 项奖励（${claimCount} 次领取）`;
    if (skipped.length) message += `，${skipped.length} 个暂无可领取`;
  } else if (failures.length) {
    message = `通行证领取失败 ${failures.length} 项：${failures.join('；')}`;
  } else {
    message = `已检查 ${passes.length} 个免费通行证，暂无新奖励可领取`;
  }
  if (confirmed.length && failures.length) message += `；领取失败 ${failures.length} 项：${failures.join('；')}`;
  return {
    ok: failures.length === 0,
    actIds: passes.map((pass) => pass.actId),
    rewardCount,
    claimCount,
    claims: verifiedClaims,
    skipped,
    failures,
    message,
  };
}

export async function runGenieDaily(agent, role, options = {}) {
  let currentRole = role;
  try {
    currentRole = await readRole(agent);
  } catch {
    // 初始快照仍可用来判断已领取次数，后续每次写操作后都会再次回读。
  }

  let claimedTickets = 0;
  const ticketFailures = [];
  if (options.claimTickets !== false) {
    const buyKey = 'genie:sweep:buy';
    const before = todayStatistics(currentRole, buyKey);
    const remaining = Math.max(0, 3 - before);
    let sent = 0;
    for (let index = 0; index < remaining; index += 1) {
      try {
        await sendNoReply(agent, 'genie_buysweep', {}, 2000);
        sent += 1;
        await sleep(180);
      } catch (error) {
        if (error?.safetyStop) throw error;
        ticketFailures.push(`第 ${sent + index + 1} 次领取请求失败：${error.message}`);
        break;
      }
    }
    if (sent > 0) {
      await sleep(300);
      let readError = null;
      try {
        currentRole = await readRole(agent);
      } catch (error) {
        readError = error;
      }
      if (readError) {
        ticketFailures.push(`领取后状态回读失败：${readError.message}`);
      } else {
        const after = todayStatistics(currentRole, buyKey);
        claimedTickets = Math.max(0, Math.min(remaining, after - before));
        if (claimedTickets < sent) {
          ticketFailures.push(`已发送 ${sent} 次领取请求，状态只确认新增 ${claimedTickets} 次`);
        }
      }
    }
  }

  const swept = [];
  const failed = [];
  const skipped = [];
  for (const genieId of options.sweep === false ? [] : [1, 2, 3, 4]) {
    const key = `genie:daily:free:${genieId}`;
    const before = todayStatistics(currentRole, key);
    if (before >= 1) {
      skipped.push(genieId);
      continue;
    }
    let commandError = null;
    try {
      // 与游戏客户端一致，只传 genieId；留足服务端结算时间。
      await sendCommand(agent, 'genie_sweep', { genieId }, 10000);
    } catch (error) {
      if (error?.safetyStop) throw error;
      commandError = error;
    }

    // 服务端可能在回执超时前就已完成扫荡，必须以角色统计为准。
    let verified = false;
    let readError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await sleep(attempt === 0 ? 250 : 350);
      try {
        currentRole = await readRole(agent);
        readError = null;
        if (todayStatistics(currentRole, key) > before) {
          verified = true;
          break;
        }
      } catch (error) {
        readError = error;
      }
    }

    if (verified) {
      swept.push(genieId);
      await sleep(220);
    } else if (commandError) {
      failed.push(`${genieId}: ${commandError.message}`);
    } else if (readError) {
      failed.push(`${genieId}: 状态回读失败：${readError.message}`);
    } else {
      failed.push(`${genieId}: 返回成功但状态未更新`);
    }
  }
  return { claimedTickets, ticketFailures, swept, failed, skipped, role: currentRole };
}

function keyedValues(value) {
  if (Array.isArray(value)) return value.map((item, index) => ({ key: item?.activityId ?? item?.id ?? index, item }));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).map(([key, item]) => ({ key, item }));
}

export async function loadWeeklyActivitySnapshot(agent) {
  const response = await sendCommand(agent, 'activity_get', {}, 10000);
  const scan = scanFreeGoods(response);
  if (!scan.ok) throw new Error(scan.validation?.message || '活动数据结构已变化');
  return {
    activities: scan.activities,
    freeGoods: scan.free,
    battlePasses: freeBattlePasses(response),
    structure: scan.structure,
    loadedAt: new Date().toISOString(),
  };
}

export async function runWeeklyFreeGoods(agent) {
  let response = await sendCommand(agent, 'activity_get', {}, 10000);
  let scan = scanFreeGoods(response);
  if (!scan.ok) throw new Error(scan.validation?.message || '活动数据结构已变化');
  const beforeResponse = response;
  const pending = scan.pending;
  if (!scan.free.length) {
    return { ok: true, skipped: true, claimed: [], snapshot: activitySnapshot(scan), message: '当前活动没有明确标价为 0 的商品' };
  }
  if (!pending.length) {
    return { ok: true, skipped: true, claimed: [], snapshot: activitySnapshot(scan), message: '当前零价格商品已经全部领取' };
  }

  const claimed = [];
  const failures = [];
  for (const goods of pending) {
    try {
      await sendCommand(agent, 'activity_buystoregoods', {
        activityId: goods.activityId,
        goodsIndex: goods.goodsIndex,
        buyNum: 1,
      }, 12000);
      claimed.push(goods);
      await sleep(350);
    } catch (error) {
      if (error?.safetyStop) throw error;
      failures.push(`${goods.activityName} 商品 ${goods.goodsIndex + 1}：${error.message}`);
    }
  }

  await sleep(500);
  response = await sendCommand(agent, 'activity_get', {}, 10000);
  scan = scanFreeGoods(response);
  if (!scan.ok) throw new Error(scan.validation?.message || '领取后活动数据结构已变化');
  for (const row of verifyFreeClaims(beforeResponse, response, claimed)) {
    if (!row.verified) failures.push(`${row.activityName} 免费物品 ${row.goodsIndex + 1} 领取后状态未更新`);
  }
  const snapshot = activitySnapshot(scan);
  const claimedText = claimed.length
    ? claimed.map((goods) => `${goods.activityName}免费物品 ${goods.goodsIndex + 1}`).join('、')
    : '没有领取成功';
  return {
    ok: failures.length === 0,
    skipped: false,
    claimed,
    failures,
    snapshot,
    message: `${claimedText}${failures.length ? `；失败 ${failures.length} 项` : ''}`,
  };
}

function activitySnapshot(scan) {
  return {
    activities: scan.activities,
    freeGoods: scan.free,
    structure: scan.structure,
    loadedAt: new Date().toISOString(),
  };
}

export const LEGION_PEARL_GOODS_ID = 6;
export const LEGION_PEARL_DEFAULT_PRICE = 40;

export async function loadLegionPearlState(agent) {
  const response = await sendCommand(agent, 'legion_storegoodslist', {}, 12000);
  const purchaseCounts = response?.buyGoods ?? response?.purchaseMap ?? response?.buyMap ?? {};
  const purchaseCount = Number(purchaseCounts?.[LEGION_PEARL_GOODS_ID] ?? purchaseCounts?.[String(LEGION_PEARL_GOODS_ID)] ?? 0) || 0;
  return {
    available: true,
    catalogAvailable: false,
    goods: {
      id: LEGION_PEARL_GOODS_ID,
      name: '四圣宝珠碎片',
      price: LEGION_PEARL_DEFAULT_PRICE,
      paid: true,
    },
    bought: purchaseCount > 0,
    purchaseCount,
    readOnly: false,
    reason: '',
    loadedAt: new Date().toISOString(),
  };
}

export async function runWeeklyLegionPearl(agent, options = {}) {
  const enabled = options?.enabled === true || options?.buy === true;
  if (!enabled) {
    return {
      ok: true,
      skipped: true,
      readOnly: true,
      snapshot: null,
      message: '四圣宝珠碎片默认不买；可在周活动卡片中手动开启购买',
    };
  }
  const snapshot = await loadLegionPearlState(agent);
  if (snapshot.bought) {
    return { ok: true, skipped: true, snapshot, message: '本周四圣宝珠碎片已经购买' };
  }
  try {
    await sendCommand(agent, 'legion_storebuygoods', { id: LEGION_PEARL_GOODS_ID }, 12000);
  } catch (error) {
    if (error?.safetyStop) throw error;
    const message = error?.message || String(error);
    if (/购买数量超出上限|超出上限/.test(message)) {
      return { ok: true, skipped: true, snapshot, message: '本周四圣宝珠碎片已经购买' };
    }
    return { ok: false, skipped: false, snapshot, message: `购买四圣宝珠碎片失败：${message}` };
  }
  await sleep(350);
  const after = await loadLegionPearlState(agent);
  const verified = after.purchaseCount > snapshot.purchaseCount || after.bought;
  return {
    ok: verified,
    skipped: false,
    snapshot: after,
    message: verified ? '已购买本周四圣宝珠碎片 ×1' : '购买请求已发送，但未确认购买次数更新',
  };
}

const EVOTOWER_KEY_ITEM_ID = 37001;
const EVOTOWER_MERGE_ACT_TYPES = Object.freeze([5, 1, 2, 3, 4, 6, 7, 8, 9, 10]);

function mergeboxRoot(state) {
  if (state?.mergeBox && typeof state.mergeBox === 'object') return state.mergeBox;
  if (state?.body?.mergeBox && typeof state.body.mergeBox === 'object') return state.body.mergeBox;
  if (state?.data?.mergeBox && typeof state.data.mergeBox === 'object') return state.data.mergeBox;
  if (state?.gridMap || state?.itemList || state?.gridList) return state;
  return null;
}

function mergePathPosition(path) {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const value = Number(path[index]);
    if (Number.isInteger(value)) return value;
  }
  return -1;
}

export function mergeItemsFromState(state) {
  const root = mergeboxRoot(state);
  if (!root) return [];

  const found = [];
  const seenNodes = new Set();
  function walk(node, path = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 7 || found.length >= 500 || seenNodes.has(node)) return;
    seenNodes.add(node);

    const data = node.item && typeof node.item === 'object' ? node.item : node;
    const itemId = Number(data.itemId ?? data.goodsId ?? data.id ?? 0);
    const gridItemId = Number(data.gridItemId ?? data.gridId ?? data.mergeItemId ?? 0);
    const isMergeCell = data.gridConfId != null
      || data.gridType != null
      || data.isLock != null
      || node.pos != null
      || node.position != null
      || node.index != null
      || data.pos != null
      || data.position != null
      || data.index != null;
    if ((itemId > 0 || gridItemId > 0) && isMergeCell) {
      const explicitPosition = node.pos ?? node.position ?? node.index
        ?? data.pos ?? data.position ?? data.index;
      const position = Number(explicitPosition ?? mergePathPosition(path));
      if (Number.isInteger(position)) {
        found.push({
          ...data,
          pos: position,
          itemId: itemId || gridItemId,
          gridItemId,
          level: Number(data.level ?? data.lv ?? 1),
        });
      }
    }

    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') walk(value, [...path, key], depth + 1);
    }
  }
  walk(root);

  const unique = new Map();
  for (const item of found) {
    unique.set(`${item.pos}:${item.itemId}:${item.gridItemId}:${item.level}`, item);
  }
  return [...unique.values()];
}

function isEvotowerKeyItem(item) {
  return Number(item?.itemId) === EVOTOWER_KEY_ITEM_ID
    || Number(item?.gridItemId) === EVOTOWER_KEY_ITEM_ID;
}

function mergeContextScore(context) {
  const root = mergeboxRoot(context?.state) || {};
  const items = context?.items || mergeItemsFromState(context?.state);
  let score = 0;
  if (items.some(isEvotowerKeyItem)) score += 10000;
  if (Number(root.actId || 0) > 0) score += 100;
  score += Math.min(50, items.length);
  if (root.freeEnergy != null || root.freeEnergyTime != null || root.nextFreeEnergyTime != null) score += 30;
  if (root.taskMap || root.mergeTask || root.mergeProgress) score += 20;
  if (Number(context?.actType) === 5) score += 1;
  return score;
}

async function loadMergeState(agent, actType) {
  return sendCommand(agent, 'mergebox_getinfo', { actType }, 12000);
}

async function discoverEvotowerMergeContext(agent) {
  const contexts = [];
  for (const actType of EVOTOWER_MERGE_ACT_TYPES) {
    let state;
    try {
      state = await loadMergeState(agent, actType);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (isConnectionFailure(error, agent)) throw error;
      continue;
    }
    const root = mergeboxRoot(state);
    if (!root) continue;
    const items = mergeItemsFromState(state);
    if (Number(root.actId || 0) <= 0 && !root.gridMap && !items.length) continue;
    contexts.push({ actType, state, root, items });
    if (items.some(isEvotowerKeyItem)) break;
  }
  return contexts.sort((left, right) => mergeContextScore(right) - mergeContextScore(left))[0] || null;
}

function taskNodesFromState(state) {
  const found = [];
  const seen = new Set();
  function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > 5 || found.length >= 80) return;
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object' && /task|progress|mission/i.test(key)) {
        for (const { item } of keyedValues(value)) {
          if (!item || typeof item !== 'object' || seen.has(item)) continue;
          seen.add(item);
          const taskId = Number(item.taskId ?? item.id ?? item.missionId ?? 0);
          if (taskId > 0) found.push({ ...item, taskId });
        }
      }
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  }
  walk(state, 0);
  return found;
}

function completedUnclaimedTaskIds(state) {
  return taskNodesFromState(state).filter((task) => {
    const stateText = String(task.state ?? task.status ?? '').toLowerCase();
    if (/claimed|received|已领取/.test(stateText)) return false;
    const complete = task.complete ?? task.finished ?? task.received;
    if (complete === true || complete === -1 || complete === '-1') return true;
    const progress = Number(task.progress ?? task.current ?? task.num ?? 0);
    const target = Number(task.target ?? task.max ?? task.total ?? 1);
    return target > 0 && progress >= target;
  }).map((task) => task.taskId);
}

async function claimEvotowerLegionKeys(agent, state, failures) {
  const parsed = [...new Set(completedUnclaimedTaskIds(state))].filter((id) => id >= 4 && id <= 9);
  const taskIds = parsed.length ? parsed : [4, 5, 6, 7, 8, 9];
  const claimed = [];
  for (const taskId of taskIds) {
    try {
      await sendCommand(agent, 'evotower_claimlegiontask', { taskId }, 12000);
      claimed.push(taskId);
      await sleep(250);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (!/未完成|未达成|已领取|不存在|没有|不可领取|not/i.test(String(error.message || ''))) {
        failures.push(`俱乐部任务 ${taskId}：${error.message}`);
      }
    }
  }
  return claimed;
}

async function claimEvotowerFreeEnergy(agent, context) {
  try {
    await sendCommand(agent, 'mergebox_claimfreeenergy', { actType: context.actType }, 12000);
    return { claimed: true, actType: context.actType, message: '已领取怪异塔免费钥匙' };
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (/未到|暂无可|冷却|已领取|上限|not/i.test(String(error.message || ''))) {
      return { claimed: false, actType: context.actType, message: '免费钥匙尚未到领取时间或已经领取' };
    }
    throw error;
  }
}

async function useEvotowerKeys(agent, failures, context) {
  let used = 0;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let state;
    try {
      state = await loadMergeState(agent, context.actType);
    } catch (error) {
      if (error?.safetyStop) throw error;
      throw error;
    }
    const key = mergeItemsFromState(state).find((item) => isEvotowerKeyItem(item) && item.pos >= 0 && !item.isLock);
    if (!key) break;
    try {
      await sendCommand(agent, 'mergebox_useboxitem', { pos: key.pos, actType: context.actType }, 12000);
      used += 1;
      await sleep(250);
    } catch (error) {
      if (error?.safetyStop) throw error;
      failures.push(`使用免费钥匙：${error.message}`);
      break;
    }
  }
  return used;
}

async function mergeEvotowerItems(agent, failures, context) {
  let autoMerged = 0;
  try {
    await sendCommand(agent, 'mergebox_automergeitem', { actType: context.actType }, 12000);
    autoMerged = 1;
    await sleep(350);
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (!/未解锁|没有可|无可合成|not/i.test(String(error.message || ''))) failures.push(`自动合成：${error.message}`);
  }

  let manualMerged = 0;
  for (let round = 0; round < 80; round += 1) {
    const items = mergeItemsFromState(await loadMergeState(agent, context.actType))
      .filter((item) => item.pos >= 0 && item.gridItemId > 0 && !isEvotowerKeyItem(item) && !item.isLock);
    const pairs = new Map();
    let pair = null;
    for (const item of items) {
      const pairKey = `${item.gridItemId}:${item.level}`;
      const first = pairs.get(pairKey);
      if (first) {
        pair = [first, item];
        break;
      }
      pairs.set(pairKey, item);
    }
    if (!pair) break;
    try {
      await sendCommand(agent, 'mergebox_mergeitem', {
        actType: context.actType,
        sourcePos: pair[0].pos,
        targetPos: pair[1].pos,
      }, 12000);
      manualMerged += 1;
      await sleep(220);
    } catch (error) {
      if (error?.safetyStop) throw error;
      failures.push(`手动合成：${error.message}`);
      break;
    }
  }
  return { autoMerged, manualMerged };
}

async function claimMergeProgressRewards(agent, state, failures, context) {
  const parsedTaskIds = [...new Set(completedUnclaimedTaskIds(state))].filter((id) => id > 0 && id <= 30);
  const taskIds = parsedTaskIds.length ? parsedTaskIds : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  let mergeClaims = 0;
  for (const taskId of taskIds) {
    try {
      await sendCommand(agent, 'mergebox_claimmergeprogress', { actType: context.actType, taskId }, 10000);
      mergeClaims += 1;
      await sleep(180);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (!/未完成|未达成|已领取|不存在|没有|不可领取|not/i.test(String(error.message || ''))) {
        failures.push(`合成任务 ${taskId}：${error.message}`);
      }
    }
  }

  let costClaimed = false;
  try {
    await sendCommand(agent, 'mergebox_claimcostprogress', { actType: context.actType }, 10000);
    costClaimed = true;
  } catch (error) {
    if (error?.safetyStop) throw error;
    if (!/未完成|未达成|已领取|不存在|没有|不可领取|not/i.test(String(error.message || ''))) {
      failures.push(`合成消耗奖励：${error.message}`);
    }
  }
  return { mergeClaims, costClaimed };
}

export async function runEvotowerKeyRoutine(agent) {
  const tower = await getEvotowerState(agent);
  if (!tower.available) {
    return { ok: true, skipped: true, message: '怪异咸将塔本周未开放，钥匙与合成已跳过' };
  }

  const failures = [];
  let freeEnergy;
  let mergeUnavailable = false;
  let context = await discoverEvotowerMergeContext(agent);
  if (!context) {
    mergeUnavailable = true;
    freeEnergy = { claimed: false, message: '怪异塔合成盘当前未开放' };
  } else {
    try {
      freeEnergy = await claimEvotowerFreeEnergy(agent, context);
    } catch (error) {
      if (/活动未开放|未开放|actType|参数/i.test(String(error.message || ''))) {
        mergeUnavailable = true;
        freeEnergy = { claimed: false, message: '怪异塔合成盘当前未开放' };
      } else {
        failures.push(`免费钥匙：${error.message}`);
        freeEnergy = { claimed: false };
      }
    }
  }

  let legionTaskIds = [];
  try {
    legionTaskIds = await claimEvotowerLegionKeys(agent, tower.raw || tower.evoTower, failures);
  } catch (error) {
    failures.push(`俱乐部任务钥匙：${error.message}`);
  }

  let state;
  if (!mergeUnavailable && context) {
    try {
      state = await loadMergeState(agent, context.actType);
    } catch (error) {
      if (error?.safetyStop) throw error;
      if (!/活动未开放|未开放|actType|参数/i.test(String(error.message || ''))) throw error;
      mergeUnavailable = true;
    }
  }
  if (mergeUnavailable || !state) {
    const message = `免费钥匙${freeEnergy.claimed ? '已领取' : '未领取'}，俱乐部任务钥匙已领取 ${legionTaskIds.length} 项；合成盘当前未开放`;
    return { ok: failures.length === 0, skipped: false, failures, freeEnergy, legionTaskIds, message };
  }

  const usedKeys = await useEvotowerKeys(agent, failures, context);
  const merge = await mergeEvotowerItems(agent, failures, context);
  state = await loadMergeState(agent, context.actType);
  const rewards = await claimMergeProgressRewards(agent, state, failures, context);
  return {
    ok: failures.length === 0,
    skipped: false,
    failures,
    freeEnergy,
    legionTaskIds,
    mergeActType: context.actType,
    usedKeys,
    ...merge,
    ...rewards,
    message: `免费钥匙${freeEnergy.claimed ? '已领取' : '未到时间'}；俱乐部任务钥匙领取 ${legionTaskIds.length} 项；使用免费钥匙 ${usedKeys} 把；合成 ${merge.autoMerged + merge.manualMerged} 轮；领取合成任务奖励 ${rewards.mergeClaims + (rewards.costClaimed ? 1 : 0)} 项${failures.length ? `；${failures.length} 项失败` : ''}`,
  };
}

export const CHALLENGE_ACTIONS = Object.freeze([
  { key: 'normalTower', label: '普通咸将塔（安全上限 300 次）' },
  { key: 'evoTower', label: '怪异咸将塔（安全上限 100 次）' },
  { key: 'evoTowerKeys', label: '怪异塔免费钥匙、合成与奖励' },
  { key: 'dailyBoss', label: '每日咸王考验（每次 1 次）' },
  { key: 'arena', label: '竞技场挑战（场次可设置）' },
  { key: 'battlePass', label: '动态通行证免费奖励领取' },
  { key: 'genieSweep', label: '灯神四阵营免费扫荡' },
  { key: 'genieTickets', label: '领取 3 次免费扫荡魔毯' },
  { key: 'legionBossFree', label: '俱乐部 BOSS 免费 2 次' },
]);

export function createDefaultChallengeActions() {
  const enabled = new Set(['arena', 'battlePass', 'genieSweep', 'genieTickets', 'legionBossFree']);
  return Object.fromEntries(CHALLENGE_ACTIONS.map((item) => [item.key, enabled.has(item.key)]));
}

const LEGION_FREE_BOSS_ATTACKS = 2;

function startOfLocalDay() {
  return Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
}

function todayStatistics(role, key) {
  const dayStart = startOfLocalDay();
  const touchedAt = Number(role?.statisticsTime?.[key] || 0);
  return touchedAt >= dayStart ? Math.max(0, Number(role?.statistics?.[key] || 0)) : 0;
}

async function readLegionInfo(agent) {
  const body = await sendCommand(agent, 'legion_getinfo', {}, 12000);
  return body.info || {};
}

export async function runLegionSignIn(agent, role) {
  const info = await readLegionInfo(agent);
  if (!info.id) return { ok: true, skipped: true, message: '当前角色未加入俱乐部' };
  const signedAt = Number(role?.statisticsTime?.['legion:sign:in'] || 0);
  if (signedAt >= startOfLocalDay()) {
    return { ok: true, skipped: true, message: '今天已签到' };
  }
  try {
    await sendCommand(agent, 'legion_signin', {}, 12000);
    return { ok: true, skipped: false, message: '俱乐部签到完成' };
  } catch (error) {
    // 部分服务器完成签到后不回 legion_signinresp，只同步角色状态。
    try {
      const latest = await readRole(agent);
      if (Number(latest?.statisticsTime?.['legion:sign:in'] || 0) >= startOfLocalDay()) {
        return { ok: true, skipped: false, message: '俱乐部签到完成' };
      }
    } catch {}
    throw error;
  }
}

export async function runLegionFreeBoss(agent, role, limit = LEGION_FREE_BOSS_ATTACKS) {
  const info = await readLegionInfo(agent);
  if (!info.id) return { ok: true, skipped: true, attacks: 0, message: '当前角色未加入俱乐部' };

  const used = Math.min(LEGION_FREE_BOSS_ATTACKS, todayStatistics(role, 'legion:boss'));
  const remaining = Math.max(0, Math.min(LEGION_FREE_BOSS_ATTACKS, limit) - used);
  if (!remaining) return { ok: true, skipped: true, attacks: 0, used, message: '今天的 2 次免费挑战已完成' };
  if (!info.currentBoss?.bossId) return { ok: true, skipped: true, attacks: 0, used, message: '当前没有可挑战的俱乐部 BOSS' };

  let attacks = 0;
  let latestRole = role;
  for (let index = 0; index < remaining; index += 1) {
    const before = todayStatistics(latestRole, 'legion:boss');
    try {
      await sendCommand(agent, 'fight_startlegionboss', {}, 15000);
      attacks += 1;
    } catch (error) {
      await sleep(700);
      try { latestRole = await readRole(agent); } catch {}
      if (todayStatistics(latestRole, 'legion:boss') <= before) throw error;
      attacks += 1;
    }
    await sleep(450);
    try { latestRole = await readRole(agent); } catch {}
  }

  const usedAfter = Math.min(LEGION_FREE_BOSS_ATTACKS, todayStatistics(latestRole, 'legion:boss'));
  return {
    ok: true,
    skipped: false,
    attacks,
    used: usedAfter,
    message: `免费挑战完成 ${attacks} 次，今日进度 ${usedAfter}/${LEGION_FREE_BOSS_ATTACKS}`,
  };
}

export async function runLegionDaily(agent, role) {
  const items = [];
  try {
    const result = await runLegionSignIn(agent, role);
    items.push({ key: 'legionSignIn', label: '俱乐部签到', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'legionSignIn', label: '俱乐部签到', ok: false, message: error.message });
  }
  try {
    const result = await runLegionFreeBoss(agent, role);
    items.push({ key: 'legionBossFree', label: '俱乐部免费 BOSS', ok: result.ok, message: result.message });
  } catch (error) {
    items.push({ key: 'legionBossFree', label: '俱乐部免费 BOSS', ok: false, message: error.message });
  }

  const failed = items.filter((item) => !item.ok);
  let latestRole = role;
  try { latestRole = await readRole(agent); } catch {}
  return {
    ok: failed.length === 0,
    status: failed.length ? '部分完成' : '成功',
    detail: failed.length ? `俱乐部日常失败 ${failed.length} 项` : items.map((item) => item.message).join('；'),
    items,
    role: latestRole,
  };
}

export async function runChallengeActions(agent, role, options = {}) {
  const settings = { ...createDefaultChallengeActions(), ...options };
  const arenaCount = normalizeArenaCount(options.arenaCount);
  const controlOptions = {
    signal: options.signal,
    isPaused: options.isPaused,
    onPaused: options.onPaused,
    onResumed: options.onResumed,
  };
  const items = [];

  if (settings.normalTower) {
    try {
      const climbed = await runTower(agent, role, controlOptions);
      items.push({ key: 'normalTower', label: '咸将塔', ok: true, message: `自动完成 ${climbed} 次（安全上限 300 次）` });
    } catch (error) {
      if (error?.cancelled) throw error;
      items.push({ key: 'normalTower', label: '咸将塔', ok: false, message: error.message });
    }
  }

  if (settings.evoTower) {
    try {
      const result = await runEvotower(agent, controlOptions);
      items.push({ key: 'evoTower', label: '怪异咸将塔', ok: result.ok, message: result.message });
    } catch (error) {
      if (error?.cancelled) throw error;
      items.push({ key: 'evoTower', label: '怪异咸将塔', ok: false, message: error.message });
    }
  }

  if (settings.evoTowerKeys) {
    try {
      const result = await runEvotowerKeyRoutine(agent);
      items.push({ key: 'evoTowerKeys', label: '怪异塔钥匙与合成', ok: result.ok, message: result.message });
    } catch (error) {
      items.push({ key: 'evoTowerKeys', label: '怪异塔钥匙与合成', ok: false, message: error.message });
    }
  }

  if (settings.legionBossFree) {
    try {
      const result = await runLegionFreeBoss(agent, role);
      items.push({ key: 'legionBossFree', label: '俱乐部 BOSS', ok: result.ok, message: result.message });
    } catch (error) {
      items.push({ key: 'legionBossFree', label: '俱乐部 BOSS', ok: false, message: error.message });
    }
  }

  if (settings.dailyBoss) {
    try {
      const result = await runDailyBoss(agent, role, 3);
      items.push({
        key: 'dailyBoss',
        label: '每日咸王考验',
        ok: result.ok,
        readOnly: false,
        message: result.message,
      });
    } catch (error) {
      items.push({ key: 'dailyBoss', label: '每日咸王考验', ok: false, message: error.message });
    }
  }

  if (settings.arena) {
    try {
      const progress = arenaRemainingToGoal(role, arenaCount);
      const completed = progress.remaining ? await runArena(agent, progress.remaining) : 0;
      const current = Math.min(arenaCount, progress.current + completed);
      items.push({
        key: 'arena',
        label: '竞技场挑战',
        ok: current >= arenaCount,
        message: progress.remaining
          ? `完成 ${completed}/${progress.remaining} 场，今日目标 ${current}/${arenaCount}`
          : `今日竞技场已达到设置目标 ${arenaCount} 场`,
      });
    } catch (error) {
      items.push({ key: 'arena', label: '竞技场挑战', ok: false, message: error.message });
    }
  }

  if (settings.battlePass) {
    try {
      const result = await claimBattlePassRewards(agent);
      items.push({
        key: 'battlePass',
        label: '通行证奖励',
        ok: result.failures.length === 0,
        message: result.message,
      });
    } catch (error) {
      items.push({ key: 'battlePass', label: '通行证奖励', ok: false, message: error.message });
    }
  }

  if (settings.genieSweep || settings.genieTickets) {
    try {
      const result = await runGenieDaily(agent, role, {
        claimTickets: settings.genieTickets,
        sweep: settings.genieSweep,
      });
      if (settings.genieTickets) {
        const ticketMessage = result.ticketFailures.length
          ? `${result.claimedTickets ? `已确认领取 ${result.claimedTickets} 次；` : ''}${result.ticketFailures.join('；')}`
          : result.claimedTickets
            ? `已确认领取 ${result.claimedTickets} 次，今日免费额度 3/3`
            : '今日 3 次免费扫荡魔毯已领取';
        items.push({ key: 'genieTickets', label: '扫荡魔毯', ok: result.ticketFailures.length === 0, message: ticketMessage });
      }
      if (settings.genieSweep) {
        const completed = result.swept.length + result.skipped.length;
        const summary = result.swept.length
          ? `本次完成 ${result.swept.length} 个，今日共 ${completed}/4`
          : completed
            ? `今日已完成 ${completed}/4`
            : '';
        items.push({
          key: 'genieSweep',
          label: '灯神四阵营扫荡',
          ok: result.failed.length === 0,
          message: summary || result.failed.length
            ? `${summary}${result.failed.length ? `${summary ? '，' : ''}${result.failed.length} 个失败` : ''}`
            : '四个阵营今天的免费扫荡已完成',
        });
      }
    } catch (error) {
      items.push({ key: 'genie', label: '灯神挑战', ok: false, message: error.message });
    }
  }

  let latestRole = role;
  try {
    latestRole = await readRole(agent);
  } catch {
    // 保留执行前的角色快照。
  }
  const failed = items.filter((item) => !item.ok);
  const detail = items.length === 1
    ? items[0].message
    : failed.length
      ? `完成 ${items.length - failed.length} 项，失败 ${failed.length} 项`
      : `完成 ${items.length} 项活动挑战`;
  return {
    ok: failed.length === 0,
    status: failed.length ? (failed.length === items.length ? '失败' : '部分完成') : '成功',
    detail,
    items,
    role: latestRole,
  };
}

function normalizeQuestionText(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
}

export const STUDY_ANSWER_FEEDBACK_KEY = 'xyzwStudyAnswerFeedbackV1';
export const STUDY_CUSTOM_ANSWERS_KEY = 'xyzwStudyCustomAnswersV1';

function studyStorage(storageOverride) {
  if (storageOverride) return storageOverride;
  try { return globalThis.localStorage || null; } catch { return null; }
}

function studyStorageValue(key, storageOverride) {
  const storage = studyStorage(storageOverride);
  if (!storage) return [];
  try {
    const value = JSON.parse(storage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeStudyStorageValue(key, value, storageOverride) {
  const storage = studyStorage(storageOverride);
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function studyQuestionFingerprint(text) {
  let hash = 2166136261;
  for (const char of String(text || '')) {
    hash ^= char.codePointAt(0) || 0;
    hash = Math.imul(hash, 16777619);
  }
  return `q_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function studyOptionsFrom(question) {
  const raw = question?.options
    ?? question?.option
    ?? question?.answers
    ?? question?.answerList
    ?? question?.choices
    ?? [];
  const rows = Array.isArray(raw)
    ? raw.map((item) => (typeof item === 'string' ? item : item?.text ?? item?.name ?? item?.title ?? ''))
    : raw && typeof raw === 'object'
      ? Object.values(raw).map((item) => (typeof item === 'string' ? item : item?.text ?? item?.name ?? item?.title ?? ''))
      : [];
  return rows.map((item) => String(item || '').trim().slice(0, 160)).filter(Boolean).slice(0, 8);
}

export function loadStudyAnswerFeedback({ storageOverride } = {}) {
  return studyStorageValue(STUDY_ANSWER_FEEDBACK_KEY, storageOverride)
    .map((row) => {
      const question = String(row?.question || '').trim().slice(0, 500);
      const key = String(row?.key || studyQuestionFingerprint(normalizeQuestionText(question))).trim();
      if (!question || !key) return null;
      return {
        key,
        questionId: row?.questionId ?? null,
        question,
        options: Array.isArray(row?.options) ? row.options.map((item) => String(item || '').slice(0, 160)).filter(Boolean).slice(0, 8) : [],
        createdAt: Number(row?.createdAt || 0),
      };
    })
    .filter(Boolean)
    .slice(0, 200);
}

export function recordUnknownStudyQuestions(questions, { storageOverride } = {}) {
  const current = loadStudyAnswerFeedback({ storageOverride });
  const byKey = new Map(current.map((row) => [row.key, row]));
  for (const question of questions || []) {
    const text = String(question?.question || '').trim();
    const normalized = normalizeQuestionText(text);
    if (!text || !normalized) continue;
    const key = studyQuestionFingerprint(normalized);
    byKey.set(key, {
      key,
      questionId: question?.id ?? null,
      question: text.slice(0, 500),
      options: studyOptionsFrom(question),
      createdAt: Date.now(),
    });
  }
  const rows = [...byKey.values()].slice(-200);
  writeStudyStorageValue(STUDY_ANSWER_FEEDBACK_KEY, rows, storageOverride);
  return rows;
}

export function completeStudyAnswerFeedback(key, answer, { storageOverride } = {}) {
  const option = Math.floor(Number(answer));
  if (!Number.isFinite(option) || option < 1 || option > 8) throw new Error('补录答案必须选择 1–8 之间的选项');
  const pending = loadStudyAnswerFeedback({ storageOverride });
  const entry = pending.find((row) => row.key === String(key || ''));
  if (!entry) throw new Error('待补录题目不存在或已经处理');
  const custom = studyStorageValue(STUDY_CUSTOM_ANSWERS_KEY, storageOverride)
    .filter((row) => normalizeQuestionText(row?.name) !== normalizeQuestionText(entry.question));
  custom.push({ name: entry.question, value: option, updatedAt: Date.now() });
  writeStudyStorageValue(STUDY_CUSTOM_ANSWERS_KEY, custom.slice(-500), storageOverride);
  writeStudyStorageValue(
    STUDY_ANSWER_FEEDBACK_KEY,
    pending.filter((row) => row.key !== entry.key),
    storageOverride,
  );
  return { entry: { ...entry, answer: option }, pending: loadStudyAnswerFeedback({ storageOverride }) };
}

export function removeStudyAnswerFeedback(key, { storageOverride } = {}) {
  const rows = loadStudyAnswerFeedback({ storageOverride });
  const next = rows.filter((row) => row.key !== String(key || ''));
  writeStudyStorageValue(STUDY_ANSWER_FEEDBACK_KEY, next, storageOverride);
  return next;
}

function questionSimilarity(left, right) {
  const a = Array.from(left || '');
  const b = Array.from(right || '');
  if (!a.length || !b.length) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = current;
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

function answerForStudyQuestion(question, { storageOverride } = {}) {
  const text = normalizeQuestionText(typeof question === 'string' ? question : question?.question);
  if (!text) return null;
  const customAnswers = studyStorageValue(STUDY_CUSTOM_ANSWERS_KEY, storageOverride)
    .filter((entry) => Number(entry?.value) > 0 && normalizeQuestionText(entry?.name))
    .map((entry) => ({ ...entry, value: Number(entry.value) }));
  const answers = [...customAnswers, ...ANSWER_BANK];
  const exact = answers.find((entry) => normalizeQuestionText(entry?.name) === text);
  if (exact) return Number(exact.value) > 0 ? Number(exact.value) : null;
  const fuzzy = answers.find((entry) => {
    const name = normalizeQuestionText(entry?.name);
    return name && (name.includes(text) || text.includes(name));
  });
  if (fuzzy) return Number(fuzzy.value) > 0 ? Number(fuzzy.value) : null;
  let best = null;
  let bestScore = 0;
  for (const entry of answers) {
    const score = questionSimilarity(text, normalizeQuestionText(entry?.name));
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return bestScore >= 0.9 && Number(best?.value) > 0 ? Number(best.value) : null;
}

function studyQuestionsFrom(payload) {
  const body = payload?.body || payload || {};
  const role = body.role || {};
  const candidates = [
    body.questionList,
    body.questions,
    body.study?.questionList,
    body.study?.question,
    body.study?.questions,
    role.study?.questionList,
    role.study?.question,
    role.study?.questions,
  ];
  const list = candidates.find((item) => Array.isArray(item) && item.length);
  if (!list) return [];
  return list
    .map((item) => {
      const source = item?.question && typeof item.question === 'object' ? item.question : item || {};
      return {
        ...source,
        id: source.id ?? source.questionId ?? item?.questionId ?? item?.id,
        question: source.question ?? source.name ?? source.title ?? source.text ?? item?.question,
        options: studyOptionsFrom(source),
        state: source.state ?? item?.state,
      };
    })
    .filter((item) => item && item.id != null && item.question);
}

function studyIdFrom(payload, fallbackRole) {
  const body = payload?.body || payload || {};
  return body.id
    || body.studyId
    || body.studyid
    || body.role?.study?.id
    || body.study?.id
    || fallbackRole?.study?.id;
}

function completedStudyToday(study) {
  const beginTime = Number(study?.beginTime || 0) * 1000;
  if (!beginTime || Number(study?.dailyMaxCorrectNum || 0) < 10) return false;
  const played = new Date(beginTime);
  const now = new Date();
  return played.getFullYear() === now.getFullYear()
    && played.getMonth() === now.getMonth()
    && played.getDate() === now.getDate();
}

export async function runTriviaChallenge(agent, role, options = {}) {
  let currentRole = role;
  const initialTaskStates = Object.values(currentRole?.study?.taskComplete || {});
  const rewardsAlreadyClaimed = initialTaskStates.length > 0
    && initialTaskStates.every((value) => value === 'claimed');
  // 10/10 和 claimed 可能是往期状态；只有 beginTime 是今天且 10/10 才算今天已完成。
  const needsPlay = !rewardsAlreadyClaimed && !completedStudyToday(currentRole?.study);
  let answered = 0;
  let questionCount = 0;
  let started = false;
  let responseCommand = null;

  if (needsPlay) {
    const startedGame = await pageTransport(agent).sendPush('study_startgame', 'studyresp', {}, 15000);
    const payload = startedGame.payload;
    responseCommand = startedGame.responseCommand;
    started = true;
    currentRole = payload?.body?.role || payload?.role || currentRole;
    const studyId = studyIdFrom(payload, currentRole);
    const questions = studyQuestionsFrom(payload);
    questionCount = questions.length;
    if (!studyId) throw new Error('开始答题后没有获取到答题场次');
    if (!questions.length) {
      const studyKeys = Object.keys(payload?.body?.role?.study || payload?.body?.study || payload?.body || {}).slice(0, 12);
      throw new Error(`开始答题后没有解析到题目（${responseCommand}，字段：${studyKeys.join(', ') || '空'}）`);
    }
    const prepared = questions.map((question) => ({
      question,
      answer: answerForStudyQuestion(question, { storageOverride: options.storageOverride }),
    }));
    const unknown = prepared.filter((row) => !row.answer).map((row) => row.question);
    if (unknown.length) {
      recordUnknownStudyQuestions(unknown, { storageOverride: options.storageOverride });
      throw new StudyAnswerNeedsReviewError(unknown);
    }
    for (const row of prepared) {
      await pageTransport(agent).sendNoWait('study_answer', {
        id: studyId,
        option: [row.answer],
        questionId: [row.question.id],
      });
      answered += 1;
      await sleep(120);
    }
    await sleep(700);
    currentRole = await readRole(agent);
  }

  let claimAttempts = 0;
  if (!rewardsAlreadyClaimed) {
    for (let rewardId = 1; rewardId <= 10; rewardId += 1) {
      await pageTransport(agent).sendNoWait('study_claimreward', { rewardId });
      claimAttempts += 1;
      await sleep(120);
    }
    await sleep(500);
    currentRole = await readRole(agent);
  }
  const correct = Number(currentRole.study?.maxCorrectNum || 0);
  const dailyCorrect = Number(currentRole.study?.dailyMaxCorrectNum || 0);
  const finalTaskStates = Object.values(currentRole.study?.taskComplete || {});
  const allRewardsClaimed = finalTaskStates.length > 0 && finalTaskStates.every((value) => value === 'claimed');
  const completed = rewardsAlreadyClaimed || (needsPlay ? dailyCorrect >= 10 : (dailyCorrect >= 10 || allRewardsClaimed));
  return {
    ok: completed,
    started,
    answered,
    claimed: claimAttempts,
    unknownAnswers: 0,
    correct,
    dailyMaxCorrectNum: dailyCorrect,
    questionCount,
    responseCommand,
    skipped: rewardsAlreadyClaimed || !needsPlay,
    detail: rewardsAlreadyClaimed
      ? '本周冲关奖励已全部领取，未重复答题或领取'
      : !needsPlay
        ? `今天已经完成 ${dailyCorrect}/10，未重复消耗答题次数`
      : completed
        ? `收到并提交 ${answered}/${questionCount || answered} 题，今日最高 ${dailyCorrect}/10，已发送 ${claimAttempts} 个奖励领取请求`
        : `收到并提交 ${answered}/${questionCount || answered} 题，今日最高 ${dailyCorrect}/10`,
    role: currentRole,
  };
}

export const DAILY_TASKS = Object.freeze([
  {
    id: 1,
    label: '登录 1 次游戏',
    target: 1,
    unit: '次',
    automatic: true,
    executable: false,
    cost: '自动完成',
    description: '连接角色后由游戏自动记录，无需额外操作。',
  },
  {
    id: 2,
    label: '分享 1 次游戏',
    target: 1,
    unit: '次',
    executable: true,
    cost: '无物资消耗',
    description: '发送游戏分享回调，不领取分享卡片。',
    quantityLabel: '分享次数',
    defaultQuantity: 1,
    maxQuantity: 1,
  },
  {
    id: 3,
    label: '赠送好友 3 次金币',
    target: 3,
    unit: '次',
    executable: true,
    batch: true,
    cost: '会消耗金币',
    description: '一次批量赠送命令通常可完成整项；请确认愿意消耗金币。',
    quantityLabel: '赠送命令次数',
    defaultQuantity: 1,
    maxQuantity: 1,
  },
  {
    id: 4,
    label: '进行 2 次招募',
    target: 2,
    unit: '次',
    executable: true,
    cost: '第 1 次免费，第 2 次会消耗招募令',
    description: '默认执行 1 次免费招募；主动在下拉框选择 2 次时，第 2 次会消耗招募令。',
    quantityLabel: '招募次数',
    defaultQuantity: 1,
    maxQuantity: 2,
    safeFillQuantity: 1,
  },
  {
    id: 5,
    label: '领取 5 次挂机收获',
    target: 5,
    unit: '次',
    executable: true,
    cost: '无物资消耗',
    description: '按缺口重复领取挂机奖励，可完成度由游戏当前可领次数决定。',
    quantityLabel: '领取次数',
    defaultQuantity: 1,
    maxQuantity: 5,
  },
  {
    id: 6,
    label: '每日点金 3 次',
    target: 3,
    unit: '次',
    executable: true,
    noReply: true,
    cost: '使用免费点金次数',
    description: '使用免费点金指令，服务器只回状态同步、不回命令回执。',
    quantityLabel: '点金次数',
    defaultQuantity: 1,
    maxQuantity: 3,
  },
  {
    id: 7,
    label: '开启每日宝箱',
    target: 3,
    unit: '个',
    executable: true,
    cost: '消耗宝箱',
    description: '每次默认开启 10 个宝箱；自定义模式可直接填写本次开箱数量。',
    quantityLabel: '本次开箱数量',
    quantityUnit: '个',
    defaultQuantity: 10,
    maxQuantity: 99,
    quantityIsResourceAmount: true,
  },
  {
    id: 12,
    label: '按黑市规则购买',
    target: 1,
    unit: '次',
    executable: true,
    cost: '按黑市规则消耗货币',
    description: '使用任务页中配置的黑市购买与免费刷新规则。',
    quantityLabel: '执行轮次',
    defaultQuantity: 1,
    maxQuantity: 1,
  },
  {
    id: 13,
    label: '竞技场挑战',
    target: 3,
    unit: '场',
    executable: true,
    cost: '会消耗竞技场次数',
    description: '默认完成 3 场，可在任务页设置本日目标场次。',
    quantityLabel: '挑战场次',
    defaultQuantity: 3,
    maxQuantity: 99,
  },
  {
    id: 14,
    label: '领取盐罐奖励',
    target: 1,
    unit: '次',
    executable: true,
    cost: '无物资消耗',
    description: '领取盐罐机器人当前可领取的奖励。',
    quantityLabel: '领取次数',
    defaultQuantity: 1,
    maxQuantity: 1,
  },
]);

const DAILY_TASK_BY_ID = new Map(DAILY_TASKS.map((task) => [task.id, task]));
export const TASK_DAILY_ACTION_IDS = Object.freeze({
  share: 2,
  'gift-coins': 3,
  recruit: 4,
  'gold-touch': 6,
  'open-box': 7,
  blackmarket: 12,
  arena: 13,
});
const ROLE_REQUEST = { clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '' };

export const BLACK_MARKET_GOODS = Object.freeze([
  { id: 1, name: '青铜宝箱', basePrice: 400, amount: 2 },
  { id: 2, name: '黄金宝箱', basePrice: 375, amount: 1 },
  { id: 3, name: '铂金宝箱', basePrice: 625, amount: 1 },
  { id: 4, name: '进阶石', basePrice: 300, amount: 200 },
  { id: 5, name: '精铁', basePrice: 250, amount: 300 },
  { id: 6, name: '招募令', basePrice: 2500, amount: 10 },
  { id: 7, name: '随机红将碎片', basePrice: 400, amount: 1 },
  { id: 8, name: '随机橙将碎片', basePrice: 300, amount: 1 },
  { id: 9, name: '随机紫将碎片', basePrice: 200, amount: 1 },
  { id: 10, name: '梦魇晶石', basePrice: 1000, amount: 1 },
  { id: 11, name: '普通鱼竿', basePrice: 1000, amount: 1 },
  { id: 12, name: '黄金鱼竿', basePrice: 2500, amount: 5 },
  { id: 13, name: '咸神门票', basePrice: 300, amount: 1 },
  { id: 14, name: '白玉', basePrice: 1600, amount: 1 },
  { id: 15, name: '彩玉', basePrice: 500, amount: 1 },
  { id: 16, name: '扳手', basePrice: 800, amount: 1 },
]);

const BLACK_MARKET_CATALOG_VERSION = 8;
const BLACK_MARKET_EXPANDED_CATALOG_VERSION = 5;
const BLACK_MARKET_PLACEHOLDER_NAME = /^商品\s*#\d+$/;
const BLACK_MARKET_RULE_DEFAULTS_VERSION = 8;
const BLACK_MARKET_DEFAULT_RULE_IDS = new Set([1, 2, 3, 12]);
const BLACK_MARKET_CATALOG_DEFAULTS_8_IDS = new Set([6, 7, 8, 9, 10, 11, 13, 14, 15, 16]);

const BLACK_MARKET_DEFAULT_RULES = Object.freeze({
  1: { mustBuy: true, maxPrice: 0, discountFold: 0 },
  2: { mustBuy: false, maxPrice: 0, discountFold: 6 },
  3: { mustBuy: true, maxPrice: 0, discountFold: 0 },
  12: { mustBuy: false, maxPrice: 0, discountFold: 7 },
});

function defaultBlackMarketCatalog() {
  return Object.fromEntries(BLACK_MARKET_GOODS.map((goods) => [goods.id, {
    id: goods.id,
    name: goods.name,
    basePrice: goods.basePrice,
    amount: goods.amount,
    priceVerified: goods.priceVerified !== false,
  }]));
}

function normalizeBlackMarketGoods(goods = {}) {
  const id = Math.floor(Number(goods.id));
  if (!Number.isFinite(id) || id <= 0) return null;
  return {
    id,
    name: String(goods.name || `商品 #${id}`).trim().slice(0, 40),
    basePrice: Math.max(0, Number(goods.basePrice) || 0),
    amount: Math.max(1, Math.floor(Number(goods.amount) || 1)),
    priceVerified: goods.priceVerified === true,
  };
}

function isBlackMarketPlaceholderName(name) {
  return BLACK_MARKET_PLACEHOLDER_NAME.test(String(name || '').trim());
}

function normalizeBlackMarketRule(rule = {}) {
  const legacyAlways = rule.enabled !== false && rule.condition === 'always';
  const maxPrice = Math.max(0, Number(rule.maxPrice) || 0);
  const legacyPercent = Math.max(0, Math.min(100, Number(rule.discountPercent) || 0));
  const discountFold = Math.max(0, Math.min(9, Math.round(
    Number(rule.discountFold) || (legacyPercent > 0 ? legacyPercent / 10 : 0),
  )));
  return {
    mustBuy: rule.mustBuy == null ? legacyAlways : Boolean(rule.mustBuy),
    maxPrice,
    discountFold,
  };
}

export function blackMarketRuleConfigured(rule = {}) {
  return Boolean(rule.mustBuy) || Number(rule.maxPrice) > 0 || Number(rule.discountFold) > 0;
}

export function createDefaultBlackMarketConfig() {
  return {
    catalogVersion: BLACK_MARKET_CATALOG_VERSION,
    storeId: 1,
    refreshAfterPurchase: true,
    refreshTimes: 1,
    catalog: defaultBlackMarketCatalog(),
    rules: Object.fromEntries(BLACK_MARKET_GOODS.map((goods) => [
      goods.id,
      { ...(BLACK_MARKET_DEFAULT_RULES[goods.id] || { mustBuy: false, maxPrice: 0, discountFold: 0 }) },
    ])),
  };
}

export function normalizeBlackMarketConfig(value) {
  const defaults = createDefaultBlackMarketConfig();
  const source = value && typeof value === 'object' ? value : {};
  const sourceVersion = Math.max(0, Math.floor(Number(source.catalogVersion) || 0));
  const hasExpandedCatalog = sourceVersion >= BLACK_MARKET_EXPANDED_CATALOG_VERSION;
  const migrateCatalogDefaults = sourceVersion > 0 && sourceVersion < BLACK_MARKET_CATALOG_VERSION;
  const migrateRuleDefaults = sourceVersion < BLACK_MARKET_RULE_DEFAULTS_VERSION;
  const catalog = { ...defaults.catalog };
  for (const [rawId, rawGoods] of Object.entries(source.catalog || {})) {
    const id = Math.floor(Number(rawGoods?.id ?? rawId));
    if (migrateCatalogDefaults && BLACK_MARKET_CATALOG_DEFAULTS_8_IDS.has(id)) continue;
    if (!hasExpandedCatalog && !defaults.catalog[id] && !Number(source.rules?.[id]?.mustBuy) && !Number(source.rules?.[id]?.maxPrice)) continue;
    const goods = normalizeBlackMarketGoods({ ...rawGoods, id: rawGoods?.id ?? rawId });
    if (!goods) continue;
    const builtIn = defaults.catalog[goods.id];
    const name = builtIn && isBlackMarketPlaceholderName(goods.name) && !isBlackMarketPlaceholderName(builtIn.name)
      ? builtIn.name
      : goods.name;
    catalog[goods.id] = { ...(catalog[goods.id] || {}), ...goods, name };
  }
  for (const rawId of Object.keys(source.rules || {})) {
    const id = Math.floor(Number(rawId));
    if (!Number.isFinite(id) || id <= 0 || catalog[id]) continue;
    if (!hasExpandedCatalog && !defaults.catalog[id]) continue;
    catalog[id] = normalizeBlackMarketGoods({ id });
  }
  const rules = {};
  for (const id of Object.keys(catalog).map(Number)) {
    const fallback = defaults.rules[id] || { mustBuy: false, maxPrice: 0, discountFold: 0 };
    const useResetRule = !hasExpandedCatalog
      || (migrateRuleDefaults && BLACK_MARKET_DEFAULT_RULE_IDS.has(id));
    const rawRule = useResetRule ? {} : (source.rules?.[id] || source.rules?.[String(id)] || {});
    const hasSourceRule = !useResetRule && Object.keys(rawRule).length > 0;
    const migrated = hasSourceRule
      ? normalizeBlackMarketRule({
        ...rawRule,
        maxPrice: rawRule.maxPrice ?? fallback.maxPrice,
        discountFold: rawRule.discountFold ?? fallback.discountFold,
      })
      : { ...fallback };
    rules[id] = migrated;
  }
  return {
    catalogVersion: BLACK_MARKET_CATALOG_VERSION,
    storeId: 1,
    refreshAfterPurchase: source.refreshAfterPurchase == null ? defaults.refreshAfterPurchase : Boolean(source.refreshAfterPurchase),
    refreshTimes: Math.max(0, Math.min(1, Math.floor(Number(source.refreshTimes ?? defaults.refreshTimes) || 0))),
    catalog,
    rules,
  };
}

export function blackMarketOfferPrice(goods, offer) {
  const basePrice = Number(goods?.basePrice);
  if (!Number.isFinite(basePrice) || basePrice <= 0) return null;
  const discount = Number(offer?.discount);
  const rate = discount > 0 ? discount : 1;
  return Math.max(0, Math.round(basePrice * rate));
}

export function evaluateBlackMarketRule(goods, offer, rule) {
  if (!blackMarketRuleConfigured(rule) || !offer) return false;
  if (Number(offer.buy_quantity || offer.buyQuantity || 0) > 0) return false;
  if (rule.mustBuy) return true;
  const discountFold = Math.max(1, Math.min(9, Math.round((Number(offer.discount) > 0 ? Number(offer.discount) : 1) * 10)));
  const price = blackMarketOfferPrice(goods, offer);
  const discountMatch = Number(rule.discountFold) > 0
    && discountFold <= Number(rule.discountFold);
  const priceMatch = Number(rule.maxPrice) > 0
    && Number.isFinite(price)
    && price <= Number(rule.maxPrice);
  return discountMatch || priceMatch;
}

export function describeBlackMarketRule(rule) {
  const parts = [];
  if (rule?.mustBuy) parts.push('必买');
  if (Number(rule?.discountFold) > 0) parts.push(`≤${Number(rule.discountFold)}折`);
  if (Number(rule?.maxPrice) > 0) parts.push(`≤${Number(rule.maxPrice)}`);
  return parts.length ? parts.join(' / ') : '不购买';
}

function mapBlackMarketOffers(raw = {}, catalog = defaultBlackMarketCatalog()) {
  return Object.entries(raw || {})
    .map(([rawId, offer]) => {
      const id = Math.floor(Number(rawId));
      if (!Number.isFinite(id) || id <= 0 || !offer || typeof offer !== 'object') return null;
      const goods = normalizeBlackMarketGoods(catalog[id] || { id });
      return {
        ...goods,
        discount: Number(offer.discount) > 0 ? Number(offer.discount) : 1,
        discountPercent: Math.round((Number(offer.discount) > 0 ? Number(offer.discount) : 1) * 100),
        buyQuantity: Number(offer.buy_quantity ?? offer.buyQuantity ?? 0),
        price: blackMarketOfferPrice(goods, offer),
      };
    })
    .filter(Boolean);
}

export async function loadBlackMarketOffers(agent, storeId = 1, catalog = defaultBlackMarketCatalog()) {
  const body = await sendCommand(agent, 'store_goodslist', { storeId }, 15000);
  return mapBlackMarketOffers(body.goodsList || {}, catalog);
}

function buildBlackMarketPlan(offers, config) {
  const normalized = normalizeBlackMarketConfig(config);
  return Object.values(normalized.catalog).map((goods) => {
    const offer = offers.find((item) => item.id === goods.id) || null;
    const rule = normalized.rules[goods.id];
    const purchased = Number(offer?.buyQuantity || 0) > 0;
    return {
      goods,
      offer,
      rule,
      purchased,
      buy: !purchased && evaluateBlackMarketRule(goods, offer, rule),
    };
  });
}

export async function runBlackMarketPlan(agent, config) {
  const settings = normalizeBlackMarketConfig(config);
  let offers = await loadBlackMarketOffers(agent, settings.storeId, settings.catalog);
  const purchased = [];
  const failures = [];
  const warnings = [];
  let refreshed = 0;
  let rounds = 0;

  while (rounds <= settings.refreshTimes) {
    rounds += 1;
    const plan = buildBlackMarketPlan(offers, settings);
    const buyNow = plan.filter((item) => item.buy);
    for (const entry of buyNow) {
      try {
        await sendCommand(agent, 'store_buy', { goodsId: entry.goods.id }, 12000);
        purchased.push(entry);
        await sleep(300);
      } catch (error) {
        failures.push(`${entry.goods.name}：${error.message}`);
      }
    }

    if (!buyNow.length) break;
    if (!settings.refreshAfterPurchase || refreshed >= settings.refreshTimes) break;

    try {
      const response = await sendCommand(agent, 'store_refresh', { storeId: settings.storeId }, 5000);
      refreshed += 1;
      if (response.goodsList) offers = mapBlackMarketOffers(response.goodsList, settings.catalog);
      else offers = await loadBlackMarketOffers(agent, settings.storeId, settings.catalog);
      await sleep(300);
    } catch (error) {
      const unavailable = /请求超时/.test(error.message) ? '免费刷新不可用，可能今天已经使用过' : error.message;
      warnings.push(`免费刷新 ${refreshed + 1}：${unavailable}`);
      break;
    }
  }

  try {
    offers = await loadBlackMarketOffers(agent, settings.storeId, settings.catalog);
  } catch {
    // 购买与刷新已经完成时，列表刷新失败不影响本次结果。
  }

  const purchaseText = purchased.length
    ? purchased.map((entry) => `${entry.goods.name} ${entry.offer?.price ?? '—'}`).join('、')
    : '没有符合规则的商品';
  const detail = `购买 ${purchased.length} 件：${purchaseText}${refreshed ? `；免费刷新 ${refreshed} 次，并继续购买` : ''}${failures.length ? `；${failures.length} 项失败` : ''}${warnings.length ? `；${warnings.join('；')}` : ''}`;

  return {
    ok: failures.length === 0,
    status: failures.length ? '部分完成' : '成功',
    detail,
    purchased,
    failures,
    warnings,
    refreshed,
    offers,
    plan: buildBlackMarketPlan(offers, settings),
    config: settings,
  };
}

function dailyProgressValue(role, task) {
  const complete = role?.dailyTask?.complete || {};
  const raw = complete[task.id] ?? complete[String(task.id)];
  if (raw === -1 || raw === '-1') return task.target;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(task.target, value));
}

export function getDailyTaskProgress(role, taskId) {
  const task = DAILY_TASK_BY_ID.get(Number(taskId));
  if (!task) return null;
  return { current: dailyProgressValue(role, task), target: task.target, complete: dailyProgressValue(role, task) >= task.target };
}

export function getTaskDailyActionId(taskKey) {
  return TASK_DAILY_ACTION_IDS[taskKey] || null;
}

export function getTaskDailySkipReason(role, taskKey, options = {}) {
  const taskId = getTaskDailyActionId(taskKey);
  if (!taskId) return '';
  const progress = getDailyTaskProgress(role, taskId);
  if (!progress?.complete) return '';
  if (taskKey === 'arena') {
    // 竞技场允许把本日目标设得高于每日任务的 3 场；目标未达成时继续补齐缺口。
    const arenaProgress = arenaRemainingToGoal(role, normalizeArenaCount(options?.arenaCount, 3));
    if (arenaProgress.remaining > 0) return '';
  }
  return `今日已完成（${progress.current}/${progress.target}），自动跳过`;
}

export function getAdditionalDailyTasks(role) {
  const knownIds = new Set(DAILY_TASKS.map((task) => task.id));
  return Object.keys(role?.dailyTask?.complete || {})
    .map(Number)
    .filter((id) => Number.isFinite(id) && !knownIds.has(id))
    .sort((left, right) => left - right)
    .map((id) => ({
      id,
      label: `每日任务 #${id}`,
      target: 1,
      unit: '项',
      executable: false,
      cost: '暂不支持自动执行',
      description: '游戏返回了这个任务，但当前工具还没有对应的安全执行命令。',
    }));
}

async function readRole(agent, timeout = 20000) {
  const body = await sendCommand(agent, 'role_getroleinfo', ROLE_REQUEST, timeout);
  return body.role || {};
}

async function sendNoReply(agent, command, body = {}, waitMs = 3000) {
  return pageTransport(agent).sendNoReply(command, body, waitMs);
}

async function executeDailyTask(agent, task, quantity, options = {}) {
  throwIfCancelled(options);
  if (task.id === 2) {
    await sendNoReply(agent, 'system_mysharecallback', { isSkipShareCard: true, type: 2 });
    return { performed: 1, quantity: 1 };
  }
  if (task.id === 3) {
    await sendCommand(agent, 'friend_batch', {}, 10000);
    return { performed: 1, quantity: 1 };
  }
  if (task.id === 4) {
    for (let index = 0; index < quantity; index += 1) {
      throwIfCancelled(options);
      await sendCommand(agent, 'hero_recruit', { recruitType: 3, recruitNumber: 1 }, 10000);
      if (index < quantity - 1) await sleep(180);
    }
    return { performed: quantity, quantity };
  }
  if (task.id === 5) {
    for (let index = 0; index < quantity; index += 1) {
      throwIfCancelled(options);
      await sendCommand(agent, 'system_claimhangupreward', {}, 10000);
      if (index < quantity - 1) await sleep(180);
    }
    return { performed: quantity, quantity };
  }
  if (task.id === 6) {
    for (let index = 0; index < quantity; index += 1) {
      throwIfCancelled(options);
      await sendNoReply(agent, 'system_buygold', { buyNum: 1 });
      if (index < quantity - 1) await sleep(180);
    }
    return { performed: quantity, quantity };
  }
  if (task.id === 7) {
    await sendCommand(agent, 'item_openbox', { itemId: 2001, number: quantity }, 10000);
    return { performed: 1, quantity };
  }
  if (task.id === 12) {
    const market = await runBlackMarketPlan(agent, options.blackMarket);
    if (!market.ok) throw new Error(market.detail);
    return { performed: market.purchased.length, quantity: market.purchased.length, detail: market.detail };
  }
  if (task.id === 13) {
    const performed = await runArena(agent, quantity);
    if (performed < quantity) throw new Error(`只完成 ${performed}/${quantity} 场，可能没有可挑战目标或次数不足`);
    return { performed, quantity };
  }
  if (task.id === 14) {
    await sendCommand(agent, 'bottlehelper_claim', {}, 10000);
    return { performed: 1, quantity: 1 };
  }
  throw new Error('当前任务暂不支持自动执行');
}

async function claimDailyTaskRewards(agent, role, options = {}) {
  throwIfCancelled(options);
  let latestRole = role;
  try {
    latestRole = await readRole(agent);
  } catch {
    // 使用调用方刚读取到的角色快照继续领取。
  }
  const beforePoint = Number(latestRole?.dailyTask?.dailyPoint || 0);
  let attempts = 0;
  // 原版游戏固定检查 1-10 号任务点；未完成的任务会由服务器拒绝，不会产生消耗。
  for (let taskId = 1; taskId <= 10; taskId += 1) {
    try {
      throwIfCancelled(options);
      await sendNoReply(agent, 'task_claimdailypoint', { taskId }, 1200);
      attempts += 1;
    } catch (error) {
      if (error?.cancelled || error?.safetyStop) throw error;
      // 未达到领取条件时游戏会拒绝，这里只领取已满足条件的奖励。
    }
  }
  for (const command of ['task_claimdailyreward', 'task_claimweekreward']) {
    try {
      throwIfCancelled(options);
      await sendCommand(agent, command, { rewardId: 0 }, 5000);
      attempts += 1;
    } catch (error) {
      if (error?.cancelled || error?.safetyStop) throw error;
      // 没有可领取的总奖励时继续，不影响已经完成的日常任务。
    }
  }
  throwIfCancelled(options);
  try {
    latestRole = await readRole(agent);
  } catch {
    // 领取请求已经发送时，刷新失败不影响任务本身。
  }
  const afterPoint = Number(latestRole?.dailyTask?.dailyPoint || 0);
  return {
    attempts,
    beforePoint,
    afterPoint,
    pointGain: Math.max(0, afterPoint - beforePoint),
    role: latestRole,
  };
}

export const BENEFIT_CLAIM_OPTIONS = Object.freeze([
  { key: 'renewSalt', label: '重启盐罐并重置为 8 小时' },
  { key: 'hangUp', label: '领取挂机奖励' },
  { key: 'arena', label: '竞技场挑战（场次可设置）' },
  { key: 'freeFishing', label: '每日 3 次免费钓鱼' },
  { key: 'studyChallenge', label: '咸鱼大冲关自动答题' },
  { key: 'taskRewards', label: '任务奖励（单项任务、日活跃、周活跃）' },
  { key: 'signIn', label: '福利活动签到' },
  { key: 'collectionFree', label: '珍宝阁珍品福利' },
  { key: 'legionSignIn', label: '俱乐部每日签到' },
  { key: 'dailySpecial', label: '每日特惠免费礼包' },
  { key: 'privilegeCard', label: '尊享特权福利卡' },
  { key: 'mail', label: '全部邮件附件' },
]);

export function createDefaultBenefitClaimOptions() {
  return Object.fromEntries(BENEFIT_CLAIM_OPTIONS.map((item) => [item.key, true]));
}

export async function runBenefitClaims(agent, role, options = {}) {
  const settings = { ...createDefaultBenefitClaimOptions(), ...options };
  const arenaCount = normalizeArenaCount(options.arenaCount);
  const items = [];

  if (settings.legionSignIn) {
    try {
      const result = await runLegionSignIn(agent, role);
      items.push({ key: 'legionSignIn', label: '俱乐部签到', ok: result.ok, message: result.message });
    } catch (error) {
      items.push({ key: 'legionSignIn', label: '俱乐部签到', ok: false, message: error.message });
    }
  }

  if (settings.renewSalt) {
    try {
      const restarted = await resetSaltTimer(agent, role);
      items.push({
        key: 'renewSalt',
        label: '重启盐罐',
        ok: restarted.ok,
        message: restarted.message,
      });
    } catch (error) {
      items.push({ key: 'renewSalt', label: '重启盐罐', ok: false, message: error.message });
    }
  }

  if (settings.hangUp) {
    try {
      const result = await runHangupWithHelpers(agent, role);
      if (result.role) role = result.role;
      items.push({ key: 'hangUp', label: '挂机奖励', ok: true, message: result.message });
    } catch (error) {
      items.push({ key: 'hangUp', label: '挂机奖励', ok: false, message: error.message });
    }
  }

  if (settings.arena) {
    try {
      const progress = arenaRemainingToGoal(role, arenaCount);
      const completed = progress.remaining ? await runArena(agent, progress.remaining) : 0;
      const current = Math.min(arenaCount, progress.current + completed);
      items.push({
        key: 'arena',
        label: '竞技场',
        ok: current >= arenaCount,
        message: `今日目标 ${current}/${arenaCount} 场`,
      });
    } catch (error) {
      items.push({ key: 'arena', label: '竞技场', ok: false, message: error.message });
    }
  }

  if (settings.freeFishing) {
    try {
      const count = await runFreeFishing(agent, 3);
      items.push({ key: 'freeFishing', label: '免费钓鱼', ok: true, message: `已完成 ${count}/3 次` });
    } catch (error) {
      items.push({ key: 'freeFishing', label: '免费钓鱼', ok: false, message: error.message });
    }
  }

  if (settings.studyChallenge) {
    try {
      const study = await runTriviaChallenge(agent, role);
      items.push({ key: 'studyChallenge', label: '咸鱼大冲关', ok: study.ok, message: study.detail });
      if (study.role) role = study.role;
    } catch (error) {
      if (error?.safetyStop) throw error;
      items.push({ key: 'studyChallenge', label: '咸鱼大冲关', ok: false, message: error.message });
    }
  }

  try {
    role = await readRole(agent);
  } catch {
    // 后续领取沿用动作执行前读取到的角色快照。
  }

  if (settings.taskRewards) {
    const claimResult = await claimDailyTaskRewards(agent, role);
    role = claimResult.role || role;
    const pointMessage = claimResult.pointGain
      ? `，活跃积分 +${claimResult.pointGain}（${claimResult.beforePoint}→${claimResult.afterPoint}）`
      : '';
    items.push({
      key: 'taskRewards',
      label: '任务奖励',
      ok: true,
      message: claimResult.attempts
        ? `已检查并领取单项、日活跃与周活跃奖励${pointMessage}`
        : '没有可领取的任务奖励',
    });
  }

  const noReplyClaims = [];
  if (settings.signIn) noReplyClaims.push(['signIn', '福利签到', 'system_signinreward', {}]);
  if (settings.dailySpecial) noReplyClaims.push(['dailySpecial', '每日特惠免费礼包', 'discount_claimreward', { discountId: 1 }]);
  if (settings.privilegeCard) noReplyClaims.push(['privilegeCard', '尊享特权福利卡', 'card_claimreward', { cardId: 1 }]);
  for (const [key, label, command, body] of noReplyClaims) {
    try {
      await sendNoReply(agent, command, body, 1500);
      items.push({ key, label, ok: true, message: '已发送领取请求' });
    } catch (error) {
      items.push({ key, label, ok: false, message: error.message });
    }
    await sleep(150);
  }

  if (settings.mail) {
    try {
      for (const category of [0, 4, 5]) {
        await sendCommand(agent, 'mail_claimallattachment', { category }, 10000);
      }
      items.push({ key: 'mail', label: '邮件附件', ok: true, message: '已领取系统邮件、日常邮件和游戏公告附件' });
    } catch (error) {
      items.push({ key: 'mail', label: '邮件附件', ok: false, message: error.message });
    }
  }

  if (settings.collectionFree) {
    try {
      const result = await runTreasureFreeReward(agent, role);
      items.push({
        key: 'collectionFree',
        label: '珍宝阁珍品福利',
        ok: result.ok,
        message: result.message,
      });
    } catch (error) {
      if (error?.safetyStop) throw error;
      items.push({ key: 'collectionFree', label: '珍宝阁珍品福利', ok: false, message: error.message });
    }
  }

  const failed = items.filter((item) => !item.ok);
  const detail = items.length === 1 ? items[0].message : items.map((item) => `${item.label}：${item.message}`).join('；');
  return {
    ok: failed.length === 0,
    status: failed.length ? '部分完成' : '成功',
    detail: detail || '没有执行日常与福利操作',
    items,
    role,
  };
}

export async function runDailyPlan(agent, role, options = {}) {
  const mode = options.mode === 'custom' ? 'custom' : 'fill';
  const selectedIds = new Set((options.selectedIds || []).map(Number));
  const counts = options.counts || {};
  const arenaCount = normalizeArenaCount(options.arenaCount);
  const items = [];

  for (const task of DAILY_TASKS) {
    throwIfCancelled(options);
    if (!selectedIds.has(task.id)) continue;
    if (!task.executable) {
      items.push({ id: task.id, label: task.label, ok: false, skipped: true, message: '该任务为自动完成或暂不支持执行' });
      continue;
    }

    const progress = getDailyTaskProgress(role, task.id);
    const arenaProgress = task.id === 13 ? arenaRemainingToGoal(role, arenaCount) : null;
    if (progress.complete && !(arenaProgress && arenaProgress.remaining > 0)) {
      items.push({
        id: task.id,
        label: task.label,
        ok: true,
        skipped: true,
        current: progress.current,
        target: progress.target,
        message: '已完成，无需重复执行',
      });
      continue;
    }

    // 招募默认只领首次免费次数；用户在下拉框明确选择 2 次时才补第 2 次。
    const recruitRequested = task.id === 4
      ? Math.max(1, Math.min(task.maxQuantity || 2, Math.floor(Number(counts[4] ?? task.defaultQuantity ?? 1)) || 1))
      : 0;
    if (task.id === 4 && Number(progress.current) >= recruitRequested) {
      items.push({
        id: task.id,
        label: task.label,
        ok: true,
        skipped: true,
        current: progress.current,
        target: progress.target,
        message: recruitRequested <= 1
          ? '已使用首次免费招募，已跳过第二次招募'
          : `已完成 ${progress.current}/${recruitRequested} 次招募`,
      });
      continue;
    }

    let quantity;
    if (arenaProgress) {
      quantity = arenaProgress.remaining;
    } else if (task.id === 4) {
      quantity = Math.max(1, recruitRequested - Number(progress.current || 0));
    } else if (mode === 'custom') {
      quantity = Math.floor(Number(counts[task.id] ?? task.defaultQuantity));
      quantity = Math.max(1, Math.min(task.maxQuantity || 99, quantity));
    } else if (task.id === 7) {
      quantity = task.defaultQuantity;
    } else if (task.safeFillQuantity) {
      quantity = Math.min(progress.target - progress.current, task.safeFillQuantity);
    } else if (task.batch) {
      quantity = 1;
    } else {
      quantity = Math.max(1, progress.target - progress.current);
    }

    try {
      const result = await executeDailyTask(agent, task, quantity, options);
      items.push({
        id: task.id,
        label: task.label,
        ok: true,
        skipped: false,
        current: progress.current,
        target: arenaProgress?.goal || progress.target,
        performed: result.performed,
        quantity: result.quantity,
        message: result.detail || `已执行 ${result.performed} 次${task.quantityIsResourceAmount ? `，共 ${result.quantity} ${task.quantityUnit || '个'}` : ''}`,
      });
    } catch (error) {
      if (error?.cancelled || error?.safetyStop) throw error;
      items.push({
        id: task.id,
        label: task.label,
        ok: false,
        skipped: false,
        current: progress.current,
        target: arenaProgress?.goal || progress.target,
        message: error.message,
      });
    }
    await sleep(180);
  }

  throwIfCancelled(options);
  let nextRole = role;
  try {
    nextRole = await readRole(agent);
  } catch {
    // 任务命令已经完成时，即使刷新失败也保留本次逐项结果。
  }
  let rewardClaim = null;
  if (options.claimRewards) {
    throwIfCancelled(options);
    rewardClaim = await claimDailyTaskRewards(agent, nextRole, options);
    throwIfCancelled(options);
  }
  if (rewardClaim?.role) nextRole = rewardClaim.role;

  const executed = items.filter((item) => item.ok && !item.skipped);
  const failed = items.filter((item) => !item.ok);
  const skipped = items.filter((item) => item.ok && item.skipped);
  const performed = executed.reduce((total, item) => total + Number(item.performed || 0), 0);
  const rewardDetail = rewardClaim
    ? rewardClaim.pointGain
      ? `，活跃积分 +${rewardClaim.pointGain}（${rewardClaim.beforePoint}→${rewardClaim.afterPoint}）`
      : '，已检查任务点奖励'
    : '';
  const detail = failed.length
    ? `完成 ${executed.length} 项，失败 ${failed.length} 项${rewardDetail}`
    : `完成 ${executed.length} 项，跳过 ${skipped.length} 项${performed ? `，执行 ${performed} 次` : ''}${rewardDetail}`;

  return {
    ok: failed.length === 0,
    status: failed.length ? '部分完成' : '成功',
    detail,
    items,
    role: nextRole,
    rewardClaim,
  };
}

// 兼容控制台里旧的调用方式：默认按缺口补齐全部可执行任务。
export async function runDailyTasks(agent, role) {
  const report = await runDailyPlan(agent, role, {
    selectedIds: DAILY_TASKS.filter((task) => task.executable).map((task) => task.id),
    mode: 'fill',
    arenaCount: 3,
    claimRewards: true,
    blackMarket: createDefaultBlackMarketConfig(),
  });
  return report.items.map((item) => ({
    label: item.label,
    ok: item.ok,
    error: item.ok ? undefined : item.message,
  }));
}

export function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '已到期';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h${String(minutes).padStart(2, '0')}m`;
}
