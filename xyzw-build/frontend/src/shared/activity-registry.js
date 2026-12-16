import { validateResponse } from './schema.js';

export const ACTIVITY_REGISTRY_VERSION = 2;

// 单次任务内同一通行证最多连续领取的轮数，防止服务端异常时无限循环。
export const BATTLE_PASS_CLAIM_LIMIT = 120;

function hasRecordEntries(value) {
  return Boolean(value && typeof value === 'object' && Object.keys(value).length > 0);
}

// 真正的战令/通行证记录至少会带有购买标记、奖励/任务进度或活动时间；
// 客户端偶尔会在 warOrderActivityInfo 里保留全空的历史占位（例如 1003）。
export function isActiveBattlePass(pass) {
  if (!pass || typeof pass !== 'object') return false;
  if (pass.purchased || pass.purchased2 || pass.purchased3) return true;
  if (hasRecordEntries(pass.rewardClaimed) || hasRecordEntries(pass.taskClaimed)
    || hasRecordEntries(pass.complete) || hasRecordEntries(pass.newRewardClaimed)) return true;
  return [pass.dailyTime, pass.weekTime, pass.sevenTime, pass.phaseEndTime, pass.itemNum, pass.phaseTh]
    .some((value) => Number(value) > 0);
}

// 服务端明确告知“没有可领取的奖励”（常见业务码 3500020）。
export function isBattlePassNoRewardError(error) {
  const message = String(error?.message || error || '');
  return Number(error?.code) === 3500020 || /没有可领取/.test(message);
}

// 部分战令在没有可领奖励时不返回 3500020，而是返回带有泛化文案
// “出了点小问题”的 200020。读取前后状态一致时按“暂无可领取”处理，
// 避免把正常无可领状态显示成任务失败。
export function isBattlePassSoftNoRewardError(error) {
  const message = String(error?.message || error || '');
  if (/出了点小问题/.test(message) || /没有可领取/.test(message)) return true;
  return /^(?:code=)?200020$/.test(message.trim());
}

export const DEFAULT_ACTIVITY_REGISTRY = Object.freeze({
  version: ACTIVITY_REGISTRY_VERSION,
  freeStoreGoods: {
    key: 'freeStoreGoods',
    label: '活动商店免费物品',
    readCommand: 'activity_get',
    claimCommand: 'activity_buystoregoods',
    verification: 'read-after-write',
    verified: true,
    defaultBudget: { maxClaims: 100, maxPrice: 0 },
  },
  battlePass: {
    key: 'battlePass',
    label: '通行证免费奖励',
    readCommand: 'activity_get',
    claimCommand: 'activity_recyclewarorderrewardclaim',
    verification: 'read-after-write',
    verified: true,
    actIds: [],
    dynamicActIds: true,
    freeTrackOnly: true,
  },
  clubStore: {
    key: 'clubStore',
    label: '俱乐部商店',
    readCommand: 'legion_storegoodslist',
    claimCommand: null,
    verification: 'read-after-write',
    verified: false,
    catalogVerified: false,
    writeVerified: false,
    goods: { pearlFragment: { name: '宝珠碎片', paid: true } },
    matchByName: '宝珠碎片',
    requireBudget: true,
    defaultBudget: { enabled: false, maxQuantity: 0, maxPrice: 0 },
  },
  dailyBoss: {
    key: 'dailyBoss',
    label: '每日咸王',
    readCommand: 'boss_getstate',
    claimCommand: null,
    verification: 'role-statistics',
    verified: false,
    stateVerified: false,
    writeVerified: false,
    bossIdSource: 'role.bossId',
  },
  legionWar: {
    key: 'legionWar',
    label: '盐场争霸',
    readCommands: ['legion_getinfo', 'legion_getpayloadtask', 'legionwar_getdetails'],
    signupCommand: 'legionmatch_rolesignup',
    signupVerified: false,
    battleVerified: false,
    settlementVerified: false,
  },
  limitedActivities: {
    key: 'limitedActivities',
    label: '限时活动',
    readCommand: 'activity_get',
    claimCommand: null,
    verified: false,
    names: ['十殿星级试炼', '咸鱼幸存者', '末路狂飙', '咸鱼变形剂', '盲盒挑战', '青龙择主', '斗转星移', '极速冰雕'],
  },
});

export function createActivityRegistry(overrides = {}) {
  const registry = structuredClone(DEFAULT_ACTIVITY_REGISTRY);
  for (const [key, value] of Object.entries(overrides || {})) {
    registry[key] = { ...(registry[key] || {}), ...(value || {}) };
  }
  return registry;
}

function keyedValues(value) {
  if (Array.isArray(value)) return value.map((item, index) => ({ key: item?.activityId ?? item?.id ?? index, item }));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).map(([key, item]) => ({ key, item }));
}

function activityRoot(payload) {
  const root = payload?.activity;
  return root && typeof root === 'object' ? root : {};
}

function isLegacyActivityMap(root) {
  if (!root || Array.isArray(root)) return false;
  const reserved = new Set([
    'activity', 'activityShop', 'myStoreInfo', 'warOrderActivityInfo', 'commonActivityInfo',
    'dynamicPushGoods', 'pushGoods', 'actBingoInfo', 'actCMInfo', 'dropReward', 'firstCharge',
    'fiveInfo', 'myArenaInfo', 'myMonthInfo', 'myTotalInfo', 'yearInfo',
  ]);
  const rows = Object.entries(root);
  return rows.length > 0 && rows.every(([key, item]) => !reserved.has(key) && item && typeof item === 'object');
}

function currentActivityEntries(root) {
  return keyedValues(root?.activity).map(({ key, item }) => ({ key, item, source: 'activity.activity' }));
}

function legacyActivityEntries(root) {
  if (!isLegacyActivityMap(root)) return [];
  return Object.entries(root).map(([key, item]) => ({ key, item, source: 'legacy' }));
}

function goodsList(entry) {
  const data = entry?.data && typeof entry.data === 'object' ? entry.data : entry;
  const value = data?.goodsList ?? data?.goods ?? data?.storeGoodsList ?? entry?.goodsList;
  return keyedValues(value).map(({ key, item }, index) => ({ ...(item || {}), goodsIndex: Number.isFinite(Number(key)) ? Number(key) : index }));
}

function storeInfo(myStoreInfo, activityId) {
  if (Array.isArray(myStoreInfo)) return myStoreInfo.find((item) => Number(item?.activityId ?? item?.id) === Number(activityId)) || null;
  return myStoreInfo?.[activityId] ?? myStoreInfo?.[String(activityId)] ?? null;
}

function shopRecords(root) {
  return keyedValues(root?.activityShop).map(({ key, item: row }) => ({
    shopId: String(row?.activityId ?? key),
    activityId: Number(row?.activityId ?? key),
    record: row?.record && typeof row.record === 'object' ? row.record : {},
  })).filter((row) => Number.isFinite(row.activityId));
}

function battlePasses(root) {
  return keyedValues(root?.warOrderActivityInfo).map(({ key, item: row }) => ({
    actId: Number(row?.actId ?? key),
    purchased: Boolean(row?.purchased),
    purchased2: Boolean(row?.purchased2),
    purchased3: Boolean(row?.purchased3),
    rewardClaimed: row?.rewardClaimed && typeof row.rewardClaimed === 'object' ? row.rewardClaimed : {},
    newRewardClaimed: row?.newRewardClaimed && typeof row.newRewardClaimed === 'object' ? row.newRewardClaimed : {},
    taskClaimed: row?.taskClaimed && typeof row.taskClaimed === 'object' ? row.taskClaimed : {},
    complete: row?.complete && typeof row.complete === 'object' ? row.complete : {},
    phaseEndTime: Number(row?.phaseEndTime || 0),
    dailyTime: Number(row?.dailyTime || 0),
    weekTime: Number(row?.weekTime || 0),
    sevenTime: Number(row?.sevenTime || 0),
    itemNum: Number(row?.itemNum || 0),
    phaseTh: Number(row?.phaseTh || 0),
    raw: row,
  })).filter((row) => Number.isFinite(row.actId));
}

function progressValue(value, index) {
  if (Array.isArray(value)) return value[index];
  if (value && typeof value === 'object') return value[index] ?? value[String(index)];
  return undefined;
}

export function goodsHandled(info, goods) {
  const value = progressValue(info?.complete, goods.goodsIndex)
    ?? progressValue(info?.claimed, goods.goodsIndex)
    ?? progressValue(info?.buyNum, goods.goodsIndex)
    ?? progressValue(info?.buyCount, goods.goodsIndex);
  if (value === true || value === 'true' || value === 'claimed') return true;
  const number = Number(value);
  return Number.isFinite(number) && number !== 0;
}

export function discoverActivities(payload) {
  const validation = validateResponse('activity_get', payload);
  const root = activityRoot(payload);
  const legacy = isLegacyActivityMap(root);
  const myStoreInfo = legacy ? (payload?.myStoreInfo ?? {}) : (root?.myStoreInfo ?? {});
  const entries = legacy ? legacyActivityEntries(root) : currentActivityEntries(root);
  const activities = entries.map(({ key, item, source }) => {
    const data = item?.data && typeof item.data === 'object' ? item.data : item || {};
    const activityId = Number(item?.activityId ?? item?.id ?? data?.activityId ?? data?.id ?? key);
    const name = String(item?.name ?? item?.title ?? data?.name ?? data?.title ?? `活动 ${activityId}`);
    const info = storeInfo(myStoreInfo, activityId);
    const goods = goodsList(item).map((row) => ({ ...row, handled: goodsHandled(info, row) }));
    return { activityId, name, goods, storeInfo: info, source, raw: item };
  }).filter((item) => Number.isFinite(item.activityId));
  return {
    ok: validation.ok,
    validation,
    structure: legacy ? 'legacy' : 'nested',
    activities,
    shops: legacy ? [] : shopRecords(root),
    battlePasses: legacy ? [] : battlePasses(root),
    sections: legacy ? [] : Object.keys(root).sort(),
  };
}

export function scanFreeGoods(payload, budget = DEFAULT_ACTIVITY_REGISTRY.freeStoreGoods.defaultBudget) {
  const discovered = discoverActivities(payload);
  const maxPrice = Number(budget?.maxPrice ?? 0);
  const free = discovered.activities.flatMap((activity) => activity.goods
    .filter((goods) => goods.price !== null && goods.price !== undefined && String(goods.price).trim() !== '')
    .filter((goods) => Number(goods.price) === 0 && Number(goods.price) <= maxPrice)
    .map((goods) => ({
      activityId: activity.activityId,
      activityName: activity.name,
      goodsIndex: goods.goodsIndex,
      name: String(goods.name ?? goods.goodsName ?? `商品 ${goods.goodsIndex + 1}`),
      price: 0,
      handled: Boolean(goods.handled),
    })));
  const pending = free.filter((goods) => !goods.handled).slice(0, Math.max(0, Number(budget?.maxClaims ?? 100)));
  return { ...discovered, free, pending };
}

export function verifyFreeClaims(before, after, claimed) {
  const afterKeys = new Set(scanFreeGoods(after).free.filter((goods) => goods.handled)
    .map((goods) => `${goods.activityId}:${goods.goodsIndex}`));
  return claimed.map((goods) => ({
    ...goods,
    verified: afterKeys.has(`${goods.activityId}:${goods.goodsIndex}`),
  }));
}

export function detectActivityCapabilities(payload, registry = DEFAULT_ACTIVITY_REGISTRY) {
  const discovered = discoverActivities(payload);
  const names = discovered.activities.map((activity) => activity.name);
  const capabilities = [];
  for (const activity of discovered.activities) {
    const free = activity.goods.filter((goods) => Number(goods.price) === 0 && !goods.handled);
    capabilities.push({
      activityId: activity.activityId,
      name: activity.name,
      freePending: free.length,
      claimable: free.length > 0,
      command: free.length ? registry.freeStoreGoods.claimCommand : null,
      verified: Boolean(free.length && registry.freeStoreGoods.verified),
    });
  }
  for (const pass of discovered.battlePasses) {
    const active = isActiveBattlePass(pass);
    capabilities.push({
      activityId: pass.actId,
      name: `通行证 ${pass.actId}`,
      freePending: 0,
      claimable: active,
      active,
      command: registry.battlePass.claimCommand,
      verified: Boolean(registry.battlePass.verified),
      freeTrackOnly: registry.battlePass.freeTrackOnly !== false,
      purchased: pass.purchased || pass.purchased2 || pass.purchased3,
    });
  }
  const knownLimited = registry.limitedActivities.names.filter((name) => names.some((current) => current.includes(name)));
  return { ...discovered, capabilities, knownLimited };
}

export function verifyBattlePassClaims(before, after, claimed) {
  const beforePasses = new Map(discoverActivities(before).battlePasses.map((row) => [row.actId, row]));
  const afterPasses = new Map(discoverActivities(after).battlePasses.map((row) => [row.actId, row]));
  return claimed.map((row) => {
    const previous = beforePasses.get(Number(row.actId));
    const current = afterPasses.get(Number(row.actId));
    const beforeCount = Object.keys(previous?.rewardClaimed || {}).length;
    const afterCount = Object.keys(current?.rewardClaimed || {}).length;
    return {
      ...row,
      verified: Boolean(row.rewardCount > 0 || afterCount > beforeCount),
    };
  });
}

export function freeBattlePasses(payload) {
  return discoverActivities(payload).battlePasses
    .filter((pass) => !pass.purchased && !pass.purchased2 && !pass.purchased3 && isActiveBattlePass(pass))
    .map((pass) => ({
      actId: pass.actId,
      purchased: false,
      rewardClaimedCount: Object.keys(pass.rewardClaimed || {}).length,
      taskClaimedCount: Object.keys(pass.taskClaimed || {}).length,
      completeCount: Object.keys(pass.complete || {}).length,
      phaseEndTime: pass.phaseEndTime,
    }));
}

function clubCatalog(response) {
  const value = response?.goodsList ?? response?.storeGoodsList ?? response?.goods ?? response?.list;
  return keyedValues(value).map(({ key, item }, index) => ({
    ...(item || {}),
    id: Number(item?.id ?? item?.goodsId ?? key),
    index,
    name: String(item?.name ?? item?.goodsName ?? item?.title ?? '').trim(),
    price: item?.price ?? item?.cost ?? item?.needPrice ?? null,
    currency: String(item?.currency ?? item?.priceType ?? item?.costType ?? '').trim(),
    limit: Number(item?.limit ?? item?.limitNum ?? item?.maxNum ?? 0),
    paid: item?.paid !== false,
  })).filter((row) => Number.isFinite(row.id));
}

function clubPurchaseCounts(response) {
  const value = response?.buyGoods ?? response?.purchaseMap ?? response?.buyMap;
  return Object.fromEntries(keyedValues(value).map(({ key, item }) => [
    String(key),
    Number(typeof item === 'object' && item !== null ? item.buyNum ?? item.buyQuantity ?? item.count : item) || 0,
  ]));
}

/**
 * Club store responses currently observed in production only contain purchase
 * counts. A catalog is required before a paid item can be matched by name or
 * checked against a budget, so a counts-only response stays read-only.
 */
export function discoverClubGoods(payload, registry = DEFAULT_ACTIVITY_REGISTRY) {
  const catalog = clubCatalog(payload);
  const purchaseCounts = clubPurchaseCounts(payload);
  const expectedName = String(registry.clubStore?.matchByName || '').trim();
  const matches = catalog.filter((row) => expectedName && row.name.includes(expectedName));
  return {
    catalogAvailable: catalog.length > 0,
    catalog,
    matches,
    purchaseCounts,
    readOnly: !catalog.length || registry.clubStore?.writeVerified !== true,
  };
}

export function normalizeClubBudget(value = {}, registry = DEFAULT_ACTIVITY_REGISTRY) {
  const fallback = registry.clubStore?.defaultBudget || {};
  const maxQuantity = Math.max(0, Math.floor(Number(value.maxQuantity ?? fallback.maxQuantity ?? 0)));
  const maxPrice = Math.max(0, Number(value.maxPrice ?? fallback.maxPrice ?? 0));
  return {
    enabled: value.enabled === true,
    maxQuantity: Number.isFinite(maxQuantity) ? maxQuantity : 0,
    maxPrice: Number.isFinite(maxPrice) ? maxPrice : 0,
  };
}

export function clubPurchaseAllowed(goods, budget, registry = DEFAULT_ACTIVITY_REGISTRY) {
  const normalized = normalizeClubBudget(budget, registry);
  const price = Number(goods?.price);
  const quantity = Number(goods?.quantity ?? 1);
  if (registry.clubStore?.writeVerified !== true) return { allowed: false, reason: '俱乐部商店购买协议尚未验证' };
  if (!normalized.enabled) return { allowed: false, reason: '未开启俱乐部商品预算' };
  if (!Number.isFinite(price)) return { allowed: false, reason: '商品价格未知' };
  if (!Number.isFinite(quantity) || quantity <= 0) return { allowed: false, reason: '购买数量无效' };
  if (price > normalized.maxPrice) return { allowed: false, reason: '商品价格超过预算' };
  if (quantity > normalized.maxQuantity) return { allowed: false, reason: '购买数量超过预算' };
  return { allowed: true, reason: '' };
}

export function readDailyBossState(role, payload = null) {
  const bossId = Number(role?.bossId || 0);
  return {
    bossId: Number.isFinite(bossId) ? bossId : 0,
    bossIdKnown: Number.isFinite(bossId) && bossId > 0,
    stateAvailable: Boolean(payload && typeof payload === 'object' && Object.keys(payload).length > 0),
    state: payload,
    writeAllowed: true,
    reason: '真实样本已确认 fight_startboss 请求与 battleData 响应',
  };
}

export function budgetAllows(cost, budget = {}) {
  const price = Number(cost?.price ?? 0);
  const quantity = Number(cost?.quantity ?? 1);
  const maxPrice = Number(budget?.maxPrice ?? 0);
  const maxQuantity = Number(budget?.maxQuantity ?? 0);
  if (!Number.isFinite(price) || !Number.isFinite(quantity) || price < 0 || quantity <= 0) return false;
  if (price > maxPrice) return false;
  return quantity <= maxQuantity;
}
