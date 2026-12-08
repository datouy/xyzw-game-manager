<script setup>
import { computed, onMounted, ref } from 'vue';
import { requestJson } from '../../lib/api.js';
import { STANDALONE_MOBILE, pageHref } from '../../lib/buildMode.js';
import { useAccounts } from '../composables/useAccounts.js';
import { clearAccountStorage } from '../lib/resetStorage.js';

const { accounts, refresh } = useAccounts();
const theme = ref(localStorage.getItem('theme') || 'light');
const system = ref({ certTrusted: false, running: false, accounts: [] });
const message = ref('');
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

function exportData() {
  const data = JSON.stringify({
    exportedAt: new Date().toISOString(),
    accounts: accounts.value,
    theme: theme.value,
  }, null, 2);
  const blob = new Blob([data], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `xyzw-accounts-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  message.value = '账号备份已导出';
}

onMounted(() => {
  if (!STANDALONE_MOBILE) refreshSystem();
});
</script>

<template>
  <div class="page-stack">
    <div class="page-heading">
      <div>
        <div class="page-kicker">Settings</div>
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
          <div><div class="profile-label">数据位置</div><div class="profile-value">浏览器本地存储，不上传云端</div></div>
          <span class="pill ok">本机</span>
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
        <h2 class="section-title">移动端离线模式</h2>
        <div class="profile-row"><span class="profile-label">账号存储</span><span class="pill ok">仅本机 WebView</span></div>
        <div class="profile-row"><span class="profile-label">bin 导入</span><span class="pill ok">本地转换</span></div>
        <div class="profile-row"><span class="profile-label">任务连接</span><span class="pill ok">游戏 WebSocket</span></div>
        <p class="hint" style="margin: 10px 0 0">Android 端不安装 Windows 证书，也不修改系统代理。应用切到后台后，正在执行的命令可能被系统暂停。</p>
      </div>
    </section>

    <section class="surface card">
      <h2 class="section-title">工具与数据</h2>
      <div class="feature-grid">
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/capture.html"><span class="feature-icon">⌁</span><span class="feature-title">抓取角色</span><span class="feature-desc">打开抓号向导，为当前游戏角色获取登录 Token。</span><span class="feature-arrow">打开 →</span></a>
        <a class="feature-card" :href="pageHref('/bin-login.html')"><span class="feature-icon">◇</span><span class="feature-title">bin 登录</span><span class="feature-desc">上传 bin 文件，转换 Token 并验证连接。</span><span class="feature-arrow">打开 →</span></a>
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/clean-tokens.html"><span class="feature-icon">✓</span><span class="feature-title">清理 Token</span><span class="feature-desc">删除错误包、空 Token 和重复角色。</span><span class="feature-arrow">打开 →</span></a>
        <a v-if="!STANDALONE_MOBILE" class="feature-card" href="/xyzw-batch.html"><span class="feature-icon">↻</span><span class="feature-title">批量续期</span><span class="feature-desc">批量检查并续期盐罐机器人。</span><span class="feature-arrow">打开 →</span></a>
        <button class="feature-card" type="button" @click="exportData"><span class="feature-icon">⇩</span><span class="feature-title">导出账号备份</span><span class="feature-desc">导出本机角色和 Token 的 JSON 备份。</span><span class="feature-arrow">导出 →</span></button>
      </div>
      <div v-if="message" class="status-bar" style="margin-top: 12px"><span class="status-dot"></span>{{ message }}</div>
    </section>

    <section class="surface card">
      <h2 class="section-title">重置与清理</h2>
      <p class="hint">清空账号只删除本机保存的角色、Token 和抓号缓存，不会删除微信或游戏内的真实角色。</p>
      <button class="btn danger" style="margin-top: 10px" @click="clearAccounts">清空所有账号</button>
    </section>
  </div>
</template>
