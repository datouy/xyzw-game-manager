import test from 'node:test';
import assert from 'node:assert/strict';

import { applyBackup, createBackup, mergeAccounts, parseBackup } from '../xyzw-build/frontend/src/shared/backup.js';
import {
  createSchedulerState,
  dueJobs,
  ensureJobs,
  markFailure,
  markRunning,
  markSuccess,
  normalizeSchedulerSettings,
  publicSchedulerState,
  recoverInterruptedJobs,
} from '../xyzw-build/frontend/src/shared/scheduler-state.js';
import { diffFingerprint, responseFingerprint, validateResponse } from '../xyzw-build/frontend/src/shared/schema.js';
import { responseCommandKey } from '../xyzw-build/xyzw-proto.js';
import {
  clubPurchaseAllowed,
  detectActivityCapabilities,
  discoverClubGoods,
  discoverActivities,
  freeBattlePasses,
  isActiveBattlePass,
  isBattlePassNoRewardError,
  isBattlePassSoftNoRewardError,
  readDailyBossState,
  scanFreeGoods,
  verifyBattlePassClaims,
  verifyFreeClaims,
} from '../xyzw-build/frontend/src/shared/activity-registry.js';
import { createMainlineProgress, evaluateMainlineAttempt, normalizeMainlinePolicy, readMainlineState, updateMainlineProgress } from '../xyzw-build/frontend/src/shared/mainline.js';
import {
  buildFeatureSnapshot,
  FEATURE_READ_COMMANDS,
  isFatalFeatureReadError,
  readClubSnapshot,
  readCollectionSnapshot,
  readFeatureResponses,
  readLegionWarSnapshot,
} from '../xyzw-build/frontend/src/shared/feature-snapshot.js';
import { buildResourcePlan, inventoryFromRole, normalizeResourcePlan } from '../xyzw-build/frontend/src/shared/resource-planner.js';
import { analyzeGrowth } from '../xyzw-build/frontend/src/shared/growth-analysis.js';
import { planSaltActions, readSaltSnapshot } from '../xyzw-build/frontend/src/shared/salt-strategy.js';
import { appendHealthEvents, createHealthEvent, dailyGains, summarizeHealth } from '../xyzw-build/frontend/src/shared/health.js';
import { createDiagnosticPackage, sanitizeDiagnostic } from '../xyzw-build/frontend/src/shared/diagnostics.js';
import { createCommandPacer } from '../xyzw-build/frontend/src/shared/pacing.js';

const account = (overrides = {}) => ({
  id: 'role-1',
  roleId: '10001',
  uid: '90001',
  name: '测试角色',
  token: 'token-value-1234567890',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('backup validates, migrates, merges and overwrites', () => {
  const legacy = { version: 1, accounts: [account()], theme: 'dark' };
  const parsed = parseBackup(JSON.stringify(legacy));
  assert.equal(parsed.format, 'xyzw-account-backup');
  assert.equal(parsed.migratedFrom, 1);
  assert.equal(parsed.accounts.length, 1);

  const current = { accounts: [account({ roleId: '10002', name: '旧角色' })], bins: [], settings: { theme: 'light', keep: true } };
  const backup = createBackup({ accounts: [account({ updatedAt: '2026-02-01T00:00:00.000Z' })], bins: [{ key: 'role:10001', valueBase64: 'AQID', updatedAt: '2026-02-01T00:00:00.000Z' }], settings: { imported: true } });
  const merged = applyBackup(current, backup, 'merge');
  assert.equal(merged.accounts.length, 2);
  assert.equal(merged.bins.length, 1);
  assert.deepEqual(merged.settings, { theme: 'light', keep: true, imported: true });

  const overwritten = applyBackup(current, backup, 'overwrite');
  assert.equal(overwritten.accounts.length, 1);
  assert.equal(overwritten.accounts[0].roleId, '10001');
  assert.deepEqual(overwritten.settings, { imported: true });
});

test('backup rejects malformed and oversized input', () => {
  assert.throws(() => parseBackup('{bad'), /有效 JSON/);
  assert.throws(() => parseBackup({ version: 99, accounts: [] }), /不支持的备份版本/);
  assert.throws(() => parseBackup({ version: 2, format: 'wrong', accounts: [] }), /格式标识/);
  assert.throws(() => parseBackup({ version: 2, format: 'xyzw-account-backup', accounts: [{ token: 'short' }] }), /有效 Token/);
  assert.throws(() => parseBackup({ version: 2, format: 'xyzw-account-backup', accounts: [], bins: [{ key: 'x', valueBase64: '%%%' }] }), /base64/);
});

test('account deduplication prefers role, uid, id then name', () => {
  const rows = mergeAccounts([
    account({ roleId: '', uid: '', id: '', name: 'same', token: 'old-token-1234567890' }),
    account({ roleId: '', uid: '', id: '', name: 'same', token: 'new-token-1234567890', updatedAt: '2026-03-01T00:00:00.000Z' }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token, 'new-token-1234567890');
});

test('scheduler accepts a seven-hour salt restart interval', () => {
  const settings = normalizeSchedulerSettings({ saltEnabled: true, saltCheckIntervalMinutes: 420 });
  assert.equal(settings.saltCheckIntervalMinutes, 420);
});

test('scheduler persists due work, retries and recovers interrupted jobs', () => {
  const settings = normalizeSchedulerSettings({
    hangupEnabled: true,
    saltEnabled: true,
    legacyEnabled: true,
    activityFreeEnabled: true,
    hangupIntervalHours: 2,
  });
  let state = ensureJobs(createSchedulerState(1_000), ['account-1'], settings, 1_000);
  assert.equal(Object.keys(state.jobs).length, 4);
  assert.equal(dueJobs(state, settings, 1_000).length, 4);

  state = markRunning(state, 'hangup:account-1', 1_000);
  state = markFailure(state, 'hangup:account-1', new Error('network'), 2_000);
  assert.equal(state.jobs['hangup:account-1'].status, 'error');
  assert.equal(state.jobs['hangup:account-1'].nextDueAt, 2_000 + 5 * 60 * 1000);

  state = markRunning(state, 'salt:account-1', 3_000);
  state = markSuccess(state, 'salt:account-1', settings, { message: 'ok', claimed: false, durationMs: 50 }, 4_000);
  assert.equal(state.jobs['salt:account-1'].nextDueAt, 4_000 + 60 * 60 * 1000);

  state.jobs['legacy:account-1'].status = 'running';
  const recovered = recoverInterruptedJobs(state, 5_000);
  assert.equal(recovered.recovered, 1);
  assert.equal(recovered.state.jobs['legacy:account-1'].nextDueAt, 5_000);

  const publicState = publicSchedulerState(recovered.state, [{ key: 'account-1', name: '角色一' }], 5_000);
  assert.equal(publicState.jobs[0].accountName, '角色一');
  assert.equal(publicState.jobs.some((job) => 'token' in job), false);
});

test('schema detects missing fields and fingerprint changes', () => {
  const body = { battleData: { id: 1, version: 2, leftTeam: { power: 10, team: {} }, rightTeam: { team: {} }, options: { levelId: 3 } } };
  assert.equal(validateResponse('fight_getlevelbattledata', body).ok, true);
  const missing = validateResponse('fight_getlevelbattledata', { battleData: { id: 1 } });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /battleData.version/);
  const before = responseFingerprint('fight_getlevelbattledata', body);
  const after = responseFingerprint('fight_getlevelbattledata', { battleData: { ...body.battleData, version: '2' } });
  assert.deepEqual(diffFingerprint(before, after), [{ field: 'battleData.version', before: 'number', after: 'string' }]);
  assert.deepEqual(diffFingerprint({ ...before, version: 3 }, after), []);
});

test('schema accepts current nested activity data and the legacy activity map', () => {
  const nested = {
    activity: {
      activity: [],
      activityShop: {},
      myStoreInfo: {},
      warOrderActivityInfo: {},
    },
  };
  const legacy = { activity: { 7: { activityId: 7 } }, myStoreInfo: {} };
  const nestedValidation = validateResponse('activity_get', nested);
  const legacyValidation = validateResponse('activity_get', legacy);
  assert.equal(nestedValidation.ok, true);
  assert.equal(legacyValidation.ok, true);
  assert.deepEqual(nestedValidation.fields, [
    'activity.activity',
    'activity.activityShop',
    'activity.myStoreInfo',
    'activity.warOrderActivityInfo',
  ]);
  assert.deepEqual(responseFingerprint('activity_get', nested).fields, {
    'activity.activity': 'array',
    'activity.activityShop': 'object',
    'activity.myStoreInfo': 'object',
    'activity.warOrderActivityInfo': 'object',
  });
  assert.equal(validateResponse('activity_get', { activity: { activity: [] } }).ok, false);
});

test('response aliases map collection and legacy response names to pending commands', () => {
  assert.equal(responseCommandKey('CollectionInfoResp'), 'collection_getinfo');
  assert.equal(responseCommandKey('evotowerinforesp'), 'evotower_getinfo');
  assert.equal(responseCommandKey('activity_warorderclaimresp'), 'activity_recyclewarorderrewardclaim');
  assert.equal(responseCommandKey('boss_getstateresp'), 'boss_getstate');
  assert.equal(responseCommandKey('syncresp'), 'sync');
  assert.equal(responseCommandKey(''), '');
});

test('collection, market and legion schemas validate current live shapes without values', () => {
  const collection = {
    collection: {
      collectMap: { 2: { curShowId: 20, colProcess: 1, totalProcess: 3, claimProcess: 0 } },
      heroSeries: { 101: { colProcess: 1 } },
      themeSeries: { 40001: { colProcess: 0 } },
      suitSeries: { 10103: { colProcess: 0 } },
      collectionLevel: 2,
      collectionScore: 30,
      claimScore: 0,
    },
  };
  assert.equal(validateResponse('collection_getinfo', collection).ok, true);
  assert.equal(validateResponse('collection_getinfo', collection.collection).ok, false);
  assert.deepEqual(responseFingerprint('collection_getinfo', collection).fields, {
    'collection.collectMap': 'object',
    'collection.heroSeries': 'object',
    'collection.themeSeries': 'object',
    'collection.suitSeries': 'object',
  });

  const goods = { storeInfo: { freeRewardTime: 1, storeMap: {}, exchangeStoreMap: {} } };
  assert.equal(validateResponse('collection_goodslist', goods).ok, true);
  assert.equal(validateResponse('store_goodslist', { refresh: 1, goodsList: { 1: { buy_quantity: 0, discount: 80 } } }).ok, true);
  assert.equal(validateResponse('legion_getinfo', { info: { signUp: { 'WEEK-1': 1 } } }).ok, true);
});

test('feature reads isolate ordinary failures but stop on safety or protocol errors', async () => {
  const commands = [
    { command: 'activity_get', body: {} },
    { command: 'club_getinfo', body: {} },
    { command: 'collection_getinfo', body: {} },
  ];
  const reads = await readFeatureResponses({ bossId: 9907 }, async (command) => {
    if (command === 'club_getinfo') throw new Error('请求超时');
    if (command === 'boss_getstate') return { bossId: 9907 };
    return { command };
  }, { commands });
  assert.deepEqual(Object.keys(reads.responses), ['activity_get', 'collection_getinfo', 'boss_getstate']);
  assert.deepEqual(reads.errors, [{ command: 'club_getinfo', name: 'Error', message: '请求超时' }]);
  assert.equal(isFatalFeatureReadError(new Error('timeout')), false);
  assert.equal(isFatalFeatureReadError(Object.assign(new Error('changed'), { protocolChanged: true })), true);
  await assert.rejects(() => readFeatureResponses({}, async () => {
    throw Object.assign(new Error('安全停止'), { safetyStop: true });
  }, { commands }), /安全停止/);
});

test('collection snapshot reads nested progress while keeping spending disabled', () => {
  const snapshot = readCollectionSnapshot(
    { storeInfo: { freeRewardTime: 4, storeMap: { 1: { buyNum: 2 } }, exchangeStoreMap: {} } },
    {
      collection: {
        collectMap: { 2: { curShowId: 20, colProcess: 1, totalProcess: 3, claimProcess: 0 } },
        heroSeries: { 101: {}, 102: {} },
        themeSeries: { 40001: {} },
        suitSeries: { 10103: {} },
        collectionLevel: 5,
        collectionScore: 42,
        claimScore: 3,
      },
    },
  );
  assert.equal(snapshot.collectionAvailable, true);
  assert.equal(snapshot.goodsAvailable, true);
  assert.equal(snapshot.collectionLevel, 5);
  assert.equal(snapshot.collectionScore, 42);
  assert.equal(snapshot.claimScore, 3);
  assert.deepEqual(snapshot.series, { heroCount: 2, themeCount: 1, suitCount: 1 });
  assert.deepEqual(snapshot.collectEntries[0], {
    id: '2',
    currentShowId: 20,
    currentProgress: 1,
    totalProgress: 3,
    claimedProgress: 0,
  });
  assert.equal(snapshot.automaticSpend, false);
});

const activityPayload = {
  activity: {
    7: { activityId: 7, name: '招募周', data: { goodsList: [{ name: '免费招募', price: 0 }, { name: '付费礼包', price: 100 }] } },
    8: { activityId: 8, name: '十殿星级试炼', data: { goodsList: [{ name: '试炼奖励', price: 0 }] } },
  },
  myStoreInfo: { 7: { complete: { 0: 1 } }, 8: { complete: {} } },
};

test('activity framework discovers only explicit free pending goods and verifies claims', () => {
  const scan = scanFreeGoods(activityPayload);
  assert.equal(scan.free.length, 2);
  assert.deepEqual(scan.pending.map((row) => row.activityId), [8]);
  assert.equal(scan.pending[0].price, 0);
  assert.equal(scanFreeGoods({ activity: { 1: { data: { goodsList: [{ price: null }] } } }, myStoreInfo: {} }).free.length, 0);

  const after = structuredClone(activityPayload);
  after.myStoreInfo[8].complete[0] = 1;
  const verification = verifyFreeClaims(activityPayload, after, scan.pending);
  assert.equal(verification[0].verified, true);

  const capabilities = detectActivityCapabilities(activityPayload);
  assert.deepEqual(capabilities.knownLimited, ['十殿星级试炼']);
  assert.equal(capabilities.capabilities.find((row) => row.activityId === 8).command, 'activity_buystoregoods');
});

test('current nested activity data keeps unknown prices read-only and discovers dynamic battle passes', () => {
  const payload = {
    activity: {
      activity: [],
      activityShop: {
        7: { activityId: 7, record: { 101: { buyQuantity: 1, lastBuyTime: 10 } } },
      },
      myStoreInfo: {},
      warOrderActivityInfo: {
        1: { actId: 1, purchased: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
        1003: { actId: 1003, purchased2: true, rewardClaimed: { 2: 1 }, taskClaimed: {}, complete: {} },
      },
      commonActivityInfo: {},
      dynamicPushGoods: {},
      pushGoods: {},
    },
  };
  const discovered = discoverActivities(payload);
  assert.equal(discovered.ok, true);
  assert.equal(discovered.structure, 'nested');
  assert.deepEqual(discovered.activities, []);
  assert.deepEqual(discovered.shops.map((row) => row.shopId), ['7']);
  assert.deepEqual(discovered.battlePasses.map((row) => row.actId), [1, 1003]);
  assert.equal(discovered.battlePasses[1].purchased2, true);
  assert.equal(scanFreeGoods(payload).pending.length, 0);

  const capabilities = detectActivityCapabilities(payload);
  assert.deepEqual(capabilities.capabilities.map((row) => row.activityId), [1, 1003]);
  assert.equal(capabilities.capabilities[0].freeTrackOnly, true);

  const after = structuredClone(payload);
  after.activity.warOrderActivityInfo[1].rewardClaimed[3] = 1;
  const verification = verifyBattlePassClaims(payload, after, [
    { actId: 1, rewardCount: 0 },
    { actId: 1003, rewardCount: 0 },
  ]);
  assert.equal(verification[0].verified, true);
  assert.equal(verification[1].verified, false);
});

test('battle passes and club goods are discovered without fixed ids', () => {
  const payload = {
    activity: {
      activity: [],
      activityShop: {},
      myStoreInfo: {},
      warOrderActivityInfo: {
        7: { actId: 7, purchased: false, purchased2: false, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
        1003: { actId: 1003, purchased: false, purchased2: true, purchased3: false, rewardClaimed: {}, taskClaimed: {}, complete: {} },
      },
    },
  };
  assert.equal(isActiveBattlePass(payload.activity.warOrderActivityInfo[7]), false);
  assert.deepEqual(freeBattlePasses(payload), []);
  payload.activity.warOrderActivityInfo[7].complete[1] = 1;
  assert.deepEqual(freeBattlePasses(payload).map((row) => row.actId), [7]);

  assert.equal(isBattlePassNoRewardError(Object.assign(new Error('x'), { code: 3500020 })), true);
  assert.equal(isBattlePassNoRewardError(new Error('没有可领取的奖励')), true);
  assert.equal(isBattlePassSoftNoRewardError(Object.assign(new Error('x'), { code: 200020 })), false);
  assert.equal(isBattlePassSoftNoRewardError(new Error('出了点小问题')), true);
  assert.equal(isBattlePassSoftNoRewardError(new Error('code=200020')), true);
  assert.equal(isBattlePassSoftNoRewardError(new Error('网络异常')), false);

  const countsOnly = discoverClubGoods({ buyGoods: { 6: 0, 9: 2 } });
  assert.equal(countsOnly.catalogAvailable, false);
  assert.equal(countsOnly.readOnly, true);
  assert.deepEqual(countsOnly.matches, []);
  assert.equal(countsOnly.purchaseCounts['9'], 2);

  const catalog = discoverClubGoods({
    goodsList: [
      { id: 31, name: '宝珠碎片', price: 100, currency: 'club', limit: 1 },
      { id: 32, name: '普通资源', price: 10, currency: 'club', limit: 2 },
    ],
    buyGoods: { 31: 0, 32: 1 },
  });
  assert.equal(catalog.catalogAvailable, true);
  assert.deepEqual(catalog.matches.map((row) => row.id), [31]);
  assert.equal(catalog.readOnly, true);
  assert.deepEqual(clubPurchaseAllowed({ ...catalog.matches[0], quantity: 1 }, { enabled: true, maxPrice: 100, maxQuantity: 1 }), {
    allowed: false,
    reason: '俱乐部商店购买协议尚未验证',
  });
});

test('daily boss uses the role id with the verified challenge path', () => {
  const state = readDailyBossState({ bossId: 9907 }, { currentHP: 100 });
  assert.equal(state.bossId, 9907);
  assert.equal(state.bossIdKnown, true);
  assert.equal(state.writeAllowed, true);
  assert.match(state.reason, /fight_startboss/);
  assert.equal(readDailyBossState({}, null).bossIdKnown, false);
});

test('mainline remains read-only without a verified submit command', () => {
  const role = { levelId: 100, power: 5000, items: { 1005: { quantity: 3 }, 1007: { quantity: 1 } } };
  const battle = { battleData: { id: 100, version: 4, leftTeam: { power: 5000, team: { 0: {} } }, rightTeam: { team: { 0: {} } }, options: { levelId: 100 } } };
  const state = readMainlineState(role, battle);
  assert.equal(state.submitAvailable, false);
  const progress = createMainlineProgress(1_000);
  const decision = evaluateMainlineAttempt(state, normalizeMainlinePolicy({ targetLevelId: 101 }), progress, 1_000);
  assert.equal(decision.allowed, false);
  assert.match(decision.reasons.join('|'), /尚无可靠的主线结算与关卡推进命令样本/);

  const next = updateMainlineProgress(progress, state, { ...state, roleLevelId: 100 });
  assert.equal(next.stuckAttempts, 1);
  assert.equal(next.attempts, 1);
});

test('mainline treats missing energy and torch fields as unknown and stops only when a minimum is configured', () => {
  const role = { levelId: 100, power: 5000, items: { 1007: { quantity: 2 } } };
  const battle = { battleData: { id: 100, version: 4, leftTeam: { power: 5000, team: { 0: {} } }, rightTeam: { team: { 0: {} } }, options: { levelId: 100 } } };
  const state = readMainlineState(role, battle);
  assert.equal(state.energy, null);
  assert.equal(state.energyKnown, false);
  assert.equal(state.torch, 2);
  assert.equal(state.torchKnown, false);

  const withoutMinimum = evaluateMainlineAttempt(state, normalizeMainlinePolicy(), createMainlineProgress(1_000), 1_000);
  assert.equal(withoutMinimum.reasons.some((reason) => /体力|火把/.test(reason)), false);
  const withMinimum = evaluateMainlineAttempt(state, normalizeMainlinePolicy({ minEnergy: 1, minTorch: 3 }), createMainlineProgress(1_000), 1_000);
  assert.equal(withMinimum.reasons.some((reason) => /物品 #1005/.test(reason)), true);
  assert.equal(withMinimum.reasons.some((reason) => /物品 #1007/.test(reason)), true);
});

test('mainline policy stops on limits, power, resources and stuck attempts', () => {
  const state = {
    validation: { ok: true },
    submitAvailable: true,
    submitReason: '',
    roleLevelId: 100,
    battleLevelId: 100,
    teamPower: 100,
    energy: 0,
    torch: 0,
    energyKnown: true,
    torchKnown: true,
    teamSize: 5,
  };
  const policy = normalizeMainlinePolicy({ targetLevelId: 101, minPower: 200, minEnergy: 1, minTorch: 1, maxAttempts: 2, maxDurationMs: 60_000 });
  const reasons = evaluateMainlineAttempt(state, policy, { ...createMainlineProgress(0), attempts: 2, stuckAttempts: 2 }, 61_000).reasons.join('|');
  assert.match(reasons, /挑战次数上限/);
  assert.match(reasons, /时间上限/);
  assert.match(reasons, /连续卡关/);
  assert.match(reasons, /战力/);
  assert.match(reasons, /体力不足/);
  assert.match(reasons, /火把不足/);
});

test('resource planner reads real inventory and never auto-spends', () => {
  const role = { gold: 1000, diamond: 500, coin: 300, boxPoint: 80, items: { 1001: { quantity: 10 }, 1012: { quantity: 4 } } };
  const inventory = inventoryFromRole(role);
  assert.equal(inventory.byKey.recruit, 10);
  assert.equal(inventory.byKey.goldRod, 4);
  const plan = buildResourcePlan(role, [{ name: '招募达标' }], normalizeResourcePlan({ targets: { recruit: 20 }, reserves: { recruit: 5 } }));
  assert.equal(plan.cycle.key, 'recruit');
  assert.equal(plan.automaticSpend, false);
  assert.equal(plan.adviceAvailable, false);
  assert.equal(plan.requirement, null);
  assert.equal(plan.status, 'catalog-unverified');
  assert.match(plan.recommendation, /只展示真实库存/);
  assert.match(inventory.resources[0].label, /名称未验证/);
});

test('growth analysis is read-only and detects obvious mismatches', () => {
  const role = {
    power: 1000,
    battleTeam: { 0: { heroId: 101 }, 1: { heroId: 102 } },
    heroes: {
      101: { heroId: 101, power: 600, star: 3, artifactId: 1, pearlId: 0, equipment: { 1: {} } },
      102: { heroId: 102, power: 400, star: 2, artifactId: 1, pearlId: 2, equipment: { 1: {}, 2: {}, 3: {}, 4: {} } },
    },
  };
  const analysis = analyzeGrowth(role);
  assert.equal(analysis.mainCarry.id, '101');
  assert.equal(analysis.executable, false);
  assert.equal(analysis.issues.some((issue) => issue.code === 'duplicate-artifactId'), true);
  assert.equal(analysis.issues.some((issue) => issue.code === 'equipment-missing'), true);
});

test('salt strategy reads parallel pots and keeps acceleration disabled', () => {
  const now = 1_000_000;
  const snapshot = readSaltSnapshot({ role: { bottleHelpers: { helperStopTime: now / 1000 + 3600, bottleHelper: {
    0: { bottleType: 1, helperState: 1, endTime: now / 1000 + 3600, obtainCnt: 0 },
    1: { bottleType: 2, helperState: 1, endTime: now / 1000 - 1, obtainCnt: 3 },
    2: { bottleType: 3, helperState: 0, endTime: 0, obtainCnt: 1 },
  } } } }, now);
  assert.equal(snapshot.pots.length, 3);
  assert.equal(snapshot.parallel, true);
  const plan = planSaltActions(snapshot, { mode: 'restart_and_claim' }, now);
  assert.deepEqual(plan.actions, ['claim', 'stop', 'start']);
  assert.equal(plan.policy.firstThreeAcceleration, false);
  assert.equal(snapshot.stateSemanticsVerified, false);
  assert.deepEqual(plan.readySlots, ['1', '2']);

  const unknownState = readSaltSnapshot({ role: { bottleHelpers: { helperStopTime: 0, bottleHelper: {
    0: { bottleType: 1, helperState: 2, endTime: now / 1000 + 3600, obtainCnt: 0 },
  } } } }, now);
  assert.deepEqual(planSaltActions(unknownState, { mode: 'restart' }, now).actions, ['stop', 'start']);
});

test('feature snapshot keeps unverified gameplay read-only and removes member identities', () => {
  const role = {
    levelId: 100,
    chapter: 5,
    power: 9000,
    battleTeam: { 0: { heroId: 101 } },
    heroes: { 101: { heroId: 101, power: 9000, star: 3, equipment: { 1: { equipId: 5 } } } },
    items: { 1001: { quantity: 7 } },
    bottleHelpers: { helperStopTime: 2_000_000, bottleHelper: { 0: { bottleType: 1, helperState: 2, endTime: 2_000_000, obtainCnt: 0 } } },
  };
  const snapshot = buildFeatureSnapshot({
    role,
    now: 1_000_000,
    responses: {
      activity_get: {
        activity: {
          activity: [],
          activityShop: {
            1: { activityId: 1, record: { 5: { buyQuantity: 1, lastBuyTime: 1 } } },
          },
          myStoreInfo: {},
          warOrderActivityInfo: {
            1003: {
              actId: 1003,
              purchased: false,
              rewardClaimed: { 1: 1 },
              taskClaimed: {},
              phaseEndTime: 2,
            },
          },
        },
      },
      club_getinfo: { club: { dan: 3, lastDan: 2, phase: 1, dayScore: 10, weekScore: 20, settleTime: 30, groupId: 4, power: 50, members: { 1: { name: '敏感昵称', roleId: 777, headImg: 'avatar', challengeCnt: 2, defeated: false, failCnt: 1, mirror: true, score: 9 } }, oppoMap: { 2: {} }, scoreMap: { 2: 3 } } },
      legion_getinfo: { isOpenSaltRoadWar: true, legionWarType: 2, mapList: [1, 2], info: { signUp: { 'WEEK-1': 1 }, warInfo: { 261227: { riseDate: '2026-12-27', sRBScoreArr: [1], sRGScoreArr: [2], sRKScoreArr: [3], sRTotalScore: 6 } }, warMap: { 261227: [{ warDate: '2026-12-27', legionWarMap: 1, legionWarType: 2 }] }, warRank: [1] } },
      legion_getpayloadtask: { payloadTask: { phase: 'x', legionPoint: 8, selfPoint: 3, progressMap: {}, taskMap: { 1: { typ: 2, progress: 5, claimedProgress: 4 } } } },
      bottlehelper_getinfo: { role: { bottleHelpers: role.bottleHelpers } },
      fight_getlevelbattledata: { currLevel: 100, battleData: { id: 100, version: 2, options: { levelId: 100 }, leftTeam: { power: 9000, team: { 0: {} } }, rightTeam: { team: { 0: {} } } } },
      collection_goodslist: { storeInfo: { freeRewardTime: 1, storeMap: { 1: { buyNum: 0, lastRefreshTime: 1 } }, exchangeStoreMap: { 2: { buyNum: 1, lastRefreshTime: 2 } } } },
      collection_getinfo: { collection: { collectMap: { 2: { curShowId: 20, colProcess: 1, totalProcess: 3, claimProcess: 0 } }, heroSeries: { 101: {} }, themeSeries: { 40001: {} }, suitSeries: { 10103: {} }, collectionLevel: 5, collectionScore: 42, claimScore: 3 } },
      store_goodslist: { refresh: 1, goodsList: { 1: { buy_quantity: 0, discount: 80 } } },
    },
  });

  assert.deepEqual(FEATURE_READ_COMMANDS.map((row) => row.command), [
    'activity_get', 'club_getinfo', 'legion_getinfo', 'legion_getpayloadtask',
    'bottlehelper_getinfo', 'fight_getlevelbattledata', 'collection_goodslist', 'collection_getinfo', 'store_goodslist',
  ]);
  assert.equal(snapshot.mainline.status.kind, 'disabled');
  assert.equal(snapshot.mainline.decision.allowed, false);
  assert.equal(snapshot.resources.adviceAvailable, false);
  assert.equal(snapshot.activity.priceCatalogVerified, false);
  assert.equal(snapshot.activity.battlePasses[0].actId, 1003);
  assert.equal(snapshot.club.memberCount, 1);
  assert.equal(JSON.stringify(snapshot.club).includes('敏感昵称'), false);
  assert.equal(JSON.stringify(snapshot.club).includes('777'), false);
  assert.equal(JSON.stringify(snapshot.club).includes('avatar'), false);
  assert.equal(snapshot.legionWar.open, true);
  assert.equal(snapshot.legionWar.actions.signup.kind, 'disabled');
  assert.equal(snapshot.legionWar.payload.tasks[0].progress, 5);
  assert.equal(snapshot.fishing.automaticSpend, false);
  assert.equal(snapshot.fishing.collectionLevel, 5);
  assert.equal(snapshot.fishing.collectionScore, 42);
  assert.equal(snapshot.fishing.series.heroCount, 1);
  assert.equal(snapshot.fishing.collectEntries[0].totalProgress, 3);
  assert.equal(snapshot.market.automaticSpend, false);
  assert.equal(snapshot.readStatus.partial, false);
  assert.equal(snapshot.salt.acceleration.kind, 'disabled');
  assert.equal(snapshot.salt.snapshot.pots[0].state, 2);
  assert.equal(snapshot.salt.stateStatus.kind, 'partial');
  assert.deepEqual(snapshot.salt.snapshot.observedRunningStates, [2]);
});

test('club and legion snapshots tolerate empty responses', () => {
  assert.equal(readClubSnapshot({}).available, false);
  const war = readLegionWarSnapshot({}, {});
  assert.equal(war.available, false);
  assert.equal(war.payload.available, false);
  assert.deepEqual(war.latestMaps, []);
});

test('health history summarizes cross-day account status', () => {
  const now = Date.parse('2026-05-02T10:00:00.000Z');
  let history = [];
  history = appendHealthEvents(history, [
    createHealthEvent({ type: 'success', accountKey: 'a', task: 'hangup', at: now - 86_400_000, durationMs: 100 }),
    createHealthEvent({ type: 'success', accountKey: 'a', task: 'hangup', at: now - 2000, durationMs: 200, gains: { gold: 10, diamond: 2 } }),
    createHealthEvent({ type: 'failure', accountKey: 'a', task: 'salt', at: now - 1000, message: 'failed' }),
    createHealthEvent({ type: 'token-refresh', accountKey: 'a', at: now - 500 }),
    createHealthEvent({ type: 'reconnect', accountKey: 'a', at: now - 250 }),
  ]);
  const summary = summarizeHealth(history, 'a', now);
  assert.equal(summary.successCount, 2);
  assert.equal(summary.failureCount, 1);
  assert.equal(summary.successRate, 2 / 3);
  assert.equal(summary.averageDurationMs, 150);
  assert.equal(summary.todayFailureCount, 1);
  assert.equal(summary.incomplete, true);
  assert.equal(summary.lastTokenRefreshAt, now - 500);
  assert.deepEqual(dailyGains(history, 'a', now), { gold: 10, diamond: 2 });
});

test('diagnostic package removes credentials and identities', () => {
  const raw = {
    token: 'secret-token',
    roleId: '123',
    nested: { roleToken: 'secret', openId: 'open', safe: 'value', url: 'wss://host?p=secret&x=1' },
    activityName: '招募周',
  };
  const sanitized = sanitizeDiagnostic(raw);
  assert.equal(sanitized.token, '[REDACTED]');
  assert.equal(sanitized.roleId, '[REDACTED]');
  assert.equal(sanitized.nested.roleToken, '[REDACTED]');
  assert.equal(sanitized.nested.openId, '[REDACTED]');
  assert.equal(sanitized.nested.safe, 'value');
  assert.equal(sanitized.activityName, '招募周');
  assert.equal(sanitizeDiagnostic({ name: '角色昵称' }).name, '[REDACTED]');
  assert.match(sanitized.nested.url, /\[REDACTED\]/);
  const pkg = createDiagnosticPackage({ state: raw, health: [{ accountKey: 'a', token: 'x' }] });
  assert.equal(pkg.containsCredentials, false);
  assert.equal(JSON.stringify(pkg).includes('secret-token'), false);
});

test('command pacing never drops below the safe interval and backs off', () => {
  const pacer = createCommandPacer();
  pacer.reserve(1_000);
  assert.equal(pacer.waitMs(1_100), 1_400);
  pacer.onRateLimit();
  assert.equal(pacer.state.spacingMs, 3_000);
  pacer.onSuccess();
  assert.equal(pacer.state.spacingMs, 2_550);
  for (let index = 0; index < 20; index += 1) pacer.onSuccess();
  assert.equal(pacer.state.spacingMs, 1_500);
  pacer.setMode('cautious');
  assert.equal(pacer.state.spacingMs, 2_500);
});
