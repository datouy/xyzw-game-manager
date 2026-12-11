<script setup>
import { onMounted, ref } from 'vue';
import { normalizeToken } from '../../../xyzw-proto.js';
import PageHeader from '../components/PageHeader.vue';
import LogPanel from '../components/LogPanel.vue';
import { nowTime } from '../lib/api.js';
import { AUTH_URL, binToToken, parseBinName, verifyToken } from '../lib/binTool.js';
import {
  getCredentialStatus,
  hydrateCredentials,
  readTokens,
  refreshAccountTokenFromBin,
  saveImportedAccount,
} from '../lib/tokens.js';
import { STANDALONE_MOBILE, pageHref } from '../lib/buildMode.js';

const links = STANDALONE_MOBILE
  ? [{ href: `${pageHref('/console.html')}#/admin/dashboard`, label: '← 返回控制台' }]
  : [
      { href: '/admin/dashboard', label: '← 返回控制台' },
      { href: '/xyzw-batch.html', label: '批量工具 →' },
      { href: '/clean-tokens.html', label: 'Token 清理' },
    ];

const activeTab = ref('bin');
const dragging = ref(false);
const fileInput = ref(null);
const tokenInput = ref('');
const tokenName = ref('');
const tokenServer = ref('');
const rows = ref([]);
const logs = ref([]);
const envBadge = ref('检测中…');
const envTone = ref('');
const batchBusy = ref(false);
const batchProgress = ref('');
const regeneratingAll = ref(false);
let logId = 0;

function log(level, message, data) {
  let extra = '';
  if (data !== undefined) {
    if (typeof data === 'string') {
      extra = ` ${data}`;
    } else {
      try {
        const serialized = JSON.stringify(data);
        extra = ` ${serialized.length > 800 ? `${serialized.slice(0, 800)}…` : serialized}`;
      } catch {
        extra = ` ${String(data)}`;
      }
    }
  }
  logs.value.push({ id: `log-${++logId}`, time: nowTime(true), level, message: `${message}${extra}` });
}

function upsertRow(key, patch) {
  const index = rows.value.findIndex((row) => row.key === key);
  if (index >= 0) {
    rows.value[index] = { ...rows.value[index], ...patch };
    return;
  }
  rows.value.push({
    key,
    name: key,
    server: '',
    status: '等待',
    detail: '',
    token: '',
    ...patch,
  });
}

function pillClass(status) {
  if (status === '成功' || status === '已保存') return 'ok';
  if (status === '失败') return 'err';
  return 'run';
}

async function copyToken(row) {
  if (!row.token) return;
  try {
    await navigator.clipboard.writeText(row.token);
    log('ok', 'Token 已复制到剪贴板');
  } catch {
    log('warn', '复制失败，请手动选择');
  }
}

async function processBinBuffer({ filename, size, arrayBuffer }) {
  const meta = parseBinName(filename);
  const key = filename;
  upsertRow(key, { name: meta.displayName, server: meta.server, status: '转换中', detail: '' });
  log('info', `读取 ${filename} (${size} 字节)`);

  try {
    const buffer = await arrayBuffer();
    const converted = await binToToken(buffer);
    upsertRow(key, {
      token: converted.token,
      status: '验证中',
      detail: '已换到 Token，正在连服务器…',
    });
    log('ok', `${filename} → Token 成功（${converted.token.length} 字符）`);

    let info = null;
    try {
      info = await verifyToken(converted.token);
      log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ` Lv.${info.level}` : ''}`);
    } catch (error) {
      log('warn', `连接验证失败（Token 仍已保存）: ${error.message}`);
    }

    const name = info?.name || meta.displayName || filename;
    const server = meta.server || info?.server || '';
    await saveImportedAccount({
      name,
      server,
      token: converted.token,
      roleId: meta.roleId || info?.roleId || '',
      binBuffer: buffer,
      onWarning: (message) => log('warn', message),
    });
    upsertRow(key, {
      name,
      server,
      status: '成功',
      detail: info
        ? `登录成功 ${info.name || ''} Lv.${info.level || '-'} · 自动续签已启用`
        : '已保存（连接未验证）· 自动续签已启用',
    });
    log('ok', `${name} 已写入账号列表，bin 已缓存；Token 过期后会自动续签`);
    return true;
  } catch (error) {
    upsertRow(key, { status: '失败', detail: error.message });
    log('error', `${filename} 失败: ${error.message}`);
    return false;
  }
}

async function handleFiles(files) {
  const list = Array.from(files || []);
  if (!list.length || batchBusy.value) return;
  batchBusy.value = true;
  let succeeded = 0;
  let failed = 0;
  try {
    log('info', `批量导入开始：共 ${list.length} 个 bin 文件`);
    for (const [index, file] of list.entries()) {
      batchProgress.value = `${index + 1}/${list.length} · ${file.name}`;
      const ok = await processBinBuffer({
        filename: file.name,
        size: file.size,
        arrayBuffer: () => file.arrayBuffer(),
      });
      if (ok) succeeded += 1;
      else failed += 1;
    }
    log(failed ? 'warn' : 'ok', `批量导入完成：成功 ${succeeded}，失败 ${failed}`);
  } finally {
    batchBusy.value = false;
    batchProgress.value = '';
  }
}

function chooseFiles() {
  fileInput.value?.click();
}

async function onFileChange(event) {
  const input = event.target;
  await handleFiles(Array.from(input.files || []));
  input.value = '';
}

function onDragOver() {
  dragging.value = true;
}

function onDragLeave() {
  dragging.value = false;
}

async function onDrop(event) {
  dragging.value = false;
  await handleFiles(Array.from(event.dataTransfer?.files || []));
}

async function handleToken() {
  const raw = tokenInput.value.trim();
  if (!raw) {
    log('warn', '请先粘贴 Token');
    return;
  }
  const token = normalizeToken(raw);
  if (!token || token.length < 10) {
    log('error', 'Token 看起来不合法');
    return;
  }

  const name = tokenName.value.trim() || `Token_${new Date().toLocaleString('zh-CN').replace(/[/:\s]/g, '')}`;
  const server = tokenServer.value.trim();
  const key = `token:${name}`;
  upsertRow(key, { name, server, status: '验证中', detail: '正在连服务器…' });

  let info = null;
  try {
    info = await verifyToken(token);
    log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ` Lv.${info.level}` : ''}`);
  } catch (error) {
    log('warn', `连接验证失败: ${error.message}`);
  }

  try {
    await saveImportedAccount({
      name,
      server: server || info?.server || '',
      token,
      roleId: info?.roleId || '',
      binBuffer: null,
      onWarning: (message) => log('warn', message),
    });
    upsertRow(key, {
      token,
      status: info ? '成功' : '已保存',
      detail: info
        ? `登录成功 ${info.name || ''} Lv.${info.level || '-'} · 未缓存 bin`
        : '已保存（未验证）· 未缓存 bin',
    });
    log('ok', `${name} 已写入账号列表；纯 Token 模式无法自动续签，建议改用 bin 导入`);
  } catch (error) {
    upsertRow(key, { status: '失败', detail: error.message });
    log('error', `保存失败: ${error.message}`);
  }
}

async function regenerateAllTokens() {
  if (regeneratingAll.value) return;
  const accounts = readTokens().filter((account) => account?.token);
  if (!accounts.length) {
    log('warn', '没有可重新生成的账号');
    return;
  }
  regeneratingAll.value = true;
  let succeeded = 0;
  let failed = 0;
  log('info', `开始为 ${accounts.length} 个账号重新生成 Token`);
  try {
    for (const [index, account] of accounts.entries()) {
      const key = `regen:${account.roleId || account.id || account.name}`;
      upsertRow(key, {
        name: account.name || '未命名角色',
        server: account.server || '',
        status: '续签中',
        detail: `${index + 1}/${accounts.length} · 正在使用本地 bin 换 Token`,
      });
      try {
        const refreshed = await refreshAccountTokenFromBin(account, { forceRefresh: true, manual: true });
        succeeded += 1;
        upsertRow(key, {
          name: refreshed.account.name || account.name || '未命名角色',
          server: refreshed.account.server || account.server || '',
          status: '成功',
          detail: 'Token 已重新生成并验证通过',
          token: refreshed.token,
        });
        log('ok', `${refreshed.account.name || account.name || '账号'}：Token 已重新生成`);
      } catch (error) {
        failed += 1;
        upsertRow(key, { status: '失败', detail: error.message });
        log('err', `${account.name || '账号'}：重新生成失败: ${error.message}`);
      }
    }
  } finally {
    regeneratingAll.value = false;
    log(failed ? 'warn' : 'ok', `全部重新生成完成：成功 ${succeeded}，失败 ${failed}`);
  }
}

async function checkEnvironment() {
  const credential = getCredentialStatus();
  const secure = credential.secure === true;
  const storageLabel = credential.kind === 'android-keystore'
    ? 'Android Keystore'
    : credential.kind === 'windows-dpapi'
      ? 'Windows DPAPI'
      : '仅本次运行内存';
  if (STANDALONE_MOBILE) {
    envBadge.value = `Android 离线导入 · ${storageLabel}`;
    envTone.value = secure ? 'ok' : 'warn';
    return;
  }
  const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
  if (!isHttp) {
    envBadge.value = '⚠ 请用 http:// 打开（file:// 存不进账号）';
    envTone.value = 'warn';
    return;
  }

  envBadge.value = `同源 ${location.origin} · ${storageLabel}`;
  envTone.value = secure ? 'ok' : 'warn';
  try {
    const response = await fetch(AUTH_URL, {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    const allow = response.headers.get('access-control-allow-origin');
    if (allow) log('ok', `authuser 允许跨域：${allow}`);
    else log('warn', 'authuser 未返回 CORS 头，浏览器直连可能被拦；可用 node bin-tool.mjs 兜底');
  } catch {
    log('warn', 'CORS 预检失败，浏览器直连可能被拦；可用 node bin-tool.mjs 兜底');
  }
}

function reloadSaved() {
  const list = readTokens();
  rows.value = list.map((token, index) => ({
    key: `saved:${index}`,
    name: token.name || '未命名',
    server: token.server || '',
    status: '已保存',
    detail: token.binKey ? '已保存 · 自动续签已启用' : '已保存 · 未缓存续签 bin',
    token: token.token || '',
  }));
  log('info', `已保存账号 ${rows.value.length} 个`);
}

function queryImportUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('导入地址为空');
  let target;
  try {
    target = new URL(raw, location.href);
  } catch (_) {
    throw new Error('导入地址不是有效 URL');
  }
  if (target.origin !== location.origin) {
    throw new Error('只允许导入当前本机页面同源地址，已拒绝跨域地址');
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new Error('只允许通过 HTTP(S) 导入本机文件');
  }
  return target.href;
}

function queryImportLabel(value) {
  try {
    const target = new URL(value, location.href);
    return `${target.origin}${target.pathname}`;
  } catch (_) {
    return '本机地址';
  }
}

async function importTokenUrl(tokenUrl) {
  log('info', `检测到 ?token= 参数，自动导入：${queryImportLabel(tokenUrl)}`);
  try {
    const response = await fetch(queryImportUrl(tokenUrl));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const raw = await response.json();
    const list = Array.isArray(raw) ? raw : [raw];
    for (const item of list) {
      const token = typeof item === 'string' ? normalizeToken(item) : item.token || normalizeToken(item);
      if (!token) continue;
      const name = item.name || '导入账号';
      const key = `token:${name}`;
      upsertRow(key, { name, server: item.server || '', status: '验证中', detail: '正在连服务器…' });
      let info = null;
      try {
        info = await verifyToken(token);
        log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ` Lv.${info.level}` : ''}`);
      } catch (error) {
        log('warn', `连接验证失败: ${error.message}`);
      }
      await saveImportedAccount({
        name,
        server: item.server || info?.server || '',
        token,
        roleId: info?.roleId || item.roleId || '',
        binBuffer: null,
        onWarning: (message) => log('warn', message),
      });
      upsertRow(key, {
        token,
        status: info ? '成功' : '已保存',
        detail: info
          ? `登录成功 ${info.name || ''} Lv.${info.level || '-'} · 未缓存 bin`
          : '已保存（未验证）· 未缓存 bin',
      });
      log('ok', `${name} 已写入账号列表`);
      try {
        fetch(`/_bins/saved?name=${encodeURIComponent(name)}&lv=${encodeURIComponent(info?.level || '')}`, {
          cache: 'no-store',
        });
      } catch {
        // Receipt logging is best effort.
      }
    }
  } catch (error) {
    log('error', `自动导入失败: ${error.message}`);
  }
}

async function importBinUrl(binUrl) {
  log('info', `检测到 ?bin= 参数，自动导入：${queryImportLabel(binUrl)}`);
  try {
    const response = await fetch(queryImportUrl(binUrl));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength) throw new Error('bin 文件是 0 字节（抓包抓空了）');
    const filename = decodeURIComponent(binUrl.split('/').pop() || 'captured.bin');
    await processBinBuffer({ filename, size: buffer.byteLength, arrayBuffer: async () => buffer });
  } catch (error) {
    log('error', `自动导入失败: ${error.message}`);
  }
}

async function runQueryImport() {
  const params = new URLSearchParams(location.search);
  const tokenUrl = params.get('token');
  if (tokenUrl) {
    await importTokenUrl(tokenUrl);
    return;
  }
  const binUrl = params.get('bin');
  if (binUrl) await importBinUrl(binUrl);
}

onMounted(() => {
  checkEnvironment();
  log('info', '选择或拖入 bin 文件即可自动换 Token、验证登录并写入账号列表');
  hydrateCredentials()
    .catch((error) => log('err', `读取安全凭证仓库失败：${error.message}`))
    .then(() => {
      checkEnvironment();
      return runQueryImport();
    });
});
</script>

<template>
  <main class="page">
    <PageHeader
      title="bin → Token → 登录账号"
      subtitle="把 bin 文件换成 Token，验证连接成功并写入主程序账号列表"
      :links="links"
      :badge="envBadge"
      :badge-tone="envTone"
    />

    <section class="card">
      <div class="tabs" role="tablist" aria-label="导入方式">
        <button
          class="tab-button"
          :class="{ active: activeTab === 'bin' }"
          role="tab"
          :aria-selected="activeTab === 'bin'"
          @click="activeTab = 'bin'"
        >
          ① 我有 bin 文件
        </button>
        <button
          class="tab-button"
          :class="{ active: activeTab === 'token' }"
          role="tab"
          :aria-selected="activeTab === 'token'"
          @click="activeTab = 'token'"
        >
          ② 我只有 Token
        </button>
      </div>

      <div v-if="activeTab === 'bin'" role="tabpanel">
        <input
          ref="fileInput"
          class="invisible-input"
          type="file"
          multiple
          hidden
          accept=".bin,application/octet-stream"
          @change="onFileChange"
        />
        <button
          type="button"
          class="dropzone"
          :class="{ dragging }"
          :disabled="batchBusy"
          @click="chooseFiles"
          @dragenter.prevent="onDragOver"
          @dragover.prevent="onDragOver"
          @dragleave.prevent="onDragLeave"
          @drop.prevent="onDrop"
        >
          <span class="dropzone-title">{{ batchBusy ? batchProgress : '把 bin 文件拖到这里，或点击多选' }}</span>
          {{ STANDALONE_MOBILE ? 'Android 文件选择器支持多选，可一次导入多个 bin；' : '支持一次选择多个 bin；' }}文件名格式
          <span class="dropzone-code">bin-&lt;服名&gt;服-&lt;0|1|2&gt;-&lt;roleId&gt;-&lt;角色名&gt;.bin</span><br />
          文件名不规范也能用，稍后可手动改角色名
        </button>
        <div v-if="STANDALONE_MOBILE" class="hint mt8">
          没有 bin？请先在电脑上打开 GitHub 网页端或 EXE，使用“微信登录自动抓号”生成并下载 bin，
          再传回手机导入；也可以直接在“我只有 Token”里粘贴 Token。
        </div>
        <div v-else class="hint mt8">
          没有 bin？bin 就是游戏客户端登录时发给 <code>POST /login/authuser</code> 的原始请求体。
          推荐直接使用“微信登录自动抓号”，工具会自动生成并保存在本机。
        </div>
      </div>

      <div v-else role="tabpanel">
        <label class="field mb12">
          <span class="field-label">粘贴 Token（JSON / base64 / 纯字符串都行）</span>
          <textarea v-model="tokenInput" placeholder='例如 {&quot;token&quot;:&quot;...&quot;} 或直接粘贴一长串 token'></textarea>
        </label>
        <div class="form-grid">
          <label class="field">
            <span class="field-label">角色名（可留空自动生成）</span>
            <input v-model="tokenName" type="text" placeholder="例如 主号" />
          </label>
          <label class="field">
            <span class="field-label">服务器（可留空）</span>
            <input v-model="tokenServer" type="text" placeholder="例如 101服" />
          </label>
          <button class="primary" @click="handleToken">验证并保存</button>
        </div>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>处理结果</h2>
      <div v-if="!rows.length" class="hint">还没有任务</div>
      <div v-else class="table-scroll">
        <table>
          <thead><tr><th>角色</th><th>服务器</th><th>状态</th><th>详情</th><th>Token</th></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.key">
              <td>{{ row.name }}</td>
              <td>{{ row.server || '-' }}</td>
              <td><span class="pill" :class="pillClass(row.status)">{{ row.status }}</span></td>
              <td class="hint" style="max-width: 320px">{{ row.detail || '' }}</td>
              <td><button class="small" :disabled="!row.token" @click="copyToken(row)">复制</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="button-row mt12 no-margin">
        <button :disabled="regeneratingAll || !rows.length" @click="regenerateAllTokens">
          {{ regeneratingAll ? '正在全部重新生成…' : '全部一键重新生成 Token' }}
        </button>
        <a class="nav-link" :href="`${pageHref('/console.html')}#/admin/dashboard`">打开 Token 管理 →</a>
        <button @click="reloadSaved">重新读取已保存账号</button>
      </div>
    </section>

    <section class="card">
      <h2 class="card-heading"><span class="dot"></span>日志</h2>
      <LogPanel :entries="logs" :show-time="true" />
    </section>
  </main>
</template>
