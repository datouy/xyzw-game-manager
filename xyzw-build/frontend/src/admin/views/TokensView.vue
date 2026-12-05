<script setup>
import { reactive, ref } from 'vue';
import { normalizeToken } from '../../../../xyzw-proto.js';
import { useAccounts } from '../composables/useAccounts.js';
import { testAccount } from '../lib/game.js';

const { accounts, selected, refresh, select, add, remove } = useAccounts();
const showForm = ref(false);
const name = ref('');
const server = ref('');
const tokenInput = ref('');
const busy = ref(false);
const message = ref('');
const status = reactive({});

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

async function addToken() {
  const token = normalizeToken(tokenInput.value.trim());
  if (!token || token.length < 10) {
    message.value = 'Token 格式不正确';
    return;
  }
  busy.value = true;
  message.value = '正在验证 Token…';
  const record = add({
    name: name.value.trim() || `Token_${new Date().toLocaleString('zh-CN').replace(/[/:\s]/g, '')}`,
    server: server.value.trim(),
    token,
    importMethod: 'manual',
  });
  try {
    const role = await testAccount(record);
    record.name = role.name || record.name;
    record.server = role.serverName || role.server || record.server;
    record.level = role.level || record.level;
    add(record);
    status[record.id] = { state: 'ok', text: '连接正常' };
    message.value = 'Token 已验证并保存';
    tokenInput.value = '';
    name.value = '';
    server.value = '';
  } catch (error) {
    status[record.id] = { state: 'err', text: error.message };
    message.value = 'Token 已保存，但连接验证失败';
  } finally {
    busy.value = false;
  }
}

async function check(account) {
  status[account.id] = { state: 'warn', text: '连接中…' };
  try {
    const role = await testAccount(account);
    status[account.id] = { state: 'ok', text: `连接正常 · ${role.name || account.name}` };
  } catch (error) {
    status[account.id] = { state: 'err', text: error.message };
  }
}

function removeAccount(account) {
  if (!window.confirm(`删除角色“${account.name}”？`)) return;
  remove(account);
}
</script>

<template>
  <div class="page-stack">
    <div class="page-heading">
      <div>
        <div class="page-kicker">Tokens</div>
        <h1 class="page-title">游戏 Token 管理</h1>
        <p class="page-desc">管理所有角色登录凭证、验证连接状态，或者通过抓号和 bin 文件导入新角色。</p>
      </div>
      <div class="button-row">
        <RouterLink class="btn" to="/capture.html">抓取角色</RouterLink>
        <RouterLink class="btn" to="/bin-login.html">导入 bin</RouterLink>
        <button class="btn primary" type="button" @click="showForm = !showForm">添加 Token</button>
      </div>
    </div>

    <section v-if="showForm" class="surface card">
      <div class="section-head"><h2 class="section-title">添加 Token</h2><span class="muted">支持 JSON、base64 或纯字符串</span></div>
      <div class="form-grid">
        <div class="field"><label>角色名称</label><input v-model="name" class="input" placeholder="例如：主号 / 盐场号" /></div>
        <div class="field"><label>服务器（可选）</label><input v-model="server" class="input" placeholder="例如：5717服" /></div>
        <button class="btn primary" type="button" :disabled="busy" @click="addToken">{{ busy ? '验证中…' : '验证并保存' }}</button>
      </div>
      <div class="field" style="margin-top: 10px"><label>Token</label><textarea v-model="tokenInput" class="textarea" placeholder="粘贴 Token…"></textarea></div>
      <div v-if="message" class="hint" style="margin-top: 8px">{{ message }}</div>
    </section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">我的角色（{{ accounts.length }}）</h2><button class="btn small" @click="refresh">刷新</button></div>
      <div v-if="accounts.length" class="table-wrap">
        <table class="data-table">
          <thead><tr><th>角色</th><th>服务器</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="account in accounts" :key="account.id || account.name" @click="select(account)">
              <td><strong>{{ account.name || '未命名角色' }}</strong><div class="muted">{{ account.id }}</div></td>
              <td>{{ account.server || '—' }}</td>
              <td>
                <span v-if="status[account.id]" class="pill" :class="status[account.id].state">{{ status[account.id].text }}</span>
                <span v-else class="pill">{{ selected === (account.id || account.name) ? '当前选中' : '未测试' }}</span>
              </td>
              <td>{{ formatDate(account.createdAt) }}</td>
              <td>
                <div class="button-row">
                  <button class="btn small" @click.stop="check(account)">测试连接</button>
                  <button class="btn small danger" @click.stop="removeAccount(account)">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty">还没有角色。可以点击“抓取角色”“导入 bin”或直接添加 Token。</div>
    </section>

    <section class="surface card">
      <div class="section-head"><h2 class="section-title">维护工具</h2></div>
      <div class="button-row">
        <RouterLink class="btn" to="/clean-tokens.html">清理失效 Token</RouterLink>
        <RouterLink class="btn" to="/xyzw-batch.html">批量盐罐续期</RouterLink>
      </div>
    </section>
  </div>
</template>
