<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import PageHeader from '../components/PageHeader.vue';
import LogPanel from '../components/LogPanel.vue';
import { clearAccountStorage } from '../admin/lib/resetStorage.js';
import { nowTime, requestJson } from '../lib/api.js';
import { hydrateCredentials, saveCapturedAccount } from '../lib/tokens.js';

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
const autoFlow = ref('idle');
const autoError = ref('');
const autoBaselineAt = ref(0);
const autoAccount = ref(null);
const autoSavedAccounts = ref([]);
let pollTimer = null;
let messageId = 0;
let autoFinishing = false;
let autoHadRunning = false;

const accounts = computed(() => status.value.accounts || []);
const sortedCommands = computed(() => [...commands.value].sort((a, b) => b.count - a.count));
const startedAt = computed(() => Date.parse(status.value.startedAt || '') || 0);
const historicalAccounts = computed(() => accounts.value.filter(isHistorical));
const logEntries = computed(() => [
  ...(status.value.log || []).map((message) => ({ id: `server-${message}`, level: 'info', message })),
  ...pageMessages.value,
]);
const autoBusy = computed(() => autoFlow.value === 'starting' || autoFlow.value === 'running' || autoFlow.value === 'processing');
const autoFreshAccounts = computed(() => accounts.value.filter(isCurrentAutoAccount));
const autoStateLabel = computed(() => ({
  idle: '等待开始',
  starting: '正在准备本机环境…',
  running: autoFreshAccounts.value.length
    ? `已抓到 ${autoFreshAccounts.value.length} 个账号，可继续切号`
    : '请登录《咸鱼之王》',
  processing: '正在识别并保存账号…',
  success: '账号已保存',
  error: '自动抓取未完成',
}[autoFlow.value] || '等待开始'));

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function poll() {
  try {
    status.value = await requestJson('/api/capture/status');
    const commandData = await requestJson('/api/capture/commands');
    commands.value = commandData.commands || [];
    serviceError.value = false;

    if (autoFlow.value === 'running' && !autoFinishing) {
      if (autoHadRunning && !status.value.running) {
        if (autoFreshAccounts.value.length) await finishAutoCapture(autoFreshAccounts.value);
        else {
          autoFlow.value = 'error';
          autoError.value = '抓号监听已停止，但没有收到本次登录数据。请重新开始后，在微信里退出小游戏并重新进入。';
          autoHadRunning = false;
          pushMessage(autoError.value, 'error');
        }
      }
    }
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

async function syncForcedClientClear(current) {
  if (!current?.forceClientClear) return current;
  await clearAccountStorage();
  await requestJson('/api/capture/ack-client-clear', { method: 'POST' });
  pushMessage('服务端已清空账号，本机浏览器中的旧 Token 也已同步清除', 'warn');
  return { ...current, forceClientClear: false };
}

function isCurrentAutoAccount(account) {
  const capturedAt = Date.parse(account?.at || '') || 0;
  return Boolean(capturedAt && autoBaselineAt.value && capturedAt >= autoBaselineAt.value);
}

async function runAutoLogin() {
  if (autoBusy.value) return;
  autoFlow.value = 'starting';
  autoError.value = '';
  autoAccount.value = null;
  autoSavedAccounts.value = [];
  autoHadRunning = false;
  pushMessage('自动流程开始：检查本机抓号环境');

  try {
    let current = await requestJson('/api/capture/status');
    current = await syncForcedClientClear(current);
    if (!current.certTrusted) {
      const accepted = window.confirm(
        '首次使用需要在当前 Windows 用户下安装一次本地安全证书。它只用于读取本机微信小游戏的登录凭据，不会安装密码或上传账号。继续吗？',
      );
      if (!accepted) {
        autoFlow.value = 'idle';
        pushMessage('已取消证书安装', 'warn');
        return;
      }
      pushMessage('正在安装本机安全证书…');
      const certificate = await requestJson('/api/system/install-certificate', { method: 'POST' });
      if (certificate.ok === false || !certificate.trusted) {
        throw new Error(certificate.error || '安全证书安装失败');
      }
    }

    if (current.running) await requestJson('/api/capture/stop', { method: 'POST' });
    autoBaselineAt.value = Date.now();
    pushMessage('正在开启本机抓号监听…');
    const started = await requestJson('/api/capture/start', { method: 'POST' });
    if (started.ok === false) throw new Error(started.error || '抓号监听启动失败');

    autoHadRunning = true;
    autoFlow.value = 'running';
    pushMessage('监听已开启，正在打开微信；请在游戏中重新进入或切换账号', 'ok');
    try {
      await requestJson('/api/capture/launch-wechat', { method: 'POST' });
    } catch (error) {
      pushMessage(`微信未能自动置前，请手动打开微信：${error.message}`, 'warn');
    }
    await poll();
  } catch (error) {
    autoFlow.value = 'error';
    autoError.value = error.message || String(error);
    pushMessage(`自动流程失败：${autoError.value}`, 'error');
    try { await requestJson('/api/capture/stop', { method: 'POST' }); } catch {}
    await poll();
  }
}

async function finishAutoCapture(seedAccounts = []) {
  if (autoFinishing) return;
  autoFinishing = true;
  autoFlow.value = 'processing';
  pushMessage('已收到微信登录数据，正在关闭代理并恢复网络…', 'ok');

  try {
    try { await requestJson('/api/capture/stop', { method: 'POST' }); } catch {}
    await sleep(1200);

    let finalAccounts = seedAccounts;
    try {
      const identified = await requestJson('/api/capture/identify', { method: 'POST' });
      if (identified.ok !== false && Array.isArray(identified.accounts)) {
        const fresh = identified.accounts.filter(isCurrentAutoAccount);
        if (fresh.length) finalAccounts = fresh;
      }
    } catch (error) {
      pushMessage(`角色信息补全失败，将先保存已转换的 Token：${error.message}`, 'warn');
    }

    if (!finalAccounts.length) {
      const latest = await requestJson('/api/capture/accounts');
      finalAccounts = (latest.accounts || []).filter(isCurrentAutoAccount);
    }
    if (!finalAccounts.length) throw new Error('没有找到本次新捕获的账号，请重试');

    let refreshReady = 0;
    for (const account of finalAccounts) {
      const saved = await saveCapturedAccount(account);
      if (saved?.autoRefreshReady) refreshReady += 1;
    }
    autoSavedAccounts.value = finalAccounts;
    autoAccount.value = finalAccounts.at(-1);
    autoFlow.value = 'success';
    pushMessage(`已有 ${finalAccounts.length} 个账号自动保存到本机，${refreshReady} 个已启用自动续签`, 'ok');
  } catch (error) {
    autoFlow.value = 'error';
    autoError.value = error.message || String(error);
    pushMessage(`自动保存失败：${autoError.value}`, 'error');
  } finally {
    autoFinishing = false;
    await poll();
  }
}

async function resetAutoFlow() {
  if (autoBusy.value) return;
  autoFlow.value = 'idle';
  autoError.value = '';
  autoAccount.value = null;
  autoSavedAccounts.value = [];
  autoBaselineAt.value = 0;
  autoHadRunning = false;
}

async function cancelAutoLogin() {
  if (autoFlow.value !== 'starting' && autoFlow.value !== 'running') return;
  autoFlow.value = 'idle';
  autoError.value = '';
  autoAccount.value = null;
  autoSavedAccounts.value = [];
  autoBaselineAt.value = 0;
  autoHadRunning = false;
  pushMessage('已取消自动抓号，正在恢复系统代理…', 'warn');
  try {
    await requestJson('/api/capture/stop', { method: 'POST' });
    pushMessage('系统代理已恢复', 'ok');
  } catch (error) {
    pushMessage(`恢复系统代理失败，请检查网络代理设置：${error.message}`, 'error');
  }
  await poll();
}

async function startCapture() {
  if (starting.value) return;
  starting.value = true;
  try {
    const current = await requestJson('/api/capture/status');
    await syncForcedClientClear(current);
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
  const saved = await saveCapturedAccount(account);
  pushMessage(`✅ ${account.name} 已写入主程序${saved?.autoRefreshReady ? '，自动续签已启用' : ''}`, 'ok');
}

async function importAll() {
  const data = await requestJson('/api/capture/accounts');
  const list = data.accounts || [];
  if (!list.length) {
    pushMessage('没有可写入的账号', 'warn');
    return;
  }
  let refreshReady = 0;
  for (const account of list) {
    const saved = await saveCapturedAccount(account);
    if (saved?.autoRefreshReady) refreshReady += 1;
  }
  pushMessage(`✅ 已写入 ${list.length} 个账号，${refreshReady} 个已启用自动续签`, 'ok');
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

function binDownloadUrl(account) {
  return `/api/capture/bin?file=${encodeURIComponent(account?.binFile || '')}`;
}

function isHistorical(account) {
  const capturedAt = Date.parse(account?.at || '') || 0;
  return Boolean(capturedAt && (!startedAt.value || capturedAt < startedAt.value));
}

function displayRoleId(account) {
  const roleId = String(account?.roleId || '');
  return roleId && !roleId.startsWith('pending:') ? roleId : '待识别';
}

onMounted(async () => {
  await hydrateCredentials();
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
      title="微信登录自动抓号"
      subtitle="不用寻找或打开 bin 文件。点击一次，自动读取微信小游戏登录凭据、生成 Token 并保存到本机。"
      :links="links"
    />

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>一键微信登录</h2>
      <div class="hero-state">
        <div>
          <p class="state-value" :class="autoFlow === 'success' ? 'on' : autoFlow === 'error' ? 'error' : autoFlow === 'running' ? 'on' : 'off'">
            {{ autoStateLabel }}
          </p>
          <div class="hint">
            {{ autoFlow === 'running'
              ? '微信打开后进入《咸鱼之王》。每切换一个账号就抓一个；全部切换完成后点击“完成并保存”。同一角色重复重连只会覆盖，不会重复增加。'
              : autoFlow === 'success'
                ? '账号已经写入本机列表，现在可以返回控制台执行任务。'
                : autoFlow === 'error'
                  ? (autoError || '可以重试，或使用下方高级手动控制。')
                  : '首次会安装当前 Windows 用户专用的本地证书；之后点击即可启动。' }}
          </div>
        </div>
        <div class="hero-actions">
          <button class="primary" :disabled="autoBusy || serviceError" @click="runAutoLogin">
            {{ autoFlow === 'starting' ? '正在准备…' : autoFlow === 'running' ? '正在等待登录…' : autoFlow === 'processing' ? '正在保存…' : '💬 微信登录并自动抓取' }}
          </button>
          <button
            v-if="autoFlow === 'running' && autoFreshAccounts.length"
            class="primary"
            @click="finishAutoCapture(autoFreshAccounts)"
          >
            完成并保存（{{ autoFreshAccounts.length }}）
          </button>
          <button v-if="autoFlow === 'starting' || autoFlow === 'running'" class="danger" @click="cancelAutoLogin">取消</button>
          <button v-else-if="autoFlow === 'success' || autoFlow === 'error'" @click="resetAutoFlow">重新开始</button>
          <a v-if="autoFlow === 'success'" class="nav-link" href="/admin/dashboard">返回控制台</a>
        </div>
      </div>

      <ol class="steps">
        <li><b>点击上方按钮</b>，等待微信自动打开。</li>
        <li>进入《咸鱼之王》后直接在游戏内切换目标角色；只有切号后游戏没有重新发起连接时，才需要退出小游戏再进入。</li>
        <li>抓号会同步读取游戏内昵称、服务器和真实 roleId；全部切换完成后点击“完成并保存”，旧记录会按 roleId 合并。</li>
      </ol>

      <div v-if="autoSavedAccounts.length" class="notice">
        <strong>已保存 {{ autoSavedAccounts.length }} 个账号：</strong>
        <span v-for="(account, index) in autoSavedAccounts" :key="account.roleId">
          {{ index ? '、' : '' }}{{ account.name || '未命名角色' }}
          <template v-if="displayRoleId(account) !== '待识别'">（roleId {{ displayRoleId(account) }}）</template>
        </span>
        <a
          v-if="autoAccount.binFile"
          class="nav-link"
          :href="binDownloadUrl(autoAccount)"
          :download="autoAccount.binFile"
        >下载 bin（用于手机导入）</a>
      </div>
      <div class="notice">
        <strong>bin 由工具自动处理，不需要手动寻找。</strong>
        抓到的原始登录请求只会保存在当前电脑的本地临时目录；转换完成后写入你的账号列表，不上传云端。
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>高级手动控制</h2>
      <p class="hint mb8">自动流程失败、需要一次抓多个账号，或正在排错时使用这里。普通用户不需要展开这些步骤。</p>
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
        <strong>注意</strong>：开启后直接在游戏内切换角色即可；如果目标角色没有产生新的连接，再退出小游戏重新进入。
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
      <p class="hint mb8">账号数量按游戏返回的真实 roleId 去重；同一微信 UID 下的多个角色会分别保留，并显示游戏内昵称。</p>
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
            <tr v-for="account in accounts" :key="`${account.roleId}-${account.binFile}`">
              <td>
                <strong>{{ account.name }}</strong>
                <span v-if="account.verified !== true" class="pill run">待验证</span>
                <span v-if="isHistorical(account)" class="pill run">历史</span>
              </td>
              <td>{{ account.server || '-' }}</td>
              <td><code>{{ displayRoleId(account) }}</code></td>
              <td class="hint nowrap">{{ formatDate(account.at) }}</td>
              <td>
                <div class="button-row no-margin">
                  <button class="primary small" @click="importOne(account)">写入主程序</button>
                  <a
                    v-if="account.binFile"
                    class="nav-link"
                    :href="binDownloadUrl(account)"
                    :download="account.binFile"
                  >下载 bin</a>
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
        游戏内切换角色时，客户端会重新连接 <code>/agent</code>，这里会直接读取真实 roleId 和昵称；
        同一微信 UID 下的不同角色不会被误合并，同一真实角色重复出现只保留最新 Token。
      </div>
    </section>
  </main>
</template>
