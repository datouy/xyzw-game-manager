/**
 * Credential storage boundary.
 *
 * Windows uses the local DPAPI background worker. Android uses the native
 * Keystore bridge exposed by the shell. A browser without either bridge keeps
 * credentials in memory only and reports that state to the UI.
 */
import { STANDALONE_MOBILE } from './buildMode.js';

const nativeBridge = () => globalThis.XyzwNativeVault || null;

function bytesToBase64(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function base64ToBuffer(value) {
  const binary = atob(String(value || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

function normalizeLoadedBins(bins) {
  const result = {};
  for (const [key, row] of Object.entries(bins || {})) {
    const encoded = typeof row === 'string' ? row : row?.base64 || row?.valueBase64 || '';
    if (!key || !encoded) continue;
    result[String(key)] = {
      buffer: base64ToBuffer(encoded),
      roleId: String(row?.roleId || ''),
      name: String(row?.name || ''),
      updatedAt: String(row?.updatedAt || ''),
    };
  }
  return result;
}

function serializeBins(bins) {
  const result = {};
  for (const [key, row] of Object.entries(bins || {})) {
    const buffer = row?.buffer || row?.value;
    if (!key || !buffer) continue;
    result[String(key)] = {
      base64: bytesToBase64(buffer),
      roleId: String(row?.roleId || ''),
      name: String(row?.name || ''),
      updatedAt: String(row?.updatedAt || ''),
    };
  }
  return result;
}

function bridgeCall(method, payload) {
  const bridge = nativeBridge();
  if (!bridge || typeof bridge[method] !== 'function') return null;
  const result = bridge[method](JSON.stringify(payload || {}));
  return typeof result === 'string' ? JSON.parse(result) : result;
}

/** Synchronous snapshot used by the Android foreground scheduler. */
export function readNativeCredentialSnapshot() {
  const payload = bridgeCall('load', {});
  if (payload?.ok === false) throw new Error(payload.error || 'Android Keystore 读取失败');
  return {
    accounts: Array.isArray(payload?.accounts) ? payload.accounts : [],
    bins: normalizeLoadedBins(payload?.bins || {}),
  };
}

export function credentialStorageKind() {
  if (nativeBridge()) return 'android-keystore';
  if (!STANDALONE_MOBILE && typeof fetch === 'function') return 'windows-dpapi';
  return 'memory-only';
}

export function isSecureCredentialStorage() {
  return credentialStorageKind() !== 'memory-only';
}

export async function loadSecureCredentials() {
  const kind = credentialStorageKind();
  if (kind === 'android-keystore') {
    const payload = bridgeCall('load', {});
    if (payload?.ok === false) throw new Error(payload.error || 'Android Keystore 读取失败');
    return { kind, accounts: payload?.accounts || [], bins: normalizeLoadedBins(payload?.bins || {}) };
  }
  if (kind === 'windows-dpapi') {
    const response = await fetch('/api/background/credentials', { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.error || `读取本机凭证仓库失败：HTTP ${response.status}`);
      error.code = payload.code || (response.status === 503 ? 'BACKGROUND_UNAVAILABLE' : 'CREDENTIAL_READ_FAILED');
      throw error;
    }
    return { kind, accounts: payload.accounts || [], bins: normalizeLoadedBins(payload.bins || {}) };
  }
  return { kind, accounts: [], bins: {} };
}

export async function saveSecureCredentials({ accounts = [], bins = {}, replace = false }) {
  const kind = credentialStorageKind();
  if (kind === 'android-keystore') {
    const payload = bridgeCall('save', { accounts, bins: serializeBins(bins), replace });
    if (payload?.ok === false) throw new Error(payload.error || 'Android Keystore 写入失败');
    return { kind, ok: true };
  }
  if (kind === 'windows-dpapi') {
    const response = await fetch('/api/background/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accounts, bins: serializeBins(bins), replace }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw new Error(payload.error || `本机凭证仓库写入失败：HTTP ${response.status}`);
    return { kind, ok: true };
  }
  return { kind, ok: false, memoryOnly: true };
}

export async function clearSecureCredentials() {
  const kind = credentialStorageKind();
  if (kind === 'android-keystore') {
    const payload = bridgeCall('clear', {});
    if (payload?.ok === false) throw new Error(payload.error || 'Android Keystore 清理失败');
    return { kind, ok: true };
  }
  if (kind === 'windows-dpapi') {
    const response = await fetch('/api/background/credentials', { method: 'DELETE' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw new Error(payload.error || `本机凭证仓库清理失败：HTTP ${response.status}`);
    return { kind, ok: true };
  }
  return { kind, ok: true, memoryOnly: true };
}
