import { createAccountScheduler } from './accountScheduler.js';
import { AUTOMATION_SETTINGS_EVENT, loadAutomationSettings } from './automationSettings.js';
import { formatDuration, runHangupWithHelpers, withRole } from './game.js';

export const HANGUP_INTERVAL_MS = 8 * 60 * 60 * 1000;

const scheduler = createAccountScheduler({
  storageKey: 'xyzwHangupScheduleV1',
  leaseKey: 'xyzwAccountSchedulerLeaseV1',
  lockName: 'xyzw-account-scheduler-v1',
  intervalMs: HANGUP_INTERVAL_MS,
  getIntervalMs: () => loadAutomationSettings().hangupIntervalHours * 60 * 60 * 1000,
  isEnabled: () => loadAutomationSettings().hangupEnabled,
  refreshEventName: AUTOMATION_SETTINGS_EVENT,
  eventName: 'xyzw:hangup-schedule',
  label: '挂机奖励与好友加钟自动领取',
  runningMessage: '正在领取挂机奖励并补好友加钟',
  async execute(account) {
    const result = await withRole(
      account,
      async (agent, role) => runHangupWithHelpers(agent, role),
      { source: '挂机奖励自动任务', leaseWaitMs: 60_000 },
    );
    const hangupSeconds = Number(result.role?.hangUp?.hangUpTime || 0);
    return {
      ok: true,
      status: 'success',
      claimed: true,
      message: hangupSeconds > 0
        ? `${result.message}；累计挂机 ${formatDuration(hangupSeconds)}`
        : result.message,
    };
  },
});

export const getHangupScheduleSnapshot = scheduler.getSnapshot;
export const subscribeHangupSchedule = scheduler.subscribe;
export const checkHangupSchedule = scheduler.checkNow;
export const startHangupScheduler = scheduler.start;
