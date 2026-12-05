#!/usr/bin/env node
/**
 * watch-import.mjs —— 盯着抓包目录，一抓到 bin 就自动：转 Token → 验证登录 → 打开页面入库
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(ROOT, '..');
const BINS = path.join(ROOT, 'bins');
const WEB_BINS = path.join(PROJECT, 'xyzw-build', '_bins');
const CLI = path.join(PROJECT, 'bin-tool.mjs');
const NODE = process.execPath;
const LOG = path.join(BINS, 'import.log');

fs.mkdirSync(BINS, { recursive: true });
fs.mkdirSync(WEB_BINS, { recursive: true });

const seen = new Set();
const log = (m) => {
  const line = `[${new Date().toTimeString().slice(0, 8)}] ${m}`;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (_) {}
};

log('👀 等待抓包结果……（抓到后自动转换 + 验证 + 打开入库页面）');

function processBin(file) {
  const src = path.join(BINS, file);
  const dst = path.join(WEB_BINS, file);
  try { fs.copyFileSync(src, dst); } catch (e) { log('复制到 web 目录失败: ' + e.message); return; }

  log(`📦 发现 ${file} (${fs.statSync(src).size} 字节)，开始转换…`);
  execFile(NODE, [CLI, src, '--save', path.join(BINS, 'tokens.json'), '--print-token'], { timeout: 120000 }, (err, stdout, stderr) => {
    const out = (stdout || '') + (stderr || '');
    try { fs.appendFileSync(LOG, out + '\n'); } catch (_) {}
    console.log(out);
    const okLine = out.split('\n').find((l) => l.includes('登录成功')) || out.split('\n').find((l) => l.includes('已转换'));
    log(okLine ? '✅ ' + okLine.trim() : '⚠️ 转换结果见 import.log');

    const url = `http://127.0.0.1:8123/bin-login.html?bin=/_bins/${encodeURIComponent(file)}`;
    log('🌐 打开入库页面: ' + url);
    try { execFile('cmd', ['/c', 'start', '', url]); } catch (e) { log('打开浏览器失败: ' + e.message); }
  });
}

setInterval(() => {
  let files = [];
  try { files = fs.readdirSync(BINS); } catch (_) { return; }
  for (const f of files) {
    if (!/^authuser-.*-request\.bin$/.test(f)) continue;
    if (seen.has(f)) continue;
    seen.add(f);
    let size = 0;
    try { size = fs.statSync(path.join(BINS, f)).size; } catch (_) {}
    if (size === 0) { log(`↷ 跳过空文件 ${f}`); continue; }
    processBin(f);
  }
}, 1500);
