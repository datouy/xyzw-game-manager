import { createAccountScheduler } from './accountScheduler.js';
import { runLegacyAutoClaim, withRole } from './game.js';

export const LEGACY_INTERVAL_MS = 6 * 60 * 60 * 1000;

const scheduler = createAccountScheduler({
  storageKey: 'xyzwLegacyScheduleV1',
  leaseKey: 'xyzwAccountSchedulerLeaseV1',
  lockName: 'xyzw-account-scheduler-v1',
  intervalMs: LEGACY_INTERVAL_MS,
  eventName: 'xyzw:legacy-schedule',
  label: '功法探索自动领取',
  runningMessage: '正在检查并领取功法探索奖励',
  async execute(account) {
    return withRole(account, async (agent) => runLegacyAutoClaim(agent));
  },
});

export const getLegacyScheduleSnapshot = scheduler.getSnapshot;
export const subscribeLegacySchedule = scheduler.subscribe;
export const checkLegacySchedule = scheduler.checkNow;
export const startLegacyScheduler = scheduler.start;
