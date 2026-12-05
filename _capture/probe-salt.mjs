/**
 * 探测盐罐机器人的真实数据结构 + 续期命令行为
 * 只做：role_getroleinfo（读状态）、bottlehelper_start（续期）
 * 绝不调用 bottlehelper_claim（领罐子）
 */
import fs from 'node:fs';
import { Agent, CLIENT_VERSION } from '../xyzw-build/xyzw-proto.js';

const TOKENS = 'D:/chat/wx/xwechat_files/wxid_m50yoq16e8ju22_1d86/msg/file/2026-11/XYZW游戏管理系统/xyzw-build/_bins/tokens.json';
const raw = JSON.parse(fs.readFileSync(TOKENS, 'utf8'));
const item = Array.isArray(raw) ? raw[0] : raw;

const log = (...a) => console.log(...a);

function findKeys(obj, re, path = '', out = [], depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return out;
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    const p = path ? path + '.' + k : k;
    if (re.test(k)) out.push([p, v]);
    if (v && typeof v === 'object') findKeys(v, re, p, out, depth + 1);
  }
  return out;
}

const agent = new Agent(item.token, { onLog: () => {} });
await agent.connect(20000);
log('WS 已连接');

const info = await agent.send('role_getroleinfo', {
  clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
}, 20000);

log('code:', info.code, 'error:', info.error || '(none)');
const role = (info.body && info.body.role) || info.body || {};
log('角色:', role.name, 'Lv.' + role.level);

const hits = findKeys(info.body, /bottle|salt|jar|罐/i);
log('\n=== 含 bottle/salt/jar 的字段 ===');
if (!hits.length) log('(没找到，打印 role 顶层字段)');
for (const [p, v] of hits.slice(0, 40)) {
  log(' ', p, '=', typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : v);
}

log('\n=== role 顶层字段 ===');
log(Object.keys(role).join(', '));

// 原始 JSON 存一份，方便后面查
fs.writeFileSync('D:/chat/qq/_xyzw_apk/role-info.json', JSON.stringify(info.body, (k, v) => (v instanceof Uint8Array ? `[BIN ${v.length}]` : v), 2));
log('\n完整响应已存 D:/chat/qq/_xyzw_apk/role-info.json');

// 续期：只发 start，不发 claim
log('\n=== 发送 bottlehelper_start{bottleType:-1} ===');
try {
  const r = await agent.send('bottlehelper_start', { bottleType: -1 }, 15000);
  log('code:', r.code, 'error:', r.error || '(none)');
  log('body:', JSON.stringify(r.body));
} catch (e) {
  log('失败:', e.message);
}

agent.close();
process.exit(0);
