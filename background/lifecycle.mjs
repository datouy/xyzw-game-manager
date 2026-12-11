#!/usr/bin/env node
/**
 * Start, inspect and stop the persistent Windows worker without coupling its
 * lifetime to the page server or a console window.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_BACKGROUND_PORT = 8137;
export const DEFAULT_BACKGROUND_STATE = path.join(root, '_runtime', 'background');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function processAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (_) {
    return false;
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function statePaths(stateDir) {
  return {
    stateDir,
    keyFile: path.join(stateDir, 'api.key'),
    pidFile: path.join(stateDir, 'worker.pid'),
    instanceFile: path.join(stateDir, 'worker.instance.json'),
    controlFile: path.join(stateDir, 'worker.control.json'),
    logFile: path.join(stateDir, 'worker.log'),
  };
}

export async function probeBackgroundWorker({
  port = DEFAULT_BACKGROUND_PORT,
  stateDir = DEFAULT_BACKGROUND_STATE,
  timeoutMs = 1200,
} = {}) {
  const paths = statePaths(path.resolve(stateDir));
  const apiKey = String(fs.existsSync(paths.keyFile) ? fs.readFileSync(paths.keyFile, 'utf8') : '').trim();
  if (!apiKey) return { ok: false, reason: 'missing-key' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/background/status`, {
      headers: { 'x-xyzw-background-key': apiKey },
      cache: 'no-store',
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) return { ok: false, reason: `http-${response.status}` };
    return { ok: true, status: payload };
  } catch (error) {
    return { ok: false, reason: error?.name === 'AbortError' ? 'timeout' : 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

export async function startBackgroundWorker({
  port = DEFAULT_BACKGROUND_PORT,
  stateDir = DEFAULT_BACKGROUND_STATE,
  nodePath = process.execPath,
  workerScript = path.join(root, 'background', 'worker.mjs'),
  env = process.env,
  paused = false,
  waitMs = 15_000,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') return { ok: false, skipped: true, reason: '后台常驻调度目前只支持 Windows DPAPI' };
  const paths = statePaths(path.resolve(stateDir));
  fs.mkdirSync(paths.stateDir, { recursive: true });
  const existing = await probeBackgroundWorker({ port, stateDir: paths.stateDir });
  if (existing.ok) return { ok: true, alreadyRunning: true, pid: Number(readJson(paths.pidFile) || 0), status: existing.status };

  const instance = readJson(paths.instanceFile);
  if (instance && processAlive(instance.pid)) {
    return { ok: false, reason: `后台端口 ${port} 已被另一个进程占用`, pid: Number(instance.pid) };
  }
  try { fs.unlinkSync(paths.instanceFile); } catch (_) {}

  const log = fs.openSync(paths.logFile, 'a');
  const args = [workerScript, '--port', String(port), '--state', paths.stateDir];
  if (paused) args.push('--paused');
  const child = spawn(nodePath, args, {
    cwd: root,
    env: { ...env },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  fs.closeSync(log);

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const probe = await probeBackgroundWorker({ port, stateDir: paths.stateDir });
    if (probe.ok) return { ok: true, alreadyRunning: false, pid: Number(readJson(paths.pidFile) || child.pid || 0), status: probe.status };
    if (child.exitCode !== null) break;
    await sleep(250);
  }
  return { ok: false, reason: '后台服务启动超时，请查看 worker.log', pid: Number(child.pid || 0), logFile: paths.logFile };
}

export async function stopBackgroundWorker({
  stateDir = DEFAULT_BACKGROUND_STATE,
  waitMs = 10_000,
} = {}) {
  const paths = statePaths(path.resolve(stateDir));
  const pid = Number(readJson(paths.pidFile) || readJson(paths.instanceFile)?.pid || 0);
  if (!pid || !processAlive(pid)) {
    for (const file of [paths.pidFile, paths.instanceFile, paths.controlFile]) {
      try { fs.unlinkSync(file); } catch (_) {}
    }
    return { ok: true, stopped: false, reason: 'not-running' };
  }
  fs.mkdirSync(paths.stateDir, { recursive: true });
  const temporary = `${paths.controlFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ action: 'shutdown', pid, requestedAt: new Date().toISOString() }));
  fs.renameSync(temporary, paths.controlFile);
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && processAlive(pid)) await sleep(200);
  if (processAlive(pid)) {
    try { process.kill(pid, 'SIGTERM'); } catch (_) {}
    const forceDeadline = Date.now() + 3000;
    while (Date.now() < forceDeadline && processAlive(pid)) await sleep(100);
  }
  const stopped = !processAlive(pid);
  if (stopped) {
    for (const file of [paths.pidFile, paths.instanceFile, paths.controlFile]) {
      try { fs.unlinkSync(file); } catch (_) {}
    }
  }
  return { ok: stopped, stopped, pid, reason: stopped ? '' : '后台服务未在限定时间内停止' };
}

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

async function main() {
  const command = process.argv[2] || 'status';
  const port = Number(option('port', DEFAULT_BACKGROUND_PORT));
  const stateDir = path.resolve(option('state', DEFAULT_BACKGROUND_STATE));
  let result;
  if (command === 'start') result = await startBackgroundWorker({ port, stateDir, paused: process.argv.includes('--paused') });
  else if (command === 'stop') result = await stopBackgroundWorker({ stateDir });
  else result = await probeBackgroundWorker({ port, stateDir });
  console.log(JSON.stringify(result));
  process.exitCode = result.ok || ['not-running', 'offline', 'missing-key'].includes(result.reason) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message || String(error) }));
    process.exitCode = 1;
  });
}
