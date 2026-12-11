import {
  checkBackgroundTask,
  getBackgroundTaskSnapshot,
  startBackgroundScheduler,
  subscribeBackgroundTask,
} from './backgroundScheduler.js';

export const HANGUP_INTERVAL_MS = 8 * 60 * 60 * 1000;

export const getHangupScheduleSnapshot = () => getBackgroundTaskSnapshot('hangup');
export const subscribeHangupSchedule = (listener) => subscribeBackgroundTask('hangup', listener);
export const checkHangupSchedule = (options = {}) => checkBackgroundTask('hangup', options);
export const startHangupScheduler = startBackgroundScheduler;
