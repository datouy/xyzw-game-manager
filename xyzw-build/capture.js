/**
 * capture.js —— 抓号模式控制台
 * 依赖 serve.mjs 提供的 /api/capture/*
 */
const $ = (id) => document.getElementById(id);
const LS_KEY = 'gameTokens';
const DB_NAME = 'xyzw_token_db';
let lastLog = '';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(pathname, method = 'GET', body) {
  const opt = { method, cache: 'no-store' };
  if (body !== undefined) {
    opt.headers = { 'Content-Type': 'application/json' };
    opt.body = JSON.stringify(body);
  }
  const r = await fetch(pathname, opt);
  return r.json();
}

/* ---------------- 渲染 ---------------- */
function renderStatus(st) {
  const on = st.running;
  $('state').textContent = on ? '抓号中…' : '未开启';
  $('state').className = 'state ' + (on ? 'on' : 'off');
  $('stateHint').textContent = on
    ? `系统代理已指向 127.0.0.1:${st.proxyPort}，去游戏里登录或切号吧`
    : '点「开始抓号」后，会自动把系统代理指向本地 MITM，并监听新的登录请求';
  $('btnStart').disabled = on;
  $('btnStop').disabled = !on;
  $('btnWeChat').disabled = !on;

  const list = st.accounts || [];
  $('accCount').textContent = list.length;
  const tb = $('accBody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="5" class="hint">还没有抓到账号</td></tr>';
  } else {
    tb.innerHTML = list.map((a) => `<tr>
      <td><b>${esc(a.name)}</b></td>
      <td>${esc(a.server || '-')}</td>
      <td><code>${esc(a.roleId || '-')}</code></td>
      <td class="hint">${esc((a.at || '').replace('T', ' ').slice(0, 19))}</td>
      <td>
        <button class="mini pri" data-imp="${esc(a.roleId)}">写入主程序</button>
        <button class="mini danger" data-del="${esc(a.roleId)}">删除</button>
      </td>
    </tr>`).join('');
    tb.querySelectorAll('[data-imp]').forEach((b) => {
      b.onclick = () => importOne(list.find((x) => String(x.roleId) === b.dataset.imp));
    });
    tb.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        await api('/api/capture/delete', 'POST', { roleId: b.dataset.del });
        poll();
      };
    });
  }

  const text = (st.log || []).join('\n');
  if (text !== lastLog) {
    lastLog = text;
    const box = $('log');
    box.textContent = text || '(等待…)';
    box.scrollTop = box.scrollHeight;
  }
}

/* ---------------- 写入主程序 ---------------- */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('gameTokens')) db.createObjectStore('gameTokens', { keyPath: 'roleId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveToApp(acc) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (_) { list = []; }
  if (!Array.isArray(list)) list = [];
  const now = new Date().toISOString();
  const idx = list.findIndex((t) => t && (String(t.id) === String(acc.roleId) || t.name === acc.name));
  const item = {
    id: idx >= 0 ? list[idx].id : 'token_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9),
    name: acc.name,
    token: acc.token,
    wsUrl: null,
    server: acc.server || '',
    level: 1,
    profession: '',
    createdAt: idx >= 0 ? (list[idx].createdAt || now) : now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'capture',
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...item };
  else list.push(item);
  localStorage.setItem(LS_KEY, JSON.stringify(list));

  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction('gameTokens', 'readwrite');
      tx.objectStore('gameTokens').put({
        roleId: acc.roleId || item.id,
        roleName: acc.name,
        server: acc.server || '',
        token: acc.token,
        wsUrl: null,
        createdAt: now,
        isActive: true,
      });
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
  } catch (_) {}
}

async function importOne(acc) {
  if (!acc) return;
  await saveToApp(acc);
  pushMsg(`✅ ${acc.name} 已写入主程序`);
}

async function importAll() {
  const { accounts } = await api('/api/capture/accounts');
  if (!accounts || !accounts.length) { pushMsg('没有可写入的账号'); return; }
  for (const a of accounts) await saveToApp(a);
  pushMsg(`✅ 已写入 ${accounts.length} 个账号，回主程序刷新即可看到`);
}

function pushMsg(msg) {
  const box = $('log');
  box.textContent += `\n[页面] ${msg}`;
  box.scrollTop = box.scrollHeight;
}

/* ---------------- 轮询 ---------------- */
async function poll() {
  try {
    const st = await api('/api/capture/status');
    renderStatus(st);
    const c = await api('/api/capture/commands');
    renderCommands(c.commands || []);
  } catch (e) {
    $('state').textContent = '服务未响应';
    $('state').className = 'state off';
  }
}

let lastCmds = '';
function renderCommands(list) {
  $('cmdCount').textContent = list.length;
  const key = JSON.stringify(list);
  if (key === lastCmds) return;
  lastCmds = key;
  const tb = $('cmdBody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="2" class="hint">还没有抓到命令</td></tr>';
    return;
  }
  tb.innerHTML = list
    .slice()
    .sort((a, b) => b.count - a.count)
    .map((c) => `<tr><td><code>${esc(c.cmd)}</code></td><td>${c.count}</td></tr>`)
    .join('');
}

/* ---------------- 绑定 ---------------- */
$('btnStart').onclick = async () => {
  $('btnStart').disabled = true;
  try {
    await api('/api/capture/start', 'POST');
    pushMsg('抓号模式已开启');
  } catch (e) { pushMsg('开启失败: ' + e.message); }
  poll();
};
$('btnStop').onclick = async () => {
  try { await api('/api/capture/stop', 'POST'); pushMsg('抓号模式已关闭'); } catch (_) {}
  poll();
};
$('btnWeChat').onclick = async () => {
  pushMsg('正在把微信拉到前台…');
  try { await api('/api/capture/launch-wechat', 'POST'); } catch (e) { pushMsg('失败: ' + e.message); }
  poll();
};
$('btnRefresh').onclick = poll;
$('btnImportAll').onclick = importAll;
$('btnClear').onclick = async () => {
  if (!confirm('清空抓号列表？（不影响已写入主程序的账号）')) return;
  await api('/api/capture/clear', 'POST');
  poll();
};

poll();
setInterval(poll, 2000);
