/**
 * 一键续期 —— 只保留已验证可用的能力
 *   盐罐：读 role.bottleHelpers.helperStopTime，剩余 < 30 分钟就 bottlehelper_start
 *   绝不调用 bottlehelper_claim / bottlehelper_stop
 */
import { Agent, normalizeToken, CLIENT_VERSION, sleep } from './xyzw-proto.js';

const THRESHOLD_MIN = 30;
const LS_KEY = 'gameTokens';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let accounts = [];
const selected = new Set();

/* ---------------- 日志 ---------------- */
function log(level, msg) {
  const box = $('log');
  const d = document.createElement('div');
  d.className = level;
  d.textContent = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}

/* ---------------- 账号 ---------------- */
function loadAccounts() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (_) { list = []; }
  accounts = (Array.isArray(list) ? list : []).filter((t) => t && t.token);
  selected.clear();
  accounts.forEach((a, i) => selected.add(String(i)));
  render();
  log('info', `读取到 ${accounts.length} 个账号`);
}

function render() {
  const box = $('accList');
  if (!accounts.length) {
    box.innerHTML = '<div class="hint">没有账号。先去 <a href="/capture.html">抓号</a> 或 <a href="/bin-login.html">bin 登录</a> 导入。</div>';
    return;
  }
  box.innerHTML = accounts.map((a, i) => `
    <label class="acc ${selected.has(String(i)) ? 'on' : ''}">
      <input class="ck" type="checkbox" data-i="${i}" ${selected.has(String(i)) ? 'checked' : ''}>
      <div>
        <div class="nm">${esc(a.name || '未命名')}</div>
        <div class="sv">${esc(a.server || '')}${a.server ? ' · ' : ''}roleId ${esc(roleIdOf(a.token) || '-')}</div>
      </div>
    </label>`).join('');
  box.querySelectorAll('[data-i]').forEach((ck) => {
    ck.onchange = () => {
      const i = String(ck.dataset.i);
      if (ck.checked) selected.add(i); else selected.delete(i);
      ck.closest('.acc').classList.toggle('on', ck.checked);
    };
  });
}

function roleIdOf(token) {
  try { return JSON.parse(token).roleId || ''; } catch (_) { return ''; }
}

/* ---------------- 结果表 ---------------- */
const results = new Map();
function setResult(name, patch) {
  const cur = results.get(name) || { name, remain: '-', action: '-', result: '-' };
  Object.assign(cur, patch);
  results.set(name, cur);
  const tb = $('resultBody');
  tb.innerHTML = [...results.values()].map((r) => `<tr>
    <td>${esc(r.name)}</td><td>${esc(r.remain)}</td><td>${esc(r.action)}</td><td>${esc(r.result)}</td>
  </tr>`).join('');
}

/* ---------------- 续期 ---------------- */
function fmt(sec) {
  if (!sec || sec <= 0) return '已到期';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return `${h}h${String(m).padStart(2, '0')}m`;
}

async function renewOne(acc) {
  const name = acc.name || '未命名';
  setResult(name, { action: '连接中', result: '-' });
  const agent = new Agent(normalizeToken(acc.token), { onLog: () => {} });
  try {
    await agent.connect(20000);
    const r = await agent.send('role_getroleinfo', {
      clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
    }, 20000);
    if (r.code !== 0) throw new Error(`role_getroleinfo code=${r.code} ${r.error || ''}`);

    const bh = (r.body.role || {}).bottleHelpers || {};
    const now = Math.floor(Date.now() / 1000);
    const remain = (bh.helperStopTime || 0) - now;
    const pots = Object.values(bh.bottleHelper || {}).map((p) => p.helperState);
    const allRunning = pots.length > 0 && pots.every((s) => s === 1);
    setResult(name, { remain: fmt(remain) });
    log('info', `${name}｜盐罐剩余 ${fmt(remain)}｜罐子状态 ${pots.join('/')}`);

    if (remain > THRESHOLD_MIN * 60 && allRunning) {
      setResult(name, { action: '无需续期', result: '时间充足' });
      log('info', `  ${name} 时间充足，跳过`);
      return;
    }

    setResult(name, { action: '续期中' });
    const before = bh.helperStopTime || 0;
    const rr = await agent.send('bottlehelper_start', { bottleType: -1 }, 15000);
    if (rr.code !== 0) throw new Error(`bottlehelper_start code=${rr.code} ${rr.error || ''}`);

    const bh2 = (rr.body.role || {}).bottleHelpers || {};
    const after = bh2.helperStopTime || 0;
    const delta = after - before;
    const now2 = Math.floor(Date.now() / 1000);
    setResult(name, {
      remain: fmt(after - now2),
      action: '已续期',
      result: delta > 0 ? `+${fmt(delta)}` : '已在运行',
    });
    log('ok', `  ${name} 续期成功，剩余 ${fmt(after - now2)}${delta > 0 ? '（+' + fmt(delta) + '）' : ''}`);
  } catch (e) {
    setResult(name, { action: '失败', result: e.message.slice(0, 60) });
    log('err', `  ${name} 失败: ${e.message}`);
  } finally {
    agent.close();
  }
}

async function runAll() {
  const list = accounts.filter((_, i) => selected.has(String(i)));
  if (!list.length) { log('warn', '没有选中账号'); return; }
  $('btnRun').disabled = true;
  log('info', `===== 开始续期，共 ${list.length} 个账号 =====`);
  for (const a of list) {
    await renewOne(a);
    await sleep(600);
  }
  $('btnRun').disabled = false;
  log('info', '===== 执行结束 =====');
}

/* ---------------- 绑定 ---------------- */
$('btnAll').onclick = () => { accounts.forEach((_, i) => selected.add(String(i))); render(); };
$('btnNone').onclick = () => { selected.clear(); render(); };
$('btnReload').onclick = loadAccounts;
$('btnRun').onclick = runAll;
$('btnClearLog').onclick = () => { $('log').innerHTML = ''; };

loadAccounts();
log('info', '盐罐续期阈值：剩余 30 分钟以内自动续；本页不会领取罐子');
