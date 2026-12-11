import { accountIdentity } from '../../../../../account-identity.js';
import { STANDALONE_MOBILE } from '../../lib/buildMode.js';

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  let payload = {};
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `连接接口返回 ${response.status}`);
  }
  return payload;
}

export function connectionIdentity(account) {
  return accountIdentity(account);
}

export async function loadConnectionStatus(account) {
  const identity = connectionIdentity(account);
  const nativeLease = globalThis.XyzwNativeLease;
  if (nativeLease && typeof nativeLease.status === 'function') {
    const payload = parseNativeLease(nativeLease.status(JSON.stringify({ identity })));
    if (payload?.ok === false) throw new Error(payload.error || '无法读取 Android 账号连接租约');
    return { ...payload, identity, native: true };
  }
  if (STANDALONE_MOBILE) {
    return { ok: true, identity, locked: false, standalone: true };
  }
  const payload = await requestJson(`/api/account-lock/status?identity=${encodeURIComponent(identity)}`);
  return { ...payload, identity };
}

export async function forceReleaseConnection(account) {
  const nativeLease = globalThis.XyzwNativeLease;
  if (nativeLease && typeof nativeLease.forceRelease === 'function') {
    const identity = connectionIdentity(account);
    const payload = parseNativeLease(nativeLease.forceRelease(JSON.stringify({ identity })));
    if (payload?.ok === false) throw new Error(payload.error || '无法释放 Android 账号连接租约');
    return { ...payload, identity, native: true };
  }
  if (STANDALONE_MOBILE) return { ok: true, released: false, standalone: true };
  const identity = connectionIdentity(account);
  const payload = await requestJson('/api/account-lock/force-release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity }),
  });
  return { ...payload, identity };
}

function parseNativeLease(value) {
  if (typeof value !== 'string') return value || {};
  try { return JSON.parse(value); } catch (_) { return { ok: false, error: 'Android 原生账号租约返回了无效 JSON' }; }
}
