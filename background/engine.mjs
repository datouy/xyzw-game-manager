import path from 'node:path';
import { createHash } from 'node:crypto';
import { createJsonStore } from './json-store.mjs';
import { createProtocolMonitor } from './protocol-monitor.mjs';
import { BACKGROUND_TASKS } from './tasks.mjs';
import { createBackgroundSession } from './session.mjs';
import {
  appendHealthEvents,
  createHealthEvent,
  dailyGains,
  summarizeHealth,
} from '../xyzw-build/frontend/src/shared/health.js';
import { createDiagnosticPackage } from '../xyzw-build/frontend/src/shared/diagnostics.js';
import {
  createSchedulerState,
  dueJobs,
  ensureJobs,
  markFailure,
  markRunning,
  markSuccess,
  normalizeSchedulerSettings,
  publicSchedulerState,
  recoverInterruptedJobs,
} from '../xyzw-build/frontend/src/shared/scheduler-state.js';

const BUSY_RETRY_MS = 60 * 1000;
const PROTOCOL_RETRY_MS = 6 * 60 * 60 * 1000;
const TICK_MS = 15 * 1000;

function accountKey(account) {
  return String(account.roleId || account.uid || account.id || account.name || '').trim();
}

/**
 * Public account handles are stable, irreversible digests. Role ids, uids and
 * names never leave the worker through status, health or diagnostics payloads.
 */
export function publicAccountKey(key) {
  const text = String(key || '').trim();
  if (!text) return '';
  if (text.startsWith('acct_')) return text;
  return `acct_${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
}

function publicAccounts(accounts) {
  return accounts.map((account) => ({
    key: publicAccountKey(accountKey(account)),
    name: account.name || '未命名角色',
    server: account.server || '',
    hasBin: Boolean(account.binKey),
    updatedAt: account.updatedAt || '',
  }));
}

function namedAccounts(accounts) {
  return accounts.map((account) => ({ key: accountKey(account), name: account.name || '未命名角色' }));
}

function publicScheduler(state, accounts, now) {
  const scheduler = publicSchedulerState(state, namedAccounts(accounts), now);
  scheduler.jobs = scheduler.jobs.map((job) => ({
    ...job,
    key: `${job.task}:${publicAccountKey(job.accountKey)}`,
    accountKey: publicAccountKey(job.accountKey),
  }));
  return scheduler;
}

function publicHealth(report) {
  return {
    accounts: report.accounts.map((row) => ({ ...row, key: publicAccountKey(row.key) })),
    incomplete: report.incomplete.map((row) => ({ ...row, key: publicAccountKey(row.key) })),
  };
}

function publicHealthHistory(events) {
  return events.map((event) => ({ ...event, accountKey: publicAccountKey(event.accountKey) }));
}

function dayKey(now) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function createBackgroundEngine({
  stateDir,
  credentials = {
    list: () => [],
    read: () => ({ accounts: [], bins: {} }),
    replace: () => [],
    remove: () => ({ removed: 0 }),
    clear: () => ({ ok: true }),
    persistAccount: () => {},
    readBin: () => null,
  },
  notifier = { notify: async () => ({ ok: false, skipped: true }) },
  sessionFactory = createBackgroundSession,
  taskRunner = BACKGROUND_TASKS,
  now = () => Date.now(),
  tickMs = TICK_MS,
} = {}) {
  if (!stateDir) throw new Error('后台状态目录不能为空');
  const stores = {
    scheduler: createJsonStore(path.join(stateDir, 'scheduler.json'), () => createSchedulerState(now())),
    settings: createJsonStore(path.join(stateDir, 'settings.json'), {}),
    health: createJsonStore(path.join(stateDir, 'health.json'), []),
    protocol: createJsonStore(path.join(stateDir, 'schema-fingerprints.json'), {}),
    meta: createJsonStore(path.join(stateDir, 'meta.json'), { lastSummaryDay: '', startedAt: 0 }),
  };
  let settings = normalizeSchedulerSettings(stores.settings.read());
  let state = stores.scheduler.read();
  let health = stores.health.read();
  const meta = stores.meta.read();
  const monitor = createProtocolMonitor(stores.protocol.read(), { persist: (value) => stores.protocol.write(value) });
  let timer = null;
  let ticking = false;
  let stopped = false;

  function saveState() { stores.scheduler.write(state); }
  function saveSettings() { stores.settings.write(settings); }
  function saveHealth() { stores.health.write(health); }
  function saveMeta() { stores.meta.write(meta); }

  function appendEvents(events) {
    health = appendHealthEvents(health, events);
    saveHealth();
  }

  function credentialsSnapshot() {
    const value = credentials.read();
    return {
      accounts: Array.isArray(value.accounts) ? value.accounts : [],
      bins: value.bins || {},
    };
  }

  function exportCredentials() {
    const value = credentialsSnapshot();
    return {
      accounts: value.accounts,
      bins: Object.fromEntries(Object.entries(value.bins).map(([key, buffer]) => [key, Buffer.from(buffer).toString('base64')])),
    };
  }

  function syncJobs() {
    const accounts = credentialsSnapshot().accounts;
    state = ensureJobs(state, accounts.map(accountKey).filter(Boolean), settings, now());
    saveState();
    return accounts;
  }

  async function notify(title, message) {
    if (!settings.notificationsEnabled) return;
    try { await notifier.notify(title, message); } catch (_) {}
  }

  async function maybeDailySummary() {
    if (!settings.dailySummaryEnabled) return;
    const current = dayKey(now());
    if (meta.lastSummaryDay === current) return;
    const accounts = credentialsSnapshot().accounts;
    if (!accounts.length) return;
    const hour = new Date(now()).getHours();
    if (hour < 20) return;
    const summaries = accounts.map((account) => summarizeHealth(health, accountKey(account), now()));
    const failures = summaries.reduce((total, row) => total + row.todayFailureCount, 0);
    const successes = summaries.reduce((total, row) => total + row.todaySuccessCount, 0);
    meta.lastSummaryDay = current;
    saveMeta();
    await notify('XYZW 每日汇总', `今日成功 ${successes} 次，失败 ${failures} 次，涉及 ${accounts.length} 个角色`);
  }

  async function executeJob(job, snapshot) {
    const account = snapshot.accounts.find((row) => accountKey(row) === job.accountKey);
    if (!account) throw new Error('后台凭证仓库中没有这个账号');
    const startedAt = now();
    state = markRunning(state, job.key, startedAt);
    saveState();
    const session = sessionFactory({
      account,
      monitor,
      mode: settings.cautiousMode ? 'cautious' : 'normal',
      readBin: (row) => credentials.readBin(row),
      persistAccount: (row) => credentials.persistAccount(row),
      onEvent: (type, detail) => {
        appendEvents([createHealthEvent({ type, accountKey: job.accountKey, task: job.task, at: now(), message: detail.message })]);
      },
    });
    try {
      await session.connect();
      const result = await taskRunner[job.task](session, settings);
      const finishedAt = now();
      state = markSuccess(state, job.key, settings, { ...result, durationMs: finishedAt - startedAt }, finishedAt);
      saveState();
      appendEvents([createHealthEvent({
        type: 'success',
        accountKey: job.accountKey,
        task: job.task,
        at: finishedAt,
        durationMs: finishedAt - startedAt,
        message: result?.message || '执行完成',
      })]);
      return { ok: true, key: job.key, message: result?.message || '执行完成' };
    } catch (error) {
      const finishedAt = now();
      const retryDelayMs = error?.connectionBusy
        ? BUSY_RETRY_MS
        : error?.protocolChanged
          ? PROTOCOL_RETRY_MS
          : undefined;
      state = markFailure(state, job.key, error, finishedAt, { durationMs: finishedAt - startedAt, retryDelayMs });
      saveState();
      appendEvents([createHealthEvent({
        type: 'failure',
        accountKey: job.accountKey,
        task: job.task,
        at: finishedAt,
        durationMs: finishedAt - startedAt,
        message: error?.message || String(error),
      })]);
      await notify('XYZW 后台任务失败', `${account.name || job.accountKey}：${error?.message || error}`);
      return { ok: false, key: job.key, error: error?.message || String(error), connectionBusy: Boolean(error?.connectionBusy) };
    } finally {
      await session.close?.();
    }
  }

  async function runDue(options = {}) {
    if (ticking) return { ok: true, busy: true, results: [] };
    ticking = true;
    const results = [];
    try {
      const snapshot = credentialsSnapshot();
      state = ensureJobs(state, snapshot.accounts.map(accountKey).filter(Boolean), settings, now());
      saveState();
      const requestedAccountKey = options.accountKey ? resolveAccountKey(options.accountKey) : '';
      if (options.accountKey && !snapshot.accounts.some((account) => accountKey(account) === requestedAccountKey)) {
        return { ok: false, results: [], error: '后台凭证仓库中没有这个账号' };
      }
      const jobs = dueJobs(state, settings, now(), { ...options, accountKey: requestedAccountKey });
      for (const job of jobs) results.push(await executeJob(job, snapshot));
      await maybeDailySummary();
      return { ok: results.every((row) => row.ok), results };
    } finally {
      ticking = false;
    }
  }

  function healthReport() {
    const accounts = credentialsSnapshot().accounts;
    const failedByAccount = new Map();
    for (const job of Object.values(state.jobs || {})) {
      if (job.status !== 'error') continue;
      const rows = failedByAccount.get(job.accountKey) || [];
      rows.push({ task: job.task, message: job.message, attempts: job.attempts, nextDueAt: job.nextDueAt });
      failedByAccount.set(job.accountKey, rows);
    }
    return {
      accounts: accounts.map((account) => {
        const key = accountKey(account);
        return {
          key,
          name: account.name || '未命名角色',
          summary: summarizeHealth(health, key, now()),
          todayGains: dailyGains(health, key, now()),
          failedTasks: failedByAccount.get(key) || [],
        };
      }),
      incomplete: accounts
        .map((account) => ({
          key: accountKey(account),
          name: account.name || '未命名角色',
          summary: summarizeHealth(health, accountKey(account), now()),
          failedTasks: failedByAccount.get(accountKey(account)) || [],
        }))
        .filter((row) => row.failedTasks.length > 0),
    };
  }

  function status() {
    const accounts = credentialsSnapshot().accounts;
    return {
      ok: true,
      running: Boolean(timer),
      ticking,
      startedAt: meta.startedAt || 0,
      settings,
      scheduler: publicScheduler(state, accounts, now()),
      accounts: publicAccounts(accounts),
      protocol: monitor.publicState(),
    };
  }

  function resolveAccountKey(value) {
    const requested = String(value || '').trim();
    if (!requested) return '';
    const keys = credentialsSnapshot().accounts.map(accountKey).filter(Boolean);
    if (keys.includes(requested)) return requested;
    return keys.find((key) => publicAccountKey(key) === requested) || requested;
  }

  return {
    start() {
      if (timer) return status();
      stopped = false;
      const recovered = recoverInterruptedJobs(state, now());
      state = recovered.state;
      meta.startedAt = now();
      saveState();
      saveMeta();
      syncJobs();
      timer = setInterval(() => { runDue().catch(() => {}); }, tickMs);
      runDue().catch(() => {});
      return { ...status(), recovered: recovered.recovered };
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      return status();
    },
    runDue,
    status,
    health: () => publicHealth(healthReport()),
    settings() { return { ...settings }; },
    updateSettings(value) {
      settings = normalizeSchedulerSettings({ ...settings, ...(value || {}) });
      saveSettings();
      syncJobs();
      return { ...settings };
    },
    syncCredentials(value, options = {}) {
      const result = credentials.replace(value, options);
      syncJobs();
      return publicAccounts(Array.isArray(result) ? result : credentialsSnapshot().accounts);
    },
    exportCredentials,
    removeCredential(key) {
      const result = credentials.remove(resolveAccountKey(key));
      syncJobs();
      return result;
    },
    clearCredentials() {
      const result = credentials.clear();
      state = createSchedulerState(now());
      saveState();
      return result;
    },
    retryIncomplete() {
      const failedJobs = new Set();
      for (const row of healthReport().incomplete) {
        for (const task of row.failedTasks) failedJobs.add(`${task.task}:${row.key}`);
      }
      for (const job of Object.values(state.jobs || {})) {
        const key = `${job.task}:${job.accountKey}`;
        if (!failedJobs.has(key)) continue;
        job.status = 'scheduled';
        job.nextDueAt = now();
        job.message = '手动重试，等待执行';
      }
      saveState();
      return runDue();
    },
    clearProtocolBlock() {
      monitor.clearBlocked();
      return monitor.publicState();
    },
    diagnostics(appVersion = '') {
      return createDiagnosticPackage({
        state: status(),
        health: publicHealthHistory(health),
        schema: monitor.publicState(),
        generatedAt: new Date(now()).toISOString(),
        appVersion,
      });
    },
    monitor,
  };
}
