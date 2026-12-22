<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import RunHistoryList from '../components/RunHistoryList.vue';
import SetupGuide from '../components/SetupGuide.vue';
import { useAccounts } from '../composables/useAccounts.js';
import { clearAccountStorage } from '../lib/resetStorage.js';
import { STANDALONE_MOBILE, assetHref, pageHref } from '../../lib/buildMode.js';
import { requestJson } from '../../lib/api.js';
import { renameAccount, roleIdFromAccount, saveCapturedAccount, uidFromAccount, updateAccountIdentity } from '../../lib/tokens.js';
import { RUN_HISTORY_EVENT, loadRunHistory, recordRunHistory } from '../../shared/run-history.js';
import {
  EXECUTION_LOGS_EVENT,
  EXECUTION_LOGS_KEY,
  appendExecutionLog,
  clearExecutionLogs,
  loadExecutionLogs,
  taskCompletionMessage,
} from '../../shared/execution-logs.js';
import {
  CATCHUP_PRESETS,
  CATCHUP_SALT_MODES,
  catchupRecipeConfig,
  catchupStepDefinitions,
  loadCatchupRecipes,
  matchCatchupPreset,
  normalizeCatchupRecipe,
  saveCatchupRecipes,
} from '../../shared/catchup-recipes.js';
import {
  QUICK_ACTIVITY_GROUPS,
  TASK_TYPES,
  loadSavedTaskSelection,
} from '../../shared/task-catalog.js';
import {
  loadSharedAccountSelection,
  saveSharedAccountSelection,
} from '../../shared/account-selection.js';
import { normalizeToken } from '../../../../xyzw-proto.js';
import { runCatchupBatch } from '../lib/catchup.js';
import {
  groupAccountsByWechat as groupHomeAccountsByWechat,
  loadHomeTaskConfig,
  runHomeTaskBatch,
  selectedHomeGroupTasks,
} from '../lib/home-tasks.js';
import {
  formatDuration,
  getEvotowerState,
  runArena,
  runEvotower,
  runTower,
  testAccount,
  withRole,
} from '../lib/game.js';

const HEROES = {
  101: ['司马懿', '/team/simayi.png'], 102: ['郭嘉', '/team/guojia.png'], 103: ['关羽', '/team/guanyu.png'],
  104: ['诸葛亮', '/team/zhugeliang.png'], 105: ['周瑜', '/team/zhouyu.png'], 106: ['太史慈', '/team/taishici.png'],
  107: ['吕布', '/team/lvbu.png'], 108: ['华佗', '/team/huatuo.png'], 109: ['甄姬', '/team/zhenji.png'],
  110: ['黄月英', '/team/huangyueying.png'], 111: ['孙策', '/team/sunce.png'], 112: ['贾诩', '/team/jiaxu.png'],
  113: ['曹仁', '/team/caoren.png'], 114: ['姜维', '/team/jiangwei.png'], 118: ['赵云', '/team/zhaoyun.png'],
  119: ['大乔', '/team/daqiao.png'], 120: ['张角', '/team/zhangjiao.png'], 204: ['张飞', '/team/zhangfei.png'],
  205: ['赵云', '/team/xiaozhaoyun.png'], 209: ['甘宁', '/team/ganning.png'], 219: ['马超', '/team/machao.png'],
  304: ['张星彩', '/team/zhangxingcai.png'], 314: ['孟获', '/team/menghuo.png'],
};

const {
  accounts,
  selected,
  selectedAccount,
  refresh: refreshAccounts,
  select,
  add: addAccount,
  remove: removeAccountRecord,
  accountKey,
} = useAccounts();
const router = useRouter();
const role = ref(null);
const loading = ref(false);
const action = ref('');
const executionLogs = ref(loadExecutionLogs());
const logs = computed(() => [...executionLogs.value].reverse());
const showTokenForm = ref(false);
const tokenName = ref('');
const tokenServer = ref('');
const tokenInput = ref('');
const tokenBusy = ref(false);
const tokenMessage = ref('');
const accountSearch = ref('');
const renamingKey = ref('');
const renameValue = ref('');
const renameBusy = ref('');
const runHistory = ref(loadRunHistory({ limit: 12 }));
const capture = ref({ running: false, certTrusted: false, pendingIdentity: 0, accounts: [], startedAt: '' });
const accountPanelOpen = ref(false);
const roleOverviewOpen = ref(false);
const executionRolesOpen = ref(false);
const activityConsoleOpen = ref(false);
const mobileLogsOpen = ref(false);
const catchupRecipe = ref(normalizeCatchupRecipe({ ...CATCHUP_PRESETS[0].recipe, name: CATCHUP_PRESETS[0].label }));
const savedCatchupRecipes = ref(loadCatchupRecipes());
const storedExecutionAccounts = loadSharedAccountSelection();
const executionSelectedKeys = ref(storedExecutionAccounts || []);
const executionSelectionTouched = ref(storedExecutionAccounts !== null);
const savedTaskSelection = ref(loadSavedTaskSelection());
const catchupSaveOpen = ref(false);
const catchupRecipeName = ref('');
const activeActivity = ref('catchup');
const runningActivity = ref('');
const activityRuns = ref({ daily: null, weekly: null, monthly: null, catchup: null });
const activityLogs = computed(() => executionLogs.value.slice(-200));
let activityAbort = null;
const activityProgressLogAt = new Map();
const importHref = pageHref('/bin-login.html');
const avatarSrc = assetHref('/icons/xiaoyugan.png');
let captureTimer = null;

const filteredAccounts = computed(() => {
  const keyword = accountSearch.value.trim().toLowerCase();
  if (!keyword) return accounts.value;
  return accounts.value.filter((account) => [
    account.name,
    account.server,
    roleIdFromAccount(account),
    uidFromAccount(account),
  ].some((value) => String(value || '').toLowerCase().includes(keyword)));
});
const autoRenewCount = computed(() => accounts.value.filter(isAutoRenewReady).length);
const catchupSteps = computed(() => catchupStepDefinitions(catchupRecipe.value));
const catchupSaltModeOptions = computed(() => Object.entries(CATCHUP_SALT_MODES).map(([value, label]) => ({ value, label })));
const executionSelectedAccounts = computed(() => {
  const selectedKeys = new Set(executionSelectedKeys.value);
  return accounts.value.filter((account) => selectedKeys.has(accountKey(account)));
});
const executionAllSelected = computed(() => (
  accounts.value.length > 0
  && accounts.value.every((account) => executionSelectedKeys.value.includes(accountKey(account)))
));
const catchupPreset = computed(() => matchCatchupPreset(catchupRecipe.value));
const catchupActiveSavedRecipe = computed(() => {
  const current = JSON.stringify(catchupRecipeConfig(catchupRecipe.value));
  return savedCatchupRecipes.value.find((recipe) => (
    JSON.stringify(catchupRecipeConfig(recipe)) === current
  )) || null;
});
const catchupRecipeLabel = computed(() => (
  catchupPreset.value?.label
  || catchupActiveSavedRecipe.value?.name
  || '自定义收菜'
));
const taskGroupCards = computed(() => QUICK_ACTIVITY_GROUPS.map((group) => {
  const tasks = TASK_TYPES.filter((item) => item.group === group.key);
  const selectedKeys = new Set(savedTaskSelection.value);
  const selectedTasks = tasks.filter((item) => selectedKeys.has(item.key));
  return { ...group, tasks, selectedTasks };
}));
const activeTaskGroup = computed(() => (
  taskGroupCards.value.find((group) => group.key === activeActivity.value) || null
));
const activeActivityMeta = computed(() => {
  if (activeActivity.value === 'catchup') {
    return {
      kicker: '首页执行台',
      title: '一键收菜',
      description: '挂机加钟与领奖、盐罐、功法合在一个流程里。执行上方勾选的角色，每个角色、每个步骤和失败原因都会写进日志。',
    };
  }
  const group = activeTaskGroup.value;
  if (!group) {
    return { kicker: '首页执行台', title: '活动执行', description: '' };
  }
  return {
    kicker: '首页执行台',
    title: group.label,
    description: `执行任务页“${group.label}”分组里已勾选的项目，目标为上方勾选的 ${executionSelectedAccounts.value.length} 个角色；需要增删任务时到任务页调整即可。`,
  };
});
const activeActivityStepLabels = computed(() => (
  activeActivity.value === 'catchup'
    ? catchupSteps.value.map((step) => step.label)
    : (activeTaskGroup.value?.selectedTasks || []).map((task) => task.label)
));
const activeActivityCount = computed(() => (
  activeActivity.value === 'catchup'
    ? catchupSteps.value.length
    : (activeTaskGroup.value?.selectedTasks.length || 0)
));
const activeActivityRun = computed(() => activityRuns.value[activeActivity.value] || null);
const catchupFailedSteps = computed(() => {
  const failed = [];
  for (const row of activityRuns.value.catchup?.rows || []) {
    for (const step of row.steps || []) {
      if (step.status === 'error') failed.push({ accountKey: row.key, stepId: step.id });
    }
  }
  return failed;
});
const activeActivityRunCounts = computed(() => {
  const rows = activeActivityRun.value?.rows || [];
  return {
    total: rows.length,
    success: rows.filter((row) => row.status === 'success').length,
    partial: rows.filter((row) => row.status === 'partial').length,
    failed: rows.filter((row) => ['error', 'stopped'].includes(row.status)).length,
    running: rows.filter((row) => ['pending', 'running'].includes(row.status)).length,
  };
});
const canRunActiveActivity = computed(() => (
  !runningActivity.value
  && executionSelectedAccounts.value.length > 0
  && activeActivityCount.value > 0
));
const dailyGroupCard = computed(() => taskGroupCards.value.find((group) => group.key === 'daily') || null);
const dailySelectedCount = computed(() => dailyGroupCard.value?.selectedTasks.length || 0);
const canRunDailyNow = computed(() => (
  !runningActivity.value
  && executionSelectedAccounts.value.length > 0
  && dailySelectedCount.value > 0
));
const canRunCatchupNow = computed(() => (
  !runningActivity.value
  && executionSelectedAccounts.value.length > 0
  && catchupSteps.value.length > 0
));

const team = computed(() => {
  const slots = Object.values(role.value?.battleTeam || {}).map((item) => item.heroId).filter(Boolean);
  return slots.map((id) => {
    const [name, avatar] = HEROES[id] || [`#${id}`, ''];
    return { id, name, avatar, star: role.value?.heroes?.[id]?.star || '' };
  });
});

const saltRemain = computed(() => {
  const helpers = role.value?.bottleHelpers || {};
  const pots = Object.values(helpers.bottleHelper || {});
  const running = pots.length > 0 && pots.every((pot) => pot.helperState === 1);
  return running ? formatDuration((helpers.helperStopTime || 0) - Math.floor(Date.now() / 1000)) : '已停止';
});

const evoTowerSummary = computed(() => {
  const state = role.value?.evoTowerState;
  if (!state?.available) return '本周未开放';
  return `${state.towerId ? `第 ${state.towerId} 层` : '已开放'} · 体力 ${state.energy}`;
});

const dailySummary = computed(() => {
  const task = role.value?.dailyTask || {};
  const values = Object.values(task.complete || {});
  const done = values.filter((value) => value === -1).length;
  return `${done}/${values.length || 0} · ${task.weekPoint ?? '—'} / ${task.monthPoint ?? '—'}`;
});

function log(level, message) {
  const entry = appendExecutionLog(level, message);
  if (!entry) return;
  executionLogs.value = loadExecutionLogs();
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

function formatNumber(value) {
  const number = Number(value || 0);
  if (number >= 1e8) return `${(number / 1e8).toFixed(1)}亿`;
  if (number >= 1e4) return `${(number / 1e4).toFixed(1)}万`;
  return String(number);
}

function isAutoRenewReady(account) {
  return Boolean(account?.binKey || account?.binFile || account?.autoRefreshReady);
}

function formatAccountUpdated(account) {
  const timestamp = Date.parse(account?.updatedAt || account?.lastUsed || account?.at || '');
  if (!Number.isFinite(timestamp)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return '刚刚更新';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前更新`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前更新`;
  return `${Math.floor(seconds / 86400)} 天前更新`;
}

function refreshSavedTaskSelection() {
  savedTaskSelection.value = loadSavedTaskSelection();
}

function scrollToActivityConsole() {
  activityConsoleOpen.value = true;
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  nextTick(() => document.getElementById('activity-console')?.scrollIntoView({ behavior, block: 'start' }));
}

function openCatchupWorkspace() {
  if (runningActivity.value && runningActivity.value !== 'catchup') {
    log('warn', `“${activeActivityMeta.value.title}”正在执行，请等待本轮完成`);
    scrollToActivityConsole();
    return;
  }
  activeActivity.value = 'catchup';
  scrollToActivityConsole();
}

async function focusAccountSetup() {
  accountPanelOpen.value = true;
  await nextTick();
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.getElementById('account-manager')?.scrollIntoView({ behavior, block: 'start' });
}

function runPrimaryAction() {
  if (!accounts.value.length) {
    focusAccountSetup();
    return;
  }
  openCatchupWorkspace();
}

function refreshRunHistory() {
  runHistory.value = loadRunHistory({ limit: 12 });
}

async function loadRole() {
  if (!selectedAccount.value || loading.value) return;
  loading.value = true;
  try {
    const loadedRole = await withRole(selectedAccount.value, async (agent, data) => ({
      ...data,
      evoTowerState: await getEvotowerState(agent),
    }));
    role.value = loadedRole;
    const synced = await updateAccountIdentity(selectedAccount.value, loadedRole);
    if (synced) refreshAccounts();
    log('ok', `${loadedRole.name || selectedAccount.value.name} 已加载`);
  } catch (error) {
    role.value = null;
    log('err', `${selectedAccount.value.name} 加载失败：${error.message}`);
  } finally {
    loading.value = false;
  }
}

function selectAccount(account) {
  select(account);
}

function displayRoleId(account) {
  return roleIdFromAccount(account) || '待识别';
}

function displayUid(account) {
  return uidFromAccount(account) || '';
}

async function addToken() {
  const token = normalizeToken(tokenInput.value.trim());
  if (!token || token.length < 10) {
    tokenMessage.value = 'Token 格式不正确';
    return;
  }
  tokenBusy.value = true;
  tokenMessage.value = '正在验证 Token…';
  try {
    let record;
    try {
      record = await addAccount({
        name: tokenName.value.trim() || `Token_${new Date().toLocaleString('zh-CN').replace(/[/:\s]/g, '')}`,
        server: tokenServer.value.trim(),
        token,
        importMethod: 'manual',
      });
    } catch (error) {
      tokenMessage.value = `账号保存失败：${error.message}`;
      return;
    }
    try {
      const currentRole = await testAccount(record);
      record.name = currentRole.name || record.name;
      record.roleId = currentRole.roleId || currentRole.id || record.roleId || '';
      record.uid = currentRole.uid || record.uid || '';
      record.server = currentRole.serverName || currentRole.server || record.server;
      record.level = currentRole.level || record.level;
      record.verified = true;
      record.nameSource = 'game';
      try {
        await addAccount(record);
      } catch (error) {
        tokenMessage.value = `账号保存失败：${error.message}`;
        return;
      }
      tokenMessage.value = 'Token 已验证并保存';
      tokenInput.value = '';
      tokenName.value = '';
      tokenServer.value = '';
      showTokenForm.value = false;
    } catch (error) {
      tokenMessage.value = `Token 已保存，但连接验证失败：${error.message}`;
    }
  } finally {
    tokenBusy.value = false;
  }
}

async function deleteAccount(account) {
  if (!window.confirm(`删除角色“${account.name || account.id}”？`)) return;
  try {
    await removeAccountRecord(account);
    role.value = null;
  } catch (error) {
    log('err', `删除角色失败：${error.message}`);
  }
}

function beginRename(account) {
  renamingKey.value = accountKey(account);
  renameValue.value = account.name || '';
}

function cancelRename() {
  renamingKey.value = '';
  renameValue.value = '';
}

async function submitRename(account) {
  const name = renameValue.value.replace(/\s+/g, ' ').trim();
  if (!name) {
    log('warn', '角色名称不能为空');
    return;
  }
  const key = accountKey(account);
  renameBusy.value = key;
  try {
    await renameAccount(account, name);
    refreshAccounts();
    if (selected.value === key && role.value) role.value = { ...role.value, name };
    log('ok', `角色已重命名为“${name}”`);
    cancelRename();
  } catch (error) {
    log('err', `重命名失败：${error.message}`);
  } finally {
    renameBusy.value = '';
  }
}

function openDailyTaskPicker() {
  router.push({ path: '/admin/daily-tasks' });
}

async function runQuick(kind) {
  if (!selectedAccount.value) {
    log('warn', '没有可用角色，请先添加账号');
    return;
  }
  if (action.value || runningActivity.value) {
    log('warn', '已有任务正在执行，请等待本轮完成');
    return;
  }
  const startedAt = Date.now();
  const labels = {
    'normal-tower': '快速挑战咸将塔',
    'evo-tower': '快速挑战怪异塔',
    arena: '快速完成竞技场',
  };
  const title = labels[kind] || '快捷任务';
  let detail = '';
  let failed = false;
  action.value = kind;
  try {
    await withRole(selectedAccount.value, async (agent, currentRole) => {
      if (kind === 'normal-tower') {
        const climbed = await runTower(agent, currentRole);
        detail = `咸将塔完成 ${climbed} 次`;
        log('ok', detail);
      } else if (kind === 'evo-tower') {
        const result = await runEvotower(agent);
        detail = `怪异咸将塔：${result.message}`;
        failed = !result.ok;
        log(result.ok ? 'ok' : 'warn', detail);
      } else if (kind === 'arena') {
        const count = await runArena(agent, 3);
        detail = `竞技场完成 ${count} 场`;
        log('ok', detail);
      }
    });
    await loadRole();
  } catch (error) {
    failed = true;
    detail = error.message || String(error);
    log('err', `${title}失败：${detail}`);
  } finally {
    action.value = '';
    recordRunHistory({
      kind: 'quick-action',
      title,
      accountCount: 1,
      taskCount: 1,
      startedAt,
      finishedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      successCount: failed ? 0 : 1,
      failedCount: failed ? 1 : 0,
      items: [{ name: selectedAccount.value?.name || '当前角色', status: failed ? '失败' : '成功', detail }],
    });
    refreshRunHistory();
  }
}

function persistExecutionSelection() {
  executionSelectionTouched.value = true;
  saveSharedAccountSelection(executionSelectedKeys.value);
}

function selectAllExecutionAccounts() {
  executionSelectedKeys.value = accounts.value.map((account) => accountKey(account));
  persistExecutionSelection();
}

function selectCurrentExecutionAccount() {
  executionSelectedKeys.value = selectedAccount.value ? [accountKey(selectedAccount.value)] : [];
  persistExecutionSelection();
}

function applyCatchupPreset(preset) {
  catchupRecipe.value = normalizeCatchupRecipe({
    ...preset.recipe,
    name: preset.label,
  });
  catchupSaveOpen.value = false;
}

function applySavedCatchupRecipe(recipe) {
  catchupRecipe.value = normalizeCatchupRecipe(recipe);
  catchupSaveOpen.value = false;
}

function openCatchupSave() {
  if (!catchupSteps.value.length) {
    log('warn', '请先至少选择一项收菜任务');
    return;
  }
  catchupRecipeName.value = catchupRecipe.value.name || catchupPreset.value?.label || '我的收菜配方';
  catchupSaveOpen.value = true;
}

function saveCurrentCatchupRecipe() {
  const name = catchupRecipeName.value.replace(/\s+/g, ' ').trim();
  if (!name) {
    log('warn', '请填写配方名称');
    return;
  }
  if (!catchupSteps.value.length) {
    log('warn', '请先至少选择一项收菜任务');
    return;
  }
  const existing = savedCatchupRecipes.value.find((recipe) => recipe.name === name);
  const recipe = normalizeCatchupRecipe({
    ...catchupRecipeConfig(catchupRecipe.value),
    id: existing?.id || `recipe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
  });
  const next = existing
    ? savedCatchupRecipes.value.map((item) => (item.id === existing.id ? recipe : item))
    : [recipe, ...savedCatchupRecipes.value];
  savedCatchupRecipes.value = saveCatchupRecipes(next);
  catchupRecipe.value = recipe;
  catchupSaveOpen.value = false;
  log('ok', `已保存收菜配方“${name}”`);
}

function deleteSavedCatchupRecipe(recipe) {
  if (!window.confirm(`删除收菜配方“${recipe.name}”？`)) return;
  savedCatchupRecipes.value = saveCatchupRecipes(
    savedCatchupRecipes.value.filter((item) => item.id !== recipe.id),
  );
  if (catchupRecipe.value.id === recipe.id) {
    catchupRecipe.value = normalizeCatchupRecipe({ ...catchupRecipe.value, id: '', name: '自定义收菜' });
  }
  log('info', `已删除收菜配方“${recipe.name}”`);
}

function activityStatusLabel(status) {
  return {
    pending: '等待中',
    running: '执行中',
    success: '已完成',
    skipped: '无需操作',
    partial: '部分完成',
    error: '执行失败',
    stopped: '已停止',
  }[status] || '等待中';
}

function catchupRow(accountKeyValue) {
  return activityRuns.value.catchup?.rows?.find((row) => row.key === accountKeyValue) || null;
}

function resetCatchupRowForRun(row) {
  row.status = 'pending';
  row.detail = '等待执行';
  row.startedAt = 0;
  row.finishedAt = 0;
}

function prepareCatchupRun({ retry, targets, recipe, stepIdsByAccount }) {
  const definitions = catchupStepDefinitions(recipe);
  if (!retry) {
    activityRuns.value.catchup = {
      id: `catchup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      kind: 'catchup',
      groupKey: 'catchup',
      title: '一键收菜',
      startedAt: Date.now(),
      finishedAt: 0,
      recipe: normalizeCatchupRecipe(recipe),
      rows: targets.map((account) => ({
        key: accountKey(account),
        name: account.name || '未命名角色',
        status: 'pending',
        detail: '等待执行',
        startedAt: 0,
        finishedAt: 0,
        steps: definitions.map((step) => ({
          id: step.id,
          label: step.label,
          status: 'pending',
          message: step.detail,
          durationMs: 0,
        })),
      })),
    };
    return;
  }
  const run = activityRuns.value.catchup;
  if (!run) return;
  for (const account of targets) {
    const row = catchupRow(accountKey(account));
    if (!row) continue;
    resetCatchupRowForRun(row);
    const requested = new Set(stepIdsByAccount.get(row.key) || []);
    for (const step of row.steps) {
      if (!requested.has(step.id)) continue;
      const definition = definitions.find((item) => item.id === step.id);
      step.status = 'pending';
      step.message = definition?.detail || '等待重试';
      step.durationMs = 0;
    }
  }
  run.startedAt = Date.now();
  run.finishedAt = 0;
}

function markCatchupStep(accountKeyValue, update) {
  const row = catchupRow(accountKeyValue);
  const step = row?.steps?.find((item) => item.id === update.id);
  if (!row || !step) return;
  step.status = update.status;
  step.message = update.message || step.message;
  step.durationMs = Number(update.durationMs || 0);
  if (update.status === 'running') {
    log('info', `${row.name} · ${step.label}：${step.message}`);
  } else if (update.status === 'success') {
    log('ok', taskCompletionMessage({
      accountName: row.name,
      taskLabel: step.label,
      detail: step.message,
    }));
  } else if (update.status === 'error') {
    log('err', taskCompletionMessage({
      accountName: row.name,
      taskLabel: step.label,
      detail: step.message,
      ok: false,
    }));
  } else if (update.status === 'skipped') {
    log('info', taskCompletionMessage({
      accountName: row.name,
      taskLabel: step.label,
      detail: step.message,
    }));
  }
}

function finishCatchupAccount(accountKeyValue, verificationError = '') {
  const row = catchupRow(accountKeyValue);
  if (!row) return;
  row.finishedAt = Date.now();
  const failed = row.steps.filter((step) => step.status === 'error');
  const completed = row.steps.filter((step) => ['success', 'skipped'].includes(step.status));
  if (!failed.length) {
    row.status = 'success';
    row.detail = row.steps.length === 1
      ? row.steps[0].message
      : `${completed.length} 项已完成`;
    log('ok', taskCompletionMessage({
      accountName: row.name,
      taskLabel: '一键收菜',
      detail: row.detail,
    }));
  } else if (completed.length) {
    row.status = 'partial';
    row.detail = `完成 ${completed.length} 项，失败 ${failed.length} 项：${failed.map((step) => step.label).join('、')}`;
    log('warn', taskCompletionMessage({
      accountName: row.name,
      taskLabel: '一键收菜',
      detail: `${failed.length} 项可单独重试`,
      ok: false,
    }));
  } else {
    row.status = 'error';
    row.detail = failed.map((step) => `${step.label}：${step.message}`).join('；');
    log('err', taskCompletionMessage({
      accountName: row.name,
      taskLabel: '一键收菜',
      detail: row.detail,
      ok: false,
    }));
  }
  if (verificationError) {
    if (row.status === 'success') {
      row.status = 'partial';
      row.detail = `步骤已执行，但连接安全复核提示：${verificationError}`;
    } else {
      row.detail = `${row.detail}；连接安全复核提示：${verificationError}`;
    }
    log('warn', `${row.name} 连接安全复核需要关注`);
  }
}

function summarizeCatchupRun() {
  const rows = activityRuns.value.catchup?.rows || [];
  return {
    total: rows.length,
    success: rows.filter((row) => row.status === 'success').length,
    partial: rows.filter((row) => row.status === 'partial').length,
    failed: rows.filter((row) => row.status === 'error').length,
  };
}

async function executeCatchup({ retry = false } = {}) {
  if (runningActivity.value) {
    log('warn', '已有活动正在执行，请等待本轮完成');
    return;
  }
  let recipe;
  let targets;
  let stepIdsByAccount = null;
  if (retry) {
    const run = activityRuns.value.catchup;
    recipe = run?.recipe;
    stepIdsByAccount = new Map();
    for (const row of run?.rows || []) {
      const ids = row.steps.filter((step) => step.status === 'error').map((step) => step.id);
      if (ids.length) stepIdsByAccount.set(row.key, ids);
    }
    targets = accounts.value.filter((account) => stepIdsByAccount.has(accountKey(account)));
    if (!targets.length) {
      log('info', '当前没有需要重试的失败项');
      return;
    }
  } else {
    recipe = normalizeCatchupRecipe(catchupRecipe.value);
    targets = [...executionSelectedAccounts.value];
    if (!catchupStepDefinitions(recipe).length) {
      log('warn', '请至少选择一项收菜任务');
      return;
    }
    if (!targets.length) {
      log('warn', '请先在上方“执行角色”勾选至少一个角色');
      return;
    }
  }

  activeActivity.value = 'catchup';
  prepareCatchupRun({ retry, targets, recipe, stepIdsByAccount });
  const batchRows = targets.map((account) => catchupRow(accountKey(account))).filter(Boolean);
  const batchStartedAt = Date.now();
  const taskCount = retry
    ? [...stepIdsByAccount.values()].reduce((total, ids) => total + ids.length, 0)
    : catchupStepDefinitions(recipe).length;
  runningActivity.value = 'catchup';
  scrollToActivityConsole();
  log('info', retry
    ? `开始重试 ${targets.length} 个角色的 ${taskCount} 个失败项`
    : `开始一键收菜：${targets.length} 个角色，${taskCount} 个步骤`);
  try {
    await runCatchupBatch({
      accounts: targets,
      recipe,
      stepIdsByAccount,
      onAccountStart({ accountKey: key }) {
        const row = catchupRow(key);
        if (!row) return;
        row.status = 'running';
        row.detail = '正在连接并读取角色状态';
        row.startedAt = Date.now();
        log('info', `${row.name} 开始执行`);
      },
      onStep({ accountKey: key, ...update }) {
        markCatchupStep(key, update);
      },
      onAccountComplete({ accountKey: key, verificationError }) {
        finishCatchupAccount(key, verificationError);
      },
    });
  } catch (error) {
    const message = error?.message || String(error);
    log('err', `收菜流程中断：${message}`);
    for (const row of batchRows) {
      if (!['pending', 'running'].includes(row.status)) continue;
      row.status = 'error';
      row.detail = message;
      for (const step of row.steps) {
        if (step.status === 'pending' || step.status === 'running') {
          step.status = 'error';
          step.message = message;
        }
      }
    }
  } finally {
    const finishedAt = Date.now();
    if (activityRuns.value.catchup) {
      activityRuns.value.catchup.finishedAt = finishedAt;
      activityRuns.value.catchup.summary = summarizeCatchupRun();
    }
    runningActivity.value = '';
    const summary = summarizeCatchupRun();
    const summaryDetail = `完成 ${summary.success}，部分完成 ${summary.partial}，失败 ${summary.failed}`;
    log(summary.failed || summary.partial ? 'warn' : 'ok', summary.failed || summary.partial
      ? `任务批次结束：一键收菜 — ${summaryDetail}`
      : `任务完成：一键收菜 — ${summaryDetail}`);
    recordRunHistory({
      kind: 'catchup-workflow',
      title: retry ? '收菜失败项重试' : `一键收菜 · ${catchupRecipeLabel.value}`,
      startedAt: batchStartedAt,
      finishedAt,
      durationMs: finishedAt - batchStartedAt,
      accountCount: batchRows.length,
      taskCount,
      successCount: batchRows.filter((row) => row.status === 'success').length,
      partialCount: batchRows.filter((row) => row.status === 'partial').length,
      failedCount: batchRows.filter((row) => row.status === 'error').length,
      items: batchRows.map((row) => ({
        name: row.name,
        status: row.status === 'success'
          ? '成功'
          : row.status === 'partial'
            ? '部分完成'
            : '失败',
        detail: row.detail,
      })),
    });
    refreshRunHistory();
    if (selectedAccount.value && batchRows.some((row) => row.key === accountKey(selectedAccount.value))) {
      loadRole();
    }
  }
}

function runCatchupNow() {
  return executeCatchup({ retry: false });
}

function retryFailedCatchup() {
  return executeCatchup({ retry: true });
}

function createTaskRunRows(targets, tasks) {
  return targets.map((account) => ({
    key: accountKey(account),
    name: account.name || '未命名角色',
    status: 'pending',
    detail: '等待执行',
    startedAt: 0,
    finishedAt: 0,
    steps: tasks.map((task) => ({
      id: task.key,
      label: task.label,
      status: 'pending',
      message: task.description || '等待执行',
      durationMs: 0,
    })),
  }));
}

async function runHomeActivity(groupKey) {
  if (runningActivity.value) {
    log('warn', `“${activeActivityMeta.value.title}”正在执行，请等待本轮完成`);
    scrollToActivityConsole();
    return;
  }
  if (action.value) {
    log('warn', '快捷操作正在执行，请稍候再试');
    return;
  }
  const group = taskGroupCards.value.find((item) => item.key === groupKey);
  if (!group) return;
  refreshSavedTaskSelection();
  const tasks = selectedHomeGroupTasks(groupKey);
  activeActivity.value = groupKey;
  if (!accounts.value.length) {
    log('warn', '还没有可用角色，请先添加游戏角色');
    return;
  }
  const targets = [...executionSelectedAccounts.value];
  if (!targets.length) {
    log('warn', '请先在上方“执行角色”勾选至少一个角色');
    const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    document.getElementById('execution-roles')?.scrollIntoView({ behavior, block: 'start' });
    return;
  }
  if (!tasks.length) {
    log('warn', `${group.label}还没有勾选任务，请先到任务页勾选想执行的项目`);
    scrollToActivityConsole();
    return;
  }

  const config = loadHomeTaskConfig();
  const startedAt = Date.now();
  activityRuns.value[groupKey] = {
    id: `${groupKey}_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
    kind: 'tasks',
    groupKey,
    title: `${group.label} · 我勾选的任务`,
    startedAt,
    finishedAt: 0,
    rows: createTaskRunRows(targets, tasks),
  };
  const rows = activityRuns.value[groupKey].rows;
  const controller = new AbortController();
  activityAbort = controller;
  runningActivity.value = groupKey;
  activityProgressLogAt.clear();

  const rowFor = (key) => activityRuns.value[groupKey]?.rows?.find((row) => row.key === key) || null;
  const stepFor = (row, taskKey) => row?.steps?.find((step) => step.id === taskKey) || null;
  const wechatGroupCount = groupHomeAccountsByWechat(targets).length;
  log('info', `开始执行${group.label}：${targets.length} 个角色，${tasks.length} 项已勾选任务${wechatGroupCount > 1 ? `（${wechatGroupCount} 个微信号并行，同号内串行）` : ''}`);
  scrollToActivityConsole();

  try {
    await runHomeTaskBatch({
      accounts: targets,
      tasks,
      config,
      signal: controller.signal,
      callbacks: {
        onAccountStart({ key }) {
          const row = rowFor(key);
          if (!row) return;
          row.status = 'running';
          row.detail = '正在连接并读取角色状态';
          row.startedAt = Date.now();
        },
        onTaskStart({ key, task, index, total }) {
          const row = rowFor(key);
          const step = stepFor(row, task.key);
          if (!row || !step) return;
          row.status = 'running';
          row.detail = `正在执行 ${task.label}（${index + 1}/${total}）`;
          step.status = 'running';
          step.message = task.description || '执行中';
        },
        onProgress({ accountKey: progressKey, task, key: activityKey, current, target, battles, performed }) {
          const row = rowFor(progressKey);
          if (!row) return;
          const detail = activityKey === 'arena'
            ? `咸神争霸 ${current}/${target} · 已挑战 ${battles} 场`
            : `普通捕获 ${current}/${target} · 已执行 ${performed} 次`;
          row.detail = `${task.label} · ${detail}`;
          const step = stepFor(row, task.key);
          if (step) step.message = detail;
          const markKey = `${progressKey}:${activityKey}`;
          const now = Date.now();
          if (now - Number(activityProgressLogAt.get(markKey) || 0) >= 15000) {
            activityProgressLogAt.set(markKey, now);
            log('info', `${row.name} · ${detail}`);
          }
        },
        onTaskComplete({ key, task, status, detail, durationMs }) {
          const row = rowFor(key);
          const step = stepFor(row, task.key);
          if (!row || !step) return;
          step.status = status;
          step.message = detail;
          step.durationMs = Number(durationMs || 0);
          row.detail = `${task.label}：${detail}`;
        },
        onAccountUpdate({ key, status, detail }) {
          const row = rowFor(key);
          if (!row) return;
          row.status = status;
          row.detail = detail;
        },
        onAccountComplete({ key, status, detail }) {
          const row = rowFor(key);
          if (!row) return;
          row.status = status;
          row.detail = detail;
          row.finishedAt = Date.now();
        },
        onLog(level, message) {
          log(level, message);
        },
      },
    });
  } catch (error) {
    const message = error?.message || String(error);
    log('err', `${group.label}执行中断：${message}`);
    for (const row of rows) {
      if (!['pending', 'running'].includes(row.status)) continue;
      row.status = 'error';
      row.detail = message;
      row.finishedAt = Date.now();
      for (const step of row.steps) {
        if (['pending', 'running'].includes(step.status)) {
          step.status = 'error';
          step.message = message;
        }
      }
    }
  } finally {
    const finishedAt = Date.now();
    const run = activityRuns.value[groupKey];
    if (run) run.finishedAt = finishedAt;
    runningActivity.value = '';
    activityAbort = null;
    const successCount = rows.filter((row) => row.status === 'success').length;
    const partialCount = rows.filter((row) => row.status === 'partial').length;
    const failedCount = rows.filter((row) => ['error', 'stopped'].includes(row.status)).length;
    const summaryDetail = `完成 ${successCount}，部分完成 ${partialCount}，失败 ${failedCount}`;
    log(failedCount || partialCount ? 'warn' : 'ok', failedCount || partialCount
      ? `任务批次结束：${group.label} — ${summaryDetail}`
      : `任务完成：${group.label} — ${summaryDetail}`);
    recordRunHistory({
      kind: 'task-batch',
      title: `${group.label} · 我勾选的任务`,
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      accountCount: targets.length,
      taskCount: tasks.length,
      successCount,
      partialCount,
      failedCount,
      items: rows.map((row) => ({
        name: row.name,
        status: row.status === 'success'
          ? '成功'
          : row.status === 'partial'
            ? '部分完成'
            : row.status === 'stopped'
              ? '已停止'
              : '失败',
        detail: row.detail,
      })),
    });
    refreshRunHistory();
    if (selectedAccount.value && rows.some((row) => row.key === accountKey(selectedAccount.value))) {
      loadRole();
    }
  }
}

function stopHomeActivity() {
  if (!runningActivity.value || runningActivity.value === 'catchup') return;
  activityAbort?.abort();
  log('warn', '已请求停止：当前游戏命令结束后不再继续后续任务');
}

async function pollCapture() {
  try {
    capture.value = await requestJson('/api/capture/status');
    if (capture.value.forceClientClear && !clientResetBusy) {
      clientResetBusy = true;
      try {
        await clearAccountStorage();
        await requestJson('/api/capture/ack-client-clear', { method: 'POST' });
        capture.value.forceClientClear = false;
        refreshAccounts();
        log('info', '服务端已清空账号，浏览器本地 Token 已同步清除');
      } finally {
        clientResetBusy = false;
      }
    }
  } catch {
    log('warn', '本地抓号服务未响应');
  }
}

function handleTokenRefreshed(event) {
  const detail = event?.detail || {};
  if (detail.manual) return;
  log('ok', `${detail.name || detail.roleId || '账号'}：Token 已过期，已使用本地 bin 自动续签`);
}

let clientResetBusy = false;

async function installCertificate() {
  if (capture.value.certTrusted) return;
  if (!window.confirm('安装安全证书后，本机会信任这个本地抓号工具签发的证书。只影响当前 Windows 用户，是否继续？')) return;
  const result = await requestJson('/api/system/install-certificate', { method: 'POST' });
  if (result.ok === false) log('err', result.error || '证书安装失败');
  else log('ok', '安全证书已安装');
  await pollCapture();
}

async function startCapture() {
  if (!capture.value.certTrusted) await installCertificate();
  if (!capture.value.certTrusted) return;
  const result = await requestJson('/api/capture/start', { method: 'POST' });
  if (result.ok === false) log('err', result.error || '抓号开启失败');
  else log('info', '抓号已开始，请打开游戏并确认角色');
  await pollCapture();
}

async function finishCapture() {
  if (capture.value.running) {
    await requestJson('/api/capture/stop', { method: 'POST' });
    log('info', '抓号已停止，网络代理已恢复');
  }
  if (!window.confirm('仍有角色缺少游戏昵称时，补识别会短暂连接游戏服务器，可能触发“账号重复登录”。已经识别出昵称的角色不会再次连接。继续吗？')) {
    await pollCapture();
    return;
  }
  const result = await requestJson('/api/capture/identify', { method: 'POST' });
  if (result.ok === false) {
    log('err', result.error || '角色识别失败');
  } else {
    log('ok', `角色识别完成，共 ${result.accounts?.length || 0} 个角色`);
    await importCapturedAccounts(result.accounts || []);
  }
  await pollCapture();
}

async function importCapturedAccounts(list = null) {
  const source = list || (await requestJson('/api/capture/accounts')).accounts || [];
  if (!source.length) {
    log('warn', '没有可写入的角色');
    return 0;
  }
  for (const account of source) await saveCapturedAccount(account);
  refreshAccounts();
  if (accounts.value.length) await loadRole();
  log('ok', `已将 ${source.length} 个角色写入账号列表`);
  return source.length;
}

watch(accounts, (list) => {
  if (!list.length) return;
  const available = new Set(list.map((account) => accountKey(account)));
  if (!executionSelectionTouched.value) {
    const next = [...available];
    if (next.length !== executionSelectedKeys.value.length || next.some((key) => !executionSelectedKeys.value.includes(key))) {
      executionSelectedKeys.value = next;
    }
    return;
  }
  const next = executionSelectedKeys.value.filter((key) => available.has(key));
  if (next.length !== executionSelectedKeys.value.length) {
    executionSelectedKeys.value = next;
    saveSharedAccountSelection(next);
  }
}, { immediate: true });

watch(selected, () => {
  loadRole();
});

watch(() => activityLogs.value[activityLogs.value.length - 1]?.id || 0, () => {
  nextTick(() => {
    const element = document.querySelector('.catchup-live-log');
    if (element) element.scrollTop = element.scrollHeight;
  });
});

onMounted(() => {
  refreshExecutionLogs();
  window.addEventListener(EXECUTION_LOGS_EVENT, refreshExecutionLogs);
  window.addEventListener('storage', handleExecutionLogStorage);
  refreshAccounts();
  refreshSavedTaskSelection();
  loadRole();
  refreshRunHistory();
  window.addEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.addEventListener('xyzw:credentials-changed', refreshAccounts);
  window.addEventListener(RUN_HISTORY_EVENT, refreshRunHistory);
  if (!STANDALONE_MOBILE) {
    pollCapture();
    captureTimer = window.setInterval(pollCapture, 2000);
  }
});

onUnmounted(() => {
  if (captureTimer) window.clearInterval(captureTimer);
  window.removeEventListener(EXECUTION_LOGS_EVENT, refreshExecutionLogs);
  window.removeEventListener('storage', handleExecutionLogStorage);
  window.removeEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.removeEventListener('xyzw:credentials-changed', refreshAccounts);
  window.removeEventListener(RUN_HISTORY_EVENT, refreshRunHistory);
});
</script>

<template>
  <div class="page-stack">
    <SetupGuide
      v-if="!STANDALONE_MOBILE && (!accounts.length || !capture.certTrusted || capture.running)"
      :account-count="accounts.length"
      :cert-trusted="Boolean(capture.certTrusted)"
      :capture-running="Boolean(capture.running)"
      :captured-count="capture.accounts?.length || 0"
      :pending-count="capture.pendingIdentity || 0"
      @install="installCertificate"
      @start="startCapture"
      @finish="finishCapture"
      @import="importCapturedAccounts()"
    />

    <section id="account-manager" class="today-hero surface account-hero" aria-labelledby="today-title">
      <div class="today-hero-top">
        <div class="today-hero-copy">
          <div class="today-hero-name-line">
            <img v-if="selectedAccount" class="account-hero-avatar" :src="avatarSrc" alt="" />
            <div class="today-hero-name-copy">
              <h1 id="today-title">{{ selectedAccount?.name || (accounts.length ? '选择角色' : '还没有游戏角色') }}</h1>
              <span v-if="role?.level" class="account-hero-level">Lv.{{ role.level }}</span>
            </div>
          </div>
          <p>
            {{ accounts.length
              ? `已保存 ${accounts.length} 个角色，${autoRenewCount} 个可自动续签`
              : '添加角色后即可开始日常、周常和自动守护' }}
          </p>
        </div>
        <div class="today-hero-actions">
          <template v-if="accounts.length">
            <button class="btn primary large" type="button" :disabled="!canRunDailyNow" @click="runHomeActivity('daily')">
              做日常
            </button>
            <button class="btn large" type="button" :disabled="!canRunCatchupNow" @click="runCatchupNow">一键收菜</button>
            <button class="btn large" type="button" :disabled="Boolean(runningActivity)" @click="openDailyTaskPicker">任务设置</button>
          </template>
          <template v-else>
            <button class="btn primary large" type="button" @click="runPrimaryAction">
              添加第一个角色 <span aria-hidden="true">→</span>
            </button>
          </template>
        </div>
      </div>

      <div v-if="accounts.length" class="hero-at-glance" aria-label="执行摘要">
        <span><strong>{{ executionSelectedAccounts.length }}</strong> 个角色</span>
        <span><strong>{{ dailySelectedCount }}</strong> 项日常</span>
        <span><strong>{{ catchupSteps.length }}</strong> 项收菜</span>
        <button type="button" :aria-expanded="roleOverviewOpen" @click="roleOverviewOpen = !roleOverviewOpen">
          {{ roleOverviewOpen ? '收起角色资料' : '查看角色资料' }}
        </button>
      </div>

      <div v-if="selectedAccount && roleOverviewOpen" class="hero-role-overview" aria-label="当前角色概览">
        <div class="hero-role-bar">
          <div class="hero-role-stats">
            <div><span>战力</span><strong>{{ role ? formatNumber(role.power) : '—' }}</strong></div>
            <div><span>金币</span><strong>{{ role ? formatNumber(role.gold) : '—' }}</strong></div>
            <div><span>钻石</span><strong>{{ role ? formatNumber(role.diamond) : '—' }}</strong></div>
            <div><span>关卡</span><strong>{{ role?.levelId || '—' }}</strong></div>
          </div>
          <div class="quick-grid hero-quick-grid" aria-label="游戏快捷操作">
            <button class="quick-action" :disabled="!!action || Boolean(runningActivity)" @click="runQuick('normal-tower')">咸将塔</button>
            <button class="quick-action" :disabled="!!action || Boolean(runningActivity)" @click="runQuick('evo-tower')">怪异塔</button>
            <button class="quick-action" :disabled="!!action || Boolean(runningActivity)" @click="runQuick('arena')">竞技场</button>
          </div>
        </div>
        <div class="metric-grid hero-metric-grid">
          <div class="surface metric-card">
            <h3>阵容</h3>
            <div v-if="team.length" class="team-grid">
              <div v-for="member in team" :key="member.id" class="team-member">
                <img :src="assetHref(member.avatar)" :alt="member.name" />
                <div class="team-name">{{ member.name }}</div>
                <div class="team-star">{{ member.star ? `${member.star}星` : '' }}</div>
              </div>
            </div>
            <div v-else class="empty">—</div>
          </div>
          <div class="surface metric-card">
            <h3>爬塔</h3>
            <div class="metric-big">{{ role?.tower?.id ? `${role.tower.id} 层` : '—' }}</div>
            <div class="metric-foot"><span>咸将塔体力</span><span>{{ role?.tower?.energy ?? '—' }}</span></div>
            <div class="metric-foot"><span>怪异塔</span><span>{{ evoTowerSummary }}</span></div>
          </div>
          <div class="surface metric-card">
            <h3>盐罐机器人</h3>
            <div class="metric-big">{{ saltRemain }}</div>
            <div class="metric-foot"><span>已领取</span><span>{{ Object.values(role?.bottleHelpers?.bottleHelper || {}).map((pot) => pot.obtainCnt ?? 0).join(' / ') || '—' }}</span></div>
          </div>
          <div class="surface metric-card">
            <h3>挂机奖励</h3>
            <div class="metric-big">{{ formatDuration(Number(role?.hangUp?.hangUpTime || 0)) }}</div>
            <div class="metric-foot"><span>加钟位</span><span>{{ role?.hangUp?.helpFriend?.length || 0 }}</span></div>
          </div>
          <div class="surface metric-card">
            <h3>每日任务</h3>
            <div class="metric-big">{{ role?.dailyTask?.dailyPoint != null ? `${role.dailyTask.dailyPoint} 分` : '—' }}</div>
            <div class="metric-foot"><span>进度</span><span>{{ dailySummary }}</span></div>
          </div>
        </div>
      </div>

      <div class="account-manager account-hero-manager" :class="{ 'mobile-open': accountPanelOpen, 'empty-accounts': !accounts.length }">
        <div class="section-head">
          <div>
            <h2 class="section-title">游戏角色</h2>
            <div class="muted">选择角色、验证连接和添加账号都在这里完成。</div>
          </div>
          <div class="button-row">
            <button v-if="accounts.length" class="btn small" type="button" @click="refreshAccounts">刷新</button>
            <a v-if="!STANDALONE_MOBILE" class="btn small primary" href="/capture.html">微信登录抓号</a>
            <a class="btn small" :class="{ primary: STANDALONE_MOBILE }" :href="importHref">导入账号</a>
            <button class="btn small" type="button" @click="showTokenForm = !showTokenForm">
              {{ showTokenForm ? '收起' : '粘贴 Token' }}
            </button>
          </div>
        </div>

        <button class="mobile-account-toggle" type="button" aria-controls="account-manager-body" :aria-expanded="accountPanelOpen" @click="accountPanelOpen = !accountPanelOpen">
          <span class="mobile-account-toggle-copy">
            <strong>游戏角色</strong>
            <small>{{ accounts.length }} 个角色{{ selectedAccount?.server ? ` · 当前 ${selectedAccount.server}` : '' }} · 切换或添加账号</small>
          </span>
          <span class="mobile-account-toggle-action">{{ accountPanelOpen ? '收起' : '管理 →' }}</span>
        </button>

        <div id="account-manager-body" class="account-manager-body">
          <div v-if="accounts.length" class="account-toolbar">
            <label class="account-search">
              <span>查找角色</span>
              <input v-model.trim="accountSearch" type="search" placeholder="输入角色名、服务器或编号" autocomplete="off" />
            </label>
            <div class="account-toolbar-meta">
              <span class="muted">显示 {{ filteredAccounts.length }} / {{ accounts.length }} 个角色，点选即可切换当前角色</span>
              <button v-if="accountSearch" class="btn small" type="button" @click="accountSearch = ''">清除搜索</button>
            </div>
          </div>

          <div v-if="showTokenForm" class="account-token-form">
            <div class="form-grid">
              <div class="field"><label>角色名称</label><input v-model="tokenName" class="input" placeholder="例如：主号 / 盐场号" /></div>
              <div class="field"><label>服务器（可选）</label><input v-model="tokenServer" class="input" placeholder="例如：5717服" /></div>
              <button class="btn primary" type="button" :disabled="tokenBusy" @click="addToken">
                {{ tokenBusy ? '验证中…' : '验证并保存' }}
              </button>
            </div>
            <div class="field" style="margin-top: 10px">
              <label>Token</label>
              <textarea v-model="tokenInput" class="textarea" placeholder="粘贴 JSON、base64 或纯字符串 Token"></textarea>
            </div>
            <div v-if="tokenMessage" class="hint" style="margin-top: 8px">{{ tokenMessage }}</div>
          </div>

          <div v-if="accounts.length" class="account-list account-list-managed">
            <div v-if="!filteredAccounts.length" class="empty account-search-empty">
              没有找到匹配“{{ accountSearch }}”的角色，换个角色名、服务器或编号试试。
            </div>
            <div
              v-for="account in filteredAccounts"
              :key="accountKey(account)"
              class="account-item account-item-managed"
              :class="{ active: selected === accountKey(account) }"
              @click="selectAccount(account)"
            >
              <div class="account-row-main">
                <span class="account-dot" :class="{ on: selectedAccount && accountKey(account) === accountKey(selectedAccount) }"></span>
                <span class="account-title-block">
                  <strong>{{ account.name || '未命名角色' }}</strong>
                  <span class="account-meta">
                    {{ account.server || '未知服务器' }} · 编号 {{ displayRoleId(account) }}<template v-if="displayUid(account)"> · 微信 {{ displayUid(account) }}</template>
                  </span>
                </span>
              </div>
              <div class="account-flags">
                <span v-if="selected === accountKey(account)" class="pill ok">当前角色</span>
                <span class="pill" :class="isAutoRenewReady(account) ? 'ok' : 'warn'">{{ isAutoRenewReady(account) ? '自动续签' : '仅当前凭证' }}</span>
                <span v-if="formatAccountUpdated(account)" class="account-updated">{{ formatAccountUpdated(account) }}</span>
              </div>
              <div class="button-row account-row-actions">
                <button class="btn small" type="button" @click.stop="beginRename(account)">重命名</button>
                <button class="btn small danger" type="button" @click.stop="deleteAccount(account)">删除</button>
              </div>
              <div v-if="renamingKey === accountKey(account)" class="account-rename-editor" @click.stop>
                <input
                  v-model="renameValue"
                  class="input"
                  maxlength="40"
                  placeholder="输入新的角色名称"
                  @keyup.enter="submitRename(account)"
                  @keyup.esc="cancelRename"
                />
                <button class="btn small primary" type="button" :disabled="renameBusy === accountKey(account)" @click="submitRename(account)">
                  {{ renameBusy === accountKey(account) ? '保存中…' : '保存' }}
                </button>
                <button class="btn small" type="button" :disabled="renameBusy === accountKey(account)" @click="cancelRename">取消</button>
              </div>
            </div>
          </div>
          <div v-else class="empty">添加后，角色会自动出现在这里。</div>
        </div>
      </div>
    </section>

    <section id="execution-roles" class="surface card execution-roles-card" :class="{ open: executionRolesOpen }" aria-labelledby="execution-roles-title">
      <div class="section-head">
        <div>
          <h2 id="execution-roles-title" class="section-title">执行角色</h2>
        </div>
        <div class="execution-roles-actions">
          <span class="execution-roles-count">已选 {{ executionSelectedAccounts.length }} / {{ accounts.length }}</span>
          <button type="button" :disabled="!accounts.length || Boolean(runningActivity)" @click="selectAllExecutionAccounts">全选</button>
          <button type="button" :disabled="!accounts.length || Boolean(runningActivity)" @click="selectCurrentExecutionAccount">仅当前</button>
          <button type="button" :disabled="!accounts.length" :aria-expanded="executionRolesOpen" @click="executionRolesOpen = !executionRolesOpen">
            {{ executionRolesOpen ? '收起角色' : '选择角色' }}
          </button>
        </div>
      </div>
      <div v-if="accounts.length && executionRolesOpen" class="catchup-account-grid execution-account-grid">
        <label
          v-for="account in accounts"
          :key="accountKey(account)"
          class="catchup-account-option"
          :class="{ active: executionSelectedKeys.includes(accountKey(account)) }"
        >
          <input
            v-model="executionSelectedKeys"
            type="checkbox"
            :value="accountKey(account)"
            :disabled="Boolean(runningActivity)"
            @change="persistExecutionSelection"
          />
          <span class="catchup-account-check" aria-hidden="true">✓</span>
          <span class="catchup-account-copy">
            <strong>{{ account.name || '未命名角色' }}</strong>
            <small>{{ account.server || '未知服务器' }}</small>
          </span>
        </label>
      </div>
      <div v-if="!accounts.length" class="catchup-empty-inline">还没有角色，添加游戏角色后即可在这里勾选执行。</div>
    </section>

    <section v-if="!STANDALONE_MOBILE" class="scene-section" aria-label="活动与任务入口">
      <div class="section-head">
        <div>
          <h2 class="section-title">快捷执行</h2>
        </div>
      </div>
      <div class="scene-grid activity-scene-grid">
        <button
          v-for="group in taskGroupCards"
          :key="group.key"
          class="scene-card"
          type="button"
          :disabled="Boolean(runningActivity)"
          @click="runHomeActivity(group.key)"
        >
          <span class="scene-icon" :class="{ ok: group.key === 'daily', warn: group.key === 'monthly' }">{{ group.icon }}</span>
          <span class="scene-copy">
            <strong>{{ group.label }}</strong>
            <small>{{ group.selectedTasks.length ? `已选 ${group.selectedTasks.length} 项 · ${executionSelectedAccounts.length} 个角色` : '还没有勾选任务，去任务页勾选' }}</small>
          </span>
          <span class="scene-arrow">{{ runningActivity === group.key ? '执行中…' : '执行' }}</span>
        </button>
        <button class="scene-card" type="button" @click="openCatchupWorkspace">
          <span class="scene-icon ok">收</span>
          <span class="scene-copy">
            <strong>一键收菜</strong>
            <small>{{ catchupRecipeLabel }} · {{ catchupSteps.length }} 项步骤 · {{ executionSelectedAccounts.length }} 个角色</small>
          </span>
          <span class="scene-arrow">配置</span>
        </button>
      </div>
    </section>

    <section id="activity-console" class="catchup-center surface" :class="{ 'console-collapsed': !activityConsoleOpen }" aria-labelledby="activity-console-title">
      <div v-if="!activityConsoleOpen" class="activity-console-collapsed">
        <div>
          <span class="catchup-kicker">执行台</span>
          <strong>{{ activeActivityRun ? '最近结果' : '配置与结果' }} · {{ activeActivityMeta.title }}</strong>
          <small>{{ executionSelectedAccounts.length }} 个角色 · {{ activeActivityCount }} 项{{ activeActivity === 'catchup' ? '步骤' : '任务' }}</small>
        </div>
        <button class="btn small" type="button" @click="activityConsoleOpen = true">展开</button>
      </div>

      <template v-if="activityConsoleOpen">
      <div class="catchup-heading">
        <div class="catchup-heading-copy">
          <span class="catchup-kicker">{{ activeActivityMeta.kicker }}</span>
          <h2 id="activity-console-title">{{ activeActivityMeta.title }}</h2>
          <p>{{ activeActivityMeta.description }}</p>
        </div>
        <div class="catchup-reading">
          <template v-if="activeActivity === 'catchup'">
            <span>当前配方</span>
            <strong>{{ catchupRecipeLabel }}</strong>
            <small>{{ executionSelectedAccounts.length }} 个角色 · {{ catchupSteps.length }} 项步骤</small>
          </template>
          <template v-else>
            <span>执行角色</span>
            <strong>{{ executionSelectedAccounts.length }} 个角色</strong>
            <small>{{ activeTaskGroup?.selectedTasks.length || 0 }} 项任务已勾选</small>
          </template>
          <button class="btn small catchup-collapse-button" type="button" @click="activityConsoleOpen = false">收起执行台</button>
        </div>
      </div>

      <template v-if="activeActivity === 'catchup'">
        <div class="catchup-recipe-bar">
          <div class="catchup-recipe-options" aria-label="常用配方">
            <button
              v-for="preset in CATCHUP_PRESETS"
              :key="preset.key"
              class="catchup-recipe-chip"
              :class="{ active: catchupPreset?.key === preset.key }"
              type="button"
              :title="preset.description"
              @click="applyCatchupPreset(preset)"
            >
              {{ preset.label }}
            </button>
          </div>
          <div v-if="savedCatchupRecipes.length" class="catchup-saved-options" aria-label="我的配方">
            <span>我的配方</span>
            <div
              v-for="recipe in savedCatchupRecipes"
              :key="recipe.id"
              class="catchup-saved-chip"
              :class="{ active: catchupActiveSavedRecipe?.id === recipe.id }"
            >
              <button type="button" class="catchup-saved-main" @click="applySavedCatchupRecipe(recipe)">{{ recipe.name }}</button>
              <button type="button" class="catchup-saved-delete" :aria-label="`删除配方${recipe.name}`" @click.stop="deleteSavedCatchupRecipe(recipe)">×</button>
            </div>
          </div>
          <button class="btn small catchup-save-toggle" type="button" @click="catchupSaveOpen = !catchupSaveOpen">
            {{ catchupSaveOpen ? '收起' : '保存为配方' }}
          </button>
        </div>

        <div v-if="catchupSaveOpen" class="catchup-save-row">
          <label for="catchup-recipe-name">配方名称</label>
          <input id="catchup-recipe-name" v-model="catchupRecipeName" class="input" maxlength="32" placeholder="例如：晚间收菜" @keyup.enter="saveCurrentCatchupRecipe" />
          <button class="btn small primary" type="button" @click="saveCurrentCatchupRecipe">保存配方</button>
          <button class="btn small" type="button" @click="catchupSaveOpen = false">取消</button>
        </div>
      </template>

      <div class="catchup-layout">
        <div class="catchup-config">
          <template v-if="activeActivity === 'catchup'">
            <div class="catchup-block-head">
              <div>
                <h3>收菜内容</h3>
                <span>只执行勾选的项目；挂机、盐罐和功法会共用一次角色连接</span>
              </div>
            </div>
            <div class="catchup-action-grid">
              <label class="catchup-action-option" :class="{ active: catchupRecipe.hangup }">
                <input v-model="catchupRecipe.hangup" type="checkbox" />
                <span class="catchup-action-mark">挂</span>
                <span>
                  <strong>挂机加钟与领奖</strong>
                  <small>先领取奖励，回读后补足最多 4 位好友加钟，再领取一次</small>
                </span>
              </label>
              <div class="catchup-action-option catchup-salt-option" :class="{ active: catchupRecipe.salt }">
                <label class="catchup-action-main">
                  <input v-model="catchupRecipe.salt" type="checkbox" />
                  <span class="catchup-action-mark">罐</span>
                  <span>
                    <strong>盐罐</strong>
                    <small>可选择只续时、续时同时领罐，或只领已经到期的罐子</small>
                  </span>
                </label>
                <div v-if="catchupRecipe.salt" class="catchup-salt-mode">
                  <label for="catchup-salt-mode">盐罐方式</label>
                  <select id="catchup-salt-mode" v-model="catchupRecipe.saltMode" class="select">
                    <option v-for="option in catchupSaltModeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                  </select>
                </div>
              </div>
              <label class="catchup-action-option" :class="{ active: catchupRecipe.legacy }">
                <input v-model="catchupRecipe.legacy" type="checkbox" />
                <span class="catchup-action-mark">功</span>
                <span>
                  <strong>功法探索</strong>
                  <small>活动开放时领取奖励，并重新开始本次探索计时</small>
                </span>
              </label>
            </div>
            <p class="catchup-safety-note">执行顺序由系统处理。某项失败会继续后续安全项目；一旦触发协议保护或账号保护，后续步骤立即停止。</p>
          </template>

          <template v-else>
            <div class="catchup-block-head">
              <div>
                <h3>本次执行项目</h3>
                <span>任务页“{{ activeTaskGroup?.label }}”分组已勾选 {{ activeTaskGroup?.selectedTasks.length || 0 }} 项</span>
              </div>
              <div class="catchup-inline-actions">
                <button type="button" @click="openDailyTaskPicker">去任务页调整</button>
              </div>
            </div>
            <div v-if="activeTaskGroup?.selectedTasks.length" class="console-task-list">
              <div
                v-for="task in activeTaskGroup.selectedTasks"
                :key="`${activeActivity}-${task.key}`"
                class="catchup-action-option active console-task-item"
              >
                <span class="catchup-action-mark">{{ task.label.slice(0, 1) }}</span>
                <span>
                  <strong>{{ task.label }} · {{ task.cost }}</strong>
                  <small>{{ task.description }}</small>
                </span>
              </div>
            </div>
            <div v-else class="catchup-empty-inline">“{{ activeTaskGroup?.label }}”还没有勾选任务。请到任务页勾选想执行的项目，再回来点击立即执行。</div>
            <p class="catchup-safety-note">执行时今日已完成的项目会自动跳过；需要消耗资源的项目只会按你在任务页的勾选执行。</p>
          </template>
        </div>

        <aside class="catchup-run-panel" aria-label="活动执行与结果">
          <div class="catchup-run-head">
            <div>
              <span>本次准备</span>
              <strong>{{ executionSelectedAccounts.length }} 个角色 · {{ activeActivityCount }} {{ activeActivity === 'catchup' ? '个步骤' : '项任务' }}</strong>
            </div>
            <span class="catchup-run-mode">真实执行</span>
          </div>
          <p class="catchup-run-copy">
            {{ activeActivityStepLabels.length
              ? activeActivityStepLabels.join(' → ')
              : (activeActivity === 'catchup' ? '请从左侧至少勾选一项收菜内容。' : '当前分组还没有勾选任务，请先到任务页勾选。') }}
          </p>
          <div class="catchup-run-actions">
            <template v-if="activeActivity === 'catchup'">
              <button
                class="btn primary catchup-run-button"
                type="button"
                :disabled="Boolean(runningActivity) || !executionSelectedAccounts.length || !catchupSteps.length"
                @click="runCatchupNow"
              >
                {{ runningActivity === 'catchup' ? '正在收菜…' : '一键执行收菜' }}
              </button>
              <button
                v-if="catchupFailedSteps.length"
                class="btn catchup-retry-button"
                type="button"
                :disabled="Boolean(runningActivity)"
                @click="retryFailedCatchup"
              >
                只重试失败项（{{ catchupFailedSteps.length }}）
              </button>
            </template>
            <template v-else>
              <button
                class="btn primary catchup-run-button"
                type="button"
                :disabled="!canRunActiveActivity"
                @click="runHomeActivity(activeActivity)"
              >
                {{ runningActivity === activeActivity ? `正在执行${activeActivityMeta.title}…` : `立即执行${activeActivityMeta.title}` }}
              </button>
              <button
                v-if="runningActivity === activeActivity"
                class="btn catchup-retry-button"
                type="button"
                @click="stopHomeActivity"
              >
                停止
              </button>
            </template>
          </div>

          <div v-if="activeActivityRun" class="catchup-result-board">
            <div class="catchup-result-summary">
              <div><span>角色</span><strong>{{ activeActivityRunCounts.total }}</strong></div>
              <div class="ok"><span>完成</span><strong>{{ activeActivityRunCounts.success }}</strong></div>
              <div class="partial"><span>部分</span><strong>{{ activeActivityRunCounts.partial }}</strong></div>
              <div class="error"><span>失败</span><strong>{{ activeActivityRunCounts.failed }}</strong></div>
            </div>
            <div class="catchup-account-results">
              <article v-for="row in activeActivityRun.rows" :key="row.key" class="catchup-account-result" :class="row.status">
                <div class="catchup-account-result-head">
                  <div>
                    <strong>{{ row.name }}</strong>
                    <small>{{ row.detail }}</small>
                  </div>
                  <span class="catchup-result-pill" :class="row.status">{{ activityStatusLabel(row.status) }}</span>
                </div>
                <div v-if="activeActivityRun.kind === 'catchup'" class="catchup-step-list">
                  <div v-for="step in row.steps" :key="step.id" class="catchup-step" :class="step.status">
                    <span class="catchup-step-dot" aria-hidden="true"></span>
                    <div>
                      <strong>{{ step.label }}</strong>
                      <small>{{ step.message }}</small>
                    </div>
                  </div>
                </div>
                <details v-else class="activity-step-details" :open="['running', 'error', 'partial'].includes(row.status)">
                  <summary>任务明细（{{ row.steps.length }} 项）</summary>
                  <div class="catchup-step-list">
                    <div v-for="step in row.steps" :key="step.id" class="catchup-step" :class="step.status">
                      <span class="catchup-step-dot" aria-hidden="true"></span>
                      <div>
                        <strong>{{ step.label }}</strong>
                        <small>{{ step.message }}</small>
                      </div>
                    </div>
                  </div>
                </details>
              </article>
            </div>
          </div>
          <div v-else class="catchup-idle-state">
            <span class="catchup-idle-mark">禾</span>
            <div>
              <strong>还没有执行{{ activeActivityMeta.title }}</strong>
              <small>点击上方按钮后，这里会按角色显示每一步的真实结果，并同步写入下方日志。</small>
            </div>
          </div>

          <div class="catchup-live-log-wrap">
            <div class="catchup-live-log-head">
              <div>
                <h3>执行日志</h3>
                <span>同步显示首页与任务页完整日志</span>
              </div>
              <button type="button" @click="clearLogs">清空</button>
            </div>
            <div class="catchup-live-log" role="log" aria-live="polite">
              <div v-if="!activityLogs.length" class="catchup-log-line muted">等待操作…</div>
              <div v-for="item in activityLogs" :key="item.id" class="catchup-log-line" :class="item.level">{{ item.message }}</div>
            </div>
          </div>
        </aside>
      </div>
      </template>
    </section>

    <section v-if="accounts.length" class="surface card records-card">
      <div class="records-layout">
        <div class="records-column recent-runs-card">
          <div class="section-head">
            <div>
              <h2 class="section-title">最近执行</h2>
            </div>
            <button class="btn small" type="button" @click="router.push({ path: '/admin/daily-tasks', query: { panel: 'history' } })">查看全部</button>
          </div>
          <RunHistoryList :items="runHistory" :limit="4" compact />
        </div>

        <div class="records-column dashboard-log-card records-log-column" :class="{ 'mobile-open': mobileLogsOpen }">
          <div class="section-head">
            <h2 class="section-title">日志</h2>
            <span class="muted">{{ loading ? '正在读取角色…' : '' }}</span>
            <button class="btn small desktop-log-clear" type="button" @click="clearLogs">清空</button>
            <button class="btn small mobile-log-toggle" type="button" aria-controls="dashboard-log-body" :aria-expanded="mobileLogsOpen" @click="mobileLogsOpen = !mobileLogsOpen">
              {{ mobileLogsOpen ? '收起' : `${logs.length} 条` }}
            </button>
          </div>
          <div id="dashboard-log-body" class="dashboard-log-body">
            <div class="button-row mobile-log-actions">
              <button class="btn small" type="button" @click="clearLogs">清空日志</button>
            </div>
            <div class="log" role="log" aria-live="polite">
              <div v-if="!logs.length" class="log-line muted">等待操作…</div>
              <div v-for="item in logs" :key="item.id" class="log-line" :class="item.level">{{ item.message }}</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.scene-section { display: grid; }
.activity-scene-grid .scene-card { min-height: 88px; }
.activity-scene-grid .scene-card:disabled { opacity: .72; cursor: not-allowed; }

.today-hero.account-hero {
  display: block;
  scroll-margin-top: 86px;
  padding: 26px 26px 22px;
}
.today-hero.account-hero .today-hero-top {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 22px;
  flex-wrap: wrap;
}
.today-hero.account-hero .today-hero-copy { flex: 1 1 420px; }
.today-hero.account-hero .today-hero-actions {
  margin-top: 0;
  align-self: flex-end;
  flex-shrink: 0;
}
.today-hero.account-hero .today-hero-actions .btn:disabled { opacity: .48; cursor: not-allowed; }
.today-hero.account-hero .today-hero-name-line {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 14px 0 8px;
}
.today-hero.account-hero .account-hero-avatar {
  width: 54px;
  height: 54px;
  flex: 0 0 54px;
  object-fit: contain;
}
.today-hero.account-hero .today-hero-name-copy {
  display: flex;
  align-items: baseline;
  gap: 9px;
  flex-wrap: wrap;
  min-width: 0;
}
.today-hero.account-hero .today-hero-name-line h1 { margin: 0; }
.account-hero-level {
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.hero-at-glance {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid color-mix(in srgb, var(--line) 82%, transparent);
  color: var(--sub);
  font-size: 12px;
}
.hero-at-glance strong { color: var(--ink); font-size: 14px; font-variant-numeric: tabular-nums; }
.hero-at-glance button {
  margin-left: auto;
  padding: 3px 0;
  border: 0;
  color: var(--accent);
  background: transparent;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}
.hero-role-overview {
  position: relative;
  z-index: 1;
  display: grid;
  gap: 12px;
  margin-top: 12px;
  padding-top: 16px;
  border-top: 1px solid color-mix(in srgb, var(--line) 82%, transparent);
}
.hero-role-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.hero-role-stats {
  display: flex;
  align-items: center;
  gap: 24px;
  flex-wrap: wrap;
}
.hero-role-stats > div { display: grid; gap: 2px; }
.hero-role-stats span { color: var(--sub); font-size: 11px; }
.hero-role-stats strong {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.quick-grid.hero-quick-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  width: min(100%, 360px);
}
.metric-grid.hero-metric-grid { gap: 10px; }
.account-hero-manager {
  position: relative;
  z-index: 1;
  margin-top: 22px;
  padding-top: 20px;
  border-top: 1px solid color-mix(in srgb, var(--line) 82%, transparent);
}
.account-hero-manager .section-head { margin-bottom: 12px; }
.account-hero-manager .account-list-managed { margin-top: 10px; }
.account-hero-manager > .mobile-account-toggle {
  display: flex !important;
  width: 100%;
  min-height: 46px;
  padding: 9px 0 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border: 0;
  color: var(--ink);
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.account-hero-manager .mobile-account-toggle-copy { display: grid; min-width: 0; gap: 2px; }
.account-hero-manager .mobile-account-toggle-copy strong { font-size: 13px; }
.account-hero-manager .mobile-account-toggle-copy small { color: var(--sub); font-size: 11px; }
.account-hero-manager .mobile-account-toggle-action { flex: 0 0 auto; color: var(--accent); font-size: 12px; font-weight: 650; }
.account-hero-manager > .section-head { display: none; }
.account-hero-manager > .account-manager-body { display: none; }
.account-hero-manager.mobile-open > .section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
  padding-top: 10px;
}
.account-hero-manager.mobile-open > .section-head > div:first-child { display: none; }
.account-hero-manager.mobile-open > .account-manager-body { display: grid; gap: 12px; padding-top: 8px; }

.records-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, .95fr);
  gap: 22px;
}
.records-column { min-width: 0; }
.records-log-column {
  padding-left: 22px;
  border-left: 1px solid color-mix(in srgb, var(--line) 82%, transparent);
}
.records-log-column .log { height: 214px; }

.execution-roles-card { padding: 15px 20px; }
.execution-roles-card .section-head { align-items: center; margin-bottom: 0; }
.execution-roles-card.open .section-head { margin-bottom: 12px; }
.execution-roles-card .muted { max-width: 780px; margin: 0; }
.execution-roles-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.execution-roles-count { color: var(--sub); font-size: 12.5px; white-space: nowrap; }
.execution-roles-actions button {
  padding: 2px 0;
  border: 0;
  color: var(--accent);
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.execution-roles-actions button:disabled { opacity: .45; cursor: not-allowed; }
.catchup-account-grid.execution-account-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 0; }
.console-task-list {
  display: grid;
  gap: 8px;
  max-height: 360px;
  margin-top: 12px;
  overflow: auto;
  padding-right: 3px;
}
.catchup-action-option.console-task-item { cursor: default; }
.activity-step-details { margin-top: 10px; }
.activity-step-details summary { color: var(--sub); font-size: 11.5px; cursor: pointer; }
.activity-step-details .catchup-step-list { margin-top: 8px; }
.catchup-account-result.stopped { border-left-color: var(--accent); }
.catchup-result-pill.stopped {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 32%, var(--line));
}

.catchup-center {
  position: relative;
  overflow: hidden;
  scroll-margin-top: 86px;
  padding: 24px;
  border-color: color-mix(in srgb, var(--accent) 28%, var(--line));
  background:
    radial-gradient(circle at 100% 0, color-mix(in srgb, var(--accent) 12%, transparent) 0, transparent 34%),
    linear-gradient(145deg, color-mix(in srgb, var(--accent-soft) 52%, var(--raised)), var(--raised) 46%);
  box-shadow: var(--shadow);
}
.catchup-center.console-collapsed { padding: 13px 18px; scroll-margin-top: 86px; }
.activity-console-collapsed {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.activity-console-collapsed > div { display: grid; min-width: 0; gap: 2px; }
.activity-console-collapsed .catchup-kicker { margin: 0; }
.activity-console-collapsed strong { color: var(--ink); font-size: 15px; }
.activity-console-collapsed small { color: var(--sub); font-size: 12px; }
.activity-console-collapsed .btn { flex: 0 0 auto; min-height: 34px; }
.catchup-collapse-button { justify-self: start; min-height: 32px; margin-top: 2px; }
.catchup-center::before {
  position: absolute;
  inset: 0 0 auto;
  height: 4px;
  background: linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 35%, var(--warn)) 58%, transparent);
  content: '';
}
.catchup-heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(210px, 270px);
  gap: 20px;
  align-items: start;
}
.catchup-heading-copy { min-width: 0; }
.catchup-kicker {
  display: inline-flex;
  padding: 4px 9px;
  border: 1px solid color-mix(in srgb, var(--accent) 28%, var(--line));
  border-radius: 999px;
  color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent-soft) 80%, var(--raised));
  font-size: 12px;
  font-weight: 650;
}
.catchup-heading h2 {
  margin: 11px 0 8px;
  color: var(--ink);
  font-size: clamp(25px, 3vw, 32px);
  line-height: 1.15;
  letter-spacing: -.03em;
}
.catchup-heading p {
  max-width: 700px;
  margin: 0;
  color: var(--sub);
  font-size: 14px;
  line-height: 1.7;
}
.catchup-reading {
  display: grid;
  gap: 4px;
  padding: 15px 16px;
  border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--line));
  border-radius: 14px;
  background: color-mix(in srgb, var(--raised) 88%, transparent);
}
.catchup-reading span,
.catchup-reading small { color: var(--sub); font-size: 12px; }
.catchup-reading strong {
  overflow: hidden;
  color: var(--accent-ink);
  font-size: 17px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.catchup-recipe-bar {
  display: flex;
  margin-top: 20px;
  padding: 12px 0;
  align-items: center;
  gap: 10px;
  border-top: 1px solid color-mix(in srgb, var(--line) 78%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--line) 78%, transparent);
}
.catchup-recipe-options,
.catchup-saved-options {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.catchup-saved-options { flex: 1; }
.catchup-saved-options > span { color: var(--sub); font-size: 12px; white-space: nowrap; }
.catchup-recipe-chip,
.catchup-saved-chip {
  min-height: 34px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--sub);
  background: color-mix(in srgb, var(--raised) 82%, transparent);
  font-size: 12.5px;
  font-weight: 550;
  transition: border-color .16s ease, color .16s ease, background .16s ease;
}
.catchup-recipe-chip { padding: 0 12px; }
.catchup-recipe-chip:hover,
.catchup-saved-chip:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--line)); color: var(--ink); }
.catchup-recipe-chip.active,
.catchup-saved-chip.active {
  border-color: var(--accent);
  color: var(--primary-ink);
  background: var(--primary-bg);
}
.catchup-saved-chip { display: inline-flex; overflow: hidden; align-items: center; }
.catchup-saved-main,
.catchup-saved-delete {
  border: 0;
  color: inherit;
  background: transparent;
  font: inherit;
}
.catchup-saved-main { min-height: 32px; padding: 0 5px 0 12px; }
.catchup-saved-delete {
  display: grid;
  width: 28px;
  min-height: 32px;
  place-items: center;
  font-size: 16px;
  opacity: .62;
}
.catchup-saved-delete:hover { background: color-mix(in srgb, currentColor 15%, transparent); opacity: 1; }
.catchup-save-toggle { margin-left: auto; white-space: nowrap; }
.catchup-save-row {
  display: grid;
  grid-template-columns: auto minmax(180px, 1fr) auto auto;
  margin-top: 12px;
  padding: 12px;
  align-items: center;
  gap: 9px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--raised);
}
.catchup-save-row label { color: var(--sub); font-size: 12.5px; }

.catchup-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.03fr) minmax(360px, .97fr);
  gap: 18px;
  margin-top: 18px;
}
.catchup-config,
.catchup-run-panel {
  min-width: 0;
  padding: 17px;
  border: 1px solid var(--line);
  border-radius: 16px;
}
.catchup-config { background: color-mix(in srgb, var(--raised) 78%, transparent); }
.catchup-run-panel {
  border-color: color-mix(in srgb, var(--accent) 30%, var(--line));
  background: color-mix(in srgb, var(--accent-soft) 32%, var(--raised));
}
.catchup-block-head,
.catchup-run-head,
.catchup-live-log-head,
.catchup-account-result-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.catchup-block-head h3,
.catchup-live-log-head h3 { margin: 0 0 3px; font-size: 14px; }
.catchup-block-head span,
.catchup-live-log-head span { color: var(--sub); font-size: 12px; line-height: 1.45; }
.catchup-inline-actions { display: flex; gap: 8px; }
.catchup-inline-actions button,
.catchup-live-log-head button {
  padding: 2px 0;
  border: 0;
  color: var(--accent);
  background: transparent;
  font-size: 12px;
  font-weight: 600;
}
.catchup-account-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 11px;
}
.catchup-account-option {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  min-height: 58px;
  padding: 10px 11px;
  align-items: center;
  gap: 9px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--raised);
  cursor: pointer;
}
.catchup-account-option.active {
  border-color: color-mix(in srgb, var(--accent) 38%, var(--line));
  background: color-mix(in srgb, var(--accent-soft) 52%, var(--raised));
}
.catchup-account-option input,
.catchup-action-option input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.catchup-account-option:focus-within,
.catchup-action-option:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
.catchup-account-check {
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  color: transparent;
  background: var(--surface);
  font-size: 12px;
  font-weight: 800;
}
.catchup-account-option.active .catchup-account-check { border-color: var(--accent); color: var(--primary-ink); background: var(--accent); }
.catchup-account-copy { display: grid; min-width: 0; gap: 2px; }
.catchup-account-copy strong,
.catchup-account-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.catchup-account-copy strong { font-size: 13.5px; }
.catchup-account-copy small { color: var(--sub); font-size: 11.5px; }
.catchup-empty-inline {
  margin-top: 11px;
  padding: 18px 14px;
  border: 1px dashed var(--line-strong);
  border-radius: 12px;
  color: var(--sub);
  background: var(--surface);
  font-size: 12.5px;
  line-height: 1.6;
}

.catchup-action-heading { margin-top: 20px; }
.catchup-action-grid { display: grid; gap: 8px; margin-top: 11px; }
.catchup-action-option {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  padding: 11px 12px;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--line);
  border-left: 3px solid transparent;
  border-radius: 12px;
  background: var(--raised);
  cursor: pointer;
}
.catchup-action-option.active {
  border-left-color: var(--accent);
  background: color-mix(in srgb, var(--accent-soft) 48%, var(--raised));
}
.catchup-action-mark {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 10px;
  color: var(--accent-ink);
  background: var(--accent-soft);
  font-size: 13px;
  font-weight: 700;
}
.catchup-action-option > span:last-child,
.catchup-action-main > span:last-child { display: grid; min-width: 0; gap: 2px; }
.catchup-action-option strong { font-size: 13.5px; }
.catchup-action-option small { color: var(--sub); font-size: 12px; line-height: 1.5; }
.catchup-salt-option { display: block; cursor: default; }
.catchup-action-main {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  cursor: pointer;
}
.catchup-salt-mode {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  margin-top: 10px;
  padding-top: 10px;
  align-items: center;
  gap: 10px;
  border-top: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
}
.catchup-salt-mode label { color: var(--sub); font-size: 12px; }
.catchup-salt-mode .select { min-height: 36px; font-size: 12.5px; }
.catchup-safety-note {
  margin: 12px 2px 0;
  color: var(--sub);
  font-size: 11.5px;
  line-height: 1.6;
}

.catchup-run-head > div { display: grid; gap: 3px; }
.catchup-run-head span { color: var(--sub); font-size: 12px; }
.catchup-run-head strong { font-size: 15px; }
.catchup-run-mode {
  padding: 3px 8px;
  border: 1px solid color-mix(in srgb, var(--ok) 32%, var(--line));
  border-radius: 999px;
  color: var(--ok) !important;
  background: color-mix(in srgb, var(--ok) 7%, var(--raised));
  white-space: nowrap;
}
.catchup-run-copy {
  min-height: 42px;
  margin: 12px 0 0;
  color: var(--sub);
  font-size: 12.5px;
  line-height: 1.65;
}
.catchup-run-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.catchup-run-button { min-height: 44px; flex: 1 1 190px; }
.catchup-retry-button { min-height: 44px; }
.catchup-result-board { margin-top: 15px; }
.catchup-result-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--raised);
}
.catchup-result-summary > div { display: grid; padding: 9px 10px; gap: 1px; border-right: 1px solid var(--line); }
.catchup-result-summary > div:last-child { border-right: 0; }
.catchup-result-summary span { color: var(--sub); font-size: 11px; }
.catchup-result-summary strong { font-size: 18px; font-variant-numeric: tabular-nums; }
.catchup-result-summary .ok strong { color: var(--ok); }
.catchup-result-summary .partial strong { color: var(--warn); }
.catchup-result-summary .error strong { color: var(--err); }
.catchup-account-results { display: grid; gap: 9px; margin-top: 10px; }
.catchup-account-result {
  padding: 12px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--line-strong);
  border-radius: 12px;
  background: var(--raised);
}
.catchup-account-result.success { border-left-color: var(--ok); }
.catchup-account-result.partial { border-left-color: var(--warn); }
.catchup-account-result.error { border-left-color: var(--err); }
.catchup-account-result.running { border-left-color: var(--accent); }
.catchup-account-result-head > div { display: grid; min-width: 0; gap: 2px; }
.catchup-account-result-head strong { font-size: 13.5px; }
.catchup-account-result-head small { color: var(--sub); font-size: 11.5px; line-height: 1.45; }
.catchup-result-pill {
  padding: 3px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--sub);
  font-size: 11px;
  white-space: nowrap;
}
.catchup-result-pill.success { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 32%, var(--line)); }
.catchup-result-pill.partial { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 32%, var(--line)); }
.catchup-result-pill.error { color: var(--err); border-color: color-mix(in srgb, var(--err) 32%, var(--line)); }
.catchup-result-pill.running { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 32%, var(--line)); }
.catchup-step-list { display: grid; gap: 6px; margin-top: 10px; }
.catchup-step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 8px;
}
.catchup-step-dot { width: 7px; height: 7px; margin-top: 5px; border-radius: 50%; background: var(--line-strong); }
.catchup-step.running .catchup-step-dot { background: var(--accent); box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 15%, transparent); }
.catchup-step.success .catchup-step-dot { background: var(--ok); }
.catchup-step.skipped .catchup-step-dot { background: var(--warn); }
.catchup-step.error .catchup-step-dot { background: var(--err); }
.catchup-step > div { display: grid; gap: 1px; }
.catchup-step strong { font-size: 12px; font-weight: 600; }
.catchup-step small { color: var(--sub); font-size: 11.5px; line-height: 1.45; overflow-wrap: anywhere; }
.catchup-idle-state {
  display: flex;
  margin-top: 15px;
  padding: 18px 15px;
  align-items: center;
  gap: 12px;
  border: 1px dashed color-mix(in srgb, var(--accent) 34%, var(--line));
  border-radius: 13px;
  background: color-mix(in srgb, var(--raised) 74%, transparent);
}
.catchup-idle-mark {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  place-items: center;
  border-radius: 12px;
  color: var(--accent-ink);
  background: var(--accent-soft);
  font-weight: 700;
}
.catchup-idle-state div { display: grid; gap: 3px; }
.catchup-idle-state strong { font-size: 13px; }
.catchup-idle-state small { color: var(--sub); font-size: 12px; line-height: 1.5; }

.catchup-live-log-wrap { margin-top: 16px; }
.catchup-live-log-head { margin-bottom: 7px; }
.catchup-live-log {
  height: 132px;
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: var(--surface);
  color: var(--sub);
  font: 11px/1.7 var(--mono);
}
.catchup-log-line { white-space: pre-wrap; overflow-wrap: anywhere; }
.catchup-log-line.ok { color: var(--ok); }
.catchup-log-line.warn { color: var(--warn); }
.catchup-log-line.err { color: var(--err); }
.catchup-log-line.info { color: var(--sub); }

@media (max-width: 980px) {
  .catchup-heading { grid-template-columns: 1fr; }
  .catchup-reading { max-width: 320px; }
  .catchup-layout { grid-template-columns: 1fr; }
  .catchup-account-grid.execution-account-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 680px) {
  .execution-roles-card { padding: 12px 14px; }
  .execution-roles-card .section-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .execution-roles-card .muted { display: none; }
  .execution-roles-actions { justify-content: flex-start; gap: 8px; }
  .catchup-account-grid.execution-account-grid { grid-template-columns: 1fr; }
  .catchup-center { padding: 18px 15px; border-radius: 16px; }
  .catchup-center.console-collapsed { padding: 12px 14px; }
  .activity-console-collapsed { gap: 10px; }
  .activity-console-collapsed .catchup-kicker { display: none; }
  .activity-console-collapsed strong { font-size: 14px; }
  .activity-console-collapsed small { font-size: 11.5px; }
  .catchup-recipe-bar { align-items: flex-start; flex-wrap: wrap; }
  .catchup-saved-options { order: 3; flex-basis: 100%; }
  .catchup-save-toggle { margin-left: 0; }
  .catchup-save-row { grid-template-columns: 1fr 1fr; }
  .catchup-save-row label,
  .catchup-save-row .input { grid-column: 1 / -1; }
  .catchup-account-grid { grid-template-columns: 1fr; }
  .catchup-config,
  .catchup-run-panel { padding: 14px; }
  .catchup-result-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .catchup-result-summary > div:nth-child(2) { border-right: 0; }
  .catchup-result-summary > div:nth-child(-n+2) { border-bottom: 1px solid var(--line); }
  .catchup-run-actions { display: grid; }
  .catchup-run-button,
  .catchup-retry-button { width: 100%; }
}

@media (max-width: 700px) {
  .today-hero.account-hero .today-hero-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .today-hero.account-hero .today-hero-actions .btn.primary { grid-column: 1 / -1; }
  .today-hero.account-hero {
    padding: 16px 16px 6px;
    scroll-margin-top: calc(var(--mobile-appbar-height) + 10px);
  }
  .today-hero.account-hero .today-hero-top { display: block; }
  .today-hero.account-hero .today-hero-actions {
    margin-top: 14px;
    width: 100%;
  }
  .today-hero.account-hero .today-hero-name-line { gap: 9px; margin: 10px 0 6px; }
  .today-hero.account-hero .account-hero-avatar { width: 42px; height: 42px; flex-basis: 42px; }
  .account-hero-level { font-size: 12px; }
  .hero-role-overview { margin-top: 14px; padding-top: 12px; gap: 10px; }
  .hero-at-glance { gap: 6px 12px; margin-top: 10px; padding-top: 9px; font-size: 11.5px; }
  .hero-at-glance strong { font-size: 13px; }
  .hero-at-glance button { margin-left: auto; font-size: 11.5px; }
  .hero-role-bar { display: grid; gap: 10px; }
  .hero-role-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    width: 100%;
  }
  .hero-role-stats span { font-size: 10.5px; }
  .hero-role-stats strong { font-size: 13px; }
  .quick-grid.hero-quick-grid { width: 100%; gap: 6px; }
  .today-hero.account-hero .account-hero-manager {
    margin-top: 12px;
    padding-top: 0;
  }
  .today-hero.account-hero .account-manager > .mobile-account-toggle { padding: 12px 0; }
  .today-hero.account-hero .account-manager.mobile-open > .section-head { padding: 0 0 10px; }
  .today-hero.account-hero .account-manager-body { padding: 0 0 12px; }
  .records-card { padding: 0; overflow: hidden; }
  .records-layout { grid-template-columns: 1fr; gap: 0; }
  .records-column.recent-runs-card { padding: 12px 14px 4px; }
  .records-log-column {
    margin-top: 8px;
    padding-left: 0;
    border-left: 0;
    border-top: 1px solid var(--line);
  }
  .records-log-column .log { height: 190px; }
}

@media (max-width: 390px) {
  .today-hero.account-hero .today-hero-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .today-hero.account-hero .today-hero-actions .btn.primary { grid-column: 1 / -1; }
}

@media (prefers-reduced-motion: reduce) {
  .catchup-recipe-chip,
  .catchup-saved-chip { transition: none; }
}
</style>
