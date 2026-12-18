import { Agent, normalizeToken } from '../xyzw-build/xyzw-proto.js';
import { accountIdentity } from '../account-identity.js';
import {
  acquireAccountLock,
  createLockOwner,
  releaseAccountLock,
  renewAccountLock,
} from '../account-lock.mjs';
import { binToToken, ensureWebSocket, ROLE_REQUEST, verifyToken } from '../bin-session.mjs';
import { createCommandPacer } from '../xyzw-build/frontend/src/shared/pacing.js';

const READ_COMMANDS = new Set([
  'role_getroleinfo',
  'legacy_getinfo',
  'bottlehelper_getinfo',
  'activity_get',
]);
const WRITE_COMMANDS = new Set([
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
const LOCK_TTL_MS = 5 * 60 * 1000;
const LOCK_RENEW_MS = 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ProtocolChangedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtocolChangedError';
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

export function createBackgroundSession({
  account,
  monitor,
  readBin = () => null,
  persistAccount = () => {},
  onEvent = () => {},
  mode = 'normal',
  connectTimeoutMs = 20_000,
  commandTimeoutMs = 15_000,
  agentFactory = (token) => new Agent(token, { onLog: () => {} }),
  convertBin = binToToken,
  verifyRoleToken = verifyToken,
} = {}) {
  if (!account?.token) throw new Error('后台账号缺少 Token');
  const identity = accountIdentity(account);
  const owner = createLockOwner('background');
  const pacer = createCommandPacer({ mode });
  let agent = null;
  let lease = null;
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
    if (!response || response.error || code !== 0) {
      const error = new Error(response?.error || `code=${code}`);
      if (Number.isFinite(code) && code !== 0) error.code = code;
      throw error;
    }
    pacer.onSuccess();
    return response;
  }

  async function connectAgent() {
    ensureWebSocket();
    agent = agentFactory(normalizeToken(account.token));
    await agent.connect(connectTimeoutMs);
  }

  async function verifyLiveConnection() {
    const response = await agent.send('role_getroleinfo', ROLE_REQUEST, commandTimeoutMs);
    const code = Number(response?.code || 0);
    if (!response || response.error || code !== 0) {
      const error = new Error(response?.error || `code=${code}`);
      if (Number.isFinite(code) && code !== 0) error.code = code;
      throw error;
    }
    return response.body || {};
  }

  async function refreshToken() {
    const bin = await readBin(account);
    if (!bin?.length) throw new Error('Token 已失效，但后台凭证仓库没有可续签的 bin');
    const converted = await convertBin(bin);
    const role = await verifyRoleToken(converted.token, connectTimeoutMs);
    const expected = String(account.roleId || '').trim();
    const actual = String(role.roleId || '').trim();
    if (expected && actual && expected !== actual) throw new Error('续签 bin 对应的角色与当前账号不一致');
    const updated = {
      ...account,
      token: converted.token,
      roleId: actual || account.roleId || '',
      uid: role.uid || account.uid || '',
      name: role.name || account.name || '未命名角色',
      server: role.server || account.server || '',
      level: role.level || account.level || 1,
      verified: true,
      tokenRefreshedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    Object.assign(account, updated);
    await persistAccount(updated);
    onEvent('token-refresh', { account, message: 'Token 已使用本机 bin 自动续签' });
  }

  return {
    account,
    identity,
    get connected() { return Boolean(agent?.connected); },
    get pacing() { return { ...pacer.state }; },
    async connect() {
      const acquired = acquireAccountLock(identity, { owner, ttlMs: LOCK_TTL_MS, source: '后台常驻调度' });
      if (!acquired.ok) {
        const error = new Error(acquired.error || '账号连接被占用');
        error.connectionBusy = true;
        error.holder = acquired.holder;
        throw error;
      }
      lease = acquired;
      renewTimer = setInterval(() => {
        if (!renewAccountLock(identity, owner, LOCK_TTL_MS).ok) leaseLost = true;
      }, LOCK_RENEW_MS);
      try {
        await connectAgent();
        // 过期 Token 通常允许建立 WebSocket，却在第一条业务命令时以 1006
        // 断开。连接后立即读取角色，确保自动续签由真实协议回执触发。
        await verifyLiveConnection();
      } catch (error) {
        if (!tokenFailure(error)) throw error;
        agent?.close();
        agent = null;
        await refreshToken();
        onEvent('reconnect', { account, message: 'Token 失效后已续签并重新连接' });
        await connectAgent();
        await verifyLiveConnection();
      }
      return this;
    },
    assertWriteAllowed(readCommands = []) {
      assertLease();
      if (monitor?.blocked) throw new ProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
      for (const command of readCommands) if (!READ_COMMANDS.has(command)) throw new Error(`任务读取命令未列入白名单：${command}`);
    },
    async read(command, body = {}, timeoutMs) {
      if (!READ_COMMANDS.has(command)) throw new Error(`后台读取命令未列入白名单：${command}`);
      const response = await send(command, body, timeoutMs);
      const observed = monitor?.observe(command, response.body || {});
      if (observed && (!observed.validation.ok || observed.changes.length)) {
        throw new ProtocolChangedError(observed.validation.message || `协议字段类型变化：${observed.changes.map((row) => row.field).join('、')}`);
      }
      return response.body || {};
    },
    async write(command, body = {}, timeoutMs) {
      if (!WRITE_COMMANDS.has(command)) throw new Error(`后台写命令未列入白名单：${command}`);
      if (monitor?.blocked) throw new ProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
      const response = await send(command, body, timeoutMs);
      return response.body || {};
    },
    async writeNoReply(command, body = {}, waitMs = 3000) {
      if (!WRITE_COMMANDS.has(command)) throw new Error(`后台写命令未列入白名单：${command}`);
      if (monitor?.blocked) throw new ProtocolChangedError('协议结构发生变化，后台已停止执行写命令');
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
      if (lease) {
        try { releaseAccountLock(identity, owner); } catch (_) {}
      }
    },
  };
}
