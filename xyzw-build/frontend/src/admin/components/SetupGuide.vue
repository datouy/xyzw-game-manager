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
      <span class="guide-mark">{{ ready ? '✓' : '微' }}</span>
      <div class="guide-copy">
        <div class="guide-title">{{ ready ? '微信账号已就绪' : captureRunning ? '正在等待微信登录' : '微信登录，自动生成账号' }}</div>
        <div class="guide-summary">
          {{ ready
            ? `${accountCount} 个角色 · 安全证书已安装 · ${captureRunning ? '正在抓号' : '网络代理已关闭'}`
            : '无需寻找 bin 文件，在自动抓号页一次完成登录、Token 生成和本机保存' }}
        </div>
      </div>
      <button class="btn small" type="button" @click="open = !open">{{ open ? '收起步骤' : '查看步骤' }}</button>
    </div>
    <div v-if="open" class="guide-body">
      <div class="guide-steps">
        <div class="guide-step" :class="{ ok: certTrusted }">
          <div class="n">第 1 步</div><div class="t">开启自动抓号</div>
          <div class="d">{{ certTrusted ? '本机环境已就绪，点击即可启动' : '首次会自动安装当前 Windows 用户的安全证书' }}</div>
        </div>
        <div class="guide-step" :class="{ ok: capturedCount > 0 }">
          <div class="n">第 2 步</div><div class="t">微信登录游戏</div>
          <div class="d">工具会自动打开微信；退出小游戏后重新进入，或切换一次账号</div>
        </div>
        <div class="guide-step" :class="{ ok: accountCount > 0 && pendingCount === 0 }">
          <div class="n">第 3 步</div><div class="t">自动生成并保存</div>
          <div class="d">bin、Token 与角色验证全部在本机完成，随后恢复系统代理</div>
        </div>
      </div>
      <div class="button-row">
        <a class="btn primary" href="/capture.html">微信登录并自动抓号</a>
        <a class="btn small" href="/bin-login.html">已有 bin 文件？导入</a>
      </div>
      <div class="guide-status" style="margin-top: 10px">
        <strong v-if="captureRunning">已收到 {{ capturedCount }} 个角色。</strong>
        <strong v-else-if="pendingCount">有 {{ pendingCount }} 个角色等待识别。</strong>
        <strong v-else-if="capturedCount > 0 && accountCount === 0">已识别 {{ capturedCount }} 个角色。</strong>
        <strong v-else-if="certTrusted">准备完成。</strong>
        <strong v-else>第一次使用会先安装本机安全证书。</strong>
        普通用户无需理解或手动处理 bin。自动流程会临时使用本机代理，捕获完成后立即恢复。
      </div>
      <details class="guide-manual">
        <summary>高级手动控制</summary>
        <div class="button-row" style="margin-top: 10px">
          <button class="btn" type="button" :disabled="certTrusted" @click="emit('install')">安装安全证书</button>
          <button class="btn" type="button" :disabled="captureRunning" @click="emit('start')">手动开始读取</button>
          <button class="btn" type="button" :disabled="!captureRunning && pendingCount === 0" @click="emit('finish')">完成并识别</button>
          <button v-if="capturedCount > 0 && accountCount === 0" class="btn" type="button" @click="emit('import')">写入账号</button>
        </div>
      </details>
    </div>
  </section>
</template>
