import { binToToken, verifyToken } from './binTool.js';

export const LS_KEY = 'gameTokens';
export const DB_NAME = 'xyzw_token_db';
const TOKEN_REFRESH_COOLDOWN_MS = 45_000;
const tokenRefreshInFlight = new Map();
const tokenRefreshFailures = new Map();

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

export function readTokens() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(parsed) ? mergeTokenRecords(parsed) : [];
  } catch {
    return [];
  }
}

export function writeTokens(tokens) {
  localStorage.setItem(LS_KEY, JSON.stringify(mergeTokenRecords(tokens)));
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
    return value.byteLength ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : null;
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const buffer = await value.arrayBuffer();
    return buffer.byteLength ? buffer : null;
  }
  return null;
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
  const db = await openTokenDb({ create: false });
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains('kv')) return null;
    const tx = db.transaction('kv', 'readonly');
    const store = tx.objectStore('kv');
    for (const key of binCandidates(account)) {
      const row = await idbRequest(store.get(key));
      const buffer = await normalizeBinBuffer(row?.value);
      if (buffer) return { key: row.key || key, buffer, updatedAt: row.updatedAt || '' };
    }
    return null;
  } finally {
    db.close();
  }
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
    const response = await fetch(`/api/capture/bin?file=${encodeURIComponent(binFile)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return response.arrayBuffer();
  } catch {
    return null;
  }
}

async function writeCachedBin(account, buffer, key) {
  if (!buffer || !key) return false;
  const db = await openTokenDb();
  if (!db) return false;
  try {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({
      key,
      roleId: roleIdFromAccount(account),
      name: account?.name || '',
      value: buffer,
      updatedAt: new Date().toISOString(),
    });
    await idbTransactionDone(tx);
    return true;
  } finally {
    db.close();
  }
}

async function persistRefreshedToken(account, { token, role, binKey }) {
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
  writeTokens(list);
  Object.assign(account, updated);

  let db = null;
  try {
    db = await openTokenDb();
    if (db) {
      const tx = db.transaction('gameTokens', 'readwrite');
      tx.objectStore('gameTokens').put({
        roleId: updated.roleId || updated.id,
        roleName: updated.name,
        server: updated.server,
        token,
        wsUrl: null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        isActive: true,
      });
      await idbTransactionDone(tx);
    }
  } catch {
    // localStorage remains the authoritative account store.
  } finally {
    db?.close();
  }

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
    let cached = null;
    try {
      cached = dependencies.loadBin
        ? await dependencies.loadBin(account)
        : await readCachedAccountBin(account);
    } catch (error) {
      throw new Error(`读取本地 bin 失败：${error.message}`);
    }
    if (!cached) {
      const captured = dependencies.fetchCaptureBin
        ? await dependencies.fetchCaptureBin(account)
        : await fetchCaptureBin(account);
      if (!captured) {
        throw new Error('Token 已失效，但本机没有保存可续签的 bin。请在“bin 登录”页导入一次 bin，之后会自动续签。');
      }
      cached = { key: stableBinKey(account) || account?.name || '', buffer: captured };
    }
    const source = cached.buffer || cached;
    const binKey = cached.key || stableBinKey(account) || account?.name || '';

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
    const actualRoleId = normalizedRoleId(role?.roleId || role?.id);
    if (expectedRoleId && actualRoleId && expectedRoleId !== actualRoleId) {
      throw new Error(
        `bin 当前续签到“${role?.name || actualRoleId}”，与角色“${account?.name || expectedRoleId}”不一致；`
        + '请在游戏中切换到该角色后重新抓取 bin。',
      );
    }

    const updated = await (dependencies.persistToken || persistRefreshedToken)(account, {
      token: converted.token,
      role,
      binKey,
    });
    if (!cached.key) await writeCachedBin(updated, source, binKey);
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
      if (parsed.roleToken) {
        return { real: true, junk: false, reason: 'roleToken ✓', roleId: parsed.roleId };
      }
      if (parsed.error || parsed.code !== undefined) {
        return {
          real: false,
          junk: true,
          reason: `错误包${parsed.error ? `：${parsed.error}` : ` code=${parsed.code}`}`,
        };
      }
      if (parsed.token || parsed.gameToken) {
        return { real: true, junk: false, reason: '含 token 字段' };
      }
      return { real: false, junk: true, reason: '无 roleToken' };
    }
  } catch {
    // Non-JSON tokens are handled below.
  }
  if (String(token).length > 20) {
    return { real: true, junk: false, reason: '非 JSON 长 token' };
  }
  return { real: false, junk: true, reason: '过短' };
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
        if (create && !db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv', { keyPath: 'key' });
        }
        if (create && !db.objectStoreNames.contains('gameTokens')) {
          db.createObjectStore('gameTokens', { keyPath: 'roleId' });
        }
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

export async function saveCapturedAccount(account) {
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
  const capturedBin = account.binBuffer || await fetchCaptureBin(account);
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
  writeTokens(list);
  const result = { ...item, autoRefreshReady: Boolean(capturedBin || existing?.binKey) };

  try {
    const db = await openTokenDb();
    if (!db) return result;
    await new Promise((resolve) => {
      const stores = capturedBin ? ['kv', 'gameTokens'] : ['gameTokens'];
      const tx = db.transaction(stores, 'readwrite');
      if (capturedBin && binKey) {
        tx.objectStore('kv').put({
          key: binKey,
          roleId,
          name: item.name,
          value: capturedBin,
          updatedAt: now,
        });
      }
      tx.objectStore('gameTokens').put({
        roleId: roleId || item.id,
        roleName: item.name,
        server: item.server,
        token: account.token,
        wsUrl: null,
        createdAt: now,
        isActive: true,
      });
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
    if (capturedBin) clearTokenRefreshCooldown(item);
  } catch {
    // localStorage remains the primary account list when IndexedDB is unavailable.
  }
  return result;
}

export function updateAccountIdentity(account, role) {
  const list = mergeTokenRecords(readTokens());
  const currentRoleId = roleIdFromAccount(account);
  const uid = String(account?.uid || role?.uid || uidFromAccount(account) || '').trim();
  const roleId = normalizedRoleId(role?.roleId)
    || normalizedRoleId(role?.id)
    || currentRoleId;
  if (!roleId) return null;
  let index = list.findIndex((item) => roleIdFromAccount(item) === roleId);
  if (index < 0 && currentRoleId) {
    index = list.findIndex((item) => roleIdFromAccount(item) === currentRoleId);
  }
  if (index < 0 && uid) {
    index = list.findIndex((item) => item?.verified !== true && uidFromAccount(item) === uid);
  }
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
  writeTokens(list);
  return list[index];
}

export async function saveImportedAccount({ name, server, token, roleId, binBuffer, onWarning }) {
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
  const binKey = existing?.binKey
    || (binBuffer ? stableBinKey({ name, roleId: resolvedRoleId, token }) || `name:${name}` : '');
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
  writeTokens(list);

  try {
    const db = await openTokenDb();
    if (!db) return item;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['kv', 'gameTokens'], 'readwrite');
      if (binBuffer && binKey) {
        tx.objectStore('kv').put({
          key: binKey,
          roleId: resolvedRoleId || item.id,
          name,
          value: binBuffer,
          updatedAt: now,
        });
      }
      tx.objectStore('gameTokens').put({
        roleId: resolvedRoleId || item.id,
        roleName: name,
        server: server || '',
        token,
        wsUrl: null,
        createdAt: now,
        isActive: true,
      });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    if (binBuffer) clearTokenRefreshCooldown(item);
  } catch (error) {
    onWarning?.(`IndexedDB 写入失败（不影响登录）: ${error.message}`);
  }
  return item;
}

export async function cleanIndexedDb(keepNames, log = () => {}) {
  const db = await openTokenDb({ create: false });
  if (!db) {
    log('info', 'IndexedDB 未使用，跳过');
    return;
  }

  try {
    if (db.objectStoreNames.contains('gameTokens')) {
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction('gameTokens', 'readonly');
        const request = tx.objectStore('gameTokens').getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      });
      const badRows = rows.filter((row) => !classifyToken(row.token).real);
      if (badRows.length) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('gameTokens', 'readwrite');
          const store = tx.objectStore('gameTokens');
          badRows.forEach((row) => store.delete(row.roleId));
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      }
      log('ok', `IndexedDB 清理 ${badRows.length} 条`);
    }

    if (db.objectStoreNames.contains('kv')) {
      const rows = await new Promise((resolve) => {
        const tx = db.transaction('kv', 'readonly');
        const request = tx.objectStore('kv').getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => resolve([]);
      });
      const badRows = rows.filter((row) => !keepNames.has(row.key));
      if (badRows.length) {
        await new Promise((resolve) => {
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          badRows.forEach((row) => store.delete(row.key));
          tx.oncomplete = resolve;
          tx.onerror = resolve;
        });
      }
      log('ok', `IndexedDB bin 缓存清理 ${badRows.length} 条`);
    }
    db.close();
  } catch (error) {
    db.close();
    log('warn', `IndexedDB 清理异常: ${error.message}`);
  }
}
