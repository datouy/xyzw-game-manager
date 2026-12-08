#!/usr/bin/env node
/**
 * bin-tool.mjs —— 把游戏导出的 bin 换成 Token，并可选地验证登录
 *
 * 用法：
 *   node bin-tool.mjs bin-101服-0-123456789-主号.bin
 *   node bin-tool.mjs *.bin --save tokens.json
 *   node bin-tool.mjs 文件.bin --no-verify
 *   node bin-tool.mjs 文件.bin --print-token
 *   node bin-tool.mjs 文件.bin --url http://127.0.0.1:9000/login/authuser?_seq=1   # 测试用
 *
 * 说明：
 *   bin = 游戏客户端登录时发给 POST /login/authuser 的原始请求体。
 *   本脚本原样重放这个请求体，拿到服务端返回的登录数据，补上 sessId/connId/isRestore，
 *   拼成 WebSocket 用的 token（和主程序 bin 导入页的逻辑完全一致）。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { BON, decryptAny, Agent, CLIENT_VERSION } from './xyzw-build/xyzw-proto.js';

if (typeof globalThis.WebSocket === 'undefined') {
  const requireFromFrontend = createRequire(new URL('./xyzw-build/package.json', import.meta.url));
  globalThis.WebSocket = requireFromFrontend('ws');
}

const DEFAULT_URL = 'https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1';

/* ---------------- 参数 ---------------- */
const argv = process.argv.slice(2);
const flags = { verify: true, save: null, printToken: false, url: DEFAULT_URL, response: '' };
const files = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--no-verify') flags.verify = false;
  else if (a === '--print-token') flags.printToken = true;
  else if (a === '--save') flags.save = argv[++i];
  else if (a === '--response') flags.response = argv[++i];
  else if (a === '--url') flags.url = argv[++i];
  else if (a === '-h' || a === '--help') { usage(); process.exit(0); }
  else files.push(a);
}
if (!files.length) { usage(); process.exit(1); }

function usage() {
  console.log(`
bin-tool.mjs —— bin → Token

  node bin-tool.mjs <bin文件...> [选项]

选项：
  --save <文件>     把结果写成 JSON（可直接粘进主程序「手动导入」）
  --response <文件> 直接读取抓包得到的 /login/authuser 响应，不重复请求登录接口
  --no-verify       不连 WebSocket 验证
  --print-token     打印完整 token
  --url <地址>      覆盖接口地址（调试用）
  -h, --help        帮助
`);
}

/* ---------------- 工具 ---------------- */
const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);
function parseBinName(file) {
  const base = path.basename(file);
  const m = base.match(/^bin-(.*?)服-([0-2])-([0-9]{6,12})-(.*)\.bin$/i);
  if (m) return { server: `${m[1]}服`, roleIndex: m[2], roleId: m[3], roleName: m[4], name: `${m[1]}_${m[2]}_${m[4]}` };
  const n = base.replace(/\.bin$/i, '');
  return { server: '', roleIndex: '', roleId: '', roleName: n, name: n };
}

function post(urlStr, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        'User-Agent': 'okhttp/3.12.13',
      },
      timeout: 20000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.end(body);
  });
}

async function responseToToken(responseBody) {
  if (!responseBody.length) throw new Error('接口返回空数据');
  let pkt;
  try {
    pkt = BON.decode(await decryptAny(new Uint8Array(responseBody)));
  } catch (_) {
    pkt = BON.decode(new Uint8Array(responseBody));
  }
  if (!pkt || typeof pkt !== 'object') throw new Error('返回不是 BON 对象');

  let data = pkt;
  if (pkt.body instanceof Uint8Array && pkt.body.length) data = BON.decode(pkt.body) || {};
  const code = Number(pkt.code || data.code || 0);
  const errMsg = pkt.error || data.error;
  if (errMsg || (code && code !== 0)) {
    throw new Error(`服务端返回错误 code=${code} ${errMsg || ''}（bin 失效或抓空了）`);
  }
  if (!data.roleToken && !data.token) throw new Error('返回里没有 roleToken，bin 不对');

  const now = Date.now();
  const sessId = now * 100 + Math.floor(Math.random() * 100);
  const connId = now + Math.floor(Math.random() * 10);
  return { token: JSON.stringify({ ...data, sessId, connId, isRestore: 0 }), data };
}

async function binToToken(buf) {
  const res = await post(flags.url, buf);
  if (res.status !== 200) throw new Error(`接口 HTTP ${res.status}`);
  return responseToToken(res.body);
}

async function verify(token) {
  const agent = new Agent(token, { onLog: () => {} });
  try {
    await agent.connect(20000);
    const r = await agent.send('role_getroleinfo', {
      clientVersion: CLIENT_VERSION, inviteUid: 0,
      platform: 'hortor', platformExt: 'mix', scene: '',
    }, 15000);
    if (r.error) throw new Error('服务端: ' + r.error);
    const b = r.body || {};
    const role = b.role || b;
    return {
      name: role.name || role.roleName || '',
      roleId: role.roleId || role.id || '',
      uid: role.uid || '',
      level: role.level || role.lv || '',
      server: role.serverName || role.server || '',
      raw: b,
    };
  } finally { agent.close(); }
}

/* ---------------- 主流程 ---------------- */
(async () => {
  console.log(`接口: ${flags.url}`);
  console.log(`文件: ${files.length} 个\n`);
  console.log(`${pad('文件', 34)}${pad('角色', 16)}${pad('状态', 10)}备注`);
  console.log('-'.repeat(96));

  const out = [];
  let ok = 0;
  for (const f of files) {
    const meta = parseBinName(f);
    let buf;
    try { buf = fs.readFileSync(f); }
    catch (e) { console.log(`${pad(path.basename(f), 34)}${pad(meta.name, 16)}${pad('读取失败', 10)}${e.message}`); continue; }

    try {
      const { token } = flags.response
        ? await responseToToken(fs.readFileSync(flags.response))
        : await binToToken(buf);
      let note = `token ${token.length} 字符`;
      let status = flags.response ? '已读取响应' : '已转换';
      let roleName = '', serverName = '', roleId = meta.roleId, level = '', verified = false;
      if (flags.verify) {
        try {
          const info = await verify(token);
          verified = true;
          status = '登录成功';
          roleName = info.name || '';
          roleId = String(info.roleId || roleId || '');
          serverName = info.server || '';
          level = info.level || '';
          note = `${roleName || '(无昵称)'} Lv.${level || '-'}${serverName ? ' @' + serverName : ''}`;
        } catch (e) {
          status = '已转换';
          note += ` / 验证失败: ${e.message}`;
        }
      }
      if (!roleId) { try { roleId = String(JSON.parse(token).roleId || ''); } catch (_) {} }
      ok++;
      let uid = '';
      try { uid = String(JSON.parse(token).roleId || ''); } catch (_) {}
      out.push({ name: roleName || meta.name, server: serverName || meta.server, roleId, uid, level, verified, token });
      console.log(`${pad(path.basename(f), 34)}${pad(meta.name, 16)}${pad(status, 10)}${note}`);
      if (flags.printToken) console.log('  token: ' + token);
    } catch (e) {
      console.log(`${pad(path.basename(f), 34)}${pad(meta.name, 16)}${pad('失败', 10)}${e.message}`);
    }
  }

  console.log('-'.repeat(96));
  console.log(`完成：${ok}/${files.length} 成功`);

  if (flags.save && out.length) {
    fs.writeFileSync(flags.save, JSON.stringify(out, null, 2), 'utf8');
    console.log(`\n已写入 ${flags.save}`);
    console.log('用法：打开主程序 → Token 管理 →「手动粘贴」→ 把 token 贴进去；或直接把本文件内容交给脚本批量导入。');
  } else if (out.length && !flags.printToken) {
    console.log('\n提示：加 --print-token 打印完整 token，或 --save tokens.json 存文件。');
  }
})();
