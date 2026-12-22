export const EXECUTION_LOGS_KEY = 'xyzwExecutionLogsV1';
export const EXECUTION_LOGS_EVENT = 'xyzw:execution-logs-changed';
export const EXECUTION_LOGS_LIMIT = 400;

function cleanText(value, maxLength = 1200) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeLevel(value) {
  const level = String(value || 'info').toLowerCase();
  if (level === 'error') return 'err';
  if (level === 'warning') return 'warn';
  return ['info', 'ok', 'warn', 'err'].includes(level) ? level : 'info';
}

function formatClock(timestamp) {
  return new Date(timestamp).toTimeString().slice(0, 8);
}

function createLogId(timestamp) {
  const random = globalThis.crypto?.randomUUID?.()
    || `${Math.random().toString(36).slice(2, 10)}`;
  return `log-${timestamp}-${random}`;
}

export function normalizeExecutionLogEntry(value) {
  if (!value || typeof value !== 'object') return null;
  const timestamp = Number(value.timestamp ?? value.at);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const message = cleanText(value.message);
  if (!message) return null;
  return {
    id: cleanText(value.id, 96) || createLogId(timestamp),
    timestamp,
    level: normalizeLevel(value.level),
    message,
  };
}

export function normalizeExecutionLogs(value, limit = EXECUTION_LOGS_LIMIT) {
  const seen = new Set();
  const rows = (Array.isArray(value) ? value : [])
    .map(normalizeExecutionLogEntry)
    .filter((entry) => {
      if (!entry || seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    })
    .sort((left, right) => left.timestamp - right.timestamp);
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(Number(limit) || EXECUTION_LOGS_LIMIT)));
  return rows.slice(-safeLimit);
}

export function loadExecutionLogs({ storage = globalThis.localStorage, limit = EXECUTION_LOGS_LIMIT } = {}) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(EXECUTION_LOGS_KEY);
    if (!raw) return [];
    return normalizeExecutionLogs(JSON.parse(raw), limit);
  } catch {
    return [];
  }
}

export function saveExecutionLogs(list, {
  storage = globalThis.localStorage,
  limit = EXECUTION_LOGS_LIMIT,
  notify = true,
} = {}) {
  const normalized = normalizeExecutionLogs(list, limit);
  if (storage) {
    try {
      storage.setItem(EXECUTION_LOGS_KEY, JSON.stringify(normalized));
    } catch (_) {}
  }
  if (notify && typeof globalThis.window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    globalThis.window.dispatchEvent(new CustomEvent(EXECUTION_LOGS_EVENT, {
      detail: { count: normalized.length },
    }));
  }
  return normalized;
}

export function appendExecutionLog(level, rawMessage, {
  storage = globalThis.localStorage,
  limit = EXECUTION_LOGS_LIMIT,
  notify = true,
  now = Date.now(),
} = {}) {
  const timestamp = Number(now);
  const message = cleanText(rawMessage);
  if (!Number.isFinite(timestamp) || timestamp <= 0 || !message) return null;
  const entry = normalizeExecutionLogEntry({
    id: createLogId(timestamp),
    timestamp,
    level,
    message: `${formatClock(timestamp)}  ${message}`,
  });
  if (!entry) return null;
  saveExecutionLogs([...loadExecutionLogs({ storage, limit }), entry], {
    storage,
    limit,
    notify,
  });
  return entry;
}

export function clearExecutionLogs(options = {}) {
  return saveExecutionLogs([], options);
}

export function taskCompletionMessage({ accountName, taskLabel, detail = '', ok = true }) {
  const who = cleanText(accountName, 48) || '未命名角色';
  const label = cleanText(taskLabel, 80) || '任务';
  const suffix = cleanText(detail, 600);
  return `${ok ? '任务完成' : '任务未完成'}：${who} · ${label}${suffix ? ` — ${suffix}` : ''}`;
}
