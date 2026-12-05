<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAccounts } from '../composables/useAccounts.js';
import {
  DAILY_TASKS,
  BLACK_MARKET_GOODS,
  BENEFIT_CLAIM_OPTIONS,
  CHALLENGE_ACTIONS,
  createDefaultBlackMarketConfig,
  createDefaultBenefitClaimOptions,
  createDefaultChallengeActions,
  describeBlackMarketRule,
  evaluateBlackMarketRule,
  formatDuration,
  loadBlackMarketOffers,
  normalizeBlackMarketConfig,
  renewSalt,
  runArena,
  runBlackMarketPlan,
  runBenefitClaims,
  runChallengeActions,
  runDailyMaintenance,
  runDailyPlan,
  runHangupWithHelpers,
  runLegionDaily,
  runTowers,
  withRole,
} from '../lib/game.js';

const route = useRoute();
const { accounts } = useAccounts();
const allowedTasks = ['renew', 'daily', 'blackmarket', 'benefits', 'challenges', 'club', 'towers', 'maintenance', 'hangup', 'arena', 'test'];
const selected = ref([]);
const running = ref(false);
const task = ref(allowedTasks.includes(String(route.query.task || '')) ? String(route.query.task) : 'renew');
const results = reactive([]);
const logs = ref([]);
const dailyMode = ref('fill');
const selectedDaily = ref([]);
const dailyCounts = reactive(Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1])));
const dailySnapshots = reactive({});
const dailyLoading = ref(false);
const claimRewards = ref(true);
const BLACK_MARKET_STORAGE_KEY = 'xyzwBlackMarketConfigV1';
const blackMarketConfig = reactive(loadBlackMarketConfig());
const blackMarketSnapshots = reactive({});
const blackMarketLoading = ref(false);
const benefitOptions = reactive(createDefaultBenefitClaimOptions());
const challengeOptions = reactive(createDefaultChallengeActions());

const selectedAccounts = computed(() => {
  return accounts.value.filter((account) => selected.value.includes(accountKey(account)));
});

const canRun = computed(() => {
  if (!selected.value.length || running.value) return false;
  if (task.value === 'daily') return selectedDaily.value.length > 0;
  if (task.value === 'blackmarket') return enabledBlackMarketRuleCount.value > 0;
  if (task.value === 'benefits') return enabledBenefitCount.value > 0;
  if (task.value === 'challenges') return enabledChallengeCount.value > 0;
  return true;
});

const enabledBlackMarketRuleCount = computed(() => {
  return BLACK_MARKET_GOODS.filter((goods) => blackMarketConfig.rules[goods.id]?.enabled).length;
});

const enabledBenefitCount = computed(() => {
  return BENEFIT_CLAIM_OPTIONS.filter((item) => benefitOptions[item.key]).length;
});

const enabledChallengeCount = computed(() => {
  return CHALLENGE_ACTIONS.filter((item) => challengeOptions[item.key]).length;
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
  return { status: report.status, detail: report.detail };
}

async function executeChallenges(account, agent, role) {
  const report = await runChallengeActions(agent, role, challengeOptions);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail };
}

async function executeClub(account, agent, role) {
  const report = await runLegionDaily(agent, role);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail };
}

async function executeTowers(account, agent, role) {
  const report = await runTowers(agent, role);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail };
}

async function executeMaintenance(account, agent, role) {
  const report = await runDailyMaintenance(agent, role);
  for (const item of report.items.filter((entry) => !entry.ok)) {
    log('warn', `${account.name} · ${item.label}：${item.message}`);
  }
  return { status: report.status, detail: report.detail };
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
  return { status: report.status, detail: report.detail };
}

async function execute(account) {
  await updateResult(account, { status: '执行中', detail: task.value === 'daily' ? `日常任务 ${selectedDaily.value.length} 项` : task.value });
  try {
    const outcome = await withRole(account, async (agent, role) => {
      if (task.value === 'renew') {
        const result = await renewSalt(agent, role);
        return {
          status: '成功',
          detail: result.skipped ? `剩余 ${formatDuration(result.remain)}，无需续期` : '盐罐已续期',
        };
      }
      if (task.value === 'daily') return executeDaily(account, agent, role);
      if (task.value === 'blackmarket') return executeBlackMarket(account, agent);
      if (task.value === 'benefits') return executeBenefits(account, agent, role);
      if (task.value === 'challenges') return executeChallenges(account, agent, role);
      if (task.value === 'club') return executeClub(account, agent, role);
      if (task.value === 'towers') return executeTowers(account, agent, role);
      if (task.value === 'maintenance') return executeMaintenance(account, agent, role);
      if (task.value === 'hangup') {
        const result = await runHangupWithHelpers(agent, role);
        return { status: result.ok ? '成功' : '部分完成', detail: result.message };
      }
      if (task.value === 'arena') {
        const count = await runArena(agent, 3);
        return { status: count === 3 ? '成功' : '部分完成', detail: `竞技场完成 ${count}/3 场` };
      }
      return { status: '成功', detail: `角色连接正常${role.name ? ` · ${role.name}` : ''}` };
    });
    await updateResult(account, outcome);
    log(outcome.status === '成功' ? 'ok' : 'warn', `${account.name}：${outcome.detail}`);
  } catch (error) {
    await updateResult(account, { status: '失败', detail: error.message });
    log('err', `${account.name}：${error.message}`);
  }
}

async function run() {
  if (!canRun.value) {
    if (task.value === 'daily' && !selectedDaily.value.length) log('warn', '请至少勾选一项每日任务');
    if (task.value === 'blackmarket' && !enabledBlackMarketRuleCount.value) log('warn', '请至少启用一条黑市购买规则');
    if (task.value === 'benefits' && !enabledBenefitCount.value) log('warn', '请至少勾选一项福利领取');
    if (task.value === 'challenges' && !enabledChallengeCount.value) log('warn', '请至少勾选一项活动挑战');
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
        <p class="page-desc">先选择角色，再勾选本次要完成的项目。每日任务可按每个角色的当前进度补齐，也可以逐项自定义执行次数或消耗数量。</p>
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
        <div class="field">
          <label>任务类型</label>
          <select v-model="task" class="select">
            <option value="renew">盐罐机器人续期</option>
            <option value="daily">自定义每日任务</option>
            <option value="blackmarket">黑市自助购买</option>
            <option value="benefits">日常补全与领取</option>
            <option value="challenges">每日挑战与限时活动</option>
            <option value="club">俱乐部日常（签到 + 免费 BOSS）</option>
            <option value="towers">咸将塔 + 怪异咸将塔</option>
            <option value="maintenance">功法 / 挂机加钟 / 盐罐重置</option>
            <option value="hangup">领取挂机奖励</option>
            <option value="arena">竞技场 3 场</option>
            <option value="test">测试角色连接</option>
          </select>
        </div>
        <button class="btn primary" style="width: 100%; margin-top: 12px" :disabled="!canRun" @click="run">
          {{ running ? '执行中…' : `对 ${selected.length} 个角色执行` }}
        </button>
        <div v-if="task === 'daily'" class="hint" style="margin-top: 10px">
          已选 <strong>{{ selectedDaily.length }}</strong> 项。{{ dailyMode === 'fill' ? '执行时按每个角色的实时缺口补齐。' : '按下方填写的次数或数量执行。' }}
        </div>
        <div v-else-if="task === 'blackmarket'" class="hint" style="margin-top: 10px">
          已启用 <strong>{{ enabledBlackMarketRuleCount }}</strong> 条购买规则{{ blackMarketConfig.refreshAfterPurchase ? '，购买后会尝试免费刷新。' : '，不会刷新。' }}
        </div>
        <div v-else-if="task === 'benefits'" class="hint" style="margin-top: 10px">
          已选 <strong>{{ enabledBenefitCount }}</strong> 项。会先执行任务与福利动作，再领取奖励和邮件。
        </div>
        <div v-else-if="task === 'challenges'" class="hint" style="margin-top: 10px">
          已选 <strong>{{ enabledChallengeCount }}</strong> 项活动挑战。竞技场仅在 06:00–22:00 开放。
        </div>
        <div v-else-if="task === 'club'" class="hint" style="margin-top: 10px">
          自动完成俱乐部签到，并且只补齐当天最多 2 次免费 BOSS 挑战；不会购买额外次数。
        </div>
        <div v-else-if="task === 'towers'" class="hint" style="margin-top: 10px">
          自动消耗咸将塔当前体力；随后实时读取怪异咸将塔周常状态，开放时继续自动挑战，关闭时安全跳过。
        </div>
        <div v-else-if="task === 'maintenance'" class="hint" style="margin-top: 10px">
          自动领取功法探索奖励并重新开始；领取主挂机奖励后补到 4 位好友加钟；最后停止并重启盐罐，重置计时。
        </div>
        <div v-else class="hint" style="margin-top: 10px">日常任务请选择“自定义每日任务”，先勾选项目再执行。</div>
      </div>
    </section>

    <section v-if="task === 'daily'" class="surface card daily-picker">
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

    <section v-if="task === 'benefits'" class="surface card benefit-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">日常补全与领取</h2>
          <div class="muted">勾选后逐项发送领取命令。没有可领内容或当天已经领取时，游戏会跳过。</div>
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

    <section v-if="task === 'challenges'" class="surface card challenge-picker">
      <div class="section-head daily-picker-head">
        <div>
          <h2 class="section-title">每日挑战与限时活动</h2>
          <div class="muted">逐项执行时会读取实时进度；已经在其他设备完成或没有免费次数时，游戏会自动跳过。</div>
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

    <section v-if="task === 'blackmarket'" class="surface card black-market-picker">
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
        黑市规则会真实消耗金币或金砖。默认规则为：青铜宝箱、铂金宝箱每次购买；黄金宝箱仅在价格低于 250 时购买；黄金鱼竿仅在折扣达到 7 折时购买。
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
