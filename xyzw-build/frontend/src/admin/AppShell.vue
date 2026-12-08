<script setup>
import { computed, onMounted, ref } from 'vue';
import { RouterLink, RouterView } from 'vue-router';
import { STANDALONE_MOBILE, pageHref } from '../lib/buildMode.js';
import { startHangupScheduler } from './lib/hangupScheduler.js';
import { startLegacyScheduler } from './lib/legacyScheduler.js';
import { startSaltScheduler } from './lib/saltScheduler.js';

const brandIcon = new URL('../../../icons/datou.svg', import.meta.url).href;
const importHref = pageHref('/bin-login.html');

const theme = ref('light');
const username = ref('我的游戏账号');

const navItems = [
  { to: '/admin/dashboard', icon: '⌂', label: '首页', active: ['dashboard', 'home'] },
  { to: '/admin/daily-tasks', icon: '✓', label: '任务', active: ['tasks'] },
  { to: '/admin/profile', icon: '⚙', label: '个人设置', active: ['profile'] },
];

const themeLabel = computed(() => (theme.value === 'dark' ? '切换浅色主题' : '切换深色主题'));

function applyTheme(next) {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
}

onMounted(() => {
  startHangupScheduler();
  startLegacyScheduler();
  startSaltScheduler();
  theme.value = localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme.value;
  try {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    username.value = user.username || user.name || '我的游戏账号';
  } catch {
    username.value = '我的游戏账号';
  }
});
</script>

<template>
  <div class="admin-shell">
    <header class="dashboard-nav">
      <div class="nav-inner">
        <RouterLink class="brand" to="/admin/dashboard" aria-label="大头 · XYZW 控制台首页">
          <img :src="brandIcon" alt="大头" />
          <span class="brand-text">大头 · XYZW 控制台</span>
        </RouterLink>
        <nav class="nav-list" aria-label="主导航">
          <RouterLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            active-class="active"
          >
            <span class="nav-icon" aria-hidden="true">{{ item.icon }}</span>{{ item.label }}
          </RouterLink>
          <a v-if="STANDALONE_MOBILE" class="nav-item" :href="importHref">
            <span class="nav-icon" aria-hidden="true">◇</span>导入 bin / Token
          </a>
        </nav>
        <div class="nav-right">
          <button
            class="icon-button"
            type="button"
            :aria-label="themeLabel"
            :title="themeLabel"
            @click="applyTheme(theme === 'dark' ? 'light' : 'dark')"
          >
            {{ theme === 'dark' ? '☀' : '🌙' }}
          </button>
          <div class="user-info" title="当前本地用户">
            <span class="user-avatar" aria-hidden="true">{{ username.slice(0, 1) }}</span>
            <span class="username">{{ username }}</span>
          </div>
        </div>
      </div>
    </header>
    <main class="admin-main">
      <RouterView />
    </main>
  </div>
</template>
