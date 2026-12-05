// 自测：本地 HTTPS 服务 + 抓包代理，验证 POST /login/authuser 的请求体能被落盘
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const NODE = process.execPath;
const ROOT = 'D:/chat/wx/xwechat_files/wxid_m50yoq16e8ju22_1d86/msg/file/2026-11/XYZW游戏管理系统/_capture';
const OUT = path.join(ROOT, 'testbins');

// 1) 起一个假的 HTTPS 站点（证书随便，反正客户端 rejectUnauthorized=false）
const pfx = fs.readFileSync(path.join(ROOT, 'leaf.pfx'));
const site = https.createServer({ pfx, passphrase: 'xyzw123' }, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    console.log(`[site] ${req.method} ${req.url} <- ${body.length}B: ${body.toString().slice(0, 40)}`);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 6 });
    res.end(Buffer.from('RESPOK'));
  });
});
await new Promise((r) => site.listen(9443, '127.0.0.1', r));
console.log('[site] https://127.0.0.1:9443 已启动');

// 2) 起代理（只解密 127.0.0.1，输出到 testbins）
fs.rmSync(OUT, { recursive: true, force: true });
const proxy = execFile(NODE, [path.join(ROOT, 'capture-proxy.mjs'), '--port', '8917', '--mitm', '127.0.0.1', '--out', OUT, '--verbose']);
proxy.stdout.on('data', (d) => process.stdout.write('[proxy] ' + d));
proxy.stderr.on('data', (d) => process.stdout.write('[proxy!] ' + d));
await new Promise((r) => setTimeout(r, 1200));

// 3) 客户端走 CONNECT 打过去
const BODY = Buffer.from('HELLO-BIN-PAYLOAD-123');
const ok = await new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: 8917, method: 'CONNECT', path: '127.0.0.1:9443' });
  req.on('connect', (res, socket) => {
    const s = tls.connect({ socket, servername: '127.0.0.1', rejectUnauthorized: false }, () => {
      s.write(`POST /login/authuser?_seq=1 HTTP/1.1\r\nHost: 127.0.0.1:9443\r\nContent-Type: application/octet-stream\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n\r\n`);
      s.write(BODY);
    });
    let out = '';
    s.on('data', (d) => { out += d.toString(); });
    s.on('close', () => resolve(out.includes('RESPOK')));
    s.on('error', () => resolve(false));
  });
  req.on('error', () => resolve(false));
  req.end();
});

await new Promise((r) => setTimeout(r, 600));

// 4) 校验落盘结果
const files = fs.existsSync(OUT) ? fs.readdirSync(OUT) : [];
const reqFile = files.find((f) => f.includes('-request.bin'));
const saved = reqFile ? fs.readFileSync(path.join(OUT, reqFile)) : null;

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS  ' + n); } else { fail++; console.log('FAIL  ' + n + (x ? ' → ' + x : '')); } };
check('客户端收到上游响应（隧道通）', ok);
check('落盘了 request.bin', !!reqFile, files.join(','));
check('落盘内容 == 发送的 body', saved && saved.equals(BODY), saved ? saved.toString() : 'null');
const metaFile = files.find((f) => f.includes('-request.meta.json'));
check('meta.json 有 url/host', metaFile && fs.readFileSync(path.join(OUT, metaFile), 'utf8').includes('/login/authuser'));

proxy.kill();
site.close();
console.log(`\n== ${pass} pass / ${fail} fail ==`);
process.exit(fail ? 1 : 0);
