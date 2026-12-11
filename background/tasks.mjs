// The task implementations live in the browser-safe shared module so the
// Windows worker and Android foreground scheduler cannot drift apart.
export {
  BACKGROUND_TASKS,
  ROLE_REQUEST,
  runActivityFreeTask,
  runHangupTask,
  runLegacyTask,
  runSaltTask,
} from '../xyzw-build/frontend/src/shared/background-tasks.js';
