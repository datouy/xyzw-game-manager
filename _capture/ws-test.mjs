// 端到端测试：本地 WSS + 抓包代理，验证 WS 帧能被解密并识别出命令名
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BON, encryptX, decryptAny } from '../xyzw-build/xyzw-proto.js';

const NODE = process.execPath;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'wstest');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

fs.rmSync(OUT, { recursive: true, force: true });

// ---------- 最小 WS 服务器 ----------
const site = https.createServer({ pfx: fs.readFileSync(path.join(ROOT, 'leaf.pfx')), passphrase: 'xyzw123' });
site.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buf = Buffer.alloc(0);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      let p = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
      if (masked) { const m = buf.subarray(off, off + 4); for (let i = 0; i < p.length; i++) p[i] ^= m[i & 3]; }
      buf = buf.subarray(off + maskLen + len);
      if (opcode === 2) {
        // 回一个 S→C 帧（同样 BON + px 加密）
        const reply = encryptX(BON.encode({ cmd: 'server_push', seq: 2, time: Date.now(), body: BON.encode({ ok: 1 }) }));
        const head = Buffer.from([0x82, reply.length]);
        socket.write(Buffer.concat([head, Buffer.from(reply)]));
      }
    }
  });
});
await new Promise((r) => site.listen(9445, '127.0.0.1', r));
console.log('[site] wss://127.0.0.1:9445 已启动');

// ---------- 代理 ----------
const proxy = execFile(NODE, [path.join(ROOT, 'capture-proxy.mjs'), '--port', '8921', '--mitm', '127.0.0.1', '--out', OUT]);
proxy.stdout.on('data', (d) => process.stdout.write('[proxy] ' + d));
proxy.stderr.on('data', (d) => process.stdout.write('[proxy!] ' + d));
await new Promise((r) => setTimeout(r, 1200));

// ---------- 客户端：CONNECT → TLS → WS 握手 → 发一帧 ----------
const ok = await new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: 8921, method: 'CONNECT', path: '127.0.0.1:9445' });
  req.on('connect', (res, socket) => {
    const s = tls.connect({ socket, servername: '127.0.0.1', rejectUnauthorized: false }, () => {
      const key = crypto.randomBytes(16).toString('base64');
      s.write(
        'GET /agent HTTP/1.1\r\nHost: 127.0.0.1:9445\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      let got = '';
      s.on('data', (d) => {
        got += d.toString('latin1');
        if (got.includes('101') && !s._sent) {
          s._sent = true;
          const payload = encryptX(BON.encode({ cmd: 'test_tower_fight', seq: 7, time: Date.now(), body: BON.encode({ id: 2959 }) }));
          const mask = crypto.randomBytes(4);
          const masked = Buffer.from(payload);
          for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
          const head = Buffer.from([0x82, 0x80 | payload.length]);
          s.write(Buffer.concat([head, mask, masked]));
          setTimeout(() => resolve(true), 800);
        }
      });
    });
    s.on('error', () => resolve(false));
  });
  req.on('error', () => resolve(false));
  req.end();
});

await new Promise((r) => setTimeout(r, 800));
proxy.kill(); site.close();

const wsLog = fs.existsSync(path.join(OUT, 'ws.log')) ? fs.readFileSync(path.join(OUT, 'ws.log'), 'utf8') : '';
const cmds = fs.existsSync(path.join(OUT, 'ws-cmds.json')) ? fs.readFileSync(path.join(OUT, 'ws-cmds.json'), 'utf8') : '';

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS  ' + n); } else { fail++; console.log('FAIL  ' + n + (x ? ' → ' + x : '')); } };
check('客户端 WS 握手成功', ok);
check('抓到 C→S 命令 test_tower_fight', wsLog.includes('test_tower_fight'), wsLog.slice(0, 200));
check('抓到 S→C 推送 server_push', wsLog.includes('server_push'));
check('解析出 body 参数 id=2959', wsLog.includes('2959'));
check('ws-cmds.json 生成了命令清单', cmds.includes('test_tower_fight'), cmds.slice(0, 200));

console.log(`\n== ${pass} pass / ${fail} fail ==`);
if (wsLog) console.log('ws.log:\n' + wsLog);
process.exit(fail ? 1 : 0);
