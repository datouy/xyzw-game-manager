<script setup>
import { nextTick, ref, watch } from 'vue';

const props = defineProps({
  entries: { type: Array, default: () => [] },
  placeholder: { type: String, default: '(等待…)' },
  showTime: { type: Boolean, default: false },
});

const box = ref(null);

watch(
  () => props.entries.length,
  async () => {
    await nextTick();
    if (box.value) box.value.scrollTop = box.value.scrollHeight;
  },
);
</script>

<template>
  <div ref="box" class="log" role="log" aria-live="polite">
    <div v-if="!entries.length" class="log-line log-placeholder">{{ placeholder }}</div>
    <div
      v-for="(entry, index) in entries"
      :key="entry.id || `${index}-${entry.message}`"
      class="log-line"
      :class="entry.level || 'info'"
    >
      <span v-if="showTime && entry.time" class="log-time">{{ entry.time }}</span>{{ entry.message }}
    </div>
  </div>
</template>
