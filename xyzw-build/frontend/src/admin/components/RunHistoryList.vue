<script setup>
import { computed } from 'vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
  limit: { type: Number, default: 6 },
  compact: { type: Boolean, default: false },
});

const rows = computed(() => props.items.slice(0, props.limit));

function tone(row) {
  if (row.failedCount > 0 && row.successCount === 0 && row.partialCount === 0) return 'err';
  if (row.failedCount > 0 || row.partialCount > 0) return 'warn';
  return 'ok';
}

function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function formatWhen(timestamp) {
  const time = Number(timestamp || 0);
  if (!time) return '时间未知';
  const now = new Date();
  const date = new Date(time);
  const sameDay = now.toDateString() === date.toDateString();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `今天 ${clock}`;
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`;
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function resultSummary(row) {
  if (row.failedCount && !row.successCount && !row.partialCount) return `${row.failedCount} 个失败`;
  const parts = [`${row.successCount} 个成功`];
  if (row.partialCount) parts.push(`${row.partialCount} 个部分完成`);
  if (row.failedCount) parts.push(`${row.failedCount} 个失败`);
  return parts.join(' · ');
}
</script>

<template>
  <div class="run-history-component" :class="{ compact }">
    <div v-if="!rows.length" class="empty">还没有执行记录。完成一次任务后，会在这里留下结果。</div>
    <div v-else class="run-history-list">
      <article v-for="row in rows" :key="row.id" class="run-history-item">
        <span class="run-history-dot" :class="tone(row)" aria-hidden="true"></span>
        <div class="run-history-copy">
          <strong>{{ row.title }}</strong>
          <span>{{ row.accountCount }} 个角色 · {{ row.taskCount }} 项任务 · 用时 {{ formatDuration(row.durationMs) }}</span>
        </div>
        <div class="run-history-result">
          <strong :class="tone(row)">{{ resultSummary(row) }}</strong>
          <time>{{ formatWhen(row.finishedAt) }}</time>
        </div>
        <details v-if="!compact && row.items.length" class="run-history-details">
          <summary>查看角色明细</summary>
          <div class="run-history-account-list">
            <div v-for="(item, index) in row.items" :key="`${row.id}-${index}`">
              <span>{{ item.name }}</span>
              <span class="pill" :class="{ ok: item.status === '成功', err: item.status === '失败', warn: item.status === '部分完成' || item.status === '已停止' }">{{ item.status }}</span>
              <p>{{ item.detail || '无补充说明' }}</p>
            </div>
          </div>
        </details>
      </article>
    </div>
  </div>
</template>
