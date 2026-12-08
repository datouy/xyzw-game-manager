import { createAccountScheduler } from './accountScheduler.js';
import { AUTOMATION_SETTINGS_EVENT, loadAutomationSettings } from './automationSettings.js';
import { renewSalt, withRole } from './game.js';

export const SALT_INTERVAL_MS = 30 * 60 * 1000;

const scheduler = createAccountScheduler({
  storageKey: 'xyzwSaltScheduleV1',
  leaseKey: 'xyzwAccountSchedulerLeaseV1',
  lockName: 'xyzw-account-scheduler-v1',
  intervalMs: SALT_INTERVAL_MS,
  getIntervalMs: () => loadAutomationSettings().saltCheckIntervalMinutes * 60 * 1000,
  isEnabled: () => loadAutomationSettings().saltEnabled,
  refreshEventName: AUTOMATION_SETTINGS_EVENT,
  eventName: 'xyzw:salt-schedule',
  label: '盐罐自动续期',
  runningMessage: '正在检查盐罐剩余时间',
  async execute(account) {
    const settings = loadAutomationSettings();
    return withRole(account, async (agent, role) => renewSalt(agent, role, {
      thresholdMinutes: settings.saltRenewBeforeMinutes,
      onlyRenew: settings.saltOnlyRenew,
    }), { source: '盐罐自动任务', leaseWaitMs: 60_000 });
  },
});

export const getSaltScheduleSnapshot = scheduler.getSnapshot;
export const subscribeSaltSchedule = scheduler.subscribe;
export const checkSaltSchedule = scheduler.checkNow;
export const startSaltScheduler = scheduler.start;
