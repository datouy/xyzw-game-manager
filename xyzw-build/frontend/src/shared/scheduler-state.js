export const SCHEDULER_STATE_VERSION = 2;
export const MIN_RETRY_MS = 5 * 60 * 1000;
export const MAX_RETRY_MS = 6 * 60 * 60 * 1000;
export const RUNNING_GUARD_MS = 20 * 60 * 1000;
export const SALT_DEFAULT_INTERVAL_MINUTES = 60;

export const SCHEDULER_TASKS = Object.freeze({
  hangup: { label: '挂机奖励与好友加钟', intervalMs: 8 * 60 * 60 * 1000 },
  salt: { label: '盐罐策略', intervalMs: SALT_DEFAULT_INTERVAL_MINUTES * 60 * 1000 },
  legacy: { label: '功法探索奖励', intervalMs: 6 * 60 * 60 * 1000 },
  activityFree: { label: '活动免费物品', intervalMs: 24 * 60 * 60 * 1000 },
});

function integer(value, fallback, min, max) {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

export function normalizeSchedulerSettings(value = {}) {
  return {
    hangupEnabled: value.hangupEnabled === true,
    hangupIntervalHours: integer(value.hangupIntervalHours, 8, 1, 72),
    saltEnabled: value.saltEnabled === true,
    saltCheckIntervalMinutes: integer(value.saltCheckIntervalMinutes, SALT_DEFAULT_INTERVAL_MINUTES, 5, 720),
    saltMode: ['restart', 'restart_and_claim', 'claim_only', 'observe'].includes(value.saltMode)
      ? value.saltMode
      : 'restart',
    legacyEnabled: value.legacyEnabled === true,
    legacyIntervalHours: integer(value.legacyIntervalHours, 6, 1, 72),
    activityFreeEnabled: value.activityFreeEnabled === true,
    activityFreeIntervalHours: integer(value.activityFreeIntervalHours, 24, 1, 72),
    cautiousMode: value.cautiousMode === true,
    notificationsEnabled: value.notificationsEnabled === true,
    dailySummaryEnabled: value.dailySummaryEnabled === true,
  };
}

export function taskIntervalMs(task, settings) {
  const normalized = normalizeSchedulerSettings(settings);
  if (task === 'hangup') return normalized.hangupIntervalHours * 60 * 60 * 1000;
  if (task === 'salt') return normalized.saltCheckIntervalMinutes * 60 * 1000;
  if (task === 'legacy') return normalized.legacyIntervalHours * 60 * 60 * 1000;
  if (task === 'activityFree') return normalized.activityFreeIntervalHours * 60 * 60 * 1000;
  return SCHEDULER_TASKS[task]?.intervalMs || 0;
}

export function taskEnabled(task, settings) {
  const normalized = normalizeSchedulerSettings(settings);
  if (task === 'hangup') return normalized.hangupEnabled;
  if (task === 'salt') return normalized.saltEnabled;
  if (task === 'legacy') return normalized.legacyEnabled;
  if (task === 'activityFree') return normalized.activityFreeEnabled;
  return false;
}

export function jobKey(task, accountKey) {
  return `${task}:${accountKey}`;
}

export function createSchedulerState(now = Date.now()) {
  return { version: SCHEDULER_STATE_VERSION, jobs: {}, updatedAt: now };
}

export function normalizeSchedulerState(value, now = Date.now()) {
  const state = value && typeof value === 'object' ? value : {};
  const jobs = {};
  for (const [key, row] of Object.entries(state.jobs || {})) {
    if (!row || typeof row !== 'object') continue;
    jobs[key] = {
      task: String(row.task || key.split(':')[0] || ''),
      accountKey: String(row.accountKey || key.slice(key.indexOf(':') + 1)),
      status: ['idle', 'scheduled', 'running', 'success', 'error'].includes(row.status) ? row.status : 'idle',
      attempts: integer(row.attempts, 0, 0, 1_000_000),
      lastAttemptAt: Number(row.lastAttemptAt || 0),
      lastSuccessAt: Number(row.lastSuccessAt || 0),
      nextDueAt: Number(row.nextDueAt || 0),
      durationMs: Number(row.durationMs || 0),
      message: String(row.message || ''),
      claimed: Boolean(row.claimed),
    };
  }
  return { version: SCHEDULER_STATE_VERSION, jobs, updatedAt: Number(state.updatedAt || now) };
}

export function retryDelayMs(attempts) {
  const exponent = Math.max(0, Math.min(12, Number(attempts || 1) - 1));
  return Math.min(MAX_RETRY_MS, MIN_RETRY_MS * (2 ** exponent));
}

export function recoverInterruptedJobs(state, now = Date.now()) {
  const normalized = normalizeSchedulerState(state, now);
  let recovered = 0;
  for (const job of Object.values(normalized.jobs)) {
    if (job.status !== 'running') continue;
    job.status = 'scheduled';
    job.nextDueAt = now;
    job.message = '服务重启后恢复，等待重新执行';
    recovered += 1;
  }
  normalized.updatedAt = now;
  return { state: normalized, recovered };
}

export function ensureJobs(state, accountKeys, settings, now = Date.now()) {
  const normalized = normalizeSchedulerState(state, now);
  const active = new Set();
  for (const accountKey of accountKeys) {
    for (const task of Object.keys(SCHEDULER_TASKS)) {
      const key = jobKey(task, accountKey);
      active.add(key);
      if (!normalized.jobs[key]) {
        normalized.jobs[key] = {
          task,
          accountKey,
          status: 'scheduled',
          attempts: 0,
          lastAttemptAt: 0,
          lastSuccessAt: 0,
          nextDueAt: now,
          durationMs: 0,
          message: '等待首次执行',
          claimed: false,
        };
      }
    }
  }
  for (const key of Object.keys(normalized.jobs)) {
    if (!active.has(key)) delete normalized.jobs[key];
  }
  normalized.updatedAt = now;
  return normalized;
}

export function dueJobs(state, settings, now = Date.now(), { force = false, task = '', accountKey = '' } = {}) {
  const normalized = normalizeSchedulerState(state, now);
  return Object.entries(normalized.jobs)
    .filter(([, job]) => !task || job.task === task)
    .filter(([, job]) => !accountKey || job.accountKey === accountKey)
    .filter(([, job]) => taskEnabled(job.task, settings))
    .filter(([, job]) => force || (job.status !== 'running' && job.nextDueAt <= now))
    .sort((left, right) => left[1].nextDueAt - right[1].nextDueAt)
    .map(([key, job]) => ({ key, ...job }));
}

export function markRunning(state, key, now = Date.now()) {
  const normalized = normalizeSchedulerState(state, now);
  const job = normalized.jobs[key];
  if (!job) throw new Error('调度任务不存在');
  job.status = 'running';
  job.lastAttemptAt = now;
  job.message = '正在执行';
  normalized.updatedAt = now;
  return normalized;
}

export function markSuccess(state, key, settings, result = {}, now = Date.now()) {
  const normalized = normalizeSchedulerState(state, now);
  const job = normalized.jobs[key];
  if (!job) throw new Error('调度任务不存在');
  job.status = 'success';
  job.attempts = 0;
  job.lastSuccessAt = now;
  job.nextDueAt = now + taskIntervalMs(job.task, settings);
  job.durationMs = Math.max(0, Number(result.durationMs || 0));
  job.message = String(result.message || '执行完成');
  job.claimed = Boolean(result.claimed);
  normalized.updatedAt = now;
  return normalized;
}

export function markFailure(state, key, error, now = Date.now(), options = {}) {
  const normalized = normalizeSchedulerState(state, now);
  const job = normalized.jobs[key];
  if (!job) throw new Error('调度任务不存在');
  job.attempts += 1;
  job.status = 'error';
  job.durationMs = Math.max(0, Number(options.durationMs || 0));
  job.nextDueAt = now + (options.retryDelayMs ?? retryDelayMs(job.attempts));
  job.message = `执行失败：${String(error?.message || error || '未知错误')}`;
  normalized.updatedAt = now;
  return normalized;
}

export function publicSchedulerState(state, accounts = [], now = Date.now()) {
  const normalized = normalizeSchedulerState(state, now);
  const names = new Map(accounts.map((account) => [String(account.key), account.name || '未命名角色']));
  const jobs = Object.entries(normalized.jobs).map(([key, job]) => ({
    key,
    ...job,
    accountName: names.get(job.accountKey) || '已移除角色',
    runningGuardUntil: job.status === 'running' ? job.lastAttemptAt + RUNNING_GUARD_MS : 0,
  }));
  return {
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    running: jobs.some((job) => job.status === 'running'),
    nextDueAt: jobs.length ? Math.min(...jobs.map((job) => job.nextDueAt || now)) : 0,
    jobs,
  };
}
