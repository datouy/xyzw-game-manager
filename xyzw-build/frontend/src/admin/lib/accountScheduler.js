import { readTokens, roleIdOf } from '../../lib/tokens.js';

const ATTEMPT_GUARD_MS = 15 * 60 * 1000;
const RETRY_DELAY_MS = 30 * 60 * 1000;
const BUSY_RETRY_DELAY_MS = 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const MAX_TIMER_DELAY_MS = 30 * 60 * 1000;
const MIN_TIMER_DELAY_MS = 60 * 1000;

function accountKey(account) {
  return String(account?.id || account?.name || roleIdOf(account?.token) || '');
}

export function createAccountScheduler(config) {
  const {
    storageKey,
    leaseKey,
    lockName,
    intervalMs,
    getIntervalMs = null,
    isEnabled = () => true,
    refreshEventName = '',
    eventName,
    label,
    runningMessage,
    execute,
  } = config;

  let started = false;
  let ticking = false;
  let timer = null;
  let snapshot = null;
  const listeners = new Set();

  function currentIntervalMs() {
    const value = Number(getIntervalMs ? getIntervalMs() : intervalMs);
    return Number.isFinite(value) && value > 0 ? Math.max(MIN_TIMER_DELAY_MS, value) : intervalMs;
  }

  function emptyState() {
    return { version: 1, accounts: {}, updatedAt: new Date().toISOString() };
  }

  function readState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (!parsed || typeof parsed !== 'object') return emptyState();
      return {
        ...emptyState(),
        ...parsed,
        accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
      };
    } catch {
      return emptyState();
    }
  }

  function writeState(state) {
    localStorage.setItem(storageKey, JSON.stringify({ ...state, updatedAt: new Date().toISOString() }));
  }

  function nextDueAt(record, effectiveIntervalMs = currentIntervalMs()) {
    const lastSuccessAt = Number(record?.lastSuccessAt || 0);
    const lastAttemptAt = Number(record?.lastAttemptAt || 0);
    if (lastAttemptAt > lastSuccessAt) {
      if (record?.status === 'running') return lastAttemptAt + ATTEMPT_GUARD_MS;
      if (record?.status === 'scheduled' && record?.retryAt) return Number(record.retryAt);
      if (record?.status === 'error') return lastAttemptAt + RETRY_DELAY_MS;
    }
    return lastSuccessAt ? lastSuccessAt + effectiveIntervalMs : 0;
  }

  function scheduledAccounts(state = readState()) {
    return readTokens()
      .filter((account) => account?.token)
      .map((account) => {
        const key = accountKey(account);
        const record = state.accounts[key] || {};
        return {
          key,
          name: account.name || `角色 ${key}`,
          server: account.server || '',
          status: record.status || 'scheduled',
          lastSuccessAt: Number(record.lastSuccessAt || 0),
          lastAttemptAt: Number(record.lastAttemptAt || 0),
          lastClaimedAt: Number(record.lastClaimedAt || 0),
          nextDueAt: nextDueAt(record),
          message: record.message || '等待首次自动执行',
        };
      });
  }

  function buildSnapshot(state = readState(), running = ticking) {
    const accounts = scheduledAccounts(state);
    return {
      running,
      label,
      enabled: Boolean(isEnabled()),
      intervalMs: currentIntervalMs(),
      nextDueAt: accounts.length ? Math.min(...accounts.map((account) => account.nextDueAt || Date.now())) : 0,
      accounts,
      updatedAt: new Date().toISOString(),
    };
  }

  function publish(state = readState()) {
    snapshot = buildSnapshot(state);
    for (const listener of listeners) listener(snapshot);
    window.dispatchEvent(new CustomEvent(eventName, { detail: snapshot }));
    return snapshot;
  }

  function delayUntilNextCheck(state = readState()) {
    const accounts = scheduledAccounts(state);
    if (!accounts.length) return MAX_TIMER_DELAY_MS;
    const now = Date.now();
    const dueAt = Math.min(...accounts.map((account) => account.nextDueAt || now));
    const delay = dueAt - now;
    if (delay <= 0) return MIN_TIMER_DELAY_MS;
    return Math.max(MIN_TIMER_DELAY_MS, Math.min(MAX_TIMER_DELAY_MS, delay));
  }

  function scheduleNextCheck() {
    if (!started) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      await checkNow();
      scheduleNextCheck();
    }, delayUntilNextCheck());
  }

  function acquireFallbackLease() {
    const now = Date.now();
    try {
      const current = JSON.parse(localStorage.getItem(leaseKey) || 'null');
      if (current && Number(current.expiresAt || 0) > now) return null;
    } catch {}
    const owner = globalThis.crypto?.randomUUID?.() || `${now}-${Math.random().toString(36).slice(2)}`;
    const lease = { owner, expiresAt: now + LEASE_MS };
    localStorage.setItem(leaseKey, JSON.stringify(lease));
    return lease;
  }

  function releaseFallbackLease(lease) {
    if (!lease) return;
    try {
      const current = JSON.parse(localStorage.getItem(leaseKey) || 'null');
      if (current?.owner === lease.owner) localStorage.removeItem(leaseKey);
    } catch {}
  }

  async function executeDueAccounts({ accountKeys = null, force = false } = {}) {
    if (!isEnabled()) {
      publish();
      return;
    }
    const requested = Array.isArray(accountKeys) ? new Set(accountKeys.map(String)) : null;
    const accounts = readTokens()
      .filter((account) => account?.token)
      .filter((account) => !requested || requested.has(accountKey(account)));
    if (!accounts.length) {
      publish();
      return;
    }

    for (const account of accounts) {
      const key = accountKey(account);
      const state = readState();
      const current = state.accounts[key] || {};
      if (!force && nextDueAt(current) > Date.now()) continue;

      const attemptAt = Date.now();
      state.accounts[key] = {
        ...current,
        status: 'running',
        lastAttemptAt: attemptAt,
        retryAt: 0,
        message: runningMessage,
      };
      writeState(state);
      publish(state);

      try {
        const result = await execute(account);
        if (result?.ok === false) throw new Error(result.message || '执行失败');
        const finishedAt = Date.now();
        const latest = readState();
        latest.accounts[key] = {
          ...(latest.accounts[key] || current),
          status: result?.status || (result?.skipped ? 'checked' : 'success'),
          lastSuccessAt: finishedAt,
          lastAttemptAt: finishedAt,
          lastClaimedAt: result?.claimed ? finishedAt : Number(current.lastClaimedAt || 0),
          retryAt: 0,
          message: result?.message || '执行完成',
        };
        writeState(latest);
        publish(latest);
      } catch (error) {
        const finishedAt = Date.now();
        const latest = readState();
        const connectionBusy = Boolean(error?.connectionBusy);
        latest.accounts[key] = {
          ...(latest.accounts[key] || current),
          status: connectionBusy ? 'scheduled' : 'error',
          lastAttemptAt: finishedAt,
          retryAt: connectionBusy ? finishedAt + BUSY_RETRY_DELAY_MS : 0,
          message: connectionBusy
            ? `连接暂被占用，1 分钟后自动重试：${error.message || error}`
            : `执行失败：${error.message || error}`,
        };
        writeState(latest);
        publish(latest);
      }
    }
  }

  async function withSchedulerLock(callback) {
    if (navigator.locks?.request) {
      let acquired = false;
      await navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        acquired = true;
        await callback();
      });
      return acquired;
    }

    const lease = acquireFallbackLease();
    if (!lease) return false;
    try {
      await callback();
      return true;
    } finally {
      releaseFallbackLease(lease);
    }
  }

  function getSnapshot() {
    return snapshot || buildSnapshot();
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(getSnapshot());
    return () => listeners.delete(listener);
  }

  async function checkNow(options = {}) {
    if (ticking) return getSnapshot();
    ticking = true;
    publish();
    try {
      await withSchedulerLock(() => executeDueAccounts(options));
    } finally {
      ticking = false;
      publish();
    }
    return getSnapshot();
  }

  function start() {
    if (started) return;
    started = true;
    window.addEventListener('storage', (event) => {
      if (event.key === storageKey || event.key === 'gameTokens') publish();
    });
    if (refreshEventName) {
      window.addEventListener(refreshEventName, () => {
        publish();
        scheduleNextCheck();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkNow().finally(scheduleNextCheck);
    });
    checkNow().finally(scheduleNextCheck);
  }

  return { checkNow, getSnapshot, start, subscribe };
}
