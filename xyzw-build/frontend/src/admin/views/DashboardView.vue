<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import RunHistoryList from '../components/RunHistoryList.vue';
import SetupGuide from '../components/SetupGuide.vue';
import { useAccounts } from '../composables/useAccounts.js';
import { clearAccountStorage } from '../lib/resetStorage.js';
import { STANDALONE_MOBILE, assetHref, pageHref } from '../../lib/buildMode.js';
import { requestJson, nowTime } from '../../lib/api.js';
import { renameAccount, roleIdFromAccount, saveCapturedAccount, uidFromAccount, updateAccountIdentity } from '../../lib/tokens.js';
import { RUN_HISTORY_EVENT, loadRunHistory, recordRunHistory } from '../../shared/run-history.js';
import {
  CATCHUP_ACCOUNT_SELECTION_KEY,
  CATCHUP_PRESETS,
  CATCHUP_SALT_MODES,
  catchupRecipeConfig,
  catchupStepDefinitions,
  loadCatchupRecipes,
  matchCatchupPreset,
  normalizeCatchupRecipe,
  saveCatchupRecipes,
} from '../../shared/catchup-recipes.js';
import { normalizeToken } from '../../../../xyzw-proto.js';
import { runCatchupBatch } from '../lib/catchup.js';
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
const logs = ref([]);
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
const mobileLogsOpen = ref(false);
const catchupRecipe = ref(normalizeCatchupRecipe({ ...CATCHUP_PRESETS[0].recipe, name: CATCHUP_PRESETS[0].label }));
const savedCatchupRecipes = ref(loadCatchupRecipes());
const catchupSelectedKeys = ref(loadCatchupAccountSelection() || []);
const catchupSelectionTouched = ref(loadCatchupAccountSelection() !== null);
const catchupSaveOpen = ref(false);
const catchupRecipeName = ref('');
const catchupRunning = ref(false);
const catchupRun = ref(null);
const catchupLogs = ref([]);
let catchupLogId = 0;
const importHref = pageHref('/bin-login.html');
const avatarSrc = assetHref('/icons/xiaoyugan.png');
let captureTimer = null;
let logId = 0;

const todayLabel = computed(() => new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'long',
}).format(new Date()));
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
const catchupSelectedAccounts = computed(() => {
  const selectedKeys = new Set(catchupSelectedKeys.value);
  return accounts.value.filter((account) => selectedKeys.has(accountKey(account)));
});
const catchupAllSelected = computed(() => (
  accounts.value.length > 0
  && accounts.value.every((account) => catchupSelectedKeys.value.includes(accountKey(account)))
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
const catchupFailedSteps = computed(() => {
  const failed = [];
  for (const row of catchupRun.value?.rows || []) {
    for (const step of row.steps || []) {
      if (step.status === 'error') failed.push({ accountKey: row.key, stepId: step.id });
    }
  }
  return failed;
});
const catchupRunCounts = computed(() => {
  const rows = catchupRun.value?.rows || [];
  return {
    total: rows.length,
    success: rows.filter((row) => row.status === 'success').length,
    partial: rows.filter((row) => row.status === 'partial').length,
    failed: rows.filter((row) => row.status === 'error').length,
    running: rows.filter((row) => ['pending', 'running'].includes(row.status)).length,
  };
});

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
  logs.value.push({ id: ++logId, level, message: `${nowTime()}  ${message}` });
  if (logs.value.length > 200) logs.value.splice(0, logs.value.length - 200);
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

function openTaskActivity(group) {
  router.push({ path: '/admin/daily-tasks', query: { group, execute: '1' } });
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
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.getElementById('catchup-center')?.scrollIntoView({ behavior, block: 'start' });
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

function scrollToCatchup() {
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.getElementById('catchup-center')?.scrollIntoView({ behavior, block: 'start' });
}

async function runQuick(kind) {
  if (!selectedAccount.value) {
    log('warn', '没有可用角色，请先添加账号');
    return;
  }
  if (action.value) {
    log('warn', '已有任务正在执行');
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

function loadCatchupAccountSelection() {
  try {
    const raw = localStorage.getItem(CATCHUP_ACCOUNT_SELECTION_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.map(String))] : null;
  } catch (_) {
    return null;
  }
}

function persistCatchupSelection() {
  catchupSelectionTouched.value = true;
  try {
    localStorage.setItem(CATCHUP_ACCOUNT_SELECTION_KEY, JSON.stringify([...new Set(catchupSelectedKeys.value)]));
  } catch (_) {}
}

function selectAllCatchupAccounts() {
  catchupSelectedKeys.value = accounts.value.map((account) => accountKey(account));
  persistCatchupSelection();
}

function selectCurrentCatchupAccount() {
  catchupSelectedKeys.value = selectedAccount.value ? [accountKey(selectedAccount.value)] : [];
  persistCatchupSelection();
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
    catchupLog('warn', '请先至少选择一项收菜任务');
    return;
  }
  catchupRecipeName.value = catchupRecipe.value.name || catchupPreset.value?.label || '我的收菜配方';
  catchupSaveOpen.value = true;
}

function saveCurrentCatchupRecipe() {
  const name = catchupRecipeName.value.replace(/\s+/g, ' ').trim();
  if (!name) {
    catchupLog('warn', '请填写配方名称');
    return;
  }
  if (!catchupSteps.value.length) {
    catchupLog('warn', '请先至少选择一项收菜任务');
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
  catchupLog('ok', `已保存收菜配方“${name}”`);
}

function deleteSavedCatchupRecipe(recipe) {
  if (!window.confirm(`删除收菜配方“${recipe.name}”？`)) return;
  savedCatchupRecipes.value = saveCatchupRecipes(
    savedCatchupRecipes.value.filter((item) => item.id !== recipe.id),
  );
  if (catchupRecipe.value.id === recipe.id) {
    catchupRecipe.value = normalizeCatchupRecipe({ ...catchupRecipe.value, id: '', name: '自定义收菜' });
  }
  catchupLog('info', `已删除收菜配方“${recipe.name}”`);
}

function catchupStatusLabel(status) {
  return {
    pending: '等待中',
    running: '执行中',
    success: '已完成',
    skipped: '无需操作',
    partial: '部分完成',
    error: '执行失败',
  }[status] || '等待中';
}

function catchupLog(level, message) {
  catchupLogs.value.push({ id: ++catchupLogId, level, message: `${nowTime()}  ${message}` });
  if (catchupLogs.value.length > 200) catchupLogs.value.splice(0, catchupLogs.value.length - 200);
  log(level, message);
}

function catchupRow(accountKeyValue) {
  return catchupRun.value?.rows?.find((row) => row.key === accountKeyValue) || null;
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
    catchupRun.value = {
      id: `catchup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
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
  catchupRun.value.startedAt = Date.now();
  catchupRun.value.finishedAt = 0;
}

function markCatchupStep(accountKeyValue, update) {
  const row = catchupRow(accountKeyValue);
  const step = row?.steps?.find((item) => item.id === update.id);
  if (!row || !step) return;
  step.status = update.status;
  step.message = update.message || step.message;
  step.durationMs = Number(update.durationMs || 0);
  if (update.status === 'running') {
    catchupLog('info', `${row.name} · ${step.label}：${step.message}`);
  } else if (update.status === 'success') {
    catchupLog('ok', `${row.name} · ${step.label}：${step.message}`);
  } else if (update.status === 'error') {
    catchupLog('err', `${row.name} · ${step.label}：${step.message}`);
  } else if (update.status === 'skipped') {
    catchupLog('info', `${row.name} · ${step.label}：${step.message}`);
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
    row.detail = summary.steps.length === 1
      ? summary.steps[0].message
      : `${completed.length} 项已完成`;
    catchupLog('ok', `${row.name} 收菜完成`);
  } else if (completed.length) {
    row.status = 'partial';
    row.detail = `完成 ${completed.length} 项，失败 ${failed.length} 项：${failed.map((step) => step.label).join('、')}`;
    catchupLog('warn', `${row.name} 部分完成，${failed.length} 项可单独重试`);
  } else {
    row.status = 'error';
    row.detail = failed.map((step) => `${step.label}：${step.message}`).join('；');
    catchupLog('err', `${row.name} 收菜失败`);
  }
  if (verificationError) {
    if (row.status === 'success') {
      row.status = 'partial';
      row.detail = `步骤已执行，但连接安全复核提示：${verificationError}`;
    } else {
      row.detail = `${row.detail}；连接安全复核提示：${verificationError}`;
    }
    catchupLog('warn', `${row.name} 连接安全复核需要关注`);
  }
}

function summarizeCatchupRun() {
  const rows = catchupRun.value?.rows || [];
  return {
    total: rows.length,
    success: rows.filter((row) => row.status === 'success').length,
    partial: rows.filter((row) => row.status === 'partial').length,
    failed: rows.filter((row) => row.status === 'error').length,
  };
}

async function executeCatchup({ retry = false } = {}) {
  if (catchupRunning.value) {
    catchupLog('warn', '收菜任务正在执行，请等待本轮完成');
    return;
  }
  let recipe;
  let targets;
  let stepIdsByAccount = null;
  if (retry) {
    recipe = catchupRun.value?.recipe;
    stepIdsByAccount = new Map();
    for (const row of catchupRun.value?.rows || []) {
      const ids = row.steps.filter((step) => step.status === 'error').map((step) => step.id);
      if (ids.length) stepIdsByAccount.set(row.key, ids);
    }
    targets = accounts.value.filter((account) => stepIdsByAccount.has(accountKey(account)));
    if (!targets.length) {
      catchupLog('info', '当前没有需要重试的失败项');
      return;
    }
  } else {
    recipe = normalizeCatchupRecipe(catchupRecipe.value);
    targets = [...catchupSelectedAccounts.value];
    if (!catchupStepDefinitions(recipe).length) {
      catchupLog('warn', '请至少选择一项收菜任务');
      return;
    }
    if (!targets.length) {
      catchupLog('warn', '请至少选择一个执行角色');
      return;
    }
  }

  prepareCatchupRun({ retry, targets, recipe, stepIdsByAccount });
  const batchRows = targets.map((account) => catchupRow(accountKey(account))).filter(Boolean);
  const batchStartedAt = Date.now();
  const taskCount = retry
    ? [...stepIdsByAccount.values()].reduce((total, ids) => total + ids.length, 0)
    : catchupStepDefinitions(recipe).length;
  catchupRunning.value = true;
  catchupLog('info', retry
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
        catchupLog('info', `${row.name} 开始执行`);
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
    catchupLog('err', `收菜流程中断：${message}`);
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
    if (catchupRun.value) {
      catchupRun.value.finishedAt = finishedAt;
      catchupRun.value.summary = summarizeCatchupRun();
    }
    catchupRunning.value = false;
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
  const available = new Set(list.map((account) => accountKey(account)));
  if (!catchupSelectionTouched.value) {
    catchupSelectedKeys.value = [...available];
    return;
  }
  catchupSelectedKeys.value = catchupSelectedKeys.value.filter((key) => available.has(key));
}, { immediate: true });

watch(selected, () => {
  loadRole();
});

onMounted(() => {
  refreshAccounts();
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
  window.removeEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.removeEventListener('xyzw:credentials-changed', refreshAccounts);
  window.removeEventListener(RUN_HISTORY_EVENT, refreshRunHistory);
});
</script>

<template>
  <div class="page-stack">
    <SetupGuide
      v-if="!STANDALONE_MOBILE"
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

    <section class="today-hero surface" aria-labelledby="today-title">
      <div class="today-hero-copy">
        <div class="today-eyebrow">
          <span>{{ todayLabel }}</span>
          <span class="today-safe-pill"><i aria-hidden="true"></i> 本地安全运行</span>
        </div>
        <h1 id="today-title">{{ selectedAccount?.name || (accounts.length ? '选择角色' : '还没有游戏角色') }}</h1>
        <p>
          {{ accounts.length
            ? `已保存 ${accounts.length} 个角色，${autoRenewCount} 个可自动续签`
            : '添加角色后即可开始日常、周常和自动守护' }}
        </p>
        <div class="today-hero-actions">
          <button class="btn primary large" type="button" @click="runPrimaryAction">
            {{ accounts.length ? '一键收菜' : '添加第一个角色' }} <span aria-hidden="true">→</span>
          </button>
          <template v-if="accounts.length">
            <button class="btn large" type="button" @click="openDailyTaskPicker">进入任务管理</button>
          </template>
        </div>
      </div>
      <div class="today-hero-side">
        <div class="today-current">
          <span>当前角色</span>
          <strong>{{ selectedAccount?.name || '尚未选择角色' }}</strong>
          <small>{{ selectedAccount?.server || (accounts.length ? '等待服务器信息' : '添加角色后自动显示') }}</small>
        </div>
        <div class="today-hero-numbers">
          <div><strong>{{ accounts.length }}</strong><span>已保存角色</span></div>
          <div><strong>{{ autoRenewCount }}</strong><span>可自动续签</span></div>
        </div>
      </div>
    </section>

    <section class="scene-section" aria-label="活动与任务入口">
      <div class="section-head">
        <div>
          <h2 class="section-title">活动任务</h2>
          <p class="muted">先在任务页勾选想做的项目，再回到这里点对应活动，立即执行你在该分组勾选的任务。</p>
        </div>
      </div>
      <div class="scene-grid activity-scene-grid">
        <button class="scene-card" type="button" @click="openTaskActivity('daily')">
          <span class="scene-icon ok">日</span>
          <span class="scene-copy"><strong>日常活动</strong><small>执行我在任务页勾选的日常任务</small></span>
          <span class="scene-arrow">执行 →</span>
        </button>
        <button class="scene-card" type="button" @click="openTaskActivity('weekly')">
          <span class="scene-icon">周</span>
          <span class="scene-copy"><strong>周常活动</strong><small>执行我在任务页勾选的周常任务</small></span>
          <span class="scene-arrow">执行 →</span>
        </button>
        <button class="scene-card" type="button" @click="openTaskActivity('monthly')">
          <span class="scene-icon warn">月</span>
          <span class="scene-copy"><strong>月度活动</strong><small>执行我在任务页勾选的月度任务</small></span>
          <span class="scene-arrow">执行 →</span>
        </button>
        <button class="scene-card" type="button" @click="scrollToCatchup">
          <span class="scene-icon ok">收</span>
          <span class="scene-copy"><strong>一键收菜</strong><small>勾选可执行角色和收菜规则，查看执行日志</small></span>
          <span class="scene-arrow">执行 →</span>
        </button>
      </div>
    </section>

    <section id="catchup-center" class="catchup-center surface" aria-labelledby="catchup-title">
      <div class="catchup-heading">
        <div class="catchup-heading-copy">
          <span class="catchup-kicker">首页收菜台</span>
          <h2 id="catchup-title">一键收菜</h2>
          <p>挂机加钟与领奖、盐罐、功法合在一个流程里。系统按真实状态执行，每个角色、每个步骤和失败原因都会写进日志。</p>
        </div>
        <div class="catchup-reading">
          <span>当前配方</span>
          <strong>{{ catchupRecipeLabel }}</strong>
          <small>{{ catchupSelectedAccounts.length }} 个角色 · {{ catchupSteps.length }} 项步骤</small>
        </div>
      </div>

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

      <div class="catchup-layout">
        <div class="catchup-config">
          <div class="catchup-block-head">
            <div>
              <h3>执行角色</h3>
              <span>按微信号分组，同一微信号内依次执行</span>
            </div>
            <div class="catchup-inline-actions">
              <button type="button" @click="selectAllCatchupAccounts">全选</button>
              <button type="button" @click="selectCurrentCatchupAccount">仅当前</button>
            </div>
          </div>
          <div v-if="accounts.length" class="catchup-account-grid">
            <label
              v-for="account in accounts"
              :key="accountKey(account)"
              class="catchup-account-option"
              :class="{ active: catchupSelectedKeys.includes(accountKey(account)) }"
            >
              <input v-model="catchupSelectedKeys" type="checkbox" :value="accountKey(account)" @change="persistCatchupSelection" />
              <span class="catchup-account-check" aria-hidden="true">✓</span>
              <span class="catchup-account-copy">
                <strong>{{ account.name || '未命名角色' }}</strong>
                <small>{{ account.server || '未知服务器' }}</small>
              </span>
            </label>
          </div>
          <div v-else class="catchup-empty-inline">还没有角色，添加游戏角色后即可在这里勾选执行。</div>

          <div class="catchup-block-head catchup-action-heading">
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
        </div>

        <aside class="catchup-run-panel" aria-label="收菜执行与结果">
          <div class="catchup-run-head">
            <div>
              <span>本次准备</span>
              <strong>{{ catchupSelectedAccounts.length }} 个角色 · {{ catchupSteps.length }} 个步骤</strong>
            </div>
            <span class="catchup-run-mode">真实执行</span>
          </div>
          <p class="catchup-run-copy">
            {{ catchupSteps.length
              ? catchupSteps.map((step) => step.label).join(' → ')
              : '请从左侧至少勾选一项收菜内容。' }}
          </p>
          <div class="catchup-run-actions">
            <button
              class="btn primary catchup-run-button"
              type="button"
              :disabled="catchupRunning || !catchupSelectedAccounts.length || !catchupSteps.length"
              @click="runCatchupNow"
            >
              {{ catchupRunning ? '正在收菜…' : '一键执行收菜' }}
            </button>
            <button
              v-if="catchupFailedSteps.length"
              class="btn catchup-retry-button"
              type="button"
              :disabled="catchupRunning"
              @click="retryFailedCatchup"
            >
              只重试失败项（{{ catchupFailedSteps.length }}）
            </button>
          </div>

          <div v-if="catchupRun" class="catchup-result-board">
            <div class="catchup-result-summary">
              <div><span>角色</span><strong>{{ catchupRunCounts.total }}</strong></div>
              <div class="ok"><span>完成</span><strong>{{ catchupRunCounts.success }}</strong></div>
              <div class="partial"><span>部分</span><strong>{{ catchupRunCounts.partial }}</strong></div>
              <div class="error"><span>失败</span><strong>{{ catchupRunCounts.failed }}</strong></div>
            </div>
            <div class="catchup-account-results">
              <article v-for="row in catchupRun.rows" :key="row.key" class="catchup-account-result" :class="row.status">
                <div class="catchup-account-result-head">
                  <div>
                    <strong>{{ row.name }}</strong>
                    <small>{{ row.detail }}</small>
                  </div>
                  <span class="catchup-result-pill" :class="row.status">{{ catchupStatusLabel(row.status) }}</span>
                </div>
                <div class="catchup-step-list">
                  <div v-for="step in row.steps" :key="step.id" class="catchup-step" :class="step.status">
                    <span class="catchup-step-dot" aria-hidden="true"></span>
                    <div>
                      <strong>{{ step.label }}</strong>
                      <small>{{ step.message }}</small>
                    </div>
                  </div>
                </div>
              </article>
            </div>
          </div>
          <div v-else class="catchup-idle-state">
            <span class="catchup-idle-mark">禾</span>
            <div>
              <strong>还没有执行本次收菜</strong>
              <small>点击上方按钮后，这里会按角色显示每一步的真实结果。</small>
            </div>
          </div>

          <div class="catchup-live-log-wrap">
            <div class="catchup-live-log-head">
              <div>
                <h3>收菜日志</h3>
                <span>同时写入首页完整日志</span>
              </div>
              <button type="button" @click="catchupLogs = []">清空</button>
            </div>
            <div class="catchup-live-log" role="log" aria-live="polite">
              <div v-if="!catchupLogs.length" class="catchup-log-line muted">等待操作…</div>
              <div v-for="item in catchupLogs" :key="item.id" class="catchup-log-line" :class="item.level">{{ item.message }}</div>
            </div>
          </div>
        </aside>
      </div>
    </section>

    <section id="account-manager" class="surface card account-manager" :class="{ 'mobile-open': accountPanelOpen, 'empty-accounts': !accounts.length }">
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
          <small>{{ accounts.length }} 个角色{{ selectedAccount?.server ? ` · ${selectedAccount.server}` : '' }}</small>
        </span>
        <span class="mobile-account-toggle-action">{{ accountPanelOpen ? '收起' : '管理' }}</span>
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
    </section>

    <section v-if="selectedAccount" class="surface id-card">
      <img class="id-avatar" :src="avatarSrc" alt="" />
      <div class="id-main">
        <div class="id-name-line">
          <span class="id-name">{{ role?.name || selectedAccount?.name || '未选择角色' }}</span>
          <span v-if="role?.level" class="id-level">Lv.{{ role.level }}</span>
        </div>
        <div class="id-meta">战力 {{ role ? formatNumber(role.power) : '—' }}</div>
      </div>
      <div class="id-stats">
        <div><div class="label">金币</div><div class="value">{{ role ? formatNumber(role.gold) : '—' }}</div></div>
        <div><div class="label">钻石</div><div class="value">{{ role ? formatNumber(role.diamond) : '—' }}</div></div>
        <div><div class="label">关卡</div><div class="value">{{ role?.levelId || '—' }}</div></div>
      </div>
    </section>

    <section v-if="selectedAccount" class="quick-grid" aria-label="游戏快捷操作">
      <button class="quick-action" :disabled="!!action" @click="runQuick('normal-tower')">咸将塔</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('evo-tower')">怪异塔</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('arena')">竞技场</button>
      <button class="quick-action primary" :disabled="!!action" @click="openDailyTaskPicker">进入任务管理</button>
    </section>

    <section v-if="selectedAccount" class="metric-grid">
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
    </section>

    <section v-if="accounts.length" class="surface card recent-runs-card">
      <div class="section-head">
        <div>
          <h2 class="section-title">最近执行</h2>
          <p class="muted">自动记录手动任务和快捷操作的结果，只保存在本机。</p>
        </div>
        <button class="btn small" type="button" @click="router.push({ path: '/admin/daily-tasks', query: { panel: 'history' } })">查看全部</button>
      </div>
      <RunHistoryList :items="runHistory" :limit="4" compact />
    </section>

    <section v-if="accounts.length" class="surface card dashboard-log-card" :class="{ 'mobile-open': mobileLogsOpen }">
      <div class="section-head">
        <h2 class="section-title">日志</h2>
        <span class="muted">{{ loading ? '正在读取角色…' : '' }}</span>
        <button class="btn small desktop-log-clear" type="button" @click="logs = []">清空</button>
        <button class="btn small mobile-log-toggle" type="button" aria-controls="dashboard-log-body" :aria-expanded="mobileLogsOpen" @click="mobileLogsOpen = !mobileLogsOpen">
          {{ mobileLogsOpen ? '收起' : `${logs.length} 条` }}
        </button>
      </div>
      <div id="dashboard-log-body" class="dashboard-log-body">
        <div class="button-row mobile-log-actions">
          <button class="btn small" type="button" @click="logs = []">清空日志</button>
        </div>
        <div class="log" role="log" aria-live="polite">
          <div v-if="!logs.length" class="log-line muted">等待操作…</div>
          <div v-for="item in logs" :key="item.id" class="log-line" :class="item.level">{{ item.message }}</div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.scene-section { display: grid; }
.activity-scene-grid .scene-card { min-height: 88px; }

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
}

@media (max-width: 680px) {
  .catchup-center { padding: 18px 15px; border-radius: 16px; }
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

@media (prefers-reduced-motion: reduce) {
  .catchup-recipe-chip,
  .catchup-saved-chip { transition: none; }
}
</style>
