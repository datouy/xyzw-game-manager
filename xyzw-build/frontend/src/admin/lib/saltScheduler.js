import {
  checkBackgroundTask,
  getBackgroundTaskSnapshot,
  startBackgroundScheduler,
  subscribeBackgroundTask,
} from './backgroundScheduler.js';
import { SALT_DEFAULT_INTERVAL_MINUTES } from '../../shared/scheduler-state.js';

export const SALT_INTERVAL_MS = SALT_DEFAULT_INTERVAL_MINUTES * 60 * 1000;

export const getSaltScheduleSnapshot = () => getBackgroundTaskSnapshot('salt');
export const subscribeSaltSchedule = (listener) => subscribeBackgroundTask('salt', listener);
export const checkSaltSchedule = (options = {}) => checkBackgroundTask('salt', options);
export const startSaltScheduler = startBackgroundScheduler;
