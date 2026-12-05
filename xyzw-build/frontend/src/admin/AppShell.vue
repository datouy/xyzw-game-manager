<script setup>
import { computed, onMounted, ref } from 'vue';
import { RouterLink, RouterView } from 'vue-router';

const theme = ref('light');
const username = ref('我的游戏账号');

const navItems = [
  { to: '/admin/dashboard', icon: '⌂', label: '首页', active: ['dashboard', 'home'] },
  { to: '/admin/game-features', icon: '◇', label: '游戏功能', active: ['features'] },
  { to: '/tokens', icon: '◉', label: 'Token管理', active: ['tokens'] },
  { to: '/admin/daily-tasks', icon: '✓', label: '任务管理', active: ['tasks'] },
  { to: '/admin/message-test', icon: '◌', label: '消息测试', active: ['messages'] },
  { to: '/admin/profile', icon: '⚙', label: '个人设置', active: ['profile'] },
];

const themeLabel = computed(() => (theme.value === 'dark' ? '切换浅色主题' : '切换深色主题'));

function applyTheme(next) {
  theme.value = next;
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
}

onMounted(() => {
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
        <RouterLink class="brand" to="/admin/dashboard" aria-label="XYZW 控制台首页">
          <img :src="'/icons/xiaoyugan.png'" alt="" />
          <span class="brand-text">XYZW 控制台</span>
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
