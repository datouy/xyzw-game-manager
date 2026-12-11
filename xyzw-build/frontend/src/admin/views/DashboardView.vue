<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import SetupGuide from '../components/SetupGuide.vue';
import { useAccounts } from '../composables/useAccounts.js';
import { clearAccountStorage } from '../lib/resetStorage.js';
import { STANDALONE_MOBILE, assetHref, pageHref } from '../../lib/buildMode.js';
import { requestJson, nowTime } from '../../lib/api.js';
import { roleIdFromAccount, saveCapturedAccount, uidFromAccount, updateAccountIdentity } from '../../lib/tokens.js';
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
const capture = ref({ running: false, certTrusted: false, pendingIdentity: 0, accounts: [], startedAt: '' });
const importHref = pageHref('/bin-login.html');
const avatarSrc = assetHref('/icons/xiaoyugan.png');
let captureTimer = null;
let logId = 0;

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

function openDailyTaskPicker() {
  router.push({ path: '/admin/daily-tasks' });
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
  action.value = kind;
  try {
    await withRole(selectedAccount.value, async (agent, currentRole) => {
      if (kind === 'normal-tower') {
        const climbed = await runTower(agent, currentRole);
        log('ok', `咸将塔完成 ${climbed} 次`);
      } else if (kind === 'evo-tower') {
        const result = await runEvotower(agent);
        log(result.ok ? 'ok' : 'warn', `怪异咸将塔：${result.message}`);
      } else if (kind === 'arena') {
        const count = await runArena(agent, 3);
        log('ok', `竞技场完成 ${count} 场`);
      }
    });
    await loadRole();
  } catch (error) {
    log('err', `${kind} 执行失败：${error.message}`);
  } finally {
    action.value = '';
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
  window.addEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.addEventListener('xyzw:credentials-changed', refreshAccounts);
  if (!STANDALONE_MOBILE) {
    pollCapture();
    captureTimer = window.setInterval(pollCapture, 2000);
  }
});

onUnmounted(() => {
  if (captureTimer) window.clearInterval(captureTimer);
  window.removeEventListener('xyzw:token-refreshed', handleTokenRefreshed);
  window.removeEventListener('xyzw:credentials-changed', refreshAccounts);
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

    <section id="account-manager" class="surface card account-manager">
      <div class="section-head">
        <div>
          <h2 class="section-title">账号与 Token</h2>
          <div class="muted">选择角色、验证连接和添加登录凭证都在这里完成。</div>
        </div>
        <div class="button-row">
          <button class="btn small" type="button" @click="refreshAccounts">刷新</button>
          <a v-if="!STANDALONE_MOBILE" class="btn small primary" href="/capture.html">微信登录自动抓号</a>
          <a class="btn small" :class="{ primary: STANDALONE_MOBILE }" :href="importHref">导入 bin / Token</a>
          <button class="btn small primary" type="button" @click="showTokenForm = !showTokenForm">
            {{ showTokenForm ? '收起' : '添加或更新' }}
          </button>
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
        <div
          v-for="account in accounts"
          :key="accountKey(account)"
          class="account-item account-item-managed"
          :class="{ active: selected === accountKey(account) }"
          @click="selectAccount(account)"
        >
          <div class="account-row-main">
            <span class="account-dot" :class="{ on: account === selectedAccount && role }"></span>
            <strong>{{ account.name || '未命名角色' }}</strong>
            <span class="account-meta">
              {{ account.server || '未知服务器' }} · roleId {{ displayRoleId(account) }}<template v-if="displayUid(account)"> · UID {{ displayUid(account) }}</template>
            </span>
          </div>
          <span class="pill">{{ selected === accountKey(account) ? '当前角色' : '已保存' }}</span>
          <div class="button-row account-row-actions">
            <button class="btn small danger" type="button" @click.stop="deleteAccount(account)">删除</button>
          </div>
        </div>
      </div>
      <div v-else class="empty">还没有角色。{{ STANDALONE_MOBILE ? '请先导入 bin 或 Token。' : '可以抓取角色、导入 bin，或直接添加 Token。' }}</div>
    </section>

    <section class="surface id-card">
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

    <section class="quick-grid" aria-label="游戏快捷操作">
      <button class="quick-action" :disabled="!!action" @click="runQuick('normal-tower')">⌁ 咸将塔</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('evo-tower')">⌁ 怪异塔</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('salt')">◇ 重启盐罐</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('arena')">⚔ 竞技场</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('hangup')">◷ 领挂机奖励</button>
      <button class="quick-action" :disabled="!!action" @click="runQuick('legacy')">功 领功法奖励</button>
      <button class="quick-action primary" :disabled="!!action" @click="openDailyTaskPicker">✓ 选择日常任务</button>
    </section>

    <section class="metric-grid">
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

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">日志</h2><span class="muted">{{ loading ? '正在读取角色…' : '' }}</span></div>
      <div class="log" role="log" aria-live="polite">
        <div v-if="!logs.length" class="log-line muted">等待操作…</div>
        <div v-for="item in logs" :key="item.id" class="log-line" :class="item.level">{{ item.message }}</div>
      </div>
    </section>
  </div>
</template>
