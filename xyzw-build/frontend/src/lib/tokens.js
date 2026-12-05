export const LS_KEY = 'gameTokens';
export const DB_NAME = 'xyzw_token_db';

export function readTokens() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeTokens(tokens) {
  localStorage.setItem(LS_KEY, JSON.stringify(tokens));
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
  const list = readTokens();
  const now = new Date().toISOString();
  const index = list.findIndex(
    (item) => item && (String(item.id) === String(account.roleId) || item.name === account.name),
  );
  const item = {
    id: index >= 0 ? list[index].id : `token_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    name: account.name,
    token: account.token,
    wsUrl: null,
    server: account.server || '',
    level: 1,
    profession: '',
    createdAt: index >= 0 ? list[index].createdAt || now : now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'capture',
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
        roleId: account.roleId || item.id,
        roleName: account.name,
        server: account.server || '',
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

export async function saveImportedAccount({ name, server, token, roleId, binBuffer, onWarning }) {
  const list = readTokens();
  const now = new Date().toISOString();
  const index = list.findIndex((item) => item && (item.name === name || (roleId && item.id === roleId)));
  const item = {
    id: index >= 0 ? list[index].id : `token_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    name,
    token,
    wsUrl: null,
    server: server || '',
    level: 1,
    profession: '',
    createdAt: index >= 0 ? list[index].createdAt || now : now,
    updatedAt: now,
    lastUsed: now,
    isActive: true,
    sourceUrl: null,
    importMethod: 'bin',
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
        roleId: roleId || item.id,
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
