<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { requestJson } from '../../lib/api.js';
import { STANDALONE_MOBILE, pageHref } from '../../lib/buildMode.js';
import { useAccounts } from '../composables/useAccounts.js';
import { clearAccountStorage } from '../lib/resetStorage.js';
import { backgroundScheduler } from '../lib/backgroundScheduler.js';
import { isAndroidBackgroundAvailable } from '../lib/nativeBackground.js';
import { parseBackup } from '../../shared/backup.js';
import {
  exportAccountBackup,
  getCredentialStatus,
  importAccountBackup,
  restoreAccountSnapshot,
  subscribeCredentialStatus,
} from '../../lib/tokens.js';

const { accounts, refresh } = useAccounts();
const theme = ref(localStorage.getItem('theme') || 'light');
const system = ref({ certTrusted: false, running: false, accounts: [] });
const message = ref('');
const backupBusy = ref(false);
const importMode = ref('merge');
const pendingSnapshot = ref(null);
const helpOpen = ref(false);
const backupInput = ref(null);
const android = isAndroidBackgroundAvailable();
const backgroundService = ref(backgroundScheduler.service);
const serviceBusy = ref(false);
let unsubscribeService = null;
let unsubscribeCredential = null;
const servicePhase = computed(() => backgroundService.value?.phase || 'unavailable');
const credential = ref(getCredentialStatus());
const credentialLabel = computed(() => ({
  'android-keystore': 'Android Keystore 加密',
  'windows-dpapi': 'Windows DPAPI 加密',
  'memory-only': '仅本次运行内存',
}[credential.value?.kind] || '正在检测'));
const credentialTone = computed(() => (credential.value?.secure ? 'ok' : 'warn'));
const serviceLabel = computed(() => ({
  ready: '已就绪',
  starting: '启动中',
  stopped: '已启用但未运行',
  disabled: '未启用',
  error: '状态异常',
  unavailable: '未运行',
}[servicePhase.value] || '未运行'));
const serviceDetail = computed(() => {
  const value = backgroundService.value || {};
  if (servicePhase.value === 'error') return value.stateError || value.error || value.lastError || '请到功能中心查看后台日志';
  if (servicePhase.value === 'starting') return '前台服务和独立调度页面正在初始化';
  if (servicePhase.value === 'stopped') return '用户已启用，但系统当前没有运行前台服务';
  if (servicePhase.value === 'disabled') return '后台任务不会运行，页面也不会退回浏览器定时器';
  if (servicePhase.value === 'ready') return value.notificationsGranted ? '前台服务运行中，系统通知已授权' : '前台服务运行中，系统通知尚未授权';
  return '后台服务当前不可用';
});
const user = computed(() => {
  try {
    const value = JSON.parse(localStorage.getItem('user') || '{}');
    return { name: value.username || value.name || '本地用户', email: value.email || '仅保存在本机' };
  } catch {
    return { name: '本地用户', email: '仅保存在本机' };
  }
});

function setTheme(next) {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
}

async function refreshSystem() {
  if (STANDALONE_MOBILE) return;
  try { system.value = await requestJson('/api/capture/status'); } catch {}
}

async function startBackgroundService() {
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
  }
}

async function stopBackgroundService() {
  if (serviceBusy.value) return;
  serviceBusy.value = true;
  try {
    await backgroundScheduler.stopService();
    message.value = '后台服务已停用；页面不会退回浏览器定时器。';
  } catch (error) {
    message.value = `后台服务停止失败：${error.message}`;
  } finally {
    serviceBusy.value = false;
  }
}

function requestNotifications() {
  try {
    backgroundScheduler.requestNotifications();
    message.value = '系统通知权限请求已打开，请在系统弹窗中允许通知。';
  } catch (error) {
    message.value = `无法打开通知授权：${error.message}`;
  }
}

async function installCertificate() {
  if (!window.confirm('安装安全证书后，本机会信任这个本地抓号工具签发的证书。只影响当前 Windows 用户，是否继续？')) return;
  const result = await requestJson('/api/system/install-certificate', { method: 'POST' });
  message.value = result.ok === false ? result.error : '安全证书已安装';
  await refreshSystem();
}

async function uninstallCertificate() {
  if (!window.confirm('卸载安全证书后，抓号功能会停止工作，直到重新安装。是否继续？')) return;
  const result = await requestJson('/api/system/uninstall-certificate', { method: 'POST' });
  message.value = result.ok === false ? result.error : '安全证书已卸载';
  await refreshSystem();
}

async function clearAccounts() {
  if (!window.confirm('确定清空全部账号、Token 和抓号 bin 缓存？此操作不可恢复。')) return;
  await clearAccountStorage();
  if (!STANDALONE_MOBILE) {
    await requestJson('/api/capture/clear-all', { method: 'POST' });
    await requestJson('/api/capture/ack-client-clear', { method: 'POST' });
  }
  refresh();
  message.value = '所有账号和 Token 已清空';
}

async function exportData() {
  backupBusy.value = true;
  try {
    const backup = await exportAccountBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `xyzw-accounts-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    message.value = `完整备份已导出：${backup.accounts.length} 个账号、${backup.bins.length} 个续签 bin。文件包含登录凭证，请勿公开。`;
  } catch (error) {
    message.value = `备份导出失败：${error.message}`;
  } finally {
    backupBusy.value = false;
  }
}

function chooseBackup() {
  backupInput.value?.click();
}

async function importData(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  backupBusy.value = true;
  try {
    if (file.size > 64 * 1024 * 1024) throw new Error('备份文件超过 64MB，已拒绝读取');
    const parsed = parseBackup(await file.text());
    const warning = importMode.value === 'overwrite'
      ? '覆盖模式会替换当前账号、续签 bin 和已保存设置。导入前会自动生成快照，失败时会自动回滚。'
      : '合并模式会按角色去重，并保留当前账号。导入前会自动生成快照，失败时会自动回滚。';
    if (!window.confirm(`${warning}\n\n备份含 ${parsed.accounts.length} 个账号和 ${parsed.bins.length} 个续签 bin，是否继续？`)) return;
    const result = await importAccountBackup(parsed, importMode.value);
    pendingSnapshot.value = result.snapshot;
    theme.value = localStorage.getItem('theme') || 'light';
    document.documentElement.dataset.theme = theme.value;
    refresh();
    message.value = result.message;
  } catch (error) {
    message.value = `备份导入失败：${error.message}`;
  } finally {
    backupBusy.value = false;
    event.target.value = '';
  }
}

async function rollbackImport() {
  if (!pendingSnapshot.value) return;
  backupBusy.value = true;
  try {
    await restoreAccountSnapshot(pendingSnapshot.value);
    pendingSnapshot.value = null;
    theme.value = localStorage.getItem('theme') || 'light';
    document.documentElement.dataset.theme = theme.value;
    refresh();
    message.value = '已恢复到导入前的账号、续签 bin 和设置';
  } catch (error) {
    message.value = `回滚失败：${error.message}`;
  } finally {
    backupBusy.value = false;
  }
}

onMounted(() => {
  if (!STANDALONE_MOBILE) refreshSystem();
  unsubscribeService = backgroundScheduler.subscribeService((value) => { backgroundService.value = value; });
  unsubscribeCredential = subscribeCredentialStatus((value) => { credential.value = value; });
});

onUnmounted(() => {
  unsubscribeService?.();
  unsubscribeCredential?.();
});
</script>

<template>
  <div class="page-stack profile-page">
    <div class="page-heading">
      <div>
        <div class="page-kicker">账号与安全</div>
        <h1 class="page-title">个人设置</h1>
        <p class="page-desc">管理主题、本机数据、安全证书和工具入口。</p>
      </div>
      <button v-if="!STANDALONE_MOBILE" class="btn" @click="refreshSystem">刷新状态</button>
    </div>

    <section class="surface id-card">
      <div class="user-avatar" style="width: 58px; height: 58px; font-size: 18px">{{ user.name.slice(0, 1) }}</div>
      <div class="id-main"><div class="id-name">{{ user.name }}</div><div class="id-meta">{{ user.email }}</div></div>
      <span class="pill ok">本地账号</span>
    </section>

    <section class="split-grid">
      <div class="surface card">
        <h2 class="section-title">外观与偏好</h2>
        <div class="profile-row">
          <div><div class="profile-label">界面主题</div><div class="profile-value">浅色米白或深色主题</div></div>
          <div class="button-row"><button class="btn small" :class="{ primary: theme === 'light' }" @click="setTheme('light')">浅色</button><button class="btn small" :class="{ primary: theme === 'dark' }" @click="setTheme('dark')">深色</button></div>
        </div>
        <div class="profile-row">
          <div><div class="profile-label">已保存角色</div><div class="profile-value">Token 与角色信息</div></div>
          <strong>{{ accounts.length }} 个</strong>
        </div>
        <div class="profile-row">
          <div><div class="profile-label">凭证存储</div><div class="profile-value">{{ credentialLabel }}；不上传云端</div></div>
          <span class="pill" :class="credentialTone">本机</span>
        </div>
      </div>

      <div v-if="!STANDALONE_MOBILE" class="surface card">
        <h2 class="section-title">环境状态</h2>
        <div class="profile-row"><span class="profile-label">本地服务</span><span class="pill ok">正常</span></div>
        <div class="profile-row"><span class="profile-label">安全证书</span><span class="pill" :class="system.certTrusted ? 'ok' : 'err'">{{ system.certTrusted ? '已安装' : '未安装' }}</span></div>
        <div class="profile-row"><span class="profile-label">网络代理</span><span class="pill" :class="system.running ? 'warn' : 'ok'">{{ system.running ? '抓号中' : '已关闭' }}</span></div>
        <button class="btn" style="width: 100%; margin-top: 10px" :disabled="system.certTrusted" @click="installCertificate">安装或修复安全证书</button>
        <button v-if="system.certTrusted" class="btn danger" style="width: 100%; margin-top: 8px" @click="uninstallCertificate">卸载安全证书</button>
      </div>
      <div v-else class="surface card">
        <h2 class="section-title">Android 本机安全与后台</h2>
        <div class="profile-row"><span class="profile-label">账号存储</span><span class="pill ok">Android Keystore 加密</span></div>
        <div class="profile-row"><span class="profile-label">bin 导入</span><span class="pill ok">本地转换</span></div>
        <div class="profile-row"><span class="profile-label">任务连接</span><span class="pill ok">游戏 WebSocket</span></div>
        <div class="profile-row"><span class="profile-label">后台常驻</span><span class="pill" :class="servicePhase === 'ready' ? 'ok' : servicePhase === 'error' ? 'err' : servicePhase === 'starting' || servicePhase === 'stopped' ? 'warn' : ''">{{ serviceLabel }}</span></div>
        <p class="hint" style="margin: 10px 0 0">{{ serviceDetail }}。Android 端不安装 Windows 证书，也不修改系统代理。</p>
        <div class="button-row" style="margin-top: 10px">
          <button class="btn small" :disabled="serviceBusy || servicePhase === 'starting' || servicePhase === 'ready'" @click="startBackgroundService">启动后台服务</button>
          <button class="btn small" :disabled="serviceBusy || !backgroundService?.running" @click="stopBackgroundService">停止后台服务</button>
          <button v-if="servicePhase === 'ready' && !backgroundService?.notificationsGranted" class="btn small" @click="requestNotifications">授权系统通知</button>
        </div>
        <p class="hint" style="margin: 10px 0 0">后台任务由独立前台服务执行，不依赖控制台页面定时器。Android 15 对 dataSync 前台服务有时限；系统回收、超时或强制停止应用后，后台任务仍可能停止，重新打开应用后可在功能中心恢复。</p>
      </div>
    </section>

    <section class="surface card">
      <h2 class="section-title">工具与数据</h2>
      <div class="feature-grid">
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/capture.html"><span class="feature-icon">⌁</span><span class="feature-title">微信登录抓号</span><span class="feature-desc">打开抓号向导，为当前游戏角色获取登录 Token。</span><span class="feature-arrow">打开 →</span></a>
        <a class="feature-card" :href="pageHref('/bin-login.html')"><span class="feature-icon">◇</span><span class="feature-title">导入账号</span><span class="feature-desc">上传 bin 文件，转换 Token 并验证连接。</span><span class="feature-arrow">打开 →</span></a>
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/clean-tokens.html"><span class="feature-icon">✓</span><span class="feature-title">清理无效账号</span><span class="feature-desc">删除错误包、空 Token 和重复角色。</span><span class="feature-arrow">打开 →</span></a>
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/xyzw-batch.html"><span class="feature-icon">↻</span><span class="feature-title">批量续签</span><span class="feature-desc">批量检查并续期盐罐机器人。</span><span class="feature-arrow">打开 →</span></a>
        <button class="feature-card" type="button" :disabled="backupBusy" @click="exportData"><span class="feature-icon">⇩</span><span class="feature-title">导出备份</span><span class="feature-desc">导出角色、Token、续签 bin 和设置。文件包含登录凭证。</span><span class="feature-arrow">导出 →</span></button>
        <button class="feature-card" type="button" :disabled="backupBusy" @click="chooseBackup"><span class="feature-icon">⇧</span><span class="feature-title">恢复备份</span><span class="feature-desc">校验 JSON 备份，按角色去重；导入前自动生成可回滚快照。</span><span class="feature-arrow">选择文件 →</span></button>
      </div>
      <input ref="backupInput" class="invisible-input" type="file" accept="application/json,.json" @change="importData" />
      <div class="profile-row" style="margin-top: 12px">
        <div><div class="profile-label">导入方式</div><div class="profile-value">合并保留现有账号；覆盖替换当前账号、bin 和设置。</div></div>
        <div class="button-row">
          <button class="btn small" :class="{ primary: importMode === 'merge' }" type="button" @click="importMode = 'merge'">合并</button>
          <button class="btn small" :class="{ primary: importMode === 'overwrite' }" type="button" @click="importMode = 'overwrite'">覆盖</button>
        </div>
      </div>
      <div v-if="pendingSnapshot" class="button-row" style="margin-top: 10px">
        <button class="btn danger" type="button" :disabled="backupBusy" @click="rollbackImport">撤销刚才的导入</button>
      </div>
      <div v-if="message" class="status-bar" style="margin-top: 12px"><span class="status-dot"></span>{{ message }}</div>
    </section>

    <section class="surface card">
      <h2 class="section-title">重置与清理</h2>
      <p class="hint">清空账号只删除本机保存的角色、Token 和抓号缓存，不会删除微信或游戏内的真实角色。</p>
      <button class="btn danger" style="margin-top: 10px" @click="clearAccounts">清空所有账号</button>
    </section>

    <section class="surface card help-section" :class="{ 'mobile-open': helpOpen }">
      <div class="section-head">
        <div>
          <h2 class="section-title">常见问题与使用帮助</h2>
          <p class="muted">遇到角色连不上、Token 过期或不知道选哪个入口时，可以先看这里。</p>
        </div>
        <button class="btn small mobile-help-toggle" type="button" aria-controls="profile-help-list" :aria-expanded="helpOpen" @click="helpOpen = !helpOpen">
          {{ helpOpen ? '收起' : '查看' }}
        </button>
      </div>
      <div id="profile-help-list" class="help-list">
        <details class="help-item">
          <summary><strong>第一次使用，应该怎样添加角色？</strong></summary>
          <div class="help-answer">
            <p>Windows 端推荐在首页点击“添加第一个角色”，再选择“微信登录抓号”，按向导打开游戏并登录，识别完成后会直接保存角色和续签 bin。已有抓包文件时，可选择“导入账号”。</p>
            <p>只粘贴 Token 也能使用，但 Token 过期后无法自动续签；若计划长期自动收菜，建议同时保留对应角色的 bin。</p>
          </div>
        </details>
        <details class="help-item">
          <summary><strong>多个账号为什么有时没有同时执行？</strong></summary>
          <div class="help-answer">
            <p>程序会按微信 UID 分组：同一个微信号下的多个游戏角色会排队串行，不同微信号可以分别连接。这样能减少同一账号被重复挤下线的风险。</p>
            <p>如果角色没有识别到微信 UID，会统一进入串行队列。可在任务页展开“当前阵容”，先刷新连接补全信息。</p>
          </div>
        </details>
        <details class="help-item">
          <summary><strong>提示“连接被占用”或“账号重复登录”怎么办？</strong></summary>
          <div class="help-answer">
            <p>先确认电脑、手机或另一个网页没有同时运行这个角色。等当前任务结束后刷新连接通常就会恢复。</p>
            <p>只有确认上次任务异常退出、占用记录已经过期时，才使用“强制释放”。任务执行期间强制释放可能打断正在写入的命令。</p>
          </div>
        </details>
        <details class="help-item">
          <summary><strong>Token 失效后还能自动恢复吗？</strong></summary>
          <div class="help-answer">
            <p>账号绑定了本机续签 bin 时，任务连接遇到过期 Token 会尝试用同角色 bin 换取新 Token，校验角色一致后继续执行。</p>
            <p>如果提示缺少 bin、角色不一致或 bin 本身失效，请回到首页重新抓号或导入最新 bin。不要把含 Token 或 bin 的备份发给他人。</p>
          </div>
        </details>
        <details class="help-item">
          <summary><strong>怎样安排每天的自动领取更稳妥？</strong></summary>
          <div class="help-answer">
            <p>进入“任务”页的“自动领取与守护”，按需要分别开启挂机奖励、盐罐、功法和免费活动。所有自动项目默认关闭，开启后才交给独立后台服务执行。</p>
            <p>先在任务页手动执行一次并确认结果正常，再开启周期任务。耗资源项目保持不勾选；黑市和其他消耗项目请先核对规则。</p>
          </div>
        </details>
        <details class="help-item">
          <summary><strong>执行记录和账号数据保存在哪里？</strong></summary>
          <div class="help-answer">
            <p>账号、设置和最近执行历史都保存在当前设备。Windows 使用系统加密存储凭证，Android 使用 Keystore；记录不会上传云端。</p>
            <p>“导出备份”可用于迁移或恢复，但文件包含登录凭证，请妥善保管。“恢复备份”时可选择合并或覆盖，程序会先保留快照以便撤销。</p>
          </div>
        </details>
      </div>
    </section>
  </div>
</template>
