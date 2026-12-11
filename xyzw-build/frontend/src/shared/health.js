export const HEALTH_HISTORY_LIMIT = 2000;

export function createHealthEvent({ type, accountKey, task = '', at = Date.now(), durationMs = 0, message = '', gain = 0, gains = null }) {
  if (!['success', 'failure', 'reconnect', 'token-refresh'].includes(type)) throw new Error('未知健康事件类型');
  const normalizedGains = {};
  for (const [key, value] of Object.entries(gains || {})) {
    const number = Number(value);
    if (Number.isFinite(number) && number !== 0) normalizedGains[key] = number;
  }
  return {
    type,
    accountKey: String(accountKey || ''),
    task: String(task || ''),
    at,
    durationMs: Math.max(0, Number(durationMs || 0)),
    message: String(message || ''),
    gain: Number(gain || 0),
    gains: normalizedGains,
  };
}

export function appendHealthEvents(history, events, limit = HEALTH_HISTORY_LIMIT) {
  const rows = [...(Array.isArray(history) ? history : []), ...(Array.isArray(events) ? events : [events])]
    .filter(Boolean)
    .sort((left, right) => Number(left.at || 0) - Number(right.at || 0));
  return rows.slice(Math.max(0, rows.length - limit));
}

export function summarizeHealth(history, accountKey = '', now = Date.now()) {
  const rows = (Array.isArray(history) ? history : []).filter((event) => !accountKey || event.accountKey === accountKey);
  const successes = rows.filter((event) => event.type === 'success');
  const failures = rows.filter((event) => event.type === 'failure');
  const latest = (type) => rows.filter((event) => event.type === type).at(-1)?.at || 0;
  const total = successes.length + failures.length;
  const durations = successes.map((event) => Number(event.durationMs || 0)).filter((value) => value > 0);
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const today = rows.filter((event) => Number(event.at || 0) >= dayStart.getTime());
  return {
    accountKey,
    successCount: successes.length,
    failureCount: failures.length,
    successRate: total ? successes.length / total : 0,
    averageDurationMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : 0,
    lastSuccessAt: latest('success'),
    lastFailureAt: latest('failure'),
    lastReconnectAt: latest('reconnect'),
    lastTokenRefreshAt: latest('token-refresh'),
    todaySuccessCount: today.filter((event) => event.type === 'success').length,
    todayFailureCount: today.filter((event) => event.type === 'failure').length,
    incomplete: failures.length > 0 && latest('failure') > latest('success'),
  };
}

export function dailyGain(history, accountKey, now = Date.now()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  return (Array.isArray(history) ? history : [])
    .filter((event) => event.accountKey === accountKey && event.type === 'success' && Number(event.at || 0) >= dayStart.getTime())
    .reduce((sum, event) => sum + Number(event.gain || 0), 0);
}

export function dailyGains(history, accountKey, now = Date.now()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const totals = {};
  for (const event of Array.isArray(history) ? history : []) {
    if (event.accountKey !== accountKey || event.type !== 'success' || Number(event.at || 0) < dayStart.getTime()) continue;
    for (const [key, value] of Object.entries(event.gains || {})) totals[key] = Number(totals[key] || 0) + Number(value || 0);
  }
  return totals;
}
