import test from 'node:test';
import assert from 'node:assert/strict';

import {
  claimBattlePassRewards,
  createDefaultBlackMarketConfig,
  evaluateBlackMarketRule,
  getTaskDailyActionId,
  getTaskDailySkipReason,
  runChallengeActions,
  runEvotower,
  runDailyBoss,
  runDailyPlan,
  runGenieDaily,
  runMonthlyActivityFill,
  runTower,
  runTriviaChallenge,
  runWeeklyFreeGoods,
  runWeeklyLegionPearl,
  sendCommand,
  withRole,
} from '../xyzw-build/frontend/src/admin/lib/game.js';
import {
  PageProtocolChangedError,
  attachPageTransport,
  clearPageProtocolProtection,
  createPageProtocolMonitor,
  pageProtocolStatus,
  pageTransport,
} from '../xyzw-build/frontend/src/admin/lib/transport.js';
import { readMainlineState } from '../xyzw-build/frontend/src/shared/mainline.js';
import {
  checkpointKey,
  clearCheckpoint,
  hashedCheckpointKey,
  readCheckpoint,
  writeCheckpoint,
} from '../xyzw-build/frontend/src/shared/checkpoint.js';

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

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

function activityPayload(overrides = {}) {
  return {
    activity: {
      activity: [],
      activityShop: {},
      myStoreInfo: {},
      warOrderActivityInfo: {},
      ...overrides,
    },
  };
}

function fakeAgent(handlers = {}, transportOptions = {}) {
  const calls = [];
  const agent = {
    connected: true,
    onPush: null,
    async send(command, body, timeout) {
      calls.push({ method: 'send', command, body, timeout });
      const handler = handlers[command];
      const value = typeof handler === 'function'
        ? await handler({ command, body, timeout, agent, calls })
        : handler;
      if (value instanceof Error) throw value;
      return value ?? { cmd: `${command}resp`, code: 0, body: {} };
    },
    async sendNoReply(command, body, waitMs) {
      calls.push({ method: 'sendNoReply', command, body, waitMs });
      const handler = handlers[command];
      const value = typeof handler === 'function'
        ? await handler({ command, body, waitMs, agent, calls })
        : handler;
      if (value instanceof Error) throw value;
      return value ?? { cmd: command, code: 0, synced: false };
    },
    sendNoWait(command, body) {
      calls.push({ method: 'sendNoWait', command, body });
      const handler = handlers[command];
      const value = typeof handler === 'function'
        ? handler({ command, body, agent, calls })
        : handler;
      if (value instanceof Error) throw value;
      return value ?? true;
    },
  };
  attachPageTransport(agent, {
    mode: 'normal',
    monitor: createPageProtocolMonitor({ storage: new MemoryStorage() }),
    wait: async () => {},
    now: () => 1_000,
    ...transportOptions,
  });
  return { agent, calls };
}

function commandNames(calls) {
  return calls.map((row) => row.command);
}

function checkpointAgent(handlers = {}, storage = new MemoryStorage(), identity = {}) {
  const fixture = fakeAgent(handlers);
  fixture.agent._xyzwCheckpointIdentity = {
    roleId: '10001',
    uid: '90001',
    id: 'role-1',
    name: '测试角色',
    ...identity,
  };
  fixture.agent._xyzwCheckpointStorage = storage;
  return { ...fixture, storage };
}

function storedCheckpoint(storage) {
  const row = [...storage.values.entries()].find(([key]) => key.startsWith('xyzwTaskCheckpointV1:'));
  return row ? { key: row[0], value: JSON.parse(row[1]) } : null;
}

test('dynamic free battle passes are claimed and verified by a read-back', async () => {
  const before = activityPayload({
    warOrderActivityInfo: {
      7: { actId: 7, purchased: false, purchased2: false, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: { 1: 1 } },
      1003: { actId: 1003, purchased: true, purchased2: false, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
    },
  });
  const after = structuredClone(before);
  after.activity.warOrderActivityInfo[7].rewardClaimed[1] = 1;
  let reads = 0;
  let claims = 0;
  const { agent, calls } = fakeAgent({
    activity_get: () => ({ code: 0, body: reads++ ? after : before }),
    activity_recyclewarorderrewardclaim: ({ body }) => claims++
      ? { code: 3500020, error: '没有可领取的奖励' }
      : { code: 0, body: { reward: [{ id: body.actId }] } },
  });

  const result = await claimBattlePassRewards(agent);

  assert.deepEqual(result.actIds, [7]);
  assert.equal(result.rewardCount, 1);
  assert.equal(result.claimCount, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(commandNames(calls), [
    'activity_get',
    'activity_recyclewarorderrewardclaim',
    'activity_recyclewarorderrewardclaim',
    'activity_get',
  ]);
  assert.deepEqual(calls[1].body, { actId: 7 });
});

test('dynamic free battle passes claim every unlocked reward until the server reports an empty pass', async () => {
  const before = activityPayload({
    warOrderActivityInfo: {
      7: { actId: 7, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: { 1: 1 } },
    },
  });
  const after = structuredClone(before);
  after.activity.warOrderActivityInfo[7].rewardClaimed = { 1: 1, 2: 1 };
  let reads = 0;
  let claims = 0;
  const { agent, calls } = fakeAgent({
    activity_get: () => ({ code: 0, body: reads++ ? after : before }),
    activity_recyclewarorderrewardclaim: () => {
      claims += 1;
      if (claims <= 2) return { code: 0, body: { reward: [{ id: 1016, value: 100 }, { id: 1017 }] } };
      return { code: 3500020, error: '没有可领取的奖励' };
    },
  });

  const result = await claimBattlePassRewards(agent);

  assert.equal(result.ok, true);
  assert.equal(result.rewardCount, 4);
  assert.equal(result.claimCount, 2);
  assert.equal(result.claims[0].verified, true);
  assert.equal(result.claims[0].stopReason, '没有可领取的奖励');
  assert.equal(claims, 3);
  assert.equal(commandNames(calls).filter((name) => name === 'activity_recyclewarorderrewardclaim').length, 3);
  assert.match(result.message, /领取 4 项奖励（2 次领取）/);
});

test('empty historical battle-pass placeholders do not trigger claim failures', async () => {
  const payload = activityPayload({
    warOrderActivityInfo: {
      1003: { actId: 1003, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
    },
  });
  const { agent, calls } = fakeAgent({ activity_get: () => ({ code: 0, body: payload }) });

  const result = await claimBattlePassRewards(agent);

  assert.equal(result.ok, true);
  assert.deepEqual(result.actIds, []);
  assert.deepEqual(result.failures, []);
  assert.match(result.message, /当前没有可领取的免费通行证奖励/);
  assert.deepEqual(commandNames(calls), ['activity_get']);
});

test('generic server rejection for an active pass with no available reward is reported as skipped', async () => {
  const payload = activityPayload({
    warOrderActivityInfo: {
      2612111: { actId: 2612111, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: { 261211101: 38 } },
    },
  });
  const { agent, calls } = fakeAgent({
    activity_get: () => ({ code: 0, body: payload }),
    activity_recyclewarorderrewardclaim: { code: 200020, error: '出了点小问题' },
  });

  const result = await claimBattlePassRewards(agent);

  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.skipped, [{ actId: 2612111, reason: '暂无可领取' }]);
  assert.equal(result.claimCount, 0);
  assert.match(result.message, /已检查 1 个免费通行证，暂无新奖励可领取/);
  assert.equal(calls.filter((row) => row.command === 'activity_recyclewarorderrewardclaim').length, 1);
});

test('real battle-pass command failures remain visible with their error detail', async () => {
  const payload = activityPayload({
    warOrderActivityInfo: {
      7: { actId: 7, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: { 1: 1 } },
    },
  });
  const { agent } = fakeAgent({
    activity_get: () => ({ code: 0, body: payload }),
    activity_recyclewarorderrewardclaim: { code: 500, error: '网络异常' },
  });

  const result = await claimBattlePassRewards(agent);

  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, ['通行证 7：网络异常']);
  assert.match(result.message, /通行证领取失败 1 项：通行证 7：网络异常/);
});

test('a single battle-pass task surfaces its detailed result in the task summary', async () => {
  const payload = activityPayload({
    warOrderActivityInfo: {
      1003: { actId: 1003, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
      2612111: { actId: 2612111, purchased: false, rewardClaimed: {}, taskClaimed: { 101: false }, complete: { 101: 38 } },
    },
  });
  const { agent } = fakeAgent({
    activity_get: () => ({ code: 0, body: payload }),
    activity_recyclewarorderrewardclaim: { code: 200020, error: '出了点小问题' },
    role_getroleinfo: { code: 0, body: { role: role() } },
  });

  const result = await runChallengeActions(agent, role(), {
    normalTower: false,
    evoTower: false,
    evoTowerKeys: false,
    dailyBoss: false,
    arena: false,
    battlePass: true,
    genieSweep: false,
    genieTickets: false,
    legionBossFree: false,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, '成功');
  assert.equal(result.detail, '已检查 1 个免费通行证，暂无新奖励可领取');
});

test('genie sweep timeout is confirmed from role statistics after the server side effect', async () => {
  const touchedAt = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000) + 60;
  const state = role({
    statistics: { 'genie:sweep:buy': 3 },
    statisticsTime: { 'genie:sweep:buy': touchedAt },
  });
  const { agent, calls } = fakeAgent({
    role_getroleinfo: () => ({ code: 0, body: { role: structuredClone(state) } }),
    genie_sweep: ({ body }) => {
      const key = `genie:daily:free:${body.genieId}`;
      state.statistics[key] = 1;
      state.statisticsTime[key] = touchedAt;
      if (body.genieId === 1) return new Error('请求超时: genie_sweep (10000ms)');
      return { code: 0, body: {} };
    },
  });

  const result = await runGenieDaily(agent, role(), { claimTickets: false });

  assert.equal(result.failed.length, 0);
  assert.deepEqual(result.swept, [1, 2, 3, 4]);
  assert.deepEqual(result.skipped, []);
  const sweeps = calls.filter((row) => row.command === 'genie_sweep');
  assert.equal(sweeps.length, 4);
  assert.deepEqual(sweeps[0].body, { genieId: 1 });
  assert.equal(sweeps[0].timeout, 10_000);
});

test('free genie tickets are reported only after role state confirms the increase', async () => {
  const touchedAt = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000) + 60;
  const state = role({
    statistics: { 'genie:sweep:buy': 0 },
    statisticsTime: { 'genie:sweep:buy': 0 },
  });
  for (const genieId of [1, 2, 3, 4]) {
    state.statistics[`genie:daily:free:${genieId}`] = 1;
    state.statisticsTime[`genie:daily:free:${genieId}`] = touchedAt;
  }
  const { agent, calls } = fakeAgent({
    role_getroleinfo: () => ({ code: 0, body: { role: structuredClone(state) } }),
    genie_buysweep: () => {
      state.statistics['genie:sweep:buy'] += 1;
      state.statisticsTime['genie:sweep:buy'] = touchedAt;
      return { code: 0, body: {} };
    },
  });

  const result = await runGenieDaily(agent, role(), { claimTickets: true });

  assert.equal(result.claimedTickets, 3);
  assert.deepEqual(result.ticketFailures, []);
  assert.deepEqual(result.skipped, [1, 2, 3, 4]);
  assert.equal(calls.filter((row) => row.method === 'sendNoReply' && row.command === 'genie_buysweep').length, 3);
});

test('ticket sending without a confirmed state change is not reported as success', async () => {
  const touchedAt = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000) + 60;
  const state = role({
    statistics: { 'genie:sweep:buy': 0 },
    statisticsTime: { 'genie:sweep:buy': 0 },
  });
  for (const genieId of [1, 2, 3, 4]) {
    state.statistics[`genie:daily:free:${genieId}`] = 1;
    state.statisticsTime[`genie:daily:free:${genieId}`] = touchedAt;
  }
  const { agent, calls } = fakeAgent({
    role_getroleinfo: () => ({ code: 0, body: { role: structuredClone(state) } }),
    genie_buysweep: { code: 0, body: {} },
  });

  const result = await runChallengeActions(agent, role(), {
    normalTower: false,
    evoTower: false,
    evoTowerKeys: false,
    dailyBoss: false,
    arena: false,
    battlePass: false,
    genieSweep: false,
    genieTickets: true,
    legionBossFree: false,
  });

  assert.equal(result.ok, false);
  assert.equal(result.items[0].key, 'genieTickets');
  assert.equal(result.items[0].ok, false);
  assert.match(result.items[0].message, /状态只确认新增 0 次/);
  assert.equal(calls.filter((row) => row.command === 'genie_sweep').length, 0);
});

test('weekly activity claims only explicit zero-price goods and verifies them', async () => {
  const before = activityPayload({
    activity: [{
      activityId: 8,
      name: '十殿星级试炼',
      data: {
        goodsList: [
          { name: '免费奖励', price: 0 },
          { name: '付费礼包', price: 100 },
          { name: '价格未知', price: null },
        ],
      },
    }],
    myStoreInfo: { 8: { complete: {} } },
  });
  const after = structuredClone(before);
  after.activity.myStoreInfo[8].complete[0] = 1;
  let reads = 0;
  const { agent, calls } = fakeAgent({
    activity_get: () => ({ code: 0, body: reads++ ? after : before }),
    activity_buystoregoods: { code: 0, body: {} },
  });

  const result = await runWeeklyFreeGoods(agent);

  assert.equal(result.ok, true);
  assert.equal(result.claimed.length, 1);
  assert.equal(result.claimed[0].price, 0);
  assert.deepEqual(commandNames(calls), ['activity_get', 'activity_buystoregoods', 'activity_get']);
  assert.deepEqual(calls[1].body, { activityId: 8, goodsIndex: 0, buyNum: 1 });
});

test('unknown prices stay read-only and explicitly enabled club pearl purchase is verified', async () => {
  const unknownPrice = fakeAgent({
    activity_get: {
      code: 0,
      body: activityPayload({
        activity: [{ activityId: 9, name: '活动', data: { goodsList: [{ name: '未知价格', price: null }] } }],
        myStoreInfo: { 9: { complete: {} } },
      }),
    },
  });
  const weekly = await runWeeklyFreeGoods(unknownPrice.agent);
  assert.equal(weekly.skipped, true);
  assert.deepEqual(commandNames(unknownPrice.calls), ['activity_get']);

  let pearlReads = 0;
  const club = fakeAgent({
    legion_storegoodslist: () => ({
      code: 0,
      body: {
        goodsList: [{ id: 6, name: '四圣宝珠碎片', price: 40 }],
        buyGoods: { 6: pearlReads++ ? 1 : 0 },
      },
    }),
    legion_storebuygoods: { code: 0, body: {} },
  });
  const pearl = await runWeeklyLegionPearl(club.agent, { enabled: true });
  assert.equal(pearl.ok, true);
  assert.equal(pearl.skipped, false);
  assert.match(pearl.message, /已购买本周四圣宝珠碎片/);
  assert.deepEqual(commandNames(club.calls), ['legion_storegoodslist', 'legion_storebuygoods', 'legion_storegoodslist']);
  assert.deepEqual(club.calls[1].body, { id: 6 });
});

test('daily boss challenges with verified response while mainline stays read-only', async () => {
  const { agent, calls } = fakeAgent({
    boss_getstate: { code: 0, body: { state: 1 } },
    fight_startboss: {
      code: 0,
      body: {
        battleData: {
          id: 321,
          mode: 5,
          version: 2,
          leftTeam: { roleId: '10001', team: { 0: { heroId: 1 } } },
          rightTeam: { team: { 0: { heroId: 2 } } },
        },
      },
    },
  });
  const boss = await runDailyBoss(agent, role({ bossId: 321 }), 1);
  assert.equal(boss.readOnly, false);
  assert.equal(boss.ok, true);
  assert.equal(boss.completed, 1);
  assert.equal(boss.requested, 1);
  assert.deepEqual(commandNames(calls), ['boss_getstate', 'fight_startboss', 'boss_getstate']);

  const mainline = readMainlineState(role(), {
    battleData: {
      id: 1,
      version: 2,
      leftTeam: { power: 5000, team: { 0: { heroId: 1 } } },
      rightTeam: { team: { 0: { heroId: 2 } } },
      options: { levelId: 100 },
    },
  });
  assert.equal(mainline.submitAvailable, false);
  assert.match(mainline.submitReason, /尚无可靠的主线结算与关卡推进命令样本/);
});

test('page protocol changes block every later command until protection is cleared', async () => {
  let reads = 0;
  const { agent, calls } = fakeAgent({
    role_getroleinfo: () => ({
      code: 0,
      body: { role: role(reads++ ? { power: '5000' } : {}) },
    }),
    activity_get: { code: 0, body: activityPayload() },
  });

  await sendCommand(agent, 'role_getroleinfo', {});
  await assert.rejects(
    sendCommand(agent, 'role_getroleinfo', {}),
    (error) => error instanceof PageProtocolChangedError && error.safetyStop === true,
  );
  await assert.rejects(
    sendCommand(agent, 'activity_get', {}),
    (error) => error instanceof PageProtocolChangedError
      && error.safetyStop === true
      && /role\.power/.test(error.message),
  );

  assert.equal(calls.length, 2);
  assert.equal(agent._xyzwMonitor.blocked, true);
  agent._xyzwMonitor.clear();
  agent._xyzwSafetyStop = null;
  await sendCommand(agent, 'activity_get', {});
  assert.equal(calls.length, 3);
});

test('page protocol helpers clear persisted protection for existing monitors', () => {
  const storage = new MemoryStorage();
  const monitor = createPageProtocolMonitor({ storage, now: () => 1000 });
  monitor.observe('role_getroleinfo', { role: role() });
  const changed = monitor.observe('role_getroleinfo', { role: role({ power: '5000' }) });

  assert.equal(changed.blocked, true);
  assert.equal(pageProtocolStatus({ storage }).blocked, true);
  assert.equal(pageProtocolStatus({ storage }).alerts.length, 1);

  const cleared = clearPageProtocolProtection({ storage });
  assert.equal(cleared.blocked, false);
  assert.deepEqual(cleared.fingerprints, {});
  assert.equal(monitor.blocked, false);

  const rebuilt = monitor.observe('role_getroleinfo', { role: role() });
  assert.equal(rebuilt.blocked, false);
  assert.ok(pageProtocolStatus({ storage }).fingerprints.role_getroleinfo);
});

test('read commands retry rate limits while write commands stop immediately', async () => {
  let readAttempts = 0;
  const reader = fakeAgent({
    role_getroleinfo: () => (readAttempts++ === 0
      ? { error: '操作太快，请稍后再试' }
      : { code: 0, body: { role: role() } }),
  });
  const roleBody = await sendCommand(reader.agent, 'role_getroleinfo', {});
  assert.equal(roleBody.role.roleId, '10001');
  assert.equal(reader.calls.length, 2);
  assert.equal(reader.agent._xyzwSafetyStop, undefined);

  const writer = fakeAgent({
    system_claimhangupreward: { error: '操作太快，请稍后再试' },
  });
  await assert.rejects(
    sendCommand(writer.agent, 'system_claimhangupreward', {}),
    (error) => error.safetyStop === true && /操作太快/.test(error.message),
  );
  await assert.rejects(sendCommand(writer.agent, 'role_getroleinfo', {}), /操作太快/);
  assert.equal(writer.calls.length, 1);
});

test('unknown commands are rejected before any network send', async () => {
  const { agent, calls } = fakeAgent();
  await assert.rejects(
    sendCommand(agent, 'unknown_write_command', {}),
    (error) => error.safetyStop === true && /白名单/.test(error.message),
  );
  assert.deepEqual(calls, []);
});

test('push transport falls back to the single reply without resending the command', async () => {
  const { agent, calls } = fakeAgent({
    study_startgame: { cmd: 'study_startgameresp', code: 0, body: { started: true } },
  });
  const result = await pageTransport(agent).sendPush('study_startgame', 'studyresp', {}, 5);
  assert.equal(result.responseCommand, 'study_startgameresp');
  assert.equal(result.payload.body.started, true);
  assert.deepEqual(commandNames(calls), ['study_startgame']);
});

test('completed weekly trivia skips both answers and repeated reward claims', async () => {
  const completedRole = role({
    study: {
      beginTime: Math.floor(Date.now() / 1000) - 7 * 86400,
      maxCorrectNum: 10,
      dailyMaxCorrectNum: 10,
      taskComplete: { 1: 'claimed', 2: 'claimed' },
    },
  });
  const fixture = fakeAgent();

  const result = await runTriviaChallenge(fixture.agent, completedRole);

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.started, false);
  assert.equal(result.claimed, 0);
  assert.match(result.detail, /全部领取.*未重复/);
  assert.deepEqual(fixture.calls, []);
});

test('default black market rules follow the configured buying thresholds', () => {
  const config = createDefaultBlackMarketConfig();
  const offer = (discount) => ({ discount, buyQuantity: 0 });

  assert.equal(evaluateBlackMarketRule(config.catalog[1], offer(1), config.rules[1]), true);
  assert.equal(evaluateBlackMarketRule(config.catalog[3], offer(1), config.rules[3]), true);
  assert.equal(evaluateBlackMarketRule(config.catalog[2], offer(0.6), config.rules[2]), true);
  assert.equal(evaluateBlackMarketRule(config.catalog[2], offer(0.7), config.rules[2]), false);
  assert.equal(evaluateBlackMarketRule(config.catalog[12], offer(0.7), config.rules[12]), true);
  assert.equal(evaluateBlackMarketRule(config.catalog[12], offer(0.8), config.rules[12]), false);
});

test('daily makeup runs selected unfinished tasks and can be cancelled safely', async () => {
  const dailyTask = { complete: { 2: 1, 14: 0 } };
  const fixture = fakeAgent({
    role_getroleinfo: { code: 0, body: { role: role({ dailyTask }) } },
  });
  const report = await runDailyPlan(fixture.agent, role({ dailyTask }), {
    selectedIds: [2, 14],
    mode: 'fill',
    claimRewards: false,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.items.map((item) => [item.id, item.ok, item.skipped]), [
    [2, true, true],
    [14, true, false],
  ]);
  assert.deepEqual(commandNames(fixture.calls), ['bottlehelper_claim', 'role_getroleinfo']);

  const control = new AbortController();
  const cancelling = fakeAgent({
    system_mysharecallback: () => {
      control.abort();
      return { cmd: 'system_mysharecallback', code: 0, synced: false };
    },
  });
  await assert.rejects(
    runDailyPlan(cancelling.agent, role({ dailyTask: { complete: { 2: 0, 14: 0 } } }), {
      selectedIds: [2, 14],
      mode: 'fill',
      claimRewards: false,
      signal: control.signal,
    }),
    (error) => error.cancelled === true,
  );
  assert.deepEqual(commandNames(cancelling.calls), ['system_mysharecallback']);
});

test('daily fill skips the second recruit after the one free recruit is used', async () => {
  const dailyTask = { complete: { 4: 1 } };
  const current = role({ dailyTask });
  const fixture = fakeAgent();

  const report = await runDailyPlan(fixture.agent, current, {
    selectedIds: [4],
    mode: 'fill',
    claimRewards: false,
  });

  assert.equal(report.items[0].ok, true);
  assert.equal(report.items[0].skipped, true);
  assert.match(report.items[0].message, /跳过第二次招募/);
  assert.equal(fixture.calls.some((row) => row.command === 'hero_recruit'), false);
});

test('daily-linked checklist tasks skip completed work and keep unfinished work runnable', () => {
  const completed = role({
    dailyTask: {
      complete: {
        2: 1,
        3: -1,
        4: 2,
        6: 3,
        7: 3,
        12: 1,
        13: -1,
      },
    },
  });
  for (const [taskKey, dailyTaskId] of [
    ['share', 2],
    ['gift-coins', 3],
    ['recruit', 4],
    ['gold-touch', 6],
    ['open-box', 7],
    ['blackmarket', 12],
    ['arena', 13],
  ]) {
    assert.equal(getTaskDailyActionId(taskKey), dailyTaskId);
    assert.match(getTaskDailySkipReason(completed, taskKey), /今日已完成.*自动跳过/);
  }
  assert.equal(getTaskDailyActionId('task-rewards'), null);
  assert.equal(getTaskDailySkipReason(completed, 'task-rewards'), '');
  const unfinished = role({ dailyTask: { complete: { 12: 0, 13: 2 } } });
  assert.equal(getTaskDailySkipReason(unfinished, 'blackmarket'), '');
  assert.equal(getTaskDailySkipReason(unfinished, 'arena'), '');

  const arenaGoalIncomplete = role({ dailyTask: { complete: { 13: -1 } } });
  assert.match(getTaskDailySkipReason(arenaGoalIncomplete, 'arena'), /自动跳过/);
  assert.equal(getTaskDailySkipReason(arenaGoalIncomplete, 'arena', { arenaCount: 5 }), '');
  const arenaGoalFinished = role({ dailyTask: { complete: { 13: 5 } } });
  assert.match(getTaskDailySkipReason(arenaGoalFinished, 'arena', { arenaCount: 5 }), /自动跳过/);
});

test('account lease conflicts stop before a game connection is opened', async () => {
  const originalFetch = globalThis.fetch;
  let callbackCalled = false;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: false,
    error: '该角色已有连接，已拒绝重复登录',
    holder: { source: '后台常驻调度', expiresAt: '2026-12-11T13:00:00.000Z' },
  }), { status: 409, headers: { 'Content-Type': 'application/json' } });
  try {
    await assert.rejects(
      withRole({ uid: '90001', roleId: '10001', token: 'mock-token-value-1234567890' }, async () => {
        callbackCalled = true;
      }),
      (error) => error.safetyStop === true && error.connectionBusy === true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(callbackCalled, false);
});

test('checkpoint keys are hashed and stored rows reject identities and response bodies', async () => {
  const identity = { roleId: '10001', uid: '90001', id: 'role-1', name: '测试角色' };
  assert.equal(checkpointKey('tower', identity), '');
  const key = await hashedCheckpointKey('tower', identity);
  assert.match(key, /^tower:[0-9a-f]{32}$/);
  assert.equal(key.includes('10001'), false);
  assert.equal(key.includes('90001'), false);
  assert.equal(key.includes('测试角色'), false);

  const storage = new MemoryStorage();
  assert.equal(writeCheckpoint(key, {
    task: 'tower',
    status: 'active',
    climbed: 3,
    token: 'mock-token-value-1234567890',
    roleId: '10001',
    response: { role: identity },
  }, { storageOverride: storage, now: () => 1234 }), true);
  const row = storedCheckpoint(storage);
  assert.deepEqual(Object.keys(row.value).sort(), [
    'climbed',
    'status',
    'task',
    'updatedAt',
    'version',
  ]);
  assert.equal(JSON.stringify(row.value).includes('10001'), false);
  assert.equal(JSON.stringify(row.value).includes('mock-token'), false);
  assert.deepEqual(readCheckpoint(key, { storageOverride: storage }), {
    task: 'tower',
    status: 'active',
    climbed: 3,
  });
  clearCheckpoint(key, { storageOverride: storage });
  assert.equal(storedCheckpoint(storage), null);
});

test('tower checkpoint resumes from live role state and clears on completion', async () => {
  const key = await hashedCheckpointKey('tower', { roleId: '10001' });
  const storage = new MemoryStorage();
  writeCheckpoint(key, {
    task: 'tower',
    status: 'active',
    climbed: 2,
    attempts: 2,
    noProgress: 1,
    energy: 99,
    towerId: 999,
    startedAt: 100,
    lastConfirmedAt: 1000,
  }, { storageOverride: storage, now: () => 1000 });

  const { agent, calls } = checkpointAgent({
    role_getroleinfo: { code: 0, body: { role: role({ tower: { id: 41, energy: 1, reward: {} } }) } },
    fight_starttower: {
      code: 0,
      body: { role: { tower: { id: 42, energy: 0, reward: {} } } },
    },
  }, storage);

  const climbed = await runTower(agent, role({ tower: { id: 1, energy: 99, reward: {} } }), {
    limit: 10,
    checkpointStorage: storage,
    now: () => 2000,
  });

  assert.equal(climbed, 3);
  assert.deepEqual(commandNames(calls), ['role_getroleinfo', 'fight_starttower']);
  assert.equal(storedCheckpoint(storage), null);
});

test('tower checkpoint survives a connection failure and is removed on cancellation', async () => {
  const storage = new MemoryStorage();
  let fights = 0;
  const interrupted = checkpointAgent({
    fight_starttower: () => {
      if (fights++ === 0) {
        return { code: 0, body: { role: { tower: { id: 8, energy: 4, reward: {} } } } };
      }
      throw new Error('连接已关闭 code=1006');
    },
  }, storage);
  interrupted.agent._xyzwCheckpointIdentity = { roleId: '10001' };
  await assert.rejects(
    runTower(interrupted.agent, role({ tower: { id: 7, energy: 5, reward: {} } }), {
      limit: 10,
      checkpointStorage: storage,
      now: () => 2000,
    }),
    (error) => /连接已关闭/.test(error.message),
  );
  const saved = storedCheckpoint(storage);
  assert.equal(saved.value.climbed, 1);
  assert.equal(saved.value.energy, 4);

  const cancelledStorage = new MemoryStorage();
  const controller = new AbortController();
  controller.abort();
  const cancelled = checkpointAgent({}, cancelledStorage);
  await assert.rejects(
    runTower(cancelled.agent, role({ tower: { id: 7, energy: 5, reward: {} } }), {
      limit: 10,
      checkpointStorage: cancelledStorage,
      now: () => 2000,
      signal: controller.signal,
    }),
    (error) => error.cancelled === true,
  );
  assert.equal(storedCheckpoint(cancelledStorage), null);
});

test('evo tower checkpoint keeps counters but trusts the live server state', async () => {
  const key = await hashedCheckpointKey('evotower', { roleId: '10001' });
  const storage = new MemoryStorage();
  writeCheckpoint(key, {
    task: 'evotower',
    status: 'active',
    climbed: 4,
    attempts: 4,
    rewardClaims: 1,
    noProgress: 0,
    energy: 99,
    towerId: 999,
    startedAt: 100,
    lastConfirmedAt: 1000,
  }, { storageOverride: storage, now: () => 1000 });
  let reads = 0;
  const { agent, calls } = checkpointAgent({
    evotower_getinfo: () => ({
      code: 0,
      body: reads++
        ? { evoTower: { towerId: 12, energy: 0, rewardTowerId: 1 } }
        : { evoTower: { towerId: 11, energy: 1, rewardTowerId: 1 } },
    }),
    evotower_readyfight: { code: 0, body: {} },
    evotower_fight: { code: 0, body: {} },
  }, storage);

  const result = await runEvotower(agent, {
    limit: 10,
    checkpointStorage: storage,
    now: () => 2000,
  });

  assert.equal(result.climbed, 5);
  assert.equal(result.energy, 0);
  assert.equal(result.resumed, true);
  assert.deepEqual(commandNames(calls), [
    'evotower_getinfo',
    'evotower_readyfight',
    'evotower_fight',
    'evotower_getinfo',
  ]);
  assert.equal(storedCheckpoint(storage), null);
});

test('evo tower reports failure when a reward claim fails after the last fight', async () => {
  const storage = new MemoryStorage();
  const { agent, calls } = checkpointAgent({
    evotower_getinfo: {
      code: 0,
      body: { evoTower: { towerId: 9, energy: 1, rewardTowerId: 0 } },
    },
    evotower_readyfight: { code: 0, body: {} },
    evotower_fight: {
      code: 0,
      body: { evoTower: { towerId: 10, energy: 0, rewardTowerId: 0 } },
    },
    evotower_claimreward: () => new Error('宝箱领取失败'),
  }, storage);

  const result = await runEvotower(agent, {
    limit: 10,
    checkpointStorage: storage,
    now: () => 2000,
  });

  assert.equal(result.ok, false);
  assert.equal(result.climbed, 1);
  assert.equal(result.energy, 0);
  assert.match(result.message, /宝箱领取失败/);
  assert.deepEqual(commandNames(calls), [
    'evotower_getinfo',
    'evotower_readyfight',
    'evotower_fight',
    'evotower_claimreward',
  ]);
  assert.equal(storedCheckpoint(storage), null);
});

test('monthly capture checkpoint stores only server-confirmed progress', async () => {
  const storage = new MemoryStorage();
  let activityReads = 0;
  const progress = [10, 20, 320];
  const { agent, calls } = checkpointAgent({
    activity_get: () => ({
      code: 0,
      body: activityPayload({
        myMonthInfo: { 2: { num: progress[Math.min(activityReads++, progress.length - 1)] } },
        myArenaInfo: 0,
      }),
    }),
    artifact_lottery: { code: 0, body: {} },
  }, storage);

  const report = await runMonthlyActivityFill(agent, role(), {
    normalCapture: true,
    arena: false,
    sessionCaptureBatches: 2,
    checkpointStorage: storage,
    now: () => 2000,
  });

  assert.equal(report.ok, true);
  assert.equal(report.progress.normalCapture, 320);
  assert.deepEqual(commandNames(calls), [
    'activity_get',
    'artifact_lottery',
    'activity_get',
    'artifact_lottery',
    'activity_get',
    'activity_get',
    'role_getroleinfo',
  ]);
  assert.equal(storedCheckpoint(storage), null);
});

test('monthly capture does not checkpoint an unconfirmed command before read-back', async () => {
  const storage = new MemoryStorage();
  const { agent } = checkpointAgent({
    activity_get: {
      code: 0,
      body: activityPayload({ myMonthInfo: { 2: { num: 10 } }, myArenaInfo: 0 }),
    },
    artifact_lottery: () => {
      const error = new Error('连接已关闭 code=1006');
      throw error;
    },
  }, storage);

  await assert.rejects(
    runMonthlyActivityFill(agent, role(), {
      normalCapture: true,
      arena: false,
      checkpointStorage: storage,
      now: () => 2000,
    }),
    (error) => error.reconnectRecommended === true
      && error.cause instanceof Error
      && /连接已关闭/.test(error.cause.message),
  );
  assert.equal(storedCheckpoint(storage), null);
});
