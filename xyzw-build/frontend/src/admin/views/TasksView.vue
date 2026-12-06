<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAccounts } from '../composables/useAccounts.js';
import {
  DAILY_TASKS,
  BLACK_MARKET_GOODS,
  BENEFIT_CLAIM_OPTIONS,
  CHALLENGE_ACTIONS,
  MONTHLY_ACTIVITY_OPTIONS,
  createDefaultBlackMarketConfig,
  createDefaultBenefitClaimOptions,
  createDefaultChallengeActions,
  createDefaultMonthlyActivityOptions,
  describeBlackMarketRule,
  evaluateBlackMarketRule,
  formatDuration,
  loadBlackMarketOffers,
  loadMonthlyActivity,
  normalizeBlackMarketConfig,
  renewSalt,
  runArena,
  runBlackMarketPlan,
  runBenefitClaims,
  runChallengeActions,
  runDailyMaintenance,
  runDailyPlan,
  runEvotower,
  runHangupWithHelpers,
  runLegionDaily,
  runMonthlyActivityFill,
  runTower,
  withRole,
} from '../lib/game.js';

const route = useRoute();
const { accounts } = useAccounts();
const TASK_TYPES = [
  { key: 'renew', label: '盐罐机器人续期', description: '读取盐罐状态，接近到期时续期。' },
  { key: 'daily', label: '自定义每日任务', description: '按下方勾选的项目和数量执行日常任务。' },
  { key: 'blackmarket', label: '黑市自助购买', description: '按下方启用的价格或折扣规则购买。' },
  { key: 'benefits', label: '日常补全与领取', description: '执行下方勾选的签到、领取和免费挑战。' },
  { key: 'challenges', label: '每日挑战与限时活动', description: '执行下方勾选的 BOSS、竞技场、扫荡等活动。' },
  { key: 'monthly', label: '月度活动一次性补全', description: '普通捕获补齐 320 次，咸神争霸逐步补齐 240 积分。' },
  { key: 'club', label: '俱乐部日常', description: '俱乐部签到并补齐最多 2 次免费 BOSS。' },
  { key: 'normal-tower', label: '咸将塔', description: '普通模式，消耗普通塔体力。' },
  { key: 'evo-tower', label: '怪异咸将塔', description: '周常模式，未开放时自动跳过。' },
  { key: 'maintenance', label: '功法 / 挂机加钟 / 盐罐重置', description: '一次完成三项日常维护。' },
  { key: 'hangup', label: '领取挂机奖励', description: '领取挂机收益并补到 4 位好友加钟。' },
  { key: 'arena', label: '竞技场 3 场', description: '自动选择目标并完成 3 场挑战。' },
  { key: 'test', label: '测试角色连接', description: '只连接并读取角色信息。' },
];
const allowedTasks = TASK_TYPES.map((item) => item.key);
const DEFAULT_TASK_TYPES = ['renew', 'daily', 'blackmarket', 'benefits', 'challenges', 'club'];
const DEFAULT_DAILY_IDS = [2, 3, 4, 5, 6, 12, 13];
const TASK_PLANS_STORAGE_KEY = 'xyzwTaskPlansV1';
const ACTIVE_TASK_PLAN_STORAGE_KEY = 'xyzwTaskPlanActiveV1';
const STANDARD_PLAN_ID = '';
const requestedTask = String(route.query.task || '').replaceAll('_', '-');
const requestedTasks = requestedTask === 'towers' ? ['normal-tower', 'evo-tower'] : [requestedTask];
const hasTaskQuery = requestedTasks.every((key) => allowedTasks.includes(key));
const selected = ref([]);
const running = ref(false);
const selectedTaskTypes = ref(hasTaskQuery ? requestedTasks : [...DEFAULT_TASK_TYPES]);
const results = reactive([]);
const logs = ref([]);
const dailyMode = ref('fill');
const selectedDaily = ref([...DEFAULT_DAILY_IDS]);
const dailyCounts = reactive(Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1])));
const dailySnapshots = reactive({});
const dailyLoading = ref(false);
const claimRewards = ref(true);
const BLACK_MARKET_STORAGE_KEY = 'xyzwBlackMarketConfigV2';
const blackMarketConfig = reactive(loadBlackMarketConfig());
const blackMarketSnapshots = reactive({});
const blackMarketLoading = ref(false);
const benefitOptions = reactive(createDefaultBenefitClaimOptions());
const challengeOptions = reactive(createDefaultChallengeActions());
const monthlyOptions = reactive(createDefaultMonthlyActivityOptions());
const monthlySnapshots = reactive({});
const monthlyLoading = ref(false);
const savedTaskPlans = ref(loadTaskPlans());
const rememberedPlanId = localStorage.getItem(ACTIVE_TASK_PLAN_STORAGE_KEY) || '';
const activePlanId = ref(!hasTaskQuery && savedTaskPlans.value.some((plan) => plan.id === rememberedPlanId) ? rememberedPlanId : STANDARD_PLAN_ID);
const planFeedback = ref('');
const showPlanNameInput = ref(false);
const newPlanName = ref('');
const deletePlanArmed = ref(false);

const selectedAccounts = computed(() => {
  return accounts.value.filter((account) => selected.value.includes(accountKey(account)));
});

const canRun = computed(() => {
  if (!selected.value.length || !selectedTaskTypes.value.length || running.value) return false;
  return true;
});

const blockingReasons = computed(() => {
  const reasons = [];
  if (!selected.value.length) reasons.push('请选择至少一个角色');
  if (!selectedTaskTypes.value.length) reasons.push('请选择至少一个任务类型');
  if (isTaskSelected('daily') && !selectedDaily.value.length) reasons.push('自定义每日任务：请在下方的每日任务清单中勾选具体项目');
  if (isTaskSelected('blackmarket') && !enabledBlackMarketRuleCount.value) reasons.push('黑市自助购买：请在下方启用至少一条购买规则');
  if (isTaskSelected('benefits') && !enabledBenefitCount.value) reasons.push('日常补全与领取：请在下方勾选至少一个领取项目');
  if (isTaskSelected('challenges') && !enabledChallengeCount.value) reasons.push('每日挑战与限时活动：请在下方勾选至少一个具体活动');
  if (isTaskSelected('monthly') && !enabledMonthlyCount.value) reasons.push('月度活动一次性补全：请至少选择竞技场或普通捕获');
  return reasons;
});

const selectedTaskLabels = computed(() => {
  return TASK_TYPES.filter((item) => selectedTaskTypes.value.includes(item.key)).map((item) => item.label);
});

function isTaskSelected(key) {
  return selectedTaskTypes.value.includes(key);
}

const enabledBlackMarketRuleCount = computed(() => {
  return BLACK_MARKET_GOODS.filter((goods) => blackMarketConfig.rules[goods.id]?.enabled).length;
});

const enabledBenefitCount = computed(() => {
  return BENEFIT_CLAIM_OPTIONS.filter((item) => benefitOptions[item.key]).length;
});

const enabledChallengeCount = computed(() => {
  return CHALLENGE_ACTIONS.filter((item) => challengeOptions[item.key]).length;
});

const enabledMonthlyCount = computed(() => {
  return MONTHLY_ACTIVITY_OPTIONS.filter((item) => monthlyOptions[item.key]).length;
});

function loadBlackMarketConfig() {
  try {
    const stored = JSON.parse(localStorage.getItem(BLACK_MARKET_STORAGE_KEY) || 'null');
    return normalizeBlackMarketConfig(stored || createDefaultBlackMarketConfig());
  } catch {
    return createDefaultBlackMarketConfig();
  }
}

watch(blackMarketConfig, (value) => {
  localStorage.setItem(BLACK_MARKET_STORAGE_KEY, JSON.stringify(value));
}, { deep: true });

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadTaskPlans() {
  try {
    const list = JSON.parse(localStorage.getItem(TASK_PLANS_STORAGE_KEY) || '[]');
    return Array.isArray(list)
      ? list.filter((plan) => plan && typeof plan === 'object' && plan.id && plan.name)
      : [];
  } catch {
    return [];
  }
}

function createStandardTaskPlan() {
  return {
    id: STANDARD_PLAN_ID,
    name: '标准日常',
    selectedTaskTypes: [...DEFAULT_TASK_TYPES],
    selectedDaily: [...DEFAULT_DAILY_IDS],
    dailyMode: 'fill',
    dailyCounts: Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1])),
    claimRewards: true,
    benefitOptions: createDefaultBenefitClaimOptions(),
    challengeOptions: createDefaultChallengeActions(),
    monthlyOptions: createDefaultMonthlyActivityOptions(),
    blackMarketConfig: createDefaultBlackMarketConfig(),
  };
}

function snapshotTaskPlan(name, id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`) {
  return {
    id,
    name,
    selectedTaskTypes: [...selectedTaskTypes.value],
    selectedDaily: [...selectedDaily.value],
    dailyMode: dailyMode.value,
    dailyCounts: { ...dailyCounts },
    claimRewards: claimRewards.value,
    benefitOptions: { ...benefitOptions },
    challengeOptions: { ...challengeOptions },
    monthlyOptions: { ...monthlyOptions },
    blackMarketConfig: cloneJson(blackMarketConfig),
    savedAt: new Date().toISOString(),
  };
}

function applyTaskPlan(plan) {
  const source = plan || createStandardTaskPlan();
  const validTaskTypes = new Set(allowedTasks);
  const validDailyIds = new Set(DAILY_TASKS.filter((item) => item.executable).map((item) => item.id));
  const taskTypes = Array.isArray(source.selectedTaskTypes)
    ? source.selectedTaskTypes.filter((key) => validTaskTypes.has(key))
    : DEFAULT_TASK_TYPES;
  const dailyIds = Array.isArray(source.selectedDaily)
    ? source.selectedDaily.map(Number).filter((id) => validDailyIds.has(id))
    : DEFAULT_DAILY_IDS;

  selectedTaskTypes.value = taskTypes.length ? taskTypes : [...DEFAULT_TASK_TYPES];
  selectedDaily.value = dailyIds;
  dailyMode.value = source.dailyMode === 'custom' ? 'custom' : 'fill';
  for (const task of DAILY_TASKS) {
    const count = Number(source.dailyCounts?.[task.id] ?? task.defaultQuantity ?? 1);
    dailyCounts[task.id] = Number.isFinite(count) ? Math.max(1, count) : task.defaultQuantity || 1;
  }
  claimRewards.value = source.claimRewards == null ? true : Boolean(source.claimRewards);

  const benefitSource = source.benefitOptions || createDefaultBenefitClaimOptions();
  for (const item of BENEFIT_CLAIM_OPTIONS) benefitOptions[item.key] = Boolean(benefitSource[item.key]);
  const challengeSource = source.challengeOptions || createDefaultChallengeActions();
  for (const item of CHALLENGE_ACTIONS) challengeOptions[item.key] = Boolean(challengeSource[item.key]);
  const monthlySource = source.monthlyOptions || createDefaultMonthlyActivityOptions();
  for (const item of MONTHLY_ACTIVITY_OPTIONS) monthlyOptions[item.key] = Boolean(monthlySource[item.key]);
  Object.assign(blackMarketConfig, normalizeBlackMarketConfig(source.blackMarketConfig || createDefaultBlackMarketConfig()));
  planFeedback.value = `已应用方案：${source.name || '标准日常'}`;
}

function changeTaskPlan() {
  showPlanNameInput.value = false;
  deletePlanArmed.value = false;
  const plan = savedTaskPlans.value.find((item) => item.id === activePlanId.value);
  if (plan) applyTaskPlan(plan);
  else {
    activePlanId.value = STANDARD_PLAN_ID;
    applyTaskPlan(createStandardTaskPlan());
  }
}

function beginSaveTaskPlanAs() {
  newPlanName.value = `方案 ${savedTaskPlans.value.length + 1}`;
  showPlanNameInput.value = true;
  deletePlanArmed.value = false;
}

function cancelSaveTaskPlan() {
  showPlanNameInput.value = false;
  newPlanName.value = '';
}

function confirmSaveTaskPlan() {
  const name = newPlanName.value.trim();
  if (!name) return;
  const plan = snapshotTaskPlan(name);
  savedTaskPlans.value = [plan, ...savedTaskPlans.value];
  activePlanId.value = plan.id;
  planFeedback.value = `已保存方案：${name}`;
  showPlanNameInput.value = false;
  newPlanName.value = '';
}

function updateActiveTaskPlan() {
  const index = savedTaskPlans.value.findIndex((item) => item.id === activePlanId.value);
  if (index < 0) {
    beginSaveTaskPlanAs();
    return;
  }
  const current = savedTaskPlans.value[index];
  const updated = snapshotTaskPlan(current.name, current.id);
  savedTaskPlans.value[index] = updated;
  planFeedback.value = `已更新方案：${current.name}`;
}

function deleteActiveTaskPlan() {
  const plan = savedTaskPlans.value.find((item) => item.id === activePlanId.value);
  if (!plan) return;
  if (!deletePlanArmed.value) {
    deletePlanArmed.value = true;
    planFeedback.value = `再次点击“确认删除”以删除方案：${plan.name}`;
    return;
  }
  savedTaskPlans.value = savedTaskPlans.value.filter((item) => item.id !== activePlanId.value);
  activePlanId.value = STANDARD_PLAN_ID;
  deletePlanArmed.value = false;
  applyTaskPlan(createStandardTaskPlan());
  planFeedback.value = `已删除方案：${plan.name}`;
}

function restoreStandardTaskPlan() {
  activePlanId.value = STANDARD_PLAN_ID;
  deletePlanArmed.value = false;
  applyTaskPlan(createStandardTaskPlan());
  planFeedback.value = '已恢复标准日常方案';
}

watch(savedTaskPlans, (value) => {
  localStorage.setItem(TASK_PLANS_STORAGE_KEY, JSON.stringify(value));
}, { deep: true });

watch(activePlanId, (value) => {
  deletePlanArmed.value = false;
  if (value) localStorage.setItem(ACTIVE_TASK_PLAN_STORAGE_KEY, value);
  else localStorage.removeItem(ACTIVE_TASK_PLAN_STORAGE_KEY);
});

const initialSavedPlan = savedTaskPlans.value.find((plan) => plan.id === activePlanId.value);
if (initialSavedPlan) applyTaskPlan(initialSavedPlan);

function accountKey(account) {
  return account.id || account.name;
}

function isSelected(account) {
  return selected.value.includes(accountKey(account));
}

function toggle(account) {
  const key = accountKey(account);
  selected.value = isSelected(account)
    ? selected.value.filter((item) => item !== key)
    : [...selected.value, key];
}

function selectAll() {
  selected.value = accounts.value.map((account) => accountKey(account));
}

function clearSelection() {
  selected.value = [];
}

function log(level, message) {
  logs.value.unshift({ level, message: `${new Date().toLocaleTimeString('zh-CN', { hour12: false })}  ${message}` });
}

function updateResult(account, patch) {
  const key = accountKey(account);
  const index = results.findIndex((item) => item.key === key);
  const next = { key, name: account.name, status: '等待', detail: '—', ...patch };
  if (index >= 0) Object.assign(results[index], next);
  else results.push(next);
}

function selectNoCostDaily() {
  selectedDaily.value = DAILY_TASKS
    .filter((item) => item.executable && item.cost === '无物资消耗')
    .map((item) => item.id);
}

function selectAllDaily() {
  selectedDaily.value = DAILY_TASKS.filter((item) => item.executable).map((item) => item.id);
}

function clearDaily() {
  selectedDaily.value = [];
}

function snapshotFor(account) {
  return dailySnapshots[accountKey(account)];
}

function taskValue(snapshot, definition) {
  const raw = snapshot?.complete?.[definition.id] ?? snapshot?.complete?.[String(definition.id)];
  if (raw === -1 || raw === '-1') return definition.target;
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(definition.target, value));
}

function progressSummary(definition) {
  const values = selectedAccounts.value
    .map(snapshotFor)
    .filter(Boolean)
    .map((snapshot) => taskValue(snapshot, definition));
  if (!values.length) return '执行时读取';
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return `${min}/${definition.target}${min >= definition.target ? ' 已完成' : ''}`;
  return `${min}–${max}/${definition.target}`;
}

function taskCostClass(definition) {
  if (!definition.executable) return '';
  if (definition.cost === '无物资消耗') return 'ok';
  return 'warn';
}

function blackMarketSnapshot(account) {
  return blackMarketSnapshots[accountKey(account)];
}

function blackMarketOffer(account, goodsId) {
  return blackMarketSnapshot(account)?.offers?.find((offer) => offer.id === goodsId) || null;
}

function blackMarketOfferSummary(goods) {
  const offers = selectedAccounts.value
    .map((account) => blackMarketOffer(account, goods.id))
    .filter(Boolean);
  if (!offers.length) return '执行时读取';
  const prices = offers.map((offer) => offer.price);
  const discounts = offers.map((offer) => offer.discountPercent);
  if (offers.every((offer) => offer.price === prices[0] && offer.discountPercent === discounts[0])) {
    return `${prices[0]}（${discounts[0]}%）${offers[0].buyQuantity ? ` · 已买 ${offers[0].buyQuantity}` : ''}`;
  }
  return `价格 ${Math.min(...prices)}–${Math.max(...prices)} · 按角色判断`;
}

function blackMarketDecision(goods) {
  const entries = selectedAccounts.value
    .map((account) => {
      const offer = blackMarketOffer(account, goods.id);
      if (!offer) return null;
      return evaluateBlackMarketRule(goods, offer, blackMarketConfig.rules[goods.id]);
    })
    .filter((value) => value != null);
  if (!entries.length) return '执行时判断';
  if (entries.every(Boolean)) return '本次购买';
  if (entries.every((value) => !value)) return '本次跳过';
  return '部分角色购买';
}

async function loadBlackMarketProgress() {
  if (blackMarketLoading.value || running.value) return;
  if (!selectedAccounts.value.length) {
    log('warn', '请先勾选至少一个角色');
    return;
  }
  blackMarketLoading.value = true;
  try {
    let loaded = 0;
    for (const account of selectedAccounts.value) {
      try {
        const snapshot = await withRole(account, async (agent) => ({
          offers: await loadBlackMarketOffers(agent, blackMarketConfig.storeId),
          loadedAt: new Date().toISOString(),
        }));
        blackMarketSnapshots[accountKey(account)] = snapshot;
        loaded += 1;
      } catch (error) {
        log('err', `${account.name} 读取黑市失败：${error.message}`);
      }
    }
    if (loaded) log('ok', `已读取 ${loaded} 个角色的黑市商品，不会购买或刷新`);
  } finally {
    blackMarketLoading.value = false;
  }
}

function resetBlackMarketConfig() {
  const defaults = createDefaultBlackMarketConfig();
  blackMarketConfig.refreshAfterPurchase = defaults.refreshAfterPurchase;
  blackMarketConfig.refreshTimes = defaults.refreshTimes;
  for (const goods of BLACK_MARKET_GOODS) Object.assign(blackMarketConfig.rules[goods.id], defaults.rules[goods.id]);
}

function setAllBenefitOptions(value) {
  for (const item of BENEFIT_CLAIM_OPTIONS) benefitOptions[item.key] = value;
}

function benefitDescription(key) {
  return {
    renewSalt: '盐罐机器人到期时重新启动机器人。',
    hangUp: '领取当前积累的挂机收益。',
    arena: '自动选择竞技场目标并完成 3 场战斗（06:00–22:00 开放）。',
    freeFishing: '使用当天的 3 次普通免费捕获。',
    studyChallenge: '复用三国与游戏题库完成 10 题，并领取答题奖励。',
    taskRewards: '领取已完成单项任务、日活跃宝箱和周活跃宝箱。',
    signIn: '领取福利活动页的每日签到奖励。',
    legionSignIn: '进入当前俱乐部完成每日签到；今天已签到会自动跳过。',
    dailySpecial: '领取每日特惠页面中的免费礼包。',
    privilegeCard: '领取尊享特权“福利卡”的每日奖励。',
    mail: '领取邮箱内的全部可领取附件。',
  }[key] || '';
}

function setAllChallengeOptions(value) {
  for (const item of CHALLENGE_ACTIONS) challengeOptions[item.key] = value;
}

function challengeDescription(key) {
  return {
    normalTower: '消耗当前咸将塔体力自动连续挑战，直到体力用完。',
    evoTower: '先读取怪异咸将塔周常状态；开放且有余力时自动连续挑战，关闭时自动跳过。',
    dailyBoss: '按当天轮换的咸王 BOSS 自动挑战 1 次。',
    arena: '自动获取竞技场目标并挑战 3 场，开放时间为 06:00–22:00。',
    battlePass: '领取当前竞技之路通行证中所有可领的免费奖励。',
    genieSweep: '依次对魏、蜀、吴、群四个阵营执行免费扫荡。',
    genieTickets: '领取当天最多 3 次免费扫荡魔毯。',
    legionBossFree: '按当天已挑战次数补齐到 2 次，只执行免费挑战，不会购买额外次数。',
  }[key] || '';
}

function setMonthlySelection(mode) {
  monthlyOptions.normalCapture = mode !== 'arena';
  monthlyOptions.arena = mode !== 'capture';
}

function monthlySnapshot(account) {
  return monthlySnapshots[accountKey(account)];
}

function monthlyValues(definition) {
  return selectedAccounts.value
    .map(monthlySnapshot)
    .filter(Boolean)
    .map((snapshot) => Math.min(definition.target, Math.max(0, Number(snapshot[definition.key] || 0))));
}

function monthlyProgressSummary(definition) {
  const values = monthlyValues(definition);
  if (!values.length) return '执行时读取';
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return `${min}/${definition.target}${min >= definition.target ? ' 已完成' : ''}`;
  return `${min}–${max}/${definition.target}`;
}

function monthlyActionText(definition) {
  const values = monthlyValues(definition);
  if (!values.length) return '执行时按实际进度补齐';
  const remaining = Math.max(0, definition.target - Math.min(...values));
  if (!remaining) return '已满额，无需执行';
  return `最多还需补 ${remaining} ${definition.unit}`;
}

function monthlyPercent(definition) {
  const values = monthlyValues(definition);
  if (!values.length) return 0;
  return Math.min(100, Math.round(Math.min(...values) / definition.target * 100));
}

async function loadMonthlyProgress() {
  if (monthlyLoading.value || running.value) return;
  if (!selectedAccounts.value.length) {
    log('warn', '请先勾选至少一个角色');
    return;
  }
  monthlyLoading.value = true;
  try {
    let loaded = 0;
    for (const account of selectedAccounts.value) {
      try {
        const progress = await withRole(account, async (agent) => loadMonthlyActivity(agent));
        monthlySnapshots[accountKey(account)] = { ...progress, loadedAt: new Date().toISOString() };
        loaded += 1;
      } catch (error) {
        log('err', `${account.name} 读取月度活动失败：${error.message}`);
      }
    }
    if (loaded) log('ok', `已读取 ${loaded} 个角色的月度活动进度，仅查询，不会消耗次数`);
  } finally {
    monthlyLoading.value = false;
  }
}

async function executeBlackMarket(account, agent) {
  const report = await runBlackMarketPlan(agent, blackMarketConfig);
  blackMarketSnapshots[accountKey(account)] = {
    offers: report.offers,
    loadedAt: new Date().toISOString(),
  };
  for (const failure of report.failures) log('warn', `${account.name} · 黑市：${failure}`);
  for (const warning of report.warnings || []) log('warn', `${account.name} · 黑市：${warning}`);
  return { status: report.status, detail: report.detail };
}

async function executeBenefits(account, agent, role) {
  const report = await runBenefitClaims(agent, role, benefitOptions);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeChallenges(account, agent, role) {
  const report = await runChallengeActions(agent, role, challengeOptions);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeMonthly(account, agent, role) {
  const key = accountKey(account);
  const report = await runMonthlyActivityFill(agent, role, {
    ...monthlyOptions,
    onProgress: ({ key: activityKey, current, target, battles, performed }) => {
      monthlySnapshots[key] = {
        ...(monthlySnapshots[key] || {}),
        [activityKey]: current,
        loadedAt: new Date().toISOString(),
      };
      const detail = activityKey === 'arena'
        ? `咸神争霸 ${current}/${target} · 已挑战 ${battles} 场`
        : `普通捕获 ${current}/${target} · 已执行 ${performed} 次`;
      updateResult(account, { status: '执行中', detail });
      log('info', `${account.name} · ${detail}`);
    },
  });
  monthlySnapshots[key] = { ...(report.progress || monthlySnapshots[key] || {}), loadedAt: new Date().toISOString() };
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeClub(account, agent, role) {
  const report = await runLegionDaily(agent, role);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeNormalTower(account, agent, role) {
  const climbed = await runTower(agent, role);
  log('ok', `${account.name} · 咸将塔：完成 ${climbed} 次`);
  return { status: '成功', detail: `咸将塔完成 ${climbed} 次` };
}

async function executeEvoTower(account, agent) {
  const result = await runEvotower(agent);
  log(result.ok ? 'ok' : 'warn', `${account.name} · 怪异咸将塔：${result.message}`);
  return { status: result.ok ? '成功' : '部分完成', detail: result.message };
}

async function executeMaintenance(account, agent, role) {
  const report = await runDailyMaintenance(agent, role);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function loadDailyProgress() {
  if (dailyLoading.value || running.value) return;
  if (!selectedAccounts.value.length) {
    log('warn', '请先勾选至少一个角色');
    return;
  }
  dailyLoading.value = true;
  try {
    let loaded = 0;
    for (const account of selectedAccounts.value) {
      try {
        const role = await withRole(account, async (_agent, currentRole) => currentRole);
        dailySnapshots[accountKey(account)] = {
          complete: { ...(role.dailyTask?.complete || {}) },
          dailyPoint: role.dailyTask?.dailyPoint,
          loadedAt: new Date().toISOString(),
        };
        loaded += 1;
      } catch (error) {
        log('err', `${account.name} 读取任务进度失败：${error.message}`);
      }
    }
    if (loaded) log('ok', `已读取 ${loaded} 个角色的任务进度，仅查询，不会执行任务`);
  } finally {
    dailyLoading.value = false;
  }
}

async function executeDaily(account, agent, role) {
  const report = await runDailyPlan(agent, role, {
    selectedIds: [...selectedDaily.value],
    mode: dailyMode.value,
    counts: { ...dailyCounts },
    claimRewards: claimRewards.value,
    blackMarket: blackMarketConfig,
  });

  dailySnapshots[accountKey(account)] = {
    complete: { ...(report.role?.dailyTask?.complete || {}) },
    dailyPoint: report.role?.dailyTask?.dailyPoint,
    loadedAt: new Date().toISOString(),
  };

  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeTask(taskKey, account, agent, role) {
  if (taskKey === 'renew') {
    const result = await renewSalt(agent, role);
    return {
      status: '成功',
      detail: result.skipped ? `剩余 ${formatDuration(result.remain)}，无需续期` : '盐罐已续期',
    };
  }
  if (taskKey === 'daily') return executeDaily(account, agent, role);
  if (taskKey === 'blackmarket') return executeBlackMarket(account, agent);
  if (taskKey === 'benefits') return executeBenefits(account, agent, role);
  if (taskKey === 'challenges') return executeChallenges(account, agent, role);
  if (taskKey === 'monthly') return executeMonthly(account, agent, role);
  if (taskKey === 'club') return executeClub(account, agent, role);
  if (taskKey === 'normal-tower') return executeNormalTower(account, agent, role);
  if (taskKey === 'evo-tower') return executeEvoTower(account, agent);
  if (taskKey === 'maintenance') return executeMaintenance(account, agent, role);
  if (taskKey === 'hangup') {
    const result = await runHangupWithHelpers(agent, role);
    return { status: result.ok ? '成功' : '部分完成', detail: result.message, role: result.role };
  }
  if (taskKey === 'arena') {
    const count = await runArena(agent, 3);
    return { status: count === 3 ? '成功' : '部分完成', detail: `竞技场完成 ${count}/3 场` };
  }
  return { status: '成功', detail: `角色连接正常${role.name ? ` · ${role.name}` : ''}` };
}

async function execute(account) {
  const tasks = TASK_TYPES.filter((item) => selectedTaskTypes.value.includes(item.key));
  await updateResult(account, { status: '执行中', detail: `准备执行 ${tasks.length} 项任务` });
  try {
    const outcome = await withRole(account, async (agent, initialRole) => {
      let role = initialRole;
      const completed = [];
      let failed = 0;

      for (let index = 0; index < tasks.length; index += 1) {
        const definition = tasks[index];
        await updateResult(account, {
          status: '执行中',
          detail: `第 ${index + 1}/${tasks.length} 项 · ${definition.label}`,
        });
        log('info', `${account.name} · 开始 ${definition.label}（${index + 1}/${tasks.length}）`);
        try {
          const result = await executeTask(definition.key, account, agent, role);
          completed.push(`${definition.label}：${result.detail}`);
          if (result.role) role = result.role;
          if (result.status !== '成功') failed += 1;
          log(result.status === '成功' ? 'ok' : 'warn', `${account.name} · ${definition.label}：${result.detail}`);
        } catch (error) {
          if (error?.safetyStop) throw error;
          failed += 1;
          completed.push(`${definition.label}：失败，${error.message}`);
          log('err', `${account.name} · ${definition.label}：${error.message}`);
        }
      }

      return {
        status: failed ? (failed === tasks.length ? '失败' : '部分完成') : '成功',
        detail: completed.join('；'),
      };
    });
    await updateResult(account, outcome);
  } catch (error) {
    await updateResult(account, { status: '失败', detail: error.message });
    log('err', `${account.name}：${error.message}`);
  }
}

function validateSelection() {
  if (!selectedTaskTypes.value.length) return '请至少勾选一个任务类型';
  if (isTaskSelected('daily') && !selectedDaily.value.length) return '已选每日任务，但下方没有勾选具体项目';
  if (isTaskSelected('blackmarket') && !enabledBlackMarketRuleCount.value) return '已选黑市购买，但没有启用购买规则';
  if (isTaskSelected('benefits') && !enabledBenefitCount.value) return '已选日常补全，但没有勾选领取项目';
  if (isTaskSelected('challenges') && !enabledChallengeCount.value) return '已选活动挑战，但没有勾选具体活动';
  if (isTaskSelected('monthly') && !enabledMonthlyCount.value) return '已选月度活动，但没有勾选竞技场或普通捕获';
  if (!selectedAccounts.value.length) return '请至少选择一个角色';
  return '';
}

function scrollToFirstMissingConfig() {
  let selector = '';
  if (isTaskSelected('daily') && !selectedDaily.value.length) selector = '.daily-picker';
  else if (isTaskSelected('blackmarket') && !enabledBlackMarketRuleCount.value) selector = '.black-market-picker';
  else if (isTaskSelected('benefits') && !enabledBenefitCount.value) selector = '.benefit-picker';
  else if (isTaskSelected('challenges') && !enabledChallengeCount.value) selector = '.challenge-picker';
  else if (isTaskSelected('monthly') && !enabledMonthlyCount.value) selector = '.monthly-picker';
  if (!selector) return;
  requestAnimationFrame(() => {
    document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

async function run() {
  const validation = validateSelection();
  if (validation) {
    scrollToFirstMissingConfig();
    log('warn', validation);
    return;
  }
  const targets = selectedAccounts.value;
  running.value = true;
  try {
    for (const account of targets) await execute(account);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <div class="page-stack">
    <div class="page-heading">
      <div>
        <div class="page-kicker">Automation</div>
        <h1 class="page-title">任务管理</h1>
        <p class="page-desc">先选择角色，再逐项勾选本次操作。控制器会限制同一角色只能有一个连接，命令最小间隔 1.5 秒；月度活动按稳定节奏执行，服务器一旦提示“操作太快”，本轮会立即停止发送后续命令。</p>
      </div>
      <RouterLink class="btn" to="/admin/dashboard">返回控制台</RouterLink>
    </div>

    <section class="split-grid">
      <div class="surface card">
        <div class="section-head">
          <h2 class="section-title">选择角色</h2>
          <div class="button-row"><button class="btn small" @click="selectAll">全选</button><button class="btn small" @click="clearSelection">取消</button></div>
        </div>
        <div v-if="accounts.length" class="account-list">
          <label v-for="account in accounts" :key="accountKey(account)" class="account-item" :class="{ active: isSelected(account) }">
            <input type="checkbox" :checked="isSelected(account)" @change="toggle(account)" />
            <span>{{ account.name || '未命名角色' }}</span>
            <span class="account-meta">{{ account.server || '' }}</span>
          </label>
        </div>
        <div v-else class="empty">还没有角色，请先添加 Token。</div>
      </div>

      <div class="surface card">
        <h2 class="section-title">执行任务</h2>
        <div class="task-plan-panel">
          <div class="task-plan-head">
            <label for="task-plan-select">执行方案</label>
            <select id="task-plan-select" v-model="activePlanId" class="select" :disabled="running" @change="changeTaskPlan">
              <option :value="STANDARD_PLAN_ID">标准日常（默认）</option>
              <option v-for="plan in savedTaskPlans" :key="plan.id" :value="plan.id">{{ plan.name }}</option>
            </select>
          </div>
          <div class="button-row">
            <button class="btn small" :disabled="running" @click="beginSaveTaskPlanAs">保存为新方案</button>
            <button class="btn small" :disabled="running || !activePlanId" @click="updateActiveTaskPlan">保存修改</button>
            <button class="btn small" :disabled="running || !activePlanId" @click="deleteActiveTaskPlan">{{ deletePlanArmed ? '确认删除' : '删除方案' }}</button>
            <button class="btn small" :disabled="running" @click="restoreStandardTaskPlan">恢复标准</button>
          </div>
          <div v-if="showPlanNameInput" class="task-plan-name">
            <input v-model="newPlanName" class="input" maxlength="40" placeholder="方案名称" :disabled="running" @keyup.enter="confirmSaveTaskPlan" />
            <button class="btn small primary" :disabled="running || !newPlanName.trim()" @click="confirmSaveTaskPlan">创建方案</button>
            <button class="btn small" :disabled="running" @click="cancelSaveTaskPlan">取消</button>
          </div>
          <div class="muted">{{ planFeedback || `已保存 ${savedTaskPlans.length} 个自定义方案，方案只保存在本机。` }}</div>
        </div>
        <div class="field">
          <label>任务类型（可多选）</label>
          <div class="task-type-list">
            <label v-for="definition in TASK_TYPES" :key="definition.key" class="task-type-option" :class="{ selected: isTaskSelected(definition.key) }">
              <input v-model="selectedTaskTypes" type="checkbox" :value="definition.key" :disabled="running" />
              <span>
                <strong>{{ definition.label }}</strong>
                <small>{{ definition.description }}</small>
              </span>
            </label>
          </div>
        </div>
        <button class="btn primary" style="width: 100%; margin-top: 12px" :disabled="!canRun" @click="run">
          {{ running ? '执行中…' : `对 ${selected.length} 个角色执行 ${selectedTaskTypes.length} 项任务` }}
        </button>
        <div v-if="selectedTaskLabels.length" class="selected-task-summary">
          <span>本次顺序</span>
          <strong>{{ selectedTaskLabels.join(' → ') }}</strong>
        </div>
        <div v-else class="hint" style="margin-top: 10px">请至少勾选一个任务类型。</div>
        <div v-if="blockingReasons.length" class="task-blockers">
          <strong>还不能执行，缺少以下配置</strong>
          <span v-for="reason in blockingReasons" :key="reason">{{ reason }}</span>
        </div>
      </div>
    </section>

    <div class="daily-safety-note">
      每个角色只建立一次连接，勾选的任务会在该连接内依次执行，避免重复登录。多账号仍然逐个处理；出现限速会停止当前角色剩余任务。
    </div>

    <section v-if="isTaskSelected('daily')" class="surface card daily-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">每日任务清单</h2>
          <div class="muted">未勾选的任务不会发送任何游戏命令；“读取进度”只查询角色，不会完成任务。</div>
        </div>
        <button class="btn small" :disabled="dailyLoading || running || !selected.length" @click="loadDailyProgress">
          {{ dailyLoading ? '读取中…' : '读取任务进度' }}
        </button>
      </div>

      <div class="daily-toolbar">
        <div class="daily-mode-tabs" role="group" aria-label="执行量模式">
          <button type="button" :class="{ active: dailyMode === 'fill' }" @click="dailyMode = 'fill'">
            <strong>补齐到完成</strong><span>按各角色当前缺口执行</span>
          </button>
          <button type="button" :class="{ active: dailyMode === 'custom' }" @click="dailyMode = 'custom'">
            <strong>自定义执行量</strong><span>逐项填写次数或数量</span>
          </button>
        </div>
        <div class="button-row">
          <button class="btn small" @click="selectNoCostDaily">仅选零消耗</button>
          <button class="btn small" @click="selectAllDaily">全选可执行项</button>
          <button class="btn small" @click="clearDaily">清空</button>
        </div>
      </div>

      <div class="daily-safety-note">
        带“消耗”标记的任务会真实扣除金币、宝箱、商店资源或挑战次数。执行前请检查勾选和自定义数量；所有角色会按同一套项目分别执行。
      </div>

      <div class="daily-task-list">
        <div
          v-for="definition in DAILY_TASKS"
          :key="definition.id"
          class="daily-task-row"
          :class="{
            selected: selectedDaily.includes(definition.id),
            disabled: !definition.executable,
            'has-cost': definition.executable && definition.cost !== '无物资消耗',
          }"
        >
          <label class="daily-task-main">
            <input
              v-model="selectedDaily"
              type="checkbox"
              :value="definition.id"
              :disabled="!definition.executable || running"
            />
            <span class="daily-task-copy">
              <span class="daily-task-title">
                {{ definition.label }}
                <span class="pill" :class="taskCostClass(definition)">{{ definition.cost }}</span>
              </span>
              <span class="daily-task-desc">{{ definition.description }}</span>
            </span>
          </label>
          <div class="daily-task-progress">
            <span>当前进度</span>
            <strong>{{ progressSummary(definition) }}</strong>
          </div>
          <div v-if="dailyMode === 'fill'" class="daily-task-action">
            <span v-if="definition.executable">{{ definition.id === 7 ? '默认开箱 10 个' : definition.id === 4 ? '仅执行 1 次免费招募' : '自动补齐缺口' }}</span>
            <span v-else>无需勾选</span>
          </div>
          <div v-else class="daily-task-action daily-quantity">
            <template v-if="definition.executable && selectedDaily.includes(definition.id)">
              <label :for="`daily-count-${definition.id}`">{{ definition.quantityLabel }}</label>
              <div class="daily-stepper">
                <input
                  :id="`daily-count-${definition.id}`"
                  v-model.number="dailyCounts[definition.id]"
                  class="input"
                  type="number"
                  min="1"
                  :max="definition.maxQuantity"
                  :disabled="running"
                />
                <span>{{ definition.quantityUnit || definition.unit }}</span>
              </div>
            </template>
            <span v-else>{{ definition.executable ? '勾选后可填写' : '无需填写' }}</span>
          </div>
        </div>
      </div>

      <label class="daily-reward-option">
        <input v-model="claimRewards" type="checkbox" :disabled="running" />
        <span>执行后顺带领取已满足条件的每日积分、每日和每周奖励</span>
      </label>
    </section>

    <section v-if="isTaskSelected('benefits')" class="surface card benefit-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">日常补全与领取</h2>
          <div class="muted">标准方案已勾选常用领取项目；可以按需增删，然后保存为自定义方案。</div>
        </div>
        <div class="button-row">
          <button class="btn small" :disabled="running" @click="setAllBenefitOptions(true)">全选</button>
          <button class="btn small" :disabled="running" @click="setAllBenefitOptions(false)">全不选</button>
        </div>
      </div>

      <div class="benefit-claim-list">
        <label v-for="item in BENEFIT_CLAIM_OPTIONS" :key="item.key" class="benefit-claim-row" :class="{ selected: benefitOptions[item.key] }">
          <input v-model="benefitOptions[item.key]" type="checkbox" :disabled="running" />
          <span>
            <strong>{{ item.label }}</strong>
            <small>{{ benefitDescription(item.key) }}</small>
          </span>
        </label>
      </div>
    </section>

    <section v-if="isTaskSelected('monthly')" class="surface card daily-picker monthly-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">月度活动一次性补全</h2>
          <div class="muted">按每个角色的实时进度补齐本月上限；捕获固定使用普通捕获，不提供高级捕获。</div>
        </div>
        <button class="btn small" :disabled="monthlyLoading || running || !selected.length" @click="loadMonthlyProgress">
          {{ monthlyLoading ? '读取中…' : '读取月度进度' }}
        </button>
      </div>

      <div class="daily-safety-note">
        咸神争霸会按稳定节奏逐场挑战，胜负都累计积分，直到 240 分打满或到达安全上限；仅在 06:00–22:00 开放时执行。捕获达标只调用普通捕获（type=1），逐批补齐到 320 次，绝不会调用高级捕获。
      </div>

      <div class="daily-toolbar monthly-toolbar">
        <div class="muted">两个活动默认都勾选；也可以只补其中一项。</div>
        <div class="button-row">
          <button class="btn small" :disabled="running" @click="setMonthlySelection('all')">全部补全</button>
          <button class="btn small" :disabled="running" @click="setMonthlySelection('capture')">仅普通捕获</button>
          <button class="btn small" :disabled="running" @click="setMonthlySelection('arena')">仅竞技场</button>
        </div>
      </div>

      <div class="monthly-activity-list">
        <div
          v-for="item in MONTHLY_ACTIVITY_OPTIONS"
          :key="item.key"
          class="daily-task-row monthly-activity-row"
          :class="{ selected: monthlyOptions[item.key] }"
        >
          <label class="daily-task-main">
            <input v-model="monthlyOptions[item.key]" type="checkbox" :disabled="running" />
            <span class="daily-task-copy">
              <span class="daily-task-title">
                {{ item.label }}
                <span class="pill" :class="item.key === 'normalCapture' ? 'ok' : 'warn'">
                  {{ item.key === 'normalCapture' ? '仅 type=1' : '慢慢打' }}
                </span>
              </span>
              <span class="daily-task-desc">{{ item.description }}</span>
            </span>
          </label>
          <div class="daily-task-progress monthly-progress">
            <span>当前进度</span>
            <strong>{{ monthlyProgressSummary(item) }}</strong>
            <div class="monthly-progress-track" aria-hidden="true">
              <i :style="{ width: `${monthlyPercent(item)}%` }"></i>
            </div>
          </div>
          <div class="daily-task-action">{{ monthlyActionText(item) }}</div>
        </div>
      </div>
    </section>

    <section v-if="isTaskSelected('challenges')" class="surface card challenge-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">每日挑战与限时活动</h2>
          <div class="muted">标准方案包含常用免费挑战，不包含两种咸将塔；执行时会读取实时进度。</div>
        </div>
        <div class="button-row">
          <button class="btn small" :disabled="running" @click="setAllChallengeOptions(true)">全选</button>
          <button class="btn small" :disabled="running" @click="setAllChallengeOptions(false)">全不选</button>
        </div>
      </div>

      <div class="benefit-claim-list challenge-action-list">
        <label v-for="item in CHALLENGE_ACTIONS" :key="item.key" class="benefit-claim-row" :class="{ selected: challengeOptions[item.key] }">
          <input v-model="challengeOptions[item.key]" type="checkbox" :disabled="running" />
          <span>
            <strong>{{ item.label }}</strong>
            <small>{{ challengeDescription(item.key) }}</small>
          </span>
        </label>
      </div>
    </section>

    <section v-if="isTaskSelected('blackmarket')" class="surface card black-market-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">黑市购买规则</h2>
          <div class="muted">规则会自动保存在本机。执行时按每个角色的实时折扣重新判断，已购买过的商品不会重复购买。</div>
        </div>
        <div class="button-row">
          <button class="btn small" :disabled="running" @click="resetBlackMarketConfig">恢复示例规则</button>
          <button class="btn small" :disabled="blackMarketLoading || running || !selected.length" @click="loadBlackMarketProgress">
            {{ blackMarketLoading ? '读取中…' : '读取当前黑市' }}
          </button>
        </div>
      </div>

      <div class="market-refresh-config">
        <label>
          <input v-model="blackMarketConfig.refreshAfterPurchase" type="checkbox" :disabled="running" />
          <span>购买成功后，使用游戏提供的免费刷新</span>
        </label>
        <div class="market-refresh-count">
          <label for="market-refresh-times">刷新次数</label>
          <input
            id="market-refresh-times"
            v-model.number="blackMarketConfig.refreshTimes"
            class="input"
            type="number"
            min="0"
            max="1"
            :disabled="running || !blackMarketConfig.refreshAfterPurchase"
          />
        </div>
      </div>

      <div class="daily-safety-note">
        黑市规则会真实消耗金币或金砖。标准方案启用青铜宝箱、低价黄金宝箱、铂金宝箱和 7 折黄金鱼竿；执行前请确认价格阈值。
      </div>

      <div class="market-rule-list">
        <div
          v-for="goods in BLACK_MARKET_GOODS"
          :key="goods.id"
          class="market-rule-row"
          :class="{ enabled: blackMarketConfig.rules[goods.id].enabled }"
        >
          <label class="market-goods-main">
            <input v-model="blackMarketConfig.rules[goods.id].enabled" type="checkbox" :disabled="running" />
            <span class="market-goods-copy">
              <strong>{{ goods.name }}<small>×{{ goods.amount }}</small></strong>
              <span>原价 {{ goods.basePrice }}</span>
            </span>
          </label>

          <div class="market-current-offer">
            <span>当前黑市</span>
            <strong>{{ blackMarketOfferSummary(goods) }}</strong>
          </div>

          <div class="market-rule-editor">
            <select v-model="blackMarketConfig.rules[goods.id].condition" class="select" :disabled="running || !blackMarketConfig.rules[goods.id].enabled">
              <option value="always">每次购买</option>
              <option value="price">价格低于</option>
              <option value="discount">折扣达到</option>
            </select>
            <div v-if="blackMarketConfig.rules[goods.id].condition === 'price'" class="market-threshold">
              <span>&lt;</span>
              <input v-model.number="blackMarketConfig.rules[goods.id].maxPrice" class="input" type="number" min="0" :disabled="running || !blackMarketConfig.rules[goods.id].enabled" />
            </div>
            <div v-else-if="blackMarketConfig.rules[goods.id].condition === 'discount'" class="market-threshold">
              <span>≤</span>
              <input v-model.number="blackMarketConfig.rules[goods.id].discountPercent" class="input" type="number" min="0" max="100" :disabled="running || !blackMarketConfig.rules[goods.id].enabled" />
              <span>%</span>
            </div>
            <div v-else class="market-threshold muted">不看价格</div>
          </div>

          <div class="market-decision" :class="{ buy: blackMarketDecision(goods) === '本次购买' }">
            <span>{{ describeBlackMarketRule(blackMarketConfig.rules[goods.id]) }}</span>
            <strong>{{ blackMarketDecision(goods) }}</strong>
          </div>
        </div>
      </div>
    </section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">执行结果</h2><button class="btn small" @click="results.splice(0)">清空</button></div>
      <div v-if="results.length" class="table-wrap">
        <table class="data-table">
          <thead><tr><th>角色</th><th>状态</th><th>结果</th></tr></thead>
          <tbody><tr v-for="row in results" :key="row.key"><td>{{ row.name }}</td><td><span class="pill" :class="{ ok: row.status === '成功', err: row.status === '失败', warn: row.status === '执行中' || row.status === '部分完成' }">{{ row.status }}</span></td><td>{{ row.detail }}</td></tr></tbody>
        </table>
      </div>
      <div v-else class="empty">还没有执行任务</div>
    </section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">运行日志</h2><button class="btn small" @click="logs = []">清空</button></div>
      <div class="log"><div v-if="!logs.length" class="muted">等待操作…</div><div v-for="(item, index) in logs" :key="index" class="log-line" :class="item.level">{{ item.message }}</div></div>
    </section>
  </div>
</template>
