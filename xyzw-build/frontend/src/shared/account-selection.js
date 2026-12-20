export const SHARED_ACCOUNT_SELECTION_KEY = 'xyzwExecutionAccountsV1';
export const LEGACY_CATCHUP_ACCOUNT_SELECTION_KEY = 'xyzwCatchupSelectedAccountsV1';
export const LEGACY_TASK_ACCOUNT_SELECTION_KEY = 'xyzwTaskSelectedAccountsV1';

function browserStorage() {
  try { return globalThis.localStorage || null; } catch (_) { return null; }
}

function parseKeyList(raw) {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return [...new Set(parsed.map((value) => String(value ?? '').trim()).filter(Boolean))];
  } catch (_) {
    return null;
  }
}

export function loadSharedAccountSelection(storage = browserStorage()) {
  if (!storage) return null;
  const keys = [
    SHARED_ACCOUNT_SELECTION_KEY,
    LEGACY_CATCHUP_ACCOUNT_SELECTION_KEY,
    LEGACY_TASK_ACCOUNT_SELECTION_KEY,
  ];
  for (const key of keys) {
    const parsed = parseKeyList(storage.getItem(key));
    if (parsed !== null) return parsed;
  }
  return null;
}

export function saveSharedAccountSelection(keys, storage = browserStorage()) {
  if (!storage) return;
  const list = [...new Set((Array.isArray(keys) ? keys : []).map((value) => String(value ?? '').trim()).filter(Boolean))];
  const payload = JSON.stringify(list);
  try {
    storage.setItem(SHARED_ACCOUNT_SELECTION_KEY, payload);
    // 同步旧键，保证回退旧版本时仍能读到同一份勾选。
    storage.setItem(LEGACY_TASK_ACCOUNT_SELECTION_KEY, payload);
    storage.setItem(LEGACY_CATCHUP_ACCOUNT_SELECTION_KEY, payload);
  } catch (_) {}
}
