<script setup>
defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  links: { type: Array, default: () => [] },
  badge: { type: String, default: '' },
  badgeTone: { type: String, default: '' },
});
</script>

<template>
  <header class="app-header">
    <div class="brand">
      <a class="brand-logo" href="/admin/dashboard" aria-label="大头 · 返回控制台"><img :src="'/icons/datou.svg'" alt="大头" /></a>
      <div class="brand-copy">
        <h1 class="page-title">{{ title }}</h1>
        <p v-if="subtitle" class="page-subtitle">{{ subtitle }}</p>
      </div>
    </div>
    <div class="header-spacer"></div>
    <nav class="header-nav" aria-label="页面导航">
      <span v-if="badge" class="badge header-badge" :class="badgeTone">{{ badge }}</span>
      <a v-for="link in links" :key="link.href" class="nav-link" :href="link.href">
        {{ link.label }}
      </a>
    </nav>
  </header>
</template>
