#!/usr/bin/env node
/**
 * capture-proxy.mjs —— 本地 HTTPS 中间人代理，只解密登录接口域名，其余流量原样转发
 *
 * 用法：
 *   node capture-proxy.mjs                     # 默认 127.0.0.1:8899
 *   node capture-proxy.mjs --port 8899 --verbose
 *
 * 抓到的 POST /login/authuser 请求体会存成 bins/authuser-<时间戳>.bin
 */
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { BON, decryptAny } from '../xyzw-build/xyzw-proto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

const PORT = Number(arg('port', 8899));
const MITM_SUFFIX = arg('mitm', 'xxz-xyzw.hortorgames.com');
const PFX = arg('pfx', path.join(__dirname, 'leaf.pfx'));
const PASS = arg('pass', 'xyzw123');
const OUT = arg('out', path.join(__dirname, 'bins'));
const VERBOSE = has('verbose');
fs.mkdirSync(OUT, { recursive: true });

const PFX_BUF = fs.readFileSync(PFX);   // 注意：不要用 createSecureContext 传给 createServer，Node 24 会握手失败
const logFile = path.join(OUT, 'capture.log');
function log(...a) {
  const line = `[${new Date().toTimeString().slice(0, 8)}] ` + a.join(' ');
  console.log(line);
  try { fs.appendFileSync(logFile, line + '\n'); } catch (_) {}
}
const ts = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);

function redactUrlForLog(value) {
  const text = String(value || '');
  return text.replace(/([?&]p=)[^&]*/i, '$1[已隐藏]');
}

function redactForLog(value, depth = 0) {
  if (depth > 5) return '[深度省略]';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactForLog(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/token|openid|unionid|session|uKey|secret/i.test(key)) out[key] = '[已隐藏]';
    else out[key] = redactForLog(item, depth + 1);
  }
  return out;
}

/* ---------------- HTTP/1.1 嗅探器 ---------------- */
class Sniffer {
  constructor(kind, onMessage) {
    this.kind = kind;
    this.onMessage = onMessage;
    this.buf = Buffer.alloc(0);
    this.state = 'headers';
    this.cur = null;
    this.remaining = 0;
  }
  push(chunk) {
    if (this.disabled) { if (this.onRaw) this.onRaw(chunk); return; }
    this.buf = Buffer.concat([this.buf, chunk]);
    try { this._parse(); } catch (e) { log('sniff error:', e.message); this.buf = Buffer.alloc(0); this.state = 'headers'; }
  }
  _parse() {
    for (;;) {
      if (this.disabled) { this.buf = Buffer.alloc(0); return; }
      if (this.state === 'headers') {
        const idx = this.buf.indexOf('\r\n\r\n');
        if (idx < 0) {
          // 升级成 WebSocket 后是二进制帧，别再当 HTTP 解析，也别让缓冲区无限涨
          if (this.buf.length > 262144) { this.buf = Buffer.alloc(0); this.disabled = true; }
          return;
        }
        const head = this.buf.subarray(0, idx).toString('latin1');
        this.buf = this.buf.subarray(idx + 4);
        const lines = head.split('\r\n');
        const first = lines.shift() || '';
        const headers = {};
        for (const l of lines) {
          const i = l.indexOf(':');
          if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
        }
        let meta;
        if (this.kind === 'request') {
          const [method, url, version] = first.split(' ');
          meta = { method, url, version };
        } else {
          const [version, status, ...rest] = first.split(' ');
          meta = { version, status: Number(status), text: rest.join(' ') };
        }
        const clen = headers['content-length'] !== undefined ? Number(headers['content-length']) : 0;
        const chunked = String(headers['transfer-encoding'] || '').toLowerCase().includes('chunked');
        this.cur = { ...meta, headers, body: Buffer.alloc(0), chunked };
        this.remaining = clen;
        if (chunked) { this.state = 'chunk-size'; continue; }
        if (clen > 0) { this.state = 'body'; continue; }
        this._emit();
        continue;
      }
      if (this.state === 'body') {
        const take = Math.min(this.remaining, this.buf.length);
        this.cur.body = Buffer.concat([this.cur.body, this.buf.subarray(0, take)]);
        this.buf = this.buf.subarray(take);
        this.remaining -= take;
        if (this.remaining > 0) return;
        this._emit();
        continue;
      }
      if (this.state === 'chunk-size') {
        const idx = this.buf.indexOf('\r\n');
        if (idx < 0) return;
        const sizeLine = this.buf.subarray(0, idx).toString('latin1').split(';')[0].trim();
        this.buf = this.buf.subarray(idx + 2);
        const size = parseInt(sizeLine, 16);
        if (!size) { this.state = 'chunk-tail'; continue; }
        this.remaining = size;
        this.state = 'chunk-data';
        continue;
      }
      if (this.state === 'chunk-data') {
        const take = Math.min(this.remaining, this.buf.length);
        this.cur.body = Buffer.concat([this.cur.body, this.buf.subarray(0, take)]);
        this.buf = this.buf.subarray(take);
        this.remaining -= take;
        if (this.remaining > 0) return;
        if (this.buf.length >= 2 && this.buf[0] === 13 && this.buf[1] === 10) this.buf = this.buf.subarray(2);
        this.state = 'chunk-size';
        continue;
      }
      if (this.state === 'chunk-tail') {
        const idx = this.buf.indexOf('\r\n\r\n');
        if (idx >= 0) this.buf = this.buf.subarray(idx + 4);
        else if (this.buf.length >= 2 && this.buf[0] === 13 && this.buf[1] === 10) this.buf = this.buf.subarray(2);
        else return;
        this._emit();
        continue;
      }
      return;
    }
  }
  _emit() {
    const msg = this.cur;
    this.cur = null;
    this.state = 'headers';
    let websocketRemainder = null;
    if (msg && msg.headers && String(msg.headers.upgrade || '').toLowerCase() === 'websocket') {
      this.disabled = true;   // 之后的都是 WS 帧，不解析
      websocketRemainder = this.buf.length ? this.buf : null;
      this.buf = Buffer.alloc(0);
    }
    this.onMessage(msg);
    if (websocketRemainder && this.onRaw) this.onRaw(websocketRemainder);
  }
}


/* ---------------- WebSocket 帧解析（抓真实游戏命令） ---------------- */
class WsParser {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buf = Buffer.alloc(0);
    this.fragmentOpcode = 0;
    this.fragmentCompressed = false;
    this.fragments = [];
  }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    try { this._parse(); } catch (e) { this.buf = Buffer.alloc(0); }
  }
  _parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv1 = (b0 & 0x40) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      const maskLen = masked ? 4 : 0;
      if (len > 8 * 1024 * 1024) { this.buf = Buffer.alloc(0); return; }   // 异常帧，丢弃
      if (this.buf.length < off + maskLen + len) return;
      let payload = this.buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = this.buf.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buf = this.buf.subarray(off + maskLen + len);

      // RFC 7692 的压缩作用于一条完整消息。先把分片拼回去，再统一解压。
      if (opcode >= 0x8) {
        this.onFrame({ opcode, fin, rsv1, payload });
        continue;
      }
      if (opcode === 0x0) {
        if (!this.fragmentOpcode) continue;
        this.fragments.push(payload);
        if (!fin) continue;
        const complete = Buffer.concat(this.fragments);
        const completeOpcode = this.fragmentOpcode;
        const compressed = this.fragmentCompressed;
        this.fragmentOpcode = 0;
        this.fragmentCompressed = false;
        this.fragments = [];
        this.onFrame({ opcode: completeOpcode, fin: true, rsv1: compressed, payload: complete });
        continue;
      }
      if (!fin) {
        this.fragmentOpcode = opcode;
        this.fragmentCompressed = rsv1;
        this.fragments = [payload];
        continue;
      }
      this.onFrame({ opcode, fin, rsv1, payload });
    }
  }
}

const wsCmds = new Map();   // cmd -> 次数
const WS_LOG = path.join(OUT, 'ws.log');
const WS_CMDS = path.join(OUT, 'ws-cmds.json');
const LIVE_ACCOUNTS = path.join(OUT, 'live-accounts.json');
const liveAccounts = new Map();
try { fs.unlinkSync(LIVE_ACCOUNTS); } catch (_) {}
try { fs.unlinkSync(WS_LOG); } catch (_) {}

function logWs(line) {
  try { fs.appendFileSync(WS_LOG, line + '\n'); } catch (_) {}
}

function writeLiveAccounts() {
  const rows = [...liveAccounts.values()]
    .filter((item) => item && item.roleId && item.token)
    .sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
  try { fs.writeFileSync(LIVE_ACCOUNTS, JSON.stringify(rows, null, 2), 'utf8'); } catch (_) {}
}

function isWechatRequest(headers) {
  const ua = String(headers?.['user-agent'] || '');
  return /micromessenger|miniprogram|wechat|weixin/i.test(ua);
}

function rememberAgentConnection(msg) {
  if (msg.method !== 'GET' || !/\/agent(?:\?|$)/i.test(msg.url || '')) return null;
  if (!isWechatRequest(msg.headers)) return null;
  let payload;
  try {
    payload = JSON.parse(new URL(msg.url, 'https://placeholder').searchParams.get('p') || '{}');
  } catch (_) {
    return null;
  }
  const uid = String(payload.roleId || '').trim();
  if (!payload.roleToken) return null;
  const sessionId = String(payload.sessId || payload.connId || '').trim();
  const pendingKey = uid ? `uid:${uid}` : `session:${sessionId || Date.now()}`;
  const now = new Date().toISOString();
  const previous = liveAccounts.get(pendingKey) || {};
  const context = {
    key: pendingKey,
    uid,
    token: JSON.stringify(payload),
    sessionId,
  };
  // /agent 的 roleId 是账号 UID，不是游戏角色的真实 roleId。
  // 先暂存在内存里，等 role_getroleinfo 返回真实 roleId 和昵称后再落盘。
  liveAccounts.set(pendingKey, {
    ...previous,
    name: previous.name || '',
    server: previous.server || '',
    level: previous.level || '',
    roleId: '',
    uid,
    token: context.token,
    sessionId,
    verified: false,
    source: 'game-session',
    at: now,
  });
  log(`🕸️ 已捕获游戏内连接${uid ? ` UID ${uid}` : ''}，正在读取真实角色身份`);
  return context;
}

function inflateWebSocketPayload(payload) {
  // permessage-deflate 使用 raw DEFLATE，并以 Z_SYNC_FLUSH 收尾。
  // 浏览器会自动去掉四个同步刷新字节；代理看到的是服务端原始压缩帧，需要补回。
  const withSyncTail = Buffer.concat([payload, Buffer.from([0x00, 0x00, 0xff, 0xff])]);
  try {
    return zlib.inflateRawSync(withSyncTail, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  } catch (_) {
    return zlib.inflateRawSync(payload);
  }
}

function roleIdentity(body) {
  if (!body || typeof body !== 'object') return null;
  const role = body.role || body.roleInfo || body;
  if (!role || typeof role !== 'object') return null;
  const roleId = String(role.roleId || role.roleid || role.id || '').trim();
  const uid = String(role.uid || '').trim();
  const name = String(role.name || role.roleName || role.nickname || '').trim();
  if (!roleId || !name) return null;
  return {
    roleId,
    uid,
    name,
    server: role.serverName || role.server || role.server_name || '',
    level: role.level || role.lv || '',
  };
}

function rememberRoleIdentity(identity, context = null) {
  if (!identity) return;
  const pending = context?.key ? liveAccounts.get(context.key) : null;
  if (context?.key && context.key !== identity.roleId) liveAccounts.delete(context.key);
  const previous = liveAccounts.get(identity.roleId) || pending || {};
  const token = context?.token || pending?.token || previous.token;
  if (!token) return;
  const changed = previous.name !== identity.name || previous.server !== String(identity.server || '');
  liveAccounts.set(identity.roleId, {
    ...previous,
    name: identity.name,
    uid: identity.uid || context?.uid || previous.uid || '',
    server: identity.server || '',
    level: identity.level || '',
    roleId: identity.roleId,
    token,
    sessionId: context?.sessionId || previous.sessionId || '',
    verified: true,
    source: 'game-session',
    at: new Date().toISOString(),
  });
  writeLiveAccounts();
  if (changed) log(`🎮 已读取游戏内角色：${identity.name} (roleId ${identity.roleId})`);
}

async function onWsFrame(dir, frame, host, context = null) {
  if (!frame.payload.length || frame.opcode >= 0x8) return;
  let payload = frame.payload;
  try {
    if (frame.rsv1) payload = inflateWebSocketPayload(payload);
    logWs(`[${new Date().toTimeString().slice(0, 8)}] ${dir} frame opcode=${frame.opcode} rsv1=${frame.rsv1 ? 1 : 0} wire=${frame.payload.length} payload=${payload.length} prefix=${payload.subarray(0, 8).toString('hex')}`);
    if (frame.opcode === 1) {
      const text = payload.toString('utf8');
      logWs(`[${new Date().toTimeString().slice(0, 8)}] ${dir} text ${text.slice(0, 600)}`);
      return;
    }
    if (frame.opcode !== 2) return;
    const plain = await decryptAny(new Uint8Array(payload));
    const pkt = BON.decode(plain);
    if (!pkt || !pkt.cmd) return;
    let body = null;
    if (pkt.body instanceof Uint8Array && pkt.body.length) {
      try { body = BON.decode(pkt.body); } catch (_) {}
    }
    const cmd = String(pkt.cmd);
    const n = (wsCmds.get(cmd) || 0) + 1;
    wsCmds.set(cmd, n);
    const bodyStr = body ? JSON.stringify(redactForLog(body)) : '';
    logWs(`[${new Date().toTimeString().slice(0, 8)}] ${dir} ${cmd} seq=${pkt.seq} code=${pkt.code ?? '-'} ${bodyStr.slice(0, 600)}`);
    if (body) log(`🎮 ${dir} ${cmd} ${bodyStr.slice(0, 300)}`);
    if (dir === 'S→C' && /role_getroleinfo|roleinfo|syncresp/i.test(cmd)) {
      rememberRoleIdentity(roleIdentity(body), context);
    }
    if (n === 1) {
      try {
        fs.writeFileSync(WS_CMDS, JSON.stringify(
          [...wsCmds.entries()].map(([c, k]) => ({ cmd: c, count: k })), null, 2));
      } catch (_) {}
    }
  } catch (error) {
    logWs(`[${new Date().toTimeString().slice(0, 8)}] ${dir} decode-error opcode=${frame.opcode} rsv1=${frame.rsv1 ? 1 : 0} wire=${frame.payload.length} error=${error.message}`);
  }
}
/* ---------------- 抓取落盘 ---------------- */
let hits = 0;
function saveCapture(kind, host, msg, body, sharedStamp = '') {
  const stamp = sharedStamp || ts();
  const base = path.join(OUT, `authuser-${stamp}-${kind}`);
  fs.writeFileSync(base + '.bin', body);
  fs.writeFileSync(base + '.meta.json', JSON.stringify({
    host, kind, url: msg.url, status: msg.status,
    headers: msg.headers, bodyLength: body.length,
    savedAt: new Date().toISOString(),
  }, null, 2));
  hits++;
  log(`💾 已保存 ${path.basename(base)}.bin  (${body.length} 字节)`);
  if (kind === 'request') {
    log('   这就是 bin！可以直接拖进 bin-login.html，或 node bin-tool.mjs 处理');
  }
  return { base, stamp };
}

const isAuthUser = (url) => /\/login\/authuser/i.test(url || '');

/* ---------------- MITM 连接 ---------------- */
function handleMitm(tlsSock, host, port, peer) {
  log(`🔓 解密 ${host}:${port}`);
  const pending = [];
  let connectionContext = null;

  const reqSniffer = new Sniffer('request', (msg) => {
    if (VERBOSE) log(`  → ${msg.method} ${host}${redactUrlForLog(msg.url)} (${msg.body.length}B)`);
    if (/\/agent(?:\?|$)/i.test(msg.url || '') && String(msg.headers?.upgrade || '').toLowerCase() === 'websocket') {
      log(`🕸️ WS 握手请求 extensions=${msg.headers?.['sec-websocket-extensions'] || '-'} protocol=${msg.headers?.['sec-websocket-protocol'] || '-'}`);
    }
    // 只认真正带 body 的 POST；OPTIONS 预检 / 0 字节请求一律跳过（否则会自激循环）
    if (isAuthUser(msg.url) && msg.method === 'POST' && msg.body.length > 0) {
      log(`🎯 命中 POST ${msg.url} (${msg.body.length}B)`);
      const saved = saveCapture('request', host, msg, msg.body);
      pending.push(saved);
    } else if (isAuthUser(msg.url)) {
      log(`   ↷ 跳过 ${msg.method} ${msg.url} (${msg.body.length}B)`);
    }
    connectionContext = rememberAgentConnection(msg) || connectionContext;
  });
  const resSniffer = new Sniffer('response', (msg) => {
    if (VERBOSE) log(`  ← ${msg.status} ${host} (${msg.body.length}B)`);
    if (msg.status === 101) {
      log(`🕸️ WS 握手响应 extensions=${msg.headers?.['sec-websocket-extensions'] || '-'} protocol=${msg.headers?.['sec-websocket-protocol'] || '-'}`);
    }
    if (msg.status === 200 && pending.length) {
      const request = pending.shift();
      const b = saveCapture('response', host, msg, msg.body, request.stamp);
      log('   响应体也存下来了，可用于离线验证');
      void b;
    }
  });

  const upstream = tls.connect({
    host, port, servername: host,
    ALPNProtocols: ['http/1.1'],
    rejectUnauthorized: false,
  });

  // 立即接管双向数据（tls.connect 在握手完成前会缓存写入，不能等到 secureConnect 才 pipe，
  // 否则客户端先到的请求体会被嗅探器读走、永远发不出去）
  tlsSock.pipe(upstream);
  upstream.pipe(tlsSock);
  upstream.on('secureConnect', () => {
    log(`   upstream TLS 就绪 (${upstream.getProtocol()})`);
  });
  upstream.on('error', (e) => { log(`   upstream 错误 ${host}: ${e.message}`); tlsSock.destroy(); });
  tlsSock.on('error', (e) => { log(`   client 错误 ${host}: ${e.message}`); upstream.destroy(); });
  upstream.on('close', () => { try { tlsSock.destroy(); } catch (_) {} });
  tlsSock.on('close', () => { try { upstream.destroy(); } catch (_) {} });

  const wsC2S = new WsParser((frame) => onWsFrame('C→S', frame, host, connectionContext));
  const wsS2C = new WsParser((frame) => onWsFrame('S→C', frame, host, connectionContext));
  reqSniffer.onRaw = (c) => wsC2S.push(c);
  resSniffer.onRaw = (c) => wsS2C.push(c);

  tlsSock.on('data', (d) => reqSniffer.push(d));
  upstream.on('data', (d) => resSniffer.push(d));
}

/* ---------------- 代理入口 ---------------- */
// 普通 http:// 请求（非 CONNECT）也转发出去，避免开代理后 http 站点全挂
const server = http.createServer((req, res) => {
  let u;
  try {
    u = new URL(req.url.startsWith('http') ? req.url : `http://${req.headers.host}${req.url}`);
  } catch (_) { res.writeHead(400); res.end(); return; }
  if (VERBOSE) log(`→ http ${req.method} ${u.href}`);
  const up = http.request({
    host: u.hostname, port: u.port || 80, path: u.pathname + u.search,
    method: req.method, headers: req.headers,
  }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', () => { try { res.writeHead(502); res.end(); } catch (_) {} });
  req.pipe(up);
});

server.on('connect', (req, clientSocket, head) => {
  const [host, portStr] = String(req.url || '').split(':');
  const port = Number(portStr || 443);
  if (!host) { clientSocket.destroy(); return; }

  const mitm = host === MITM_SUFFIX || host.endsWith('.' + MITM_SUFFIX) || host.includes(MITM_SUFFIX);
  if (!mitm) {
    const upstream = net.connect(port, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => { try { clientSocket.destroy(); } catch (_) {} });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch (_) {} });
    if (VERBOSE) log(`↔ 直通 ${host}:${port}`);
    return;
  }

  log(`🔗 CONNECT ${host}:${port}`);
  clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head && head.length) { try { clientSocket.unshift(head); } catch (_) {} }
  const tlsServer = tls.createServer({ pfx: PFX_BUF, passphrase: PASS, ALPNProtocols: ['http/1.1'] });
  tlsServer.on('secureConnection', (sock) => handleMitm(sock, host, port, req.socket.remoteAddress));
  tlsServer.on('tlsClientError', (e) => log(`   TLS 握手失败 ${host}: ${e.message}`));
  tlsServer.emit('connection', clientSocket);
});

server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (_) {} });

server.listen(PORT, '127.0.0.1', () => {
  log(`✅ 抓包代理已启动  http://127.0.0.1:${PORT}`);
  log(`   只解密 ${MITM_SUFFIX}，其它站点和游戏平台域名原样直通`);
  log(`   输出目录 ${OUT}`);
  log('   等待流量……（把系统代理指向本端口，然后打开游戏）');
});

process.on('SIGINT', () => {
  log(`退出，共抓到 ${hits} 份报文`);
  process.exit(0);
});
