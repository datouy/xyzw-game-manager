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
  if (STANDALONE_MOBILE) {
    return { ok: true, identity, locked: false, standalone: true };
  }
  const payload = await requestJson(`/api/account-lock/status?identity=${encodeURIComponent(identity)}`);
  return { ...payload, identity };
}

export async function forceReleaseConnection(account) {
  if (STANDALONE_MOBILE) return { ok: true, released: false, standalone: true };
  const identity = connectionIdentity(account);
  const payload = await requestJson('/api/account-lock/force-release', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity }),
  });
  return { ...payload, identity };
}
