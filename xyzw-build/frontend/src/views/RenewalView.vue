<script setup>
import { onMounted, ref } from 'vue';
import { Agent, CLIENT_VERSION, normalizeToken, sleep } from '../../../xyzw-proto.js';
import PageHeader from '../components/PageHeader.vue';
import LogPanel from '../components/LogPanel.vue';
import { nowTime } from '../lib/api.js';
import {
  hydrateCredentials,
  isTokenRefreshCandidate,
  readTokens,
  refreshAccountTokenFromBin,
  roleIdOf,
} from '../lib/tokens.js';

const links = [
  { href: '/capture.html', label: '抓号' },
  { href: '/clean-tokens.html', label: '清理' },
  { href: '/admin/dashboard', label: '控制台' },
];

const accounts = ref([]);
const selected = ref([]);
const results = ref([]);
const logs = ref([]);
const running = ref(false);
let logId = 0;

function log(level, message) {
  logs.value.push({ id: `log-${++logId}`, time: nowTime(), level, message });
}

function readAccounts() {
  accounts.value = readTokens().filter((token) => token && token.token);
  selected.value = accounts.value.map((_, index) => index);
  log('info', `读取到 ${accounts.value.length} 个账号`);
}

function isSelected(index) {
  return selected.value.includes(index);
}

function toggleAccount(index, event) {
  const checked = event.target.checked;
  const next = new Set(selected.value);
  if (checked) next.add(index);
  else next.delete(index);
  selected.value = [...next].sort((a, b) => a - b);
}

function selectAll() {
  selected.value = accounts.value.map((_, index) => index);
}

function selectNone() {
  selected.value = [];
}

function setResult(name, patch) {
  const index = results.value.findIndex((row) => row.name === name);
  if (index >= 0) {
    results.value[index] = { ...results.value[index], ...patch };
    return;
  }
  results.value.push({ name, remain: '-', action: '-', result: '-', ...patch });
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '已到期';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h${String(minutes).padStart(2, '0')}m`;
}

async function connectForRole(account) {
  const agent = new Agent(normalizeToken(account.token), { onLog: () => {} });
  try {
    await agent.connect(20000);
    const roleInfo = await agent.send(
      'role_getroleinfo',
      {
        clientVersion: CLIENT_VERSION,
        inviteUid: 0,
        platform: 'hortor',
        platformExt: 'mix',
        scene: '',
      },
      20000,
    );
    if (roleInfo.code !== 0) {
      throw new Error(`role_getroleinfo code=${roleInfo.code} ${roleInfo.error || ''}`);
    }
    return { agent, roleInfo };
  } catch (error) {
    agent.close();
    throw error;
  }
}

async function connectWithAutoRefresh(account) {
  try {
    return await connectForRole(account);
  } catch (error) {
    if (!isTokenRefreshCandidate(error)) throw error;
    log('info', `${account.name || '未命名'}｜Token 已失效，正在使用本地 bin 自动续签…`);
    const refreshed = await refreshAccountTokenFromBin(account);
    log('ok', `${account.name || '未命名'}｜Token 已自动续签，正在重新连接`);
    return connectForRole(refreshed.account);
  }
}

async function renewOne(account) {
  const name = account.name || '未命名';
  setResult(name, { action: '连接中', result: '-' });
  let agent = null;
  try {
    const connection = await connectWithAutoRefresh(account);
    agent = connection.agent;
    const roleInfo = connection.roleInfo;

    const bottleHelpers = (roleInfo.body.role || {}).bottleHelpers || {};
    const now = Math.floor(Date.now() / 1000);
    const remain = (bottleHelpers.helperStopTime || 0) - now;
    const pots = Object.values(bottleHelpers.bottleHelper || {}).map((pot) => pot.helperState);
    setResult(name, { remain: formatDuration(remain) });
    log('info', `${name}｜盐罐剩余 ${formatDuration(remain)}｜罐子状态 ${pots.join('/')}`);

    setResult(name, { action: '重启中' });
    const stopped = await agent.send('bottlehelper_stop', { bottleType: -1 }, 12000);
    if (stopped.code !== 0) {
      log('warn', `  ${name} 停止返回 code=${stopped.code} ${stopped.error || ''}，继续尝试启动`);
    }
    await sleep(700);
    const response = await agent.send('bottlehelper_start', { bottleType: -1 }, 15000);
    if (response.code !== 0) {
      throw new Error(`bottlehelper_start code=${response.code} ${response.error || ''}`);
    }

    const nextHelpers = (response.body.role || {}).bottleHelpers || {};
    const after = nextHelpers.helperStopTime || 0;
    const remainingAfter = after - Math.floor(Date.now() / 1000);
    setResult(name, {
      remain: formatDuration(remainingAfter),
      action: '已重启',
      result: `重置为 ${formatDuration(remainingAfter)}`,
    });
    log('ok', `  ${name} 重启成功，计时剩余 ${formatDuration(remainingAfter)}`);
  } catch (error) {
    setResult(name, { action: '失败', result: error.message.slice(0, 60) });
    log('err', `  ${name} 失败: ${error.message}`);
  } finally {
    agent?.close();
  }
}

async function runSelected() {
  const list = accounts.value.filter((_, index) => selected.value.includes(index));
  if (!list.length) {
    log('warn', '没有选中账号');
    return;
  }
  running.value = true;
  log('info', `===== 开始重启盐罐，共 ${list.length} 个账号 =====`);
  try {
    for (const account of list) {
      await renewOne(account);
      await sleep(600);
    }
  } finally {
    running.value = false;
    log('info', '===== 执行结束 =====');
  }
}

onMounted(() => {
  hydrateCredentials().then(readAccounts).catch((error) => log('err', `读取安全凭证仓库失败：${error.message}`));
  log('info', '盐罐会先停止再启动，把计时重置为 8 小时；本页不会领取罐子');
});
</script>

<template>
  <main class="page">
    <PageHeader
      title="重启盐罐"
      subtitle="盐罐计时重置为 8 小时 · 不领取罐子"
      :links="links"
    />

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>账号</h2>
      <div class="button-row">
        <button class="small" @click="selectAll">全选</button>
        <button class="small" @click="selectNone">取消</button>
        <button class="small" @click="readAccounts">重新读取</button>
      </div>
      <div v-if="!accounts.length" class="hint">
        没有账号。先去 <a href="/capture.html">抓号</a> 或 <a href="/bin-login.html">bin 登录</a> 导入。
      </div>
      <div v-else class="account-list">
        <label
          v-for="(account, index) in accounts"
          :key="`${account.id || account.name}-${index}`"
          class="account-option"
          :class="{ selected: isSelected(index) }"
        >
          <input type="checkbox" :checked="isSelected(index)" @change="toggleAccount(index, $event)" />
          <div>
            <div class="account-name">{{ account.name || '未命名' }}</div>
            <div class="account-meta">
              {{ account.server || '' }}{{ account.server ? ' · ' : '' }}roleId {{ roleIdOf(account.token) || '-' }}
            </div>
          </div>
        </label>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>任务</h2>
      <div class="task-list">
        <div class="task-item">
          <div class="task-icon">🏺</div>
          <div class="task-copy">
            <div class="task-title">盐罐机器人重启</div>
            <div class="task-description">
              <code>bottlehelper_stop</code> + <code>bottlehelper_start</code>，把当前计时重置为 8 小时；<b>不领罐</b>
            </div>
          </div>
          <span class="pill ok task-status">已验证可用</span>
        </div>
        <div class="task-item">
          <div class="task-icon">⏳</div>
          <div class="task-copy">
            <div class="task-title">挂机加钟</div>
            <div class="task-description">
              <code>system_mysharecallback</code> 本身没有回执——服务器只回一条 <code>syncresp</code>（增量 role），
              等 <code>…resp</code> 必然超时。发出去就算成功，加没加上要看「挂机加钟位」；
              4 个位子都还有剩余时，再分享也塞不进去
            </div>
          </div>
          <span class="pill task-status">无回执（非失效）</span>
        </div>
        <div class="task-item">
          <div class="task-icon">🗼</div>
          <div class="task-copy">
            <div class="task-title">爬塔 / 怪异塔</div>
            <div class="task-description">
              <code>fight_starttower</code> 存在，但只在游戏端停在塔界面时生效，外部连接时好时坏 → 已移除
            </div>
          </div>
          <span class="pill err task-status">场景依赖</span>
        </div>
        <div class="task-item">
          <div class="task-icon">🌙</div>
          <div class="task-copy">
            <div class="task-title">梦境购买 / 领钥匙 / 合成 / 竞技场</div>
            <div class="task-description">
              原版命令（<code>nightmare_*</code>、<code>evotower_*</code>、<code>arena_*</code>）在本服全部超时 → 已移除
            </div>
          </div>
          <span class="pill err task-status">已失效</span>
        </div>
      </div>
      <div class="button-row mt12 no-margin">
        <button class="primary" :disabled="running" @click="runSelected">
          ⚡ {{ running ? '执行中…' : '对选中账号重启盐罐' }}
        </button>
        <button @click="logs = []">清空日志</button>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>结果</h2>
      <div class="table-scroll">
        <table>
          <thead><tr><th>账号</th><th>盐罐剩余</th><th>操作</th><th>结果</th></tr></thead>
          <tbody>
            <tr v-if="!results.length"><td colspan="4" class="empty-cell">还没有执行</td></tr>
            <tr v-for="row in results" :key="row.name">
              <td>{{ row.name }}</td>
              <td>{{ row.remain }}</td>
              <td>{{ row.action }}</td>
              <td>{{ row.result }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>日志</h2>
      <LogPanel :entries="logs" :show-time="true" placeholder="(等待操作…)" />
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>常驻自动（不用点）</h2>
      <div class="hint">
        已经装了 Windows 计划任务 <code>XYZW-Salt-KeepAlive</code>：<b>每 30 分钟</b>静默重启盐罐，把计时重置为 8 小时，开机也在。<br />
        查看：<code>Get-ScheduledTaskInfo -TaskName 'XYZW-Salt-KeepAlive'</code>　日志：<code>logs\salt-daemon.log</code>
      </div>
    </section>
  </main>
</template>
