<script setup>
import { STANDALONE_MOBILE, assetHref, pageHref } from '../lib/buildMode.js';

defineProps({
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  links: { type: Array, default: () => [] },
  badge: { type: String, default: '' },
  badgeTone: { type: String, default: '' },
});

const brandHref = STANDALONE_MOBILE
  ? `${pageHref('/console.html')}#/admin/dashboard`
  : '/admin/dashboard';
const brandIcon = assetHref('/icons/datou.svg');
</script>

<template>
  <header class="app-header">
    <div class="brand">
      <a class="brand-logo" :href="brandHref" aria-label="大头 · 返回控制台"><img :src="brandIcon" alt="大头" /></a>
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
