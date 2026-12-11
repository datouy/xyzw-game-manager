import {
  appendHealthEvents,
  createHealthEvent,
  dailyGains,
  summarizeHealth,
} from './health.js';
import { createDiagnosticPackage } from './diagnostics.js';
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
} from './scheduler-state.js';
import { BACKGROUND_TASKS } from './background-tasks.js';

export const BUSY_RETRY_MS = 60 * 1000;
export const PROTOCOL_RETRY_MS = 6 * 60 * 60 * 1000;
export const BACKGROUND_TICK_MS = 15 * 1000;

export function backgroundAccountKey(account) {
  return String(account?.roleId || account?.uid || account?.id || account?.name || '').trim();
}

export function publicAccountKey(key, digest = '') {
  const text = String(key || '').trim();
  if (!text) return '';
  if (text.startsWith('acct_')) return text;
  return `acct_${digest}`;
}

function dayKey(now) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Persistent scheduler engine shared by the Windows worker and the Android
 * foreground service. Storage, credentials, sessions and notifications are
 * injected so the same state transitions and safety rules run on both hosts.
 */
export function createBackgroundEngine({
  storage,
  credentials,
  notifier = { notify: async () => ({ ok: false, skipped: true }) },
  sessionFactory,
  taskRunner = BACKGROUND_TASKS,
  now = () => Date.now(),
  tickMs = BACKGROUND_TICK_MS,
  digestAccountKey = async () => '',
  setTimer = (callback, delay) => setInterval(callback, delay),
  clearTimer = (timer) => clearInterval(timer),
  schedulerStartDelayMs = 0,
  appVersion = '',
} = {}) {
  if (!storage?.read || !storage?.write) throw new Error('后台状态存储不能为空');
  if (!credentials?.read) throw new Error('后台凭证仓库不能为空');
  if (typeof sessionFactory !== 'function') throw new Error('后台会话工厂不能为空');

  const read = (name, fallback) => storage.read(name, fallback);
  const write = (name, value) => storage.write(name, value);
  let settings = normalizeSchedulerSettings(read('settings', {}));
  let state = read('scheduler', () => createSchedulerState(now()));
  let health = read('health', []);
  const meta = read('meta', { lastSummaryDay: '', startedAt: 0 });
  const monitor = createEngineProtocolMonitor(read('protocol', {}), (value) => write('protocol', value));
  let timer = null;
  let ticking = false;

  function saveState() { write('scheduler', state); }
  function saveSettings() { write('settings', settings); }
  function saveHealth() { write('health', health); }
  function saveMeta() { write('meta', meta); }

  function appendEvents(events) {
    health = appendHealthEvents(health, events);
    saveHealth();
  }

  function credentialsSnapshot() {
    const value = credentials.read() || {};
    return {
      accounts: Array.isArray(value.accounts) ? value.accounts : [],
      bins: value.bins || {},
    };
  }

  function syncJobs() {
    const accounts = credentialsSnapshot().accounts;
    state = ensureJobs(state, accounts.map(backgroundAccountKey).filter(Boolean), settings, now());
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
    if (new Date(now()).getHours() < 20) return;
    const summaries = accounts.map((account) => summarizeHealth(health, backgroundAccountKey(account), now()));
    const failures = summaries.reduce((total, row) => total + row.todayFailureCount, 0);
    const successes = summaries.reduce((total, row) => total + row.todaySuccessCount, 0);
    meta.lastSummaryDay = current;
    saveMeta();
    await notify('XYZW 每日汇总', `今日成功 ${successes} 次，失败 ${failures} 次，涉及 ${accounts.length} 个角色`);
  }

  async function executeJob(job, snapshot) {
    const account = snapshot.accounts.find((row) => backgroundAccountKey(row) === job.accountKey);
    if (!account) throw new Error('后台凭证仓库中没有这个账号');
    const startedAt = now();
    state = markRunning(state, job.key, startedAt);
    saveState();
    const session = sessionFactory({
      account,
      monitor,
      mode: settings.cautiousMode ? 'cautious' : 'normal',
      readBin: (row) => credentials.readBin?.(row) || null,
      persistAccount: (row) => credentials.persistAccount?.(row),
      onEvent: (type, detail) => {
        appendEvents([createHealthEvent({ type, accountKey: job.accountKey, task: job.task, at: now(), message: detail?.message })]);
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
      await notify('XYZW 后台任务失败', `${account.name || '角色'}：${error?.message || error}`);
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
      state = ensureJobs(state, snapshot.accounts.map(backgroundAccountKey).filter(Boolean), settings, now());
      saveState();
      const requestedAccountKey = options.accountKey ? await resolveAccountKey(options.accountKey, snapshot.accounts) : '';
      if (options.accountKey && !snapshot.accounts.some((account) => backgroundAccountKey(account) === requestedAccountKey)) {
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
        const key = backgroundAccountKey(account);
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
          key: backgroundAccountKey(account),
          name: account.name || '未命名角色',
          summary: summarizeHealth(health, backgroundAccountKey(account), now()),
          failedTasks: failedByAccount.get(backgroundAccountKey(account)) || [],
        }))
        .filter((row) => row.failedTasks.length > 0),
    };
  }

  async function publicAccounts(accounts) {
    return Promise.all(accounts.map(async (account) => ({
      key: publicAccountKey(backgroundAccountKey(account), await digestAccountKey(backgroundAccountKey(account))),
      name: account.name || '未命名角色',
      server: account.server || '',
      hasBin: Boolean(account.binKey),
      updatedAt: account.updatedAt || '',
    })));
  }

  async function publicScheduler(accounts) {
    const names = accounts.map((account) => ({ key: backgroundAccountKey(account), name: account.name || '未命名角色' }));
    const scheduler = publicSchedulerState(state, names, now());
    scheduler.jobs = await Promise.all(scheduler.jobs.map(async (job) => {
      const key = publicAccountKey(job.accountKey, await digestAccountKey(job.accountKey));
      return { ...job, key: `${job.task}:${key}`, accountKey: key };
    }));
    return scheduler;
  }

  async function publicHealth(report) {
    return {
      accounts: await Promise.all(report.accounts.map(async (row) => ({ ...row, key: publicAccountKey(row.key, await digestAccountKey(row.key)) }))),
      incomplete: await Promise.all(report.incomplete.map(async (row) => ({ ...row, key: publicAccountKey(row.key, await digestAccountKey(row.key)) }))),
    };
  }

  async function publicHealthHistory() {
    return Promise.all(health.map(async (event) => ({
      ...event,
      accountKey: publicAccountKey(event.accountKey, await digestAccountKey(event.accountKey)),
    })));
  }

  async function status() {
    const accounts = credentialsSnapshot().accounts;
    return {
      ok: true,
      running: Boolean(timer),
      ticking,
      startedAt: meta.startedAt || 0,
      settings,
      scheduler: await publicScheduler(accounts),
      accounts: await publicAccounts(accounts),
      protocol: monitor.publicState(),
    };
  }

  async function resolveAccountKey(value, accounts = credentialsSnapshot().accounts) {
    const requested = String(value || '').trim();
    if (!requested) return '';
    const keys = accounts.map(backgroundAccountKey).filter(Boolean);
    if (keys.includes(requested)) return requested;
    for (const key of keys) {
      if (publicAccountKey(key, await digestAccountKey(key)) === requested) return key;
    }
    return requested;
  }

  return {
    fingerprints: () => structuredClone(monitor.publicState().fingerprints),
    start() {
      if (timer) return status();
      const recovered = recoverInterruptedJobs(state, now());
      state = recovered.state;
      meta.startedAt = now();
      saveState();
      saveMeta();
      syncJobs();
      timer = setTimer(() => { runDue().catch(() => {}); }, tickMs);
      const initial = () => runDue().catch(() => {});
      if (schedulerStartDelayMs > 0) setTimeout(initial, schedulerStartDelayMs);
      else initial();
      return status().then((value) => ({ ...value, recovered: recovered.recovered }));
    },
    async stop() {
      if (timer) clearTimer(timer);
      timer = null;
      return status();
    },
    runDue,
    status,
    health: async () => publicHealth(healthReport()),
    settings: () => ({ ...settings }),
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
    exportCredentials() {
      return credentials.export ? credentials.export() : credentialsSnapshot();
    },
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
    async diagnostics(version = appVersion) {
      return createDiagnosticPackage({
        state: await status(),
        health: await publicHealthHistory(),
        schema: monitor.publicState(),
        generatedAt: new Date(now()).toISOString(),
        appVersion: version,
      });
    },
    monitor,
  };
}

function createEngineProtocolMonitor(saved = {}, persist = () => {}) {
  const state = {
    version: 1,
    fingerprints: { ...(saved.fingerprints || {}) },
    alerts: Array.isArray(saved.alerts) ? saved.alerts.slice(-200) : [],
    updatedAt: Number(saved.updatedAt || 0),
  };
  let blocked = saved.blocked === true;
  const save = (now) => {
    state.updatedAt = now;
    persist(state);
  };
  return {
    get blocked() { return blocked; },
    fingerprints: () => structuredClone(state.fingerprints),
    clearBlocked({ resetFingerprints = true } = {}) {
      blocked = false;
      if (resetFingerprints) {
        state.fingerprints = {};
        save(Date.now());
      }
    },
    observe(observed) {
      if (!observed) return null;
      if (!observed.validation?.ok || observed.changes?.length) {
        blocked = true;
        state.alerts = [...state.alerts, {
          at: observed.at || Date.now(),
          command: observed.command,
          kind: observed.validation?.ok ? 'fingerprint-change' : 'missing-fields',
          message: observed.message || observed.validation?.message || '协议结构发生变化',
          changes: observed.changes || [],
        }].slice(-200);
        save(observed.at || Date.now());
      } else {
        state.fingerprints[observed.command] = observed.fingerprint;
        save(observed.at || Date.now());
      }
      return observed;
    },
    publicState() {
      return {
        version: state.version,
        blocked,
        updatedAt: state.updatedAt,
        fingerprints: state.fingerprints,
        alerts: state.alerts.slice(-50),
      };
    },
  };
}
