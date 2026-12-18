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
import { normalizeToken } from '../../../../xyzw-proto.js';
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

function openPreset(preset) {
  router.push({ path: '/admin/daily-tasks', query: { preset } });
}

async function focusAccountSetup() {
  accountPanelOpen.value = true;
  await nextTick();
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  document.getElementById('account-manager')?.scrollIntoView({ behavior, block: 'start' });
}

function runPrimaryAction() {
  if (accounts.value.length) openPreset('standard');
  else focusAccountSetup();
}

function openAutomation() {
  router.push({ path: '/admin/daily-tasks', hash: '#automation' });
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
  openPreset('standard');
}

async function runQuick(kind) {
  if (['salt', 'hangup', 'legacy'].includes(kind)) {
    await router.push({ path: '/admin/daily-tasks', hash: '#automation' });
    return;
  }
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
            {{ accounts.length ? '开始标准日常' : '添加第一个角色' }} <span aria-hidden="true">→</span>
          </button>
          <template v-if="accounts.length">
            <button class="btn large" type="button" @click="openPreset('weekly')">周活动助手</button>
            <button class="btn large" type="button" @click="openPreset('tower')">爬塔挑战</button>
            <button class="btn large" type="button" @click="openAutomation">自动收菜守护</button>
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

    <section class="scene-section" aria-label="常用场景">
      <div class="section-head">
        <div>
          <h2 class="section-title">常用场景</h2>
          <p class="muted">把高频操作收成四张卡片，点开即可进入对应任务组合。</p>
        </div>
      </div>
      <div class="scene-grid">
        <button class="scene-card" type="button" @click="openPreset('standard')">
          <span class="scene-icon ok">日</span>
          <span class="scene-copy"><strong>标准日常</strong><small>领奖、签到、免费挑战和活跃任务</small></span>
          <span class="scene-arrow">开始 →</span>
        </button>
        <button class="scene-card" type="button" @click="openPreset('weekly')">
          <span class="scene-icon">周</span>
          <span class="scene-copy"><strong>周活动助手</strong><small>咸鱼大冲关、零价物品与俱乐部宝珠</small></span>
          <span class="scene-arrow">查看 →</span>
        </button>
        <button class="scene-card" type="button" @click="openPreset('tower')">
          <span class="scene-icon warn">塔</span>
          <span class="scene-copy"><strong>爬塔挑战</strong><small>普通塔、怪异塔和免费钥匙整理</small></span>
          <span class="scene-arrow">挑战 →</span>
        </button>
        <button class="scene-card" type="button" @click="openAutomation">
          <span class="scene-icon">守</span>
          <span class="scene-copy"><strong>自动收菜守护</strong><small>挂机加钟、盐罐、功法和免费活动</small></span>
          <span class="scene-arrow">设置 →</span>
        </button>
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
      <button class="quick-action" :disabled="!!action" @click="runQuick('salt')">重启盐罐</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('arena')">竞技场</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('hangup')">领挂机奖励</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('legacy')">领功法奖励</button>
      <button class="quick-action primary" :disabled="!!action" @click="openDailyTaskPicker">选择日常任务</button>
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
