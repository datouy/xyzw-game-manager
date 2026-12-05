export async function clearAccountStorage() {
  const removeKeys = ['gameTokens', 'selectedGameToken', 'gameRoles', 'selectedRole'];
  removeKeys.forEach((key) => localStorage.removeItem(key));

  await new Promise((resolve) => {
    const request = indexedDB.open('xyzw_token_db', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('gameTokens')) db.createObjectStore('gameTokens', { keyPath: 'roleId' });
    };
    request.onerror = () => resolve();
    request.onsuccess = () => {
      const db = request.result;
      try {
        const stores = [];
        if (db.objectStoreNames.contains('gameTokens')) stores.push('gameTokens');
        if (db.objectStoreNames.contains('kv')) stores.push('kv');
        if (!stores.length) { db.close(); resolve(); return; }
        const tx = db.transaction(stores, 'readwrite');
        if (db.objectStoreNames.contains('gameTokens')) tx.objectStore('gameTokens').clear();
        if (db.objectStoreNames.contains('kv')) {
          const kv = tx.objectStore('kv');
          const cursorRequest = kv.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            if (cursor.value?.key !== 'userToken') cursor.delete();
            cursor.continue();
          };
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      } catch {
        db.close();
        resolve();
      }
    };
  });
}
