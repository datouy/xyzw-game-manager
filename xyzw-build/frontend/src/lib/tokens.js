export const LS_KEY = 'gameTokens';
export const DB_NAME = 'xyzw_token_db';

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
  };
  if (index >= 0) list[index] = { ...list[index], ...item };
  else list.push(item);
  writeTokens(list);

  try {
    const db = await openTokenDb();
    if (!db) return item;
    await new Promise((resolve) => {
      const tx = db.transaction('gameTokens', 'readwrite');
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
  } catch {
    // localStorage remains the primary account list when IndexedDB is unavailable.
  }
  return item;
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
  };
  if (index >= 0) list[index] = { ...list[index], ...item };
  else list.push(item);
  writeTokens(list);

  try {
    const db = await openTokenDb();
    if (!db) return item;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['kv', 'gameTokens'], 'readwrite');
      if (binBuffer) tx.objectStore('kv').put({ key: name, value: binBuffer });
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
