function browserStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

export function readStorage(key, fallback = '', storageOverride) {
  try {
    const storage = storageOverride === undefined ? browserStorage() : storageOverride;
    const value = storage?.getItem?.(key);
    return value === null || value === undefined ? fallback : String(value);
  } catch (_) {
    return fallback;
  }
}

export function writeStorage(key, value, storageOverride) {
  try {
    const storage = storageOverride === undefined ? browserStorage() : storageOverride;
    if (!storage?.setItem) return false;
    storage.setItem(key, String(value));
    return true;
  } catch (_) {
    return false;
  }
}
