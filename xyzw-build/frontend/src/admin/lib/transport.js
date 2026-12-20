import { createCommandPacer } from '../../shared/pacing.js';
import { diffFingerprint, responseFingerprint, validateResponse } from '../../shared/schema.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const PAGE_MONITORED_COMMANDS = Object.freeze([
  'role_getroleinfo',
  'legacy_getinfo',
  'activity_get',
  'bottlehelper_getinfo',
  'legion_getinfo',
  'legion_getpayloadtask',
  'fight_getlevelbattledata',
  'fight_startlevel',
  'fight_startboss',
  'collection_getinfo',
  'collection_goodslist',
  'store_goodslist',
]);

export const PAGE_READ_COMMANDS = Object.freeze([
  'role_getroleinfo',
  'legacy_getinfo',
  'activity_get',
  'bottlehelper_getinfo',
  'club_getinfo',
  'legion_getinfo',
  'legion_getpayloadtask',
  'legion_storegoodslist',
  'boss_getstate',
  'arena_getareatarget',
  'arena_getarearank',
  'evotower_getinfo',
  'mergebox_getinfo',
  'fight_getlevelbattledata',
  'collection_getinfo',
  'collection_goodslist',
  'store_goodslist',
]);

export const PAGE_WRITE_COMMANDS = Object.freeze([
  'system_claimhangupreward',
  'system_mysharecallback',
  'system_buygold',
  'system_signinreward',
  'legacy_beginhangup',
  'legacy_claimhangup',
  'bottlehelper_stop',
  'bottlehelper_start',
  'bottlehelper_claim',
  'activity_buystoregoods',
  'activity_recyclewarorderrewardclaim',
  'fight_startlevel',
  'fight_startboss',
  'arena_startarea',
  'fight_startareaarena',
  'fight_starttower',
  'tower_claimreward',
  'evotower_claimreward',
  'evotower_readyfight',
  'evotower_fight',
  'evotower_claimlegiontask',
  'mergebox_claimfreeenergy',
  'mergebox_useboxitem',
  'mergebox_automergeitem',
  'mergebox_mergeitem',
  'mergebox_claimmergeprogress',
  'mergebox_claimcostprogress',
  'artifact_lottery',
  'genie_buysweep',
  'genie_sweep',
  'legion_signin',
  'fight_startlegionboss',
  'friend_batch',
  'hero_recruit',
  'item_openbox',
  'store_buy',
  'store_refresh',
  'mail_claimallattachment',
  'collection_claimfreereward',
  'legion_storebuygoods',
  'discount_claimreward',
  'card_claimreward',
  'task_claimdailypoint',
  'task_claimdailyreward',
  'task_claimweekreward',
  'study_startgame',
  'study_answer',
  'study_claimreward',
]);

const READ_COMMANDS = new Set(PAGE_READ_COMMANDS);
const WRITE_COMMANDS = new Set(PAGE_WRITE_COMMANDS);

function assertCommandAllowed(command) {
  if (READ_COMMANDS.has(command) || WRITE_COMMANDS.has(command)) return;
  const error = new Error(`页面命令未列入白名单，已拒绝发送：${command}`);
  error.name = 'AccountSafetyStopError';
  error.safetyStop = true;
  error.command = command;
  throw error;
}

export class PageProtocolChangedError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PageProtocolChangedError';
    this.safetyStop = true;
    this.protocolChanged = true;
    Object.assign(this, details);
  }
}

export const PAGE_PROTOCOL_STORAGE_KEY = 'xyzwPageProtocolMonitorV1';

let pageProtocolRevision = 0;

try {
  globalThis.addEventListener?.('storage', (event) => {
    if (event?.key === PAGE_PROTOCOL_STORAGE_KEY) pageProtocolRevision += 1;
  });
} catch (_) {}

function defaultStorage() {
  try { return globalThis.localStorage || null; } catch (_) { return null; }
}

/**
 * Page-local protocol monitor. It stores only response field types and alerts
 * in localStorage, never response values or account credentials. A changed
 * response blocks later page commands until the user explicitly clears it.
 */
export function createPageProtocolMonitor({
  now = () => Date.now(),
  storage = defaultStorage(),
  storageKey = PAGE_PROTOCOL_STORAGE_KEY,
  onBlock = () => {},
} = {}) {
  let state = { version: 1, blocked: false, fingerprints: {}, alerts: [], clearedAt: 0 };
  let revision = -1;

  function load() {
    state = { version: 1, blocked: false, fingerprints: {}, alerts: [], clearedAt: 0 };
    try {
      const saved = JSON.parse(storage?.getItem(storageKey) || 'null');
      if (saved?.version === 1) state = { ...state, ...saved };
    } catch (_) {}
    revision = pageProtocolRevision;
  }

  function sync() {
    if (revision !== pageProtocolRevision) load();
  }

  load();

  function save() {
    try { storage?.setItem(storageKey, JSON.stringify(state)); } catch (_) {}
    pageProtocolRevision += 1;
    revision = pageProtocolRevision;
  }

  return {
    get blocked() { sync(); return state.blocked === true; },
    fingerprints: () => { sync(); return structuredClone(state.fingerprints); },
    status: () => { sync(); return structuredClone(state); },
    clear() {
      state = { version: 1, blocked: false, fingerprints: {}, alerts: [], clearedAt: now() };
      save();
    },
    observe(command, body) {
      sync();
      if (!PAGE_MONITORED_COMMANDS.includes(command)) return { observed: false, validation: { ok: true }, changes: [] };
      const validation = validateResponse(command, body);
      const fingerprint = responseFingerprint(command, body);
      const previous = state.fingerprints[command];
      const changes = previous ? diffFingerprint(previous, fingerprint) : [];
      if (!validation.ok || changes.length) {
        const message = !validation.ok
          ? validation.message
          : `协议字段类型变化：${changes.map((row) => row.field).join('、')}`;
        state.blocked = true;
        state.alerts = [...state.alerts, { at: now(), command, message, changes, missing: validation.missing || [] }].slice(-50);
        save();
        onBlock({ command, message, changes, missing: validation.missing || [] });
        return {
          observed: true,
          blocked: true,
          validation,
          changes,
          at: now(),
          message,
        };
      }
      state.fingerprints[command] = fingerprint;
      save();
      return { observed: true, blocked: state.blocked, validation, changes, at: now() };
    },
  };
}

export function isRateLimitFailure(error) {
  const text = typeof error === 'string' ? error : String(error?.message || error?.error || '');
  return /操作太快|稍后再试|too fast|rate.?limit/i.test(text);
}

export function pageProtocolStatus(options = {}) {
  return createPageProtocolMonitor(options).status();
}

export function clearPageProtocolProtection(options = {}) {
  const monitor = createPageProtocolMonitor(options);
  monitor.clear();
  return monitor.status();
}

export function createPageTransport({
  agent,
  mode = 'normal',
  monitor = createPageProtocolMonitor(),
  now = () => Date.now(),
  wait = sleep,
  readRetryLimit = 2,
} = {}) {
  if (!agent) throw new Error('页面传输层缺少连接对象');
  const pacer = createCommandPacer({ mode });

  function assertAllowed(command) {
    try {
      assertCommandAllowed(command);
    } catch (error) {
      agent._xyzwSafetyStop = error;
      throw error;
    }
  }

  function assertCanSend() {
    if (agent._xyzwLease?.lost) {
      const error = new Error('账号连接租约已失效，已停止发送命令');
      error.safetyStop = true;
      throw error;
    }
    if (agent._xyzwSafetyStop) throw agent._xyzwSafetyStop;
    if (monitor.blocked) {
      throw new PageProtocolChangedError('协议保护已触发，请先核对游戏更新并手动解除保护', {
        command: '',
        changes: [],
        missing: [],
      });
    }
  }

  function stopForRateLimit(command, cause) {
    const stop = new Error(`服务器提示“操作太快”，已停止当前账号本轮后续命令：${command}`);
    stop.name = 'AccountSafetyStopError';
    stop.safetyStop = true;
    stop.cause = cause;
    agent._xyzwSafetyStop = stop;
    return stop;
  }

  async function reserveSlot() {
    assertCanSend();
    const waitMs = pacer.waitMs(now());
    if (waitMs > 0) await wait(waitMs);
    pacer.reserve(now());
    assertCanSend();
  }

  function responseRateLimit(response) {
    if (!isRateLimitFailure(response?.error) && !isRateLimitFailure(response?.message)) return null;
    return new Error(response.error || response.message);
  }

  function inspectResponse(command, response) {
    const limited = responseRateLimit(response);
    if (limited) throw limited;
    const code = response && response.code != null ? Number(response.code) : 0;
    if (!response || response.error || code !== 0) {
      const error = new Error((response && (response.error || `code=${code}`)) || '请求失败');
      if (Number.isFinite(code) && code !== 0) error.code = code;
      throw error;
    }
  }

  function inspectProtocol(command, body) {
    const observed = monitor.observe(command, body);
    if (!observed.observed || !observed.blocked) return;
    const error = new PageProtocolChangedError(observed.message || '游戏协议结构发生变化', {
      command,
      changes: observed.changes,
      missing: observed.validation?.missing || [],
    });
    agent._xyzwSafetyStop = error;
    throw error;
  }

  return {
    monitor,
    pacer,
    get pacing() { return { ...pacer.state }; },
    assertCanSend,
    async reserve() {
      await reserveSlot();
    },
    inspectProtocol,
    reportRateLimit(command, cause) {
      pacer.onRateLimit();
      return stopForRateLimit(command, cause);
    },
    async send(command, body = {}, timeout = 15000) {
      assertAllowed(command);
      const canRetry = READ_COMMANDS.has(command);
      let retries = 0;
      while (true) {
        await reserveSlot();
        let response;
        let limited = null;
        try {
          response = await agent.send(command, body, timeout);
          limited = responseRateLimit(response);
        } catch (error) {
          if (!isRateLimitFailure(error)) throw error;
          limited = error;
        }
        if (!limited) {
          inspectResponse(command, response);
          const result = response.body || {};
          inspectProtocol(command, result);
          pacer.onSuccess();
          return result;
        }
        pacer.onRateLimit();
        if (!canRetry || retries >= readRetryLimit) throw stopForRateLimit(command, limited);
        retries += 1;
        await wait(pacer.state.spacingMs);
      }
    },
    async sendNoReply(command, body = {}, waitMs = 3000) {
      assertAllowed(command);
      await reserveSlot();
      let response;
      try {
        response = await agent.sendNoReply(command, body, waitMs);
      } catch (error) {
        if (isRateLimitFailure(error)) {
          pacer.onRateLimit();
          throw stopForRateLimit(command, error);
        }
        throw error;
      }
      const limited = responseRateLimit(response);
      if (limited) {
        pacer.onRateLimit();
        throw stopForRateLimit(command, limited);
      }
      inspectResponse(command, response);
      pacer.onSuccess();
      return response;
    },
    async sendPush(command, pushCommand, body = {}, timeout = 15000) {
      assertAllowed(command);
      await reserveSlot();
      const expected = String(pushCommand || '').toLowerCase();
      const previous = typeof agent.onPush === 'function' ? agent.onPush : null;
      let timer = null;
      let listener = null;
      const push = new Promise((resolve, reject) => {
        const finish = (callback, value) => {
          if (timer) clearTimeout(timer);
          timer = null;
          if (listener && agent.onPush === listener) agent.onPush = previous;
          callback(value);
        };
        listener = (message) => {
          try { previous?.(message); } catch (_) {}
          if (String(message?.cmd || '').toLowerCase() === expected) finish(resolve, message);
        };
        timer = setTimeout(() => finish(reject, new Error(`等待 ${pushCommand} 返回超时`)), timeout);
        agent.onPush = listener;
      });
      const reply = agent.send(command, body, timeout).catch((error) => ({ error }));
      let payload;
      let responseCommand = expected;
      try {
        payload = await push;
      } catch (pushError) {
        const fallback = await reply;
        if (fallback?.error) throw fallback.error;
        const limited = responseRateLimit(fallback);
        if (limited) {
          pacer.onRateLimit();
          throw stopForRateLimit(command, limited);
        }
        inspectResponse(command, fallback);
        payload = fallback;
        responseCommand = fallback?.cmd || `${command}resp`;
      }
      if (isRateLimitFailure(payload?.error) || isRateLimitFailure(payload?.message)) {
        pacer.onRateLimit();
        throw stopForRateLimit(command, new Error(payload.error || payload.message));
      }
      pacer.onSuccess();
      return { payload, responseCommand };
    },
    async sendNoWait(command, body = {}) {
      assertAllowed(command);
      await reserveSlot();
      try {
        agent.sendNoWait(command, body);
      } catch (error) {
        if (isRateLimitFailure(error)) {
          pacer.onRateLimit();
          throw stopForRateLimit(command, error);
        }
        throw error;
      }
      pacer.onSuccess();
      return true;
    },
  };
}

export function attachPageTransport(agent, options = {}) {
  const transport = createPageTransport({ agent, ...options });
  agent._xyzwTransport = transport;
  agent._xyzwMonitor = transport.monitor;
  return agent;
}

export function pageTransport(agent) {
  if (!agent?._xyzwTransport) throw new Error('连接对象没有页面传输层');
  return agent._xyzwTransport;
}
