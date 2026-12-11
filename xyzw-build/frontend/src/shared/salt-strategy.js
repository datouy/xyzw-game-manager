export const SALT_MODES = Object.freeze({
  restart: '只重启，不领取',
  restart_and_claim: '到期领取后重启',
  claim_only: '只领取已到期罐子',
  observe: '只读取状态',
});

export function normalizeSaltPolicy(value = {}) {
  return {
    mode: Object.keys(SALT_MODES).includes(value.mode) ? value.mode : 'restart',
    claimReady: value.claimReady !== false,
    parallel: value.parallel !== false,
    firstThreeAcceleration: false,
    firstThreeAccelerationReason: '前三次加速命令尚未采样，默认禁用',
  };
}

export function readSaltSnapshot(body, now = Date.now()) {
  const role = body?.role || body || {};
  const root = role?.bottleHelpers || {};
  const pots = Object.entries(root.bottleHelper || {}).map(([slot, pot]) => ({
    slot: String(slot),
    bottleType: Number(pot?.bottleType || 0),
    state: Number(pot?.helperState || 0),
    startTime: Number(pot?.startTime || 0),
    stopTime: Number(pot?.stopTime || 0),
    endTime: Number(pot?.endTime || 0),
    obtainCount: Number(pot?.obtainCnt || 0),
    remainingSeconds: Math.max(0, Number(pot?.endTime || pot?.stopTime || 0) - Math.floor(now / 1000)),
  }));
  return {
    helperStopTime: Number(root.helperStopTime || 0),
    remainingSeconds: Math.max(0, Number(root.helperStopTime || 0) - Math.floor(now / 1000)),
    pots,
    parallel: pots.length > 1,
    stateSemanticsVerified: false,
    observedRunningStates: [2],
    stateNote: '真实只读样本中，helperState=2 且 endTime 在未来，可确认 2 表示运行中；其他枚举仍未验证。页面只展示原始值，不据此自动加速或领取。',
  };
}

export function planSaltActions(snapshot, policy, now = Date.now()) {
  const normalized = normalizeSaltPolicy(policy);
  const actions = [];
  if (!snapshot?.pots?.length) return { actions, reason: '没有读取到盐罐状态', policy: normalized };
  const ready = snapshot.pots.filter((pot) => pot.remainingSeconds <= 0);
  if (normalized.mode === 'observe') return { actions, reason: '当前为只读模式', policy: normalized };
  if ((normalized.mode === 'restart_and_claim' || normalized.mode === 'claim_only') && ready.length && normalized.claimReady) actions.push('claim');
  if (normalized.mode === 'restart' || normalized.mode === 'restart_and_claim') {
    // Restart does not interpret helperState. The stop command is allowed to
    // report that there is nothing to stop; start then remains deterministic.
    actions.push('stop');
    actions.push('start');
  }
  return { actions, reason: actions.length ? '' : '当前没有需要执行的动作', policy: normalized, readySlots: ready.map((pot) => pot.slot) };
}
