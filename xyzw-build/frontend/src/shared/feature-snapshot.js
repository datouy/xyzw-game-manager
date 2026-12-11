import { detectActivityCapabilities } from './activity-registry.js';
import { analyzeGrowth } from './growth-analysis.js';
import { createMainlineProgress, evaluateMainlineAttempt, normalizeMainlinePolicy, readMainlineState } from './mainline.js';
import { buildResourcePlan, normalizeResourcePlan } from './resource-planner.js';
import { normalizeSaltPolicy, readSaltSnapshot, SALT_MODES } from './salt-strategy.js';

export const FEATURE_READ_COMMANDS = Object.freeze([
  { command: 'activity_get', body: {} },
  { command: 'club_getinfo', body: {} },
  { command: 'legion_getinfo', body: {} },
  { command: 'legion_getpayloadtask', body: {} },
  { command: 'bottlehelper_getinfo', body: {} },
  { command: 'fight_getlevelbattledata', body: {} },
  { command: 'collection_goodslist', body: {} },
  { command: 'collection_getinfo', body: {} },
  { command: 'store_goodslist', body: { storeId: 1 } },
]);

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function entries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [String(index), item]);
  return Object.entries(value || {});
}

function objectCount(value) {
  return entries(value).length;
}

function status(kind, label, detail = '') {
  return { kind, label, detail };
}

export function readClubSnapshot(body) {
  const club = body?.club || {};
  const members = entries(club.members).map(([, member]) => ({
    challengeCount: number(member?.challengeCnt),
    defeated: member?.defeated === true,
    failureCount: number(member?.failCnt),
    mirror: member?.mirror === true,
    score: number(member?.score),
  }));
  return {
    available: Boolean(body?.club),
    dan: number(club.dan),
    lastDan: number(club.lastDan),
    danUpdatedAt: number(club.danUpdateAt),
    phase: number(club.phase),
    dayScore: number(club.dayScore),
    weekScore: number(club.weekScore),
    settleTime: number(club.settleTime),
    groupId: number(club.groupId),
    power: number(club.power),
    memberCount: members.length,
    members,
    opponentCount: objectCount(club.oppoMap),
    scoreEntryCount: objectCount(club.scoreMap),
    identityRedacted: true,
    status: status('read-only', '只读', '成员昵称、头像和 roleId 不进入功能快照'),
  };
}

function latestDateKey(value) {
  return Object.keys(value || {}).sort().at(-1) || '';
}

export function readLegionWarSnapshot(body, payloadTaskBody) {
  const info = body?.info || {};
  const warInfo = info.warInfo || {};
  const warMap = info.warMap || {};
  const latestDate = latestDateKey(warInfo) || latestDateKey(warMap);
  const taskRoot = payloadTaskBody?.payloadTask || {};
  const tasks = entries(taskRoot.taskMap).map(([id, task]) => ({
    id,
    type: number(task?.typ),
    progress: number(task?.progress),
    claimedProgress: number(task?.claimedProgress),
  }));
  return {
    available: Boolean(body && Object.keys(body).length),
    open: body?.isOpenSaltRoadWar === true,
    warType: number(body?.legionWarType),
    mapListCount: Array.isArray(body?.mapList) ? body.mapList.length : objectCount(body?.mapList),
    latestDate,
    latestScores: latestDate && warInfo[latestDate]
      ? {
          riseDate: String(warInfo[latestDate].riseDate || ''),
          total: number(warInfo[latestDate].sRTotalScore),
          arrays: ['sRBScoreArr', 'sRGScoreArr', 'sRKScoreArr'].map((key) => ({
            key,
            values: Array.isArray(warInfo[latestDate][key]) ? warInfo[latestDate][key].map((value) => number(value)) : [],
          })),
        }
      : null,
    latestMaps: latestDate && Array.isArray(warMap[latestDate])
      ? warMap[latestDate].map((row) => ({
          warDate: String(row?.warDate || ''),
          warMap: number(row?.legionWarMap),
          warType: number(row?.legionWarType),
        }))
      : [],
    signupEntries: entries(info.signUp).map(([key, value]) => ({ key, value: number(value) })),
    signupSemanticsVerified: false,
    payload: {
      available: Boolean(payloadTaskBody?.payloadTask),
      phase: String(taskRoot.phase || ''),
      legionPoint: number(taskRoot.legionPoint),
      selfPoint: number(taskRoot.selfPoint),
      progressEntryCount: objectCount(taskRoot.progressMap),
      tasks,
    },
    actions: {
      signup: status('disabled', '协议未验证', '没有可靠的报名写入样本'),
      battle: status('disabled', '协议未验证', '没有可靠的盐场战斗提交样本'),
      settlement: status('disabled', '协议未验证', '没有可靠的结算领取样本'),
    },
  };
}

function errorMessage(error) {
  return String(error?.message || error?.error || error || '未知错误').slice(0, 240);
}

export function isFatalFeatureReadError(error) {
  return Boolean(
    error?.safetyStop
    || error?.protocolChanged
    || error?.name === 'PageProtocolChangedError'
    || error?.name === 'AccountSafetyStopError'
  );
}

export function readCollectionSnapshot(goodsBody, infoBody) {
  const body = infoBody?.collection || {};
  const store = goodsBody?.storeInfo || {};
  const summarize = (value) => entries(value).map(([id, row]) => ({
    id,
    buyCount: number(row?.buyNum),
    lastRefreshTime: number(row?.lastRefreshTime),
  }));
  const collectEntries = entries(body.collectMap).map(([id, row]) => ({
    id,
    currentShowId: number(row?.curShowId),
    currentProgress: number(row?.colProcess),
    totalProgress: number(row?.totalProcess),
    claimedProgress: number(row?.claimProcess),
  }));
  return {
    available: Boolean(goodsBody?.storeInfo || Object.keys(body).length),
    goodsAvailable: Boolean(goodsBody?.storeInfo),
    collectionAvailable: Boolean(Object.keys(body).length),
    freeRewardTime: number(store.freeRewardTime),
    storeEntries: summarize(store.storeMap),
    exchangeEntries: summarize(store.exchangeStoreMap),
    collectEntryCount: collectEntries.length,
    collectEntries: collectEntries.slice(0, 50),
    collectionLevel: number(body.collectionLevel),
    collectionScore: number(body.collectionScore ?? body.collectScore ?? body.score),
    claimScore: number(body.claimScore),
    series: {
      heroCount: objectCount(body.heroSeries),
      themeCount: objectCount(body.themeSeries),
      suitCount: objectCount(body.suitSeries),
    },
    catalogVerified: false,
    automaticSpend: false,
    note: '商店真实响应只有商品 ID、购买数量和刷新时间，没有名称与价格目录；收藏详情可展示进度，但仍不会据此自动消费。',
  };
}

export function readMarketSnapshot(body) {
  const goods = entries(body?.goodsList).map(([id, row]) => ({
    id,
    buyQuantity: number(row?.buy_quantity),
    discount: number(row?.discount),
  }));
  return {
    available: Boolean(body?.goodsList),
    refresh: body?.refresh ?? null,
    goods,
    catalogVerified: false,
    automaticSpend: false,
    note: '真实响应只有购买数量和折扣，没有商品名称与价格；现有黑市名称和价格属于静态配置。',
  };
}

export function readBossSnapshot(body) {
  const available = Boolean(body && typeof body === 'object' && Object.keys(body).length);
  return {
    available,
    bossId: number(body?.bossId ?? body?.state?.bossId),
    currentHp: number(body?.currentHp ?? body?.hp ?? body?.state?.currentHp),
    maxHp: number(body?.maxHp ?? body?.state?.maxHp),
    status: status(available ? 'read-only' : 'unknown', available ? '只读状态' : '未读取', '仅当角色返回有效 bossId 时才发起只读探测'),
  };
}

export async function readFeatureResponses(role, send, {
  timeoutMs = 15_000,
  commands = FEATURE_READ_COMMANDS,
} = {}) {
  const responses = {};
  const errors = [];

  async function read(command, body = {}) {
    try {
      responses[command] = await send(command, body, timeoutMs);
      return true;
    } catch (error) {
      if (isFatalFeatureReadError(error)) throw error;
      errors.push({ command, name: error?.name || 'Error', message: errorMessage(error) });
      return false;
    }
  }

  for (const row of commands) await read(row.command, row.body);
  if (number(role?.bossId) > 0) await read('boss_getstate', { bossId: number(role.bossId) });
  return { responses, errors };
}

export function buildFeatureSnapshot({
  role,
  responses = {},
  responseErrors = [],
  resourceConfig = {},
  mainlinePolicy = {},
  saltPolicy = {},
  now = Date.now(),
} = {}) {
  const activity = detectActivityCapabilities(responses.activity_get || {});
  const mainlineState = readMainlineState(role, responses.fight_getlevelbattledata || {});
  const mainlineDecision = evaluateMainlineAttempt(
    mainlineState,
    normalizeMainlinePolicy(mainlinePolicy),
    createMainlineProgress(now),
    now,
  );
  const resourcePlan = buildResourcePlan(role, activity.activities, normalizeResourcePlan(resourceConfig));
  const salt = readSaltSnapshot(responses.bottlehelper_getinfo || role, now);
  const normalizedSaltPolicy = normalizeSaltPolicy(saltPolicy);
  const battlePasses = activity.battlePasses.map((pass) => ({
    actId: pass.actId,
    purchased: pass.purchased || pass.purchased2 || pass.purchased3,
    rewardClaimedCount: Object.keys(pass.rewardClaimed || {}).length,
    taskClaimedCount: Object.keys(pass.taskClaimed || {}).length,
    phaseEndTime: pass.phaseEndTime,
  }));
  const activityShops = activity.shops.map((shop) => ({
    activityId: shop.activityId,
    recordCount: objectCount(shop.record),
  }));
  return {
    generatedAt: now,
    role: {
      levelId: number(role?.levelId),
      chapter: number(role?.chapter),
      power: number(role?.power),
      tower: number(role?.tower?.id),
      hasBattleTeam: objectCount(role?.battleTeam) > 0,
    },
    activity: {
      validation: activity.validation,
      structure: activity.structure,
      sections: activity.sections,
      activityCount: activity.activities.length,
      activityNamesVerified: false,
      freePending: activity.activities.reduce((total, row) => total + row.goods.filter((goods) => Number(goods.price) === 0 && !goods.handled).length, 0),
      priceCatalogVerified: false,
      shops: activityShops,
      battlePasses,
      knownLimited: activity.knownLimited,
      claimStatus: status('worker-only', '由后台执行', '页面不发送领取命令；仅在后台任务开启且价格明确为 0 时执行并回读复核'),
      limitedStatus: status('disabled', '协议未验证', '活动名称、奖励目录和领取协议未从真实响应确认'),
    },
    mainline: {
      state: mainlineState,
      decision: mainlineDecision,
      policy: normalizeMainlinePolicy(mainlinePolicy),
      status: status('disabled', '协议未验证', mainlineState.submitReason),
      stopGuards: ['指定关卡', '挑战次数', '时间上限', '连续卡关', '战前战力', '保守模式'],
    },
    resources: resourcePlan,
    growth: analyzeGrowth(role),
    club: readClubSnapshot(responses.club_getinfo || {}),
    legionWar: readLegionWarSnapshot(responses.legion_getinfo || {}, responses.legion_getpayloadtask || {}),
    fishing: readCollectionSnapshot(responses.collection_goodslist || {}, responses.collection_getinfo || {}),
    market: readMarketSnapshot(responses.store_goodslist || {}),
    boss: readBossSnapshot(responses.boss_getstate),
    salt: {
      snapshot: salt,
      policy: normalizedSaltPolicy,
      availableModes: Object.entries(SALT_MODES).map(([key, label]) => ({ key, label })),
      acceleration: status('disabled', '协议未验证', normalizedSaltPolicy.firstThreeAccelerationReason),
      stateStatus: status('partial', '部分验证', salt.stateNote),
    },
    readStatus: {
      attempted: Object.keys(responses).length + responseErrors.length,
      succeeded: Object.keys(responses).length,
      partial: responseErrors.length > 0,
      errors: responseErrors.map((row) => ({
        command: String(row?.command || ''),
        message: errorMessage(row?.message || row),
      })),
    },
  };
}
