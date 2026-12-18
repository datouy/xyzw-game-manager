import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBackgroundApi } from '../background/api.mjs';
import { createBackgroundEngine } from '../background/engine.mjs';
import { createProtocolMonitor } from '../background/protocol-monitor.mjs';
import { createBackgroundSession } from '../background/session.mjs';
import { runActivityFreeTask, runHangupTask, runLegacyTask, runSaltTask } from '../background/tasks.mjs';
import { createSchedulerState } from '../xyzw-build/frontend/src/shared/scheduler-state.js';

function role(overrides = {}) {
  return {
    roleId: '10001',
    levelId: 100,
    power: 5000,
    gold: 1,
    diamond: 1,
    heroes: {},
    battleTeam: {},
    items: {},
    hangUp: { helpFriend: [] },
    bottleHelpers: { bottleHelper: {}, helperStopTime: 0 },
    dailyTask: {},
    ...overrides,
  };
}

function fakeSession(responses = {}) {
  const calls = [];
  const session = {
    calls,
    async connect() { calls.push(['connect']); return session; },
    async close() { calls.push(['close']); },
    assertWriteAllowed(commands) { calls.push(['assert', commands]); },
    async read(command) {
      calls.push(['read', command]);
      const value = responses[command];
      if (typeof value === 'function') return value();
      if (value === undefined) throw new Error(`missing response ${command}`);
      return value;
    },
    async write(command, body) {
      calls.push(['write', command, body]);
      const value = responses[command];
      if (typeof value === 'function') return value();
      return value || {};
    },
    async writeNoReply(command, body) {
      calls.push(['writeNoReply', command, body]);
      return responses[command] || {};
    },
  };
  return session;
}

test('background connect refreshes a token when the first role probe closes with 1006', async () => {
  const events = [];
  const created = [];
  const persisted = [];
  const roleId = String(900000 + process.pid);
  const account = { roleId, uid: roleId, name: '测试角色', token: 'stale', binKey: 'bin-1' };
  const agents = [
    {
      connected: false,
      async connect() { this.connected = true; },
      close() { this.connected = false; this.closed = true; },
      async send() { throw new Error('连接已关闭 code=1006'); },
    },
    {
      connected: false,
      async connect() { this.connected = true; },
      close() { this.connected = false; },
      async send(command) {
        assert.equal(command, 'role_getroleinfo');
        return { code: 0, body: { role: { roleId, uid: roleId, name: '测试角色' } } };
      },
    },
  ];
  const session = createBackgroundSession({
    account,
    readBin: () => Buffer.from('bin-1'),
    persistAccount: (value) => persisted.push(structuredClone(value)),
    onEvent: (type, detail) => events.push({ type, message: detail.message }),
    agentFactory: (token) => {
      const fake = agents[created.length];
      created.push({ token, fake });
      return fake;
    },
    convertBin: async () => ({ token: 'fresh' }),
    verifyRoleToken: async () => ({ roleId, uid: roleId, name: '测试角色' }),
  });

  await session.connect();

  assert.equal(created.length, 2);
  assert.equal(created[0].token, 'stale');
  assert.equal(created[1].token, 'fresh');
  assert.equal(created[0].fake.closed, true);
  assert.equal(account.token, 'fresh');
  assert.equal(persisted.at(-1).token, 'fresh');
  assert.equal(events.at(-1).type, 'reconnect');
  await session.close();
});

test('background hangup task uses only verified commands and reports helpers', async () => {
  let roleReads = 0;
  const session = fakeSession({
    role_getroleinfo: () => {
      roleReads += 1;
      const count = roleReads === 1 ? 3 : roleReads === 2 ? 0 : 4;
      return { role: role({ hangUp: { helpFriend: Array.from({ length: count }, () => ({})) } }) };
    },
    system_mysharecallback: { role: { hangUp: { helpFriend: [] } } },
  });
  const result = await runHangupTask(session);
  assert.equal(result.claimed, true);
  assert.match(result.message, /4\/4/);
  assert.equal(session.calls.filter((row) => row[1] === 'role_getroleinfo').length, 3);
  assert.equal(session.calls.filter((row) => row[1] === 'system_claimhangupreward').length, 2);
  assert.equal(session.calls.filter((row) => row[1] === 'system_mysharecallback').length, 4);
});

test('background legacy task starts, claims and restarts exploration', async () => {
  let reads = 0;
  const session = fakeSession({
    legacy_getinfo: () => ({ roleLegacy: { scheduleId: 7, hangUpBeginTime: reads++ ? 0 : 10 } }),
  });
  const result = await runLegacyTask(session);
  assert.equal(result.claimed, true);
  assert.deepEqual(session.calls.filter((row) => row[0] === 'write').map((row) => row[1]), ['legacy_claimhangup', 'legacy_beginhangup']);

  const closed = fakeSession({ legacy_getinfo: { roleLegacy: { scheduleId: 0, hangUpBeginTime: 0 } } });
  const skipped = await runLegacyTask(closed);
  assert.equal(skipped.claimed, false);
  assert.equal(closed.calls.some((row) => row[0] === 'write'), false);

  const notOpen = fakeSession({
    legacy_getinfo: { roleLegacy: { scheduleId: 7, hangUpBeginTime: 10 } },
    legacy_claimhangup: () => { throw new Error('活动未开放'); },
  });
  const waiting = await runLegacyTask(notOpen);
  assert.equal(waiting.claimed, false);
  assert.match(waiting.message, /当前未开放领取/);
});

test('background salt task follows policy and never accelerates', async () => {
  const now = Date.now();
  const body = {
    role: {
      bottleHelpers: {
        helperStopTime: Math.floor(now / 1000) + 3600,
        bottleHelper: {
          0: { bottleType: 1, helperState: 1, endTime: Math.floor(now / 1000) + 3600, obtainCnt: 0 },
          1: { bottleType: 2, helperState: 1, endTime: Math.floor(now / 1000) - 1, obtainCnt: 3 },
          2: { bottleType: 3, helperState: 0, endTime: 0, obtainCnt: 1 },
        },
      },
    },
  };
  const session = fakeSession({ bottlehelper_getinfo: body });
  const result = await runSaltTask(session, { saltMode: 'restart_and_claim' });
  assert.equal(result.claimed, true);
  assert.deepEqual(session.calls.filter((row) => row[0] === 'write').map((row) => row[1]), ['bottlehelper_claim', 'bottlehelper_stop', 'bottlehelper_start']);
  assert.equal(session.calls.some((row) => /acceler|speed/i.test(String(row[1]))), false);
});

test('background activity task claims explicit free goods and dynamic free passes with verification', async () => {
  const before = {
    activity: {
      activity: [{ activityId: 8, name: '十殿星级试炼', data: { goodsList: [{ name: '免费奖励', price: 0 }, { name: '付费礼包', price: 100 }] } }],
      activityShop: {},
      myStoreInfo: { 8: { complete: {} } },
      warOrderActivityInfo: {
        1: { actId: 1, purchased: false, purchased2: false, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: { 1: 1 } },
        1003: { actId: 1003, purchased: true, purchased2: false, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
      },
    },
  };
  const after = structuredClone(before);
  after.activity.myStoreInfo[8].complete[0] = 1;
  after.activity.warOrderActivityInfo[1].rewardClaimed[1] = 1;
  let activityReads = 0;
  let passClaims = 0;
  const session = fakeSession({
    activity_get: () => (activityReads++ ? after : before),
    activity_recyclewarorderrewardclaim: () => {
      passClaims += 1;
      if (passClaims === 1) return { reward: [{ id: 1 }] };
      throw Object.assign(new Error('没有可领取的奖励'), { code: 3500020 });
    },
  });
  const result = await runActivityFreeTask(session);
  assert.equal(result.claimed, true);
  assert.deepEqual(session.calls.filter((row) => row[0] === 'write').map((row) => row[1]), [
    'activity_buystoregoods',
    'activity_recyclewarorderrewardclaim',
    'activity_recyclewarorderrewardclaim',
  ]);
  assert.deepEqual(session.calls.find((row) => row[1] === 'activity_recyclewarorderrewardclaim')[2], { actId: 1 });
});

test('background activity task stays read-only when prices are unknown', async () => {
  const payload = {
    activity: {
      activity: [],
      activityShop: {},
      myStoreInfo: {},
      warOrderActivityInfo: {},
    },
  };
  const session = fakeSession({ activity_get: payload });
  const result = await runActivityFreeTask(session);
  assert.equal(result.claimed, false);
  assert.equal(session.calls.some((row) => row[0] === 'write'), false);
});

test('background activity task skips empty battle-pass placeholders and generic no-reward replies', async () => {
  const payload = {
    activity: {
      activity: [],
      activityShop: {},
      myStoreInfo: {},
      warOrderActivityInfo: {
        1003: { actId: 1003, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
        2612111: { actId: 2612111, purchased: false, rewardClaimed: {}, taskClaimed: { 101: false }, complete: { 101: 38 } },
      },
    },
  };
  const session = fakeSession({
    activity_get: payload,
    activity_recyclewarorderrewardclaim: () => {
      throw Object.assign(new Error('出了点小问题'), { code: 200020 });
    },
  });

  const result = await runActivityFreeTask(session);

  assert.equal(result.claimed, false);
  assert.match(result.message, /通行证 0 个（1 个暂无可领取）/);
  const writes = session.calls.filter((row) => row[0] === 'write');
  assert.deepEqual(writes.map((row) => [row[1], row[2]]), [
    ['activity_recyclewarorderrewardclaim', { actId: 2612111 }],
  ]);
});

test('protocol monitor blocks missing fields and type changes until explicitly cleared', () => {
  const saved = [];
  const monitor = createProtocolMonitor({}, { persist: (value) => saved.push(structuredClone(value)) });
  const valid = { role: role() };
  assert.equal(monitor.observe('role_getroleinfo', valid, 1).validation.ok, true);
  const changed = monitor.observe('role_getroleinfo', { role: role({ power: '5000' }) }, 2);
  assert.equal(changed.blocked, true);
  assert.deepEqual(changed.changes, [{ field: 'role.power', before: 'number', after: 'string' }]);
  const missing = createProtocolMonitor({}, { persist: () => {} });
  assert.equal(missing.observe('role_getroleinfo', { role: { roleId: 1 } }, 3).blocked, true);
  monitor.clearBlocked();
  assert.equal(monitor.blocked, false);
  assert.deepEqual(monitor.publicState().fingerprints, {});
  assert.ok(saved.length >= 2);
});

function memoryCredentials(accounts) {
  const state = { accounts: structuredClone(accounts), bins: {} };
  return {
    state,
    list: () => state.accounts,
    read: () => state,
    readBin: () => null,
    replace(value, { replace = false } = {}) {
      state.accounts = replace ? structuredClone(value.accounts) : [...state.accounts, ...structuredClone(value.accounts)];
      return state.accounts;
    },
    persistAccount(account) {
      const index = state.accounts.findIndex((row) => row.roleId === account.roleId);
      if (index >= 0) state.accounts[index] = structuredClone(account);
    },
  };
}

function engineFixture(accounts, taskRunner) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-background-'));
  const credentials = memoryCredentials(accounts);
  const notifications = [];
  const sessions = [];
  const engine = createBackgroundEngine({
    stateDir,
    credentials,
    notifier: { notify: async (title, message) => { notifications.push({ title, message }); return { ok: true }; } },
    sessionFactory: (options) => {
      const session = fakeSession();
      sessions.push({ options, session });
      return session;
    },
    taskRunner,
    tickMs: 60_000,
  });
  return { stateDir, credentials, notifications, sessions, engine };
}

test('background engine persists success, failure retry, health and restart recovery', async () => {
  const accounts = [{ roleId: '10001', uid: '90001', name: '角色一', token: 'token-value-1234567890', binKey: 'role:10001' }];
  let attempts = 0;
  const first = engineFixture(accounts, {
    hangup: async () => { attempts += 1; throw new Error('network down'); },
    salt: async () => ({ claimed: false, message: 'salt ok' }),
    legacy: async () => ({ claimed: true, message: 'legacy ok' }),
    activityFree: async () => ({ claimed: false, message: 'activity ok' }),
  });
  first.engine.updateSettings({
    hangupEnabled: true,
    saltEnabled: true,
    legacyEnabled: true,
    activityFreeEnabled: true,
    notificationsEnabled: true,
  });
  const failed = await first.engine.runDue();
  assert.equal(failed.ok, false);
  assert.equal(first.notifications.length, 1);
  assert.equal(first.engine.status().scheduler.jobs.find((row) => row.task === 'hangup').status, 'error');
  assert.equal(first.engine.health().incomplete.length, 1);

  const schedulerFile = path.join(first.stateDir, 'scheduler.json');
  const persisted = JSON.parse(fs.readFileSync(schedulerFile, 'utf8'));
  persisted.jobs['legacy:10001'].status = 'running';
  fs.writeFileSync(schedulerFile, JSON.stringify(persisted));

  const second = createBackgroundEngine({
    stateDir: first.stateDir,
    credentials: first.credentials,
    notifier: { notify: async () => ({ ok: true }) },
    sessionFactory: () => fakeSession(),
    taskRunner: {
      hangup: async () => ({ claimed: true, message: 'hangup ok' }),
      salt: async () => ({ claimed: false, message: 'salt ok' }),
      legacy: async () => ({ claimed: true, message: 'legacy ok' }),
      activityFree: async () => ({ claimed: false, message: 'activity ok' }),
    },
    tickMs: 60_000,
  });
  const started = second.start();
  assert.equal(started.recovered, 1);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await second.stop();
  assert.equal(attempts, 1);
  assert.equal(second.health().accounts[0].summary.successCount >= 1, true);
  assert.equal(second.diagnostics('test').containsCredentials, false);
  assert.equal(JSON.stringify(second.diagnostics('test')).includes('token-value-1234567890'), false);
});

test('background engine retries only incomplete accounts on demand', async () => {
  const accounts = [{ roleId: '10001', name: '角色一', token: 'token-value-1234567890' }];
  let runs = 0;
  const fixture = engineFixture(accounts, {
    hangup: async () => { runs += 1; if (runs === 1) throw new Error('failed'); return { message: 'ok' }; },
    salt: async () => ({ message: 'ok' }),
    legacy: async () => ({ message: 'ok' }),
    activityFree: async () => ({ message: 'ok' }),
  });
  fixture.engine.updateSettings({ hangupEnabled: true });
  await fixture.engine.runDue();
  const retried = await fixture.engine.retryIncomplete();
  assert.equal(retried.ok, true);
  assert.equal(runs, 2);
  assert.equal(fixture.engine.health().incomplete.length, 0);
});

test('background API requires its local key and never returns credentials', async () => {
  const fixture = engineFixture([], {
    hangup: async () => ({ message: 'ok' }),
    salt: async () => ({ message: 'ok' }),
    legacy: async () => ({ message: 'ok' }),
    activityFree: async () => ({ message: 'ok' }),
  });
  const server = createBackgroundApi(fixture.engine, { apiKey: 'secret-key', appVersion: 'test' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const denied = await fetch(`http://127.0.0.1:${port}/api/background/status`);
    assert.equal(denied.status, 403);
    const allowed = await fetch(`http://127.0.0.1:${port}/api/background/status`, { headers: { 'x-xyzw-background-key': 'secret-key' } });
    assert.equal(allowed.status, 200);
    const payload = await allowed.json();
    assert.equal(payload.ok, true);
    assert.equal(JSON.stringify(payload).includes('token-value'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('scheduler state file starts with a valid empty state', () => {
  const state = createSchedulerState(1);
  assert.deepEqual(state.jobs, {});
  assert.equal(state.updatedAt, 1);
});
