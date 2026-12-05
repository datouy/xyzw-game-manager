<script setup>
import { computed, ref } from 'vue';
import { Agent, CLIENT_VERSION, normalizeToken } from '../../../../xyzw-proto.js';
import { useAccounts } from '../composables/useAccounts.js';

const { accounts, selected, selectedAccount, select } = useAccounts();
const command = ref('role_getroleinfo');
const body = ref(JSON.stringify({ clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '' }, null, 2));
const response = ref('');
const logs = ref([]);
const busy = ref(false);
let agent = null;

const account = computed(() => selectedAccount.value);

function addLog(message, type = 'info') {
  logs.value.unshift({ message: `${new Date().toLocaleTimeString('zh-CN', { hour12: false })}  ${message}`, type });
}

async function connect() {
  if (agent) return agent;
  if (!account.value) throw new Error('没有可连接的角色');
  const instance = new Agent(normalizeToken(account.value.token), { onLog: (message) => addLog(message) });
  addLog('正在连接游戏服务器…');
  await instance.connect(20000);
  agent = instance;
  addLog('连接成功', 'ok');
  return agent;
}

async function send() {
  busy.value = true;
  response.value = '';
  try {
    const instance = await connect();
    let payload = {};
    try { payload = JSON.parse(body.value || '{}'); }
    catch { throw new Error('请求参数不是有效 JSON'); }
    addLog(`发送 ${command.value}`);
    const result = await instance.send(command.value.trim(), payload, 20000);
    response.value = JSON.stringify(result, null, 2);
    addLog(`收到响应 code=${result.code ?? 0}`, result.code === 0 || result.code == null ? 'ok' : 'warn');
  } catch (error) {
    response.value = String(error.message || error);
    addLog(error.message, 'err');
  } finally {
    busy.value = false;
  }
}

function disconnect() {
  if (agent) agent.close();
  agent = null;
  addLog('连接已关闭');
}
</script>

<template>
  <div class="page-stack">
    <div class="page-heading">
      <div>
        <div class="page-kicker">WebSocket</div>
        <h1 class="page-title">消息测试</h1>
        <p class="page-desc">连接指定角色并发送游戏命令。适合调试接口和检查服务器响应。</p>
      </div>
      <button class="btn" @click="disconnect">断开连接</button>
    </div>

    <section class="surface card">
      <div class="form-grid">
        <div class="field">
          <label>测试角色</label>
          <select class="select" :value="selected" @change="select(accounts.find((item) => (item.id || item.name) === $event.target.value))">
            <option v-for="item in accounts" :key="item.id || item.name" :value="item.id || item.name">{{ item.name }} · {{ item.server || '未知服' }}</option>
          </select>
        </div>
        <div class="field"><label>命令</label><input v-model="command" class="input" placeholder="role_getroleinfo" /></div>
        <button class="btn primary" :disabled="busy || !account" @click="send">{{ busy ? '发送中…' : '连接并发送' }}</button>
      </div>
      <div class="field" style="margin-top: 10px"><label>请求参数 JSON</label><textarea v-model="body" class="textarea"></textarea></div>
    </section>

    <section class="split-grid">
      <div class="surface card">
        <div class="section-head"><h2 class="section-title">服务器响应</h2><button class="btn small" @click="response = ''">清空</button></div>
        <pre class="textarea" style="height: 280px; white-space: pre-wrap; overflow: auto">{{ response || '还没有响应' }}</pre>
      </div>
      <div class="surface card">
        <div class="section-head"><h2 class="section-title">连接日志</h2><button class="btn small" @click="logs = []">清空</button></div>
        <div class="log" style="height: 280px"><div v-if="!logs.length" class="muted">等待连接…</div><div v-for="(item, index) in logs" :key="index" class="log-line" :class="item.type">{{ item.message }}</div></div>
      </div>
    </section>
  </div>
</template>
