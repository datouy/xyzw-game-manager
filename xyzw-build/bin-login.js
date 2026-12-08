/**
 * bin → Token → 登录验证 → 写入主程序账号
 * 依赖：./xyzw-proto.js（BON 编解码 + 通道解密 + WS 客户端）
 *
 * bin 的定义（从主程序 dist 里反出来的）：
 *   主程序 bin 导入页把 .bin 的 ArrayBuffer 原样 POST 到
 *   https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1
 *   Content-Type: application/octet-stream
 *   服务端返回「加密 + BON」的报文，取出 body 再 BON 解一次，得到登录数据，
 *   再补上 sessId / connId / isRestore 拼成 JSON —— 这个 JSON 字符串就是 WS 用的 token。
 */
import { BON, Agent, decryptAny, normalizeToken, CLIENT_VERSION } from './xyzw-proto.js';

const AUTH_URL = 'https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1';
const DB_NAME = 'xyzw_token_db';

const $ = (id) => document.getElementById(id);
const results = new Map(); // key -> row

/* ---------------- 日志 ---------------- */
function ts() {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}
function log(level, msg, data) {
  const box = $('log');
  const row = document.createElement('div');
  row.className = 'row ' + level;
  const extra = data === undefined ? '' : ' ' + (typeof data === 'string' ? data : safe(data));
  row.innerHTML = `<span class="ts">${ts()}</span><span class="msg">${esc(msg)}${esc(extra)}</span>`;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}
function safe(v) { try { const s = JSON.stringify(v); return s.length > 800 ? s.slice(0, 800) + '…' : s; } catch (_) { return String(v); } }
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ---------------- 结果表 ---------------- */
function upsertRow(key, patch) {
  const cur = results.get(key) || { key, name: key, status: '等待', detail: '' };
  Object.assign(cur, patch);
  results.set(key, cur);
  render();
}
function render() {
  const box = $('results');
  if (!results.size) { box.innerHTML = '<div class="hint">还没有任务</div>'; return; }
  let html = '<table><thead><tr><th>角色</th><th>服务器</th><th>状态</th><th>详情</th><th>Token</th></tr></thead><tbody>';
  for (const r of results.values()) {
    const cls = r.status === '成功' ? 'ok' : r.status === '失败' ? 'err' : 'run';
    html += `<tr>
      <td>${esc(r.name)}</td>
      <td>${esc(r.server || '-')}</td>
      <td><span class="pill ${cls}">${esc(r.status)}</span></td>
      <td class="hint" style="max-width:320px;overflow:hidden;text-overflow:ellipsis">${esc(r.detail || '')}</td>
      <td><button data-copy="${esc(r.token || '')}" ${r.token ? '' : 'disabled'}>复制</button></td>
    </tr>`;
  }
  html += '</tbody></table>';
  box.innerHTML = html;
  box.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); log('ok', 'Token 已复制到剪贴板'); }
      catch (_) { log('warn', '复制失败，请手动选择'); }
    };
  });
}

/* ---------------- 核心：bin → token ---------------- */
export async function binToToken(buf) {
  let res;
  try {
    res = await fetch(AUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buf,
      referrerPolicy: 'no-referrer',
      mode: 'cors',
    });
  } catch (e) {
    throw new Error('请求被浏览器拦截（CORS 或网络不通）。请改用命令行：node bin-tool.mjs 文件.bin');
  }
  if (!res.ok) throw new Error(`接口返回 HTTP ${res.status}`);
  const ab = await res.arrayBuffer();
  if (!ab || ab.byteLength === 0) throw new Error('接口返回空数据');

  let pkt;
  const bytes = new Uint8Array(ab);
  try {
    const plain = await decryptAny(bytes);   // 加密报文
    pkt = BON.decode(plain);
  } catch (_) {
    pkt = BON.decode(bytes);                 // 明文报文兜底
  }
  if (!pkt || typeof pkt !== 'object') throw new Error('返回无法解析为 BON 对象');

  let data = pkt;
  if (pkt.body instanceof Uint8Array && pkt.body.length) {
    data = BON.decode(pkt.body) || {};
  }
  // 服务端错误包：{code:200020, error:"出了点小问题"} 之类，绝不能当 token
  const code = Number(pkt.code || data.code || 0);
  const errMsg = pkt.error || data.error;
  if (errMsg || (code && code !== 0)) {
    throw new Error(`服务端返回错误 code=${code} ${errMsg || ''}（bin 多半失效或抓空了，重新抓一次）`);
  }
  if (!data.roleToken && !data.token) {
    throw new Error('返回里没有 roleToken/token，bin 不对');
  }

  const now = Date.now();
  const sessId = now * 100 + Math.floor(Math.random() * 100);
  const connId = now + Math.floor(Math.random() * 10);
  const token = JSON.stringify({ ...data, sessId, connId, isRestore: 0 });
  return { token, data };
}

/* ---------------- 验证：连 WS 拿角色信息 ---------------- */
export async function verifyToken(token, timeoutMs = 20000) {
  const agent = new Agent(token, { onLog: () => {} });
  try {
    await agent.connect(timeoutMs);
    const r = await agent.send('role_getroleinfo', {
      clientVersion: CLIENT_VERSION, inviteUid: 0,
      platform: 'hortor', platformExt: 'mix', scene: '',
    }, 15000);
    if (r.error) throw new Error('服务端返回错误: ' + r.error);
    const body = r.body || {};
    const role = body.role || body;
    return {
      ok: true,
      name: role.name || role.roleName || body.name || '',
      roleId: role.roleId || role.id || '',
      uid: role.uid || '',
      level: role.level || role.lv || body.level || '',
      server: role.serverName || role.server || '',
      raw: body,
    };
  } finally {
    agent.close();
  }
}

/* ---------------- 写入存储 ---------------- */
export function parseBinName(filename) {
  const m = String(filename).match(/^bin-(.*?)服-([0-2])-([0-9]{6,12})-(.*)\.bin$/i);
  if (m) {
    return {
      server: `${m[1]}服`,
      roleIndex: m[2],
      roleId: m[3],
      roleName: m[4],
      displayName: `${m[1]}_${m[2]}_${m[4]}`,
    };
  }
  const base = String(filename).replace(/\.bin$/i, '');
  return { server: '', roleIndex: '', roleId: '', roleName: base, displayName: base };
}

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

export async function saveAccount({ name, server, token, roleId, binBuffer }) {
  // 1) localStorage：主程序的 Token 列表
  let list = [];
  try { list = JSON.parse(localStorage.getItem('gameTokens') || '[]'); } catch (_) { list = []; }
  if (!Array.isArray(list)) list = [];
  const now = new Date().toISOString();
  const exist = list.findIndex((t) => t && (t.name === name || (roleId && t.id === roleId)));
  const item = {
    id: exist >= 0 ? list[exist].id : 'token_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9),
    name,
    token,
    wsUrl: null,
    server: server || '',
    level: 1,
    profession: '',
    createdAt: exist >= 0 ? (list[exist].createdAt || now) : now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'bin',
  };
  if (exist >= 0) list[exist] = { ...list[exist], ...item };
  else list.push(item);
  localStorage.setItem('gameTokens', JSON.stringify(list));

  // 2) IndexedDB：主程序用来「token 过期自动换新」的 bin 缓存
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['kv', 'gameTokens'], 'readwrite');
      if (binBuffer) tx.objectStore('kv').put({ key: name, value: binBuffer });
      tx.objectStore('gameTokens').put({
        roleId: roleId || item.id,
        roleName: name,
        server: server || '',
        token,
        wsUrl: null,
        createdAt: now,
        isActive: true,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (e) {
    log('warn', 'IndexedDB 写入失败（不影响登录）: ' + e.message);
  }
  return item;
}

/* ---------------- 处理单个 bin ---------------- */
async function handleBin(file) {
  const meta = parseBinName(file.name);
  const key = file.name;
  upsertRow(key, { name: meta.displayName, server: meta.server, status: '转换中', detail: '' });
  log('info', `读取 ${file.name} (${file.size} 字节)`);

  try {
    const buf = await file.arrayBuffer();
    const { token, data } = await binToToken(buf);
    upsertRow(key, { token, status: '验证中', detail: '已换到 Token，正在连服务器…' });
    log('ok', `${file.name} → Token 成功（${token.length} 字符）`);

    let info = null;
    try {
      info = await verifyToken(token);
      log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ' Lv.' + info.level : ''}`);
    } catch (e) {
      log('warn', '连接验证失败（Token 仍已保存）: ' + e.message);
    }

    const name = meta.displayName || (info && info.name) || file.name;
    await saveAccount({
      name,
      server: meta.server || (info && info.server) || '',
      token,
      roleId: meta.roleId,
      binBuffer: buf,
    });

    upsertRow(key, {
      name,
      server: meta.server || (info && info.server) || '',
      status: '成功',
      detail: info ? `登录成功 ${info.name || ''} Lv.${info.level || '-'}` : '已保存（连接未验证）',
    });
    log('ok', `${name} 已写入账号列表`);
  } catch (e) {
    upsertRow(key, { status: '失败', detail: e.message });
    log('error', `${file.name} 失败: ${e.message}`);
  }
}

/* ---------------- 纯 Token 导入 ---------------- */
async function handleToken() {
  const raw = $('tokenInput').value.trim();
  if (!raw) { log('warn', '请先粘贴 Token'); return; }
  const token = normalizeToken(raw);
  if (!token || token.length < 10) { log('error', 'Token 看起来不合法'); return; }
  const name = $('tokenName').value.trim() || ('Token_' + new Date().toLocaleString('zh-CN').replace(/[/:\s]/g, ''));
  const server = $('tokenServer').value.trim();
  const key = 'token:' + name;
  upsertRow(key, { name, server, status: '验证中', detail: '正在连服务器…' });
  let info = null;
  try {
    info = await verifyToken(token);
    log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ' Lv.' + info.level : ''}`);
  } catch (e) {
    log('warn', '连接验证失败: ' + e.message);
  }
  try {
    await saveAccount({ name, server: server || (info && info.server) || '', token, roleId: '', binBuffer: null });
    upsertRow(key, {
      token,
      status: info ? '成功' : '已保存',
      detail: info ? `登录成功 ${info.name || ''} Lv.${info.level || '-'}` : '已保存（未验证）',
    });
    log('ok', `${name} 已写入账号列表`);
  } catch (e) {
    upsertRow(key, { status: '失败', detail: e.message });
    log('error', '保存失败: ' + e.message);
  }
}

/* ---------------- 环境自检 ---------------- */
async function checkEnv() {
  const badge = $('envBadge');
  const http = location.protocol === 'http:' || location.protocol === 'https:';
  const hasIdb = typeof indexedDB !== 'undefined';
  if (!http) {
    badge.textContent = '⚠ 请用 http:// 打开（file:// 存不进账号）';
    badge.style.color = '#ffcc55';
    return;
  }
  badge.textContent = `同源 ${location.origin} · IndexedDB ${hasIdb ? '可用' : '不可用'}`;
  // 探测 authuser 是否允许跨域（只发预检，不带任何账号数据）
  try {
    const r = await fetch(AUTH_URL, {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    const allow = r.headers.get('access-control-allow-origin');
    if (allow) log('ok', `authuser 允许跨域：${allow}`);
    else log('warn', 'authuser 未返回 CORS 头，浏览器直连可能被拦；可用 node bin-tool.mjs 兜底');
  } catch (_) {
    log('warn', 'CORS 预检失败，浏览器直连可能被拦；可用 node bin-tool.mjs 兜底');
  }
}

/* ---------------- 绑定 ---------------- */
function bind() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.remove('on'));
      t.classList.add('on');
      $('pane-bin').style.display = t.dataset.tab === 'bin' ? '' : 'none';
      $('pane-token').style.display = t.dataset.tab === 'token' ? '' : 'none';
    };
  });

  const drop = $('drop');
  const fileInput = $('file');
  drop.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const files = Array.from(fileInput.files || []);
    for (const f of files) await handleBin(f);
    fileInput.value = '';
  };
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', async (e) => {
    const files = Array.from(e.dataTransfer.files || []);
    for (const f of files) await handleBin(f);
  });

  $('btnTokenSave').onclick = handleToken;
  $('btnOpenApp').onclick = () => { location.href = '/'; };
  $('btnReload').onclick = () => {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('gameTokens') || '[]'); } catch (_) {}
    results.clear();
    (Array.isArray(list) ? list : []).forEach((t, i) => {
      results.set('saved:' + i, {
        key: 'saved:' + i, name: t.name || '未命名', server: t.server || '',
        status: '已保存', detail: (t.token || '').slice(0, 24) + '…', token: t.token || '',
      });
    });
    render();
    log('info', `已保存账号 ${results.size} 个`);
  };
}

/* ---------------- 启动 ---------------- */
checkEnv();
bind();
render();
log('info', '选择或拖入 bin 文件即可自动换 Token、验证登录并写入账号列表');

// 支持 ?bin=/路径/文件.bin 或 ?token=/路径/tokens.json 自动导入
(async () => {
  const params = new URLSearchParams(location.search);
  const binUrl = params.get('bin');
  const tokenUrl = params.get('token');

  if (tokenUrl) {
    log('info', '检测到 ?token= 参数，自动导入: ' + tokenUrl);
    try {
      const res = await fetch(tokenUrl);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const raw = await res.json();
      const list = Array.isArray(raw) ? raw : [raw];
      for (const it of list) {
        const token = typeof it === 'string' ? normalizeToken(it) : (it.token || normalizeToken(it));
        if (!token) continue;
        const name = it.name || '导入账号';
        const key = 'token:' + name;
        upsertRow(key, { name, server: it.server || '', status: '验证中', detail: '正在连服务器…' });
        let info = null;
        try {
          info = await verifyToken(token);
          log('ok', `登录成功：${info.name || '(无昵称)'}${info.level ? ' Lv.' + info.level : ''}`);
        } catch (e) {
          log('warn', '连接验证失败: ' + e.message);
        }
        await saveAccount({
          name,
          server: it.server || (info && info.server) || '',
          token,
          roleId: it.roleId || '',
          binBuffer: null,
        });
        upsertRow(key, {
          token,
          status: info ? '成功' : '已保存',
          detail: info ? `登录成功 ${info.name || ''} Lv.${info.level || '-'}` : '已保存（未验证）',
        });
        log('ok', `${name} 已写入账号列表`);
        // 回执：让本地服务日志能看到「确实存进去了」
        try { fetch('/_bins/saved?name=' + encodeURIComponent(name) + '&lv=' + encodeURIComponent(info && info.level || ''), { cache: 'no-store' }); } catch (_) {}
      }
    } catch (e) {
      log('error', '自动导入失败: ' + e.message);
    }
    return;
  }

  if (!binUrl) return;
  log('info', '检测到 ?bin= 参数，自动导入：' + binUrl);
  try {
    const res = await fetch(binUrl);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    if (!buf.byteLength) throw new Error('bin 文件是 0 字节（抓包抓空了）');
    const name = decodeURIComponent((binUrl.split('/').pop() || 'captured.bin'));
    await handleBin({ name, size: buf.byteLength, arrayBuffer: async () => buf });
  } catch (e) {
    log('error', '自动导入失败: ' + e.message);
  }
})();
