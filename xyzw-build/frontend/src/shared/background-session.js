import { Agent, normalizeToken } from '../../../xyzw-proto.js';
import { accountIdentity } from '../../../../account-identity.js';
import { createCommandPacer } from './pacing.js';
import { diffFingerprint, responseFingerprint, validateResponse } from './schema.js';

export const BACKGROUND_READ_COMMANDS = Object.freeze([
  'role_getroleinfo',
  'legacy_getinfo',
  'bottlehelper_getinfo',
  'activity_get',
]);
export const BACKGROUND_WRITE_COMMANDS = Object.freeze([
  'system_claimhangupreward',
  'system_mysharecallback',
  'legacy_beginhangup',
  'legacy_claimhangup',
  'bottlehelper_stop',
  'bottlehelper_start',
  'bottlehelper_claim',
  'activity_buystoregoods',
  'activity_recyclewarorderrewardclaim',
]);

const READ_COMMANDS = new Set(BACKGROUND_READ_COMMANDS);
const WRITE_COMMANDS = new Set(BACKGROUND_WRITE_COMMANDS);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class BackgroundProtocolChangedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BackgroundProtocolChangedError';
    this.protocolChanged = true;
    this.safetyStop = true;
  }
}

function tokenFailure(error) {
  const text = String(error?.message || error?.error || error || '');
  return /1006|1005|连接已关闭|WebSocket\s*(?:被关闭|连接错误|未连接|连接超时)|token\s*(?:失效|过期)|unauthorized/i.test(text);
}

function rateLimited(error) {
  return /操作太快|稍后再试|too fast|rate.?limit/i.test(String(error?.message || error?.error || error || ''));
}

/**
 * Browser-safe scheduler session. The host injects lease, token refresh and
 * persistence operations so credentials never leave its encrypted store.
 */
export function createBackgroundSession({
  account,
  monitor,
  lease,
  refreshToken,
  createAgent = (token) => new Agent(normalizeToken(token), { onLog: () => {} }),
  onEvent = () => {},
  mode = 'normal',
  connectTimeoutMs = 20_000,
  commandTimeoutMs = 15_000,
} = {}) {
  if (!account?.token) throw new Error('后台账号缺少 Token');
  if (!lease?.acquire || !lease?.renew || !lease?.release) throw new Error('后台会话缺少账号租约');
  const identity = accountIdentity(account);
  const owner = lease.owner || `background:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const pacer = createCommandPacer({ mode });
  let agent = null;
  let acquired = null;
  let leaseLost = false;
  let renewTimer = null;
  let closed = false;

  function assertLease() {
    if (leaseLost) throw new Error('角色连接租约已失效，已停止发送命令');
  }

  async function waitForSlot() {
    assertLease();
    const waitMs = pacer.waitMs();
    if (waitMs > 0) await sleep(waitMs);
    pacer.reserve();
    assertLease();
  }

  async function send(command, body, timeoutMs) {
    if (!READ_COMMANDS.has(command) && !WRITE_COMMANDS.has(command)) throw new Error(`后台命令未列入白名单：${command}`);
    await waitForSlot();
    let response;
    try {
      response = await agent.send(command, body, timeoutMs || commandTimeoutMs);
    } catch (error) {
      if (rateLimited(error)) {
        pacer.onRateLimit();
        const stop = new Error(`服务器提示操作太快，已停止本账号本轮命令：${command}`);
        stop.safetyStop = true;
        throw stop;
      }
      throw error;
    }
    if (rateLimited(response?.error) || rateLimited(response?.message)) {
      pacer.onRateLimit();
      const stop = new Error(`服务器提示操作太快，已停止本账号本轮命令：${command}`);
      stop.safetyStop = true;
      throw stop;
    }
    const code = Number(response?.code || 0);
    if (!response || response.error || code !== 0) throw new Error(response?.error || `code=${code}`);
    pacer.onSuccess();
    return response;
  }

  function observe(command, body) {
    const validation = validateResponse(command, body);
    const fingerprint = responseFingerprint(command, body);
    const previous = monitor?.fingerprints?.()?.[command] || null;
    const changes = previous ? diffFingerprint(previous, fingerprint) : [];
    const observed = {
      command,
      validation,
      fingerprint,
      changes,
      at: Date.now(),
      message: validation.ok
        ? (changes.length ? `协议字段类型变化：${changes.map((row) => row.field).join('、')}` : '')
        : validation.message,
    };
    monitor?.observe(observed);
    if (!validation.ok || changes.length) {
      throw new BackgroundProtocolChangedError(observed.message || '协议结构发生变化');
    }
  }

  async function connectAgent() {
    agent = createAgent(account.token);
    await agent.connect(connectTimeoutMs);
  }

  return {
    account,
    identity,
    owner,
    get connected() { return Boolean(agent?.connected); },
    get pacing() { return { ...pacer.state }; },
    async connect() {
      const result = await lease.acquire({ identity, owner, ttlMs: 5 * 60 * 1000, source: '后台常驻调度' });
      if (!result?.ok) {
        const error = new Error(result?.error || '账号连接被占用');
        error.connectionBusy = true;
        error.holder = result?.holder;
        throw error;
      }
      acquired = result;
      renewTimer = setInterval(async () => {
        const renewed = await lease.renew({ identity, owner, ttlMs: 5 * 60 * 1000 });
        if (!renewed?.ok) leaseLost = true;
      }, 60 * 1000);
      try {
        await connectAgent();
      } catch (error) {
        if (!tokenFailure(error) || typeof refreshToken !== 'function') throw error;
        agent?.close();
        agent = null;
        await refreshToken(account);
        onEvent('token-refresh', { account, message: 'Token 已使用本机 bin 自动续签' });
        onEvent('reconnect', { account, message: 'Token 失效后已续签并重新连接' });
        await connectAgent();
      }
      return this;
    },
    assertWriteAllowed(readCommands = []) {
      assertLease();
      if (monitor?.blocked) throw new BackgroundProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
      for (const command of readCommands) if (!READ_COMMANDS.has(command)) throw new Error(`任务读取命令未列入白名单：${command}`);
    },
    async read(command, body = {}, timeoutMs) {
      if (!READ_COMMANDS.has(command)) throw new Error(`后台读取命令未列入白名单：${command}`);
      const response = await send(command, body, timeoutMs);
      observe(command, response.body || {});
      return response.body || {};
    },
    async write(command, body = {}, timeoutMs) {
      if (!WRITE_COMMANDS.has(command)) throw new Error(`后台写命令未列入白名单：${command}`);
      if (monitor?.blocked) throw new BackgroundProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
      const response = await send(command, body, timeoutMs);
      return response.body || {};
    },
    async writeNoReply(command, body = {}, waitMs = 3000) {
      if (!WRITE_COMMANDS.has(command)) throw new Error(`后台写命令未列入白名单：${command}`);
      if (monitor?.blocked) throw new BackgroundProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
      await waitForSlot();
      const response = await agent.sendNoReply(command, body, waitMs);
      if (rateLimited(response?.error)) {
        pacer.onRateLimit();
        const stop = new Error(`服务器提示操作太快，已停止本账号本轮命令：${command}`);
        stop.safetyStop = true;
        throw stop;
      }
      if (response?.error || Number(response?.code || 0) !== 0) throw new Error(response?.error || `发送失败：${command}`);
      pacer.onSuccess();
      return response;
    },
    async close() {
      if (closed) return;
      closed = true;
      if (renewTimer) clearInterval(renewTimer);
      try { agent?.close(); } catch (_) {}
      if (acquired) {
        try { await lease.release({ identity, owner }); } catch (_) {}
      }
    },
  };
}
