#!/usr/bin/env node
/**
 * serve.mjs —— 本地静态服务器 + 抓号模式控制台
 *
 *   · SPA 回退（/tokens、/admin/* 刷新不再 404）
 *   · /api/capture/*  一键开关抓包（自动改系统代理、起 MITM、抓 authuser、转 token）
 *
 * 用法：node serve.mjs [--port 8123] [--root xyzw-build]
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { acquireAccountLock, forceReleaseAccountLock, getAccountLockStatus, releaseAccountLock, renewAccountLock } from './account-lock.mjs';
import { createBackgroundProxy } from './background/proxy.mjs';
import { startBackgroundWorker } from './background/lifecycle.mjs';
import { BON, decryptAny } from './xyzw-build/xyzw-proto.js';
import {
  LOCAL_HTML_CSP,
  LOCAL_RESPONSE_HEADERS,
  cacheControlForPath,
  ifNoneMatchMatches,
  isLoopbackHostname,
  isTrustedLocalRequest,
  resolveContainedPath,
  weakEtag,
} from './local-http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };

const PORT = Number(arg('port', 8123));
const ROOT = path.resolve(__dirname, arg('root', 'xyzw-build'));
const CAPTURE_DIR = path.join(__dirname, '_capture');
const BINS_DIR = path.join(CAPTURE_DIR, 'bins');
const ACCOUNTS_FILE = path.join(CAPTURE_DIR, 'accounts.json');
const LIVE_ACCOUNTS_FILE = path.join(BINS_DIR, 'live-accounts.json');
const CLEAR_STATE_FILE = path.join(CAPTURE_DIR, 'clear-state.json');
const PROXY_PORT = 8899;
const BACKGROUND_PORT = Number(arg('background-port', 8137));
const BACKGROUND_STATE = path.resolve(__dirname, arg('background-state', path.join('_runtime', 'background')));
const BACKGROUND_VAULT = arg('background-vault', '');
const BACKGROUND_AUTOSTART = !argv.includes('--no-background');
const proxyBackground = createBackgroundProxy({
  port: BACKGROUND_PORT,
  keyFile: path.join(BACKGROUND_STATE, 'api.key'),
});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream', '.wasm': 'application/wasm',
};

const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);
const j = (res, code, obj) => {
  const s = JSON.stringify(obj);
  res.writeHead(code, {
    ...LOCAL_RESPONSE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store',
  });
  res.end(s);
};

function readJsonBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('请求体不是有效 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/* ==========================================================================
 * 抓号模式
 * ========================================================================== */
const capture = {
  running: false,
  proxy: null,
  watcher: null,
  timeout: null,
  seen: new Set(),
  startedAt: 0,
  log: [],
};

let captureClearState = { forceClientClear: false, generation: 0 };
try {
  const saved = JSON.parse(fs.readFileSync(CLEAR_STATE_FILE, 'utf8'));
  captureClearState = {
    forceClientClear: saved.forceClientClear === true,
    generation: Number(saved.generation || 0),
  };
} catch (_) {}

function saveCaptureClearState() {
  try { fs.writeFileSync(CLEAR_STATE_FILE, JSON.stringify(captureClearState, null, 2), 'utf8'); } catch (_) {}
}

function pushLog(msg) {
  const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
  capture.log.push(line);
  if (capture.log.length > 200) capture.log.shift();
  log(msg);
}

function loadAccounts() {
  try { return mergeAccountRecords(JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))); } catch (_) { return []; }
}
function saveAccounts(list) {
  fs.mkdirSync(path.dirname(ACCOUNTS_FILE), { recursive: true });
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(mergeAccountRecords(list), null, 2), 'utf8');
}

function isRealRoleId(value) {
  const text = String(value || '').trim();
  return Boolean(text && !text.startsWith('pending:'));
}

function isPlaceholderAccountName(value) {
  const text = String(value || '').trim();
  return !text || /^authuser-/i.test(text) || /^角色\s+\d+$/i.test(text) || text === '未命名' || text === '待识别角色';
}

function uidFromToken(token) {
  const text = String(token || '').trim();
  if (!text) return '';
  for (const candidate of [text, Buffer.from(text, 'base64').toString('utf8')]) {
    try {
      const parsed = JSON.parse(candidate);
      const roleId = String(parsed?.roleId || '').trim();
      if (roleId) return roleId;
    } catch (_) {}
  }
  return '';
}

function uidFromAccount(item) {
  return String(item?.uid || uidFromToken(item?.token) || '').trim();
}

function existingBinFile(value) {
  const file = String(value || '').trim();
  if (!file || path.basename(file) !== file || !/^authuser-.*-request\.bin$/i.test(file)) return '';
  return fs.existsSync(path.join(BINS_DIR, file)) ? file : '';
}

function mergeAccountRecords(list) {
  const merged = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const declaredRoleId = String(item.roleId || '').trim();
    const roleId = isRealRoleId(declaredRoleId) ? declaredRoleId : '';
    const uid = uidFromAccount(item);
    const normalized = {
      ...item,
      roleId: roleId || declaredRoleId,
      uid,
      name: isPlaceholderAccountName(item.name) && roleId ? `角色 ${roleId}` : (item.name || '待识别角色'),
    };
    const key = isRealRoleId(roleId)
      ? `role:${roleId}`
      : uid ? `uid:${uid}` : item.binFile ? `bin:${item.binFile}` : `name:${item.name || ''}`;
    const previous = merged.get(key);
    if (!previous) {
      merged.set(key, normalized);
      continue;
    }
    const previousAt = Date.parse(previous.at || '') || 0;
    const currentAt = Date.parse(item.at || '') || 0;
    const newer = currentAt >= previousAt ? item : previous;
    const older = newer === item ? previous : item;
    const newerName = String(newer.name || '').trim();
    merged.set(key, {
      ...older,
      ...newer,
      roleId: isRealRoleId(newer.roleId) ? String(newer.roleId) : String(older.roleId || ''),
      uid: String(newer.uid || older.uid || uid || ''),
      name: isPlaceholderAccountName(newerName)
        ? (!isPlaceholderAccountName(older.name) ? older.name : (roleId ? `角色 ${roleId}` : older.name || newerName))
        : newerName,
      server: newer.server || older.server || '',
      token: newer.token || older.token || '',
      binFile: newer.binFile || older.binFile || '',
      verified: Boolean(newer.verified || older.verified),
      at: newer.at || older.at || new Date().toISOString(),
    });
  }
  const rows = [...merged.values()];
  for (const item of rows) {
    item.binFile = existingBinFile(item.binFile);
  }
  return rows.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
}

try {
  if (fs.existsSync(ACCOUNTS_FILE)) saveAccounts(loadAccounts());
} catch (_) {
  // Keep the capture flow available even if an older account file cannot be normalized.
}

function runPs(script, cb) {
  execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(CAPTURE_DIR, script)],
    { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) pushLog(`${script} 失败: ${err.message}`);
      else pushLog(`${script} 完成`);
      cb && cb(err);
    });
}

let certificateTrustCache = { at: 0, trusted: false };
function captureCertificateTrusted(force = false) {
  if (!force && Date.now() - certificateTrustCache.at < 30000) return certificateTrustCache.trusted;
  const caFile = path.join(CAPTURE_DIR, 'ca.cer');
  if (!fs.existsSync(caFile)) {
    certificateTrustCache = { at: Date.now(), trusted: false };
    return false;
  }
  let thumbprint = '';
  try {
    thumbprint = new X509Certificate(fs.readFileSync(caFile)).fingerprint.replaceAll(':', '');
  } catch (_) {
    certificateTrustCache = { at: Date.now(), trusted: false };
    return false;
  }
  for (const args of [['-user', '-store', 'Root', thumbprint], ['-store', 'Root', thumbprint]]) {
    try {
      execFileSync('certutil.exe', args, { windowsHide: true, stdio: 'ignore', timeout: 15000 });
      certificateTrustCache = { at: Date.now(), trusted: true };
      return true;
    } catch (_) {}
  }
  certificateTrustCache = { at: Date.now(), trusted: false };
  return false;
}

function startCapture() {
  if (capture.running) return { ok: true, already: true };
  if (!captureCertificateTrusted()) {
    const message = '抓包证书未安装到 Windows 受信任根存储。请先运行 _capture\\make-certs.ps1，再重新开始抓号。';
    pushLog(message);
    return { ok: false, error: message };
  }
  fs.mkdirSync(BINS_DIR, { recursive: true });
  clearLiveAccountSource();

  // 1) 起 MITM 代理
  const proxy = spawn(process.execPath, [path.join(CAPTURE_DIR, 'capture-proxy.mjs'), '--port', String(PROXY_PORT), '--verbose'],
    { cwd: CAPTURE_DIR, windowsHide: true });
  proxy.stdout.on('data', (d) => {
    const s = String(d).trim();
    if (!s) return;
    const line = s.split('\n').filter((x) => x && !x.includes('直通') && !x.includes('→ http')).slice(-1)[0];
    if (line) pushLog('[proxy] ' + line.replace(/^\[[\d:]+\]\s*/, ''));
  });
  proxy.stderr.on('data', (d) => {
    const s = String(d).trim();
    if (s && !s.includes('DeprecationWarning')) pushLog('[proxy!] ' + s.split('\n').slice(-1)[0]);
  });
  proxy.on('exit', (code) => { pushLog(`代理退出 code=${code}`); capture.proxy = null; });
  capture.proxy = proxy;

  // 2) 开系统代理
  runPs('enable-proxy.ps1');

  // 3) 盯 bins 目录
  capture.startedAt = Date.now();
  capture.seen = new Set(fs.existsSync(BINS_DIR) ? fs.readdirSync(BINS_DIR) : []);
  capture.watcher = setInterval(scanBins, 1500);
  capture.timeout = setTimeout(() => {
    if (!capture.running) return;
    pushLog('抓号已超过 5 分钟，自动停止并恢复网络代理');
    void stopCapture();
  }, 5 * 60 * 1000);
  capture.running = true;
  pushLog('抓号模式已开启：去游戏里登录 / 切换账号，这里会自动收');
  return { ok: true };
}

async function stopCapture() {
  if (!capture.running) return { ok: true, already: true };
  await syncLiveAccounts();
  if (capture.watcher) { clearInterval(capture.watcher); capture.watcher = null; }
  if (capture.timeout) { clearTimeout(capture.timeout); capture.timeout = null; }
  runPs('disable-proxy.ps1');
  try { capture.proxy && capture.proxy.kill(); } catch (_) {}
  capture.proxy = null;
  capture.running = false;
  pushLog('抓号模式已关闭，系统代理已恢复');
  return { ok: true };
}

async function installCaptureCertificate() {
  const script = path.join(CAPTURE_DIR, 'make-certs.ps1');
  if (!fs.existsSync(script)) throw new Error('找不到证书安装脚本');
  const output = await new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      cwd: CAPTURE_DIR,
      timeout: 120000,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || stdout || error.message).trim()));
      else resolve(String(stdout || '').trim());
    });
  });
  certificateTrustCache.at = 0;
  return { ok: true, trusted: captureCertificateTrusted(), output };
}

async function uninstallCaptureCertificate() {
  const script = path.join(CAPTURE_DIR, 'uninstall-certs.ps1');
  if (!fs.existsSync(script)) throw new Error('找不到证书卸载脚本');
  const output = await new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      cwd: CAPTURE_DIR,
      timeout: 60000,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || stdout || error.message).trim()));
      else resolve(String(stdout || '').trim());
    });
  });
  certificateTrustCache.at = 0;
  return { ok: true, trusted: captureCertificateTrusted(), output };
}

async function identifyPendingAccounts() {
  if (capture.running) throw new Error('请先停止抓号再识别待确认角色；若游戏仍在线，补识别时可能触发同一角色重复登录');
  const list = loadAccounts();
  const pending = list.filter((item) => item && item.binFile && item.verified !== true);
  if (!pending.length) return { ok: true, already: true, accounts: list };

  const identified = [];
  for (const item of pending) {
    const binPath = path.join(BINS_DIR, item.binFile);
    if (!fs.existsSync(binPath)) continue;
    const output = path.join(BINS_DIR, `identify-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`);
    try {
      await new Promise((resolve, reject) => {
        const args = [path.join(__dirname, 'bin-tool.mjs'), binPath, '--save', output];
        const responsePath = binPath.replace(/-request\.bin$/i, '-response.bin');
        if (responsePath !== binPath && fs.existsSync(responsePath)) args.push('--response', responsePath);
        execFile(process.execPath, args, {
          cwd: __dirname,
          timeout: 45000,
          windowsHide: true,
        }, (error, stdout, stderr) => {
          if (error) reject(new Error(String(stderr || stdout || error.message).trim()));
          else resolve();
        });
      });
      const rows = JSON.parse(fs.readFileSync(output, 'utf8'));
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (!row || !row.token || !row.verified || !row.roleId) continue;
        identified.push({
          name: row.name || '未命名角色',
          server: row.server || '',
          roleId: String(row.roleId),
          uid: String(row.uid || uidFromToken(row.token) || ''),
          token: row.token,
          binFile: item.binFile,
          at: item.at || new Date().toISOString(),
          verified: true,
          source: 'capture',
        });
      }
    } catch (error) {
      pushLog(`角色识别失败 ${item.binFile}: ${error.message}`);
    } finally {
      try { fs.unlinkSync(output); } catch (_) {}
    }
  }

  const pendingFiles = new Set(pending.map((item) => item.binFile));
  const kept = list.filter((item) => !pendingFiles.has(item.binFile));
  const deduped = new Map();
  for (const item of [...kept, ...identified]) {
    const key = String(item.roleId || item.binFile || item.name);
    deduped.set(key, item);
  }
  const accounts = [...deduped.values()];
  saveAccounts(accounts);
  pushLog(`角色识别完成：${accounts.length} 个角色`);
  return { ok: true, identified: identified.length, accounts };
}

let converting = false;
let liveAccountsRaw = '';
const liveIdentityLog = new Map();
const responseRoleTokenCache = new Map();

async function responseRoleToken(binFile) {
  const name = String(binFile || '').replace(/-request\.bin$/i, '-response.bin');
  if (!name || name === binFile) return '';
  const full = path.join(BINS_DIR, name);
  let stat;
  try { stat = fs.statSync(full); } catch (_) { return ''; }
  const cacheKey = `${stat.size}:${stat.mtimeMs}`;
  const cached = responseRoleTokenCache.get(name);
  if (cached?.key === cacheKey) return cached.roleToken;
  let roleToken = '';
  try {
    const packet = BON.decode(await decryptAny(new Uint8Array(await fsp.readFile(full))));
    const data = packet?.body instanceof Uint8Array && packet.body.length
      ? BON.decode(packet.body)
      : packet;
    roleToken = String(data?.roleToken || data?.token || '').trim();
  } catch (_) {}
  responseRoleTokenCache.set(name, { key: cacheKey, roleToken });
  return roleToken;
}

async function captureBinForToken(token) {
  let roleToken = '';
  try { roleToken = String(JSON.parse(token)?.roleToken || '').trim(); } catch (_) {}
  if (!roleToken) return '';
  let files = [];
  try { files = fs.readdirSync(BINS_DIR); } catch (_) { return ''; }
  for (const file of files.filter((name) => /^authuser-.*-request\.bin$/i.test(name)).sort().reverse()) {
    if (await responseRoleToken(file) === roleToken) return file;
  }
  return '';
}

function clearLiveAccountSource() {
  try { fs.unlinkSync(LIVE_ACCOUNTS_FILE); } catch (_) {}
  liveAccountsRaw = '';
  liveIdentityLog.clear();
}

function removeLiveAccountSource(roleId) {
  let rows = [];
  try { rows = JSON.parse(fs.readFileSync(LIVE_ACCOUNTS_FILE, 'utf8')); } catch (_) {}
  if (!Array.isArray(rows) || !rows.length) return;
  const kept = rows.filter((row) => String(row?.roleId || '') !== String(roleId || ''));
  try { fs.writeFileSync(LIVE_ACCOUNTS_FILE, JSON.stringify(kept, null, 2), 'utf8'); } catch (_) {}
  liveAccountsRaw = JSON.stringify(kept, null, 2);
}

function clearCaptureArtifacts() {
  capture.seen.clear();
  capture.log = [];
  let files = [];
  try { files = fs.readdirSync(BINS_DIR); } catch (_) {}
  for (const name of files) {
    if (!/^(?:authuser-.*\.(?:bin|meta\.json)|tokens-.*\.json|identify-.*\.json|live-accounts\.json|ws\.log|ws-cmds\.json)$/i.test(name)) continue;
    try { fs.unlinkSync(path.join(BINS_DIR, name)); } catch (_) {}
  }
  if (!capture.running) {
    try { fs.writeFileSync(path.join(BINS_DIR, 'capture.log'), '', 'utf8'); } catch (_) {}
  }
}

async function syncLiveAccounts() {
  let raw = '';
  try { raw = fs.readFileSync(LIVE_ACCOUNTS_FILE, 'utf8'); } catch (_) { return 0; }
  if (!raw || raw === liveAccountsRaw) return 0;
  liveAccountsRaw = raw;
  let rows = [];
  try { rows = JSON.parse(raw); } catch (_) { return 0; }
  const list = loadAccounts();
  let changed = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const roleId = String(row?.roleId || '').trim();
    const token = String(row?.token || '').trim();
    if (!isRealRoleId(roleId) || !token) continue;
    const uid = String(row.uid || uidFromToken(token) || '').trim();
    let index = list.findIndex((item) => item && String(item.roleId || '') === roleId);
    if (index < 0 && uid) {
      index = list.findIndex((item) => item && item.verified !== true && uidFromAccount(item) === uid);
    }
    const existing = index >= 0 ? list[index] : null;
    const incomingName = String(row.name || '').trim();
    const useIncomingName = !isPlaceholderAccountName(incomingName) || !existing?.name;
    const name = useIncomingName ? incomingName : existing.name;
    const server = row.server || existing?.server || '';
    const verified = Boolean(existing?.verified || (row.verified && !isPlaceholderAccountName(name)));
    const matchedBin = await captureBinForToken(token);
    const binFile = existingBinFile(matchedBin) || existingBinFile(existing?.binFile);
    const rec = {
      id: roleId,
      name: name || `角色 ${roleId}`,
      server,
      roleId,
      uid,
      token,
      binFile,
      level: row.level || existing?.level || '',
      at: row.at || new Date().toISOString(),
      verified,
      source: 'game-session',
    };
    if (!existing || existing.token !== rec.token || existing.name !== rec.name || existing.server !== rec.server || existing.verified !== rec.verified || existing.binFile !== rec.binFile) {
      changed++;
    }
    if (index >= 0) list[index] = rec;
    else list.push(rec);
    const signature = `${name}|${server}|${verified}`;
    if (!isPlaceholderAccountName(name) && liveIdentityLog.get(roleId) !== signature) {
      liveIdentityLog.set(roleId, signature);
      pushLog(`🎮 游戏内角色已识别：${name} (roleId ${roleId})`);
    }
  }
  if (changed) saveAccounts(list);
  return changed;
}

async function scanBins() {
  await syncLiveAccounts();
  if (converting) return;
  let files = [];
  try { files = fs.readdirSync(BINS_DIR); } catch (_) { return; }
  const fresh = files.filter((f) => /^authuser-.*-request\.bin$/.test(f) && !capture.seen.has(f));
  if (!fresh.length) return;

  converting = true;
  try {
    for (const f of fresh.sort()) {
      const full = path.join(BINS_DIR, f);
      let size = 0;
      let modifiedAt = 0;
      try {
        const stat = fs.statSync(full);
        size = stat.size;
        modifiedAt = stat.mtimeMs;
      } catch (_) {}
      const responseFull = path.join(BINS_DIR, f.replace(/-request\.bin$/i, '-response.bin'));
      if (!fs.existsSync(responseFull) && Date.now() - modifiedAt < 8000) continue;
      capture.seen.add(f);
      if (size < 100) { pushLog(`跳过空/过小的 bin: ${f}`); continue; }
      pushLog(`🎯 抓到 bin: ${f} (${size}B)，正在换 Token…`);
      await convertBin(full, fs.existsSync(responseFull) ? responseFull : '');
    }
  } finally { converting = false; }
}

function convertBin(binPath, responsePath = '') {
  return new Promise((resolve) => {
    const outJson = path.join(BINS_DIR, 'tokens-' + Date.now() + '.json');
    const args = [path.join(__dirname, 'bin-tool.mjs'), binPath, '--save', outJson, '--print-token', '--no-verify'];
    if (responsePath) args.push('--response', responsePath);
    execFile(process.execPath, args,
      { timeout: 120000, windowsHide: true }, (err, stdout, stderr) => {
        const out = String(stdout || '') + String(stderr || '');
        const line = out.split('\n').find((l) => l.includes('登录成功')) || out.split('\n').find((l) => l.includes('已转换'));
        if (line) pushLog('  ' + line.trim());
        let arr = [];
        try { arr = JSON.parse(fs.readFileSync(outJson, 'utf8')); } catch (_) {}
        if (!Array.isArray(arr)) arr = arr && arr.token ? [arr] : [];
        const list = loadAccounts();
        for (const it of arr) {
          if (!it || !it.token) continue;
          const tokenUid = uidFromToken(it.token);
          const uid = String(it.uid || it.roleId || tokenUid || '').trim();
          const realRoleId = it.verified && isRealRoleId(it.roleId) ? String(it.roleId).trim() : '';
          const binFile = path.basename(binPath);
          const exist = list.findIndex((x) => x && (
            (realRoleId && String(x.roleId || '') === realRoleId)
            || (!x.verified && uid && uidFromAccount(x) === uid)
            || x.binFile === binFile
          ));
          const rec = {
            name: realRoleId && it.verified && !isPlaceholderAccountName(it.name)
              ? it.name
              : '待识别角色',
            server: it.verified ? (it.server || '') : '',
            roleId: realRoleId || `pending:${uid || binFile}`,
            uid,
            token: it.token,
            binFile,
            at: new Date().toISOString(),
            verified: Boolean(realRoleId),
            source: 'capture',
          };
          if (exist >= 0) {
            const sameRole = Boolean(realRoleId && String(list[exist]?.roleId || '') === realRoleId);
            list[exist] = rec;
            pushLog(sameRole
              ? `  ♻️ 同一角色再次登录：${rec.name} (roleId ${rec.roleId})，已更新 Token，不新增账号`
              : `  🕸️ 已抓到账号 UID ${uid || '-'}，等待游戏内角色信息`);
          } else {
            list.push(rec);
            pushLog(`  🕸️ 已抓到账号 UID ${uid || '-'}，等待游戏内角色信息`);
          }
        }
        saveAccounts(list);
        try { fs.unlinkSync(outJson); } catch (_) {}
        resolve();
      });
  });
}

/** 把微信拉到前台（没开就启动） */
function launchWeChat(cb) {
  const ps = [
    "$p = Get-Process Weixin,WeChat -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "if ($p) {",
    "  Add-Type -Name U -Namespace W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int n);'",
    "  [void][W.U]::ShowWindow($p.MainWindowHandle, 9)",
    "  [void][W.U]::SetForegroundWindow($p.MainWindowHandle)",
    "  Write-Output ('foreground:' + $p.ProcessName)",
    "} else {",
    "  $exe = (Get-Process Weixin,WeChat -ErrorAction SilentlyContinue | Select-Object -First 1).Path",
    "  if (-not $exe) { foreach ($c in @('D:\\software\\Tencent\\Weixin\\Weixin.exe','C:\\Program Files\\Tencent\\Weixin\\Weixin.exe','C:\\Program Files (x86)\\Tencent\\WeChat\\WeChat.exe')) { if (Test-Path $c) { $exe = $c; break } } }",
    "  if ($exe) { Start-Process $exe; Write-Output ('started:' + $exe) } else { Write-Output 'notfound' }",
    "}",
  ].join('; ');
  execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 20000 }, (err, stdout) => {
    const out = String(stdout || '').trim();
    pushLog('拉起微信: ' + (out || (err ? err.message : '无输出')));
    const notFound = !out || out === 'notfound';
    cb({
      ok: !err && !notFound,
      result: out,
      error: err ? err.message : notFound ? '没有找到微信主程序，请手动打开微信' : '',
    });
  });
}

/* ==========================================================================
 * HTTP
 * ========================================================================== */
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let pathname = '/';
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch (_) {}

  // ---- API ----
  if (pathname.startsWith('/api/')) {
    if (!isTrustedLocalRequest(req)) {
      return j(res, 403, { ok: false, error: '仅允许本机页面访问管理接口' });
    }
    if (pathname.startsWith('/api/background/')) return proxyBackground(req, res);
    if (pathname === '/api/capture/status') {
      await syncLiveAccounts();
      return j(res, 200, {
        running: capture.running,
        startedAt: capture.startedAt ? new Date(capture.startedAt).toISOString() : '',
        certTrusted: captureCertificateTrusted(),
        pendingIdentity: loadAccounts().filter((item) => item && item.verified !== true).length,
        proxyPort: PROXY_PORT,
        forceClientClear: captureClearState.forceClientClear,
        dataGeneration: captureClearState.generation,
        accounts: loadAccounts(),
        log: capture.log.slice(-40),
      });
    }
    if (pathname === '/api/capture/start' && req.method === 'POST') return j(res, 200, startCapture());
    if (pathname === '/api/capture/stop' && req.method === 'POST') return j(res, 200, await stopCapture());
    if (pathname === '/api/capture/accounts') {
      await syncLiveAccounts();
      return j(res, 200, { accounts: loadAccounts() });
    }
    if (pathname === '/api/capture/bin') {
      if (req.method !== 'GET') return j(res, 405, { ok: false, error: 'method not allowed' });
      const file = new URL(req.url, 'http://localhost').searchParams.get('file') || '';
      if (!file || path.basename(file) !== file || !/^authuser-[0-9A-Za-z._-]+-request\.bin$/i.test(file)) {
        return j(res, 400, { ok: false, error: 'bin 文件名无效' });
      }
      const binPath = path.join(BINS_DIR, file);
      let stat;
      try { stat = fs.statSync(binPath); } catch (_) {}
      if (!stat || !stat.isFile()) return j(res, 404, { ok: false, error: 'bin 文件不存在' });
      res.writeHead(200, {
        ...LOCAL_RESPONSE_HEADERS,
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file)}`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(binPath).on('error', () => res.destroy()).pipe(res);
      return;
    }
    if (pathname === '/api/capture/commands') {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(path.join(BINS_DIR, 'ws-cmds.json'), 'utf8')); } catch (_) {}
      return j(res, 200, { commands: Array.isArray(list) ? list : [] });
    }
    if (pathname === '/api/capture/identify' && req.method === 'POST') {
      try { return j(res, 200, await identifyPendingAccounts()); }
      catch (error) { return j(res, 409, { ok: false, error: error.message }); }
    }
    if (pathname === '/api/system/install-certificate' && req.method === 'POST') {
      try { return j(res, 200, await installCaptureCertificate()); }
      catch (error) { return j(res, 500, { ok: false, error: error.message }); }
    }
    if (pathname === '/api/system/uninstall-certificate' && req.method === 'POST') {
      try { return j(res, 200, await uninstallCaptureCertificate()); }
      catch (error) { return j(res, 500, { ok: false, error: error.message }); }
    }
    if (pathname === '/api/capture/launch-wechat' && req.method === 'POST') {
      return launchWeChat((result) => j(res, 200, result));
    }
    if ((pathname === '/api/capture/clear' || pathname === '/api/capture/clear-all') && req.method === 'POST') {
      saveAccounts([]);
      clearLiveAccountSource();
      clearCaptureArtifacts();
      if (pathname === '/api/capture/clear-all') {
        captureClearState = { forceClientClear: true, generation: captureClearState.generation + 1 };
        saveCaptureClearState();
      }
      return j(res, 200, { ok: true });
    }
    if (pathname === '/api/capture/ack-client-clear' && req.method === 'POST') {
      captureClearState = { ...captureClearState, forceClientClear: false };
      saveCaptureClearState();
      return j(res, 200, { ok: true });
    }
    if (pathname === '/api/capture/delete' && req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req, 8 * 1024);
      } catch (error) {
        return j(res, 400, { ok: false, error: error.message });
      }
      const roleId = typeof body?.roleId === 'string' || typeof body?.roleId === 'number'
        ? String(body.roleId).trim()
        : '';
      if (!roleId) return j(res, 400, { ok: false, error: '缺少角色编号' });
      saveAccounts(loadAccounts().filter((x) => String(x.roleId) !== roleId));
      removeLiveAccountSource(roleId);
      return j(res, 200, { ok: true });
    }
    if (pathname.startsWith('/api/account-lock/')) {
      if (req.method === 'GET' && pathname === '/api/account-lock/status') {
        const identity = new URL(req.url, 'http://localhost').searchParams.get('identity') || '';
        try {
          if (!identity) return j(res, 400, { ok: false, error: '缺少账号标识' });
          return j(res, 200, { ok: true, ...getAccountLockStatus(identity) });
        } catch (error) {
          return j(res, 500, { ok: false, error: error.message });
        }
      }

      if (req.method !== 'POST') return j(res, 405, { ok: false, error: 'method not allowed' });
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        return j(res, 400, { ok: false, error: error.message });
      }
      const identity = String(body.identity || '').trim();
      if (!identity) return j(res, 400, { ok: false, error: '缺少账号标识' });

      try {
        if (pathname === '/api/account-lock/force-release') {
          return j(res, 200, forceReleaseAccountLock(identity));
        }
        const owner = String(body.owner || '').trim();
        if (!owner) return j(res, 400, { ok: false, error: '缺少租约所有者' });
        if (pathname === '/api/account-lock/acquire') {
          const result = acquireAccountLock(identity, {
            owner,
            ttlMs: body.ttlMs,
            source: String(body.source || '任务控制台').slice(0, 60),
          });
          return j(res, result.ok ? 200 : 409, result);
        }
        if (pathname === '/api/account-lock/renew') {
          const result = renewAccountLock(identity, owner, body.ttlMs);
          return j(res, result.ok ? 200 : 409, result);
        }
        if (pathname === '/api/account-lock/release') {
          const result = releaseAccountLock(identity, owner);
          return j(res, result.ok ? 200 : 409, result);
        }
        return j(res, 404, { ok: false, error: 'unknown account lock api' });
      } catch (error) {
        return j(res, 500, { ok: false, error: error.message });
      }
    }
    return j(res, 404, { error: 'unknown api' });
  }

  const finish = (code, size) => {
    if (!/^\/(assets|icons|team|box|fish)\//.test(pathname)) {
      log(`${code} ${req.method} ${pathname}${size !== undefined ? ` ${size}B` : ''} ${Date.now() - started}ms`);
    }
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...LOCAL_RESPONSE_HEADERS, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('405 Method Not Allowed');
    return finish(405);
  }

  if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return finish(204); }
  if (pathname.startsWith('/_bins/saved') || pathname.startsWith('/_bins/state') || pathname.startsWith('/_bins/cleaned')) {
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return finish(200);
  }

  const normalizedPath = (pathname.replace(/\/+$/, '') || '/').toLowerCase();
  const consoleRoutes = [
    '/', '/admin/dashboard', '/dashboard', '/home', '/admin/game-features',
    '/tokens', '/admin/daily-tasks', '/admin/message-test', '/admin/profile',
    '/admin/websocket-test', '/admin/websocket-tester', '/message-tester',
    '/login', '/register', '/index.html',
  ];
  const standaloneConsole = consoleRoutes.includes(normalizedPath);
  let rel = standaloneConsole ? '/console.html' : pathname;
  let file = resolveContainedPath(ROOT, rel);
  if (!file) { res.writeHead(403, LOCAL_RESPONSE_HEADERS); res.end('forbidden'); return finish(403); }

  let stat = null;
  try { stat = await fsp.stat(file); } catch (_) {}
  if (!stat || !stat.isFile()) {
    if (stat && stat.isDirectory()) {
      const idx = resolveContainedPath(file, 'index.html');
      try { const s = await fsp.stat(idx); if (s.isFile()) { file = idx; stat = s; } } catch (_) {}
    }
    if (!stat || !stat.isFile()) {
      if (!path.extname(pathname)) {
        file = resolveContainedPath(ROOT, 'console.html');
        try { stat = await fsp.stat(file); } catch (_) { stat = null; }
      }
      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found: ' + pathname);
        return finish(404);
      }
    }
  }

  const ext = path.extname(file).toLowerCase();
  const dynamicRootFile = pathname === '/xyzw-inject.js' || pathname === '/xyzw-proto.js';
  const etag = weakEtag(stat);
  const headers = {
    ...LOCAL_RESPONSE_HEADERS,
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': dynamicRootFile ? 'no-cache' : cacheControlForPath(pathname, ext),
    'Accept-Ranges': 'bytes',
    'Content-Length': stat.size,
    'ETag': etag,
    'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
  };
  if (ext === '.html') headers['Content-Security-Policy'] = LOCAL_HTML_CSP;

  if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
    delete headers['Content-Length'];
    res.writeHead(304, headers);
    res.end();
    return finish(304);
  }

  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] ? Number(m[1]) : 0;
      let end = m[2] ? Number(m[2]) : stat.size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); res.end(); return finish(416);
      }
      end = Math.min(end, stat.size - 1);
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
      return finish(206, headers['Content-Length']);
    }
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return finish(200, stat.size); }
  fs.createReadStream(file).on('error', () => { try { res.destroy(); } catch (_) {} }).pipe(res);
  finish(200, stat.size);
});

server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (_) {} });
server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    log(`启动失败：端口 ${PORT} 已被占用，请关闭占用该端口的程序，或使用 --port 指定其他端口`);
  } else {
    log(`启动失败：${error?.message || '未知错误'}`);
  }
  try { capture.proxy && capture.proxy.kill(); } catch (_) {}
  process.exit(1);
});
process.on('uncaughtException', (e) => log('uncaught:', e.message));
process.on('unhandledRejection', (e) => log('unhandled:', e && e.message));
process.on('SIGINT', () => { stopCapture(); process.exit(0); });
process.on('exit', () => { try { capture.proxy && capture.proxy.kill(); } catch (_) {} });

server.listen(PORT, '127.0.0.1', () => {
  log(`✅ 服务已启动 http://127.0.0.1:${PORT}`);
  log(`   根目录 ${ROOT}`);
  log('   抓号模式：页面 /capture.html 一键开关');
  if (!BACKGROUND_AUTOSTART) {
    log('   后台常驻调度：本次未自动启动（--no-background）');
    return;
  }
  const workerEnv = { ...process.env };
  if (BACKGROUND_VAULT) workerEnv.XYZW_BACKGROUND_VAULT_FILE = path.resolve(BACKGROUND_VAULT);
  startBackgroundWorker({ port: BACKGROUND_PORT, stateDir: BACKGROUND_STATE, env: workerEnv }).then((result) => {
    if (result.ok) log(`   后台常驻调度：${result.alreadyRunning ? '已在运行' : '已启动'} pid=${result.pid || '?'}`);
    else log(`   后台常驻调度未启动：${result.reason || '未知原因'}`);
  }).catch((error) => log(`   后台常驻调度启动失败：${error.message}`));
});
