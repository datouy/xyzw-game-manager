export const RESOURCE_DEFINITIONS = Object.freeze([
  { key: 'recruit', label: '物品 #1001（名称未验证）', itemId: 1001, verified: false },
  { key: 'normalRod', label: '物品 #1011（名称未验证）', itemId: 1011, verified: false },
  { key: 'goldRod', label: '物品 #1012（名称未验证）', itemId: 1012, verified: false },
  { key: 'pearl', label: '物品 #1013（名称未验证）', itemId: 1013, verified: false },
  { key: 'iron', label: '物品 #1006（名称未验证）', itemId: 1006, verified: false },
  { key: 'colorJade', label: '物品 #1023（名称未验证）', itemId: 1023, verified: false },
  { key: 'advanceStone', label: '物品 #1003（名称未验证）', itemId: 1003, verified: false },
  { key: 'revivePill', label: '物品 #1017（名称未验证）', itemId: 1017, verified: false },
  { key: 'blueJade', label: '物品 #10002（名称未验证）', itemId: 10002, verified: false },
  { key: 'redJade', label: '物品 #10003（名称未验证）', itemId: 10003, verified: false },
  { key: 'sacredShard', label: '物品 #10101（名称未验证）', itemId: 10101, verified: false },
]);

export const RESOURCE_CATALOG_VERIFIED = false;

export const RESOURCE_CYCLES = Object.freeze({
  recruit: { label: '招募周', keywords: ['招募'] },
  box: { label: '宝箱周', keywords: ['宝箱'] },
  market: { label: '黑市周', keywords: ['黑市', '江湖黑市'] },
});

export function createDefaultResourcePlan() {
  return {
    cycle: 'auto',
    targets: { recruit: 0, box: 0, market: 0 },
    reserves: Object.fromEntries(RESOURCE_DEFINITIONS.map((item) => [item.key, 0])),
    boxPointTarget: 0,
    goldReserve: 0,
    diamondReserve: 0,
    coinReserve: 0,
  };
}

function nonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function normalizeResourcePlan(value = {}) {
  const defaults = createDefaultResourcePlan();
  const source = value && typeof value === 'object' ? value : {};
  const reserves = { ...defaults.reserves };
  for (const item of RESOURCE_DEFINITIONS) reserves[item.key] = nonNegative(source.reserves?.[item.key]);
  return {
    cycle: ['auto', 'recruit', 'box', 'market'].includes(source.cycle) ? source.cycle : 'auto',
    targets: {
      recruit: nonNegative(source.targets?.recruit),
      box: nonNegative(source.targets?.box),
      market: nonNegative(source.targets?.market),
    },
    reserves,
    boxPointTarget: nonNegative(source.boxPointTarget),
    goldReserve: nonNegative(source.goldReserve),
    diamondReserve: nonNegative(source.diamondReserve),
    coinReserve: nonNegative(source.coinReserve),
  };
}

export function inventoryFromRole(role) {
  const items = role?.items || {};
  const resources = RESOURCE_DEFINITIONS.map((definition) => ({
    ...definition,
    quantity: nonNegative(items[String(definition.itemId)]?.quantity),
  }));
  return {
    resources,
    byKey: Object.fromEntries(resources.map((item) => [item.key, item.quantity])),
    catalogVerified: RESOURCE_CATALOG_VERIFIED,
    currencyLabelsVerified: false,
    gold: nonNegative(role?.gold),
    diamond: nonNegative(role?.diamond),
    coin: nonNegative(role?.coin),
    boxPoint: nonNegative(role?.boxPoint),
  };
}

export function detectResourceCycle(activities = [], configured = 'auto') {
  if (configured && configured !== 'auto') return { key: configured, label: RESOURCE_CYCLES[configured].label, source: 'configured' };
  const names = activities.map((activity) => String(activity?.name || activity?.activityName || ''));
  const matches = Object.entries(RESOURCE_CYCLES).filter(([, cycle]) => cycle.keywords.some((keyword) => names.some((name) => name.includes(keyword))));
  if (matches.length === 1) return { key: matches[0][0], label: matches[0][1].label, source: 'activity-name' };
  if (matches.length > 1) return { key: 'unknown', label: '同时识别到多个周期', source: 'ambiguous', matches: matches.map(([key]) => key) };
  return { key: 'unknown', label: '未识别到当前周期', source: 'unknown' };
}

export function buildResourcePlan(role, activities = [], config = {}) {
  const normalized = normalizeResourcePlan(config);
  const inventory = inventoryFromRole(role);
  const cycle = detectResourceCycle(activities, normalized.cycle);
  if (!RESOURCE_CATALOG_VERIFIED) {
    return {
      inventory,
      cycle,
      requirement: null,
      recommendation: '物品 ID 与中文名称的对应关系尚未验证；当前只展示真实库存，不生成消费结论。',
      status: 'catalog-unverified',
      automaticSpend: false,
      adviceAvailable: false,
      adviceNote: '需要可靠的物品目录或用户明确确认的 ID 映射后，才能计算缺口和最低保留线。',
      currency: null,
    };
  }
  const target = cycle.key === 'unknown' ? 0 : nonNegative(normalized.targets[cycle.key]);
  const resourceKey = cycle.key === 'recruit' ? 'recruit' : cycle.key === 'market' ? 'goldRod' : '';
  const current = cycle.key === 'box' ? inventory.boxPoint : inventory.byKey[resourceKey] || 0;
  const reserve = cycle.key === 'box' ? 0 : inventory.byKey[resourceKey] ? nonNegative(normalized.reserves[resourceKey]) : 0;
  const required = cycle.key === 'box' ? nonNegative(normalized.boxPointTarget) : target;
  const gap = Math.max(0, required - current);
  const spendable = Math.max(0, current - reserve);
  let recommendation = '只读建议，不会自动消费';
  let status = 'needs_target';
  if (cycle.key === 'unknown') recommendation = '请先确认当前活动周期';
  else if (required <= 0) recommendation = '请填写本周完成一轮所需数量';
  else if (gap <= 0) recommendation = '库存已达到目标，无需消费';
  else if (spendable <= 0) recommendation = '当前库存低于最低保留线，不建议消费';
  else recommendation = `还缺 ${gap}，当前可支配 ${spendable}；建议先补缺口再考虑消费`;
  if (required > 0 && gap <= 0) status = 'ready';
  if (required > 0 && gap > 0) status = 'shortage';
  return {
    inventory,
    cycle,
    requirement: { current, required, gap, reserve, spendable, resourceKey: resourceKey || 'boxPoint' },
    recommendation,
    status,
    automaticSpend: false,
    adviceAvailable: true,
    adviceNote: '',
    currency: {
      goldSpendable: Math.max(0, inventory.gold - normalized.goldReserve),
      diamondSpendable: Math.max(0, inventory.diamond - normalized.diamondReserve),
      coinSpendable: Math.max(0, inventory.coin - normalized.coinReserve),
    },
  };
}
