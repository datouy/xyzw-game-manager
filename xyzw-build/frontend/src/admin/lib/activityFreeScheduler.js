import {
  checkBackgroundTask,
  getBackgroundTaskSnapshot,
  startBackgroundScheduler,
  subscribeBackgroundTask,
} from './backgroundScheduler.js';

export const ACTIVITY_FREE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const getActivityFreeScheduleSnapshot = () => getBackgroundTaskSnapshot('activityFree');
export const subscribeActivityFreeSchedule = (listener) => subscribeBackgroundTask('activityFree', listener);
export const checkActivityFreeSchedule = (options = {}) => checkBackgroundTask('activityFree', options);
export const startActivityFreeScheduler = startBackgroundScheduler;
