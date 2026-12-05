/**
 * clean-tokens.js —— 清理主程序账号列表里的垃圾 token
 * 判定：token 是 JSON 但既没有 roleToken、又带 error/code → 抓包错误包，删除
 */
const LS_KEY = 'gameTokens';
const DB_NAME = 'xyzw_token_db';

const $ = (id) => document.getElementById(id);
let list = [];

/* ---------------- 日志 ---------------- */
const ts = () => new Date().toTimeString().slice(0, 8);
function log(level, msg) {
  const box = $('log');
  const d = document.createElement('div');
  d.className = level;
  d.textContent = `[${ts()}] ${msg}`;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------------- 判定 ---------------- */
function classify(token) {
  if (!token) return { real: false, junk: true, reason: '空 token' };
  try {
    const o = JSON.parse(token);
    if (o && typeof o === 'object') {
      if (o.roleToken) return { real: true, junk: false, reason: 'roleToken ✓', roleId: o.roleId };
      if (o.error || o.code !== undefined) {
        return { real: false, junk: true, reason: '错误包' + (o.error ? '：' + o.error : ' code=' + o.code) };
      }
      if (o.token || o.gameToken) return { real: true, junk: false, reason: '含 token 字段' };
      return { real: false, junk: true, reason: '无 roleToken' };
    }
  } catch (_) { /* 非 JSON，按下面处理 */ }
  if (String(token).length > 20) return { real: true, junk: false, reason: '非 JSON 长 token' };
  return { real: false, junk: true, reason: '过短' };
}

/* ---------------- 读取 / 渲染 ---------------- */
function read() {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    list = Array.isArray(arr) ? arr : [];
  } catch (_) { list = []; }
}

function render() {
  const real = list.filter((t) => classify(t.token).real).length;
  $('sTotal').textContent = list.length;
  $('sReal').textContent = real;
  $('sJunk').textContent = list.length - real;

  const tb = $('tbody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="4" class="hint">列表是空的</td></tr>';
    return;
  }
  tb.innerHTML = list.map((t, i) => {
    const c = classify(t.token);
    const tok = String(t.token || '');
    const brief = tok.length > 40 ? tok.slice(0, 20) + '…' + tok.slice(-8) : tok;
    return `<tr data-i="${i}">
      <td><span class="pill ${c.real ? 'ok' : 'err'}">${c.real ? '真实' : '垃圾'}</span></td>
      <td><input type="text" value="${esc(t.name || '')}" data-name="${i}">
          <div class="hint">${esc(c.reason)}${c.roleId ? ' · roleId ' + esc(c.roleId) : ''}</div></td>
      <td><code>${esc(brief || '(空)')}</code></td>
      <td><button class="mini" data-del="${i}">删除</button></td>
    </tr>`;
  }).join('');

  tb.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.del);
      const name = list[i].name;
      list.splice(i, 1);
      write();
      render();
      log('info', `已删除 ${name}`);
    };
  });
  tb.querySelectorAll('[data-name]').forEach((inp) => {
    inp.onchange = () => {
      const i = Number(inp.dataset.name);
      list[i].name = inp.value.trim() || list[i].name;
      write();
      log('info', `改名 → ${list[i].name}`);
    };
  });
}

function write() {
  localStorage.setItem(LS_KEY, JSON.stringify(list));
}

/* ---------------- IndexedDB 清理 ---------------- */
function openDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const go = () => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('gameTokens')) db.createObjectStore('gameTokens', { keyPath: 'roleId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    };
    if (indexedDB.databases) {
      indexedDB.databases().then((dbs) => (dbs.some((d) => d.name === DB_NAME) ? go() : resolve(null))).catch(go);
    } else go();
  });
}

async function cleanIdb(keepNames) {
  const db = await openDb();
  if (!db) { log('info', 'IndexedDB 未使用，跳过'); return; }
  try {
    if (!db.objectStoreNames.contains('gameTokens')) { db.close(); return; }
    const rows = await new Promise((res, rej) => {
      const tx = db.transaction('gameTokens', 'readonly');
      const r = tx.objectStore('gameTokens').getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => rej(r.error);
    });
    const bad = rows.filter((r) => !classify(r.token).real);
    if (bad.length) {
      await new Promise((res, rej) => {
        const tx = db.transaction('gameTokens', 'readwrite');
        const st = tx.objectStore('gameTokens');
        bad.forEach((r) => st.delete(r.roleId));
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    }
    log('ok', `IndexedDB 清理 ${bad.length} 条`);

    if (db.objectStoreNames.contains('kv')) {
      const kvs = await new Promise((res) => {
        const tx = db.transaction('kv', 'readonly');
        const r = tx.objectStore('kv').getAll();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => res([]);
      });
      const badKv = kvs.filter((kv) => !keepNames.has(kv.key));
      if (badKv.length) {
        await new Promise((res) => {
          const tx = db.transaction('kv', 'readwrite');
          const st = tx.objectStore('kv');
          badKv.forEach((kv) => st.delete(kv.key));
          tx.oncomplete = res;
          tx.onerror = res;
        });
      }
      log('ok', `IndexedDB bin 缓存清理 ${badKv.length} 条`);
    }
    db.close();
  } catch (e) {
    log('warn', 'IndexedDB 清理异常: ' + e.message);
  }
}

/* ---------------- 操作 ---------------- */
async function cleanJunk(silent) {
  const before = list.length;
  const keep = list.filter((t) => classify(t.token).real);
  const removed = before - keep.length;
  if (!removed) { log('info', '没有垃圾 token，无需清理'); return; }
  if (!confirm(`将删除 ${removed} 条垃圾 token，保留 ${keep.length} 条真实账号。继续？`)) return;
  list = keep;
  write();
  render();
  log('ok', `已从 localStorage 删除 ${removed} 条，保留 ${keep.length} 条`);
  await cleanIdb(new Set(keep.map((t) => t.name)));
  log('ok', '清理完成，刷新主程序页面即可看到干净列表');
  try { fetch('/_bins/cleaned?removed=' + removed + '&kept=' + keep.length, { cache: 'no-store' }); } catch (_) {}
}

function clearAll() {
  if (!confirm('确定清空全部账号？这会删除所有 token（不可恢复）')) return;
  list = [];
  write();
  render();
  log('warn', '已清空 localStorage 账号列表');
  cleanIdb(new Set());
}


/* ---------------- 按 roleId 去重（同一角色只留一条） ---------------- */
function roleIdOf(token) {
  try { const o = JSON.parse(token); return o && o.roleId ? String(o.roleId) : null; } catch (_) { return null; }
}
function nameScore(t) {
  if (!t || !t.name) return 0;
  if (/^authuser-/i.test(t.name)) return 1;   // 抓包自动命名，最差
  if (/^token_/i.test(t.name)) return 1;
  return 2;                                    // 人类可读的名字优先
}
function dedupe(silent) {
  const seen = new Map();
  const keep = [];
  let removed = 0;
  for (const t of list) {
    const rid = roleIdOf(t.token);
    const key = rid ? 'rid:' + rid : 'name:' + (t.name || '');
    if (!seen.has(key)) { seen.set(key, t); keep.push(t); continue; }
    const prev = seen.get(key);
    if (nameScore(t) > nameScore(prev)) {
      const i = keep.indexOf(prev);
      if (i >= 0) keep[i] = t;
      seen.set(key, t);
    }
    removed++;
  }
  if (!removed) { log('info', '没有重复账号'); list = keep; return 0; }
  if (!silent && !confirm(`发现 ${removed} 条重复（同一 roleId），合并成 ${keep.length} 条？`)) return 0;
  list = keep;
  write();
  render();
  log('ok', `已合并重复 ${removed} 条，剩余 ${keep.length} 条`);
  return removed;
}
/* ---------------- 启动 ---------------- */
read();
render();
log('info', `读取到 ${list.length} 条账号`);

$('btnClean').onclick = cleanJunk;
$('btnClearAll').onclick = clearAll;
$('btnReload').onclick = () => { read(); render(); log('info', `重新读取 ${list.length} 条`); };
$('btnSaveNames').onclick = () => {
  const inputs = document.querySelectorAll('[data-name]');
  inputs.forEach((inp) => {
    const i = Number(inp.dataset.name);
    if (list[i]) list[i].name = inp.value.trim() || list[i].name;
  });
  write();
  log('ok', '名称已保存');
};

/* 自动模式：?auto=1 直接清理（不回弹确认框），并回传当前状态 */
if (new URLSearchParams(location.search).get('auto')) {
  setTimeout(async () => {
    await cleanJunk(true);
    dedupe(true);
    const names = list.map((t) => t.name + '|' + (classify(t.token).real ? 'real' : 'junk')).join(',');
    try { fetch('/_bins/state?n=' + list.length + '&names=' + encodeURIComponent(names), { cache: 'no-store' }); } catch (_) {}
  }, 300);
}