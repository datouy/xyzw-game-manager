import { createAccountScheduler } from './accountScheduler.js';
import { AUTOMATION_SETTINGS_EVENT, loadAutomationSettings } from './automationSettings.js';
import { resetSaltTimer, withRole } from './game.js';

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
  label: '盐罐自动重启',
  runningMessage: '正在重启盐罐并重置为 8 小时',
  async execute(account) {
    const settings = loadAutomationSettings();
    return withRole(
      account,
      async (agent, role) => resetSaltTimer(agent, role, { onlyRenew: settings.saltOnlyRenew }),
      { source: '盐罐自动重启任务', leaseWaitMs: 60_000 },
    );
  },
});

export const getSaltScheduleSnapshot = scheduler.getSnapshot;
export const subscribeSaltSchedule = scheduler.subscribe;
export const checkSaltSchedule = scheduler.checkNow;
export const startSaltScheduler = scheduler.start;
