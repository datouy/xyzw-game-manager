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
const ts = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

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
    if (msg && msg.headers && String(msg.headers.upgrade || '').toLowerCase() === 'websocket') {
      this.disabled = true;   // 之后的都是 WS 帧，不解析
      this.buf = Buffer.alloc(0);
    }
    this.onMessage(msg);
  }
}


/* ---------------- WebSocket 帧解析（抓真实游戏命令） ---------------- */
class WsParser {
  constructor(onFrame) { this.onFrame = onFrame; this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    try { this._parse(); } catch (e) { this.buf = Buffer.alloc(0); }
  }
  _parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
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
      this.onFrame({ opcode, payload });
    }
  }
}

const wsCmds = new Map();   // cmd -> 次数
const WS_LOG = path.join(OUT, 'ws.log');
const WS_CMDS = path.join(OUT, 'ws-cmds.json');

function logWs(line) {
  try { fs.appendFileSync(WS_LOG, line + '\n'); } catch (_) {}
}

async function onWsFrame(dir, frame, host) {
  if (frame.opcode !== 2 || !frame.payload.length) return;   // 只处理二进制帧
  try {
    const plain = await decryptAny(new Uint8Array(frame.payload));
    const pkt = BON.decode(plain);
    if (!pkt || !pkt.cmd) return;
    let body = null;
    if (pkt.body instanceof Uint8Array && pkt.body.length) {
      try { body = BON.decode(pkt.body); } catch (_) {}
    }
    const cmd = String(pkt.cmd);
    const n = (wsCmds.get(cmd) || 0) + 1;
    wsCmds.set(cmd, n);
    const bodyStr = body ? JSON.stringify(body) : '';
    logWs(`[${new Date().toTimeString().slice(0, 8)}] ${dir} ${cmd} seq=${pkt.seq} code=${pkt.code ?? '-'} ${bodyStr.slice(0, 600)}`);
    if (body) log(`🎮 ${dir} ${cmd} ${bodyStr.slice(0, 300)}`);
    if (n === 1) {
      try {
        fs.writeFileSync(WS_CMDS, JSON.stringify(
          [...wsCmds.entries()].map(([c, k]) => ({ cmd: c, count: k })), null, 2));
      } catch (_) {}
    }
  } catch (_) { /* 非 BON 帧 */ }
}
/* ---------------- 抓取落盘 ---------------- */
let hits = 0;
function saveCapture(kind, host, msg, body) {
  const stamp = ts();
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
  return base;
}

const isAuthUser = (url) => /\/login\/authuser/i.test(url || '');

/* ---------------- MITM 连接 ---------------- */
function handleMitm(tlsSock, host, port, peer) {
  log(`🔓 解密 ${host}:${port}`);
  const pending = [];

  const reqSniffer = new Sniffer('request', (msg) => {
    if (VERBOSE) log(`  → ${msg.method} ${host}${msg.url} (${msg.body.length}B)`);
    // 只认真正带 body 的 POST；OPTIONS 预检 / 0 字节请求一律跳过（否则会自激循环）
    if (isAuthUser(msg.url) && msg.method === 'POST' && msg.body.length > 0) {
      log(`🎯 命中 POST ${msg.url} (${msg.body.length}B)`);
      const b = saveCapture('request', host, msg, msg.body);
      pending.push(b);
    } else if (isAuthUser(msg.url)) {
      log(`   ↷ 跳过 ${msg.method} ${msg.url} (${msg.body.length}B)`);
    }
  });
  const resSniffer = new Sniffer('response', (msg) => {
    if (VERBOSE) log(`  ← ${msg.status} ${host} (${msg.body.length}B)`);
    if (msg.status === 200 && pending.length && isAuthUser(pending[pending.length - 1])) {
      const b = saveCapture('response', host, msg, msg.body);
      pending.pop();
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

  const wsC2S = new WsParser((frame) => onWsFrame('C→S', frame, host));
  const wsS2C = new WsParser((frame) => onWsFrame('S→C', frame, host));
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
