#!/usr/bin/env node
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackgroundApi } from './api.mjs';
import { createCredentialProvider } from './credentials.mjs';
import { createBackgroundEngine } from './engine.mjs';
import { createNotifier } from './notifier.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const port = Number(arg('port', 8137));
const stateDir = path.resolve(root, arg('state', path.join('_runtime', 'background')));
const pidFile = path.join(stateDir, 'worker.pid');
const keyFile = path.join(stateDir, 'api.key');
const instanceFile = path.join(stateDir, 'worker.instance.json');
const controlFile = path.join(stateDir, 'worker.control.json');
const paused = argv.includes('--paused');

if (!createCredentialProvider().available) {
  console.error('后台常驻调度目前只支持 Windows DPAPI 凭证仓库');
  process.exit(1);
}

const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const engine = createBackgroundEngine({
  stateDir,
  credentials: createCredentialProvider(),
  notifier: createNotifier(),
});
fs.mkdirSync(stateDir, { recursive: true });

function processAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (_) {
    return false;
  }
}

function claimInstance() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = fs.openSync(instanceFile, 'wx', 0o600);
      fs.writeFileSync(handle, JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() }));
      fs.closeSync(handle);
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let current = null;
      try { current = JSON.parse(fs.readFileSync(instanceFile, 'utf8')); } catch (_) {}
      if (current && processAlive(current.pid)) {
        console.error(`[background] 已有后台实例运行 pid=${current.pid} port=${current.port || '?'}`);
        return false;
      }
      try { fs.unlinkSync(instanceFile); } catch (_) {}
    }
  }
  return false;
}

if (!claimInstance()) process.exit(0);

let apiKey = '';
try { apiKey = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
if (!apiKey) {
  apiKey = randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, apiKey, { encoding: 'utf8', mode: 0o600 });
}
const server = createBackgroundApi(engine, { appVersion: packageVersion, apiKey });
let shuttingDown = false;
let controlTimer = null;

function removeOwnedFile(file) {
  try {
    if (file === instanceFile) {
      const current = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Number(current.pid) !== process.pid) return;
    }
    fs.unlinkSync(file);
  } catch (_) {}
}

function shutdown(reason = 'signal') {
  if (shuttingDown) return;
  shuttingDown = true;
  if (controlTimer) clearInterval(controlTimer);
  console.log(`[background] stopping reason=${reason}`);
  engine.stop().finally(() => {
    server.close(() => {
      removeOwnedFile(pidFile);
      removeOwnedFile(instanceFile);
      removeOwnedFile(controlFile);
      process.exit(0);
    });
  });
}

function readControl() {
  try {
    const value = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
    if (value?.action === 'shutdown' && Number(value.pid) === process.pid) shutdown('control-file');
  } catch (_) {}
}

server.on('error', (error) => {
  console.error(`[background] server error: ${error.message}`);
  removeOwnedFile(pidFile);
  removeOwnedFile(instanceFile);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  controlTimer = setInterval(readControl, 500);
  controlTimer.unref?.();
  const status = paused ? engine.status() : engine.start();
  console.log(`[background] http://127.0.0.1:${port}`);
  console.log(`[background] state=${stateDir} recovered=${status.recovered || 0} paused=${paused}`);
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
