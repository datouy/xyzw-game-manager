<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useAccounts } from '../composables/useAccounts.js';
import { loadFeatureSnapshot } from '../lib/featureLoader.js';
import { backgroundScheduler, requestBackground } from '../lib/backgroundScheduler.js';
import { isAndroidBackgroundAvailable } from '../lib/nativeBackground.js';
import { clearPageProtocolProtection, pageProtocolStatus } from '../lib/transport.js';
import { getCredentialStatus, subscribeCredentialStatus } from '../../lib/tokens.js';

const { accounts, selectedAccount, select, accountKey } = useAccounts();
const snapshot = ref(null);
const loading = ref(false);
const message = ref('');
const worker = ref(null);
const health = ref(null);
const protocol = ref(null);
const workerError = ref('');
const safetyOpen = ref(false);
const service = ref(backgroundScheduler.service);
const serviceBusy = ref(false);
const pendingCommands = ref([]);
const pageProtocol = ref(pageProtocolStatus());
const credential = ref(getCredentialStatus());
const workerBusy = ref(false);
const pageProtocolBusy = ref(false);
let unsubscribeWorker = null;
let unsubscribeService = null;
let unsubscribeCommands = null;
let unsubscribeCommandResults = null;
let unsubscribeCredential = null;
let workerTimer = null;
const android = isAndroidBackgroundAvailable();

const selectedKey = computed(() => (selectedAccount.value ? accountKey(selectedAccount.value) : ''));
const activity = computed(() => snapshot.value?.activity || null);
const mainline = computed(() => snapshot.value?.mainline || null);
const resources = computed(() => snapshot.value?.resources || null);
const growth = computed(() => snapshot.value?.growth || null);
const club = computed(() => snapshot.value?.club || null);
const legionWar = computed(() => snapshot.value?.legionWar || null);
const fishing = computed(() => snapshot.value?.fishing || null);
const market = computed(() => snapshot.value?.market || null);
const boss = computed(() => snapshot.value?.boss || null);
const readStatus = computed(() => snapshot.value?.readStatus || null);
const salt = computed(() => snapshot.value?.salt || null);
const pageProtocolAlert = computed(() => pageProtocol.value?.alerts?.slice(-1)[0] || null);
const servicePhase = computed(() => {
  if (!android) return worker.value ? 'ready' : 'unavailable';
  return service.value?.phase || 'unavailable';
});
const serviceLabel = computed(() => ({
  ready: '已就绪',
  starting: '启动中',
  stopped: '已启用但未运行',
  disabled: '未启用',
  error: '状态异常',
  unavailable: '未运行',
}[servicePhase.value] || '未运行'));
const serviceClass = computed(() => {
  if (servicePhase.value === 'ready') return 'ok';
  if (servicePhase.value === 'starting' || servicePhase.value === 'stopped') return 'warn';
  if (servicePhase.value === 'error') return 'err';
  return '';
});
const serviceDetail = computed(() => {
  if (servicePhase.value === 'error') {
    return service.value?.stateError || service.value?.error || service.value?.lastError || workerError.value || '请检查加密状态和后台日志';
  }
  if (servicePhase.value === 'starting') return '前台服务和独立调度页面正在初始化';
  if (servicePhase.value === 'stopped') return '用户已启用，但系统当前没有运行前台服务';
  if (servicePhase.value === 'disabled') return '后台任务不会运行，页面也不会退回浏览器定时器';
  if (servicePhase.value === 'ready') {
    const queue = Number(service.value?.pendingCommands || 0) + Number(service.value?.processingCommands || 0);
    return `协议保护 ${protocol.value?.blocked ? '已触发' : '正常'}${queue ? ` · ${queue} 个命令待处理` : ''}`;
  }
  return workerError.value || '页面不会退回浏览器定时器';
});

function formatNumber(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('zh-CN');
}

function formatTime(value) {
  const number = Number(value || 0);
  if (!number) return '—';
  const date = new Date(number > 1e12 ? number : number * 1000);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
}

function statusClass(kind) {
  if (kind === 'read-only' || kind === 'ready') return 'ok';
  if (kind === 'worker-only' || kind === 'unknown' || kind === 'partial') return 'warn';
  return 'err';
}

function refreshPageProtocol() {
  try {
    pageProtocol.value = pageProtocolStatus();
  } catch (_) {
    pageProtocol.value = null;
  }
}

async function refreshWorker() {
  try {
    const [status, healthPayload] = await Promise.all([
      requestBackground('/api/background/status'),
      requestBackground('/api/background/health'),
    ]);
    worker.value = status;
    health.value = healthPayload;
    protocol.value = worker.value.protocol || null;
    workerError.value = '';
  } catch (error) {
    worker.value = null;
    health.value = null;
    protocol.value = null;
    workerError.value = error.message || String(error);
  } finally {
    service.value = backgroundScheduler.service;
  }
}

async function load() {
  if (!selectedAccount.value || loading.value) return;
  loading.value = true;
  message.value = '';
  try {
    snapshot.value = await loadFeatureSnapshot(selectedAccount.value);
    message.value = snapshot.value.readStatus?.partial
      ? `只读快照已部分更新：成功 ${snapshot.value.readStatus.succeeded} 项，暂时失败 ${snapshot.value.readStatus.errors.length} 项；没有发送任何游戏写命令。`
      : '只读快照已更新；没有发送任何游戏写命令。';
  } catch (error) {
    snapshot.value = null;
    message.value = `读取失败：${error.message}`;
  } finally {
    loading.value = false;
  }
}

async function retryIncomplete() {
  workerBusy.value = true;
  try {
    const result = await backgroundScheduler.retryIncomplete();
    message.value = result.accepted
      ? '重试命令已提交后台，等待后台处理结果。'
      : `未完成账号重试已执行：${result.results?.length || 0} 个任务。`;
    await refreshWorker();
  } catch (error) {
    message.value = `重试失败：${error.message}`;
  } finally {
    workerBusy.value = false;
  }
}

async function clearProtocolBlock() {
  workerBusy.value = true;
  try {
    const result = await backgroundScheduler.clearProtocolBlock();
    message.value = result.accepted
      ? '解除命令已提交后台，等待后台处理结果。'
      : '协议保护已解除；下一次读取会重新建立字段指纹。';
    await refreshWorker();
  } catch (error) {
    message.value = `解除失败：${error.message}`;
  } finally {
    workerBusy.value = false;
  }
}

async function startWorker() {
  if (serviceBusy.value) return;
  serviceBusy.value = true;
  try {
    const result = await backgroundScheduler.startService();
    message.value = result.notifications?.requested
      ? '后台服务已就绪；系统通知权限请求已打开。'
      : '后台服务已就绪，后台设置已提交。';
  } catch (error) {
    message.value = `后台服务启动失败：${error.message}`;
  } finally {
    serviceBusy.value = false;
    await refreshWorker();
  }
}

async function stopWorker() {
  if (serviceBusy.value) return;
  serviceBusy.value = true;
  try {
    await backgroundScheduler.stopService();
    message.value = '后台服务已停用；页面不会退回浏览器定时器。';
  } catch (error) {
    message.value = `后台服务停止失败：${error.message}`;
  } finally {
    serviceBusy.value = false;
    await refreshWorker();
  }
}

function requestNotifications() {
  try {
    backgroundScheduler.requestNotifications();
    message.value = '系统通知权限请求已打开，请在系统弹窗中允许通知。';
  } catch (error) {
    message.value = `无法打开通知授权：${error.message}`;
  } finally {
    service.value = backgroundScheduler.service;
  }
}

function clearPageProtocolBlock() {
  pageProtocolBusy.value = true;
  try {
    pageProtocol.value = clearPageProtocolProtection();
    message.value = '页面协议保护已解除；下一次页面读取会重新建立字段指纹。';
  } catch (error) {
    message.value = `解除页面协议保护失败：${error.message}`;
  } finally {
    pageProtocolBusy.value = false;
  }
}

async function downloadDiagnostics() {
  try {
    const payload = await requestBackground('/api/background/diagnostics');
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `xyzw-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    message.value = '脱敏诊断包已下载；文件不包含登录凭证。';
  } catch (error) {
    message.value = `诊断包生成失败：${error.message}`;
  }
}

onMounted(() => {
  unsubscribeWorker = backgroundScheduler.subscribe(() => {});
  unsubscribeService = backgroundScheduler.subscribeService((value) => { service.value = value; });
  unsubscribeCommands = backgroundScheduler.subscribeCommands((value) => { pendingCommands.value = value; });
  unsubscribeCommandResults = backgroundScheduler.subscribeCommandResults((event) => {
    if (event.action === 'retry') {
      message.value = event.ok ? '后台已完成未完成账号重试。' : `后台重试失败：${event.error}`;
    } else if (event.action === 'protocol-clear') {
      message.value = event.ok ? '后台协议保护已解除。' : `解除后台协议保护失败：${event.error}`;
    } else if (event.action === 'run') {
      message.value = event.ok ? `后台任务 ${event.task} 已执行完成。` : `后台任务 ${event.task} 失败：${event.error}`;
    }
    refreshWorker();
  });
  unsubscribeCredential = subscribeCredentialStatus((value) => { credential.value = value; });
  refreshPageProtocol();
  refreshWorker();
  workerTimer = window.setInterval(refreshWorker, 10000);
});

onUnmounted(() => {
  if (workerTimer) window.clearInterval(workerTimer);
  unsubscribeWorker?.();
  unsubscribeService?.();
  unsubscribeCommands?.();
  unsubscribeCommandResults?.();
  unsubscribeCredential?.();
});
</script>

<template>
  <div class="page-stack feature-center">
    <div class="page-heading">
      <div>
        <div class="page-kicker">只读状态中心</div>
        <h1 class="page-title">状态中心</h1>
        <p class="page-desc">查看账号安全、活动、资源和运行状态。本页只读取信息，不会消费资源或发起战斗。</p>
      </div>
      <div class="button-row">
        <select class="select" :value="selectedKey" @change="select(accounts.find((row) => accountKey(row) === $event.target.value))">
          <option v-for="account in accounts" :key="accountKey(account)" :value="accountKey(account)">{{ account.name || '未命名角色' }}</option>
        </select>
        <button class="btn primary" :disabled="loading || !selectedAccount" @click="load">{{ loading ? '读取中…' : '读取真实状态' }}</button>
      </div>
    </div>

    <div v-if="message" class="status-bar"><span class="status-dot"></span>{{ message }}</div>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">安全边界</h2><span class="pill" :class="credential.secure ? 'ok' : 'warn'">{{ credential.kind }}</span></div>
      <div class="feature-status-grid">
        <div><strong>凭证仓库</strong><span>{{ credential.secure ? '本机加密' : '内存降级' }}</span><small>{{ credential.error || credential.phase }}</small></div>
        <div><strong>后台常驻</strong><span>{{ serviceLabel }}</span><small>{{ serviceDetail }}</small></div>
        <div><strong>页面协议保护</strong><span>{{ pageProtocol?.blocked ? '已触发' : '正常' }}</span><small>{{ pageProtocolAlert ? `${pageProtocolAlert.command}：${pageProtocolAlert.message}` : '字段变化后停止后续页面命令' }}</small></div>
        <div><strong>账号租约</strong><span>读取时独占</span><small>避免后台与页面重复连接</small></div>
      </div>
      <div v-if="android" class="feature-status-grid" style="margin-top: 8px">
        <div><strong>Android 前台服务</strong><span>{{ serviceLabel }}</span><small>{{ service?.running ? '服务进程运行中' : '服务进程未运行' }}</small></div>
        <div><strong>系统通知</strong><span>{{ service?.notificationsGranted ? '已授权' : '未授权' }}</span><small>失败和每日汇总通知需要此权限</small></div>
        <div><strong>命令队列</strong><span>{{ pendingCommands.length ? `${pendingCommands.length} 个已提交` : '空闲' }}</span><small>{{ pendingCommands.length ? '已提交不代表已经执行完成' : '完成结果会由后台回传' }}</small></div>
      </div>
      <button class="btn small mobile-only safety-toggle" type="button" aria-controls="feature-safety-actions" :aria-expanded="safetyOpen" @click="safetyOpen = !safetyOpen">
        {{ safetyOpen ? '收起高级操作' : '高级安全操作' }}
      </button>
      <div id="feature-safety-actions" class="button-row safety-actions" :class="{ open: safetyOpen }" style="margin-top: 12px">
        <button v-if="android" class="btn" :disabled="serviceBusy || servicePhase === 'starting' || servicePhase === 'ready'" @click="startWorker">启动后台服务</button>
        <button v-if="android" class="btn" :disabled="serviceBusy || !service?.running" @click="stopWorker">停止后台服务</button>
        <button v-if="android && servicePhase === 'ready' && !service?.notificationsGranted" class="btn" @click="requestNotifications">授权系统通知</button>
        <button class="btn" :disabled="workerBusy || servicePhase !== 'ready'" @click="retryIncomplete">重试未完成账号</button>
        <button class="btn" :disabled="workerBusy || servicePhase !== 'ready' || !protocol?.blocked" @click="clearProtocolBlock">解除后台协议保护</button>
        <button class="btn" :disabled="pageProtocolBusy || !pageProtocol?.blocked" @click="clearPageProtocolBlock">解除页面协议保护</button>
        <button class="btn" :disabled="servicePhase !== 'ready'" @click="downloadDiagnostics">下载脱敏诊断包</button>
      </div>
      <p v-if="workerError && servicePhase !== 'ready'" class="hint worker-error-note">{{ workerError }}</p>
    </section>

    <template v-if="snapshot">
      <section v-if="readStatus?.partial" class="surface card">
        <div class="section-head"><h2 class="section-title">部分读取未完成</h2><span class="pill warn">{{ readStatus.errors.length }} 项</span></div>
        <p class="hint">其余只读项目已完成。单个可选协议超时或报错不会清空整份快照；协议保护和安全停止仍会立即中止。</p>
        <div class="feature-list">
          <div v-for="row in readStatus.errors" :key="row.command" class="feature-row"><strong>{{ row.command }}</strong><span>{{ row.message }}</span></div>
        </div>
      </section>

      <section class="surface card">
        <div class="section-head"><h2 class="section-title">活动识别与免费领取</h2><span class="pill" :class="statusClass(activity.claimStatus.kind)">{{ activity.claimStatus.label }}</span></div>
        <p class="hint">{{ activity.claimStatus.detail }}</p>
        <div class="feature-kv-grid">
          <div><span>活动条目</span><strong>{{ activity.activityCount }}</strong></div>
          <div><span>活动商店</span><strong>{{ activity.shops.length }}</strong></div>
          <div><span>通行证</span><strong>{{ activity.battlePasses.length }}</strong></div>
          <div><span>明确零价待领</span><strong>{{ activity.freePending }}</strong></div>
        </div>
        <p class="hint">活动名称与商品价格目录未从真实响应确认；{{ activity.limitedStatus.detail }}。</p>
        <div class="feature-list">
          <div v-for="pass in activity.battlePasses" :key="pass.actId" class="feature-row">
            <strong>通行证 {{ pass.actId }}</strong><span>已领奖励 {{ pass.rewardClaimedCount }}</span><span>截止 {{ formatTime(pass.phaseEndTime) }}</span>
          </div>
        </div>
      </section>

      <section class="surface card">
        <div class="section-head"><h2 class="section-title">主线推图</h2><span class="pill err">协议未验证</span></div>
        <div class="feature-kv-grid">
          <div><span>角色关卡</span><strong>{{ mainline.state.roleLevelId }}</strong></div>
          <div><span>战斗关卡</span><strong>{{ mainline.state.battleLevelId }}</strong></div>
          <div><span>战斗版本</span><strong>{{ mainline.state.battleVersion }}</strong></div>
          <div><span>队伍战力</span><strong>{{ formatNumber(mainline.state.teamPower) }}</strong></div>
        </div>
        <p class="hint">{{ mainline.status.detail }}。停止条件已实现：{{ mainline.stopGuards.join('、') }}。</p>
        <div class="feature-list">
          <div v-for="reason in mainline.decision.reasons" :key="reason" class="feature-row"><strong>当前阻止原因</strong><span>{{ reason }}</span></div>
        </div>
      </section>

      <section class="surface card">
        <div class="section-head"><h2 class="section-title">周常资源库存</h2><span class="pill warn">只读</span></div>
        <p class="hint">{{ resources.recommendation }}</p>
        <div class="feature-kv-grid">
          <div><span>周期</span><strong>{{ resources.cycle.label }}</strong></div>
          <div><span>金砖字段</span><strong>{{ formatNumber(resources.inventory.gold) }}</strong></div>
          <div><span>钻石字段</span><strong>{{ formatNumber(resources.inventory.diamond) }}</strong></div>
          <div><span>金币字段</span><strong>{{ formatNumber(resources.inventory.coin) }}</strong></div>
          <div><span>宝箱积分字段</span><strong>{{ formatNumber(resources.inventory.boxPoint) }}</strong></div>
        </div>
        <div class="feature-list">
          <div v-for="item in resources.inventory.resources" :key="item.itemId" class="feature-row">
            <strong>{{ item.label }}</strong><span>库存 {{ formatNumber(item.quantity) }}</span><span>自动消费：否</span>
          </div>
        </div>
      </section>

      <section class="surface card">
        <div class="section-head"><h2 class="section-title">武将、装备、鱼灵与鱼珠</h2><span class="pill ok">只读分析</span></div>
        <div class="feature-kv-grid">
          <div><span>总战力</span><strong>{{ formatNumber(growth.totalPower) }}</strong></div>
          <div><span>上阵战力</span><strong>{{ formatNumber(growth.teamPower) }}</strong></div>
          <div><span>主 C</span><strong>{{ growth.mainCarry ? `#${growth.mainCarry.id}` : '—' }}</strong></div>
          <div><span>武将数</span><strong>{{ growth.heroCount }}</strong></div>
        </div>
        <p class="hint">{{ growth.executionNote }}</p>
        <div class="feature-list">
          <div v-for="issue in [...growth.issues, ...growth.suggestions]" :key="issue.code + issue.message" class="feature-row"><strong>{{ issue.level === 'warn' ? '检查' : '建议' }}</strong><span>{{ issue.message }}</span></div>
          <div v-if="!growth.issues.length && !growth.suggestions.length" class="feature-row"><strong>结果</strong><span>没有发现明显错配或缺口</span></div>
        </div>
      </section>

      <section class="split-grid">
        <div class="surface card">
          <div class="section-head"><h2 class="section-title">俱乐部排位</h2><span class="pill ok">只读</span></div>
          <div class="feature-kv-grid">
            <div><span>段位</span><strong>{{ club.dan }}</strong></div>
            <div><span>阶段</span><strong>{{ club.phase }}</strong></div>
            <div><span>今日分</span><strong>{{ formatNumber(club.dayScore) }}</strong></div>
            <div><span>本周分</span><strong>{{ formatNumber(club.weekScore) }}</strong></div>
            <div><span>成员</span><strong>{{ club.memberCount }}</strong></div>
            <div><span>结算</span><strong>{{ formatTime(club.settleTime) }}</strong></div>
          </div>
          <p class="hint">{{ club.status.detail }}。</p>
        </div>

        <div class="surface card">
          <div class="section-head"><h2 class="section-title">盐场争霸</h2><span class="pill" :class="legionWar.open ? 'ok' : 'warn'">{{ legionWar.open ? '开放' : '未开放' }}</span></div>
          <div class="feature-kv-grid">
            <div><span>类型</span><strong>{{ legionWar.warType }}</strong></div>
            <div><span>最近日期</span><strong>{{ legionWar.latestDate || '—' }}</strong></div>
            <div><span>地图</span><strong>{{ legionWar.latestMaps.length }}</strong></div>
            <div><span>任务</span><strong>{{ legionWar.payload.tasks.length }}</strong></div>
          </div>
          <p class="hint">报名、战斗与结算领取均未验证，页面只展示状态。</p>
        </div>
      </section>

      <section class="split-grid">
        <div class="surface card">
          <div class="section-head"><h2 class="section-title">钓鱼与收集商店</h2><span class="pill warn">目录未验证</span></div>
          <div class="feature-kv-grid">
            <div><span>收藏等级</span><strong>{{ fishing.collectionLevel }}</strong></div>
            <div><span>收藏分</span><strong>{{ formatNumber(fishing.collectionScore) }}</strong></div>
            <div><span>一级收藏</span><strong>{{ fishing.collectEntryCount }}</strong></div>
            <div><span>英雄系列</span><strong>{{ fishing.series.heroCount }}</strong></div>
            <div><span>主题系列</span><strong>{{ fishing.series.themeCount }}</strong></div>
            <div><span>套装系列</span><strong>{{ fishing.series.suitCount }}</strong></div>
            <div><span>免费刷新</span><strong>{{ formatTime(fishing.freeRewardTime) }}</strong></div>
            <div><span>商店记录</span><strong>{{ fishing.storeEntries.length }}</strong></div>
            <div><span>兑换记录</span><strong>{{ fishing.exchangeEntries.length }}</strong></div>
          </div>
          <div v-if="fishing.collectEntries.length" class="feature-list">
            <div v-for="item in fishing.collectEntries.slice(0, 5)" :key="item.id" class="feature-row">
              <strong>收藏 {{ item.id }}</strong><span>进度 {{ item.currentProgress }}/{{ item.totalProgress }}</span><span>已领 {{ item.claimedProgress }}</span>
            </div>
          </div>
          <p class="hint">{{ fishing.note }}</p>
        </div>

        <div class="surface card">
          <div class="section-head"><h2 class="section-title">黑市</h2><span class="pill warn">目录未验证</span></div>
          <div class="feature-kv-grid">
            <div><span>商品记录</span><strong>{{ market.goods.length }}</strong></div>
            <div><span>刷新字段</span><strong>{{ market.refresh ?? '—' }}</strong></div>
          </div>
          <p class="hint">{{ market.note }}</p>
        </div>
      </section>

      <section v-if="boss?.available" class="surface card">
        <div class="section-head"><h2 class="section-title">每日 BOSS 状态</h2><span class="pill ok">只读</span></div>
        <div class="feature-kv-grid">
          <div><span>BOSS ID</span><strong>{{ boss.bossId }}</strong></div>
          <div><span>当前生命</span><strong>{{ formatNumber(boss.currentHp) }}</strong></div>
          <div><span>最大生命</span><strong>{{ formatNumber(boss.maxHp) }}</strong></div>
        </div>
        <p class="hint">这里只读取状态，不会主动开战。每日任务默认包含“每日咸王考验”，会按当天星期自动匹配 BOSS 并完成 3 次挑战；如已取消勾选，可到任务页重新勾选。</p>
      </section>

      <section class="surface card">
        <div class="section-head"><h2 class="section-title">盐罐策略</h2><span class="pill warn">{{ salt.stateStatus.label }}</span></div>
        <div class="feature-list">
          <div v-for="pot in salt.snapshot.pots" :key="pot.slot" class="feature-row">
            <strong>槽位 {{ pot.slot }}</strong><span>类型 {{ pot.bottleType }}</span><span>原始状态 {{ pot.state }}</span><span>结束 {{ formatTime(pot.endTime) }}</span>
          </div>
        </div>
        <p class="hint">{{ salt.stateStatus.detail }} 前三次加速：{{ salt.acceleration.detail }}。</p>
      </section>
    </template>

    <section v-else class="surface card empty">读取真实状态后显示结果。</section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">账号健康与运行历史</h2><span class="pill" :class="health && servicePhase === 'ready' ? 'ok' : 'warn'">{{ health && servicePhase === 'ready' ? '后台数据' : '未连接' }}</span></div>
      <div v-if="health?.accounts?.length" class="feature-list">
        <div v-for="row in health.accounts" :key="row.key" class="feature-row">
          <strong>{{ row.name }}</strong>
          <span>成功率 {{ Math.round(row.summary.successRate * 100) }}%</span>
          <span>最近成功 {{ formatTime(row.summary.lastSuccessAt) }}</span>
          <span>最近失败 {{ formatTime(row.summary.lastFailureAt) }}</span>
          <span>续签 {{ formatTime(row.summary.lastTokenRefreshAt) }}</span>
        </div>
      </div>
      <p v-else class="hint">后台服务运行后会显示跨天成功、失败、重连和续签时间。</p>
    </section>
  </div>
</template>
