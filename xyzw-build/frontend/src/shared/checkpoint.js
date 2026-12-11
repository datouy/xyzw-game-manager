const CHECKPOINT_PREFIX = 'xyzwTaskCheckpointV1:';

// A checkpoint is deliberately limited to counters and coarse task state.
// Response bodies, account identities and credentials must never reach it.
export const CHECKPOINT_FIELDS = Object.freeze([
  'task',
  'status',
  'attempts',
  'climbed',
  'noProgress',
  'rewardClaims',
  'performed',
  'battles',
  'current',
  'target',
  'energy',
  'towerId',
  'startedAt',
  'lastConfirmedAt',
]);

const NUMBER_FIELDS = new Set([
  'attempts',
  'climbed',
  'noProgress',
  'rewardClaims',
  'performed',
  'battles',
  'current',
  'target',
  'energy',
  'towerId',
  'startedAt',
  'lastConfirmedAt',
]);
const TEXT_FIELDS = new Set(['task', 'status']);

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function checkpointNumber(value) {
  const number = finiteNumber(value);
  return number === null ? null : Math.max(0, number);
}

function sanitizeCheckpoint(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  for (const field of CHECKPOINT_FIELDS) {
    const raw = value[field];
    if (NUMBER_FIELDS.has(field)) {
      const number = checkpointNumber(raw);
      if (number !== null) result[field] = number;
      continue;
    }
    if (TEXT_FIELDS.has(field) && typeof raw === 'string' && raw.length <= 40) {
      result[field] = raw;
    }
  }
  return result;
}

function storage(storageOverride) {
  if (storageOverride) return storageOverride;
  try { return globalThis.localStorage || null; } catch (_) { return null; }
}

function keyFor(key) {
  return `${CHECKPOINT_PREFIX}${String(key || '').trim()}`;
}

/**
 * Long tasks store only progress counters, never account credentials. The
 * server response remains the source of truth when a task resumes.
 */
export function readCheckpoint(key, { storageOverride } = {}) {
  const target = storage(storageOverride);
  if (!target || !key) return null;
  try {
    const value = JSON.parse(target.getItem(keyFor(key)) || 'null');
    if (!value || typeof value !== 'object' || value.version !== 1) return null;
    return sanitizeCheckpoint(value);
  } catch (_) {
    return null;
  }
}

export function writeCheckpoint(key, value, { storageOverride, now = () => Date.now() } = {}) {
  const target = storage(storageOverride);
  if (!target || !key) return false;
  const sanitized = sanitizeCheckpoint(value);
  if (!Object.keys(sanitized).length) return false;
  const row = { ...sanitized, version: 1, updatedAt: checkpointNumber(now()) ?? Date.now() };
  try {
    target.setItem(keyFor(key), JSON.stringify(row));
    return true;
  } catch (_) {
    return false;
  }
}

export function clearCheckpoint(key, { storageOverride } = {}) {
  const target = storage(storageOverride);
  if (!target || !key) return false;
  try {
    target.removeItem(keyFor(key));
    return true;
  } catch (_) {
    return false;
  }
}

export function checkpointKey(task, account) {
  // Plain identity keys are intentionally disabled. Use hashedCheckpointKey
  // for persistent data so role ids, uids and names never reach storage.
  void task;
  void account;
  return '';
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Persistent checkpoint keys use a one-way digest so role ids and names are
 * not written to localStorage. Environments without Web Crypto simply run
 * without cross-page resume.
 */
export async function hashedCheckpointKey(task, account) {
  const identity = String(account?.roleId || account?.uid || account?.id || account?.name || '').trim();
  const subtle = globalThis.crypto?.subtle;
  if (!identity || !subtle || typeof TextEncoder === 'undefined') return '';
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const name = String(task || '').trim();
  if (!name || name.length > 40) return '';
  return `${name}:${hex(digest).slice(0, 32)}`;
}
