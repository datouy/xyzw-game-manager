import test from 'node:test';
import assert from 'node:assert/strict';

import {
  androidBackgroundStatus,
  androidCommandResult,
  backgroundServicePhase,
  isAndroidBackgroundAvailable,
  requestAndroidBackground,
  startAndroidBackgroundService,
  stopAndroidBackgroundService,
  waitForAndroidBackgroundReady,
  waitForAndroidCommand,
} from '../xyzw-build/frontend/src/admin/lib/nativeBackground.js';

function installBridges({ service = {}, state = {} } = {}) {
  globalThis.XyzwNativeService = service;
  globalThis.XyzwNativeState = state;
}

function clearBridges() {
  delete globalThis.XyzwNativeService;
  delete globalThis.XyzwNativeState;
}

function sequence(values) {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;
    return value;
  };
}

test.afterEach(() => clearBridges());

test('native status failures stay visible instead of becoming unavailable', () => {
  installBridges({
    service: { status: () => JSON.stringify({ ok: false, error: '加密状态已损坏' }) },
    state: { load: () => null },
  });
  const status = androidBackgroundStatus();
  assert.equal(isAndroidBackgroundAvailable(), true);
  assert.equal(status.available, true);
  assert.equal(status.phase, 'error');
  assert.match(status.error, /加密状态已损坏/);
});

test('service phases distinguish starting, ready, stopped and disabled', () => {
  assert.equal(backgroundServicePhase({ available: true, running: true, ready: true, enabled: true }), 'ready');
  assert.equal(backgroundServicePhase({ available: true, running: true, ready: false, enabled: true }), 'starting');
  assert.equal(backgroundServicePhase({ available: true, running: false, ready: false, enabled: true }), 'stopped');
  assert.equal(backgroundServicePhase({ available: true, running: false, ready: false, enabled: false }), 'disabled');
  assert.equal(backgroundServicePhase({ available: true, running: false, enabled: true, lastError: '页面崩溃' }), 'error');
  assert.equal(backgroundServicePhase({ available: false }), 'unavailable');
});

test('a starting service is never treated as ready', async () => {
  installBridges({
    service: { status: () => JSON.stringify({ available: true, enabled: true, running: true, ready: false }) },
    state: { load: () => JSON.stringify({ ok: true }) },
  });
  await assert.rejects(
    () => requestAndroidBackground('/api/background/status'),
    (error) => error.code === 'BACKGROUND_STARTING' && /正在启动/.test(error.message),
  );
});

test('corrupted encrypted state is an error and not an empty status', async () => {
  installBridges({
    service: { status: () => JSON.stringify({ available: true, enabled: true, running: true, ready: true }) },
    state: { load: () => '{"scheduler-status": ' },
  });
  await assert.rejects(() => requestAndroidBackground('/api/background/status'), /后台状态已损坏/);
});

test('native state errors are surfaced with their original reason', async () => {
  installBridges({
    service: { status: () => JSON.stringify({ available: true, enabled: true, running: true, ready: true }) },
    state: { load: () => '__XYZW_STATE_ERROR__:密钥不可用' },
  });
  await assert.rejects(() => requestAndroidBackground('/api/background/status'), /密钥不可用/);
});

test('start waits for readiness before asking for notifications', async () => {
  const calls = [];
  const nextStatus = sequence([
    { available: true, enabled: true, running: false, ready: false },
    { available: true, enabled: true, running: true, ready: false },
    { available: true, enabled: true, running: true, ready: true, notificationsGranted: false },
  ]);
  installBridges({
    service: {
      status: () => { calls.push('status'); return JSON.stringify(nextStatus()); },
      start: () => { calls.push('start'); return JSON.stringify({ ok: true, starting: true }); },
      requestNotifications: () => { calls.push('notifications'); return JSON.stringify({ ok: true, requested: true }); },
    },
    state: { load: () => null },
  });

  const result = await startAndroidBackgroundService({ timeoutMs: 1_000, intervalMs: 1, wait: async () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.service.phase, 'ready');
  assert.equal(result.notifications.requested, true);
  assert.equal(calls[0], 'start');
  assert.equal(calls.at(-1), 'notifications');
  assert.ok(calls.indexOf('notifications') > calls.lastIndexOf('status') - 1);
});

test('a start request that never becomes ready reports a timeout', async () => {
  installBridges({
    service: {
      status: () => JSON.stringify({ available: true, enabled: true, running: true, ready: false }),
      start: () => JSON.stringify({ ok: true, starting: true }),
    },
    state: { load: () => null },
  });
  let clock = 0;
  const result = await startAndroidBackgroundService({
    timeoutMs: 10,
    intervalMs: 5,
    now: () => clock,
    wait: async (delay) => { clock += delay; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.service.timeout, true);
  assert.match(result.error, /启动超时/);
});

test('readiness polling accepts the short stopped window after a start request', async () => {
  const nextStatus = sequence([
    { available: true, enabled: true, running: false, ready: false },
    { available: true, enabled: true, running: true, ready: true },
  ]);
  installBridges({
    service: { status: () => JSON.stringify(nextStatus()) },
    state: { load: () => null },
  });
  const ready = await waitForAndroidBackgroundReady({
    timeoutMs: 100,
    intervalMs: 1,
    wait: async () => {},
    pendingPhases: ['starting', 'stopped'],
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.phase, 'ready');
});

test('stop waits until the foreground service is really gone', async () => {
  const nextStatus = sequence([
    { available: true, enabled: false, running: true, ready: false },
    { available: true, enabled: false, running: false, ready: false },
  ]);
  installBridges({
    service: {
      status: () => JSON.stringify(nextStatus()),
      stop: () => JSON.stringify({ ok: true, stopping: true }),
    },
    state: { load: () => null },
  });
  const result = await stopAndroidBackgroundService({ timeoutMs: 100, intervalMs: 1, wait: async () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.service.running, false);
});

test('an accepted command stays pending until the native result arrives', async () => {
  const results = sequence([
    { ok: true, pending: true },
    { ok: true, pending: false, result: { id: 'cmd-1', ok: true, completedAt: 42 } },
  ]);
  installBridges({
    service: { commandResult: (payload) => { assert.equal(JSON.parse(payload).id, 'cmd-1'); return JSON.stringify(results()); } },
    state: { load: () => null },
  });
  const completed = await waitForAndroidCommand('cmd-1', { timeoutMs: 100, intervalMs: 1, wait: async () => {} });
  assert.equal(completed.ok, true);
  assert.equal(completed.pending, false);
  assert.equal(completed.completedAt, 42);
});

test('a failed native command result is reported as a failure', async () => {
  installBridges({
    service: { commandResult: () => JSON.stringify({ ok: true, pending: false, result: { ok: false, error: '连接被占用' } }) },
    state: { load: () => null },
  });
  const result = await waitForAndroidCommand('cmd-2', { timeoutMs: 0 });
  assert.equal(result.ok, false);
  assert.match(result.error, /连接被占用/);
});

test('command result read failures are not reported as pending work', async () => {
  installBridges({
    service: { commandResult: () => JSON.stringify({ ok: false, error: '命令结果已损坏' }) },
    state: { load: () => null },
  });
  assert.equal(androidCommandResult('cmd-3').ok, false);
  const result = await waitForAndroidCommand('cmd-3', { timeoutMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.pending, false);
  assert.match(result.error, /命令结果已损坏/);
});

test('queued commands are reported as accepted and pending', async () => {
  installBridges({
    service: {
      status: () => JSON.stringify({ available: true, enabled: true, running: true, ready: true }),
      command: (payload) => {
        const request = JSON.parse(payload);
        assert.equal(request.action, 'run');
        return JSON.stringify({ ok: true, accepted: true, duplicate: false, commandId: 'cmd-9' });
      },
    },
    state: { load: () => null },
  });
  const response = await requestAndroidBackground('/api/background/run', { method: 'POST', body: { task: 'hangup' } });
  assert.equal(response.ok, true);
  assert.equal(response.accepted, true);
  assert.equal(response.pending, true);
  assert.equal(response.commandId, 'cmd-9');
});

test('a disabled service rejects background reads instead of pretending to run', async () => {
  installBridges({
    service: { status: () => JSON.stringify({ available: true, enabled: false, running: false, ready: false }) },
    state: { load: () => null },
  });
  await assert.rejects(
    () => requestAndroidBackground('/api/background/health'),
    (error) => error.code === 'BACKGROUND_UNAVAILABLE' && /尚未启用/.test(error.message),
  );
});
