<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
  accountCount: { type: Number, default: 0 },
  certTrusted: { type: Boolean, default: false },
  captureRunning: { type: Boolean, default: false },
  capturedCount: { type: Number, default: 0 },
  pendingCount: { type: Number, default: 0 },
});
const emit = defineEmits(['install', 'start', 'finish', 'import']);

const open = ref(!(props.accountCount > 0 && props.certTrusted));
const ready = computed(() => props.accountCount > 0 && props.certTrusted);
watch(ready, (value, previous) => {
  if (value && !previous) open.value = false;
});
</script>

<template>
  <section class="surface guide">
    <div class="guide-head">
      <span class="guide-mark">{{ ready ? '✓' : captureRunning ? '2' : '1' }}</span>
      <div class="guide-copy">
        <div class="guide-title">{{ ready ? '环境已就绪' : captureRunning ? '正在读取角色' : '第一次使用？从这里开始' }}</div>
        <div class="guide-summary">
          {{ ready
            ? `${accountCount} 个角色 · 安全证书已安装 · ${captureRunning ? '正在抓号' : '网络代理已关闭'}`
            : '按 3 步完成安全证书、角色读取和保存' }}
        </div>
      </div>
      <button class="btn small" type="button" @click="open = !open">{{ open ? '收起步骤' : '查看步骤' }}</button>
    </div>
    <div v-if="open" class="guide-body">
      <div class="guide-steps">
        <div class="guide-step" :class="{ ok: certTrusted }">
          <div class="n">第 1 步</div><div class="t">检查环境</div>
          <div class="d">{{ certTrusted ? '安全证书已安装，本地服务正常' : '需要先安装一次安全证书' }}</div>
        </div>
        <div class="guide-step" :class="{ ok: capturedCount > 0 }">
          <div class="n">第 2 步</div><div class="t">读取角色</div>
          <div class="d">打开游戏，确认一个角色；需要更多角色时点游戏内顶部头像切换</div>
        </div>
        <div class="guide-step" :class="{ ok: accountCount > 0 && pendingCount === 0 }">
          <div class="n">第 3 步</div><div class="t">识别并保存</div>
          <div class="d">停止抓号并关闭游戏，再识别真实角色并写入账号列表</div>
        </div>
      </div>
      <div class="button-row">
        <button class="btn" type="button" :disabled="certTrusted" @click="emit('install')">安装安全证书</button>
        <button class="btn primary" type="button" :disabled="captureRunning" @click="emit('start')">开始读取角色</button>
        <button class="btn" type="button" :disabled="!captureRunning && pendingCount === 0" @click="emit('finish')">完成并识别</button>
        <button v-if="capturedCount > 0 && accountCount === 0" class="btn primary" type="button" @click="emit('import')">写入账号</button>
      </div>
      <div class="guide-status" style="margin-top: 10px">
        <strong v-if="captureRunning">已收到 {{ capturedCount }} 个角色。</strong>
        <strong v-else-if="pendingCount">有 {{ pendingCount }} 个角色等待识别。</strong>
        <strong v-else-if="capturedCount > 0 && accountCount === 0">已识别 {{ capturedCount }} 个角色。</strong>
        <strong v-else-if="certTrusted">准备完成。</strong>
        <strong v-else>先安装安全证书。</strong>
        {{ captureRunning
          ? '在游戏里切换角色；全部完成后停止并关闭游戏，再点“完成并识别”。'
          : pendingCount
            ? '请先关闭小游戏，再点“完成并识别”。'
            : capturedCount > 0 && accountCount === 0
              ? '目前只写入了抓号结果，点“写入账号”加入主程序。'
            : certTrusted
              ? '抓号超过 5 分钟会自动停止并恢复网络。'
              : '安装只影响当前 Windows 用户，点击后可能弹出系统确认。' }}
      </div>
    </div>
  </section>
</template>
