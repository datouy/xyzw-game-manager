export const RUN_HISTORY_KEY = 'xyzwRunHistoryV1';
export const RUN_HISTORY_LIMIT = 50;
export const RUN_HISTORY_EVENT = 'xyzw:run-history-changed';

function cleanText(value, maxLength = 180) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function safeNumber(value, fallback = 0, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(max, parsed));
}

function safeInteger(value, fallback = 0, max = 10_000) {
  return Math.floor(safeNumber(value, fallback, max));
}

function normalizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  return {
    name: cleanText(item.name, 48) || '未命名角色',
    status: cleanText(item.status, 16) || '未知',
    detail: cleanText(item.detail, 260),
  };
}

export function normalizeRunHistoryEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const finishedAt = safeNumber(value.finishedAt || value.startedAt);
  if (!finishedAt) return null;
  const startedAt = Math.min(finishedAt, safeNumber(value.startedAt, finishedAt));
  const durationMs = safeNumber(value.durationMs, Math.max(0, finishedAt - startedAt), 7 * 24 * 60 * 60 * 1000);
  const items = (Array.isArray(value.items) ? value.items : [])
    .slice(0, 30)
    .map(normalizeItem)
    .filter(Boolean);
  const successCount = safeInteger(value.successCount);
  const partialCount = safeInteger(value.partialCount);
  const failedCount = safeInteger(value.failedCount);
  return {
    id: cleanText(value.id, 96) || `${finishedAt}-${successCount}-${failedCount}-${partialCount}`,
    kind: cleanText(value.kind, 32) || 'task-batch',
    title: cleanText(value.title, 72) || '任务执行',
    startedAt,
    finishedAt,
    durationMs,
    accountCount: safeInteger(value.accountCount, items.length),
    taskCount: safeInteger(value.taskCount),
    successCount,
    partialCount,
    failedCount,
    items,
  };
}

export function normalizeRunHistory(value, limit = RUN_HISTORY_LIMIT) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  return rows
    .map(normalizeRunHistoryEntry)
    .filter((entry) => {
      if (!entry || seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    })
    .sort((left, right) => right.finishedAt - left.finishedAt)
    .slice(0, Math.max(1, safeInteger(limit, RUN_HISTORY_LIMIT, 500)));
}

export function appendRunHistory(list, entry, limit = RUN_HISTORY_LIMIT) {
  const normalized = normalizeRunHistoryEntry(entry);
  if (!normalized) return normalizeRunHistory(list, limit);
  return normalizeRunHistory(
    [normalized, ...normalizeRunHistory(list, 500).filter((row) => row.id !== normalized.id)],
    limit,
  );
}

export function loadRunHistory({ storage = globalThis.localStorage, limit = RUN_HISTORY_LIMIT } = {}) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RUN_HISTORY_KEY);
    if (!raw) return [];
    return normalizeRunHistory(JSON.parse(raw), limit);
  } catch {
    return [];
  }
}

export function saveRunHistory(list, {
  storage = globalThis.localStorage,
  limit = RUN_HISTORY_LIMIT,
  notify = true,
} = {}) {
  const normalized = normalizeRunHistory(list, limit);
  if (storage) {
    try {
      storage.setItem(RUN_HISTORY_KEY, JSON.stringify(normalized));
    } catch (_) {}
  }
  if (notify && typeof globalThis.window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    globalThis.window.dispatchEvent(new CustomEvent(RUN_HISTORY_EVENT, { detail: { count: normalized.length } }));
  }
  return normalized;
}

export function recordRunHistory(entry, options = {}) {
  const current = loadRunHistory(options);
  return saveRunHistory(appendRunHistory(current, entry, options.limit), options);
}

export function clearRunHistory(options = {}) {
  return saveRunHistory([], options);
}
