import { roleIdFromAccount, uidFromAccount } from '../../lib/tokens.js';
import {
  ARENA_COUNT_STORAGE_KEY,
  BLACK_MARKET_STORAGE_KEY,
  TASK_TYPES,
  loadSavedTaskSelection,
  readActiveTaskPlan,
} from '../../shared/task-catalog.js';
import { taskCompletionMessage } from '../../shared/execution-logs.js';
import {
  BENEFIT_CLAIM_OPTIONS,
  CHALLENGE_ACTIONS,
  DAILY_TASKS,
  MONTHLY_ACTIVITY_OPTIONS,
  getTaskDailySkipReason,
  isConnectionFailure,
  normalizeArenaCount,
  normalizeBlackMarketConfig,
  runBenefitClaims,
  runBlackMarketPlan,
  runChallengeActions,
  runDailyPlan,
  runMonthlyActivityFill,
  runWeeklyFreeGoods,
  runWeeklyLegionPearl,
  sleep,
  withRole,
} from './game.js';

const MAX_CONNECTION_SESSIONS = 6;

function browserStorage() {
  try { return globalThis.localStorage || null; } catch (_) { return null; }
}

function parseJson(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

export function homeAccountKey(account) {
  return String(roleIdFromAccount(account) || account?.id || account?.name || '');
}

export function groupAccountsByWechat(accounts) {
  const groups = new Map();
  for (const account of accounts) {
    const uid = uidFromAccount(account);
    // Unknown UIDs stay together so two roles from the same WeChat never reconnect at once.
    const key = uid ? `uid:${uid}` : 'uid:unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return [...groups.values()];
}

export function loadHomeTaskConfig(storage = browserStorage()) {
  const activePlan = readActiveTaskPlan(storage);
  const arenaCount = normalizeArenaCount(
    storage?.getItem(ARENA_COUNT_STORAGE_KEY) ?? activePlan?.arenaCount,
    3,
  );
  const dailyCounts = Object.fromEntries(DAILY_TASKS.map((item) => [item.id, item.defaultQuantity || 1]));
  if (activePlan?.dailyCounts && typeof activePlan.dailyCounts === 'object') {
    for (const task of DAILY_TASKS) {
      const count = Math.floor(Number(activePlan.dailyCounts[task.id]));
      if (Number.isFinite(count) && count > 0) dailyCounts[task.id] = Math.min(99, count);
    }
  }
  const storedBlackMarket = parseJson(
    storage?.getItem(BLACK_MARKET_STORAGE_KEY),
    activePlan?.blackMarketConfig || null,
  );
  return {
    arenaCount,
    dailyMode: activePlan?.dailyMode === 'custom' ? 'custom' : 'fill',
    dailyCounts,
    blackMarketConfig: normalizeBlackMarketConfig(storedBlackMarket || undefined),
  };
}

export function selectedHomeGroupTasks(groupKey, storage = browserStorage()) {
  const selectedKeys = new Set(loadSavedTaskSelection(storage));
  return TASK_TYPES.filter((item) => item.group === groupKey && selectedKeys.has(item.key));
}

function singleActionOptions(options, enabledKeys) {
  const result = Object.fromEntries(options.map((item) => [item.key, false]));
  for (const key of enabledKeys || []) result[key] = true;
  return result;
}

async function executeTaskDefinition(task, agent, role, context) {
  const {
    arenaCount,
    dailyMode,
    dailyCounts,
    blackMarketConfig,
    signal,
    isPaused,
    onPaused,
    onResumed,
    onProgress,
  } = context;

  if (task.kind === 'benefit') {
    const report = await runBenefitClaims(agent, role, {
      ...singleActionOptions(BENEFIT_CLAIM_OPTIONS, task.actions),
      arenaCount,
      signal,
      isPaused,
      onPaused,
      onResumed,
    });
    return { status: report.status, detail: report.detail, role: report.role, items: report.items };
  }
  if (task.kind === 'challenge') {
    const report = await runChallengeActions(agent, role, {
      ...singleActionOptions(CHALLENGE_ACTIONS, task.actions),
      arenaCount,
      signal,
      isPaused,
      onPaused,
      onResumed,
    });
    return { status: report.status, detail: report.detail, role: report.role, items: report.items };
  }
  if (task.kind === 'daily') {
    const report = await runDailyPlan(agent, role, {
      selectedIds: [task.action],
      mode: dailyMode,
      counts: { ...dailyCounts },
      arenaCount,
      claimRewards: true,
      blackMarket: blackMarketConfig,
      signal,
      isPaused,
    });
    return { status: report.status, detail: report.detail, role: report.role, items: report.items };
  }
  if (task.kind === 'weekly') {
    if (task.action === 'freeGoods') {
      const report = await runWeeklyFreeGoods(agent);
      return { status: report.ok ? '成功' : '部分完成', detail: report.message };
    }
    if (task.action === 'legionPearl') {
      const report = await runWeeklyLegionPearl(agent);
      return { status: report.ok ? '成功' : '部分完成', detail: report.message };
    }
    throw new Error('未知周活动任务');
  }
  if (task.kind === 'monthly') {
    const report = await runMonthlyActivityFill(agent, role, {
      ...singleActionOptions(MONTHLY_ACTIVITY_OPTIONS, [task.action]),
      signal,
      isPaused,
      onPaused,
      onResumed,
      onProgress,
    });
    return {
      status: report.status,
      detail: report.detail,
      role: report.role,
      items: report.items,
      progress: report.progress,
    };
  }
  if (task.kind === 'blackmarket') {
    const report = await runBlackMarketPlan(agent, blackMarketConfig);
    return { status: report.status, detail: report.detail };
  }
  throw new Error('当前任务类型暂不支持自动执行');
}

function summarizeAccount(tasks, stepMap, stopReason = '') {
  const steps = tasks.map((task, index) => stepMap.get(task.key) || {
    task,
    index,
    status: 'skipped',
    detail: stopReason || '未执行',
    durationMs: 0,
  });
  const executed = steps.filter((step) => step.status === 'success');
  const skipped = steps.filter((step) => step.status === 'skipped');
  const failed = steps.filter((step) => ['error', 'partial'].includes(step.status));
  if (tasks.length === 1 && steps[0]) {
    return {
      status: steps[0].status === 'success' ? 'success' : steps[0].status === 'error' ? 'error' : steps[0].status === 'partial' ? 'partial' : 'success',
      detail: steps[0].detail,
    };
  }
  let status = 'success';
  if (stopReason) status = executed.length ? 'partial' : 'error';
  else if (failed.length) status = executed.length || skipped.length ? 'partial' : 'error';
  const parts = [`完成 ${executed.length} 项`];
  if (skipped.length) parts.push(`跳过 ${skipped.length} 项`);
  if (failed.length) parts.push(`失败 ${failed.length} 项`);
  if (stopReason && failed.length === 0) parts.push(stopReason);
  return { status, detail: parts.join('，') };
}

async function runAccountTasks({ account, tasks, config, signal, callbacks }) {
  const key = homeAccountKey(account);
  const name = account?.name || '未命名角色';
  const total = tasks.length;
  const stepMap = new Map();
  let startIndex = 0;
  let connectionSessions = 0;
  let preCallbackFailures = 0;
  let stopReason = '';

  callbacks.onAccountStart?.({ account, key, total });

  const recordStep = (task, index, status, detail, extra = {}) => {
    const step = { task, index, status, detail, ...extra };
    stepMap.set(task.key, step);
    callbacks.onTaskComplete?.({
      account,
      key,
      task,
      index,
      total,
      status,
      detail,
      durationMs: Number(extra.durationMs || 0),
      skipped: Boolean(extra.skipped),
    });
  };

  const markRemaining = (status, detail) => {
    for (let index = startIndex; index < total; index += 1) {
      const task = tasks[index];
      if (!stepMap.has(task.key)) recordStep(task, index, status, detail, { durationMs: 0 });
    }
  };

  const finish = (forcedStatus = '', forcedDetail = '') => {
    const summary = forcedStatus
      ? { status: forcedStatus, detail: forcedDetail }
      : summarizeAccount(tasks, stepMap, stopReason);
    callbacks.onAccountComplete?.({ account, key, status: summary.status, detail: summary.detail });
    return { accountKey: key, status: summary.status, detail: summary.detail };
  };

  while (startIndex < total) {
    if (signal?.aborted) {
      markRemaining('skipped', '已按用户请求停止，剩余任务未执行');
      return finish('stopped', '已按用户请求停止，剩余任务未执行');
    }
    let sessionReachedCallback = false;
    try {
      const result = await withRole(account, async (agent, initialRole) => {
        sessionReachedCallback = true;
        let role = initialRole;
        while (startIndex < total) {
          if (signal?.aborted) return { aborted: true, detail: '已按用户请求停止，剩余任务未执行' };
          const index = startIndex;
          const task = tasks[index];
          const skipReason = getTaskDailySkipReason(role, task.key, { arenaCount: config.arenaCount });
          if (skipReason) {
            recordStep(task, index, 'skipped', skipReason, { skipped: true, durationMs: 0 });
            callbacks.onLog?.('info', taskCompletionMessage({
              accountName: name,
              taskLabel: task.label,
              detail: skipReason,
            }));
            startIndex = index + 1;
            continue;
          }

          callbacks.onTaskStart?.({ account, key, task, index, total });
          callbacks.onLog?.('info', `${name} · 开始 ${task.label}（${index + 1}/${total}）`);
          const startedAt = Date.now();
          try {
            const outcome = await executeTaskDefinition(task, agent, role, {
              ...config,
              signal,
              onProgress: (payload) => callbacks.onProgress?.({
                ...payload,
                account,
                accountKey: key,
                task,
                index,
                total,
              }),
            });
            if (outcome.role) role = { ...role, ...outcome.role };
            const ok = outcome.status === '成功';
            const detail = outcome.detail || (ok ? '执行完成' : '部分完成');
            if (Array.isArray(outcome.items) && outcome.items.length > 1) {
              for (const item of outcome.items) {
                callbacks.onLog?.(item.ok ? 'info' : 'warn', `${name} · ${item.label}：${item.message}`);
              }
            }
            recordStep(task, index, ok ? 'success' : 'partial', detail, {
              durationMs: Date.now() - startedAt,
            });
            callbacks.onLog?.(ok ? 'ok' : 'warn', taskCompletionMessage({
              accountName: name,
              taskLabel: task.label,
              detail,
              ok,
            }));
            startIndex = index + 1;
            if (isConnectionFailure(null, agent) && !ok && startIndex < total) {
              const lost = new Error('连接已断开，准备切换新连接继续剩余任务');
              lost.reconnectRecommended = true;
              throw lost;
            }
          } catch (error) {
            if (error?.cancelled) return { aborted: true, detail: error.message || '任务已停止' };
            if (error?.safetyStop || error?.needsAnswerReview) throw error;
            if (isConnectionFailure(error, agent)) throw error;
            const message = error?.message || String(error);
            recordStep(task, index, 'error', message, { durationMs: Date.now() - startedAt });
            callbacks.onLog?.('err', taskCompletionMessage({
              accountName: name,
              taskLabel: task.label,
              detail: message,
              ok: false,
            }));
            startIndex = index + 1;
          }
        }
        return { aborted: false };
      }, { source: '首页活动', leaseWaitMs: 30_000 });

      if (result?.aborted || signal?.aborted) {
        markRemaining('skipped', result?.detail || '已按用户请求停止，剩余任务未执行');
        return finish('stopped', result?.detail || '已按用户请求停止，剩余任务未执行');
      }
      break;
    } catch (error) {
      if (error?.cancelled || signal?.aborted) {
        const detail = signal?.aborted
          ? '已按用户请求停止，剩余任务未执行'
          : (error?.message || '任务已停止，剩余任务未执行');
        markRemaining('skipped', detail);
        return finish('stopped', detail);
      }
      if (error?.safetyStop || error?.needsAnswerReview) {
        stopReason = error.message || '安全保护已触发';
        markRemaining('skipped', `已停止：${stopReason}`);
        callbacks.onLog?.('err', taskCompletionMessage({
          accountName: name,
          taskLabel: '任务批次',
          detail: `${stopReason}${error?.needsAnswerReview ? '；请到任务页补充答题后重试' : ''}`,
          ok: false,
        }));
        return finish('', '');
      }
      if (!isConnectionFailure(error)) {
        stopReason = error.message || String(error);
        markRemaining('skipped', `未执行：${stopReason}`);
        callbacks.onLog?.('err', taskCompletionMessage({
          accountName: name,
          taskLabel: '任务批次',
          detail: stopReason,
          ok: false,
        }));
        return finish('', '');
      }

      if (!sessionReachedCallback) preCallbackFailures += 1;
      else preCallbackFailures = 0;
      connectionSessions += 1;
      if (preCallbackFailures >= 3 || connectionSessions > MAX_CONNECTION_SESSIONS) {
        const message = `${error.message || '连接中断'}；已自动重连 ${connectionSessions} 次，停止本角色任务`;
        stopReason = message;
        markRemaining('error', message);
        callbacks.onLog?.('err', taskCompletionMessage({
          accountName: name,
          taskLabel: '任务批次',
          detail: message,
          ok: false,
        }));
        return finish('', '');
      }

      const nextTask = tasks[startIndex];
      const continueText = nextTask ? `第 ${startIndex + 1}/${total} 项“${nextTask.label}”` : '收尾核对';
      callbacks.onAccountUpdate?.({
        account,
        key,
        status: 'running',
        detail: `连接中断，正在换新连接继续 ${continueText}`,
      });
      callbacks.onLog?.('warn', `${name} · 连接中断，自动换新连接后从${continueText}继续`);
      await sleep(600 + Math.min(connectionSessions, 5) * 250);
    }
  }

  if (stopReason) markRemaining('skipped', stopReason);
  return finish();
}

export async function runHomeTaskBatch({
  accounts,
  tasks,
  config = {},
  signal,
  callbacks = {},
} = {}) {
  if (!Array.isArray(tasks) || !tasks.length) throw new Error('请至少勾选一项任务');
  if (!Array.isArray(accounts) || !accounts.length) throw new Error('请至少选择一个角色');
  const settings = {
    arenaCount: normalizeArenaCount(config.arenaCount, 3),
    dailyMode: config.dailyMode === 'custom' ? 'custom' : 'fill',
    dailyCounts: config.dailyCounts || {},
    blackMarketConfig: normalizeBlackMarketConfig(config.blackMarketConfig || undefined),
  };
  const groups = groupAccountsByWechat(accounts);
  const summaries = [];
  await Promise.all(groups.map(async (group) => {
    for (const account of group) {
      if (signal?.aborted) {
        const key = homeAccountKey(account);
        callbacks.onAccountStart?.({ account, key, total: tasks.length });
        tasks.forEach((task, index) => callbacks.onTaskComplete?.({
          account,
          key,
          task,
          index,
          total: tasks.length,
          status: 'skipped',
          detail: '已按用户请求停止，未执行',
          durationMs: 0,
          skipped: true,
        }));
        callbacks.onAccountComplete?.({ account, key, status: 'stopped', detail: '已按用户请求停止，未执行' });
        summaries.push({ accountKey: key, status: 'stopped', detail: '已按用户请求停止，未执行' });
        continue;
      }
      const summary = await runAccountTasks({ account, tasks, config: settings, signal, callbacks });
      summaries.push(summary);
    }
  }));
  return summaries;
}
