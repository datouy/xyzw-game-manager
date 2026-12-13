import { loadAutomationSettings } from './automationSettings.js';
import {
  androidBackgroundStatus,
  androidCommandResult,
  ensureAndroidBackgroundService,
  isAndroidBackgroundAvailable,
  requestAndroidBackground,
  requestAndroidNotifications,
  startAndroidBackgroundService,
  stopAndroidBackgroundService,
} from './nativeBackground.js';

export const BACKGROUND_TASKS = Object.freeze(['hangup', 'salt', 'legacy', 'activityFree']);
export const BACKGROUND_REFRESH_MS = 10 * 1000;

function emptyTaskSnapshot(task, settings, error = '') {
  return {
    task,
    available: false,
    running: false,
    enabled: Boolean(settings?.[`${task}Enabled`]),
    intervalMs: 0,
    nextDueAt: 0,
    accounts: [],
    error,
    updatedAt: Date.now(),
  };
}

/** Map the page settings to the worker's persisted scheduler settings. */
export function toWorkerSettings(settings = {}) {
  return {
    hangupEnabled: settings.hangupEnabled === true,
    hangupIntervalHours: settings.hangupIntervalHours,
    saltEnabled: settings.saltEnabled === true,
    saltCheckIntervalMinutes: settings.saltCheckIntervalMinutes,
    saltMode: settings.saltOnlyRenew === false ? 'restart_and_claim' : 'restart',
    legacyEnabled: settings.legacyEnabled === true,
    legacyIntervalHours: settings.legacyIntervalHours,
    activityFreeEnabled: settings.activityFreeEnabled === true,
    activityFreeIntervalHours: settings.activityFreeIntervalHours,
    cautiousMode: settings.cautiousMode === true,
    notificationsEnabled: settings.notificationsEnabled === true,
    dailySummaryEnabled: settings.dailySummaryEnabled === true,
  };
}

export function taskSnapshot(status, task, settings) {
  if (!status || status.ok === false) return emptyTaskSnapshot(task, settings, '后台常驻服务未运行');
  const jobs = (status.scheduler?.jobs || []).filter((job) => job.task === task);
  const enabled = Boolean(status.settings?.[`${task}Enabled`]);
  const nextDueAt = jobs.length ? Math.min(...jobs.map((job) => Number(job.nextDueAt || 0))) : 0;
  return {
    task,
    available: true,
    // `ticking` is a worker-wide flag. It must not make every task appear to
    // be running while the worker is processing an unrelated account/job.
    running: jobs.some((job) => job.status === 'running'),
    enabled,
    intervalMs: task === 'hangup'
      ? Number(status.settings?.hangupIntervalHours || 0) * 60 * 60 * 1000
      : task === 'salt'
        ? Number(status.settings?.saltCheckIntervalMinutes || 0) * 60 * 1000
        : task === 'legacy'
          ? Number(status.settings?.legacyIntervalHours || 0) * 60 * 60 * 1000
          : Number(status.settings?.activityFreeIntervalHours || 0) * 60 * 60 * 1000,
    nextDueAt,
    accounts: jobs.map((job) => ({
      key: job.accountKey,
      name: job.accountName || '未命名角色',
      status: job.status,
      lastSuccessAt: Number(job.lastSuccessAt || 0),
      lastAttemptAt: Number(job.lastAttemptAt || 0),
      nextDueAt: Number(job.nextDueAt || 0),
      message: job.message || '',
    })),
    error: '',
    updatedAt: Date.now(),
  };
}

async function request(pathname, { method = 'GET', body } = {}) {
  if (isAndroidBackgroundAvailable()) return requestAndroidBackground(pathname, { method, body });
  const options = { method, cache: 'no-store' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(pathname, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || `后台接口请求失败：HTTP ${response.status}`);
    error.code = payload.code || `HTTP_${response.status}`;
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function requestBackground(pathname, options = {}) {
  return request(pathname, options);
}

/**
 * Read-only page client for the persistent worker. It never schedules game
 * work in the browser: it only syncs settings, displays worker state and asks
 * the worker to run or retry a persisted job.
 */
export function createBackgroundSchedulerClient({
  requestJson = request,
  loadSettings = loadAutomationSettings,
  refreshMs = BACKGROUND_REFRESH_MS,
  setTimer = (callback, delay) => setInterval(callback, delay),
  clearTimer = (timer) => clearInterval(timer),
  eventTarget = globalThis.window || null,
  android = isAndroidBackgroundAvailable(),
  readAndroidStatus = androidBackgroundStatus,
  ensureAndroidService = ensureAndroidBackgroundService,
  startAndroidService = startAndroidBackgroundService,
  stopAndroidService = stopAndroidBackgroundService,
  readAndroidCommandResult = androidCommandResult,
  requestAndroidNotificationPermission = requestAndroidNotifications,
} = {}) {
  let started = false;
  let timer = null;
  let refreshing = null;
  let boot = null;
  let available = false;
  let lastError = '';
  let status = null;
  let service = android ? readAndroidStatus() : null;
  const listeners = new Set();
  const serviceListeners = new Set();
  const commandListeners = new Set();
  const commandResultListeners = new Set();
  const pendingCommands = new Map();
  let onSettings = null;
  let onCredentials = null;

  function settings() {
    return loadSettings();
  }

  function snapshots() {
    const current = settings();
    return Object.fromEntries(BACKGROUND_TASKS.map((task) => [
      task,
      available
        ? taskSnapshot(status, task, current)
        : emptyTaskSnapshot(task, current, lastError || '后台常驻服务未运行'),
    ]));
  }

  function publish() {
    const value = snapshots();
    for (const listener of listeners) listener(value);
    for (const listener of serviceListeners) listener(service);
    return value;
  }

  function publishCommands() {
    const value = [...pendingCommands.values()].map((row) => ({ ...row }));
    for (const listener of commandListeners) listener(value);
    return value;
  }

  function trackCommand(response, detail = {}) {
    if (!response?.accepted || !response.commandId) return response;
    pendingCommands.set(response.commandId, {
      id: response.commandId,
      action: detail.action || '',
      task: detail.task || '',
      label: detail.label || '',
      submittedAt: Date.now(),
    });
    publishCommands();
    return response;
  }

  function pollCommands() {
    if (!android || !pendingCommands.size) return;
    for (const [id, row] of [...pendingCommands]) {
      let result;
      try {
        result = readAndroidCommandResult(id);
      } catch (error) {
        result = { ok: false, pending: false, error: error?.message || String(error) };
      }
      if (result?.ok === false && result.pending !== true) {
        pendingCommands.delete(id);
        const failed = { ...row, ok: false, error: result.error || '读取后台命令结果失败', completedAt: 0 };
        for (const listener of commandResultListeners) listener(failed);
        publishCommands();
        continue;
      }
      if (result?.pending !== false) continue;
      const completed = result.result || {};
      pendingCommands.delete(id);
      const event = {
        ...row,
        ok: completed.ok === true,
        error: completed.ok === true ? '' : completed.error || '后台命令执行失败',
        completedAt: Number(completed.completedAt || 0),
      };
      for (const listener of commandResultListeners) listener(event);
      publishCommands();
    }
  }

  function updateService() {
    if (!android) {
      service = {
        available: available,
        ok: available,
        running: available,
        ready: available,
        enabled: available,
        phase: available ? 'ready' : 'unavailable',
        error: available ? '' : lastError,
      };
      return service;
    }
    try {
      service = readAndroidStatus();
    } catch (error) {
      service = {
        available: true,
        ok: false,
        running: false,
        ready: false,
        enabled: false,
        phase: 'error',
        error: error?.message || String(error),
      };
    }
    return service;
  }

  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      updateService();
      try {
        status = await requestJson('/api/background/status');
        available = true;
        lastError = '';
      } catch (error) {
        status = null;
        available = false;
        lastError = error.message || String(error);
      }
      updateService();
      pollCommands();
      return publish();
    })();
    try {
      return await refreshing;
    } finally {
      refreshing = null;
    }
  }

  async function syncSettings() {
    const response = await requestJson('/api/background/settings', {
      method: 'POST',
      body: toWorkerSettings(settings()),
    });
    trackCommand(response, { action: 'settings', label: '同步后台设置' });
    await refresh();
    return response;
  }

  async function runTask(task, { force = true, accountKey = '' } = {}) {
    if (!BACKGROUND_TASKS.includes(task)) throw new Error(`未知的后台任务：${task}`);
    if (android && service?.phase !== 'ready') {
      await startService({ requestNotifications: false });
    } else {
      await syncSettings();
    }
    const response = await requestJson('/api/background/run', {
      method: 'POST',
      body: { force, task, accountKey },
    });
    trackCommand(response, { action: 'run', task, label: `执行${task}` });
    await refresh();
    return response;
  }

  async function retryIncomplete() {
    const response = await requestJson('/api/background/retry', { method: 'POST', body: {} });
    trackCommand(response, { action: 'retry', label: '重试未完成账号' });
    await refresh();
    return response;
  }

  async function clearProtocolBlock() {
    const response = await requestJson('/api/background/protocol/clear', { method: 'POST', body: {} });
    trackCommand(response, { action: 'protocol-clear', label: '解除后台协议保护' });
    await refresh();
    return response;
  }

  function commandResult(commandId) {
    if (!android) return { ok: true, pending: false, result: { ok: true } };
    return readAndroidCommandResult(commandId);
  }

  async function startService(options = {}) {
    if (!android) throw new Error('当前平台没有 Android 后台服务');
    const result = await startAndroidService(options);
    updateService();
    if (!result?.ok) {
      const error = new Error(result?.error || 'Android 后台服务启动失败');
      error.service = result?.service || service;
      throw error;
    }
    await syncSettings();
    return result;
  }

  async function stopService(options = {}) {
    if (!android) throw new Error('当前平台没有 Android 后台服务');
    const result = await stopAndroidService(options);
    status = null;
    available = false;
    lastError = result?.error || 'Android 后台常驻服务已停用';
    updateService();
    publish();
    return result;
  }

  function requestNotifications() {
    if (!android) throw new Error('当前平台没有 Android 通知接口');
    const result = requestAndroidNotificationPermission();
    updateService();
    publish();
    if (!result?.ok) throw new Error(result?.error || '无法打开系统通知授权');
    return result;
  }

  function start() {
    if (started) return boot;
    started = true;
    onSettings = () => { syncSettings().catch(() => refresh()); };
    onCredentials = () => { syncSettings().catch(() => refresh()); };
    eventTarget?.addEventListener?.('xyzw:automation-settings', onSettings);
    eventTarget?.addEventListener?.('xyzw:credentials-changed', onCredentials);
    boot = (async () => {
      try {
        if (android) {
          // Restore an enabled service after a system stop, but never start a
          // service the user disabled and never hide a damaged native state.
          const ensured = await ensureAndroidService({ requestNotifications: false });
          updateService();
          if (ensured?.ok && service?.phase === 'ready') await syncSettings();
          else await refresh();
          return;
        }
        // Push the page settings once at startup so the persisted worker cannot
        // keep stale intervals from an earlier page session.
        await syncSettings().catch(() => refresh());
      } catch (error) {
        status = null;
        available = false;
        lastError = error?.message || String(error);
        publish();
      }
    })();
    timer = setTimer(() => { refresh(); }, refreshMs);
    return boot;
  }

  function stop() {
    if (!started) return;
    started = false;
    boot = null;
    if (timer) clearTimer(timer);
    timer = null;
    if (onSettings) eventTarget?.removeEventListener?.('xyzw:automation-settings', onSettings);
    if (onCredentials) eventTarget?.removeEventListener?.('xyzw:credentials-changed', onCredentials);
    onSettings = null;
    onCredentials = null;
  }

  return {
    start,
    stop,
    refresh,
    syncSettings,
    runTask,
    retryIncomplete,
    clearProtocolBlock,
    commandResult,
    startService,
    stopService,
    requestNotifications,
    get available() { return available; },
    get error() { return lastError; },
    get service() { return service; },
    get pendingCommands() { return [...pendingCommands.values()].map((row) => ({ ...row })); },
    snapshots,
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshots());
      return () => listeners.delete(listener);
    },
    subscribeService(listener) {
      serviceListeners.add(listener);
      listener(service);
      return () => serviceListeners.delete(listener);
    },
    subscribeCommands(listener) {
      commandListeners.add(listener);
      listener([...pendingCommands.values()].map((row) => ({ ...row })));
      return () => commandListeners.delete(listener);
    },
    subscribeCommandResults(listener) {
      commandResultListeners.add(listener);
      return () => commandResultListeners.delete(listener);
    },
  };
}

export const backgroundScheduler = createBackgroundSchedulerClient();

export function getBackgroundTaskSnapshot(task) {
  return backgroundScheduler.snapshots()[task];
}

export function subscribeBackgroundTask(task, listener) {
  return backgroundScheduler.subscribe((value) => listener(value[task]));
}

export function checkBackgroundTask(task, options = {}) {
  return backgroundScheduler.runTask(task, options);
}

export function startBackgroundScheduler() {
  backgroundScheduler.start();
}
