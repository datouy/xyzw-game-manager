import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createBackgroundSchedulerClient,
  taskSnapshot,
  toWorkerSettings,
} from '../xyzw-build/frontend/src/admin/lib/backgroundScheduler.js';

const settings = {
  hangupEnabled: true,
  hangupIntervalHours: 8,
  saltEnabled: true,
  saltCheckIntervalMinutes: 30,
  saltOnlyRenew: true,
  legacyEnabled: true,
  legacyIntervalHours: 6,
  activityFreeEnabled: false,
  activityFreeIntervalHours: 24,
  cautiousMode: false,
  notificationsEnabled: true,
  dailySummaryEnabled: true,
};

function workerStatus() {
  return {
    ok: true,
    ticking: false,
    settings: {
      hangupEnabled: true,
      hangupIntervalHours: 8,
      saltEnabled: true,
      saltCheckIntervalMinutes: 30,
      saltMode: 'restart',
      legacyEnabled: true,
      legacyIntervalHours: 6,
      activityFreeEnabled: false,
      activityFreeIntervalHours: 24,
    },
    scheduler: {
      jobs: [
        {
          task: 'hangup',
          key: 'hangup:acct_0123456789abcdef',
          accountKey: 'acct_0123456789abcdef',
          accountName: '角色一',
          status: 'success',
          lastSuccessAt: 2_000,
          lastAttemptAt: 2_000,
          nextDueAt: 9_000,
          message: '挂机奖励已领取',
        },
        {
          task: 'salt',
          key: 'salt:acct_0123456789abcdef',
          accountKey: 'acct_0123456789abcdef',
          accountName: '角色一',
          status: 'error',
          lastSuccessAt: 0,
          lastAttemptAt: 3_000,
          nextDueAt: 4_000,
          message: '执行失败：连接被占用',
        },
      ],
    },
  };
}

test('page settings map to persisted worker settings', () => {
  assert.deepEqual(toWorkerSettings(settings), {
    hangupEnabled: true,
    hangupIntervalHours: 8,
    saltEnabled: true,
    saltCheckIntervalMinutes: 30,
    saltMode: 'restart',
    legacyEnabled: true,
    legacyIntervalHours: 6,
    activityFreeEnabled: false,
    activityFreeIntervalHours: 24,
    cautiousMode: false,
    notificationsEnabled: true,
    dailySummaryEnabled: true,
  });
  assert.equal(toWorkerSettings({ ...settings, saltOnlyRenew: false }).saltMode, 'restart_and_claim');
});

test('worker task snapshot contains public account handles and no raw identity', () => {
  const snapshot = taskSnapshot(workerStatus(), 'hangup', settings);
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.nextDueAt, 9_000);
  assert.equal(snapshot.accounts[0].key, 'acct_0123456789abcdef');
  assert.equal(JSON.stringify(snapshot).includes('10001'), false);
  assert.equal(JSON.stringify(snapshot).includes('token'), false);
});

test('page client syncs settings and delegates execution to the worker', async () => {
  const calls = [];
  const client = createBackgroundSchedulerClient({
    loadSettings: () => settings,
    refreshMs: 60_000,
    setTimer: () => 1,
    clearTimer: () => {},
    requestJson: async (pathname, options = {}) => {
      calls.push({ pathname, options });
      if (pathname === '/api/background/status') return workerStatus();
      if (pathname === '/api/background/settings') return { ok: true, settings: {} };
      if (pathname === '/api/background/run') return { ok: true, results: [{ ok: true }] };
      throw new Error(`unexpected ${pathname}`);
    },
  });

  const result = await client.runTask('hangup');
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.pathname), [
    '/api/background/settings',
    '/api/background/status',
    '/api/background/run',
    '/api/background/status',
  ]);
  assert.deepEqual(calls[2].options.body, { force: true, task: 'hangup', accountKey: '' });
  assert.equal(client.available, true);
});

test('page client reports an offline worker and never falls back to browser timers', async () => {
  let timerCalls = 0;
  const client = createBackgroundSchedulerClient({
    loadSettings: () => settings,
    setTimer: () => { timerCalls += 1; return 1; },
    clearTimer: () => {},
    requestJson: async () => {
      const error = new Error('后台常驻服务未运行');
      error.code = 'BACKGROUND_UNAVAILABLE';
      throw error;
    },
  });

  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  const snapshot = client.snapshots().hangup;
  assert.equal(client.available, false);
  assert.equal(snapshot.available, false);
  assert.equal(snapshot.running, false);
  assert.match(snapshot.error, /后台常驻服务未运行/);
  await assert.rejects(() => client.runTask('hangup'), /后台常驻服务未运行/);
  assert.equal(timerCalls, 1);
});

test('start pushes current settings before the first status refresh', async () => {
  const calls = [];
  const client = createBackgroundSchedulerClient({
    loadSettings: () => settings,
    setTimer: () => 1,
    clearTimer: () => {},
    requestJson: async (pathname, options = {}) => {
      calls.push({ pathname, options });
      if (pathname === '/api/background/status') return workerStatus();
      if (pathname === '/api/background/settings') return { ok: true, settings: {} };
      throw new Error(`unexpected ${pathname}`);
    },
  });

  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls[0].pathname, '/api/background/settings');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[1].pathname, '/api/background/status');
  client.stop();
});

test('stop removes settings and credential listeners', async () => {
  const target = new EventTarget();
  const calls = [];
  const client = createBackgroundSchedulerClient({
    loadSettings: () => settings,
    setTimer: () => 1,
    clearTimer: () => {},
    eventTarget: target,
    requestJson: async (pathname) => {
      calls.push(pathname);
      if (pathname === '/api/background/status') return workerStatus();
      return { ok: true, settings: {} };
    },
  });

  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const before = calls.length;
  target.dispatchEvent(new Event('xyzw:automation-settings'));
  target.dispatchEvent(new Event('xyzw:credentials-changed'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(calls.length > before);

  client.stop();
  const afterStop = calls.length;
  target.dispatchEvent(new Event('xyzw:automation-settings'));
  target.dispatchEvent(new Event('xyzw:credentials-changed'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, afterStop);
});

test('worker-wide ticking does not mark an unrelated task as running', () => {
  const status = workerStatus();
  status.ticking = true;
  const snapshot = taskSnapshot(status, 'legacy', settings);
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.running, false);

  status.scheduler.jobs[0].status = 'running';
  assert.equal(taskSnapshot(status, 'hangup', settings).running, true);
  assert.equal(taskSnapshot(status, 'salt', settings).running, false);
});

test('android commands remain pending until a native result is available', async () => {
  const commandResults = [];
  const completions = [];
  let status = {
    available: true,
    ok: true,
    enabled: true,
    running: true,
    ready: true,
    phase: 'ready',
  };
  const client = createBackgroundSchedulerClient({
    android: true,
    loadSettings: () => settings,
    refreshMs: 60_000,
    setTimer: () => 1,
    clearTimer: () => {},
    readAndroidStatus: () => status,
    ensureAndroidService: async () => ({ ok: true, ...status }),
    startAndroidService: async () => ({ ok: true, service: status }),
    stopAndroidService: async () => ({ ok: true, service: { ...status, running: false, phase: 'disabled' } }),
    readAndroidCommandResult: (id) => commandResults.shift() || { ok: true, pending: true },
    requestJson: async (pathname) => {
      if (pathname === '/api/background/status') return workerStatus();
      if (pathname === '/api/background/settings') return { ok: true, accepted: true, pending: true, commandId: 'settings-1' };
      if (pathname === '/api/background/run') return { ok: true, accepted: true, pending: true, commandId: 'run-1' };
      if (pathname === '/api/background/retry') return { ok: true, accepted: true, pending: true, commandId: 'retry-1' };
      throw new Error(`unexpected ${pathname}`);
    },
  });
  client.subscribeCommandResults((event) => completions.push(event));

  const response = await client.runTask('hangup');
  assert.equal(response.accepted, true);
  assert.deepEqual(client.pendingCommands.map((row) => row.id), ['settings-1', 'run-1']);
  assert.equal(completions.length, 0);

  commandResults.push(
    { ok: true, pending: false, result: { ok: true, completedAt: 10 } },
    { ok: true, pending: false, result: { ok: false, error: '连接被占用', completedAt: 20 } },
  );
  await client.refresh();
  assert.equal(client.pendingCommands.length, 0);
  assert.deepEqual(completions.map((event) => ({ id: event.id, ok: event.ok, error: event.error })), [
    { id: 'settings-1', ok: true, error: '' },
    { id: 'run-1', ok: false, error: '连接被占用' },
  ]);
});

test('android startup restores an enabled service but never a disabled one', async () => {
  const ensured = [];
  const calls = [];
  let status = { available: true, enabled: true, running: false, ready: false, phase: 'stopped' };
  const client = createBackgroundSchedulerClient({
    android: true,
    loadSettings: () => settings,
    setTimer: () => 1,
    clearTimer: () => {},
    readAndroidStatus: () => status,
    ensureAndroidService: async (options) => {
      ensured.push(options);
      status = { available: true, enabled: true, running: true, ready: true, phase: 'ready' };
      return { ok: true, ...status };
    },
    requestJson: async (pathname) => {
      calls.push(pathname);
      if (pathname === '/api/background/status') return workerStatus();
      return { ok: true, settings: {} };
    },
  });

  await client.start();
  assert.deepEqual(ensured, [{ requestNotifications: false }]);
  assert.deepEqual(calls, ['/api/background/settings', '/api/background/status']);
  client.stop();
});

test('android service state is observable without using task snapshots', async () => {
  const states = [];
  const client = createBackgroundSchedulerClient({
    android: true,
    loadSettings: () => settings,
    setTimer: () => 1,
    clearTimer: () => {},
    readAndroidStatus: () => ({ available: true, enabled: true, running: true, ready: true, phase: 'ready' }),
    requestJson: async () => workerStatus(),
  });
  const unsubscribe = client.subscribeService((value) => states.push(value));
  await client.refresh();
  unsubscribe();
  assert.equal(states[0].phase, 'ready');
  assert.equal(states.at(-1).phase, 'ready');
});
