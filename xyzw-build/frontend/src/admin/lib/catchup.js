import { roleIdFromAccount, uidFromAccount } from '../../lib/tokens.js';
import {
  catchupStepDefinitions,
  normalizeCatchupRecipe,
} from '../../shared/catchup-recipes.js';
import {
  resetSaltTimer,
  runHangupWithHelpers,
  runLegacyAutoClaim,
  runSaltClaim,
  withRole,
} from './game.js';

export function catchupAccountKey(account) {
  return String(roleIdFromAccount(account) || account?.id || account?.name || '');
}

function groupAccountsByWechat(accounts) {
  const groups = new Map();
  for (const account of accounts) {
    const uid = uidFromAccount(account);
    // Unknown UIDs stay together so two roles from the same WeChat never
    // reconnect at the same time.
    const key = uid ? `uid:${uid}` : 'uid:unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return [...groups.values()];
}

function resultStatus(result) {
  if (result?.ok === false) return 'error';
  if (result?.skipped) return 'skipped';
  return 'success';
}

async function executeStep(step, agent, currentRole) {
  if (step.id === 'hangup') return runHangupWithHelpers(agent, currentRole);
  if (step.id === 'legacy') return runLegacyAutoClaim(agent);
  if (step.id === 'salt') {
    if (step.mode === 'claim_only') return runSaltClaim(agent);
    return resetSaltTimer(agent, currentRole, { onlyRenew: step.mode !== 'restart_and_claim' });
  }
  throw new Error(`未知的收菜步骤：${step.id}`);
}

export async function runCatchupAccount(account, recipe, options = {}) {
  const normalized = normalizeCatchupRecipe(recipe);
  const requested = options.steps?.length
    ? new Set(options.steps)
    : null;
  const plannedSteps = catchupStepDefinitions(normalized)
    .filter((step) => !requested || requested.has(step.id));
  if (!plannedSteps.length) return { accountKey: catchupAccountKey(account), steps: [], stopped: false };

  const stepResults = [];
  let stopped = false;
  try {
    await withRole(account, async (agent, initialRole) => {
    let currentRole = initialRole;
    for (const step of plannedSteps) {
      const startedAt = Date.now();
      if (stopped) {
        const skipped = {
          id: step.id,
          label: step.label,
          status: 'skipped',
          message: '前面的步骤触发保护，后续步骤未执行',
          durationMs: 0,
        };
        stepResults.push(skipped);
        options.onStep?.({ account, accountKey: catchupAccountKey(account), ...skipped });
        continue;
      }
      options.onStep?.({
        account,
        accountKey: catchupAccountKey(account),
        id: step.id,
        label: step.label,
        status: 'running',
        message: step.detail,
        durationMs: 0,
      });
      try {
        const result = await executeStep(step, agent, currentRole);
        if (result?.role) currentRole = { ...currentRole, ...result.role };
        const status = resultStatus(result);
        const item = {
          id: step.id,
          label: step.label,
          status,
          message: result?.message || (status === 'skipped' ? '当前无需操作' : '执行完成'),
          durationMs: Date.now() - startedAt,
        };
        stepResults.push(item);
        options.onStep?.({ account, accountKey: catchupAccountKey(account), ...item });
      } catch (error) {
        const stoppedBySafety = Boolean(error?.cancelled || error?.safetyStop || error?.protocolChanged);
        const item = {
          id: step.id,
          label: step.label,
          status: error?.cancelled ? 'skipped' : 'error',
          message: error?.message || String(error),
          durationMs: Date.now() - startedAt,
        };
        stepResults.push(item);
        options.onStep?.({ account, accountKey: catchupAccountKey(account), ...item });
        if (stoppedBySafety) stopped = true;
      }
    }
    return { accountKey: catchupAccountKey(account), steps: stepResults, stopped };
  }, { source: '首页一键收菜', timeout: 20000 });
  } catch (error) {
    // A safety stop can be raised again when withRole verifies the transport
    // after the callback. Preserve every step that already ran instead of
    // letting the batch wrapper overwrite earlier successes.
    if (!stepResults.length) throw error;
    const message = error?.message || String(error);
    for (const step of plannedSteps.slice(stepResults.length)) {
      const item = {
        id: step.id,
        label: step.label,
        status: 'skipped',
        message: `连接安全保护已触发，后续步骤未执行：${message}`,
        durationMs: 0,
      };
      stepResults.push(item);
      options.onStep?.({ account, accountKey: catchupAccountKey(account), ...item });
    }
    return {
      accountKey: catchupAccountKey(account),
      steps: stepResults,
      stopped: true,
      verificationError: message,
    };
  }
  return { accountKey: catchupAccountKey(account), steps: stepResults, stopped };
}

export async function runCatchupBatch({
  accounts,
  recipe,
  stepIdsByAccount = null,
  onAccountStart,
  onStep,
  onAccountComplete,
} = {}) {
  const normalized = normalizeCatchupRecipe(recipe);
  const allSteps = catchupStepDefinitions(normalized);
  if (!allSteps.length) throw new Error('请至少选择一项收菜任务');
  if (!Array.isArray(accounts) || !accounts.length) throw new Error('请至少选择一个角色');

  const groups = groupAccountsByWechat(accounts);
  const summaries = [];
  await Promise.all(groups.map(async (group) => {
    for (const account of group) {
      const key = catchupAccountKey(account);
      const requested = stepIdsByAccount instanceof Map ? stepIdsByAccount.get(key) : null;
      const allowed = requested?.length ? new Set(requested) : null;
      const planned = allSteps.filter((step) => !allowed || allowed.has(step.id));
      if (!planned.length) continue;
      onAccountStart?.({ account, accountKey: key, steps: planned });
      let summary;
      try {
        summary = await runCatchupAccount(account, normalized, { steps: planned.map((step) => step.id), onStep });
      } catch (error) {
        const message = error?.message || String(error);
        const steps = planned.map((step) => ({
          id: step.id,
          label: step.label,
          status: 'error',
          message,
          durationMs: 0,
        }));
        for (const item of steps) {
          onStep?.({ account, accountKey: key, ...item });
        }
        summary = { accountKey: key, steps, stopped: false };
      }
      summaries.push(summary);
      onAccountComplete?.({ account, ...summary });
    }
  }));
  return summaries;
}
