import { binToToken, verifyToken } from './binTool.js';
import { applyBackup, createBackup } from '../shared/backup.js';
import { createCredentialSession } from './credential-session.js';
import {
  clearSecureCredentials,
  credentialStorageKind,
  loadSecureCredentials,
  saveSecureCredentials,
} from './credentialStore.js';
import { AUTOMATION_SETTINGS_KEY, saveAutomationSettings } from '../admin/lib/automationSettings.js';

export const LS_KEY = 'gameTokens';
export const DB_NAME = 'xyzw_token_db';
export const BACKUP_SETTINGS_KEYS = Object.freeze([
  'theme',
  'user',
  'xyzwAutomationSettingsV1',
  'xyzwTaskPlansV1',
  'xyzwTaskPlanActiveV1',
  'xyzwTaskSelectionV1',
  'xyzwTaskSelectedAccountsV1',
  'xyzwExecutionAccountsV1',
  'xyzwCatchupSelectedAccountsV1',
  'xyzwArenaCountV1',
  'xyzwTaskStandardRevision',
  'xyzwBlackMarketConfigV3',
  'xyzwHangupScheduleV1',
  'xyzwLegacyScheduleV1',
  'xyzwSaltScheduleV1',
  'xyzwRunHistoryV1',
]);

const TOKEN_REFRESH_COOLDOWN_MS = 45_000;
const tokenRefreshInFlight = new Map();
const tokenRefreshFailures = new Map();
const statusListeners = new Set();

function browserStorage() {
  return globalThis.localStorage || null;
}

function normalizedRoleId(value) {
  const text = String(value || '').trim();
  return text && !text.startsWith('pending:') ? text : '';
}

function isPlaceholderName(value) {
  const text = String(value || '').trim();
  return !text || /^authuser-/i.test(text) || /^角色\s+\d+$/i.test(text) || text === '未命名' || text === '待识别角色';
}

function accountTime(account) {
  return Date.parse(account?.updatedAt || account?.lastUsed || account?.at || account?.createdAt || '') || 0;
}

function nameScore(account) {
  if (isPlaceholderName(account?.name)) return 0;
  if (account?.nameSource === 'game' || account?.verified === true) return 3;
  if (account?.nameSource === 'manual') return 2;
  return 1;
}

export function roleIdFromAccount(account) {
  return normalizedRoleId(account?.roleId);
}

export function uidFromAccount(account) {
  return String(account?.uid || roleIdOf(account?.token) || '').trim();
}

export function mergeTokenRecords(records) {
  const grouped = new Map();
  for (const raw of Array.isArray(records) ? records : []) {
    if (!raw || typeof raw !== 'object') continue;
    const roleId = roleIdFromAccount(raw);
    const uid = uidFromAccount(raw);
    const key = roleId
      ? `role:${roleId}`
      : uid
        ? `uid:${uid}`
        : raw.id
          ? `id:${raw.id}`
          : `name:${raw.name || ''}`;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, { ...raw, roleId: roleId || raw.roleId || '', uid });
      continue;
    }

    const latest = accountTime(raw) >= accountTime(current) ? raw : current;
    const older = latest === raw ? current : raw;
    const named = [current, raw]
      .filter((item) => !isPlaceholderName(item.name))
      .sort((a, b) => nameScore(b) - nameScore(a) || accountTime(b) - accountTime(a))[0];
    const withServer = [current, raw].find((item) => String(item.server || '').trim()) || latest;
    grouped.set(key, {
      ...older,
      ...latest,
      id: roleId || older.id || latest.id,
      roleId: roleId || latest.roleId || older.roleId || '',
      uid: latest.uid || older.uid || uid,
      name: named?.name || latest.name || older.name || '',
      nameSource: named?.nameSource || latest.nameSource || older.nameSource || '',
      server: latest.server || withServer.server || older.server || '',
      token: latest.token || older.token || '',
      level: latest.level || older.level || 1,
      verified: Boolean(latest.verified || older.verified),
      createdAt: older.createdAt || latest.createdAt || '',
      updatedAt: latest.updatedAt || older.updatedAt || new Date().toISOString(),
    });
  }
  return [...grouped.values()].sort((a, b) => accountTime(b) - accountTime(a));
}

function uniqueStrings(values) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

function stableBinKey(account) {
  const roleId = roleIdFromAccount(account);
  if (roleId) return `role:${roleId}`;
  const name = String(account?.name || '').trim();
  if (name) return `name:${name}`;
  const uid = uidFromAccount(account);
  return uid ? `uid:${uid}` : '';
}

function binCandidates(account) {
  const name = String(account?.name || '').trim();
  return uniqueStrings([
    account?.binKey,
    stableBinKey(account),
    name,
    name ? `name:${name}` : '',
  ]);
}

function tokenRefreshKey(account) {
  return roleIdFromAccount(account)
    || uidFromAccount(account)
    || String(account?.id || account?.name || '').trim();
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbTransactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

async function normalizeBinBuffer(value) {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return value.byteLength ? value : null;
  if (ArrayBuffer.isView(value)) {
    const buffer = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return buffer.byteLength ? buffer : null;
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const buffer = await value.arrayBuffer();
    return buffer.byteLength ? buffer : null;
  }
  return null;
}

function bytesToBase64(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function base64ToBuffer(value) {
  const binary = atob(String(value || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

function readAllFromStore(store) {
  return idbRequest(store.getAll());
}

function readSettings() {
  const storage = browserStorage();
  const settings = {};
  if (!storage) return settings;
  for (const key of BACKUP_SETTINGS_KEYS) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    try { settings[key] = JSON.parse(raw); } catch (_) { settings[key] = raw; }
  }
  return settings;
}

function writeSettings(settings, { replace = false } = {}) {
  const storage = browserStorage();
  if (!storage) return;
  if (replace) {
    for (const key of BACKUP_SETTINGS_KEYS) storage.removeItem(key);
  }
  for (const [key, value] of Object.entries(settings || {})) {
    if (!BACKUP_SETTINGS_KEYS.includes(key)) continue;
    if (key === AUTOMATION_SETTINGS_KEY) {
      saveAutomationSettings(value);
      continue;
    }
    storage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
}

export function openTokenDb({ create = true } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }

    const open = () => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (create && !db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
        if (create && !db.objectStoreNames.contains('gameTokens')) db.createObjectStore('gameTokens', { keyPath: 'roleId' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    };

    if (!create && indexedDB.databases) {
      indexedDB.databases()
        .then((databases) => {
          if (databases.some((database) => database.name === DB_NAME)) open();
          else resolve(null);
        })
        .catch(open);
      return;
    }
    open();
  });
}

function readLegacyLocalAccounts() {
  const storage = browserStorage();
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(LS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function readLegacyState() {
  const db = await openTokenDb({ create: false });
  if (!db) return { accounts: readLegacyLocalAccounts(), bins: [] };
  try {
    const stores = ['kv', 'gameTokens'].filter((name) => db.objectStoreNames.contains(name));
    if (!stores.length) return { accounts: readLegacyLocalAccounts(), bins: [] };
    const tx = db.transaction(stores, 'readonly');
    const bins = stores.includes('kv') ? await readAllFromStore(tx.objectStore('kv')) : [];
    const tokenRows = stores.includes('gameTokens') ? await readAllFromStore(tx.objectStore('gameTokens')) : [];
    const indexedAccounts = (Array.isArray(tokenRows) ? tokenRows : []).map((row) => ({
      id: row?.roleId || row?.id || '',
      roleId: row?.roleId || '',
      name: row?.roleName || row?.name || '',
      server: row?.server || '',
      token: row?.token || '',
      createdAt: row?.createdAt || '',
      updatedAt: row?.updatedAt || row?.createdAt || '',
      verified: true,
      nameSource: 'game',
    })).filter((row) => row.token);
    return {
      accounts: mergeTokenRecords([...readLegacyLocalAccounts(), ...indexedAccounts]),
      bins: Array.isArray(bins) ? bins : [],
    };
  } finally {
    db.close();
  }
}

async function clearLegacyState() {
  browserStorage()?.removeItem(LS_KEY);
  const db = await openTokenDb({ create: false });
  if (!db) return;
  try {
    const stores = ['kv', 'gameTokens'].filter((name) => db.objectStoreNames.contains(name));
    if (!stores.length) return;
    const tx = db.transaction(stores, 'readwrite');
    for (const name of stores) tx.objectStore(name).clear();
    await idbTransactionDone(tx);
  } finally {
    db.close();
  }
}

function notifyStatus(status) {
  for (const listener of statusListeners) listener({ ...status });
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('xyzw:credential-status', { detail: { ...status } }));
  }
}

function notifyChange() {
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('xyzw:credentials-changed'));
  }
}

const session = createCredentialSession({
  storageKind: credentialStorageKind(),
  loadSecure: loadSecureCredentials,
  saveSecure: saveSecureCredentials,
  clearSecure: clearSecureCredentials,
  readLegacy: readLegacyState,
  clearLegacy: clearLegacyState,
  mergeAccounts: mergeTokenRecords,
  onStatus: notifyStatus,
  onChange: notifyChange,
});

function assertPersisted(status) {
  if (status?.phase !== 'ready' && status?.phase !== 'degraded') {
    throw new Error(status?.error || '安全凭证仓库写入失败');
  }
  return status;
}

export function hydrateCredentials() {
  return session.hydrate();
}

export function getCredentialStatus() {
  return session.status();
}

export function subscribeCredentialStatus(listener) {
  statusListeners.add(listener);
  listener(getCredentialStatus());
  return () => statusListeners.delete(listener);
}

export function readTokens() {
  return session.accounts();
}

export async function writeTokens(tokens) {
  return assertPersisted(await session.replaceAccounts(tokens));
}

export async function flushCredentialWrites() {
  return session.flush();
}

export async function clearAccountCredentials() {
  return session.clear();
}

function backupBins() {
  return session.bins().map((row) => ({
    key: row.key,
    roleId: row.roleId || '',
    name: row.name || '',
    valueBase64: bytesToBase64(row.buffer),
    updatedAt: row.updatedAt || '',
  }));
}

function sessionBins(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    key: row.key,
    roleId: row.roleId || '',
    name: row.name || '',
    buffer: base64ToBuffer(row.valueBase64),
    updatedAt: row.updatedAt || '',
  }));
}

/**
 * Export the complete local account state. The returned object contains login
 * credentials and must only be written to a user-selected backup file.
 */
export async function exportAccountBackup() {
  await hydrateCredentials();
  return createBackup({
    accounts: readTokens(),
    bins: backupBins(),
    settings: readSettings(),
    theme: browserStorage()?.getItem('theme') || 'light',
  });
}

/**
 * Restore a validated backup. The caller must pass a parsed backup created by
 * parseBackup(). A snapshot is captured first so restoreAccountSnapshot() can
 * roll back both credentials and settings.
 */
export async function importAccountBackup(parsedBackup, mode = 'merge') {
  await hydrateCredentials();
  const current = await exportAccountBackup();
  const applied = applyBackup({
    accounts: readTokens(),
    bins: backupBins(),
    settings: readSettings(),
    theme: browserStorage()?.getItem('theme') || 'light',
  }, parsedBackup, mode);
  const snapshot = { backup: current, mode };
  try {
    assertPersisted(await session.replaceAll({ accounts: applied.accounts, bins: sessionBins(applied.bins) }));
    writeSettings(applied.settings, { replace: mode === 'overwrite' });
    browserStorage()?.setItem('theme', applied.theme);
    return {
      ...applied,
      snapshot,
      credentialStatus: getCredentialStatus(),
      message: mode === 'overwrite'
        ? `已覆盖恢复 ${applied.accounts.length} 个账号`
        : `已合并恢复，导入 ${applied.importedAccounts} 个账号，当前共 ${applied.accounts.length} 个`,
    };
  } catch (error) {
    await restoreAccountSnapshot(snapshot);
    throw new Error(`恢复失败，已回滚到导入前状态：${error.message}`);
  }
}

export async function restoreAccountSnapshot(snapshot) {
  if (!snapshot?.backup) throw new Error('没有可恢复的导入前快照');
  await hydrateCredentials();
  const backup = snapshot.backup;
  assertPersisted(await session.replaceAll({
    accounts: backup.accounts || [],
    bins: sessionBins(backup.bins || []),
  }));
  writeSettings(backup.settings || {}, { replace: true });
  browserStorage()?.setItem('theme', backup.theme || 'light');
  return { ok: true, credentialStatus: getCredentialStatus() };
}

export function isTokenRefreshCandidate(error) {
  const text = typeof error === 'string'
    ? error
    : String(error?.message || error?.error || '');
  return /1006|1005|连接已关闭|WebSocket\s*(?:被关闭|连接错误|未连接|连接超时)|token\s*(?:失效|过期)|unauthorized/i.test(text);
}

export function clearTokenRefreshCooldown(account) {
  tokenRefreshFailures.delete(tokenRefreshKey(account));
}

export async function readCachedAccountBin(account) {
  await hydrateCredentials();
  for (const key of binCandidates(account)) {
    const row = session.bin(key);
    if (row?.buffer) return { key: row.key, buffer: row.buffer, updatedAt: row.updatedAt || '' };
  }
  const roleId = roleIdFromAccount(account);
  if (roleId) {
    const row = session.bins().find((item) => String(item.roleId || '') === roleId);
    if (row?.buffer) return { key: row.key, buffer: row.buffer, updatedAt: row.updatedAt || '' };
  }
  return null;
}

async function fetchCaptureBin(account) {
  if (typeof fetch !== 'function') return null;
  try {
    let binFile = account?.binFile || '';
    if (!binFile) {
      const response = await fetch('/api/capture/accounts', { cache: 'no-store' });
      if (!response.ok) return null;
      const payload = await response.json();
      const rows = Array.isArray(payload?.accounts) ? payload.accounts : [];
      const roleId = roleIdFromAccount(account);
      const uid = uidFromAccount(account);
      const match = rows.find((item) => roleId && String(item.roleId || '') === roleId)
        || rows.find((item) => item.name === account?.name && (!uid || String(item.uid || '') === uid));
      binFile = match?.binFile || '';
    }
    if (!binFile) return null;
    const response = await fetch(`/api/capture/bin?file=${encodeURIComponent(binFile)}`, { cache: 'no-store' });
    if (!response.ok) return null;
    return response.arrayBuffer();
  } catch {
    return null;
  }
}

async function commitAccountsAndBins(accounts, bins = session.bins()) {
  return assertPersisted(await session.replaceAll({ accounts, bins }));
}

async function persistRefreshedToken(account, { token, role, binKey, binRow = null }) {
  const list = mergeTokenRecords(readTokens());
  const expectedRoleId = roleIdFromAccount(account);
  const actualRoleId = normalizedRoleId(role?.roleId || role?.id) || expectedRoleId;
  const currentId = String(account?.id || '');
  let index = actualRoleId
    ? list.findIndex((item) => roleIdFromAccount(item) === actualRoleId)
    : -1;
  if (index < 0 && currentId) index = list.findIndex((item) => String(item?.id || '') === currentId);
  if (index < 0) index = list.findIndex((item) => item?.name === account?.name);

  const existing = index >= 0 ? list[index] : account;
  const now = new Date().toISOString();
  const updated = {
    ...existing,
    id: actualRoleId || existing?.id || `token_${Date.now()}`,
    roleId: actualRoleId || existing?.roleId || '',
    uid: String(role?.uid || existing?.uid || uidFromAccount(account) || '').trim(),
    name: role?.name || role?.roleName || existing?.name || account?.name || '未命名角色',
    nameSource: 'game',
    server: role?.serverName || role?.server || existing?.server || '',
    level: role?.level || role?.lv || existing?.level || 1,
    token,
    binKey: existing?.binKey || binKey || '',
    updatedAt: now,
    lastUsed: now,
    tokenRefreshedAt: now,
    verified: true,
  };
  if (index >= 0) list[index] = updated;
  else list.push(updated);
  const bins = session.bins();
  if (binRow?.key && binRow?.buffer) {
    const rowIndex = bins.findIndex((row) => row.key === binRow.key);
    if (rowIndex >= 0) bins[rowIndex] = binRow;
    else bins.push(binRow);
  }
  assertPersisted(await session.replaceAll({ accounts: list, bins }));
  Object.assign(account, updated);
  return updated;
}

export async function refreshAccountTokenFromBin(account, dependencies = {}) {
  const key = tokenRefreshKey(account);
  if (!key) throw new Error('账号缺少身份信息，无法自动续签 Token');

  const failedAt = tokenRefreshFailures.get(key);
  if (!dependencies.forceRefresh && failedAt && Date.now() - failedAt.at < TOKEN_REFRESH_COOLDOWN_MS) {
    throw new Error(failedAt.message);
  }
  if (tokenRefreshInFlight.has(key)) return tokenRefreshInFlight.get(key);

  const task = (async () => {
    await hydrateCredentials();
    let cached = null;
    try {
      cached = dependencies.loadBin
        ? await dependencies.loadBin(account)
        : await readCachedAccountBin(account);
    } catch (error) {
      throw new Error(`读取本机 bin 失败：${error.message}`);
    }
    if (!cached) {
      const captured = dependencies.fetchCaptureBin
        ? await dependencies.fetchCaptureBin(account)
        : await fetchCaptureBin(account);
      if (!captured) {
        throw new Error('Token 已失效，但本机没有保存可续签的 bin。请在“bin 登录”页导入一次 bin，之后会自动续签。');
      }
      cached = { key: '', buffer: captured };
    }
    let source = cached.buffer || cached;

    let converted;
    try {
      converted = await (dependencies.convertBin || binToToken)(source);
    } catch (error) {
      throw new Error(`bin 自动换 Token 失败：${error.message}`);
    }

    let role;
    try {
      role = await (dependencies.verifyToken || verifyToken)(converted.token);
    } catch (error) {
      throw new Error(`新 Token 验证失败：${error.message}`);
    }

    const expectedRoleId = roleIdFromAccount(account);
    let actualRoleId = normalizedRoleId(role?.roleId || role?.id);
    if (expectedRoleId && actualRoleId && expectedRoleId !== actualRoleId) {
      const mismatch = new Error(
        `bin 当前续签到“${role?.name || actualRoleId}”，与角色“${account?.name || expectedRoleId}”不一致；`
        + '请在游戏中切换到该角色后重新抓取 bin。',
      );
      let captured = null;
      try {
        captured = dependencies.fetchCaptureBin
          ? await dependencies.fetchCaptureBin(account)
          : await fetchCaptureBin(account);
      } catch (_) {}
      if (!captured) throw mismatch;
      try {
        converted = await (dependencies.convertBin || binToToken)(captured);
        role = await (dependencies.verifyToken || verifyToken)(converted.token);
        actualRoleId = normalizedRoleId(role?.roleId || role?.id);
      } catch (error) {
        throw new Error(`抓包记录中的 bin 也无法用于续签：${error.message}`);
      }
      if (expectedRoleId !== actualRoleId) throw mismatch;
      source = captured;
      cached = { key: '', buffer: captured };
    }

    const binKey = cached.key || stableBinKey(account) || account?.name || '';

    let binRow = null;
    if (!cached.key && binKey) {
      const buffer = await normalizeBinBuffer(source);
      if (buffer) {
        binRow = {
          key: binKey,
          roleId: normalizedRoleId(role?.roleId || role?.id) || roleIdFromAccount(account),
          name: role?.name || role?.roleName || account?.name || '',
          buffer,
          updatedAt: new Date().toISOString(),
        };
      }
    }

    const updated = await (dependencies.persistToken || persistRefreshedToken)(account, {
      token: converted.token,
      role,
      binKey,
      binRow,
    });
    tokenRefreshFailures.delete(key);

    const result = {
      account: updated,
      token: converted.token,
      role,
      refreshedAt: updated.tokenRefreshedAt,
    };
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('xyzw:token-refreshed', {
        detail: {
          key: updated.roleId || updated.id || updated.name,
          name: updated.name,
          roleId: updated.roleId,
          refreshedAt: updated.tokenRefreshedAt,
          manual: Boolean(dependencies.manual),
        },
      }));
    }
    return result;
  })();

  tokenRefreshInFlight.set(key, task);
  try {
    return await task;
  } catch (error) {
    tokenRefreshFailures.set(key, { at: Date.now(), message: error.message });
    throw error;
  } finally {
    tokenRefreshInFlight.delete(key);
  }
}

export function roleIdOf(token) {
  try {
    const parsed = JSON.parse(token);
    return parsed && parsed.roleId ? String(parsed.roleId) : '';
  } catch {
    return '';
  }
}

export function classifyToken(token) {
  if (!token) return { real: false, junk: true, reason: '空 token' };
  try {
    const parsed = JSON.parse(token);
    if (parsed && typeof parsed === 'object') {
      if (parsed.roleToken) return { real: true, junk: false, reason: 'roleToken ✓', roleId: parsed.roleId };
      if (parsed.error || parsed.code !== undefined) {
        return {
          real: false,
          junk: true,
          reason: `错误包${parsed.error ? `：${parsed.error}` : ` code=${parsed.code}`}`,
        };
      }
      if (parsed.token || parsed.gameToken) return { real: true, junk: false, reason: '含 token 字段' };
      return { real: false, junk: true, reason: '无 roleToken' };
    }
  } catch {
    // Non-JSON tokens are handled below.
  }
  if (String(token).length > 20) return { real: true, junk: false, reason: '非 JSON 长 token' };
  return { real: false, junk: true, reason: '过短' };
}

export async function saveCapturedAccount(account) {
  await hydrateCredentials();
  const list = mergeTokenRecords(readTokens());
  const now = new Date().toISOString();
  const roleId = roleIdFromAccount(account);
  const uid = uidFromAccount(account);
  const index = list.findIndex(
    (item) => item && (
      (roleId && roleIdFromAccount(item) === roleId)
      || (!roleId && uid && uidFromAccount(item) === uid)
      || (!roleId && !uid && item.name === account.name)
    ),
  );
  const existing = index >= 0 ? list[index] : null;
  const capturedBin = await normalizeBinBuffer(account.binBuffer) || await fetchCaptureBin(account);
  const binKey = existing?.binKey || (capturedBin ? stableBinKey(account) || account.name || '' : '');
  const incomingName = String(account.name || '').trim();
  const useIncomingName = !isPlaceholderName(incomingName) || !existing?.name;
  const item = {
    id: roleId || existing?.id || `token_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    roleId,
    uid,
    name: useIncomingName ? incomingName : existing.name,
    nameSource: useIncomingName
      ? (account.verified === true ? 'game' : 'capture')
      : existing?.nameSource || '',
    token: account.token,
    wsUrl: null,
    server: account.server || existing?.server || '',
    level: account.level || existing?.level || 1,
    profession: '',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'capture',
    verified: Boolean(account.verified || existing?.verified),
    binKey,
  };
  if (index >= 0) list[index] = { ...list[index], ...item };
  else list.push(item);
  const bins = session.bins();
  if (capturedBin && binKey) {
    const rowIndex = bins.findIndex((row) => row.key === binKey);
    const row = { key: binKey, roleId, name: item.name, buffer: capturedBin, updatedAt: now };
    if (rowIndex >= 0) bins[rowIndex] = row;
    else bins.push(row);
  }
  await commitAccountsAndBins(list, bins);
  if (capturedBin) clearTokenRefreshCooldown(item);
  return { ...item, autoRefreshReady: Boolean(capturedBin || existing?.binKey), credentialStatus: getCredentialStatus() };
}

export async function renameAccount(account, nextName) {
  await hydrateCredentials();
  const name = String(nextName || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) throw new Error('角色名称不能为空');
  const list = mergeTokenRecords(readTokens());
  const roleId = roleIdFromAccount(account);
  const uid = uidFromAccount(account);
  let index = roleId ? list.findIndex((item) => roleIdFromAccount(item) === roleId) : -1;
  if (index < 0 && account?.id) index = list.findIndex((item) => String(item?.id || '') === String(account.id));
  if (index < 0 && uid) index = list.findIndex((item) => uidFromAccount(item) === uid && item?.name === account?.name);
  if (index < 0) index = list.findIndex((item) => item?.name === account?.name);
  if (index < 0) throw new Error('没有找到要重命名的角色');

  const existing = list[index];
  if (existing.name === name) return existing;
  const cachedBin = await readCachedAccountBin(existing);
  const updated = {
    ...existing,
    name,
    nameSource: 'manual',
    binKey: existing.binKey || cachedBin?.key || '',
    updatedAt: new Date().toISOString(),
  };
  list[index] = updated;
  const bins = session.bins().map((row) => (
    updated.binKey && row.key === updated.binKey
      ? { ...row, name, roleId: roleId || row.roleId || '' }
      : row
  ));
  await commitAccountsAndBins(list, bins);
  return updated;
}

export async function updateAccountIdentity(account, role) {
  await hydrateCredentials();
  const list = mergeTokenRecords(readTokens());
  const currentRoleId = roleIdFromAccount(account);
  const uid = String(account?.uid || role?.uid || uidFromAccount(account) || '').trim();
  const roleId = normalizedRoleId(role?.roleId)
    || normalizedRoleId(role?.id)
    || currentRoleId;
  if (!roleId) return null;
  let index = list.findIndex((item) => roleIdFromAccount(item) === roleId);
  if (index < 0 && currentRoleId) index = list.findIndex((item) => roleIdFromAccount(item) === currentRoleId);
  if (index < 0 && uid) index = list.findIndex((item) => item?.verified !== true && uidFromAccount(item) === uid);
  if (index < 0) return null;
  const current = list[index];
  const name = String(role?.name || role?.roleName || '').trim();
  list[index] = {
    ...current,
    id: roleId || current.id,
    roleId,
    uid: uid || current.uid || '',
    name: !isPlaceholderName(name) ? name : current.name,
    nameSource: !isPlaceholderName(name) ? 'game' : current.nameSource || '',
    server: role?.serverName || role?.server || current.server || '',
    level: role?.level || role?.lv || current.level || 1,
    verified: true,
    updatedAt: new Date().toISOString(),
  };
  await writeTokens(list);
  return list[index];
}

export async function saveImportedAccount({ name, server, token, roleId, binBuffer, onWarning }) {
  await hydrateCredentials();
  const list = mergeTokenRecords(readTokens());
  const now = new Date().toISOString();
  const resolvedRoleId = normalizedRoleId(roleId);
  const uid = roleIdOf(token);
  const index = list.findIndex((item) => item && (
    (resolvedRoleId && roleIdFromAccount(item) === resolvedRoleId)
    || (!resolvedRoleId && uid && uidFromAccount(item) === uid)
    || (!resolvedRoleId && !uid && item.name === name)
  ));
  const existing = index >= 0 ? list[index] : null;
  const normalizedBin = await normalizeBinBuffer(binBuffer);
  const binKey = existing?.binKey
    || (normalizedBin ? stableBinKey({ name, roleId: resolvedRoleId, token }) || `name:${name}` : '');
  const item = {
    id: resolvedRoleId || existing?.id || `token_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    roleId: resolvedRoleId || existing?.roleId || '',
    uid,
    name,
    nameSource: 'game',
    token,
    wsUrl: null,
    server: server || existing?.server || '',
    level: existing?.level || 1,
    profession: '',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'bin',
    verified: Boolean(resolvedRoleId),
    binKey,
  };
  if (index >= 0) list[index] = { ...list[index], ...item };
  else list.push(item);
  const bins = session.bins();
  if (normalizedBin && binKey) {
    const rowIndex = bins.findIndex((row) => row.key === binKey);
    const row = { key: binKey, roleId: resolvedRoleId || item.id, name, buffer: normalizedBin, updatedAt: now };
    if (rowIndex >= 0) bins[rowIndex] = row;
    else bins.push(row);
  }
  try {
    await commitAccountsAndBins(list, bins);
  } catch (error) {
    onWarning?.(`安全凭证仓库写入失败：${error.message}`);
    throw error;
  }
  if (normalizedBin) clearTokenRefreshCooldown(item);
  return { ...item, credentialStatus: getCredentialStatus() };
}

/**
 * Retain only the secure bins referenced by the supplied keys. The historical
 * name is kept for the existing cleanup page.
 */
export async function cleanIndexedDb(keepNames, log = () => {}) {
  await hydrateCredentials();
  const before = session.bins().length;
  const status = assertPersisted(await session.retainBins(keepNames || new Set()));
  log('ok', `安全凭证仓库清理 ${before - session.bins().length} 个 bin，保留 ${session.bins().length} 个`);
  return status;
}
