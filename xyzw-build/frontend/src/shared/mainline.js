import { validateResponse } from './schema.js';

export const MAINLINE_CAPABILITIES = Object.freeze({
  read: { command: 'fight_getlevelbattledata', verified: true },
  submit: { command: null, verified: false, reason: 'fight_startlevel 已确认只生成战斗预览；尚无可靠的主线结算与关卡推进命令样本' },
});

export const MAINLINE_RESOURCE_FIELDS = Object.freeze({
  energy: { itemId: 1005, verified: false, label: '物品 #1005（用途未验证）' },
  torch: { itemId: 1007, verified: false, label: '物品 #1007（用途未验证）' },
});

export const DEFAULT_MAINLINE_POLICY = Object.freeze({
  targetLevelId: 0,
  maxAttempts: 20,
  maxDurationMs: 30 * 60 * 1000,
  maxStuckAttempts: 2,
  minPower: 0,
  minEnergy: 0,
  minTorch: 0,
  conservative: true,
});

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeMainlinePolicy(value = {}) {
  return {
    targetLevelId: Math.max(0, Math.floor(number(value.targetLevelId))),
    maxAttempts: Math.max(1, Math.min(500, Math.floor(number(value.maxAttempts, 20)))),
    maxDurationMs: Math.max(60_000, Math.min(12 * 60 * 60 * 1000, number(value.maxDurationMs, 30 * 60 * 1000))),
    maxStuckAttempts: Math.max(1, Math.min(20, Math.floor(number(value.maxStuckAttempts, 2)))),
    minPower: Math.max(0, number(value.minPower)),
    minEnergy: Math.max(0, number(value.minEnergy, 0)),
    minTorch: Math.max(0, number(value.minTorch)),
    conservative: value.conservative !== false,
  };
}

export function readMainlineState(role, battleBody) {
  const validation = validateResponse('fight_getlevelbattledata', battleBody);
  const battle = battleBody?.battleData || {};
  return {
    validation,
    roleLevelId: number(role?.levelId),
    chapter: number(role?.chapter),
    battleLevelId: number(battle?.options?.levelId || battle?.id),
    battleId: number(battle?.id),
    battleVersion: number(battle?.version),
    teamPower: number(battle?.leftTeam?.power || role?.power),
    teamSize: Object.keys(battle?.leftTeam?.team || {}).length,
    enemySize: Object.keys(battle?.rightTeam?.team || {}).length,
    energy: optionalNumber(role?.items?.['1005']?.quantity),
    energyKnown: false,
    energyLabel: MAINLINE_RESOURCE_FIELDS.energy.label,
    torch: optionalNumber(role?.items?.['1007']?.quantity),
    torchKnown: false,
    torchLabel: MAINLINE_RESOURCE_FIELDS.torch.label,
    submitAvailable: false,
    submitReason: MAINLINE_CAPABILITIES.submit.reason,
  };
}

export function createMainlineProgress(now = Date.now()) {
  return { startedAt: now, attempts: 0, stuckAttempts: 0, lastLevelId: 0, stopped: false, stopReason: '', checkpointAt: now };
}

export function evaluateMainlineAttempt(state, policy, progress, now = Date.now()) {
  const normalized = normalizeMainlinePolicy(policy);
  const reasons = [];
  if (!state.validation?.ok) reasons.push(state.validation?.message || '主线战斗数据结构已变化');
  if (state.submitAvailable !== true) reasons.push(state.submitReason);
  if (normalized.targetLevelId > 0 && state.roleLevelId >= normalized.targetLevelId) reasons.push('已达到目标关卡');
  if (progress.attempts >= normalized.maxAttempts) reasons.push('已达到挑战次数上限');
  if (now - progress.startedAt >= normalized.maxDurationMs) reasons.push('已达到时间上限');
  if (progress.stuckAttempts >= normalized.maxStuckAttempts) reasons.push('连续卡关次数达到上限');
  if (normalized.minPower > 0 && state.teamPower < normalized.minPower) reasons.push('战前战力低于安全下限');
  if (normalized.minEnergy > 0 && state.energyKnown !== true) reasons.push('物品 #1005 的体力用途未验证，无法确认安全下限');
  else if (normalized.minEnergy > 0 && state.energy < normalized.minEnergy) reasons.push('体力不足');
  if (normalized.minTorch > 0 && state.torchKnown !== true) reasons.push('物品 #1007 的火把用途未验证，无法确认安全下限');
  else if (normalized.minTorch > 0 && state.torch < normalized.minTorch) reasons.push('火把不足');
  if (state.teamSize <= 0) reasons.push('当前没有可出战阵容');
  return { allowed: reasons.length === 0, reasons, conservative: normalized.conservative };
}

export function updateMainlineProgress(progress, before, after, now = Date.now()) {
  const next = { ...progress, attempts: progress.attempts + 1, checkpointAt: now };
  const advanced = Number(after?.roleLevelId || 0) > Number(before?.roleLevelId || 0)
    || Number(after?.battleLevelId || 0) > Number(before?.battleLevelId || 0);
  next.stuckAttempts = advanced ? 0 : progress.stuckAttempts + 1;
  next.lastLevelId = Number(after?.roleLevelId || before?.roleLevelId || 0);
  return next;
}
