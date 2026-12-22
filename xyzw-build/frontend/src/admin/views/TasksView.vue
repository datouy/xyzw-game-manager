<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RunHistoryList from '../components/RunHistoryList.vue';
import { useAccounts } from '../composables/useAccounts.js';
import { pageHref } from '../../lib/buildMode.js';
import { refreshAccountTokenFromBin, uidFromAccount } from '../../lib/tokens.js';
import { forceReleaseConnection, loadConnectionStatus } from '../lib/accountConnection.js';
import { backgroundScheduler } from '../lib/backgroundScheduler.js';
import { isAndroidBackgroundAvailable } from '../lib/nativeBackground.js';
import {
  loadAutomationSettings,
  saveAutomationSettings,
} from '../lib/automationSettings.js';
import {
  checkHangupSchedule,
  getHangupScheduleSnapshot,
  subscribeHangupSchedule,
} from '../lib/hangupScheduler.js';
import {
  checkActivityFreeSchedule,
  getActivityFreeScheduleSnapshot,
  subscribeActivityFreeSchedule,
} from '../lib/activityFreeScheduler.js';
import {
  checkLegacySchedule,
  getLegacyScheduleSnapshot,
  subscribeLegacySchedule,
} from '../lib/legacyScheduler.js';
import {
  checkSaltSchedule,
  getSaltScheduleSnapshot,
  subscribeSaltSchedule,
} from '../lib/saltScheduler.js';
import {
  DAILY_TASKS,
  BLACK_MARKET_GOODS,
  blackMarketRuleConfigured,
  BENEFIT_CLAIM_OPTIONS,
  CHALLENGE_ACTIONS,
  MONTHLY_ACTIVITY_OPTIONS,
  createDefaultBlackMarketConfig,
  completeStudyAnswerFeedback,
  getTaskDailyActionId,
  getTaskDailySkipReason,
  describeBlackMarketRule,
  evaluateBlackMarketRule,
  loadBlackMarketOffers,
  loadLegionPearlState,
  loadMonthlyActivity,
  loadStudyAnswerFeedback,
  loadWeeklyActivitySnapshot,
  normalizeBlackMarketConfig,
  normalizeArenaCount,
  removeStudyAnswerFeedback,
  runBlackMarketPlan,
  runBenefitClaims,
  runChallengeActions,
  runDailyPlan,
  runMonthlyActivityFill,
  runWeeklyFreeGoods,
  runWeeklyLegionPearl,
  TaskConnectionRecovery,
  isConnectionFailure,
  sleep,
  testAccount,
  withRole,
} from '../lib/game.js';
import {
  RUN_HISTORY_EVENT,
  clearRunHistory,
  loadRunHistory,
  recordRunHistory,
} from '../../shared/run-history.js';
import {
  EXECUTION_LOGS_EVENT,
  EXECUTION_LOGS_KEY,
  appendExecutionLog,
  clearExecutionLogs,
  loadExecutionLogs,
  taskCompletionMessage,
} from '../../shared/execution-logs.js';
import {
  ACTIVE_TASK_PLAN_STORAGE_KEY,
  ARENA_COUNT_STORAGE_KEY,
  BLACK_MARKET_STORAGE_KEY,
  DEFAULT_TASK_TYPES,
  LEGION_PEARL_SETTINGS_KEY,
  QUICK_ACTIVITY_GROUPS,
  STANDARD_PLAN_ID,
  STANDARD_PLAN_REVISION,
  STANDARD_PLAN_REVISION_KEY,
  TASK_BY_KEY,
  TASK_GROUPS,
  TASK_PLANS_STORAGE_KEY,
  TASK_PRESET_BY_KEY,
  TASK_PRESETS,
  TASK_SELECTION_STORAGE_KEY,
  TASK_TYPES,
  WEEKLY_TASK_GROUP,
  migrateTaskSelectionDefaults,
} from '../../shared/task-catalog.js';
import {
  loadSharedAccountSelection,
  saveSharedAccountSelection,
} from '../../shared/account-selection.js';

const route = useRoute();
const router = useRouter();
const {
  accounts,
  add: addAccount,
  refresh: refreshAccounts,
} = useAccounts();
const BACKGROUND_AUTOMATIC_TASKS = new Set(['battle-pass', 'weekly-free-goods']);
const READ_ONLY_TASKS = new Set();
const allowedTasks = TASK_TYPES.map((item) => item.key);
const TASK_FILTERS = Object.freeze([
  { key: 'all', label: '全部' },
  { key: 'free', label: '免费福利' },
  { key: 'cost', label: '挑战与消耗' },
  { key: 'auto', label: '可后台' },
  { key: 'long', label: '长任务' },
]);
const DAILY_TASK_BY_ID = new Map(DAILY_TASKS.map((item) => [item.id, item]));
const EMPTY_TASK_COMPLETION = Object.freeze({
  checked: 0,
  completed: 0,
  total: 0,
  anyComplete: false,
  allComplete: false,
  partial: false,
  label: '',
});
const MAX_CONNECTION_SESSIONS = 24;
const requestedTask = String(route.query.task || '').replaceAll('_', '-');
const requestedTasks = requestedTask === 'towers' ? ['normal-tower', 'evo-tower', 'evo-tower-keys'] : [requestedTask];
const requestedPreset = String(route.query.preset || '');
const requestedRunGroup = String(route.query.group || '');
const shouldAutoRunRequestedGroup = route.query.execute === '1'
  && QUICK_ACTIVITY_GROUPS.some((group) => group.key === requestedRunGroup);
const requestedPresetDefinition = TASK_PRESET_BY_KEY.get(requestedPreset) || null;
const hasRequestedTask = Boolean(requestedTask) && requestedTasks.every((key) => allowedTasks.includes(key));
const hasTaskQuery = hasRequestedTask || Boolean(requestedPresetDefinition);
const requestedTaskSelection = requestedPresetDefinition
  ? [...requestedPresetDefinition.tasks]
  : requestedTasks;
const MOBILE_TABS = [
  { key: 'daily', label: '日常任务', icon: '今' },
  { key: 'club', label: '俱乐部', icon: '俱' },
  { key: 'activity', label: '活动助手', icon: '活' },
  { key: 'tools', label: '工具', icon: '工' },
];
const MOBILE_DAILY_GROUPS = TASK_GROUPS.filter((group) => group.key === 'daily');
const MOBILE_ACTIVITY_GROUP_KEYS = new Set(['weekly', 'monthly', 'normal-tower', 'evo-tower', 'shop']);
const MOBILE_ACTIVITY_GROUPS = TASK_GROUPS.filter((group) => MOBILE_ACTIVITY_GROUP_KEYS.has(group.key));
const MOBILE_CLUB_TASKS = TASK_TYPES.filter((item) => ['legion-sign-in', 'legion-boss'].includes(item.key));
const MOBILE_ACTIVITY_TASKS = MOBILE_ACTIVITY_GROUPS.flatMap((group) => group.items);
const MOBILE_ACTIVITY_TASK_KEYS = new Set(MOBILE_ACTIVITY_TASKS.map((item) => item.key));
const mobileTaskTab = ref(
  route.query.panel === 'history'
    ? 'tools'
    : route.hash === '#automation'
    ? 'tools'
    : ['weekly', 'tower', 'monthly'].includes(requestedPreset)
      ? 'activity'
    : requestedTask === 'towers' || MOBILE_ACTIVITY_TASK_KEYS.has(requestedTask)
      ? 'activity'
      : ['legion-sign-in', 'legion-boss'].includes(requestedTask)
        ? 'club'
        : 'daily',
);
const selectedAccountKeys = loadSharedAccountSelection();
const accountSelectionTouched = ref(selectedAccountKeys !== null);
const selected = ref(
  selectedAccountKeys == null
    ? accounts.value.map((account) => accountKey(account))
    : accounts.value.filter((account) => selectedAccountKeys.includes(accountKey(account))).map(accountKey),
);
const running = ref(false);
const hasCurrentStandardRevision = localStorage.getItem(STANDARD_PLAN_REVISION_KEY) === STANDARD_PLAN_REVISION;
const storedTaskSelection = hasTaskQuery || !hasCurrentStandardRevision ? null : loadTaskSelection();
const selectedTaskTypes = ref(hasTaskQuery ? requestedTaskSelection : (storedTaskSelection ?? [...DEFAULT_TASK_TYPES]));
const results = reactive([]);
const executionLogs = ref(loadExecutionLogs());
const logs = computed(() => [...executionLogs.value].reverse());
const taskSearch = ref('');
const taskFilter = ref('all');
const dailyMode = ref('fill');
const dailyCounts = reactive(Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1])));
const arenaCount = ref(loadArenaCount());
const dailySnapshots = reactive({});
const dailyLoading = ref(false);
const dailyMakeupSelections = reactive({});
const dailyMakeupRunning = ref(false);
let dailyStatusTimer = null;
const blackMarketConfig = reactive(loadBlackMarketConfig());
const legionPearlBuy = ref(localStorage.getItem(LEGION_PEARL_SETTINGS_KEY) === '1');
const blackMarketSnapshots = reactive({});
const blackMarketLoading = ref(false);
const monthlySnapshots = reactive({});
const monthlyLoading = ref(false);
const monthlyProgressMarks = new Map();
const weeklySnapshots = reactive({});
const weeklyLoading = ref(false);
const savedTaskPlans = ref(loadTaskPlans());
const runHistory = ref(loadRunHistory({ limit: 20 }));
const rememberedPlanId = localStorage.getItem(ACTIVE_TASK_PLAN_STORAGE_KEY) || '';
const activePlanId = ref(
  !hasTaskQuery
  && hasCurrentStandardRevision
  && savedTaskPlans.value.some((plan) => plan.id === rememberedPlanId)
    ? rememberedPlanId
    : STANDARD_PLAN_ID,
);
if (!hasTaskQuery && !hasCurrentStandardRevision) {
  localStorage.removeItem(ACTIVE_TASK_PLAN_STORAGE_KEY);
  localStorage.removeItem(TASK_SELECTION_STORAGE_KEY);
  localStorage.setItem(STANDARD_PLAN_REVISION_KEY, STANDARD_PLAN_REVISION);
}
const planFeedback = ref('');
const showPlanNameInput = ref(false);
const newPlanName = ref('');
const deletePlanArmed = ref(false);
const automationSettings = reactive(loadAutomationSettings());
const hangupSchedule = ref(getHangupScheduleSnapshot());
const saltSchedule = ref(getSaltScheduleSnapshot());
const legacySchedule = ref(getLegacyScheduleSnapshot());
const activityFreeSchedule = ref(getActivityFreeScheduleSnapshot());
const automationChecking = reactive({ hangup: false, salt: false, legacy: false, activityFree: false });
const androidBackground = isAndroidBackgroundAvailable();
const backgroundService = ref(backgroundScheduler.service);
const pendingBackgroundCommands = ref([]);
const connectionStatuses = reactive({});
const connectionBusy = reactive({});
const connectionRefreshing = ref(false);
const tokenRegeneratingAll = ref(false);
const tokenRegeneratingAccount = ref('');
const importHref = pageHref('/bin-login.html');
const taskPaused = ref(false);
const taskStopRequested = ref(false);
const studyAnswerFeedback = ref([]);
const studyFeedbackAnswers = reactive({});
const studyFeedbackMessage = ref('');
let taskRunControl = null;
const activeRunTaskKeys = ref([]);
const activeRunGroup = ref('');
let unsubscribeHangupSchedule = null;
let unsubscribeSaltSchedule = null;
let unsubscribeLegacySchedule = null;
let unsubscribeActivityFreeSchedule = null;
let unsubscribeBackgroundService = null;
let unsubscribeBackgroundCommands = null;
let unsubscribeBackgroundResults = null;
let connectionTimer = null;

const selectedAccounts = computed(() => {
  return accounts.value.filter((account) => selected.value.includes(accountKey(account)));
});

const selectedWechatGroups = computed(() => groupAccountsByWechat(selectedAccounts.value));
const selectedWechatCount = computed(() => selectedWechatGroups.value.length);
const selectedUnknownWechatCount = computed(() => (
  selectedAccounts.value.filter((account) => !uidFromAccount(account)).length
));

const enabledBlackMarketRuleCount = computed(() => {
  return Object.keys(blackMarketConfig.rules).filter((id) => blackMarketRuleConfigured(blackMarketConfig.rules[id])).length;
});

const selectedDailyTasks = computed(() => TASK_TYPES
  .filter((item) => item.kind === 'daily' && isTaskSelected(item.key))
  .map((item) => ({ ...item, daily: DAILY_TASK_BY_ID.get(item.action) })));

const selectedMonthlyTasks = computed(() => TASK_TYPES.filter(
  (item) => item.kind === 'monthly' && isTaskSelected(item.key),
));

const selectedWeeklyTasks = computed(() => TASK_TYPES.filter(
  (item) => item.group === 'weekly' && isTaskSelected(item.key),
));

const dailyStatusAccounts = computed(() => selectedAccounts.value.map((account) => {
  const snapshot = dailySnapshots[accountKey(account)];
  const complete = snapshot?.complete || {};
  const ids = new Set(DAILY_TASKS.map((task) => task.id));
  if (snapshot) {
    for (const id of Object.keys(complete).map(Number)) {
      if (Number.isFinite(id) && id > 0) ids.add(id);
    }
  }
  const tasks = [...ids].sort((left, right) => left - right).map((id) => {
    const definition = DAILY_TASK_BY_ID.get(id);
    const raw = complete[id] ?? complete[String(id)];
    const numeric = Number(raw);
    const target = Number(definition?.target || 1);
    const finished = raw === -1 || raw === '-1' || (definition && Number.isFinite(numeric) && numeric >= target);
    const current = finished
      ? target
      : Number.isFinite(numeric)
        ? Math.max(0, Math.min(target, numeric))
        : 0;
    const executable = Boolean(definition?.executable);
    const blackMarketBlocked = id === 12 && enabledBlackMarketRuleCount.value <= 0;
    const fillable = Boolean(snapshot && !snapshot.error && !finished && executable && !blackMarketBlocked);
    const costly = fillable && (
      ['3', '7', '12', '13'].includes(String(id))
      || (id === 4 && current >= 1)
    );
    let badgeText = '';
    let badgeTone = '';
    if (snapshot && !finished) {
      if (!definition) {
        badgeText = '暂不支持';
      } else if (!executable) {
        badgeText = '自动完成';
      } else if (blackMarketBlocked) {
        badgeText = '需配置规则';
        badgeTone = 'blocked';
      } else if (costly) {
        badgeText = '消耗';
        badgeTone = 'warn';
      }
    }
    let fillHint = '';
    if (!snapshot) {
      fillHint = '尚未读取任务状态';
    } else if (finished) {
      fillHint = '已完成，无需补全';
    } else if (!definition) {
      fillHint = '未知任务暂不支持自动补全';
    } else if (!executable) {
      fillHint = definition.automatic ? '连接角色后由游戏自动完成' : '当前任务暂不支持自动补全';
    } else if (blackMarketBlocked) {
      fillHint = '请先在黑市购买区启用至少一条购买规则';
    } else {
      const costHint = costly
        ? (id === 4 ? '本次会消耗招募令' : id === 7 ? '默认开启 10 个宝箱，会消耗宝箱' : `注意：${definition.cost}`)
        : '不会额外消耗资源';
      fillHint = `可补全：${definition.description} ${costHint}`;
    }
    return {
      id,
      label: definition?.label || `每日任务 #${id}`,
      complete: Boolean(snapshot && finished),
      statusText: !snapshot
        ? '等待检测'
        : finished
          ? '已完成'
          : definition
            ? `${current}/${target} ${definition.unit || ''}`.trim()
            : raw == null
              ? '未返回进度'
              : `进度 ${raw}`,
      fillable,
      costly,
      badgeText,
      badgeTone,
      fillHint,
    };
  });
  return {
    key: accountKey(account),
    name: account.name || '未命名角色',
    snapshot,
    tasks,
    completedCount: tasks.filter((task) => task.complete).length,
    totalCount: tasks.length,
    error: snapshot?.error || '',
  };
}));

const dailyStatusLoadedCount = computed(() => dailyStatusAccounts.value.filter((item) => item.snapshot).length);

const dailyStatusLatestAt = computed(() => {
  const timestamps = dailyStatusAccounts.value
    .map((item) => Date.parse(item.snapshot?.loadedAt || ''))
    .filter(Number.isFinite);
  return timestamps.length ? Math.max(...timestamps) : 0;
});

const taskCompletionStates = computed(() => {
  const states = {};
  const total = selectedAccounts.value.length;
  for (const definition of TASK_TYPES) {
    const dailyTaskId = getTaskDailyActionId(definition.key);
    if (!dailyTaskId) continue;
    let checked = 0;
    let completed = 0;
    for (const status of dailyStatusAccounts.value) {
      if (!status.snapshot || status.error) continue;
      checked += 1;
      const skipReason = getTaskDailySkipReason(
        { dailyTask: { complete: status.snapshot.complete || {} } },
        definition.key,
        { arenaCount: arenaCount.value },
      );
      if (skipReason) completed += 1;
    }
    states[definition.key] = {
      checked,
      completed,
      total,
      anyComplete: completed > 0,
      allComplete: total > 0 && checked === total && completed === total,
      partial: completed > 0 && completed < total,
      label: total > 0 && checked === total && completed === total
        ? '今日已完成 · 自动跳过'
        : completed > 0
          ? `${completed}/${total} 个角色已完成`
          : '',
    };
  }
  return states;
});

function taskCompletionState(definition) {
  return taskCompletionStates.value[definition?.key] || EMPTY_TASK_COMPLETION;
}

const selectedDailyMakeupEntries = computed(() => dailyStatusAccounts.value
  .map((status) => {
    const tasks = status.tasks.filter((task) => (
      task.fillable
      && !task.complete
      && isDailyMakeupSelected(status.key, task.id)
    ));
    return {
      key: status.key,
      name: status.name,
      tasks,
      taskIds: tasks.map((task) => task.id),
    };
  })
  .filter((entry) => entry.taskIds.length));

const selectedDailyMakeupCount = computed(() => (
  selectedDailyMakeupEntries.value.reduce((total, entry) => total + entry.taskIds.length, 0)
));

const selectedDailyMakeupAccountCount = computed(() => selectedDailyMakeupEntries.value.length);

const selectedDailyMakeupUniqueTaskCount = computed(() => (
  new Set(selectedDailyMakeupEntries.value.flatMap((entry) => entry.taskIds)).size
));

const selectedDailyMakeupCostCount = computed(() => (
  selectedDailyMakeupEntries.value.reduce((total, entry) => (
    total + entry.tasks.filter((task) => task.costly).length
  ), 0)
));

const fillableDailyMakeupCount = computed(() => dailyStatusAccounts.value.reduce((total, status) => (
  total + status.tasks.filter((task) => task.fillable && !task.complete).length
), 0));

const dailyMakeupSummaryTitle = computed(() => {
  if (dailyMakeupRunning.value) return '正在补全已勾选的未完成项…';
  if (selectedDailyMakeupCount.value) {
    return `已勾选 ${selectedDailyMakeupCount.value} 项 · ${selectedDailyMakeupAccountCount.value} 个角色`;
  }
  if (fillableDailyMakeupCount.value) return `检测到 ${fillableDailyMakeupCount.value} 项可补全的未完成任务`;
  if (dailyStatusLoadedCount.value) return '当前没有可勾选的未完成任务';
  return '等待检测任务状态';
});

const dailyMakeupSummaryDetail = computed(() => {
  if (dailyMakeupRunning.value) {
    return '只执行已勾选且尚未完成的项目，完成后会自动刷新任务进度。';
  }
  if (selectedDailyMakeupCount.value) {
    if (selectedDailyMakeupCostCount.value) {
      return `仅执行已勾选项目，其中 ${selectedDailyMakeupCostCount.value} 项会消耗资源，请核对后补全，完成后会检查任务奖励。`;
    }
    return '仅执行已勾选且未完成的项目，不会改动其他任务；完成后会刷新进度并检查任务奖励。';
  }
  if (fillableDailyMakeupCount.value) {
    return '只可勾选未完成且支持自动补全的项目；带“消耗”标记的任务会真实扣除对应资源。';
  }
  if (dailyStatusLoadedCount.value) {
    return '自动完成的任务无需勾选；暂不支持的项目会显示对应提示。';
  }
  return '点击“立即检测”读取角色当前进度，再勾选未完成任务进行补全。';
});

const canRun = computed(() => {
  if (!selected.value.length || !selectedTaskTypes.value.length || running.value) return false;
  return true;
});

const canPauseLongTask = computed(() => (
  running.value
  && !dailyMakeupRunning.value
  && (activeRunTaskKeys.value.length ? activeRunTaskKeys.value : selectedTaskTypes.value)
    .some((key) => ['normal-tower', 'evo-tower', 'monthly-arena', 'monthly-capture'].includes(key))
));

const blockingReasons = computed(() => {
  const reasons = [];
  if (!selected.value.length) reasons.push('请选择至少一个角色');
  if (!selectedTaskTypes.value.length) reasons.push('请至少勾选一个具体任务');
  if (isTaskSelected('blackmarket') && !enabledBlackMarketRuleCount.value) reasons.push('黑市自助购买：请在下方启用至少一条购买规则');
  return reasons;
});

const selectedTaskLabels = computed(() => {
  return TASK_TYPES.filter((item) => selectedTaskTypes.value.includes(item.key)).map((item) => item.label);
});

const quickActivityCards = computed(() => QUICK_ACTIVITY_GROUPS.map((group) => {
  const items = TASK_TYPES.filter((item) => item.group === group.key);
  const selectedKeys = items
    .filter((item) => selectedTaskTypes.value.includes(item.key))
    .map((item) => item.key);
  return {
    ...group,
    selectedKeys,
    totalCount: items.length,
  };
}));

function taskSkipStatsFor(taskKeys) {
  const selectedKeys = new Set(taskKeys);
  let skippedAssignments = 0;
  const fullyCompleted = [];
  const partiallyCompleted = [];
  for (const definition of TASK_TYPES) {
    if (!selectedKeys.has(definition.key)) continue;
    const state = taskCompletionState(definition);
    if (!state.anyComplete) continue;
    skippedAssignments += state.completed;
    if (state.allComplete) fullyCompleted.push(definition.label);
    else if (state.partial) partiallyCompleted.push(definition.label);
  }
  return {
    skippedAssignments,
    fullyCompletedLabels: fullyCompleted,
    partiallyCompletedLabels: partiallyCompleted,
    fullyCompletedTaskCount: fullyCompleted.length,
    effectiveTaskTypeCount: Math.max(0, selectedKeys.size - fullyCompleted.length),
  };
}

const selectedTaskSkipStats = computed(() => taskSkipStatsFor(selectedTaskTypes.value));

const runButtonLabel = computed(() => {
  if (dailyMakeupRunning.value) return '正在补全已勾选的每日任务…';
  if (running.value) return '执行中…';
  if (!selected.value.length || !selectedTaskTypes.value.length) return '请先选择角色和任务';
  const skipped = selectedTaskSkipStats.value.skippedAssignments;
  if (skipped) return `执行全部已勾选（${selectedTaskTypes.value.length} 项 · 预计跳过 ${skipped}）`;
  return `执行全部已勾选（${selectedTaskTypes.value.length} 项）`;
});

const mobileRunSummary = computed(() => {
  const skipped = selectedTaskSkipStats.value.skippedAssignments;
  if (skipped) return `${selected.value.length} 个角色 · 跳过 ${skipped} 项已完成`;
  return `${selected.value.length} 个角色 · ${selectedTaskTypes.value.length} 项任务`;
});

const activePresetKey = computed(() => {
  const current = new Set(selectedTaskTypes.value);
  return TASK_PRESETS.find((preset) => preset.tasks.length === current.size && preset.tasks.every((key) => current.has(key)))?.key || '';
});

const filteredTaskGroups = computed(() => {
  const keyword = taskSearch.value.trim().toLowerCase();
  return TASK_GROUPS
    .map((group) => ({
      ...group,
      items: group.items.filter((definition) => taskMatchesFilter(definition, keyword)),
    }))
    .filter((group) => group.items.length);
});

const filteredTaskCount = computed(() => filteredTaskGroups.value.reduce((total, group) => total + group.items.length, 0));

const automationGroups = computed(() => [
  {
    kind: 'hangup',
    title: '领挂机奖励 + 好友加钟',
    shortLabel: '挂机奖励与好友加钟',
    actionLabel: '立即领取并加钟',
    runningLabel: '领取中…',
    enabled: automationSettings.hangupEnabled,
    schedule: hangupSchedule.value,
    description: `每 ${automationSettings.hangupIntervalHours} 小时领取挂机收益，并补足最多 4 位好友加钟。`,
  },
  {
    kind: 'salt',
    title: '重启盐罐（重置 8 小时）',
    shortLabel: '盐罐重启',
    actionLabel: automationSettings.saltOnlyRenew ? '立即重启' : '重启并领罐',
    runningLabel: '重启中…',
    enabled: automationSettings.saltEnabled,
    schedule: saltSchedule.value,
    description: `每 ${automationSettings.saltCheckIntervalMinutes} 分钟重启一次，把盐罐计时重置为 8 小时；当前${automationSettings.saltOnlyRenew ? '不领取罐子' : '会在重启后领取可用罐子'}。`,
  },
  {
    kind: 'legacy',
    title: '领功法探索奖励',
    shortLabel: '功法探索奖励',
    actionLabel: '立即领取',
    runningLabel: '领取中…',
    enabled: automationSettings.legacyEnabled,
    schedule: legacySchedule.value,
    description: `每 ${automationSettings.legacyIntervalHours} 小时领取一次；奖励领取后自动重新开始下一轮功法探索。`,
  },
  {
    kind: 'activityFree',
    title: '免费活动物品与通行证',
    shortLabel: '免费活动物品',
    actionLabel: '立即领取免费活动',
    runningLabel: '领取中…',
    enabled: automationSettings.activityFreeEnabled,
    schedule: activityFreeSchedule.value,
    description: `每 ${automationSettings.activityFreeIntervalHours} 小时只领取价格严格为 0 的活动物品和免费通行证奖励；未知价格不执行。`,
  },
]);

const backgroundServicePhase = computed(() => {
  if (!androidBackground) return backgroundService.value ? 'ready' : 'unavailable';
  return backgroundService.value?.phase || 'unavailable';
});

const backgroundServiceLabel = computed(() => ({
  ready: '后台服务已就绪',
  starting: '后台服务启动中',
  stopped: '后台服务已启用但未运行',
  disabled: '后台服务未启用',
  error: '后台服务状态异常',
  unavailable: '后台服务未运行',
}[backgroundServicePhase.value] || '后台服务未运行'));

const backgroundServiceDetail = computed(() => {
  const value = backgroundService.value || {};
  if (backgroundServicePhase.value === 'error') {
    return value.stateError || value.error || value.lastError || '请到功能中心查看后台状态';
  }
  if (backgroundServicePhase.value === 'starting') return '等待前台服务和独立调度页面就绪';
  if (backgroundServicePhase.value === 'stopped') return '可在功能中心重新启动后台服务';
  if (backgroundServicePhase.value === 'disabled') return '自动任务不会运行，页面也不会退回浏览器定时器';
  if (backgroundServicePhase.value === 'ready') {
    return pendingBackgroundCommands.value.length
      ? `${pendingBackgroundCommands.value.length} 个命令已提交，等待后台结果`
      : '自动任务由独立后台服务执行';
  }
  return '自动任务不会运行，页面也不会退回浏览器定时器';
});

const canRunBackground = computed(() => backgroundServicePhase.value === 'ready');

function isTaskSelected(key) {
  return selectedTaskTypes.value.includes(key);
}

function disableActivityFreeAutomation() {
  if (!automationSettings.activityFreeEnabled) return;
  automationSettings.activityFreeEnabled = false;
  persistAutomationSettings();
}

function setTaskSelected(key, selected) {
  if (!allowedTasks.includes(key)) return;
  const next = new Set(selectedTaskTypes.value);
  if (selected) next.add(key);
  else next.delete(key);
  selectedTaskTypes.value = allowedTasks.filter((taskKey) => next.has(taskKey));
  if (!selected && key === 'weekly-free-goods') disableActivityFreeAutomation();
}

function taskMatchesFilter(definition, keyword) {
  if (keyword) {
    const haystack = `${definition.label} ${definition.description} ${definition.cost}`.toLowerCase();
    if (!haystack.includes(keyword)) return false;
  }
  const freeCost = String(definition.cost || '').includes('免费');
  if (taskFilter.value === 'free') return freeCost && !READ_ONLY_TASKS.has(definition.key);
  if (taskFilter.value === 'cost') return !freeCost && !READ_ONLY_TASKS.has(definition.key);
  if (taskFilter.value === 'auto') return BACKGROUND_AUTOMATIC_TASKS.has(definition.key);
  if (taskFilter.value === 'long') {
    return ['normal-tower', 'evo-tower', 'monthly-arena', 'monthly-capture', 'blackmarket'].includes(definition.key);
  }
  return true;
}

function applyTaskPreset(presetOrKey, { announce = true } = {}) {
  const preset = typeof presetOrKey === 'string' ? TASK_PRESET_BY_KEY.get(presetOrKey) : presetOrKey;
  if (!preset || running.value) return;
  const selectedSet = new Set(preset.tasks);
  selectedTaskTypes.value = allowedTasks.filter((key) => selectedSet.has(key));
  if (!selectedSet.has('weekly-free-goods')) disableActivityFreeAutomation();
  taskSearch.value = '';
  taskFilter.value = 'all';
  if (preset.key === 'standard') mobileTaskTab.value = 'daily';
  else if (['weekly', 'tower', 'monthly'].includes(preset.key)) mobileTaskTab.value = 'activity';
  if (announce) log('info', `已切换为“${preset.label}”组合，共 ${preset.tasks.length} 项任务，请核对后执行`);
}

function resetTaskFilters() {
  taskSearch.value = '';
  taskFilter.value = 'all';
}

function scrollToRequestedSection() {
  if (route.query.panel !== 'history') return;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      const target = [...document.querySelectorAll('.run-history-section')]
        .find((element) => element.getClientRects().length > 0);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

function refreshRunHistory() {
  runHistory.value = loadRunHistory({ limit: 20 });
}

function clearHistory() {
  clearRunHistory();
  refreshRunHistory();
  log('info', '本机执行记录已清空');
}

function selectedTaskCount(items) {
  return items.filter((item) => isTaskSelected(item.key)).length;
}

function selectDefaultTasks() {
  selectedTaskTypes.value = [...DEFAULT_TASK_TYPES];
}

function selectAllTasks() {
  selectedTaskTypes.value = [...allowedTasks];
}

function setTaskGroupSelection(group, selected) {
  const groupKeys = new Set(group.items.map((item) => item.key));
  const otherKeys = selectedTaskTypes.value.filter((key) => !groupKeys.has(key));
  selectedTaskTypes.value = selected
    ? [...otherKeys, ...groupKeys]
    : otherKeys;
  if (!selected && group.key === 'weekly') disableActivityFreeAutomation();
}

function clearTaskSelection() {
  selectedTaskTypes.value = [];
  disableActivityFreeAutomation();
}

const blackMarketGoods = computed(() => {
  const goodsById = new Map();
  for (const goods of BLACK_MARKET_GOODS) goodsById.set(goods.id, goods);
  for (const goods of Object.values(blackMarketConfig.catalog || {})) goodsById.set(Number(goods.id), goods);
  for (const snapshot of Object.values(blackMarketSnapshots)) {
    for (const offer of snapshot?.offers || []) {
      if (!goodsById.has(Number(offer.id))) goodsById.set(Number(offer.id), offer);
    }
  }
  return [...goodsById.values()].sort((left, right) => Number(left.id) - Number(right.id));
});

const blackMarketConfiguredCount = computed(() => enabledBlackMarketRuleCount.value);
const blackMarketMustBuyCount = computed(() => Object.values(blackMarketConfig.rules || {}).filter((rule) => rule?.mustBuy).length);
const blackMarketDiscountCount = computed(() => Object.values(blackMarketConfig.rules || {}).filter((rule) => Number(rule?.discountFold) > 0).length);
const blackMarketPriceCount = computed(() => Object.values(blackMarketConfig.rules || {}).filter((rule) => Number(rule?.maxPrice) > 0).length);

function loadBlackMarketConfig() {
  try {
    const stored = JSON.parse(localStorage.getItem(BLACK_MARKET_STORAGE_KEY) || 'null');
    const normalized = normalizeBlackMarketConfig(stored || createDefaultBlackMarketConfig());
    localStorage.setItem(BLACK_MARKET_STORAGE_KEY, JSON.stringify(normalized));
    return normalized;
  } catch {
    return createDefaultBlackMarketConfig();
  }
}

watch(blackMarketConfig, (value) => {
  localStorage.setItem(BLACK_MARKET_STORAGE_KEY, JSON.stringify(value));
}, { deep: true });

watch(legionPearlBuy, (value) => {
  localStorage.setItem(LEGION_PEARL_SETTINGS_KEY, value ? '1' : '0');
  if (value && !selectedTaskTypes.value.includes('legion-pearl')) {
    setTaskSelected('legion-pearl', true);
  }
});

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

function loadTaskSelection() {
  try {
    const stored = JSON.parse(localStorage.getItem(TASK_SELECTION_STORAGE_KEY) || 'null');
    if (!Array.isArray(stored)) return null;
    const validTasks = new Set(allowedTasks);
    const list = [...new Set(stored.filter((key) => validTasks.has(key)))];
    const migrated = migrateTaskSelectionDefaults(list);
    if (migrated.changed) localStorage.setItem(TASK_SELECTION_STORAGE_KEY, JSON.stringify(migrated.selection));
    return migrated.selection;
  } catch {
    return null;
  }
}

function loadArenaCount() {
  return normalizeArenaCount(localStorage.getItem(ARENA_COUNT_STORAGE_KEY), 3);
}

function createStandardTaskPlan() {
  return {
    id: STANDARD_PLAN_ID,
    name: '标准任务清单',
    selectedTaskTypes: [...DEFAULT_TASK_TYPES],
    dailyMode: 'fill',
    dailyCounts: Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1])),
    arenaCount: 3,
    blackMarketConfig: createDefaultBlackMarketConfig(),
  };
}

function snapshotTaskPlan(name, id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`) {
  return {
    id,
    name,
    selectedTaskTypes: [...selectedTaskTypes.value],
    dailyMode: dailyMode.value,
    dailyCounts: { ...dailyCounts },
    arenaCount: normalizeArenaCount(arenaCount.value, 3),
    blackMarketConfig: cloneJson(blackMarketConfig),
    savedAt: new Date().toISOString(),
  };
}

function applyTaskPlan(plan) {
  const source = plan || createStandardTaskPlan();
  const validTaskTypes = new Set(allowedTasks);
  const taskTypes = Array.isArray(source.selectedTaskTypes)
    ? [...new Set(source.selectedTaskTypes.filter((key) => validTaskTypes.has(key)))]
    : DEFAULT_TASK_TYPES;

  selectedTaskTypes.value = taskTypes;
  dailyMode.value = source.dailyMode === 'custom' ? 'custom' : 'fill';
  arenaCount.value = normalizeArenaCount(source.arenaCount, 3);
  for (const task of DAILY_TASKS) {
    const count = Math.floor(Number(source.dailyCounts?.[task.id] ?? task.defaultQuantity ?? 1));
    const maximum = Math.max(1, Number(task.maxQuantity || 99));
    dailyCounts[task.id] = Number.isFinite(count)
      ? Math.min(maximum, Math.max(1, count))
      : task.defaultQuantity || 1;
  }
  Object.assign(blackMarketConfig, normalizeBlackMarketConfig(source.blackMarketConfig || createDefaultBlackMarketConfig()));
  planFeedback.value = `已应用方案：${source.name || '标准任务清单'}`;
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
  planFeedback.value = '已恢复标准任务清单';
}

watch(savedTaskPlans, (value) => {
  localStorage.setItem(TASK_PLANS_STORAGE_KEY, JSON.stringify(value));
}, { deep: true });

watch(activePlanId, (value) => {
  deletePlanArmed.value = false;
  if (value) localStorage.setItem(ACTIVE_TASK_PLAN_STORAGE_KEY, value);
  else localStorage.removeItem(ACTIVE_TASK_PLAN_STORAGE_KEY);
});

watch(arenaCount, (value) => {
  const normalized = normalizeArenaCount(value, 3);
  if (normalized !== value) arenaCount.value = normalized;
  localStorage.setItem(ARENA_COUNT_STORAGE_KEY, String(normalized));
});

const initialSavedPlan = savedTaskPlans.value.find((plan) => plan.id === activePlanId.value);
if (!hasTaskQuery && storedTaskSelection == null && initialSavedPlan) applyTaskPlan(initialSavedPlan);
if (!hasTaskQuery) {
  const migrated = migrateTaskSelectionDefaults(selectedTaskTypes.value);
  if (migrated.changed) selectedTaskTypes.value = migrated.selection;
}

watch(selectedTaskTypes, (value) => {
  const validTasks = new Set(allowedTasks);
  localStorage.setItem(TASK_SELECTION_STORAGE_KEY, JSON.stringify(value.filter((key) => validTasks.has(key))));
}, { deep: true });

watch(selected, () => {
  scheduleDailyProgressRefresh();
}, { deep: true });

watch(accounts, (list) => {
  if (!list.length) return;
  const available = new Set(list.map((account) => accountKey(account)));
  if (!accountSelectionTouched.value) {
    const next = [...available];
    if (next.length !== selected.value.length || next.some((key) => !selected.value.includes(key))) {
      selected.value = next;
    }
    return;
  }
  const next = selected.value.filter((key) => available.has(key));
  if (next.length !== selected.value.length) {
    selected.value = next;
    saveSharedAccountSelection(next);
  }
}, { immediate: true });

function accountKey(account) {
  return account.id || account.name;
}

function groupAccountsByWechat(items) {
  const groups = new Map();
  for (const account of items) {
    const uid = uidFromAccount(account);
    // Unknown UIDs are kept together so the scheduler never risks two roles
    // from the same WeChat running at the same time.
    const key = uid ? `uid:${uid}` : 'uid:unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return [...groups.values()];
}

function connectionState(account) {
  return connectionStatuses[accountKey(account)] || {
    loading: false,
    locked: false,
    holder: null,
    error: '',
  };
}

function connectionStatusLabel(account) {
  const state = connectionState(account);
  if (state.loading) return '检测中';
  if (state.error) return '状态未知';
  return state.locked ? '连接占用' : '连接空闲';
}

function connectionStatusClass(account) {
  const state = connectionState(account);
  if (state.error) return 'err';
  return state.locked ? 'warn' : 'ok';
}

function connectionHolderText(account) {
  const holder = connectionState(account).holder;
  if (!holder) return '';
  const expiresAt = holder.expiresAt
    ? new Date(holder.expiresAt).toLocaleTimeString('zh-CN', { hour12: false })
    : '';
  return `${holder.source || '其他连接'}占用${expiresAt ? `，最晚 ${expiresAt} 释放` : ''}`;
}

async function refreshConnectionStatus(account, quiet = true) {
  const key = accountKey(account);
  const previous = connectionStatuses[key] || {};
  if (!quiet) connectionStatuses[key] = { ...previous, loading: true, error: '' };
  try {
    const status = await loadConnectionStatus(account);
    connectionStatuses[key] = { ...status, loading: false, error: '', checkedAt: Date.now() };
  } catch (error) {
    connectionStatuses[key] = { ...previous, loading: false, error: error.message };
  }
}

async function refreshConnectionStatuses({ quiet = true } = {}) {
  if (connectionRefreshing.value) return;
  connectionRefreshing.value = true;
  try {
    await Promise.all(accounts.value.map((account) => refreshConnectionStatus(account, quiet)));
  } finally {
    connectionRefreshing.value = false;
  }
}

async function regenerateAllTokens() {
  if (tokenRegeneratingAll.value || running.value || !accounts.value.length) return;
  tokenRegeneratingAll.value = true;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  log('info', `开始为 ${accounts.value.length} 个角色重新生成 Token`);
  try {
    for (const [index, account] of accounts.value.entries()) {
      const key = accountKey(account);
      if (connectionBusy[key]) {
        skipped += 1;
        continue;
      }
      tokenRegeneratingAccount.value = `${index + 1}/${accounts.value.length} · ${account.name || key}`;
      connectionBusy[key] = true;
      try {
        const refreshed = await refreshAccountTokenFromBin(account, { forceRefresh: true, manual: true });
        succeeded += 1;
        log('ok', `${refreshed.account.name || account.name || key}：Token 已重新生成并验证成功`);
      } catch (error) {
        failed += 1;
        log('err', `${account.name || key}：Token 重新生成失败：${error.message}`);
      } finally {
        connectionBusy[key] = false;
        await refreshConnectionStatus(account);
      }
    }
    refreshAccounts();
  } finally {
    tokenRegeneratingAccount.value = '';
    tokenRegeneratingAll.value = false;
    log(failed ? 'warn' : 'ok', `Token 批量重新生成完成：成功 ${succeeded}，失败 ${failed}${skipped ? `，跳过 ${skipped}` : ''}`);
  }
}

async function releaseAccountConnection(account) {
  const key = accountKey(account);
  if (connectionBusy[key] || running.value) return;
  const holderText = connectionHolderText(account);
  if (!window.confirm(`强制释放“${account.name || key}”的连接？\n${holderText}\n\n仅当另一个任务已结束或确认卡死时使用。释放后请重新连接。`)) return;
  connectionBusy[key] = true;
  try {
    const result = await forceReleaseConnection(account);
    log('ok', result.released
      ? `${account.name}：已强制释放连接`
      : `${account.name}：连接已经空闲`);
  } catch (error) {
    log('err', `${account.name} 释放连接失败：${error.message}`);
  } finally {
    connectionBusy[key] = false;
    await refreshConnectionStatus(account);
  }
}

async function reconnectAccount(account) {
  const key = accountKey(account);
  if (connectionBusy[key] || running.value) return;
  const state = connectionState(account);
  if (state.locked) {
    const holderText = connectionHolderText(account);
    if (!window.confirm(`“${account.name || key}”仍有连接占用。\n${holderText}\n\n强制释放并重新连接可能中断另一个正在执行的任务，确认继续？`)) return;
  }
  connectionBusy[key] = true;
  try {
    if (state.locked) {
      await forceReleaseConnection(account);
      await refreshConnectionStatus(account);
    }
    const role = await testAccount(account);
    await addAccount({
      ...account,
      name: role.name || account.name,
      server: role.serverName || role.server || account.server,
      level: role.level || account.level,
    });
    log('ok', `${account.name || key}：重新连接成功`);
  } catch (error) {
    log('err', `${account.name || key} 重新连接失败：${error.message}`);
  } finally {
    connectionBusy[key] = false;
    await refreshConnectionStatus(account);
  }
}

function handleAccountStorage() {
  refreshAccounts();
  refreshConnectionStatuses();
  scheduleDailyProgressRefresh(700);
}

function handleTokenRefreshed(event) {
  const detail = event?.detail || {};
  if (detail.manual) return;
  log('ok', `${detail.name || detail.roleId || '账号'}：Token 已过期，已使用本地 bin 自动续签`);
}

function isSelected(account) {
  return selected.value.includes(accountKey(account));
}

function persistAccountSelection() {
  accountSelectionTouched.value = true;
  saveSharedAccountSelection(selected.value);
}

function toggle(account) {
  const key = accountKey(account);
  selected.value = isSelected(account)
    ? selected.value.filter((item) => item !== key)
    : [...selected.value, key];
  persistAccountSelection();
}

function selectAll() {
  selected.value = accounts.value.map((account) => accountKey(account));
  persistAccountSelection();
}

function clearSelection() {
  selected.value = [];
  persistAccountSelection();
}

function persistAutomationSettings() {
  Object.assign(automationSettings, saveAutomationSettings(automationSettings));
}

async function setAutomationEnabled(kind, enabled) {
  const settingKey = {
    hangup: 'hangupEnabled',
    salt: 'saltEnabled',
    legacy: 'legacyEnabled',
    activityFree: 'activityFreeEnabled',
  }[kind];
  if (!settingKey) return;
  automationSettings[settingKey] = enabled;
  persistAutomationSettings();
  if (!androidBackground || !enabled || backgroundServicePhase.value === 'ready') return;

  automationChecking[kind] = true;
  log('info', '正在启动 Android 后台常驻服务…');
  try {
    await backgroundScheduler.startService({ requestNotifications: false });
    log('ok', 'Android 后台常驻服务已启动，自动任务将独立执行');
  } catch (error) {
    automationSettings[settingKey] = false;
    persistAutomationSettings();
    log('err', `自动任务开启失败：${error.message}`);
  } finally {
    automationChecking[kind] = false;
  }
}

function scrollToAutomation() {
  document.getElementById('automation')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function formatScheduleTime(timestamp) {
  const value = Number(timestamp || 0);
  if (!value) return '等待首次检查';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function formatDailyStatusTime(timestamp) {
  const value = Number(timestamp || 0);
  if (!value) return '尚未检测';
  return `更新于 ${new Date(value).toLocaleTimeString('zh-CN', { hour12: false })}`;
}

function automationStatusLabel(group, status) {
  if (!group.enabled) return '已关闭';
  return {
    scheduled: '等待中',
    running: '执行中',
    success: '已完成',
    checked: '已检查',
    error: '待重试',
  }[status] || '等待中';
}

function automationStatusClass(group, status) {
  if (!group.enabled) return '';
  if (status === 'success' || status === 'checked') return 'ok';
  if (status === 'error') return 'err';
  if (status === 'running') return 'warn';
  return '';
}

async function checkAutomation(kind) {
  if (automationChecking[kind]) return;
  automationChecking[kind] = true;
  try {
    let result;
    if (kind === 'hangup') result = await checkHangupSchedule({ force: true });
    if (kind === 'salt') result = await checkSaltSchedule({ force: true });
    if (kind === 'legacy') result = await checkLegacySchedule({ force: true });
    if (kind === 'activityFree') result = await checkActivityFreeSchedule({ force: true });
    const label = automationGroups.value.find((group) => group.kind === kind)?.shortLabel || kind;
    log('info', result?.accepted
      ? `${label}已提交后台执行，等待后台处理结果`
      : `${label}已由后台服务执行完成`);
  } catch (error) {
    log('err', `后台常驻服务未能执行：${error.message}`);
  } finally {
    automationChecking[kind] = false;
  }
}

async function checkAllAutomation() {
  for (const group of automationGroups.value) {
    if (group.enabled) await checkAutomation(group.kind);
  }
}

onMounted(() => {
  refreshExecutionLogs();
  window.addEventListener(EXECUTION_LOGS_EVENT, refreshExecutionLogs);
  window.addEventListener('storage', handleExecutionLogStorage);
  refreshAccounts();
  refreshStudyAnswerFeedback();
  unsubscribeHangupSchedule = subscribeHangupSchedule((value) => {
    hangupSchedule.value = value;
  });
  unsubscribeSaltSchedule = subscribeSaltSchedule((value) => {
    saltSchedule.value = value;
  });
  unsubscribeLegacySchedule = subscribeLegacySchedule((value) => {
    legacySchedule.value = value;
  });
  unsubscribeActivityFreeSchedule = subscribeActivityFreeSchedule((value) => {
    activityFreeSchedule.value = value;
  });
  unsubscribeBackgroundService = backgroundScheduler.subscribeService((value) => {
    backgroundService.value = value;
  });
  unsubscribeBackgroundCommands = backgroundScheduler.subscribeCommands((value) => {
    pendingBackgroundCommands.value = value;
  });
  unsubscribeBackgroundResults = backgroundScheduler.subscribeCommandResults((event) => {
    if (event.action !== 'run') return;
    const label = automationGroups.value.find((group) => group.kind === event.task)?.shortLabel || event.task;
    log(event.ok ? 'ok' : 'err', event.ok
      ? `${label}已由后台服务执行完成`
      : `${label}后台执行失败：${event.error}`);
  });
  refreshConnectionStatuses({ quiet: false });
  scheduleDailyProgressRefresh(900);
  connectionTimer = window.setInterval(() => refreshConnectionStatuses(), 10000);
  window.addEventListener('xyzw:credentials-changed', handleAccountStorage);
  window.addEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.addEventListener(RUN_HISTORY_EVENT, refreshRunHistory);
  refreshRunHistory();
  scrollToRequestedSection();
  if (shouldAutoRunRequestedGroup) void consumeRequestedGroupRun();
});

onUnmounted(() => {
  if (connectionTimer) window.clearInterval(connectionTimer);
  if (dailyStatusTimer) window.clearTimeout(dailyStatusTimer);
  window.removeEventListener(EXECUTION_LOGS_EVENT, refreshExecutionLogs);
  window.removeEventListener('storage', handleExecutionLogStorage);
  window.removeEventListener('xyzw:credentials-changed', handleAccountStorage);
  window.removeEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.removeEventListener(RUN_HISTORY_EVENT, refreshRunHistory);
  unsubscribeHangupSchedule?.();
  unsubscribeSaltSchedule?.();
  unsubscribeLegacySchedule?.();
  unsubscribeActivityFreeSchedule?.();
  unsubscribeBackgroundService?.();
  unsubscribeBackgroundCommands?.();
  unsubscribeBackgroundResults?.();
});

function log(level, message) {
  const entry = appendExecutionLog(level, message);
  if (entry) executionLogs.value = loadExecutionLogs();
}

function refreshExecutionLogs() {
  executionLogs.value = loadExecutionLogs();
}

function handleExecutionLogStorage(event) {
  if (!event?.key || event.key === EXECUTION_LOGS_KEY) refreshExecutionLogs();
}

function clearLogs() {
  clearExecutionLogs();
  executionLogs.value = [];
}

function updateResult(account, patch) {
  const key = accountKey(account);
  const index = results.findIndex((item) => item.key === key);
  const next = { key, name: account.name, status: '等待', detail: '—', ...patch };
  if (index >= 0) Object.assign(results[index], next);
  else results.push(next);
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
  if (['免费', '免费次数', '首次免费'].includes(definition.cost)) return 'ok';
  return 'warn';
}

function taskExecutionLabel(definition) {
  if (READ_ONLY_TASKS.has(definition.key)) return '仅手动 · 只读';
  if (definition.key === 'legion-pearl') return '可选购买 · 默认不买';
  if (BACKGROUND_AUTOMATIC_TASKS.has(definition.key)) return '后台可自动';
  return '仅手动';
}

function taskExecutionClass(definition) {
  if (READ_ONLY_TASKS.has(definition.key)) return 'warn';
  if (definition.key === 'legion-pearl') return 'warn';
  return BACKGROUND_AUTOMATIC_TASKS.has(definition.key) ? 'ok' : '';
}

function refreshStudyAnswerFeedback() {
  studyAnswerFeedback.value = loadStudyAnswerFeedback();
  for (const entry of studyAnswerFeedback.value) {
    if (studyFeedbackAnswers[entry.key] == null) studyFeedbackAnswers[entry.key] = '';
  }
}

function setStudyFeedbackOption(entry, option) {
  studyFeedbackAnswers[entry.key] = option;
  studyFeedbackMessage.value = '';
}

function submitStudyFeedback(entry) {
  try {
    completeStudyAnswerFeedback(entry.key, studyFeedbackAnswers[entry.key]);
    studyFeedbackMessage.value = '答案已补录；下一轮答题会优先使用本地补充答案。';
    delete studyFeedbackAnswers[entry.key];
    refreshStudyAnswerFeedback();
  } catch (error) {
    studyFeedbackMessage.value = error.message;
  }
}

function ignoreStudyFeedback(entry) {
  removeStudyAnswerFeedback(entry.key);
  delete studyFeedbackAnswers[entry.key];
  refreshStudyAnswerFeedback();
}

function taskGroupIcon(group) {
  return {
    daily: '日',
    weekly: '周',
    monthly: '月',
    'normal-tower': '普',
    'evo-tower': '异',
    shop: '市',
  }[group.key] || '挑';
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
  const prices = offers.map((offer) => offer.price).filter((price) => Number.isFinite(price));
  const discounts = offers.map((offer) => offer.discountPercent);
  if (prices.length && offers.every((offer) => offer.price === prices[0] && offer.discountPercent === discounts[0])) {
    return `${prices[0]}（${blackMarketDiscountLabel(discounts[0])}）${offers[0].buyQuantity ? ` · 已买 ${offers[0].buyQuantity}` : ''}`;
  }
  if (prices.length) return `价格 ${Math.min(...prices)}–${Math.max(...prices)} · 按角色判断`;
  return `折扣 ${blackMarketDiscountLabel(Math.min(...discounts))}–${blackMarketDiscountLabel(Math.max(...discounts))} · 原价待设置`;
}

function blackMarketDiscountLabel(percent) {
  const fold = Math.max(1, Math.min(9, Math.round(Number(percent) / 10)));
  return `${fold}折`;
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

function mergeBlackMarketCatalog(offers = []) {
  let changed = false;
  const catalog = { ...(blackMarketConfig.catalog || {}) };
  for (const offer of offers) {
    if (!catalog[offer.id]) {
      catalog[offer.id] = {
        id: offer.id,
        name: offer.name || `商品 #${offer.id}`,
        basePrice: Number(offer.basePrice) || 0,
        amount: Number(offer.amount) || 1,
        priceVerified: false,
      };
      changed = true;
    }
  }
  if (changed) Object.assign(blackMarketConfig, normalizeBlackMarketConfig({ ...blackMarketConfig, catalog }));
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
          offers: await loadBlackMarketOffers(agent, blackMarketConfig.storeId, blackMarketConfig.catalog),
          loadedAt: new Date().toISOString(),
        }));
        mergeBlackMarketCatalog(snapshot.offers);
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
  Object.assign(blackMarketConfig, cloneJson(createDefaultBlackMarketConfig()));
}

function monthlySnapshot(account) {
  return monthlySnapshots[accountKey(account)];
}

function monthlyValues(definition) {
  return selectedAccounts.value
    .map(monthlySnapshot)
    .filter(Boolean)
    .map((snapshot) => Math.min(definition.target, Math.max(0, Number(snapshot[definition.action] || 0))));
}

function monthlyProgressSummary(definition) {
  const values = monthlyValues(definition);
  if (!values.length) return monthlyLoading.value ? '读取中…' : '未读取';
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return `${min}/${definition.target}${min >= definition.target ? ' 已完成' : ''}`;
  return `${min}–${max}/${definition.target}`;
}

function monthlyActionText(definition) {
  const values = monthlyValues(definition);
  if (!values.length) return monthlyLoading.value ? '正在读取月度活动进度…' : '点击“读取月度进度”后显示';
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

function singleActionOptions(options, enabledKeys) {
  const result = Object.fromEntries(options.map((item) => [item.key, false]));
  for (const key of enabledKeys) result[key] = true;
  return result;
}

function weeklySnapshot(account) {
  return weeklySnapshots[accountKey(account)];
}

function weeklyTaskStatus(definition) {
  const values = selectedAccounts.value.map(weeklySnapshot).filter(Boolean);
  if (definition.action === 'legionPearl') {
    if (!legionPearlBuy.value) return '默认不买（未开启购买）';
    if (!values.length) return weeklyLoading.value ? '正在读取…' : '执行时读取';
    const bought = values.filter((snapshot) => snapshot.legionPearl?.bought).length;
    return `已开启购买 · ${bought}/${values.length} 个角色本周已购买`;
  }
  if (!values.length) return weeklyLoading.value ? '正在读取…' : '执行时读取';
  if (definition.action === 'freeGoods') {
    const pending = values.reduce((total, snapshot) => total + (snapshot.freeGoods || []).filter((goods) => !goods.handled).length, 0);
    const total = values.reduce((sum, snapshot) => sum + (snapshot.freeGoods || []).length, 0);
    return total ? `${total - pending}/${total} 已领取` : '当前没有零价格物品';
  }
  if (definition.actions?.includes('studyChallenge')) {
    const progress = values.map((snapshot) => Number(snapshot.trivia?.dailyMaxCorrectNum || 0));
    const min = Math.min(...progress);
    const max = Math.max(...progress);
    return min === max ? `${min}/10 题` : `${min}–${max}/10 题`;
  }
  return '执行时读取';
}

async function loadWeeklyProgress() {
  if (weeklyLoading.value || running.value) return;
  if (!selectedAccounts.value.length) {
    log('warn', '请先勾选至少一个角色');
    return;
  }
  weeklyLoading.value = true;
  try {
    let loaded = 0;
    for (const account of selectedAccounts.value) {
      try {
        const snapshot = await withRole(account, async (agent, role) => {
          const weekly = await loadWeeklyActivitySnapshot(agent);
          let legionPearl = null;
          try { legionPearl = await loadLegionPearlState(agent); } catch {}
          return {
            ...weekly,
            legionPearl,
            trivia: role.study || null,
            loadedAt: new Date().toISOString(),
          };
        });
        weeklySnapshots[accountKey(account)] = snapshot;
        loaded += 1;
      } catch (error) {
        log('err', `${account.name} 读取周活动失败：${error.message}`);
      }
    }
    if (loaded) log('ok', `已读取 ${loaded} 个角色的周活动状态，仅查询，不会领取或购买`);
  } finally {
    weeklyLoading.value = false;
  }
}

async function executeWeeklyAction(account, agent, task) {
  if (task.action === 'freeGoods') {
    const report = await runWeeklyFreeGoods(agent);
    weeklySnapshots[accountKey(account)] = {
      ...(weeklySnapshots[accountKey(account)] || {}),
      ...(report.snapshot || {}),
      loadedAt: new Date().toISOString(),
    };
    return { status: report.ok ? '成功' : '部分完成', detail: report.message };
  }
  if (task.action === 'legionPearl') {
    const report = await runWeeklyLegionPearl(agent, { enabled: legionPearlBuy.value });
    weeklySnapshots[accountKey(account)] = {
      ...(weeklySnapshots[accountKey(account)] || {}),
      legionPearl: report.snapshot,
      loadedAt: new Date().toISOString(),
    };
    return { status: report.ok ? '成功' : '部分完成', detail: report.message };
  }
  throw new Error('未知周活动任务');
}

async function executeBenefitAction(account, agent, role, task) {
  const report = await runBenefitClaims(agent, role, {
    ...singleActionOptions(BENEFIT_CLAIM_OPTIONS, task.actions),
    arenaCount: arenaCount.value,
  });
  if (report.items.length > 1) {
    for (const item of report.items) {
      log(item.ok ? 'ok' : 'warn', `${account.name} · ${item.label}：${item.message}`);
    }
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeChallengeAction(account, agent, role, task) {
  const report = await runChallengeActions(agent, role, {
    ...singleActionOptions(CHALLENGE_ACTIONS, task.actions),
    arenaCount: arenaCount.value,
    signal: taskRunControl?.signal,
    isPaused: taskRunControl?.isPaused,
    onPaused: taskRunControl?.onPaused,
    onResumed: taskRunControl?.onResumed,
  });
  if (report.items.length > 1) {
    for (const item of report.items) {
      log(item.ok ? 'ok' : 'warn', `${account.name} · ${item.label}：${item.message}`);
    }
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeMonthlyAction(account, agent, role, task) {
  const key = accountKey(account);
  const report = await runMonthlyActivityFill(agent, role, {
    ...singleActionOptions(MONTHLY_ACTIVITY_OPTIONS, [task.action]),
    signal: taskRunControl?.signal,
    isPaused: taskRunControl?.isPaused,
    onPaused: taskRunControl?.onPaused,
    onResumed: taskRunControl?.onResumed,
    onProgress: ({ key: activityKey, current, target, battles, performed }) => {
      monthlySnapshots[key] = {
        ...(monthlySnapshots[key] || {}),
        [activityKey]: current,
        loadedAt: new Date().toISOString(),
      };
      const progressKey = `${key}:${activityKey}`;
      const now = Date.now();
      const lastRenderedAt = Number(monthlyProgressMarks.get(progressKey) || 0);
      if (current < target && now - lastRenderedAt < 15000) return;
      monthlyProgressMarks.set(progressKey, now);
      const detail = activityKey === 'arena'
        ? `咸神争霸 ${current}/${target} · 已挑战 ${battles} 场`
        : `普通捕获 ${current}/${target} · 已执行 ${performed} 次`;
      updateResult(account, { status: '执行中', detail });
      log('info', `${account.name} · ${detail}`);
    },
  });
  monthlySnapshots[key] = { ...(report.progress || monthlySnapshots[key] || {}), loadedAt: new Date().toISOString() };
  if (report.items.length > 1) {
    for (const item of report.items.filter((entry) => !entry.ok)) {
      log('warn', `${account.name} · ${item.label}：${item.message}`);
    }
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

function syncDailySnapshot(account, role) {
  if (!role?.dailyTask) return;
  dailySnapshots[accountKey(account)] = {
    complete: { ...(role.dailyTask.complete || {}) },
    dailyPoint: role.dailyTask.dailyPoint,
    loadedAt: new Date().toISOString(),
    error: '',
  };
}

function scheduleDailyProgressRefresh(delay = 500) {
  if (dailyStatusTimer) window.clearTimeout(dailyStatusTimer);
  dailyStatusTimer = window.setTimeout(() => {
    dailyStatusTimer = null;
    if (!running.value && selectedAccounts.value.length) loadDailyProgress({ automatic: true });
  }, delay);
}

function isDailyMakeupSelected(key, taskId) {
  const ids = dailyMakeupSelections[key];
  return Array.isArray(ids) && ids.includes(Number(taskId));
}

function setDailyMakeupSelected(key, taskId, checked) {
  if (running.value || dailyLoading.value) return;
  const next = new Set(Array.isArray(dailyMakeupSelections[key]) ? dailyMakeupSelections[key] : []);
  const id = Number(taskId);
  if (checked) next.add(id);
  else next.delete(id);
  if (next.size) dailyMakeupSelections[key] = [...next].sort((left, right) => left - right);
  else delete dailyMakeupSelections[key];
}

function clearDailyMakeupSelection() {
  for (const key of Object.keys(dailyMakeupSelections)) delete dailyMakeupSelections[key];
}

function selectAllFillableDailyTasks() {
  if (running.value || dailyLoading.value) return;
  let total = 0;
  let costly = 0;
  for (const status of dailyStatusAccounts.value) {
    const tasks = status.tasks.filter((task) => task.fillable && !task.complete);
    if (!tasks.length) continue;
    dailyMakeupSelections[status.key] = tasks.map((task) => task.id);
    total += tasks.length;
    costly += tasks.filter((task) => task.costly).length;
  }
  if (!total) {
    log('warn', '当前没有可勾选补全的未完成任务，请先点击“立即检测”刷新进度');
    return;
  }
  log(costly ? 'warn' : 'info', `已勾选 ${total} 项未完成任务${costly ? `，其中 ${costly} 项会消耗资源，请核对后点击“一键补全”` : '，点击“一键补全”开始执行'}`);
}

function pruneDailyMakeupSelections() {
  const available = new Map(dailyStatusAccounts.value.map((status) => [
    status.key,
    new Set(status.tasks.filter((task) => task.fillable && !task.complete).map((task) => task.id)),
  ]));
  for (const key of Object.keys(dailyMakeupSelections)) {
    const allowed = available.get(key);
    const next = (Array.isArray(dailyMakeupSelections[key]) ? dailyMakeupSelections[key] : [])
      .map(Number)
      .filter((id, index, list) => allowed?.has(id) && list.indexOf(id) === index);
    if (next.length) dailyMakeupSelections[key] = next;
    else delete dailyMakeupSelections[key];
  }
}

watch(selected, pruneDailyMakeupSelections, { deep: true });
watch(dailyStatusAccounts, pruneDailyMakeupSelections);

async function loadDailyProgress(options = {}) {
  const automatic = options?.automatic === true;
  if (dailyLoading.value || running.value) return;
  if (!selectedAccounts.value.length) {
    if (!automatic) log('warn', '请先勾选至少一个角色');
    return;
  }
  dailyLoading.value = true;
  try {
    let loaded = 0;
    for (const account of selectedAccounts.value) {
      try {
        const role = await withRole(account, async (_agent, currentRole) => currentRole);
        syncDailySnapshot(account, role);
        loaded += 1;
      } catch (error) {
        const previous = dailySnapshots[accountKey(account)];
        dailySnapshots[accountKey(account)] = {
          ...(previous || {}),
          error: error.message,
          loadedAt: previous?.loadedAt || '',
        };
        log('err', `${account.name} 读取任务进度失败：${error.message}`);
      }
    }
    if (loaded) log('ok', `已读取 ${loaded} 个角色的任务进度，仅查询，不会执行任务`);
  } finally {
    dailyLoading.value = false;
    pruneDailyMakeupSelections();
  }
}

async function executeDailyAction(account, agent, role, task) {
  const report = await runDailyPlan(agent, role, {
    selectedIds: [task.action],
    mode: dailyMode.value,
    counts: { ...dailyCounts },
    arenaCount: arenaCount.value,
    claimRewards: true,
    blackMarket: blackMarketConfig,
  });

  syncDailySnapshot(account, report.role);

  if (report.items.length > 1) {
    for (const item of report.items.filter((entry) => !entry.ok)) {
      log('warn', `${account.name} · ${item.label}：${item.message}`);
    }
  }
  return { status: report.status, detail: report.detail, role: report.role };
}

async function executeTask(taskKey, account, agent, role) {
  const task = TASK_BY_KEY.get(taskKey);
  if (!task) throw new Error('未知任务');
  if (task.kind === 'benefit') return executeBenefitAction(account, agent, role, task);
  if (task.kind === 'challenge') return executeChallengeAction(account, agent, role, task);
  if (task.kind === 'weekly') return executeWeeklyAction(account, agent, task);
  if (task.kind === 'monthly') return executeMonthlyAction(account, agent, role, task);
  if (task.kind === 'daily') return executeDailyAction(account, agent, role, task);
  if (task.kind === 'blackmarket') return executeBlackMarket(account, agent);
  throw new Error('任务类型不受支持');
}

function connectionRecoveryError(message, cause = null) {
  const recovery = new TaskConnectionRecovery(message);
  recovery.cause = cause;
  return recovery;
}

function taskOutcome(completed, failed, total, skipped = 0) {
  const attempted = Math.max(0, total - skipped);
  return {
    status: failed ? (attempted > 0 && failed >= attempted ? '失败' : '部分完成') : '成功',
    detail: completed.length ? completed.join('；') : '没有任务被执行',
  };
}

async function execute(account, tasks) {
  if (taskRunControl?.signal.aborted) {
    await updateResult(account, { status: '已停止', detail: '用户在开始前停止了任务' });
    return;
  }
  await updateResult(account, { status: '执行中', detail: `正在连接并核对 ${tasks.length} 项任务；今日已完成项目会自动跳过` });
  const completed = [];
  let failed = 0;
  let skipped = 0;
  let startIndex = 0;
  let connectionSessions = 0;
  let preCallbackFailures = 0;

  while (startIndex < tasks.length) {
    let sessionReachedCallback = false;
    try {
      const outcome = await withRole(account, async (agent, initialRole) => {
        sessionReachedCallback = true;
        let role = initialRole;

        while (startIndex < tasks.length) {
          if (taskRunControl?.signal.aborted) {
            return { status: '已停止', detail: '已按用户请求停止，不会继续发送后续命令' };
          }
          const index = startIndex;
          const definition = tasks[index];
          const skipReason = getTaskDailySkipReason(role, definition.key, { arenaCount: arenaCount.value });
          if (skipReason) {
            skipped += 1;
            completed.push(`${definition.label}：${skipReason}`);
            log('info', taskCompletionMessage({
              accountName: account.name,
              taskLabel: definition.label,
              detail: skipReason,
            }));
            startIndex = index + 1;
            continue;
          }
          await updateResult(account, {
            status: '执行中',
            detail: `第 ${index + 1}/${tasks.length} 项 · ${definition.label}`,
          });
          log('info', `${account.name} · 开始 ${definition.label}（${index + 1}/${tasks.length}）`);

          let result;
          try {
            result = await executeTask(definition.key, account, agent, role);
          } catch (error) {
            if (error?.cancelled) {
              await updateResult(account, { status: '已停止', detail: '已按用户请求停止，不会继续发送后续命令' });
              log('warn', taskCompletionMessage({
                accountName: account.name,
                taskLabel: definition.label,
                detail: '已按用户请求停止',
                ok: false,
              }));
              return;
            }
            if (error?.safetyStop) throw error;
            if (isConnectionFailure(error, agent)) {
              if (definition.kind === 'monthly') {
                throw connectionRecoveryError(`${definition.label}连接中断，切换新连接后从未完成进度继续`, error);
              }
              failed += 1;
              completed.push(`${definition.label}：连接中断，未确认完成`);
              log('err', taskCompletionMessage({
                accountName: account.name,
                taskLabel: definition.label,
                detail: `${error.message}，未确认完成`,
                ok: false,
              }));
              startIndex = index + 1;
              if (startIndex < tasks.length) {
                throw connectionRecoveryError('连接中断，重新建立连接后继续后续任务', error);
              }
              break;
            }
            failed += 1;
            completed.push(`${definition.label}：失败，${error.message}`);
            log('err', taskCompletionMessage({
              accountName: account.name,
              taskLabel: definition.label,
              detail: error.message,
              ok: false,
            }));
            startIndex = index + 1;
            continue;
          }

          const taskSucceeded = result.status === '成功';
          const connectionLost = isConnectionFailure(null, agent);
          if (connectionLost && !taskSucceeded) {
            if (definition.kind === 'monthly') {
              throw connectionRecoveryError(
                `${definition.label}连接中断，切换新连接后核对真实进度并继续`,
                new Error(result.detail),
              );
            }
            failed += 1;
            completed.push(`${definition.label}：连接中断，未确认完成`);
            log('err', taskCompletionMessage({
              accountName: account.name,
              taskLabel: definition.label,
              detail: `${result.detail}；连接中断，未确认完成`,
              ok: false,
            }));
            startIndex = index + 1;
            if (startIndex < tasks.length) {
              throw connectionRecoveryError('连接中断，重新建立连接后继续后续任务');
            }
            break;
          }

          completed.push(`${definition.label}：${result.detail}`);
          if (result.role) role = result.role;
          if (role?.dailyTask) syncDailySnapshot(account, role);
          if (!taskSucceeded) failed += 1;
          log(taskSucceeded ? 'ok' : 'warn', taskCompletionMessage({
            accountName: account.name,
            taskLabel: definition.label,
            detail: result.detail,
            ok: taskSucceeded,
          }));
          startIndex = index + 1;

          if (connectionLost && startIndex < tasks.length) {
            throw connectionRecoveryError('连接已断开，准备切换新连接继续剩余任务');
          }
        }

        if (role?.dailyTask) syncDailySnapshot(account, role);
        return taskOutcome(completed, failed, tasks.length, skipped);
      }, {
        source: '任务控制台',
        leaseWaitMs: 30_000,
      });
      await updateResult(account, outcome);
      return;
    } catch (error) {
      if (error?.cancelled) {
        await updateResult(account, { status: '已停止', detail: '已按用户请求停止，不会继续发送后续命令' });
        log('warn', taskCompletionMessage({
          accountName: account.name,
          taskLabel: tasks[Math.min(startIndex, tasks.length - 1)]?.label || '任务批次',
          detail: '已按用户请求停止',
          ok: false,
        }));
        return;
      }
      if (error?.needsAnswerReview) refreshStudyAnswerFeedback();
      if (error?.safetyStop) {
        await updateResult(account, { status: '失败', detail: error.message });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: tasks[Math.min(startIndex, tasks.length - 1)]?.label || '任务批次',
          detail: error.message,
          ok: false,
        }));
        return;
      }

      if (!isConnectionFailure(error)) {
        await updateResult(account, { status: '失败', detail: error.message });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: tasks[Math.min(startIndex, tasks.length - 1)]?.label || '任务批次',
          detail: error.message,
          ok: false,
        }));
        return;
      }

      if (!sessionReachedCallback) preCallbackFailures += 1;
      else preCallbackFailures = 0;
      connectionSessions += 1;
      if (preCallbackFailures >= 3 || connectionSessions > MAX_CONNECTION_SESSIONS) {
        await updateResult(account, {
          status: '失败',
          detail: `${error.message}；已自动重连 ${connectionSessions} 次，停止本角色任务`,
        });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: tasks[Math.min(startIndex, tasks.length - 1)]?.label || '任务批次',
          detail: `多次重连仍失败，已停止避免循环：${error.message}`,
          ok: false,
        }));
        return;
      }

      const nextTask = tasks[startIndex];
      const continueText = nextTask
        ? `第 ${startIndex + 1}/${tasks.length} 项“${nextTask.label}”`
        : '收尾核对';
      await updateResult(account, {
        status: '执行中',
        detail: `连接中断，正在换新连接继续 ${continueText}`,
      });
      log('warn', `${account.name} · 连接中断，自动换新连接后从${continueText}继续`);
      await sleep(600 + Math.min(connectionSessions, 5) * 250);
    }
  }

  await updateResult(account, taskOutcome(completed, failed, tasks.length, skipped));
}

function createTaskRunControl() {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    isPaused: () => taskPaused.value,
    onPaused: () => log('info', '长任务已暂停，正在等待继续'),
    onResumed: () => log('info', '长任务已继续'),
    stop: () => controller.abort(),
  };
}

function pauseLongTask() {
  if (!running.value || taskPaused.value) return;
  if (!canPauseLongTask.value) {
    log('warn', '当前没有可暂停的爬塔或月度长任务；如需立即结束，请使用停止');
    return;
  }
  taskPaused.value = true;
  log('info', '已请求暂停：当前游戏命令和回读结束后暂停');
}

function resumeLongTask() {
  if (!running.value || !taskPaused.value) return;
  taskPaused.value = false;
  log('info', '已请求继续执行');
}

function stopRunningTasks() {
  if (!running.value || taskStopRequested.value) return;
  taskStopRequested.value = true;
  taskPaused.value = false;
  taskRunControl?.stop();
  log('warn', '已请求停止：当前游戏命令和回读结束后不再继续');
}

async function runWechatPools(items, worker) {
  const groups = groupAccountsByWechat(items);
  await Promise.all(groups.map(async (group) => {
    for (const account of group) await worker(account);
  }));
}

function validateSelection(taskKeys = selectedTaskTypes.value) {
  if (!taskKeys.length) return '请至少勾选一个具体任务';
  if (taskKeys.includes('blackmarket') && !enabledBlackMarketRuleCount.value) return '已选黑市购买，但没有启用购买规则';
  if (!selectedAccounts.value.length) return '请至少选择一个角色';
  return '';
}

function scrollToFirstMissingConfig() {
  if (!isTaskSelected('blackmarket') || enabledBlackMarketRuleCount.value) return;
  requestAnimationFrame(() => {
    document.querySelector('.black-market-picker')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

async function executeDailyMakeup(account, taskIds) {
  const initialIds = [...new Set(taskIds.map(Number))].filter(Number.isFinite);
  if (!initialIds.length) return;
  await updateResult(account, {
    status: '执行中',
    detail: `准备补全 ${initialIds.length} 项未完成任务`,
  });

  let pendingIds = initialIds;
  let sessionCount = 0;
  let lastReport = null;
  let lastError = null;
  const finishedItems = new Map();
  const reports = [];

  while (pendingIds.length && sessionCount < 3) {
    if (taskRunControl?.signal.aborted) {
      await updateResult(account, { status: '已停止', detail: '已按用户请求停止，不会继续发送后续命令' });
      return;
    }
    sessionCount += 1;
    let connectionLost = false;
    try {
      const report = await withRole(account, async (agent, role) => {
        const current = await runDailyPlan(agent, role, {
          selectedIds: pendingIds,
          mode: 'fill',
          counts: { ...dailyCounts },
          arenaCount: 3,
          claimRewards: true,
          blackMarket: blackMarketConfig,
          signal: taskRunControl?.signal,
        });
        connectionLost = isConnectionFailure(null, agent)
          || current.items.some((item) => !item.ok && isConnectionFailure(item.message));
        return current;
      }, {
        source: '每日未完成项补全',
        leaseWaitMs: 30_000,
      });
      lastReport = report;
      reports.push(report);
      syncDailySnapshot(account, report.role);
      for (const item of report.items) {
        finishedItems.set(Number(item.id), item);
        if (!item.ok) log('warn', `${account.name} · ${item.label}：${item.message}`);
      }
      const uncertainIds = pendingIds.filter((id) => {
        const item = finishedItems.get(Number(id));
        return item && !item.ok;
      });
      if (connectionLost && uncertainIds.length && sessionCount < 3) {
        pendingIds = uncertainIds;
        log('warn', `${account.name} · 每日补全连接中断，正在换新连接继续未确认项目`);
        await sleep(600 + sessionCount * 250);
        continue;
      }
      pendingIds = [];
    } catch (error) {
      lastError = error;
      if (error?.cancelled) {
        await updateResult(account, { status: '已停止', detail: '已按用户请求停止，当前命令之后的项目未执行' });
        log('warn', taskCompletionMessage({
          accountName: account.name,
          taskLabel: '每日补全',
          detail: '已按用户请求停止，当前命令之后的项目未执行',
          ok: false,
        }));
        return;
      }
      if (error?.safetyStop || !isConnectionFailure(error) || sessionCount >= 3) {
        await updateResult(account, { status: '失败', detail: error.message });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: '每日补全',
          detail: error.message,
          ok: false,
        }));
        return;
      }
      log('warn', `${account.name} · 每日补全连接中断，正在换新连接继续`);
      await sleep(600 + sessionCount * 250);
    }
  }

  if (!lastReport) {
    const detail = lastError?.message || '未取得补全结果';
    await updateResult(account, { status: '失败', detail });
    log('err', taskCompletionMessage({
      accountName: account.name,
      taskLabel: '每日补全',
      detail,
      ok: false,
    }));
    return;
  }

  const finalItems = initialIds.map((id) => finishedItems.get(Number(id))).filter(Boolean);
  const done = finalItems.filter((item) => item.ok && !item.skipped);
  const skipped = finalItems.filter((item) => item.ok && item.skipped);
  const failed = finalItems.filter((item) => !item.ok);
  const performed = done.reduce((total, item) => total + Number(item.performed || 0), 0);
  const rewardGain = reports.reduce((total, report) => (
    total + Number(report?.rewardClaim?.pointGain || 0)
  ), 0);
  const detail = [
    `完成 ${done.length} 项`,
    skipped.length ? `跳过 ${skipped.length} 项已完成` : '',
    failed.length ? `失败 ${failed.length} 项` : '',
    performed ? `执行 ${performed} 次` : '',
    rewardGain ? `活跃积分 +${rewardGain}` : '',
    sessionCount > 1 ? `自动重连 ${sessionCount - 1} 次` : '',
  ].filter(Boolean).join('，');
  const status = failed.length ? '部分完成' : '成功';
  await updateResult(account, { status, detail });
  log(status === '成功' ? 'ok' : 'warn', taskCompletionMessage({
    accountName: account.name,
    taskLabel: '每日补全',
    detail,
    ok: status === '成功',
  }));
}

async function runDailyMakeup() {
  if (running.value || dailyLoading.value) return;
  pruneDailyMakeupSelections();
  const entries = selectedDailyMakeupEntries.value.map((entry) => ({
    key: entry.key,
    taskIds: [...entry.taskIds],
    tasks: entry.tasks.map((task) => ({ ...task })),
  }));
  if (!entries.length) {
    log('warn', '请先勾选至少一个未完成且支持补全的任务');
    return;
  }
  if (entries.some((entry) => entry.taskIds.includes(12)) && enabledBlackMarketRuleCount.value <= 0) {
    log('warn', '已勾选黑市购买，但没有启用购买规则');
    requestAnimationFrame(() => {
      document.querySelector('.black-market-picker')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return;
  }

  const entryByKey = new Map(entries.map((entry) => [entry.key, entry]));
  const targets = selectedAccounts.value.filter((account) => entryByKey.has(accountKey(account)));
  if (!targets.length) {
    log('warn', '没有可补全的角色，请重新检测后再试');
    return;
  }
  const totalItems = entries.reduce((total, entry) => total + entry.taskIds.length, 0);
  const uniqueTaskCount = new Set(entries.flatMap((entry) => entry.taskIds)).size;
  const costCount = entries.reduce((total, entry) => (
    total + entry.tasks.filter((task) => task.costly).length
  ), 0);
  const groups = groupAccountsByWechat(targets);
  const startedAt = Date.now();
  results.splice(0);
  running.value = true;
  dailyMakeupRunning.value = true;
  taskPaused.value = false;
  taskStopRequested.value = false;
  taskRunControl = createTaskRunControl();
  try {
    log('info', `开始每日补全：${targets.length} 个角色，共 ${totalItems} 项已勾选任务；按 ${groups.length} 个微信号并行；同一微信号内串行`);
    if (costCount) log('warn', `所选任务中有 ${costCount} 项会消耗资源，将按游戏实际规则扣除`);
    await runWechatPools(targets, async (account) => {
      if (taskRunControl?.signal.aborted) {
        await updateResult(account, { status: '已停止', detail: '已按用户请求停止，未执行剩余角色' });
        return;
      }
      try {
        await executeDailyMakeup(account, entryByKey.get(accountKey(account))?.taskIds || []);
      } catch (error) {
        await updateResult(account, { status: '失败', detail: error.message });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: '每日补全',
          detail: error.message,
          ok: false,
        }));
      }
    });
  } finally {
    const finishedAt = Date.now();
    const snapshot = results.map((row) => ({
      name: row.name,
      status: row.status,
      detail: row.detail,
    }));
    const successCount = snapshot.filter((row) => row.status === '成功').length;
    const partialCount = snapshot.filter((row) => row.status === '部分完成').length;
    const failedCount = snapshot.filter((row) => ['失败', '已停止'].includes(row.status)).length;
    const pendingCount = Math.max(0, snapshot.length - successCount - partialCount - failedCount);
    const batchSucceeded = snapshot.length > 0
      && successCount === snapshot.length
      && partialCount === 0
      && failedCount === 0;
    log(batchSucceeded ? 'ok' : 'warn', batchSucceeded
      ? `任务完成：每日未完成项补全 — 成功 ${successCount} 个角色`
      : `任务批次结束：每日未完成项补全 — 成功 ${successCount}，部分完成 ${partialCount}，失败 ${failedCount}${pendingCount ? `，未完成 ${pendingCount}` : ''}`);
    recordRunHistory({
      kind: 'daily-makeup',
      title: '每日未完成项补全',
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      accountCount: targets.length,
      taskCount: uniqueTaskCount,
      successCount,
      partialCount,
      failedCount,
      items: snapshot,
    });
    refreshRunHistory();
    running.value = false;
    dailyMakeupRunning.value = false;
    taskPaused.value = false;
    taskStopRequested.value = false;
    taskRunControl = null;
    pruneDailyMakeupSelections();
  }
}

async function run(options = {}) {
  if (running.value) {
    log('warn', '已有任务正在执行，请等待本轮完成');
    return;
  }
  const requestedKeys = Array.isArray(options.taskKeys) ? options.taskKeys : selectedTaskTypes.value;
  const taskKeys = allowedTasks.filter((key) => requestedKeys.includes(key));
  const tasks = TASK_TYPES.filter((item) => taskKeys.includes(item.key));
  const validation = validateSelection(taskKeys);
  if (validation) {
    scrollToFirstMissingConfig();
    log('warn', validation);
    return;
  }
  const targets = selectedAccounts.value;
  const runStats = taskSkipStatsFor(taskKeys);
  const plannedTaskTypeCount = runStats.effectiveTaskTypeCount;
  const detectedSkipCount = runStats.skippedAssignments;
  const startedAt = Date.now();
  results.splice(0);
  running.value = true;
  activeRunTaskKeys.value = [...taskKeys];
  activeRunGroup.value = options.groupKey || '';
  taskPaused.value = false;
  taskStopRequested.value = false;
  taskRunControl = createTaskRunControl();
  try {
    const groups = groupAccountsByWechat(targets);
    const unknownCount = targets.filter((account) => !uidFromAccount(account)).length;
    log('info', `开始执行${options.title ? `“${options.title}”` : ''}：${tasks.length} 项已勾选任务，${targets.length} 个角色，${groups.length} 个微信号并行；同一微信号内串行`);
    if (detectedSkipCount) {
      log('info', `按最近检测结果，预计跳过 ${detectedSkipCount} 项今日已完成任务；连接后会按角色再次核对`);
    }
    if (unknownCount) {
      log('warn', `${unknownCount} 个角色缺少微信 UID，已合并到同一串行队列；建议先刷新连接补全 UID`);
    }
    await runWechatPools(targets, async (account) => {
      try {
        await execute(account, tasks);
      } catch (error) {
        await updateResult(account, { status: '失败', detail: error.message });
        log('err', taskCompletionMessage({
          accountName: account.name,
          taskLabel: '任务批次',
          detail: error.message,
          ok: false,
        }));
      }
    });
  } finally {
    const snapshot = results.map((row) => ({
      name: row.name,
      status: row.status,
      detail: row.detail,
    }));
    const preset = TASK_PRESET_BY_KEY.get(activePresetKey.value);
    const title = options.title || (preset ? `${preset.label}任务` : '自定义任务');
    const successCount = snapshot.filter((row) => row.status === '成功').length;
    const partialCount = snapshot.filter((row) => row.status === '部分完成').length;
    const failedCount = snapshot.filter((row) => ['失败', '已停止'].includes(row.status)).length;
    const pendingCount = Math.max(0, snapshot.length - successCount - partialCount - failedCount);
    const batchSucceeded = snapshot.length > 0
      && successCount === snapshot.length
      && partialCount === 0
      && failedCount === 0;
    log(batchSucceeded ? 'ok' : 'warn', batchSucceeded
      ? `任务完成：${title} — 成功 ${successCount} 个角色`
      : `任务批次结束：${title} — 成功 ${successCount}，部分完成 ${partialCount}，失败 ${failedCount}${pendingCount ? `，未完成 ${pendingCount}` : ''}`);
    recordRunHistory({
      kind: 'task-batch',
      title,
      startedAt,
      finishedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      accountCount: targets.length,
      taskCount: plannedTaskTypeCount,
      successCount,
      partialCount,
      failedCount,
      items: snapshot,
    });
    refreshRunHistory();
    running.value = false;
    activeRunTaskKeys.value = [];
    activeRunGroup.value = '';
    taskPaused.value = false;
    taskRunControl = null;
  }
}

function scrollToTaskGroup(groupKey) {
  const target = document.querySelector(`[data-task-group="${groupKey}"]`);
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  target?.scrollIntoView({ behavior, block: 'start' });
}

async function runSelectedGroup(groupKey) {
  const group = QUICK_ACTIVITY_GROUPS.find((item) => item.key === groupKey);
  if (!group || running.value) return false;
  const taskKeys = TASK_TYPES
    .filter((item) => item.group === groupKey && selectedTaskTypes.value.includes(item.key))
    .map((item) => item.key);
  if (!taskKeys.length) {
    log('warn', `${group.label}还没有勾选任务，请先在下方任务清单中勾选要执行的项目`);
    mobileTaskTab.value = groupKey === 'daily' ? 'daily' : 'activity';
    window.requestAnimationFrame(() => scrollToTaskGroup(groupKey));
    return false;
  }
  await run({
    taskKeys,
    title: `${group.label} · 我勾选的任务`,
    groupKey,
  });
  return true;
}

async function consumeRequestedGroupRun() {
  if (!shouldAutoRunRequestedGroup) return;
  const group = requestedRunGroup;
  await router.replace({ path: route.path });
  await runSelectedGroup(group);
}
</script>

<template>
  <div class="page-stack tasks-page">
    <section class="surface card task-quick-launcher" aria-labelledby="task-quick-launch-title">
      <div class="task-quick-launch-head">
        <div>
          <h2 id="task-quick-launch-title">快捷执行</h2>
          <p>只执行当前分组里已勾选的任务。</p>
        </div>
        <div class="task-quick-launch-account">
          <span>本次执行账号</span>
          <strong>{{ selected.length }} / {{ accounts.length }} 个角色</strong>
          <small>与首页同步</small>
        </div>
      </div>
      <div class="task-quick-launch-grid">
        <article
          v-for="group in quickActivityCards"
          :key="`quick-${group.key}`"
          class="task-quick-launch-card"
          :class="`tone-${group.key}`"
        >
          <div class="task-quick-launch-card-copy">
            <span class="task-quick-launch-icon" aria-hidden="true">{{ group.icon }}</span>
            <div>
              <strong>{{ group.label }}</strong>
              <em>已选 {{ group.selectedKeys.length }} / {{ group.totalCount }} 项</em>
            </div>
          </div>
          <button
            class="btn primary task-quick-launch-button"
            type="button"
            :disabled="running"
            @click="runSelectedGroup(group.key)"
          >
            {{ running && activeRunGroup === group.key ? '正在执行…' : group.selectedKeys.length ? '执行' : '先勾选任务' }}
          </button>
        </article>
      </div>
    </section>

    <div class="tasks-mobile">
      <nav class="mobile-task-tabs" aria-label="任务分类">
        <button
          v-for="item in MOBILE_TABS"
          :key="item.key"
          type="button"
          :class="{ active: mobileTaskTab === item.key }"
          @click="mobileTaskTab = item.key"
        >
          <span>{{ item.icon }}</span>
          <strong>{{ item.label }}</strong>
        </button>
      </nav>

      <div class="mobile-preset-strip" aria-label="常用任务组合">
        <button
          v-for="preset in TASK_PRESETS"
          :key="`mobile-preset-${preset.key}`"
          class="mobile-preset-chip"
          :class="[{ active: activePresetKey === preset.key }, preset.tone]"
          type="button"
          :disabled="running"
          @click="applyTaskPreset(preset)"
        >
          <strong>{{ preset.label }}</strong>
          <small>{{ preset.tasks.length }} 项</small>
        </button>
      </div>

      <div class="mobile-task-list">
        <details class="mobile-task-row mobile-role-row">
          <summary>
            <span class="mobile-task-icon">阵</span>
            <span class="mobile-task-summary">
              <strong>当前阵容</strong>
              <small>{{ selected.length }} / {{ accounts.length }} 个角色 · {{ running ? '任务执行中' : '点击展开选择' }}</small>
            </span>
            <span class="mobile-task-badge" :class="{ on: selected.length }">{{ selected.length }} 个</span>
            <span class="mobile-task-chevron">›</span>
          </summary>
          <div class="mobile-task-body">
            <div class="button-row mobile-task-actions">
              <button class="btn small" type="button" :disabled="connectionRefreshing || tokenRegeneratingAll" @click="refreshConnectionStatuses({ quiet: false })">
                {{ connectionRefreshing ? '检测中…' : '刷新连接' }}
              </button>
              <button class="btn small primary" type="button" :disabled="running || tokenRegeneratingAll || !accounts.length" @click="regenerateAllTokens">
                {{ tokenRegeneratingAll ? `续签中 ${tokenRegeneratingAccount}` : '全部重新生成 Token' }}
              </button>
              <a class="btn small" :href="importHref">重新登录 / Token</a>
              <button class="btn small" type="button" :disabled="running" @click="selectAll">全选</button>
              <button class="btn small" type="button" :disabled="running" @click="clearSelection">取消全选</button>
            </div>
            <div v-if="accounts.length" class="mobile-account-list">
              <article
                v-for="account in accounts"
                :key="accountKey(account)"
                class="mobile-account-card"
                :class="{ active: isSelected(account) }"
              >
                <label class="mobile-account-main">
                  <input type="checkbox" :checked="isSelected(account)" @change="toggle(account)" />
                  <span>
                    <strong>{{ account.name || '未命名角色' }}</strong>
                    <small>{{ account.server || '未知服务器' }} · roleId {{ account.roleId || '待识别' }}</small>
                  </span>
                </label>
                <div class="mobile-account-status">
                  <span class="pill" :class="connectionStatusClass(account)">{{ connectionStatusLabel(account) }}</span>
                  <span v-if="connectionState(account).locked" class="mobile-inline-note">{{ connectionHolderText(account) }}</span>
                  <span v-else-if="connectionState(account).error" class="mobile-inline-note err">{{ connectionState(account).error }}</span>
                  <button
                    v-if="connectionState(account).locked"
                    class="btn small danger"
                    type="button"
                    :disabled="connectionBusy[accountKey(account)] || running"
                    @click.stop="releaseAccountConnection(account)"
                  >
                    {{ connectionBusy[accountKey(account)] ? '处理中…' : '强制释放' }}
                  </button>
                  <button
                    class="btn small"
                    type="button"
                    :disabled="connectionBusy[accountKey(account)] || running"
                    @click.stop="reconnectAccount(account)"
                  >
                    {{ connectionBusy[accountKey(account)] ? '连接中…' : '重新连接' }}
                  </button>
                </div>
              </article>
            </div>
            <div v-else class="empty">还没有角色，请先导入 bin / Token。</div>
          </div>
        </details>

        <template v-if="mobileTaskTab === 'daily'">
          <details class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">案</span>
              <span class="mobile-task-summary">
                <strong>任务方案</strong>
                <small>{{ savedTaskPlans.length }} 个自定义方案 · 当前 {{ selectedTaskTypes.length }} 项任务{{ selectedTaskSkipStats.skippedAssignments ? ` · 跳过 ${selectedTaskSkipStats.skippedAssignments} 项已完成` : '' }}</small>
              </span>
              <span class="mobile-task-badge">{{ selectedTaskTypes.length }} 项</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <select v-model="activePlanId" class="select" :disabled="running" @change="changeTaskPlan">
                <option value="">标准任务清单（默认）</option>
                <option v-for="plan in savedTaskPlans" :key="plan.id" :value="plan.id">{{ plan.name }}</option>
              </select>
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="running" @click="beginSaveTaskPlanAs">保存为新方案</button>
                <button class="btn small" type="button" :disabled="running || !activePlanId" @click="updateActiveTaskPlan">保存修改</button>
                <button class="btn small" type="button" :disabled="running || !activePlanId" @click="deleteActiveTaskPlan">{{ deletePlanArmed ? '确认删除' : '删除方案' }}</button>
                <button class="btn small" type="button" :disabled="running" @click="restoreStandardTaskPlan">恢复标准</button>
              </div>
              <div v-if="showPlanNameInput" class="mobile-task-inline-form">
                <input v-model="newPlanName" class="input" maxlength="40" placeholder="方案名称" :disabled="running" @keyup.enter="confirmSaveTaskPlan" />
                <button class="btn small primary" type="button" :disabled="running || !newPlanName.trim()" @click="confirmSaveTaskPlan">创建</button>
                <button class="btn small" type="button" :disabled="running" @click="cancelSaveTaskPlan">取消</button>
              </div>
              <p v-if="planFeedback" class="mobile-inline-note">{{ planFeedback }}</p>
            </div>
          </details>

          <details v-for="group in MOBILE_DAILY_GROUPS" :key="group.key" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">{{ taskGroupIcon(group) }}</span>
              <span class="mobile-task-summary">
                <strong>{{ group.title }}</strong>
                <small>{{ group.description }}</small>
              </span>
              <span class="mobile-task-badge">{{ selectedTaskCount(group.items) }}/{{ group.items.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="mobile-check-list">
                <div
                  v-for="definition in group.items"
                  :key="definition.key"
                  class="mobile-check-row"
                  :class="{
                    selected: isTaskSelected(definition.key),
                    'completed-skip': taskCompletionState(definition).allComplete,
                    'partially-completed': taskCompletionState(definition).partial,
                  }"
                >
                  <label class="mobile-check-content">
                    <input :checked="isTaskSelected(definition.key)" type="checkbox" :disabled="running" @change="setTaskSelected(definition.key, $event.target.checked)" />
                    <span>
                      <strong>{{ definition.label }} <span class="pill" :class="taskExecutionClass(definition)">{{ taskExecutionLabel(definition) }}</span></strong>
                      <small>{{ definition.description }}</small>
                      <em
                        v-if="taskCompletionState(definition).label"
                        class="task-completion-note"
                        :class="{ partial: !taskCompletionState(definition).allComplete }"
                      >{{ taskCompletionState(definition).label }}</em>
                    </span>
                    <span class="pill" :class="taskCostClass(definition)">{{ definition.cost }}</span>
                  </label>
                  <div v-if="definition.key === 'recruit'" class="mobile-task-inline-form recruit-mobile-control">
                    <label :for="`mobile-card-recruit-${definition.key}`">招募次数</label>
                    <select :id="`mobile-card-recruit-${definition.key}`" v-model.number="dailyCounts[4]" class="select recruit-count-select" :disabled="running">
                      <option :value="1">1 次（首次免费）</option>
                      <option :value="2">2 次（第 2 次消耗招募令）</option>
                    </select>
                  </div>
                </div>
              </div>
              <label v-if="group.key === 'daily' && isTaskSelected('arena')" class="mobile-task-inline-form arena-goal-mobile">
                <span>竞技场今日目标</span>
                <input v-model.number="arenaCount" class="input" type="number" min="1" max="99" :disabled="running" />
                <span>场</span>
              </label>
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="running" @click="selectDefaultTasks">恢复默认</button>
                <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, true)">全选本组</button>
                <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, false)">全不选</button>
              </div>
            </div>
          </details>

          <details v-if="selectedWeeklyTasks.length" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">周</span>
              <span class="mobile-task-summary">
                <strong>周活动进度</strong>
                <small>{{ selectedWeeklyTasks.length }} 项已选 · 零价物品只读；四圣宝珠默认不买</small>
              </span>
              <span class="mobile-task-badge">{{ weeklyLoading ? '读取中' : '查看' }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="weeklyLoading || running || !selected.length" @click="loadWeeklyProgress">
                  {{ weeklyLoading ? '读取中…' : '读取周活动进度' }}
                </button>
                <button class="btn small danger" type="button" :disabled="running" @click="setTaskGroupSelection(WEEKLY_TASK_GROUP, false)">取消本组执行</button>
              </div>
              <div class="daily-safety-note">免费物品只认 price=0；四圣宝珠碎片默认不买，只有手动开启后才会用盐锭购买 1 次。</div>
              <div class="market-refresh-config">
                <label>
                  <input v-model="legionPearlBuy" type="checkbox" :disabled="running" />
                  <span>购买俱乐部商店「四圣宝珠碎片」{{ legionPearlBuy ? '（已开启）' : '（默认不买）' }}</span>
                </label>
              </div>
              <div class="monthly-activity-list">
                <div v-for="item in selectedWeeklyTasks" :key="`weekly-mobile-${item.key}`" class="daily-task-row monthly-activity-row selected">
                  <div class="daily-task-main">
                    <span class="daily-task-copy">
                      <span class="daily-task-title">{{ item.label }}<span class="pill" :class="item.cost === '免费' ? 'ok' : 'warn'">{{ item.cost }}</span></span>
                      <span class="daily-task-desc">{{ item.description }}</span>
                    </span>
                  </div>
                  <div class="daily-task-progress monthly-progress"><span>当前状态</span><strong>{{ weeklyTaskStatus(item) }}</strong></div>
                  <div class="daily-task-action">
                    <button class="btn small danger" type="button" :disabled="running" @click="setTaskSelected(item.key, false)">取消执行</button>
                  </div>
                </div>
              </div>
            </div>
          </details>

          <details class="mobile-task-row daily-status-mobile">
            <summary>
              <span class="mobile-task-icon">况</span>
              <span class="mobile-task-summary">
                <strong>每日任务运行情况</strong>
                <small>{{ dailyMakeupRunning ? '正在补全已勾选任务…' : `${dailyStatusLoadedCount}/${selected.length} 个角色已检测 · ${formatDailyStatusTime(dailyStatusLatestAt)}` }}</small>
              </span>
              <span class="mobile-task-badge" :class="{ on: dailyStatusLoadedCount || selectedDailyMakeupCount }">{{ dailyMakeupRunning ? '补全中' : selectedDailyMakeupCount ? `已选 ${selectedDailyMakeupCount}` : `${dailyStatusLoadedCount} 个` }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="dailyLoading || running || !selected.length" @click="loadDailyProgress">
                  {{ dailyLoading ? '检测中…' : '立即检测' }}
                </button>
              </div>
              <div v-if="selected.length" class="daily-makeup-toolbar">
                <div class="daily-makeup-toolbar-copy">
                  <strong>{{ dailyMakeupSummaryTitle }}</strong>
                  <span>{{ dailyMakeupSummaryDetail }}</span>
                </div>
                <div class="button-row">
                  <button class="btn small" type="button" :disabled="dailyLoading || running || !fillableDailyMakeupCount" @click="selectAllFillableDailyTasks">全选可补全</button>
                  <button class="btn small" type="button" :disabled="running || !selectedDailyMakeupCount" @click="clearDailyMakeupSelection">清空勾选</button>
                  <button class="btn small primary daily-makeup-run" type="button" :disabled="dailyLoading || running || !selectedDailyMakeupCount" @click="runDailyMakeup">
                    {{ dailyMakeupRunning ? '补全中…' : `一键补全（${selectedDailyMakeupCount}）` }}
                  </button>
                </div>
              </div>
              <div class="mobile-inline-note">勾选未完成任务后点击“一键补全”；仅执行勾选项，已完成任务会自动移出勾选。</div>
              <div v-if="!selected.length" class="empty">请先选择角色</div>
              <div v-else class="daily-status-account-list">
                <article v-for="accountStatus in dailyStatusAccounts" :key="accountStatus.key" class="daily-status-account">
                  <header>
                    <strong>{{ accountStatus.name }}</strong>
                    <span class="pill" :class="{ ok: accountStatus.completedCount === accountStatus.totalCount, warn: accountStatus.completedCount < accountStatus.totalCount }">
                      {{ accountStatus.completedCount }}/{{ accountStatus.totalCount }}
                    </span>
                  </header>
                  <p v-if="accountStatus.error" class="daily-status-error">{{ accountStatus.error }}</p>
                  <p v-else-if="!accountStatus.snapshot" class="daily-status-empty">等待自动检测</p>
                  <div v-else class="daily-status-task-list">
                    <template v-for="task in accountStatus.tasks" :key="task.id">
                      <label
                        v-if="task.fillable"
                        class="daily-status-task selectable"
                        :class="{ selected: isDailyMakeupSelected(accountStatus.key, task.id) }"
                        :title="task.fillHint"
                      >
                        <input
                          type="checkbox"
                          :checked="isDailyMakeupSelected(accountStatus.key, task.id)"
                          :disabled="dailyLoading || running"
                          @change="setDailyMakeupSelected(accountStatus.key, task.id, $event.target.checked)"
                        />
                        <span class="daily-status-task-label">
                          <span class="daily-status-task-text">{{ task.label }}</span>
                          <em v-if="task.badgeText" class="daily-status-badge" :class="task.badgeTone">{{ task.badgeText }}</em>
                        </span>
                        <strong>{{ task.statusText }}</strong>
                      </label>
                      <div
                        v-else
                        class="daily-status-task"
                        :class="{ complete: task.complete, unavailable: !task.complete }"
                        :title="task.fillHint"
                      >
                        <span class="daily-status-state-mark" aria-hidden="true">{{ task.complete ? '✓' : '·' }}</span>
                        <span class="daily-status-task-label">
                          <span class="daily-status-task-text">{{ task.label }}</span>
                          <em v-if="task.badgeText" class="daily-status-badge" :class="task.badgeTone">{{ task.badgeText }}</em>
                        </span>
                        <strong>{{ task.statusText }}</strong>
                      </div>
                    </template>
                  </div>
                </article>
              </div>
            </div>
          </details>

          <details v-if="selectedDailyTasks.length" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">补</span>
              <span class="mobile-task-summary">
                <strong>每日任务补差</strong>
                <small>{{ dailyMode === 'fill' ? '按各角色缺口自动补齐' : '自定义每项执行数量' }} · {{ selectedDailyTasks.length }} 项</small>
              </span>
              <span class="mobile-task-badge">{{ dailyMode === 'fill' ? '补齐' : '自定义' }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="dailyLoading || running || !selected.length" @click="loadDailyProgress">
                  {{ dailyLoading ? '读取中…' : '读取每日进度' }}
                </button>
              </div>
              <div class="daily-mode-tabs" role="group" aria-label="执行量模式">
                <button type="button" :class="{ active: dailyMode === 'fill' }" @click="dailyMode = 'fill'">
                  <strong>补齐到完成</strong><span>按当前缺口执行</span>
                </button>
                <button type="button" :class="{ active: dailyMode === 'custom' }" @click="dailyMode = 'custom'">
                  <strong>自定义数量</strong><span>逐项填写执行量</span>
                </button>
              </div>
              <div class="daily-safety-note">带消耗标记的任务会真实扣除资源，执行前请确认。</div>
              <div class="daily-task-list">
                <div v-for="item in selectedDailyTasks" :key="item.key" class="daily-task-row selected" :class="{ 'has-cost': taskCostClass(item) === 'warn' }">
                  <div class="daily-task-main">
                    <span class="daily-task-copy">
                      <span class="daily-task-title">
                        {{ item.label }}
                        <span class="pill" :class="taskCostClass(item)">{{ item.daily.cost }}</span>
                      </span>
                      <span class="daily-task-desc">{{ item.description }}</span>
                    </span>
                  </div>
                  <div class="daily-task-progress">
                    <span>当前进度</span>
                    <strong>{{ progressSummary(item.daily) }}</strong>
                  </div>
                  <div v-if="item.action === 13" class="daily-task-action daily-quantity arena-count-setting">
                    <span>今日目标</span>
                    <div class="daily-stepper">
                      <input v-model.number="arenaCount" class="input" type="number" min="1" max="99" :disabled="running" />
                      <span>场</span>
                    </div>
                  </div>
                  <div v-else-if="item.action === 4" class="daily-task-action daily-quantity recruit-count-setting">
                    <span>招募次数</span>
                    <select v-model.number="dailyCounts[4]" class="select recruit-count-select" :disabled="running">
                      <option :value="1">1 次（首次免费）</option>
                      <option :value="2">2 次（第 2 次消耗招募令）</option>
                    </select>
                  </div>
                  <div v-else-if="dailyMode === 'fill'" class="daily-task-action">
                    {{ item.action === 7 ? '默认开箱 10 个' : '自动补齐缺口' }}
                  </div>
                  <div v-else class="daily-task-action daily-quantity">
                    <span>{{ item.daily.quantityLabel }}</span>
                    <div class="daily-stepper">
                      <input
                        v-model.number="dailyCounts[item.action]"
                        class="input"
                        type="number"
                        min="1"
                        :max="item.daily.maxQuantity"
                        :disabled="running"
                      />
                      <span>{{ item.daily.quantityUnit || item.daily.unit }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </details>
        </template>

        <template v-else-if="mobileTaskTab === 'club'">
          <details class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">俱</span>
              <span class="mobile-task-summary">
                <strong>俱乐部任务</strong>
                <small>签到与免费 BOSS 挑战 · {{ selectedTaskCount(MOBILE_CLUB_TASKS) }} / {{ MOBILE_CLUB_TASKS.length }} 项已选</small>
              </span>
              <span class="mobile-task-badge">{{ selectedTaskCount(MOBILE_CLUB_TASKS) }} 项</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="mobile-check-list">
                <div v-for="definition in MOBILE_CLUB_TASKS" :key="definition.key" class="mobile-check-row" :class="{ selected: isTaskSelected(definition.key) }">
                  <label class="mobile-check-content">
                    <input :checked="isTaskSelected(definition.key)" type="checkbox" :disabled="running" @change="setTaskSelected(definition.key, $event.target.checked)" />
                    <span>
                      <strong>{{ definition.label }} <span class="pill" :class="taskExecutionClass(definition)">{{ taskExecutionLabel(definition) }}</span></strong>
                      <small>{{ definition.description }}</small>
                    </span>
                    <span class="pill" :class="taskCostClass(definition)">{{ definition.cost }}</span>
                  </label>
                </div>
              </div>
            </div>
          </details>
        </template>

        <template v-else-if="mobileTaskTab === 'activity'">
          <details v-for="group in MOBILE_ACTIVITY_GROUPS" :key="group.key" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">{{ taskGroupIcon(group) }}</span>
              <span class="mobile-task-summary">
                <strong>{{ group.title }}</strong>
                <small>{{ group.description }}</small>
              </span>
              <span class="mobile-task-badge">{{ selectedTaskCount(group.items) }}/{{ group.items.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="mobile-check-list">
                <div
                  v-for="definition in group.items"
                  :key="definition.key"
                  class="mobile-check-row"
                  :class="{
                    selected: isTaskSelected(definition.key),
                    'completed-skip': taskCompletionState(definition).allComplete,
                    'partially-completed': taskCompletionState(definition).partial,
                  }"
                >
                  <label class="mobile-check-content">
                    <input :checked="isTaskSelected(definition.key)" type="checkbox" :disabled="running" @change="setTaskSelected(definition.key, $event.target.checked)" />
                    <span>
                      <strong>{{ definition.label }} <span class="pill" :class="taskExecutionClass(definition)">{{ taskExecutionLabel(definition) }}</span></strong>
                      <small>{{ definition.description }}</small>
                      <em
                        v-if="taskCompletionState(definition).label"
                        class="task-completion-note"
                        :class="{ partial: !taskCompletionState(definition).allComplete }"
                      >{{ taskCompletionState(definition).label }}</em>
                    </span>
                    <span class="pill" :class="taskCostClass(definition)">{{ definition.cost }}</span>
                  </label>
                </div>
              </div>
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="running" @click="selectDefaultTasks">恢复默认</button>
                <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, true)">全选本组</button>
                <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, false)">全不选</button>
              </div>
            </div>
          </details>

          <details v-if="isTaskSelected('trivia') || studyAnswerFeedback.length" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">答</span>
              <span class="mobile-task-summary">
                <strong>答题反馈与补录</strong>
                <small>{{ studyAnswerFeedback.length ? studyAnswerFeedback.length + ' 道题等待补录' : '未匹配题目会安全暂停，不会猜答案' }}</small>
              </span>
              <span class="mobile-task-badge" :class="studyAnswerFeedback.length ? 'on' : ''">{{ studyAnswerFeedback.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body study-feedback-list">
              <p v-if="studyFeedbackMessage" class="mobile-inline-note">{{ studyFeedbackMessage }}</p>
              <p v-if="!studyAnswerFeedback.length" class="mobile-inline-note">题库中没有匹配到题目时，程序会在提交答案和领取奖励前暂停，并把题目显示在这里。</p>
              <article v-for="entry in studyAnswerFeedback" :key="entry.key" class="study-feedback-entry">
                <strong>{{ entry.question }}</strong>
                <div v-if="entry.options.length" class="study-feedback-options">
                  <button v-for="(option, index) in entry.options" :key="`${entry.key}-${index}`" type="button" class="btn small" :class="{ primary: Number(studyFeedbackAnswers[entry.key]) === index + 1 }" @click="setStudyFeedbackOption(entry, index + 1)">
                    {{ index + 1 }}. {{ option }}
                  </button>
                </div>
                <label v-else class="study-feedback-number">
                  正确选项序号
                  <input v-model.number="studyFeedbackAnswers[entry.key]" class="input" type="number" min="1" max="8" />
                </label>
                <div class="button-row">
                  <button class="btn small primary" type="button" @click="submitStudyFeedback(entry)">保存并补录</button>
                  <button class="btn small" type="button" @click="ignoreStudyFeedback(entry)">忽略本题</button>
                </div>
              </article>
            </div>
          </details>

          <details v-if="selectedMonthlyTasks.length" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">月</span>
              <span class="mobile-task-summary">
                <strong>月度补齐</strong>
                <small>{{ selectedMonthlyTasks.length }} 项活动 · 按真实剩余进度补齐</small>
              </span>
              <span class="mobile-task-badge">{{ monthlyLoading ? '读取中' : '查看' }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="monthlyLoading || running || !selected.length" @click="loadMonthlyProgress">
                  {{ monthlyLoading ? '读取中…' : '读取月度进度' }}
                </button>
              </div>
              <div class="daily-safety-note">普通捕获与咸神争霸独立执行，不会因为勾选一项而联动另一项。</div>
              <div class="monthly-activity-list">
                <div v-for="item in selectedMonthlyTasks" :key="item.key" class="daily-task-row monthly-activity-row selected">
                  <div class="daily-task-main">
                    <span class="daily-task-copy">
                      <span class="daily-task-title">
                        {{ item.label }}
                        <span class="pill" :class="item.action === 'normalCapture' ? 'ok' : 'warn'">
                          {{ item.action === 'normalCapture' ? '仅 type=1' : '慢慢打' }}
                        </span>
                      </span>
                      <span class="daily-task-desc">{{ item.description }}</span>
                    </span>
                  </div>
                  <div class="daily-task-progress monthly-progress">
                    <span>当前进度</span>
                    <strong>{{ monthlyProgressSummary(item) }}</strong>
                    <div class="monthly-progress-track" aria-hidden="true">
                      <i :style="{ width: monthlyPercent(item) + '%' }"></i>
                    </div>
                  </div>
                  <div class="daily-task-action">{{ monthlyActionText(item) }}</div>
                </div>
              </div>
            </div>
          </details>

          <details v-if="isTaskSelected('blackmarket')" class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">市</span>
              <span class="mobile-task-summary">
                <strong>黑市价格购买表</strong>
                <small>{{ enabledBlackMarketRuleCount }} 项已配置 · {{ blackMarketMustBuyCount }} 项必买 · 按实时价格和折扣判断</small>
              </span>
              <span class="mobile-task-badge">{{ enabledBlackMarketRuleCount }} 条</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="running" @click="resetBlackMarketConfig">恢复默认规则</button>
                <button class="btn small" type="button" :disabled="blackMarketLoading || running || !selected.length" @click="loadBlackMarketProgress">
                  {{ blackMarketLoading ? '读取中…' : '读取当前黑市' }}
                </button>
              </div>
              <div class="market-refresh-config">
                <label>
                  <input v-model="blackMarketConfig.refreshAfterPurchase" type="checkbox" :disabled="running" />
                  <span>购买成功后使用免费刷新</span>
                </label>
                <div class="market-refresh-count">
                  <span>刷新次数</span>
                  <input
                    v-model.number="blackMarketConfig.refreshTimes"
                    class="input"
                    type="number"
                    min="0"
                    max="1"
                    :disabled="running || !blackMarketConfig.refreshAfterPurchase"
                  />
                </div>
              </div>
              <div class="daily-safety-note">勾选“必买”后不考虑折扣；也可以设置折扣上限或价格上限。任一条件满足且该商品今日未购买时执行购买。</div>
              <div class="market-rule-summary">
                <span>商品 {{ blackMarketGoods.length }}</span>
                <span>已配置 {{ blackMarketConfiguredCount }}</span>
                <span>必买 {{ blackMarketMustBuyCount }}</span>
                <span>折扣 {{ blackMarketDiscountCount }}</span>
                <span>价格 {{ blackMarketPriceCount }}</span>
              </div>
              <div class="market-rule-table">
                <div class="market-rule-header"><span>商品与参考价</span><span>当前黑市</span><span>必买</span><span>折扣上限</span><span>价格上限</span><span>判断</span></div>
                <div v-for="goods in blackMarketGoods" :key="goods.id" class="market-rule-row" :class="{ enabled: blackMarketConfig.rules[goods.id].mustBuy || blackMarketConfig.rules[goods.id].discountFold > 0 || blackMarketConfig.rules[goods.id].maxPrice > 0 }">
                  <div class="market-goods-main">
                    <span class="market-goods-id">#{{ goods.id }}</span>
                    <span class="market-goods-copy">
                      <input v-model="blackMarketConfig.catalog[goods.id].name" class="market-name-input" maxlength="40" :disabled="running" />
                      <span class="market-catalog-inputs">
                        <label>数量 <input v-model.number="blackMarketConfig.catalog[goods.id].amount" class="input" type="number" min="1" :disabled="running" /></label>
                        <label>参考原价 <input v-model.number="blackMarketConfig.catalog[goods.id].basePrice" class="input" type="number" min="0" :disabled="running" /></label>
                      </span>
                    </span>
                  </div>
                  <div class="market-current-offer"><span>当前黑市</span><strong>{{ blackMarketOfferSummary(goods) }}</strong></div>
                  <label class="market-bool"><input v-model="blackMarketConfig.rules[goods.id].mustBuy" type="checkbox" :disabled="running" /><span>必买</span></label>
                  <select v-model.number="blackMarketConfig.rules[goods.id].discountFold" class="select market-fold-select" :disabled="running"><option :value="0">不使用</option><option v-for="fold in 9" :key="fold" :value="fold">{{ fold }}折</option></select>
                  <label class="market-threshold"><span>≤</span><input v-model.number="blackMarketConfig.rules[goods.id].maxPrice" class="input" type="number" min="0" :disabled="running" /><span>货币</span></label>
                  <div class="market-decision" :class="{ buy: blackMarketDecision(goods) === '本次购买' }"><span>{{ describeBlackMarketRule(blackMarketConfig.rules[goods.id]) }}</span><strong>{{ blackMarketDecision(goods) }}</strong></div>
                </div>
              </div>
            </div>
          </details>
        </template>

        <template v-else>
          <details class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">自</span>
              <span class="mobile-task-summary">
                <strong>自动领取与守护</strong>
                <small>挂机、盐罐、功法与免费活动会按设置自动执行</small>
              </span>
              <span class="mobile-task-badge">{{ automationGroups.filter((group) => group.enabled).length }} 项开启</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="automationChecking.hangup || automationChecking.salt || automationChecking.legacy || automationChecking.activityFree" @click="checkAllAutomation">
                  执行全部已开启项目
                </button>
              </div>
              <div class="automation-system-options">
                <label><input v-model="automationSettings.notificationsEnabled" type="checkbox" /><span>后台失败通知</span></label>
                <label><input v-model="automationSettings.dailySummaryEnabled" type="checkbox" /><span>每日汇总通知</span></label>
              </div>
            </div>
          </details>

          <details
            v-for="group in automationGroups"
            :key="group.kind"
            class="mobile-task-row"
            @change="persistAutomationSettings"
          >
            <summary>
              <span class="mobile-task-icon">{{ group.kind === 'hangup' ? '挂' : group.kind === 'salt' ? '罐' : group.kind === 'legacy' ? '功' : '活' }}</span>
              <span class="mobile-task-summary">
                <strong>{{ group.title }}</strong>
                <small>{{ group.enabled ? formatScheduleTime(group.schedule?.nextDueAt) : '自动执行已关闭' }}</small>
              </span>
              <span class="mobile-task-badge" :class="{ on: group.enabled }">{{ group.enabled ? '已开启' : '已关闭' }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <label class="mobile-automation-toggle">
                <input :checked="group.enabled" type="checkbox" @change="setAutomationEnabled(group.kind, $event.target.checked)" />
                <span>{{ group.enabled ? '已开启自动执行' : '开启自动执行' }}</span>
              </label>
              <p class="mobile-inline-note">{{ group.description }}</p>
              <div v-if="group.kind === 'hangup'" class="automation-controls">
                <label class="automation-inline-field">
                  每隔
                  <input v-model.number="automationSettings.hangupIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
                  小时领取挂机奖励
                </label>
              </div>
              <div v-else-if="group.kind === 'salt'" class="automation-controls">
                <label class="automation-inline-field">
                  每隔
                  <input v-model.number="automationSettings.saltCheckIntervalMinutes" class="input" type="number" min="5" max="720" :disabled="!group.enabled" />
                  分钟重启一次，重置为 8 小时
                </label>
                <label class="automation-subswitch">
                  <input v-model="automationSettings.saltOnlyRenew" type="checkbox" :disabled="!group.enabled" />
                  <span>重启后不领取罐子</span>
                </label>
              </div>
              <div v-else-if="group.kind === 'legacy'" class="automation-controls">
                <label class="automation-inline-field">
                  每
                  <input v-model.number="automationSettings.legacyIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
                  小时领取一次
                </label>
              </div>
              <div v-else class="automation-controls">
                <label class="automation-inline-field">
                  每
                  <input v-model.number="automationSettings.activityFreeIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
                  小时领取免费活动
                </label>
                <span class="automation-note">只处理 price=0 的物品和免费通行证，领取后回读确认</span>
              </div>
              <div class="automation-panel-footer">
                <div>
                  <span>{{ group.enabled ? '下次自动执行' : '运行状态' }}</span>
                  <strong>{{ group.enabled ? formatScheduleTime(group.schedule?.nextDueAt) : '自动执行已关闭' }}</strong>
                </div>
                <button class="btn small" type="button" :disabled="!group.enabled || automationChecking[group.kind] || group.schedule?.running" @click="checkAutomation(group.kind)">
                  {{ automationChecking[group.kind] || group.schedule?.running ? group.runningLabel : group.actionLabel }}
                </button>
              </div>
              <details v-if="group.schedule?.accounts?.length" class="automation-account-details">
                <summary>{{ group.schedule.accounts.length }} 个角色状态</summary>
                <div class="automation-account-list">
                  <div v-for="item in group.schedule.accounts" :key="item.key" class="automation-account-row">
                    <div>
                      <strong>{{ item.name }}</strong>
                      <span>{{ item.message }}</span>
                    </div>
                    <span class="pill" :class="automationStatusClass(group, item.status)">{{ automationStatusLabel(group, item.status) }}</span>
                  </div>
                </div>
              </details>
            </div>
          </details>

          <details class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">果</span>
              <span class="mobile-task-summary">
                <strong>执行结果</strong>
                <small>{{ results.length ? results.length + ' 个角色有记录' : '还没有执行任务' }}</small>
              </span>
              <span class="mobile-task-badge">{{ results.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" @click="results.splice(0)">清空结果</button>
              </div>
              <div v-if="results.length" class="mobile-result-list">
                <article v-for="row in results" :key="row.key" class="mobile-result-card">
                  <div><strong>{{ row.name }}</strong><span class="pill" :class="{ ok: row.status === '成功', err: row.status === '失败', warn: row.status === '执行中' || row.status === '部分完成' }">{{ row.status }}</span></div>
                  <p>{{ row.detail }}</p>
                </article>
              </div>
              <div v-else class="empty">还没有执行任务</div>
            </div>
          </details>

          <details class="mobile-task-row run-history-section">
            <summary>
              <span class="mobile-task-icon">史</span>
              <span class="mobile-task-summary">
                <strong>执行历史</strong>
                <small>{{ runHistory.length ? `已保存 ${runHistory.length} 次本机记录` : '完成任务后会自动保存' }}</small>
              </span>
              <span class="mobile-task-badge">{{ runHistory.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" :disabled="!runHistory.length" @click="clearHistory">清空历史</button>
              </div>
              <RunHistoryList :items="runHistory" :limit="10" />
            </div>
          </details>

          <details class="mobile-task-row">
            <summary>
              <span class="mobile-task-icon">志</span>
              <span class="mobile-task-summary">
                <strong>运行日志</strong>
                <small>{{ logs.length ? logs.length + ' 条记录' : '等待操作' }}</small>
              </span>
              <span class="mobile-task-badge">{{ logs.length }}</span>
              <span class="mobile-task-chevron">›</span>
            </summary>
            <div class="mobile-task-body">
              <div class="button-row mobile-task-actions">
                <button class="btn small" type="button" @click="clearLogs">清空日志</button>
              </div>
              <div class="log"><div v-if="!logs.length" class="muted">等待操作…</div><div v-for="item in logs" :key="item.id" class="log-line" :class="item.level">{{ item.message }}</div></div>
            </div>
          </details>
        </template>
      </div>

      <div class="mobile-run-dock">
        <div>
          <strong>{{ dailyMakeupRunning ? `每日补全 · ${selected.length} 个角色` : mobileRunSummary }}</strong>
          <span>{{ blockingReasons[0] || (dailyMakeupRunning ? '只补全已勾选的未完成任务；停止会在当前命令结束后生效' : running ? (taskPaused ? '长任务已暂停，等待继续' : `按 ${selectedWechatCount} 个微信号并行执行`) : selectedTaskSkipStats.skippedAssignments ? `预计跳过 ${selectedTaskSkipStats.skippedAssignments} 项已完成，连接后按角色再次核对` : (selectedUnknownWechatCount ? `${selectedUnknownWechatCount} 个角色缺少 UID，已统一串行` : '每个微信号同时只连接 1 个角色')) }}</span>
        </div>
        <span class="mobile-concurrency-count">
          <span>微信号并发</span>
          <strong>{{ selectedWechatCount }}</strong>
        </span>
        <div class="mobile-run-buttons">
          <button class="btn primary" type="button" :disabled="!canRun" @click="run">
            {{ dailyMakeupRunning ? '补全中…' : running ? '执行中…' : '执行全部' }}
          </button>
          <button v-if="running && canPauseLongTask" class="btn small" type="button" @click="taskPaused ? resumeLongTask() : pauseLongTask()">
            {{ taskPaused ? '继续' : '暂停' }}
          </button>
          <button v-if="running" class="btn small danger" type="button" :disabled="taskStopRequested" @click="stopRunningTasks">
            {{ taskStopRequested ? '停止中' : '停止' }}
          </button>
        </div>
      </div>
    </div>

    <div class="tasks-desktop">
    <div class="page-heading">
      <div>
        <h1 class="page-title">任务设置</h1>
      </div>
      <RouterLink class="btn" to="/admin/dashboard">返回控制台</RouterLink>
    </div>

    <section class="task-workspace">
      <div class="task-main-column">
        <section class="surface card task-account-card">
          <div class="section-head">
            <h2 class="section-title">选择角色</h2>
            <div class="button-row">
              <button class="btn small" :disabled="connectionRefreshing || tokenRegeneratingAll" @click="refreshConnectionStatuses({ quiet: false })">
                {{ connectionRefreshing ? '检测中…' : '刷新连接' }}
              </button>
              <button class="btn small primary" type="button" :disabled="running || tokenRegeneratingAll || !accounts.length" @click="regenerateAllTokens">
                {{ tokenRegeneratingAll ? `续签中 ${tokenRegeneratingAccount}` : '全部重新生成 Token' }}
              </button>
              <a class="btn small" :href="importHref">重新登录 / Token</a>
              <button class="btn small" @click="selectAll">全选</button>
              <button class="btn small" @click="clearSelection">取消</button>
            </div>
          </div>
          <div class="connection-help">
            连接占用表示角色正在执行任务。先等待当前任务结束；如果确认任务已卡死，再强制释放并重新连接。
          </div>
          <div v-if="accounts.length" class="account-list">
            <div
              v-for="account in accounts"
              :key="accountKey(account)"
              class="account-item account-item-with-connection"
              :class="{ active: isSelected(account) }"
            >
              <label class="account-select-line">
                <input type="checkbox" :checked="isSelected(account)" @change="toggle(account)" />
                <span>{{ account.name || '未命名角色' }}</span>
                <span class="account-meta">{{ account.server || '' }}</span>
              </label>
              <div class="account-connection-row">
                <span class="pill" :class="connectionStatusClass(account)">{{ connectionStatusLabel(account) }}</span>
                <span v-if="connectionState(account).locked" class="connection-holder">{{ connectionHolderText(account) }}</span>
                <span v-else-if="connectionState(account).error" class="connection-holder err">{{ connectionState(account).error }}</span>
                <button
                  v-if="connectionState(account).locked"
                  class="btn small danger"
                  type="button"
                  :disabled="connectionBusy[accountKey(account)] || running"
                  @click.stop="releaseAccountConnection(account)"
                >
                  {{ connectionBusy[accountKey(account)] ? '处理中…' : '强制释放' }}
                </button>
                <button
                  class="btn small"
                  type="button"
                  :disabled="connectionBusy[accountKey(account)] || running"
                  @click.stop="reconnectAccount(account)"
                >
                  {{ connectionBusy[accountKey(account)] ? '连接中…' : '重新连接' }}
                </button>
              </div>
            </div>
          </div>
          <div v-else class="empty">还没有角色，请先添加 Token。</div>
        </section>

        <section class="surface card task-picker-card">
          <div class="section-head task-picker-head">
            <div>
              <h2 class="section-title">逐项任务</h2>
              <div class="muted">标有“后台可自动”的任务可在下方设置周期；“仅手动”任务不会进入后台常驻调度；今日已完成的每日任务会在执行前按角色自动跳过。</div>
            </div>
            <div class="button-row">
              <button class="btn small" type="button" :disabled="running" @click="scrollToAutomation">自动任务</button>
              <button class="btn small" type="button" :disabled="running" @click="selectDefaultTasks">恢复默认</button>
              <button class="btn small" type="button" :disabled="running" @click="selectAllTasks">全选</button>
              <button class="btn small" type="button" :disabled="running" @click="clearTaskSelection">全不选</button>
            </div>
          </div>
          <div class="task-picker-toolbar">
            <div class="task-preset-row" aria-label="常用任务组合">
              <div class="task-preset-heading">
                <strong>常用组合</strong>
                <span>一键选择整组任务，修改后可另存为方案</span>
              </div>
              <div class="task-preset-grid">
                <button
                  v-for="preset in TASK_PRESETS"
                  :key="preset.key"
                  class="task-preset-card"
                  :class="[{ active: activePresetKey === preset.key }, preset.tone]"
                  type="button"
                  :disabled="running"
                  @click="applyTaskPreset(preset)"
                >
                  <strong>{{ preset.label }} <span>{{ preset.tasks.length }} 项</span></strong>
                  <small>{{ preset.description }}</small>
                </button>
              </div>
            </div>
            <div class="task-filter-row">
              <label class="task-search-field">
                <span>搜索任务</span>
                <input v-model.trim="taskSearch" type="search" placeholder="例如：钓鱼、签到、爬塔" autocomplete="off" />
              </label>
              <div class="task-filter-chips" role="group" aria-label="任务筛选">
                <button
                  v-for="filter in TASK_FILTERS"
                  :key="filter.key"
                  type="button"
                  :class="{ active: taskFilter === filter.key }"
                  @click="taskFilter = filter.key"
                >{{ filter.label }}</button>
              </div>
              <span class="task-filter-count">显示 {{ filteredTaskCount }} / {{ TASK_TYPES.length }} 项</span>
              <button
                v-if="taskSearch || taskFilter !== 'all'"
                class="btn small task-filter-reset"
                type="button"
                @click="resetTaskFilters"
              >重置筛选</button>
            </div>
          </div>
          <div class="task-groups">
            <section v-for="group in filteredTaskGroups" :key="group.key" class="task-group-card" :data-task-group="group.key">
              <div class="task-group-head">
                <div>
                  <strong>{{ group.title }}</strong>
                  <span>{{ group.description }}</span>
                </div>
                <div class="task-group-actions">
                  <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, true)">全选本组</button>
                  <button class="btn small" type="button" :disabled="running" @click="setTaskGroupSelection(group, false)">全不选</button>
                </div>
              </div>
              <div class="task-type-list">
                <div
                  v-for="definition in group.items"
                  :key="definition.key"
                  class="task-type-option"
                  :class="{
                    selected: isTaskSelected(definition.key),
                    'completed-skip': taskCompletionState(definition).allComplete,
                    'partially-completed': taskCompletionState(definition).partial,
                  }"
                >
                  <label class="task-type-main">
                    <input :checked="isTaskSelected(definition.key)" type="checkbox" :disabled="running" @change="setTaskSelected(definition.key, $event.target.checked)" />
                    <span>
                      <strong>
                        {{ definition.label }}
                        <span class="pill" :class="taskCostClass(definition)">{{ definition.cost }}</span>
                        <span class="pill" :class="taskExecutionClass(definition)">{{ taskExecutionLabel(definition) }}</span>
                      </strong>
                      <small>{{ definition.description }}</small>
                      <em
                        v-if="taskCompletionState(definition).label"
                        class="task-completion-note"
                        :class="{ partial: !taskCompletionState(definition).allComplete }"
                      >{{ taskCompletionState(definition).label }}</em>
                    </span>
                  </label>
                  <div v-if="definition.key === 'recruit'" class="task-inline-control">
                    <label :for="`task-card-recruit-${definition.key}`">招募次数</label>
                    <select :id="`task-card-recruit-${definition.key}`" v-model.number="dailyCounts[4]" class="select recruit-count-select" :disabled="running">
                      <option :value="1">1 次（首次免费）</option>
                      <option :value="2">2 次（第 2 次消耗招募令）</option>
                    </select>
                  </div>
                </div>
              </div>
            </section>
            <div v-if="!filteredTaskGroups.length" class="empty task-filter-empty">没有匹配的任务，换个关键词或筛选条件试试。</div>
          </div>
        </section>

        <section class="surface card daily-status-card">
          <div class="section-head daily-status-head">
            <div>
              <h2 class="section-title">每日任务运行情况</h2>
              <div class="muted">自动读取所选角色的游戏任务进度；勾选未完成项目后可直接补全，绿色表示已完成。</div>
            </div>
            <div class="button-row">
              <span class="daily-status-time">{{ formatDailyStatusTime(dailyStatusLatestAt) }}</span>
              <button class="btn small" type="button" :disabled="dailyLoading || running || !selected.length" @click="loadDailyProgress">
                {{ dailyLoading ? '检测中…' : '立即检测' }}
              </button>
            </div>
          </div>
          <div v-if="selected.length" class="daily-makeup-toolbar">
            <div class="daily-makeup-toolbar-copy">
              <strong>{{ dailyMakeupSummaryTitle }}</strong>
              <span>{{ dailyMakeupSummaryDetail }}</span>
            </div>
            <div class="button-row">
              <button class="btn small" type="button" :disabled="dailyLoading || running || !fillableDailyMakeupCount" @click="selectAllFillableDailyTasks">全选可补全</button>
              <button class="btn small" type="button" :disabled="running || !selectedDailyMakeupCount" @click="clearDailyMakeupSelection">清空勾选</button>
              <button class="btn small primary daily-makeup-run" type="button" :disabled="dailyLoading || running || !selectedDailyMakeupCount" @click="runDailyMakeup">
                {{ dailyMakeupRunning ? '补全中…' : `一键补全（${selectedDailyMakeupCount}）` }}
              </button>
            </div>
          </div>
          <div v-if="!selected.length" class="empty">请先选择角色</div>
          <div v-else class="daily-status-account-list">
            <article v-for="accountStatus in dailyStatusAccounts" :key="accountStatus.key" class="daily-status-account">
              <header>
                <div>
                  <strong>{{ accountStatus.name }}</strong>
                  <span>{{ accountStatus.completedCount }} 项已完成 · 共 {{ accountStatus.totalCount }} 项</span>
                </div>
                <span class="pill" :class="{ ok: accountStatus.completedCount === accountStatus.totalCount, warn: accountStatus.completedCount < accountStatus.totalCount }">
                  {{ accountStatus.completedCount }}/{{ accountStatus.totalCount }}
                </span>
              </header>
              <p v-if="accountStatus.error" class="daily-status-error">{{ accountStatus.error }}</p>
              <p v-else-if="!accountStatus.snapshot" class="daily-status-empty">等待自动检测</p>
              <div v-else class="daily-status-task-list">
                <template v-for="task in accountStatus.tasks" :key="task.id">
                  <label
                    v-if="task.fillable"
                    class="daily-status-task selectable"
                    :class="{ selected: isDailyMakeupSelected(accountStatus.key, task.id) }"
                    :title="task.fillHint"
                  >
                    <input
                      type="checkbox"
                      :checked="isDailyMakeupSelected(accountStatus.key, task.id)"
                      :disabled="dailyLoading || running"
                      @change="setDailyMakeupSelected(accountStatus.key, task.id, $event.target.checked)"
                    />
                    <span class="daily-status-task-label">
                      <span class="daily-status-task-text">{{ task.label }}</span>
                      <em v-if="task.badgeText" class="daily-status-badge" :class="task.badgeTone">{{ task.badgeText }}</em>
                    </span>
                    <strong>{{ task.statusText }}</strong>
                  </label>
                  <div
                    v-else
                    class="daily-status-task"
                    :class="{ complete: task.complete, unavailable: !task.complete }"
                    :title="task.fillHint"
                  >
                    <span class="daily-status-state-mark" aria-hidden="true">{{ task.complete ? '✓' : '·' }}</span>
                    <span class="daily-status-task-label">
                      <span class="daily-status-task-text">{{ task.label }}</span>
                      <em v-if="task.badgeText" class="daily-status-badge" :class="task.badgeTone">{{ task.badgeText }}</em>
                    </span>
                    <strong>{{ task.statusText }}</strong>
                  </div>
                </template>
              </div>
            </article>
          </div>
        </section>
      </div>

      <aside class="task-run-column">
        <section class="surface card task-run-card">
          <div class="section-head task-run-head">
            <div>
              <h2 class="section-title">执行任务</h2>
              <div class="muted">
                {{ selected.length }} 个角色 · {{ selectedTaskTypes.length }} 项任务
                <span v-if="selectedTaskSkipStats.skippedAssignments" class="task-skip-inline">· 预计跳过 {{ selectedTaskSkipStats.skippedAssignments }} 项已完成</span>
              </div>
            </div>
            <span class="pill" :class="canRun ? 'ok' : 'warn'">{{ dailyMakeupRunning ? '每日补全中' : running ? '执行中' : canRun ? '可执行' : '待配置' }}</span>
          </div>
          <div class="task-plan-panel">
            <div class="task-plan-head">
              <label for="task-plan-select">执行方案</label>
              <select id="task-plan-select" v-model="activePlanId" class="select" :disabled="running" @change="changeTaskPlan">
                <option :value="STANDARD_PLAN_ID">标准任务清单（默认）</option>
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
          <div v-if="selectedTaskLabels.length" class="selected-task-summary">
            <span>本次顺序</span>
            <strong>{{ selectedTaskLabels.join(' → ') }}</strong>
          </div>
          <div v-if="selectedTaskSkipStats.skippedAssignments" class="task-skip-summary">
            <strong>自动跳过今日已完成项目</strong>
            <span v-if="selectedTaskSkipStats.fullyCompletedLabels.length">全部角色已完成：{{ selectedTaskSkipStats.fullyCompletedLabels.join('、') }}</span>
            <span v-if="selectedTaskSkipStats.partiallyCompletedLabels.length">部分角色已完成：{{ selectedTaskSkipStats.partiallyCompletedLabels.join('、') }}（仅对未完成角色执行）</span>
            <span>以上按最近检测结果统计，执行前会连接游戏并再次核对每个角色。</span>
          </div>
          <div v-if="isTaskSelected('arena')" class="task-concurrency-row arena-goal-row">
            <label for="arena-goal-count">竞技场目标</label>
            <input id="arena-goal-count" v-model.number="arenaCount" class="input" type="number" min="1" max="99" :disabled="running" />
            <span>场；默认 3 场，只按今日缺口执行。</span>
          </div>
          <div v-else class="hint">请至少勾选一个具体任务。</div>
          <div v-if="blockingReasons.length" class="task-blockers">
            <strong>还不能执行，缺少以下配置</strong>
            <span v-for="reason in blockingReasons" :key="reason">{{ reason }}</span>
          </div>
          <div class="task-concurrency-row">
            <label>并发方式</label>
            <strong class="task-concurrency-value">{{ selectedWechatCount }} 个微信号</strong>
            <span>{{ selectedUnknownWechatCount ? `${selectedUnknownWechatCount} 个角色缺少微信 UID，已统一放入同一串行队列；请先刷新连接补全 UID。` : '不同微信号各连接 1 个角色并行；同一微信号下所有角色严格串行。' }}</span>
          </div>
          <button class="btn primary task-run-button" :disabled="!canRun" @click="run">
            {{ runButtonLabel }}
          </button>
          <div v-if="running" class="task-live-controls">
            <button v-if="canPauseLongTask" class="btn small" type="button" @click="taskPaused ? resumeLongTask() : pauseLongTask()">
              {{ taskPaused ? '继续长任务' : '暂停长任务' }}
            </button>
            <button class="btn small danger" type="button" :disabled="taskStopRequested" @click="stopRunningTasks">
              {{ taskStopRequested ? '停止中…' : '停止任务' }}
            </button>
            <span>{{ dailyMakeupRunning ? '停止会在当前命令结束后生效，未完成项会保留勾选' : taskPaused ? '将在下一安全检查点继续' : '停止会在当前命令和回读结束后生效' }}</span>
          </div>
        </section>
      </aside>
    </section>

    <div class="daily-safety-note">
      不同微信号并行，同一微信号串行。出现限速时立即停止当前角色。
    </div>

    <section id="automation" class="surface card automation-card" @change="persistAutomationSettings">
      <div class="section-head automation-head">
        <div>
          <h2 class="section-title">自动领取与守护</h2>
          <div class="muted">分别设置挂机、盐罐、功法与免费活动；修改后立即保存并重新安排自动执行。</div>
          <div class="hint">{{ backgroundServiceLabel }} · {{ backgroundServiceDetail }}</div>
        </div>
        <button
          class="btn small"
          type="button"
          :disabled="!canRunBackground || automationChecking.hangup || automationChecking.salt || automationChecking.legacy || automationChecking.activityFree"
          @click="checkAllAutomation"
        >
          执行全部已开启项目
        </button>
      </div>

      <div class="automation-grid">
        <article
          v-for="group in automationGroups"
          :key="group.kind"
          class="automation-panel"
          :class="{ enabled: group.enabled, running: group.schedule?.running }"
        >
          <div class="automation-panel-head">
            <div class="automation-panel-title">
              <span class="automation-mark">{{ group.kind === 'hangup' ? '挂' : group.kind === 'salt' ? '罐' : group.kind === 'legacy' ? '功' : '活' }}</span>
              <div><strong>{{ group.title }}</strong><span>{{ group.description }}</span></div>
            </div>
            <label class="automation-switch">
              <input :checked="group.enabled" type="checkbox" @change="setAutomationEnabled(group.kind, $event.target.checked)" />
              <span class="automation-switch-track"></span>
              <span>{{ group.enabled ? '已开启' : '已关闭' }}</span>
            </label>
          </div>

          <div v-if="group.kind === 'hangup'" class="automation-controls">
            <label class="automation-inline-field">
              每隔
              <input v-model.number="automationSettings.hangupIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
              小时领取挂机奖励
            </label>
            <span class="automation-note">领取后自动补齐最多 4 位好友加钟</span>
          </div>

          <div v-else-if="group.kind === 'salt'" class="automation-controls">
            <label class="automation-inline-field">
              每隔
              <input v-model.number="automationSettings.saltCheckIntervalMinutes" class="input" type="number" min="5" max="720" :disabled="!group.enabled" />
              分钟重启一次，重置为 8 小时
            </label>
            <label class="automation-subswitch">
              <input v-model="automationSettings.saltOnlyRenew" type="checkbox" :disabled="!group.enabled" />
              <span>重启后不领取罐子</span>
            </label>
            <span class="automation-note">
              {{ automationSettings.saltOnlyRenew ? '不会发送领取罐子命令' : '重启后会尝试领取当前可用罐子' }}
            </span>
          </div>

          <div v-else-if="group.kind === 'legacy'" class="automation-controls">
            <label class="automation-inline-field">
              每
              <input v-model.number="automationSettings.legacyIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
              小时领取一次
            </label>
            <span class="automation-note">奖励领取后自动重新开始下一轮功法探索</span>
          </div>

          <div v-else class="automation-controls">
            <label class="automation-inline-field">
              每
              <input v-model.number="automationSettings.activityFreeIntervalHours" class="input" type="number" min="1" max="72" :disabled="!group.enabled" />
              小时领取免费活动
            </label>
            <span class="automation-note">只处理 price=0 的物品和免费通行证，领取后回读确认</span>
          </div>

          <div class="automation-panel-footer">
            <div>
              <span>{{ group.enabled ? '下次自动执行' : '运行状态' }}</span>
              <strong>{{ group.enabled ? formatScheduleTime(group.schedule?.nextDueAt) : '自动执行已关闭' }}</strong>
            </div>
            <button
              class="btn small"
              type="button"
              :disabled="!group.enabled || !canRunBackground || automationChecking[group.kind] || group.schedule?.running"
              @click="checkAutomation(group.kind)"
            >
              {{ automationChecking[group.kind] || group.schedule?.running ? group.runningLabel : canRunBackground ? group.actionLabel : '后台未就绪' }}
            </button>
          </div>

          <details v-if="group.schedule?.accounts?.length" class="automation-account-details">
            <summary>{{ group.schedule.accounts.length }} 个角色状态</summary>
            <div class="automation-account-list">
              <div v-for="item in group.schedule.accounts" :key="item.key" class="automation-account-row">
                <div>
                  <strong>{{ item.name }}</strong>
                  <span>{{ item.message }}</span>
                </div>
                <span class="pill" :class="automationStatusClass(group, item.status)">{{ automationStatusLabel(group, item.status) }}</span>
                <time>{{ formatScheduleTime(item.lastSuccessAt) }}</time>
              </div>
            </div>
          </details>
        </article>
      </div>
      <div class="automation-system-options">
        <label><input v-model="automationSettings.notificationsEnabled" type="checkbox" /><span>启用后台失败通知</span></label>
        <label><input v-model="automationSettings.dailySummaryEnabled" type="checkbox" /><span>启用每日汇总通知</span></label>
      </div>
    </section>

    <section v-if="selectedDailyTasks.length" class="surface card daily-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">每日任务数量设置</h2>
          <div class="muted">这里只设置上方已选每日任务的执行数量；“读取进度”只查询角色，不会完成任务。</div>
        </div>
        <button class="btn small" :disabled="dailyLoading || running || !selected.length" @click="loadDailyProgress">
          {{ dailyLoading ? '读取中…' : '读取每日进度' }}
        </button>
      </div>

      <details class="inner-collapse">
        <summary><strong>展开每日任务数量设置</strong><span>{{ selectedDailyTasks.length }} 项日常 · 修改后随任务执行</span></summary>
      <div class="daily-toolbar">
        <div class="daily-mode-tabs" role="group" aria-label="执行量模式">
          <button type="button" :class="{ active: dailyMode === 'fill' }" @click="dailyMode = 'fill'">
            <strong>补齐到完成</strong><span>按各角色当前缺口执行</span>
          </button>
          <button type="button" :class="{ active: dailyMode === 'custom' }" @click="dailyMode = 'custom'">
            <strong>自定义执行量</strong><span>逐项填写次数或数量</span>
          </button>
        </div>
      </div>

      <div class="daily-safety-note">
        带消耗标记的任务会真实扣除金币、宝箱、招募令或挑战次数。任务奖励已在主清单中单独列出，这里不会再重复领取。
      </div>

      <div class="daily-task-list">
        <div v-for="item in selectedDailyTasks" :key="item.key" class="daily-task-row selected" :class="{ 'has-cost': taskCostClass(item) === 'warn' }">
          <div class="daily-task-main">
            <span class="daily-task-copy">
              <span class="daily-task-title">
                {{ item.label }}
                <span class="pill" :class="taskCostClass(item)">{{ item.daily.cost }}</span>
              </span>
              <span class="daily-task-desc">{{ item.description }}</span>
            </span>
          </div>
          <div class="daily-task-progress">
            <span>当前进度</span>
            <strong>{{ progressSummary(item.daily) }}</strong>
          </div>
          <div v-if="item.action === 13" class="daily-task-action daily-quantity arena-count-setting">
            <label :for="`arena-count-${item.key}`">今日目标</label>
            <div class="daily-stepper">
              <input :id="`arena-count-${item.key}`" v-model.number="arenaCount" class="input" type="number" min="1" max="99" :disabled="running" />
              <span>场</span>
            </div>
          </div>
          <div v-else-if="item.action === 4" class="daily-task-action daily-quantity recruit-count-setting">
            <label :for="`recruit-count-${item.key}`">招募次数</label>
            <select :id="`recruit-count-${item.key}`" v-model.number="dailyCounts[4]" class="select recruit-count-select" :disabled="running">
              <option :value="1">1 次（首次免费）</option>
              <option :value="2">2 次（第 2 次消耗招募令）</option>
            </select>
          </div>
          <div v-else-if="dailyMode === 'fill'" class="daily-task-action">
            {{ item.action === 7 ? '默认开箱 10 个' : '自动补齐缺口' }}
          </div>
          <div v-else class="daily-task-action daily-quantity">
            <label :for="`daily-count-${item.key}`">{{ item.daily.quantityLabel }}</label>
            <div class="daily-stepper">
              <input
                :id="`daily-count-${item.key}`"
                v-model.number="dailyCounts[item.action]"
                class="input"
                type="number"
                min="1"
                :max="item.daily.maxQuantity"
                :disabled="running"
              />
              <span>{{ item.daily.quantityUnit || item.daily.unit }}</span>
            </div>
          </div>
        </div>
      </div>
      </details>
    </section>

    <section v-if="selectedWeeklyTasks.length" class="surface card daily-picker weekly-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">周活动日常</h2>
          <div class="muted">读取当前开放活动；四圣宝珠碎片默认不买，可在本卡手动开启。零价格周活动取消时会同步关闭后台调度。</div>
        </div>
        <div class="button-row">
          <button class="btn small" :disabled="weeklyLoading || running || !selected.length" @click="loadWeeklyProgress">
            {{ weeklyLoading ? '读取中…' : '读取周活动进度' }}
          </button>
          <button class="btn small danger" :disabled="running" @click="setTaskGroupSelection(WEEKLY_TASK_GROUP, false)">取消本组执行</button>
        </div>
      </div>
      <details class="inner-collapse">
        <summary><strong>展开周活动设置</strong><span>{{ selectedWeeklyTasks.length }} 项</span></summary>
      <div class="daily-safety-note">免费宝箱、免费金砖、免费招募等物品只领取 price=0 的条目；四圣宝珠碎片默认不买，只有手动开启后才会用盐锭购买 1 次。</div>
      <div class="market-refresh-config">
        <label>
          <input v-model="legionPearlBuy" type="checkbox" :disabled="running" />
          <span>购买俱乐部商店「四圣宝珠碎片」（每周限购 1 次，{{ legionPearlBuy ? '当前已开启' : '默认不买' }}）</span>
        </label>
        <span class="muted">不勾选时不会发送任何四圣宝珠购买命令</span>
      </div>
      <div class="monthly-activity-list">
        <div v-for="item in selectedWeeklyTasks" :key="`weekly-card-${item.key}`" class="daily-task-row monthly-activity-row selected">
          <div class="daily-task-main">
            <span class="daily-task-copy">
              <span class="daily-task-title">
                {{ item.label }}
                <span class="pill" :class="taskCostClass(item)">{{ item.cost }}</span>
              </span>
              <span class="daily-task-desc">{{ item.description }}</span>
            </span>
          </div>
          <div class="daily-task-progress monthly-progress">
            <span>当前状态</span>
            <strong>{{ weeklyTaskStatus(item) }}</strong>
          </div>
          <div class="daily-task-action weekly-task-cancel">
            <span>{{ item.action === 'legionPearl' ? (legionPearlBuy ? '已开启购买' : '默认不买') : item.action === 'freeGoods' ? '仅 price=0' : '今日答题与奖励' }}</span>
            <button class="btn small danger" type="button" :disabled="running" @click="setTaskSelected(item.key, false)">取消执行</button>
          </div>
        </div>
      </div>
      </details>
    </section>

    <section v-if="isTaskSelected('trivia') || studyAnswerFeedback.length" class="surface card daily-picker study-feedback-card">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">答题反馈与补录</h2>
          <div class="muted">遇到未收录题时，程序会在提交答案和领取奖励前安全暂停。补录内容只保存在本机，并会优先用于后续答题。</div>
        </div>
        <span class="pill" :class="studyAnswerFeedback.length ? 'warn' : 'ok'">{{ studyAnswerFeedback.length ? `${studyAnswerFeedback.length} 题待补录` : '题库正常' }}</span>
      </div>
      <p v-if="studyFeedbackMessage" class="hint">{{ studyFeedbackMessage }}</p>
      <p v-if="!studyAnswerFeedback.length" class="hint">目前没有待补录题目。未匹配题目会显示题目和选项，不会自动选择第 1 项。</p>
      <div v-else class="study-feedback-list">
        <article v-for="entry in studyAnswerFeedback" :key="entry.key" class="study-feedback-entry">
          <strong>{{ entry.question }}</strong>
          <div v-if="entry.options.length" class="study-feedback-options">
            <button v-for="(option, index) in entry.options" :key="`${entry.key}-desktop-${index}`" type="button" class="btn small" :class="{ primary: Number(studyFeedbackAnswers[entry.key]) === index + 1 }" @click="setStudyFeedbackOption(entry, index + 1)">
              {{ index + 1 }}. {{ option }}
            </button>
          </div>
          <label v-else class="study-feedback-number">
            正确选项序号
            <input v-model.number="studyFeedbackAnswers[entry.key]" class="input" type="number" min="1" max="8" />
          </label>
          <div class="button-row">
            <button class="btn small primary" type="button" @click="submitStudyFeedback(entry)">保存并补录</button>
            <button class="btn small" type="button" @click="ignoreStudyFeedback(entry)">忽略本题</button>
          </div>
        </article>
      </div>
    </section>

    <section v-if="selectedMonthlyTasks.length" class="surface card daily-picker monthly-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">月度补齐</h2>
          <div class="muted">竞技场与普通捕获分别读取游戏中的真实剩余进度，再从该进度继续补齐。</div>
        </div>
        <button class="btn small" :disabled="monthlyLoading || running || !selected.length" @click="loadMonthlyProgress">
          {{ monthlyLoading ? '读取中…' : '读取月度进度' }}
        </button>
      </div>

      <div class="daily-safety-note">
        普通捕获只调用 type=1，逐批补齐到 320 次；咸神争霸逐场挑战并累计积分，直到 240 分。两项互不联动，不会因为勾选一项而执行另一项。
      </div>

      <div class="monthly-activity-list">
        <div v-for="item in selectedMonthlyTasks" :key="item.key" class="daily-task-row monthly-activity-row selected">
          <div class="daily-task-main">
            <span class="daily-task-copy">
              <span class="daily-task-title">
                {{ item.label }}
                <span class="pill" :class="item.action === 'normalCapture' ? 'ok' : 'warn'">
                  {{ item.action === 'normalCapture' ? '仅 type=1' : '慢慢打' }}
                </span>
              </span>
              <span class="daily-task-desc">{{ item.description }}</span>
            </span>
          </div>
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

    <section v-if="isTaskSelected('blackmarket')" class="surface card black-market-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">黑市价格购买表</h2>
          <div class="muted">规则会自动保存在本机。执行时按每个角色的实时折扣重新判断，已购买过的商品不会重复购买。</div>
        </div>
        <div class="button-row">
          <button class="btn small" :disabled="running" @click="resetBlackMarketConfig">恢复默认规则</button>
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

      <details class="inner-collapse market-table-collapse">
        <summary><strong>展开 {{ blackMarketGoods.length }} 项商品购买表</strong><span>已配置 {{ blackMarketConfiguredCount }} 项 · 必买 {{ blackMarketMustBuyCount }} 项</span></summary>
        <div class="daily-safety-note">
          勾选“必买”后不考虑折扣；也可以设置折扣上限或价格上限。任一条件满足且该商品今日未购买时执行购买，会真实消耗金币或金砖。
        </div>

        <div class="market-rule-summary">
          <span>商品 {{ blackMarketGoods.length }}</span>
          <span>已配置 {{ blackMarketConfiguredCount }}</span>
          <span>必买 {{ blackMarketMustBuyCount }}</span>
          <span>折扣 {{ blackMarketDiscountCount }}</span>
          <span>价格 {{ blackMarketPriceCount }}</span>
        </div>

        <div class="market-rule-table">
        <div class="market-rule-header"><span>商品与参考价</span><span>当前黑市</span><span>必买</span><span>折扣上限</span><span>价格上限</span><span>判断</span></div>
        <div v-for="goods in blackMarketGoods" :key="goods.id" class="market-rule-row" :class="{ enabled: blackMarketConfig.rules[goods.id].mustBuy || blackMarketConfig.rules[goods.id].discountFold > 0 || blackMarketConfig.rules[goods.id].maxPrice > 0 }">
          <div class="market-goods-main">
            <span class="market-goods-id">#{{ goods.id }}</span>
            <span class="market-goods-copy">
              <input v-model="blackMarketConfig.catalog[goods.id].name" class="market-name-input" maxlength="40" :disabled="running" />
              <span class="market-catalog-inputs">
                <label>数量 <input v-model.number="blackMarketConfig.catalog[goods.id].amount" class="input" type="number" min="1" :disabled="running" /></label>
                <label>参考原价 <input v-model.number="blackMarketConfig.catalog[goods.id].basePrice" class="input" type="number" min="0" :disabled="running" /></label>
              </span>
            </span>
          </div>
          <div class="market-current-offer"><span>当前黑市</span><strong>{{ blackMarketOfferSummary(goods) }}</strong></div>
          <label class="market-bool"><input v-model="blackMarketConfig.rules[goods.id].mustBuy" type="checkbox" :disabled="running" /><span>必买</span></label>
          <select v-model.number="blackMarketConfig.rules[goods.id].discountFold" class="select market-fold-select" :disabled="running"><option :value="0">不使用</option><option v-for="fold in 9" :key="fold" :value="fold">{{ fold }}折</option></select>
          <label class="market-threshold"><span>≤</span><input v-model.number="blackMarketConfig.rules[goods.id].maxPrice" class="input" type="number" min="0" :disabled="running" /><span>货币</span></label>
          <div class="market-decision" :class="{ buy: blackMarketDecision(goods) === '本次购买' }"><span>{{ describeBlackMarketRule(blackMarketConfig.rules[goods.id]) }}</span><strong>{{ blackMarketDecision(goods) }}</strong></div>
        </div>
        </div>
      </details>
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

    <section class="surface card run-history-section">
      <div class="section-head">
        <div>
          <h2 class="section-title">执行历史</h2>
        </div>
        <button class="btn small" type="button" :disabled="!runHistory.length" @click="clearHistory">清空历史</button>
      </div>
      <RunHistoryList :items="runHistory" :limit="10" />
    </section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">运行日志</h2><button class="btn small" @click="clearLogs">清空</button></div>
      <div class="log"><div v-if="!logs.length" class="muted">等待操作…</div><div v-for="item in logs" :key="item.id" class="log-line" :class="item.level">{{ item.message }}</div></div>
    </section>
    </div>
  </div>
</template>
