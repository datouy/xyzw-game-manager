import {
  checkBackgroundTask,
  getBackgroundTaskSnapshot,
  startBackgroundScheduler,
  subscribeBackgroundTask,
} from './backgroundScheduler.js';

export const SALT_INTERVAL_MS = 30 * 60 * 1000;

export const getSaltScheduleSnapshot = () => getBackgroundTaskSnapshot('salt');
export const subscribeSaltSchedule = (listener) => subscribeBackgroundTask('salt', listener);
export const checkSaltSchedule = (options = {}) => checkBackgroundTask('salt', options);
export const startSaltScheduler = startBackgroundScheduler;
