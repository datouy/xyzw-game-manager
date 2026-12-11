const serviceBridge = () => globalThis.XyzwNativeService || null;
const stateBridge = () => globalThis.XyzwNativeState || null;
const STATE_ERROR_PREFIX = '__XYZW_STATE_ERROR__:';

function parseBridgeResult(value) {
  if (typeof value !== 'string') return value || {};
  try { return JSON.parse(value); } catch (_) { return { ok: false, error: '原生后台接口返回了无效 JSON' }; }
}

function callService(method, payload = {}) {
  const bridge = serviceBridge();
  if (!bridge || typeof bridge[method] !== 'function') return null;
  try {
    return parseBridgeResult(bridge[method](JSON.stringify(payload)));
  } catch (error) {
    return { ok: false, error: error?.message || `原生后台接口调用失败：${method}` };
  }
}

function readState(name) {
  const bridge = stateBridge();
  if (!bridge || typeof bridge.load !== 'function') return null;
  const raw = bridge.load(name);
  if (!raw) return null;
  if (String(raw).startsWith(STATE_ERROR_PREFIX)) {
    throw new Error(`读取后台状态失败：${String(raw).slice(STATE_ERROR_PREFIX.length)}`);
  }
  try { return JSON.parse(raw); } catch (_) { throw new Error(`后台状态已损坏：${name}`); }
}

export function isAndroidBackgroundAvailable() {
  return Boolean(serviceBridge() && stateBridge());
}

export function androidBackgroundStatus() {
  if (!isAndroidBackgroundAvailable()) {
    return { available: false, ok: false, running: false, ready: false, enabled: false, phase: 'unavailable' };
  }
  const status = callService('status');
  if (!status || typeof status !== 'object') {
    return { available: true, ok: false, running: false, ready: false, enabled: false, phase: 'error', error: '原生后台状态为空' };
  }
  const value = { available: true, ...status };
  value.ok = status.ok !== false;
  value.phase = status.phase || backgroundServicePhase(value);
  return value;
}

export function backgroundServicePhase(status = {}) {
  if (!status.available) return 'unavailable';
  if (status.stateError || status.ok === false || status.error) return 'error';
  if (status.running && status.ready) return 'ready';
  // A persisted error remains relevant while an enabled service is stopped
  // or while a running service has not reached its scheduler page.
  if (status.lastError && (status.running || status.enabled)) return 'error';
  if (status.running) return 'starting';
  if (status.enabled) return 'stopped';
  return 'disabled';
}

export function setAndroidBackgroundEnabled(enabled) {
  const result = callService(enabled ? 'start' : 'stop');
  if (!result) return { ok: false, error: '当前应用没有 Android 后台服务' };
  return result;
}

export function requestAndroidNotifications() {
  const result = callService('requestNotifications');
  if (!result) return { ok: false, error: '当前应用没有 Android 通知接口' };
  return result;
}

export async function waitForAndroidBackgroundReady({
  timeoutMs = 15_000,
  intervalMs = 250,
  now = () => Date.now(),
  wait = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
  pendingPhases = ['starting'],
} = {}) {
  const deadline = now() + Math.max(0, Number(timeoutMs || 0));
  let status = androidBackgroundStatus();
  while (pendingPhases.includes(status.phase) && now() < deadline) {
    await wait(Math.max(1, Number(intervalMs || 1)));
    status = androidBackgroundStatus();
  }
  if (status.phase === 'ready') return { ok: true, ...status };
  if (pendingPhases.includes(status.phase)) {
    return { ...status, ok: false, timeout: true, error: 'Android 后台服务启动超时' };
  }
  return {
    ...status,
    ok: false,
    error: status.stateError || status.error || status.lastError || 'Android 后台服务未能就绪',
  };
}

/** Start the service, wait for its scheduler page, then ask for notifications. */
export async function startAndroidBackgroundService(options = {}) {
  const started = setAndroidBackgroundEnabled(true);
  if (!started?.ok) return { ok: false, started, error: started?.error || 'Android 后台服务启动失败' };
  // startForegroundService is asynchronous: the enabled flag is persisted
  // before Android has created the Service, so a short `stopped` phase is
  // expected immediately after the start request.
  const ready = await waitForAndroidBackgroundReady({
    ...options,
    pendingPhases: ['starting', 'stopped'],
  });
  if (!ready.ok) return { ok: false, started, service: ready, error: ready.error };
  let notifications = { ok: true, requested: false };
  if (options.requestNotifications !== false && !ready.notificationsGranted) {
    notifications = requestAndroidNotifications();
  }
  return { ok: true, started, service: ready, notifications };
}

export async function stopAndroidBackgroundService(options = {}) {
  const stopped = setAndroidBackgroundEnabled(false);
  if (!stopped?.ok) return { ok: false, stopped, error: stopped?.error || 'Android 后台服务停止失败' };
  const deadline = (options.now || Date.now)() + Math.max(0, Number(options.timeoutMs ?? 5_000));
  const wait = options.wait || ((delay) => new Promise((resolve) => setTimeout(resolve, delay)));
  let status = androidBackgroundStatus();
  while (status.running && (options.now || Date.now)() < deadline) {
    await wait(Math.max(1, Number(options.intervalMs || 100)));
    status = androidBackgroundStatus();
  }
  return { ok: !status.running, stopped, service: status, error: status.running ? 'Android 后台服务停止超时' : '' };
}

export async function ensureAndroidBackgroundService(options = {}) {
  if (!isAndroidBackgroundAvailable()) return { ok: false, available: false, phase: 'unavailable' };
  const status = androidBackgroundStatus();
  if (status.phase === 'error') return { ok: false, ...status };
  if (status.phase === 'ready') return { ok: true, ...status };
  if (status.phase === 'starting') {
    return waitForAndroidBackgroundReady({ ...options, pendingPhases: ['starting'] });
  }
  if (!status.enabled) return { ok: true, ...status };
  return startAndroidBackgroundService(options);
}

function unavailable() {
  const error = new Error('Android 后台常驻服务未运行');
  error.code = 'BACKGROUND_UNAVAILABLE';
  return error;
}

function serviceError(status) {
  const phase = status.phase || backgroundServicePhase(status);
  const error = new Error(
    phase === 'starting'
      ? 'Android 后台常驻服务正在启动，请稍后刷新'
      : phase === 'error'
        ? status.stateError || status.error || status.lastError || 'Android 后台常驻服务状态异常'
        : phase === 'disabled'
          ? 'Android 后台常驻服务尚未启用'
          : 'Android 后台常驻服务未运行',
  );
  error.code = phase === 'starting'
    ? 'BACKGROUND_STARTING'
    : phase === 'error'
      ? 'BACKGROUND_STATE_ERROR'
      : 'BACKGROUND_UNAVAILABLE';
  error.service = status;
  return error;
}

function assertServiceReady(status) {
  if ((status.phase || backgroundServicePhase(status)) !== 'ready') throw serviceError(status);
}

export function androidCommandResult(commandId) {
  const result = callService('commandResult', { id: String(commandId || '') });
  if (!result) return { ok: false, pending: false, error: '当前应用没有 Android 后台命令结果接口' };
  return result;
}

export async function waitForAndroidCommand(commandId, {
  timeoutMs = 0,
  intervalMs = 500,
  now = () => Date.now(),
  wait = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
} = {}) {
  const id = String(commandId || '').trim();
  if (!id) return { ok: false, pending: false, error: '后台命令编号为空' };
  const deadline = now() + Math.max(0, Number(timeoutMs || 0));
  while (true) {
    const result = androidCommandResult(id);
    if (result?.ok === false) return { ok: false, pending: false, error: result.error || '读取后台命令结果失败' };
    if (!result?.pending) {
      const completed = result?.result || {};
      return {
        ok: completed.ok === true,
        pending: false,
        commandId: id,
        error: completed.ok === true ? '' : completed.error || '后台命令执行失败',
        completedAt: Number(completed.completedAt || 0),
      };
    }
    if (timeoutMs <= 0 || now() >= deadline) return { ok: true, pending: true, commandId: id };
    await wait(Math.max(1, Number(intervalMs || 1)));
  }
}

/**
 * Maps the Windows worker API used by the page to the encrypted Android
 * scheduler state. Commands are queued for the foreground service; game work
 * is never scheduled by this visible page.
 */
export async function requestAndroidBackground(pathname, { method = 'GET', body } = {}) {
  if (!isAndroidBackgroundAvailable()) throw unavailable();
  const service = androidBackgroundStatus();
  assertServiceReady(service);
  if (method === 'GET' && pathname === '/api/background/status') {
    const status = readState('scheduler-status');
    if (!status) throw unavailable();
    return { ...status, service, servicePhase: service.phase };
  }
  if (method === 'GET' && pathname === '/api/background/health') {
    const health = readState('scheduler-health');
    if (!health) throw unavailable();
    return { ok: true, ...health };
  }
  if (method === 'GET' && pathname === '/api/background/diagnostics') {
    const diagnostics = readState('scheduler-diagnostics');
    if (!diagnostics) throw new Error('诊断包尚未生成');
    return diagnostics;
  }
  const actions = {
    '/api/background/settings': 'settings',
    '/api/background/run': 'run',
    '/api/background/retry': 'retry',
    '/api/background/protocol/clear': 'protocol-clear',
  };
  const action = actions[pathname];
  if (method === 'POST' && action) {
    const result = callService('command', { action, payload: body || {} });
    if (!result?.ok) throw new Error(result?.error || '后台命令投递失败');
    return { ok: true, accepted: true, pending: true, commandId: result.commandId || '' };
  }
  throw new Error(`Android 后台接口不支持：${method} ${pathname}`);
}
