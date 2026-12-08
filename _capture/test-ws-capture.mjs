import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BON, encryptX, decryptAny } from '../xyzw-build/xyzw-proto.js';

const require = createRequire(new URL('../xyzw-build/package.json', import.meta.url));
const { WebSocketServer } = require('ws');

const here = path.dirname(fileURLToPath(import.meta.url));
const upstreamPort = 9445;
const proxyPort = 8897;
const outDir = path.join(here, 'test-ws-out');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const https = await import('node:https');
const server = https.createServer({
  pfx: fs.readFileSync(path.join(here, 'leaf.pfx')),
  passphrase: 'xyzw123',
});
const wss = new WebSocketServer({ server, perMessageDeflate: true });
wss.on('connection', (socket) => {
  socket.on('message', async (message) => {
    try {
      const packet = BON.decode(await decryptAny(new Uint8Array(message)));
      if (packet?.cmd !== 'role_getroleinfo') return;
      const body = BON.encode({
        role: {
          roleId: 12345678,
          uid: 63699057,
          name: '测试角色',
          serverName: '5717服',
          level: 6000,
        },
      });
      socket.send(encryptX(BON.encode({ cmd: 'role_getroleinfo', seq: 1, code: 0, body })));
    } catch (error) {
      console.error('upstream decode failed', error.message);
    }
  });
});
await new Promise((resolve) => server.listen(upstreamPort, '127.0.0.1', resolve));

const proxy = spawn(process.execPath, [
  path.join(here, 'capture-proxy.mjs'),
  '--port', String(proxyPort),
  '--mitm', 'localhost',
  '--out', outDir,
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
proxy.stdout.on('data', (chunk) => process.stderr.write(`[proxy] ${chunk}`));
proxy.stderr.on('data', (chunk) => process.stderr.write(`[proxy-err] ${chunk}`));
await new Promise((resolve) => setTimeout(resolve, 500));

function readUntil(socket, marker, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${marker}`)), timeoutMs);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const index = buffer.indexOf(marker);
      if (index < 0) return;
      clearTimeout(timer);
      socket.off('data', onData);
      resolve({ head: buffer.subarray(0, index + marker.length), rest: buffer.subarray(index + marker.length) });
    };
    socket.on('data', onData);
  });
}

function maskedFrame(payload, opcode = 2) {
  const data = Buffer.from(payload);
  const length = data.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(length);
  for (let i = 0; i < length; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

let tunnel;
let proxyResult;
try {
  tunnel = net.connect(proxyPort, '127.0.0.1');
  await new Promise((resolve, reject) => {
    tunnel.once('connect', resolve);
    tunnel.once('error', reject);
  });
  tunnel.write(`CONNECT localhost:${upstreamPort} HTTP/1.1\r\nHost: localhost:${upstreamPort}\r\n\r\n`);
  const connectReply = await readUntil(tunnel, Buffer.from('\r\n\r\n'));
  if (!connectReply.head.toString('latin1').includes(' 200 ')) throw new Error('CONNECT failed');

  const secure = tls.connect({ socket: tunnel, servername: 'localhost', rejectUnauthorized: false });
  await new Promise((resolve, reject) => {
    secure.once('secureConnect', resolve);
    secure.once('error', reject);
  });
  const token = JSON.stringify({ roleToken: 'test-role-token', sessId: 179671000000001, connId: 1796710000001, isRestore: 0 });
  const key = crypto.randomBytes(16).toString('base64');
  secure.write([
    `GET /agent?p=${encodeURIComponent(token)}&e=x HTTP/1.1`,
    `Host: localhost:${upstreamPort}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits',
    'User-Agent: Mozilla/5.0 MicroMessenger MiniProgram',
    '\r\n',
  ].join('\r\n'));
  const upgradeReply = await readUntil(secure, Buffer.from('\r\n\r\n'));
  const upgradeText = upgradeReply.head.toString('latin1');
  if (!upgradeText.includes(' 101 ')) throw new Error(`upgrade failed: ${upgradeText}`);
  if (!/sec-websocket-extensions:\s*permessage-deflate/i.test(upgradeText)) {
    throw new Error('server did not negotiate permessage-deflate');
  }

  const request = encryptX(BON.encode({
    cmd: 'role_getroleinfo',
    seq: 1,
    ack: 0,
    body: BON.encode({ clientVersion: '2.1.5-wx' }),
  }));
  secure.write(maskedFrame(request));
  await new Promise((resolve) => setTimeout(resolve, 1200));

  const accounts = JSON.parse(fs.readFileSync(path.join(outDir, 'live-accounts.json'), 'utf8'));
  const wsLog = fs.readFileSync(path.join(outDir, 'ws.log'), 'utf8');
  proxyResult = {
    accounts,
    parsedCompressedFrame: /rsv1=1/.test(wsLog),
    parsedRoleCommand: /role_getroleinfo/.test(wsLog),
  };
  console.log(JSON.stringify(proxyResult, null, 2));
} finally {
  try { tunnel?.destroy(); } catch {}
  proxy.kill();
  await new Promise((resolve) => server.close(resolve));
  wss.close();
  fs.rmSync(outDir, { recursive: true, force: true });
}

if (!proxyResult?.accounts?.some((row) => row.roleId === '12345678' && row.name === '测试角色')) {
  process.exitCode = 1;
}
