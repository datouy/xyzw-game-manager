#!/usr/bin/env node
/**
 * salt-daemon.mjs —— 盐罐机器人「只续期、不领罐」常驻守护
 *
 * 行为：
 *   · 每 checkIntervalMin 分钟连一次账号，读 role.bottleHelpers.helperStopTime
 *   · 剩余时间 < renewThresholdMin 时，发 bottlehelper_start{bottleType:-1} 续上
 *   · 时间充足时只读状态，不重复发送启动命令
 *   · 硬性禁止：绝不发送 bottlehelper_claim / bottlehelper_stop
 *
 * 用法：
 *   node salt-daemon.mjs                 # 常驻
 *   node salt-daemon.mjs --once          # 只检查/续期一次就退出
 *   node salt-daemon.mjs --dry           # 只看状态，不发续期命令
 *   node salt-daemon.mjs --interval 60 --threshold 45
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Agent, CLIENT_VERSION, sleep } from './xyzw-build/xyzw-proto.js';
import {
  accountIdentity,
  acquireAccountLock,
  createLockOwner,
  releaseAccountLock,
  renewAccountLock,
} from './account-lock.mjs';

if (typeof globalThis.WebSocket === 'undefined') {
  const requireFromFrontend = createRequire(new URL('./xyzw-build/package.json', import.meta.url));
  globalThis.WebSocket = requireFromFrontend('ws');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

const ONCE = has('once');
const DRY = has('dry');
const INTERVAL_MIN = Number(arg('interval', 60));      // 多久检查一次
const THRESHOLD_MIN = Number(arg('threshold', 45));    // 剩余多少分钟就续
const TOKENS_FILE = arg('tokens', path.join(__dirname, 'xyzw-build', '_bins', 'tokens.json'));
const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'salt-daemon.log');

/** 只允许这两个命令，从代码层面保证不会误领 */
const HANGUP_CMD = arg('hangup-cmd', '');              // 挂机加钟命令（抓到后填进来）
const HANGUP_THRESHOLD_MIN = Number(arg('hangup-threshold', 30));
const ALLOWED = new Set(['role_getroleinfo', 'bottlehelper_start', ...(HANGUP_CMD ? [HANGUP_CMD] : [])]);
const FORBIDDEN = new Set(['bottlehelper_claim', 'bottlehelper_stop']);
const LOCK_TTL_MS = 5 * 60 * 1000;
const LOCK_RENEW_MS = 60 * 1000;
const DAEMON_OWNER = createLockOwner('salt-daemon');

fs.mkdirSync(LOG_DIR, { recursive: true });

function log(level, msg) {
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] [${level}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (_) {}
}

function loadAccounts() {
  const raw = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter((x) => x && x.token).map((x) => ({
    name: x.name || x.roleName || '未命名',
    token: x.token,
    roleId: x.roleId || '',
  }));
}

async function sendSafe(agent, cmd, body, timeout) {
  if (agent.lockLeaseLost?.()) throw new Error('角色连接租约已失效，停止发送命令');
  if (FORBIDDEN.has(cmd)) throw new Error(`拒绝发送 ${cmd}：本守护只续期，不领罐`);
  if (!ALLOWED.has(cmd)) throw new Error(`未授权命令 ${cmd}`);
  return agent.send(cmd, body, timeout);
}

/** 从响应里抽盐罐状态 */
function parseBottle(body) {
  const role = (body && body.role) || body || {};
  const bh = role.bottleHelpers || {};
  const pots = bh.bottleHelper || {};
  const now = Math.floor(Date.now() / 1000);
  const stop = Number(bh.helperStopTime || 0);
  const list = Object.keys(pots).map((k) => {
    const p = pots[k] || {};
    return {
      type: p.bottleType,
      state: p.helperState,
      start: p.startTime,
      stop: p.stopTime,
      end: p.endTime,
      obtainCnt: p.obtainCnt,
    };
  });
  return {
    helperStopTime: stop,
    remainSec: stop ? stop - now : 0,
    remainText: stop ? fmtDur(stop - now) : '未知',
    pots: list,
  };
}

function fmtDur(sec) {
  if (sec <= 0) return '已到期';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s`;
}

/** 处理单个账号 */
async function handleAccount(acc) {
  log('INFO', `—— ${acc.name} ——`);
  const identity = accountIdentity(acc);
  const lease = acquireAccountLock(identity, {
    owner: DAEMON_OWNER,
    ttlMs: LOCK_TTL_MS,
    source: '盐罐守护',
  });
  if (!lease.ok) {
    const holder = lease.holder;
    log('WARN', `  跳过：该角色已有连接${holder?.source ? `（${holder.source}）` : ''}`);
    return;
  }

  let leaseLost = false;
  const renewTimer = setInterval(() => {
    const renewed = renewAccountLock(identity, DAEMON_OWNER, LOCK_TTL_MS);
    if (!renewed.ok) {
      leaseLost = true;
      log('ERR', '  角色连接租约续期失败，停止发送后续命令');
    }
  }, LOCK_RENEW_MS);
  const agent = new Agent(acc.token, { onLog: () => {} });
  agent.lockLeaseLost = () => leaseLost;
  try {
    await agent.connect(25000);
    const info = await sendSafe(agent, 'role_getroleinfo', {
      clientVersion: CLIENT_VERSION, inviteUid: 0, platform: 'hortor', platformExt: 'mix', scene: '',
    }, 20000);

    if (info.code !== 0) throw new Error(`role_getroleinfo 失败 code=${info.code} ${info.error || ''}`);
    const role = (info.body && info.body.role) || {};
    let st = parseBottle(info.body);
    log('INFO', `${role.name || acc.name} Lv.${role.level || '?'} | 机器人剩余 ${st.remainText}`);
    log('INFO', `  罐子: ${st.pots.map((p) => `[${p.type}] state=${p.state} 已收=${p.obtainCnt}`).join('  ')}`);

    // ---- 挂机 ----
    const hu = role.hangUp || {};
    const slots = (hu.helpFriend || []).map((f) => Number(f.helpTime || 0));
    const slotSum = slots.reduce((a, b) => a + b, 0);
    const slotMax = slots.length * 7200;
    log('INFO', `  挂机: 累计 ${fmtDur(Number(hu.hangUpTime || 0))} | 加钟位 ${slots.join('/')} 合计 ${fmtDur(slotSum)} / 上限 ${fmtDur(slotMax)}`);
    if (HANGUP_CMD) {
      const slotLeft = slotMax - slotSum;
      if (slotLeft > HANGUP_THRESHOLD_MIN * 60) {
        log('INFO', `  挂机加钟位还差 ${fmtDur(slotLeft)}，发送 ${HANGUP_CMD}`);
        for (let k = 0; k < 5; k++) {
          try {
            const r2 = await sendSafe(agent, HANGUP_CMD, { isSkipShareCard: true, type: 2 }, 12000);
            if (r2.code !== 0) { log('WARN', `  加钟返回 code=${r2.code} ${r2.error || ''}`); break; }
            log('OK', `  加钟第 ${k + 1} 次成功`);
          } catch (e) { log('WARN', '  加钟失败: ' + e.message); break; }
          await sleep(2000);
        }
      } else {
        log('INFO', `  挂机加钟位充足，跳过`);
      }
    } else if (slotSum < slotMax) {
      log('WARN', `  挂机加钟位未满（差 ${fmtDur(slotMax - slotSum)}），但还没抓到加钟命令，跳过`);
    }

    const needRenew = st.remainSec < THRESHOLD_MIN * 60;
    if (DRY) { log('INFO', needRenew ? '  (dry) 该续期了，但 --dry 不发命令' : '  (dry) 时间还够'); return; }

    if (!needRenew) {
      log('INFO', `  剩余超过 ${THRESHOLD_MIN} 分钟，不发送续期命令`);
      return;
    }

    log('INFO', `  剩余不足 ${THRESHOLD_MIN} 分钟，发送续期`);
    const before = st.helperStopTime;
    const r = await sendSafe(agent, 'bottlehelper_start', { bottleType: -1 }, 15000);
    if (r.code !== 0) { log('WARN', `  续期返回错误 code=${r.code} ${r.error || ''}`); return; }
    st = parseBottle(r.body);
    const delta = st.helperStopTime - before;
    if (delta > 0) log('OK', `  续期成功：+${fmtDur(delta)}，剩余 ${st.remainText}`);
    else log('INFO', `  无需续期（仍在运行）：剩余 ${st.remainText}`);
    log('INFO', `  罐子未领取，obtainCnt=${st.pots.map((p) => p.obtainCnt).join('/')}`);
  } catch (e) {
    log('ERR', `  ${acc.name} 失败: ${e.message}`);
  } finally {
    clearInterval(renewTimer);
    agent.close();
    try { releaseAccountLock(identity, DAEMON_OWNER); } catch (_) {}
  }
}

async function round() {
  let accs = [];
  try { accs = loadAccounts(); }
  catch (e) { log('ERR', '读取账号失败: ' + e.message + '（检查 ' + TOKENS_FILE + '）'); return; }

  log('INFO', `===== 第 ${round.n = (round.n || 0) + 1} 轮，${accs.length} 个账号 =====`);
  for (const a of accs) {
    await handleAccount(a);
    await sleep(3000);
  }
}

if (ONCE) {
  await round();
  log('INFO', '单次执行完成');
  process.exit(0);
}

log('INFO', `盐罐续期守护启动｜检查间隔 ${INTERVAL_MIN} 分钟｜续期阈值 ${THRESHOLD_MIN} 分钟｜账号文件 ${TOKENS_FILE}`);
log('INFO', '本进程只发送 role_getroleinfo / bottlehelper_start，绝不领罐');

await round();
setInterval(() => { round().catch((e) => log('ERR', '轮次异常: ' + e.message)); }, INTERVAL_MIN * 60 * 1000);
