import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCK_DIR = path.join(__dirname, '_runtime', 'account-locks');
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_TTL_MS = 15 * 60 * 1000;

export { accountIdentity } from './account-identity.js';

function clampTtl(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_TTL_MS;
  return Math.max(30_000, Math.min(MAX_TTL_MS, Math.floor(number)));
}

function lockPath(identity) {
  const digest = createHash('sha256').update(String(identity)).digest('hex');
  return path.join(LOCK_DIR, `${digest}.json`);
}

function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeRecord(fd, record) {
  fs.writeSync(fd, JSON.stringify(record, null, 2));
  fs.fsyncSync(fd);
}

function publicHolder(record = {}) {
  return {
    source: record.source || '其他连接',
    since: record.createdAt || '',
    expiresAt: record.expiresAt || '',
  };
}

export function acquireAccountLock(identity, options = {}) {
  const owner = String(options.owner || '').trim();
  if (!owner) throw new Error('缺少连接租约所有者');
  const ttlMs = clampTtl(options.ttlMs);
  const now = Date.now();
  const file = lockPath(identity);
  fs.mkdirSync(LOCK_DIR, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const current = readRecord(file);
      if (current && current.owner === owner) {
        const renewed = { ...current, source: options.source || current.source, expiresAt: new Date(now + ttlMs).toISOString() };
        fs.writeFileSync(file, JSON.stringify(renewed, null, 2), { mode: 0o600 });
        return { ok: true, renewed: true, owner, identity, expiresAt: renewed.expiresAt };
      }
      const expiresAt = Date.parse(current?.expiresAt || '') || 0;
      if (current && expiresAt > now) {
        return { ok: false, error: '该角色已有连接，已拒绝重复登录', holder: publicHolder(current) };
      }
      try { fs.unlinkSync(file); } catch (_) {}
      continue;
    }

    const record = {
      owner,
      identity,
      source: String(options.source || '本地连接').slice(0, 60),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    try {
      writeRecord(fd, record);
    } catch (error) {
      try { fs.unlinkSync(file); } catch (_) {}
      throw error;
    } finally {
      try { fs.closeSync(fd); } catch (_) {}
    }
    return { ok: true, owner, identity, expiresAt: record.expiresAt };
  }

  return { ok: false, error: '无法获取角色连接锁，请稍后重试' };
}

export function renewAccountLock(identity, owner, ttlMs = DEFAULT_TTL_MS) {
  const file = lockPath(identity);
  const current = readRecord(file);
  if (!current || current.owner !== String(owner || '')) {
    return { ok: false, error: '角色连接锁已失效' };
  }
  const expiresAt = new Date(Date.now() + clampTtl(ttlMs)).toISOString();
  fs.writeFileSync(file, JSON.stringify({ ...current, expiresAt }, null, 2), { mode: 0o600 });
  return { ok: true, expiresAt };
}

export function releaseAccountLock(identity, owner) {
  const file = lockPath(identity);
  const current = readRecord(file);
  if (!current || current.owner !== String(owner || '')) return { ok: false, error: '角色连接锁不属于当前连接' };
  try { fs.unlinkSync(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { ok: true };
}

export function forceReleaseAccountLock(identity) {
  const file = lockPath(identity);
  const current = readRecord(file);
  if (!current) return { ok: true, released: false };
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, released: false };
    throw error;
  }
  return { ok: true, released: true, holder: publicHolder(current) };
}

export function getAccountLockStatus(identity) {
  const current = readRecord(lockPath(identity));
  if (!current || (Date.parse(current.expiresAt || '') || 0) <= Date.now()) return { locked: false };
  return { locked: true, holder: publicHolder(current) };
}

export function createLockOwner(prefix = 'local') {
  return `${prefix}:${process.pid}:${randomUUID()}`;
}
