import {
  checkBackgroundTask,
  getBackgroundTaskSnapshot,
  startBackgroundScheduler,
  subscribeBackgroundTask,
} from './backgroundScheduler.js';

export const LEGACY_INTERVAL_MS = 6 * 60 * 60 * 1000;

export const getLegacyScheduleSnapshot = () => getBackgroundTaskSnapshot('legacy');
export const subscribeLegacySchedule = (listener) => subscribeBackgroundTask('legacy', listener);
export const checkLegacySchedule = (options = {}) => checkBackgroundTask('legacy', options);
export const startLegacyScheduler = startBackgroundScheduler;
