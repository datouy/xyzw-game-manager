<script setup>
import { computed, onMounted, ref } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { startBackgroundScheduler } from './lib/backgroundScheduler.js';

const brandIcon = new URL('../../../icons/datou.svg', import.meta.url).href;
const route = useRoute();
const theme = ref('light');
const username = ref('我的游戏账号');

const navItems = [
  { to: '/admin/dashboard', icon: '⌂', label: '首页', active: ['dashboard', 'home'] },
  { to: '/admin/daily-tasks', icon: '✓', label: '任务', active: ['tasks'] },
  { to: '/admin/features', icon: '◈', label: '状态', active: ['features'] },
  { to: '/admin/profile', icon: '⚙', label: '个人设置', active: ['profile'] },
];
const mobileNavItems = [
  { to: '/admin/dashboard', icon: 'home', label: '首页' },
  { to: '/admin/daily-tasks', icon: 'tasks', label: '任务' },
  { to: '/admin/features', icon: 'features', label: '状态' },
  { to: '/admin/profile', icon: 'profile', label: '我的' },
];

const themeLabel = computed(() => (theme.value === 'dark' ? '切换浅色主题' : '切换深色主题'));
const mobilePageTitle = computed(() => {
  if (route.name === 'tasks') return '任务';
  if (route.name === 'features') return '状态';
  if (route.name === 'profile') return '我的';
  return 'XYZW';
});

function applyTheme(next) {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
}

onMounted(() => {
  startBackgroundScheduler();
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
        </nav>
        <div class="nav-right">
          <button
            class="icon-button"
            type="button"
            :aria-label="themeLabel"
            :title="themeLabel"
            @click="applyTheme(theme === 'dark' ? 'light' : 'dark')"
          >
            <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
              <template v-if="theme === 'dark'">
                <circle cx="12" cy="12" r="3.8" />
                <path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5" />
              </template>
              <path v-else d="M20.2 15.4A8.4 8.4 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z" />
            </svg>
          </button>
          <div class="user-info" title="当前本地用户">
            <span class="user-avatar" aria-hidden="true">{{ username.slice(0, 1) }}</span>
            <span class="username">{{ username }}</span>
          </div>
        </div>
      </div>
      <div class="mobile-appbar">
        <RouterLink class="mobile-brand" to="/admin/dashboard" aria-label="返回首页">
          <img :src="brandIcon" alt="" />
        </RouterLink>
        <strong class="mobile-page-title">{{ mobilePageTitle }}</strong>
        <button
          class="icon-button mobile-theme-button"
          type="button"
          :aria-label="themeLabel"
          :title="themeLabel"
          @click="applyTheme(theme === 'dark' ? 'light' : 'dark')"
        >
          <svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true">
            <template v-if="theme === 'dark'">
              <circle cx="12" cy="12" r="3.8" />
              <path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5" />
            </template>
            <path v-else d="M20.2 15.4A8.4 8.4 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z" />
          </svg>
        </button>
      </div>
    </header>
    <main class="admin-main">
      <RouterView />
    </main>
    <nav class="mobile-bottom-nav" aria-label="移动端主导航">
      <RouterLink
        v-for="item in mobileNavItems"
        :key="item.to"
        :to="item.to"
        class="mobile-tab"
        active-class="active"
      >
        <span class="mobile-tab-icon" aria-hidden="true">
          <svg v-if="item.icon === 'home'" viewBox="0 0 24 24">
            <path d="M3.5 10.8 12 3.8l8.5 7v9.1a1 1 0 0 1-1 1h-5.2v-5.7H9.7v5.7H4.5a1 1 0 0 1-1-1z" />
          </svg>
          <svg v-else-if="item.icon === 'tasks'" viewBox="0 0 24 24">
            <rect x="3.8" y="3.8" width="16.4" height="16.4" rx="3" />
            <path d="m7.8 12 2.5 2.5 5.9-5.8" />
          </svg>
          <svg v-else-if="item.icon === 'features'" viewBox="0 0 24 24">
            <path d="M12 3.5 20.5 12 12 20.5 3.5 12z" />
            <path d="M12 8.2 15.8 12 12 15.8 8.2 12z" />
          </svg>
          <svg v-else viewBox="0 0 24 24">
            <circle cx="12" cy="8" r="3.5" />
            <path d="M5 20c.7-4 3.1-6 7-6s6.3 2 7 6" />
          </svg>
        </span>
        <span>{{ item.label }}</span>
      </RouterLink>
    </nav>
  </div>
</template>
