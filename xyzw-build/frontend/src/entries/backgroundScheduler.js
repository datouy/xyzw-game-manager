import { createBackgroundEngine } from '../shared/background-engine.js';
import { createBackgroundSession } from '../shared/background-session.js';
import { readNativeCredentialSnapshot, saveSecureCredentials } from '../lib/credentialStore.js';
import { binToToken, verifyToken } from '../lib/binTool.js';
import { loadAutomationSettings } from '../admin/lib/automationSettings.js';
import { toWorkerSettings } from '../admin/lib/backgroundScheduler.js';

const nativeState = globalThis.XyzwNativeState;
const nativeService = globalThis.XyzwNativeService;
const nativeLease = globalThis.XyzwNativeLease;

function call(bridge, method, payload = {}) {
  if (!bridge || typeof bridge[method] !== 'function') throw new Error(`Android 原生接口缺失：${method}`);
  let result;
  try {
    result = bridge[method](JSON.stringify(payload));
  } catch (error) {
    throw new Error(`Android 原生接口调用失败：${method}：${error?.message || error}`);
  }
  if (typeof result !== 'string') return result || {};
  try { return JSON.parse(result); } catch (_) { return { ok: false, error: '原生接口返回了无效 JSON' }; }
}

function callOk(bridge, method, payload = {}) {
  const result = call(bridge, method, payload);
  if (result?.ok === false) throw new Error(result.error || `Android 原生接口失败：${method}`);
  return result;
}

function readState(name, fallback) {
  const raw = nativeState?.load?.(name);
  if (!raw) return typeof fallback === 'function' ? fallback() : fallback;
  if (String(raw).startsWith('__XYZW_STATE_ERROR__:')) {
    throw new Error(`读取加密状态失败：${String(raw).slice('__XYZW_STATE_ERROR__:'.length)}`);
  }
  try { return JSON.parse(raw); } catch (_) { throw new Error(`加密状态已损坏：${name}`); }
}

function writeState(name, value) {
  const result = nativeState?.save?.(name, JSON.stringify(value));
  if (typeof result === 'string') {
    const parsed = JSON.parse(result);
    if (parsed.ok === false) throw new Error(parsed.error || `写入状态失败：${name}`);
  }
}

const storage = { read: readState, write: writeState };

const credentials = {
  snapshot: null,
  read() {
    this.snapshot = readNativeCredentialSnapshot();
    return this.snapshot;
  },
  readBin(account) {
    const key = String(account?.binKey || '');
    return this.snapshot?.bins?.[key]?.buffer || null;
  },
  async persistAccount(account) {
    await saveSecureCredentials({ accounts: [account], bins: {}, replace: false });
    this.snapshot = readNativeCredentialSnapshot();
  },
};

async function refreshToken(account) {
  const bin = credentials.readBin(account);
  if (!bin?.byteLength) throw new Error('Token 已失效，但本机凭证仓库没有可续签的 bin');
  const converted = await binToToken(bin);
  const role = await verifyToken(converted.token);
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
  await credentials.persistAccount(updated);
  return updated;
}

function leaseFor(owner) {
  return {
    owner,
    acquire: (payload) => call(nativeLease, 'acquire', { ...payload, owner }),
    renew: (payload) => call(nativeLease, 'renew', { ...payload, owner }),
    release: (payload) => call(nativeLease, 'release', { ...payload, owner }),
  };
}

let sessionCounter = 0;
function sessionFactory(options) {
  sessionCounter += 1;
  const owner = `android-background:${Date.now()}:${sessionCounter}:${Math.random().toString(36).slice(2)}`;
  return createBackgroundSession({
    ...options,
    lease: leaseFor(owner),
    refreshToken,
  });
}

async function digestAccountKey(key) {
  const value = String(key || '').trim();
  if (!value || !globalThis.crypto?.subtle) return '';
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

const engine = createBackgroundEngine({
  storage,
  credentials,
  sessionFactory,
  digestAccountKey,
  appVersion: 'android',
  schedulerStartDelayMs: 1500,
  notifier: {
    async notify(title, message) {
      return call(nativeService, 'notify', { title, message });
    },
  },
});

let publishing = false;
async function publish() {
  if (publishing) return;
  publishing = true;
  try {
    const [status, health, diagnostics] = await Promise.all([
      engine.status(),
      engine.health(),
      engine.diagnostics('android'),
    ]);
    writeState('scheduler-status', status);
    writeState('scheduler-health', health);
    writeState('scheduler-diagnostics', diagnostics);
    callOk(nativeService, 'publish', {
      running: status.running,
      accounts: status.accounts.length,
      nextDueAt: status.scheduler.nextDueAt || 0,
      protocolBlocked: Boolean(status.protocol?.blocked),
    });
  } catch (error) {
    call(nativeService, 'schedulerError', { message: error?.message || String(error) });
  } finally {
    publishing = false;
  }
}

async function executeCommand(command) {
  const payload = command?.payload || {};
  if (command?.action === 'settings') engine.updateSettings(payload);
  else if (command?.action === 'run') await engine.runDue(payload);
  else if (command?.action === 'retry') await engine.retryIncomplete();
  else if (command?.action === 'protocol-clear') engine.clearProtocolBlock();
  else throw new Error(`未知后台命令：${command?.action || ''}`);
  await publish();
}

let polling = false;
async function pollCommands() {
  if (polling) return;
  polling = true;
  try {
    const commands = callOk(nativeService, 'takeCommands');
    for (const command of Array.isArray(commands) ? commands : []) {
      try {
        await executeCommand(command);
        callOk(nativeService, 'completeCommand', { id: command.id, ok: true });
      } catch (error) {
        try {
          callOk(nativeService, 'completeCommand', { id: command.id, ok: false, error: error?.message || String(error) });
        } catch (completionError) {
          call(nativeService, 'schedulerError', {
            message: `无法记录后台命令结果：${completionError?.message || completionError}`,
          });
        }
      }
    }
  } catch (error) {
    call(nativeService, 'schedulerError', { message: error?.message || String(error) });
  } finally {
    polling = false;
  }
}

async function start() {
  // A previous scheduler page may have stopped after claiming a command but
  // before recording its result. Never replay an unknown game write.
  callOk(nativeService, 'recoverCommands');
  engine.updateSettings(toWorkerSettings(loadAutomationSettings()));
  const started = await engine.start();
  // Publish the persisted state before advertising readiness so the visible
  // console never observes a ready service with no status snapshot.
  await publish();
  call(nativeService, 'ready', { recovered: started.recovered || 0 });
  await pollCommands();
}

start().catch((error) => {
  call(nativeService, 'schedulerError', { message: error?.message || String(error) });
});

const commandTimer = setInterval(() => { pollCommands(); }, 2000);
const publishTimer = setInterval(() => { publish(); }, 10000);

globalThis.addEventListener?.('pagehide', () => {
  clearInterval(commandTimer);
  clearInterval(publishTimer);
  engine.stop();
  call(nativeService, 'schedulerError', { message: '后台调度页面已停止' });
});
