<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import LogPanel from '../components/LogPanel.vue';
import { nowTime, requestJson } from '../lib/api.js';
import { saveCapturedAccount } from '../lib/tokens.js';

const links = [
  { href: '/admin/dashboard', label: '← 控制台' },
  { href: '/clean-tokens.html', label: 'Token 清理' },
  { href: '/xyzw-batch.html', label: '批量工具' },
];

const status = ref({ running: false, proxyPort: 8899, accounts: [], log: [] });
const commands = ref([]);
const serviceError = ref(false);
const starting = ref(false);
const pageMessages = ref([]);
let pollTimer = null;
let messageId = 0;

const accounts = computed(() => status.value.accounts || []);
const sortedCommands = computed(() => [...commands.value].sort((a, b) => b.count - a.count));
const startedAt = computed(() => Date.parse(status.value.startedAt || '') || 0);
const historicalAccounts = computed(() => accounts.value.filter(isHistorical));
const logEntries = computed(() => [
  ...(status.value.log || []).map((message) => ({ id: `server-${message}`, level: 'info', message })),
  ...pageMessages.value,
]);

async function poll() {
  try {
    status.value = await requestJson('/api/capture/status');
    const commandData = await requestJson('/api/capture/commands');
    commands.value = commandData.commands || [];
    serviceError.value = false;
  } catch {
    serviceError.value = true;
  }
}

function pushMessage(message, level = 'info') {
  pageMessages.value.push({
    id: `page-${++messageId}`,
    time: nowTime(),
    level,
    message: `[页面] ${message}`,
  });
}

async function startCapture() {
  if (starting.value) return;
  starting.value = true;
  try {
    const result = await requestJson('/api/capture/start', { method: 'POST' });
    if (result.ok === false) throw new Error(result.error || '抓号模式开启失败');
    pushMessage('抓号模式已开启', 'ok');
  } catch (error) {
    pushMessage(`开启失败: ${error.message}`, 'error');
  } finally {
    starting.value = false;
    await poll();
  }
}

async function stopCapture() {
  try {
    await requestJson('/api/capture/stop', { method: 'POST' });
    pushMessage('抓号模式已关闭', 'warn');
  } catch {
    // The next poll will expose the service state.
  }
  await poll();
}

async function launchWeChat() {
  pushMessage('正在把微信拉到前台…');
  try {
    await requestJson('/api/capture/launch-wechat', { method: 'POST' });
  } catch (error) {
    pushMessage(`失败: ${error.message}`, 'error');
  }
  await poll();
}

async function importOne(account) {
  if (!account) return;
  await saveCapturedAccount(account);
  pushMessage(`✅ ${account.name} 已写入主程序`, 'ok');
}

async function importAll() {
  const data = await requestJson('/api/capture/accounts');
  const list = data.accounts || [];
  if (!list.length) {
    pushMessage('没有可写入的账号', 'warn');
    return;
  }
  for (const account of list) await saveCapturedAccount(account);
  pushMessage(`✅ 已写入 ${list.length} 个账号，回主程序刷新即可看到`, 'ok');
}

async function deleteAccount(account) {
  await requestJson('/api/capture/delete', { method: 'POST', body: { roleId: account.roleId } });
  await poll();
}

async function clearAccounts() {
  if (!window.confirm('清空抓号列表？（不影响已写入主程序的账号）')) return;
  await requestJson('/api/capture/clear', { method: 'POST' });
  await poll();
}

function formatDate(value) {
  return (value || '').replace('T', ' ').slice(0, 19);
}

function isHistorical(account) {
  const capturedAt = Date.parse(account?.at || '') || 0;
  return Boolean(capturedAt && (!startedAt.value || capturedAt < startedAt.value));
}

onMounted(async () => {
  await poll();
  pollTimer = window.setInterval(poll, 2000);
});

onUnmounted(() => {
  if (pollTimer) window.clearInterval(pollTimer);
});
</script>

<template>
  <main class="page">
    <PageHeader
      title="抓号模式"
      subtitle="开一下 → 游戏里登录/切号 → 自动收 bin、自动换 Token、自动入库"
      :links="links"
    />

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>开关</h2>
      <div class="hero-state">
        <div>
          <p class="state-value" :class="serviceError ? 'error' : status.running ? 'on' : 'off'">
            {{ serviceError ? '服务未响应' : status.running ? '抓号中…' : '未开启' }}
          </p>
          <div class="hint">
            {{
              status.running
                ? `系统代理已指向 127.0.0.1:${status.proxyPort}，去游戏里登录或切号吧`
                : serviceError
                  ? '无法连接本地服务，请确认 serve.mjs 正在运行'
                  : '点「开始抓号」后，会自动把系统代理指向本地 MITM，并监听新的登录请求'
            }}
          </div>
        </div>
        <div class="hero-actions">
          <button class="primary" :disabled="status.running || starting || serviceError" @click="startCapture">
            ▶ 开始抓号
          </button>
          <button :disabled="!status.running" @click="launchWeChat">💬 打开微信</button>
          <button class="danger" :disabled="!status.running" @click="stopCapture">■ 停止</button>
        </div>
      </div>
      <div class="notice">
        <strong>注意</strong>：开启后需要让游戏重新走一次登录/切号才会被捕获——如果游戏已经开着，先退出小游戏再重新进（或直接切一次账号）。
        抓完记得点「停止」，系统代理会恢复原样。
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading">
        <span class="dot"></span>已抓到的账号 <span class="count-pill">{{ accounts.length }}</span>
      </h2>
      <div class="button-row">
        <button class="primary small" @click="importAll">全部写入主程序</button>
        <button class="small" @click="poll">刷新</button>
        <button class="danger small" @click="clearAccounts">清空列表</button>
      </div>
      <div v-if="historicalAccounts.length" class="notice mb12">
        列表会保留上次抓号记录；标有「历史」的 {{ historicalAccounts.length }} 个账号不是本次抓到的，请按抓取时间确认。
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr><th>名称</th><th>服务器</th><th>roleId</th><th>抓取时间</th><th class="nowrap">操作</th></tr>
          </thead>
          <tbody>
            <tr v-if="!accounts.length"><td colspan="5" class="empty-cell">还没有抓到账号</td></tr>
            <tr v-for="(account, index) in accounts" :key="`${account.roleId}-${account.name}-${index}`">
              <td>
                <strong>{{ account.name }}</strong>
                <span v-if="isHistorical(account)" class="pill run">历史</span>
              </td>
              <td>{{ account.server || '-' }}</td>
              <td><code>{{ account.roleId || '-' }}</code></td>
              <td class="hint nowrap">{{ formatDate(account.at) }}</td>
              <td>
                <div class="button-row no-margin">
                  <button class="primary small" @click="importOne(account)">写入主程序</button>
                  <button class="danger small" @click="deleteAccount(account)">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading">
        <span class="dot"></span>本次抓到的游戏命令 <span class="count-pill">{{ commands.length }}</span>
      </h2>
      <p class="hint mb8">
        这些是游戏客户端真实发出的协议命令（已解密）。点「挑战」「领取」「商店购买」等按钮后，
        这里就会多出对应命令名——用它就能把怪异塔 / 梦境购买的真实接口定死。
      </p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>命令</th><th>次数</th></tr></thead>
          <tbody>
            <tr v-if="!commands.length"><td colspan="2" class="empty-cell">还没有抓到命令</td></tr>
            <tr v-for="command in sortedCommands" :key="command.cmd">
              <td><code>{{ command.cmd }}</code></td>
              <td>{{ command.count }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>实时日志</h2>
      <LogPanel :entries="logEntries" />
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>怎么用（3 步）</h2>
      <ol class="steps">
        <li>点 <b>开始抓号</b>（会自动开系统代理 + 起本地 MITM）</li>
        <li>微信里 <b>退出小游戏 → 重新打开「咸鱼之王」</b>，或者直接在游戏里 <b>切换账号</b>（切一次 = 抓一个号）</li>
        <li>看到列表里出现账号后点 <b>全部写入主程序</b>，然后 <b>停止</b>，回主程序 Token 管理就能看到</li>
      </ol>
      <div class="notice">
        一个 bin 只对应一个角色（服务端 <code>/login/authuser</code> 只返回一个 roleId），所以 <b>切一个号抓一次</b>；
        同一角色重复抓会被 roleId 自动去重覆盖。
      </div>
    </section>
  </main>
</template>
