import { createAccountScheduler } from './accountScheduler.js';
import { runHangup, withRole } from './game.js';

export const HANGUP_INTERVAL_MS = 8 * 60 * 60 * 1000;

const scheduler = createAccountScheduler({
  storageKey: 'xyzwHangupScheduleV1',
  leaseKey: 'xyzwAccountSchedulerLeaseV1',
  lockName: 'xyzw-account-scheduler-v1',
  intervalMs: HANGUP_INTERVAL_MS,
  eventName: 'xyzw:hangup-schedule',
  label: '自动挂机领取',
  runningMessage: '正在领取挂机奖励',
  async execute(account) {
    await withRole(account, async (agent) => runHangup(agent));
    return { ok: true, status: 'success', claimed: true, message: '挂机奖励已领取' };
  },
});

export const getHangupScheduleSnapshot = scheduler.getSnapshot;
export const subscribeHangupSchedule = scheduler.subscribe;
export const checkHangupSchedule = scheduler.checkNow;
export const startHangupScheduler = scheduler.start;
