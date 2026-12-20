export const TASK_GROUP_DEFS = [
  { key: 'daily', title: '每日任务', description: '赠送金币、竞技场与首次免费招募默认勾选；其他消耗项目默认不勾选。' },
  { key: 'weekly', title: '周活动日常', description: '咸鱼大冲关、零价格免费物品与俱乐部商店四圣宝珠碎片（默认不买）。' },
  { key: 'monthly', title: '月度补齐', description: '挑战补齐与月度补齐独立读取真实进度，两项默认都不勾选。' },
  { key: 'normal-tower', title: '普通爬塔', description: '用完全部普通塔体力；失败但仍有次数会继续，连续成功最多执行 300 次。' },
  { key: 'evo-tower', title: '怪异塔', description: '怪异塔独立爬塔，最多执行 100 次；免费钥匙、俱乐部任务钥匙、使用、合成和奖励领取集中在这里。' },
  { key: 'shop', title: '黑市购买', description: '黑市按规则购买，会真实消耗货币。' },
];

export const TASK_TYPES = [
  { key: 'task-rewards', label: '任务与活跃奖励', description: '领取单项任务、日活跃与周活跃奖励。', group: 'daily', kind: 'benefit', actions: ['taskRewards'], cost: '免费', defaultSelected: true },
  { key: 'daily-boss', label: '每日咸王考验', description: '按当天星期自动匹配每日咸王，完成 3 次挑战并回读伤害状态。', group: 'daily', kind: 'challenge', actions: ['dailyBoss'], cost: '每日 3 次', defaultSelected: true },
  { key: 'treasure-free', label: '珍宝阁珍品福利', description: '领取珍宝阁每日好礼中的免费珍品福利；今日已领取会自动跳过。', group: 'daily', kind: 'benefit', actions: ['collectionFree'], cost: '免费', defaultSelected: true },
  { key: 'sign-in', label: '福利活动签到', description: '领取福利活动的每日签到奖励。', group: 'daily', kind: 'benefit', actions: ['signIn'], cost: '免费', defaultSelected: true },
  { key: 'daily-special', label: '每日特惠免费礼包', description: '领取每日特惠页面中的免费礼包。', group: 'daily', kind: 'benefit', actions: ['dailySpecial'], cost: '免费', defaultSelected: true },
  { key: 'privilege-card', label: '尊享特权福利卡', description: '领取尊享特权福利卡的每日奖励。', group: 'daily', kind: 'benefit', actions: ['privilegeCard'], cost: '免费', defaultSelected: true },
  { key: 'battle-pass', label: '动态通行证奖励', description: '从活动状态动态识别全部免费通行证，连续领取全部已解锁奖励，自动跳过占位与暂无可领项。', group: 'daily', kind: 'challenge', actions: ['battlePass'], cost: '免费', defaultSelected: true },
  { key: 'free-fishing', label: '每日 3 次免费钓鱼', description: '使用当天 3 次普通免费捕获。', group: 'daily', kind: 'benefit', actions: ['freeFishing'], cost: '免费', defaultSelected: true },
  { key: 'genie-daily', label: '灯神扫荡与领券', description: '领取当天最多 3 次免费扫荡券，并完成四阵营免费扫荡。', group: 'daily', kind: 'challenge', actions: ['genieTickets', 'genieSweep'], cost: '免费', defaultSelected: true },
  { key: 'mail', label: '邮件附件', description: '领取全部可领取邮件附件。', group: 'daily', kind: 'benefit', actions: ['mail'], cost: '免费', defaultSelected: true },
  { key: 'legion-sign-in', label: '俱乐部签到', description: '完成当前俱乐部每日签到。', group: 'daily', kind: 'benefit', actions: ['legionSignIn'], cost: '免费', defaultSelected: true },
  { key: 'legion-boss', label: '俱乐部免费 BOSS 2 次', description: '按当天进度补齐 2 次免费挑战，不购买次数。', group: 'daily', kind: 'challenge', actions: ['legionBossFree'], cost: '免费', defaultSelected: true },
  { key: 'share', label: '分享 1 次游戏', description: '发送游戏分享回调，不领取分享卡片。', group: 'daily', kind: 'daily', action: 2, cost: '免费' },
  { key: 'gift-coins', label: '赠送好友 3 次金币', description: '批量赠送好友金币，会消耗自身金币。', group: 'daily', kind: 'daily', action: 3, cost: '消耗金币', defaultSelected: true },
  { key: 'recruit', label: '进行 2 次招募', description: '默认执行 1 次免费招募；下拉选择 2 次时，第 2 次会消耗招募令。', group: 'daily', kind: 'daily', action: 4, cost: '首次免费', defaultSelected: true },
  { key: 'gold-touch', label: '每日点金 3 次', description: '使用当天的免费点金次数。', group: 'daily', kind: 'daily', action: 6, cost: '免费次数' },
  { key: 'open-box', label: '开启每日宝箱', description: '默认开启 10 个每日宝箱，会消耗宝箱。', group: 'daily', kind: 'daily', action: 7, cost: '消耗宝箱' },
  { key: 'arena', label: '竞技场', description: '默认完成 3 场；可自由设置本日目标场次，只按缺口执行。', group: 'daily', kind: 'challenge', actions: ['arena'], cost: '消耗挑战次数', defaultSelected: true },
  { key: 'trivia', label: '咸鱼大冲关', description: '自动完成答题并领取答题奖励。', group: 'weekly', kind: 'benefit', actions: ['studyChallenge'], cost: '免费', defaultSelected: true },
  { key: 'weekly-free-goods', label: '周活动零价格物品', description: '只领取当前周活动中价格严格为 0 的商品。', group: 'weekly', kind: 'weekly', action: 'freeGoods', cost: '免费', defaultSelected: true },
  { key: 'legion-pearl', label: '俱乐部商店 · 四圣宝珠碎片', description: '每周限购 1 次；默认不买，在周活动卡片中开启购买后才会用盐锭购买。', group: 'weekly', kind: 'weekly', action: 'legionPearl', cost: '默认不买' },
  { key: 'normal-tower', label: '普通咸将塔', description: '独立连续爬塔，失败但仍有体力时继续，连续成功最多 300 次。', group: 'normal-tower', kind: 'challenge', actions: ['normalTower'], cost: '消耗体力' },
  { key: 'evo-tower', label: '怪异咸将塔', description: '独立连续爬塔，失败但仍有体力时继续，连续成功最多 100 次。', group: 'evo-tower', kind: 'challenge', actions: ['evoTower'], cost: '消耗体力' },
  { key: 'evo-tower-keys', label: '钥匙、合成与奖励', description: '领取每 3 小时 1 把的免费钥匙和已完成俱乐部任务钥匙，使用后自动或手动合成并领取合成奖励；不购买付费钥匙。', group: 'evo-tower', kind: 'challenge', actions: ['evoTowerKeys'], cost: '仅免费钥匙' },
  { key: 'blackmarket', label: '黑市价格购买表', description: '必买、折扣上限和价格上限可独立设置，任一满足就购买。', group: 'shop', kind: 'blackmarket', cost: '消耗金币/金砖' },
  { key: 'monthly-arena', label: '挑战补齐（咸神争霸）', description: '逐场挑战并累计积分，直到本月 240 分；默认不勾选。', group: 'monthly', kind: 'monthly', action: 'arena', target: 240, unit: '积分', cost: '消耗挑战次数' },
  { key: 'monthly-capture', label: '月度补齐（普通捕获）', description: '只调用普通捕获，逐批补齐到 320 次；默认不勾选。', group: 'monthly', kind: 'monthly', action: 'normalCapture', target: 320, unit: '次', cost: '消耗普通捕获次数' },
];

export const ALLOWED_TASK_KEYS = TASK_TYPES.map((item) => item.key);
export const DEFAULT_TASK_TYPES = TASK_TYPES.filter((item) => item.defaultSelected).map((item) => item.key);
export const TASK_BY_KEY = new Map(TASK_TYPES.map((item) => [item.key, item]));

export const QUICK_ACTIVITY_GROUPS = Object.freeze([
  { key: 'daily', label: '日常活动', icon: '日', hint: '奖励、签到、免费福利与日常挑战' },
  { key: 'weekly', label: '周常活动', icon: '周', hint: '咸鱼大冲关、零价物品与俱乐部项目' },
  { key: 'monthly', label: '月度活动', icon: '月', hint: '咸神争霸与普通捕获' },
]);

export const TASK_GROUPS = TASK_GROUP_DEFS.map((group) => ({
  ...group,
  items: TASK_TYPES.filter((item) => item.group === group.key),
}));

export const WEEKLY_TASK_GROUP = TASK_GROUPS.find((group) => group.key === 'weekly');

export const TASK_PRESETS = Object.freeze([
  { key: 'standard', label: '标准日常', description: '奖励、签到、周常、金币赠送与招募', tasks: [...DEFAULT_TASK_TYPES], tone: 'ok' },
  { key: 'weekly', label: '周活动', description: '答题、零价物品与宝珠检查', tasks: ['trivia', 'weekly-free-goods', 'legion-pearl'], tone: 'ok' },
  { key: 'tower', label: '爬塔专项', description: '普通塔、怪异塔与免费钥匙', tasks: ['normal-tower', 'evo-tower', 'evo-tower-keys'], tone: 'warn' },
  { key: 'monthly', label: '月度补齐', description: '咸神争霸与普通捕获', tasks: ['monthly-arena', 'monthly-capture'], tone: 'warn' },
]);

export const TASK_PRESET_BY_KEY = new Map(TASK_PRESETS.map((preset) => [preset.key, preset]));

export const TASK_PLANS_STORAGE_KEY = 'xyzwTaskPlansV1';
export const ACTIVE_TASK_PLAN_STORAGE_KEY = 'xyzwTaskPlanActiveV1';
export const TASK_SELECTION_STORAGE_KEY = 'xyzwTaskSelectionV1';
export const ARENA_COUNT_STORAGE_KEY = 'xyzwArenaCountV1';
export const BLACK_MARKET_STORAGE_KEY = 'xyzwBlackMarketConfigV3';
export const LEGION_PEARL_SETTINGS_KEY = 'xyzwLegionPearlBuyV1';
export const TASK_DEFAULT_MIGRATION_KEY = 'xyzwTaskDefaultMigrationV1';
export const STANDARD_PLAN_REVISION_KEY = 'xyzwTaskStandardRevision';
export const STANDARD_PLAN_REVISION = 'daily-weekly-tower-monthly-v4';
export const STANDARD_PLAN_ID = '';

function browserStorage() {
  try { return globalThis.localStorage || null; } catch (_) { return null; }
}

function parseJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

export function readSavedTaskPlans(storage = browserStorage()) {
  if (!storage) return [];
  const list = parseJson(storage.getItem(TASK_PLANS_STORAGE_KEY), []);
  return Array.isArray(list)
    ? list.filter((plan) => plan && typeof plan === 'object' && plan.id && plan.name)
    : [];
}

export function readActiveTaskPlan(storage = browserStorage()) {
  if (!storage) return null;
  const activeId = storage.getItem(ACTIVE_TASK_PLAN_STORAGE_KEY) || '';
  if (!activeId) return null;
  return readSavedTaskPlans(storage).find((plan) => plan.id === activeId) || null;
}

export function loadSavedTaskSelection(storage = browserStorage()) {
  if (!storage) return [...DEFAULT_TASK_TYPES];
  const revisionReady = storage.getItem(STANDARD_PLAN_REVISION_KEY) === STANDARD_PLAN_REVISION;
  if (!revisionReady) {
    migrateTaskSelectionDefaults(DEFAULT_TASK_TYPES, storage);
    return [...DEFAULT_TASK_TYPES];
  }
  const valid = new Set(ALLOWED_TASK_KEYS);
  const stored = parseJson(storage.getItem(TASK_SELECTION_STORAGE_KEY), null);
  let list = null;
  if (Array.isArray(stored)) {
    list = [...new Set(stored.filter((key) => valid.has(key)))];
  }
  if (list == null) {
    const plan = readActiveTaskPlan(storage);
    if (plan && Array.isArray(plan.selectedTaskTypes)) {
      list = [...new Set(plan.selectedTaskTypes.filter((key) => valid.has(key)))];
    }
  }
  if (list == null) list = [...DEFAULT_TASK_TYPES];
  const migrated = migrateTaskSelectionDefaults(list, storage);
  if (migrated.changed) {
    try { storage.setItem(TASK_SELECTION_STORAGE_KEY, JSON.stringify(migrated.selection)); } catch (_) {}
  }
  return migrated.selection;
}

export function migrateTaskSelectionDefaults(list, storage = browserStorage()) {
  const valid = new Set(ALLOWED_TASK_KEYS);
  const current = Array.isArray(list)
    ? [...new Set(list.filter((key) => valid.has(key)))]
    : [];
  if (!storage) return { selection: current, changed: false };
  let migrationVersion = '';
  try { migrationVersion = storage.getItem(TASK_DEFAULT_MIGRATION_KEY) || ''; } catch (_) {}
  if (migrationVersion === '2') return { selection: current, changed: false };
  const keys = new Set(current);
  let changed = false;
  // V1 added the then-new daily items. V2 adds the newly confirmed defaults
  // while leaving earlier user choices untouched.
  const defaultsToAdd = migrationVersion === '1'
    ? ['gift-coins', 'recruit']
    : ['treasure-free', 'daily-boss', 'gift-coins', 'recruit'];
  for (const key of defaultsToAdd) {
    if (!keys.has(key)) {
      keys.add(key);
      changed = true;
    }
  }
  try { storage.setItem(TASK_DEFAULT_MIGRATION_KEY, '2'); } catch (_) {}
  return { selection: ALLOWED_TASK_KEYS.filter((key) => keys.has(key)), changed };
}
