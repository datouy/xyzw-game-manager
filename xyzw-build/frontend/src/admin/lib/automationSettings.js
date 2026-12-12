import { SALT_DEFAULT_INTERVAL_MINUTES } from '../../shared/scheduler-state.js';

export const AUTOMATION_SETTINGS_KEY = 'xyzwAutomationSettingsV1';
export const AUTOMATION_OPT_IN_REVISION_KEY = 'xyzwAutomationSettingsOptInV1';
const AUTOMATION_OPT_IN_REVISION = '1';
export const AUTOMATION_SETTINGS_EVENT = 'xyzw:automation-settings';
export const NATIVE_AUTOMATION_SETTINGS_KEY = 'automation-settings';

export const DEFAULT_AUTOMATION_SETTINGS = Object.freeze({
  hangupEnabled: false,
  hangupIntervalHours: 8,
  saltEnabled: false,
  saltCheckIntervalMinutes: SALT_DEFAULT_INTERVAL_MINUTES,
  saltOnlyRenew: true,
  legacyEnabled: false,
  legacyIntervalHours: 6,
  activityFreeEnabled: false,
  activityFreeIntervalHours: 24,
  cautiousMode: false,
  notificationsEnabled: false,
  dailySummaryEnabled: false,
});

function integer(value, fallback, min, max) {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function normalizeAutomationSettings(value = {}) {
  return {
    hangupEnabled: value.hangupEnabled === true,
    hangupIntervalHours: integer(value.hangupIntervalHours, 8, 1, 72),
    saltEnabled: value.saltEnabled === true,
    saltCheckIntervalMinutes: integer(value.saltCheckIntervalMinutes, SALT_DEFAULT_INTERVAL_MINUTES, 5, 360),
    saltOnlyRenew: value.saltOnlyRenew !== false,
    legacyEnabled: value.legacyEnabled === true,
    legacyIntervalHours: integer(value.legacyIntervalHours, 6, 1, 72),
    activityFreeEnabled: value.activityFreeEnabled === true,
    activityFreeIntervalHours: integer(value.activityFreeIntervalHours, 24, 1, 72),
    cautiousMode: value.cautiousMode === true,
    notificationsEnabled: value.notificationsEnabled === true,
    dailySummaryEnabled: value.dailySummaryEnabled === true,
  };
}

function nativeState() {
  return globalThis.XyzwNativeState || null;
}

function readNativeSettings() {
  const bridge = nativeState();
  if (!bridge || typeof bridge.load !== 'function') return null;
  try {
    const raw = bridge.load(NATIVE_AUTOMATION_SETTINGS_KEY);
    if (!raw) return null;
    if (String(raw).startsWith('__XYZW_STATE_ERROR__:')) throw new Error(String(raw).slice('__XYZW_STATE_ERROR__:'.length));
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (_) {
    return null;
  }
}

function writeNativeSettings(value) {
  const bridge = nativeState();
  if (!bridge || typeof bridge.save !== 'function') return false;
  try {
    const result = JSON.parse(bridge.save(NATIVE_AUTOMATION_SETTINGS_KEY, JSON.stringify(value)) || '{}');
    return result.ok !== false;
  } catch (_) {
    return false;
  }
}

export function loadAutomationSettings() {
  const native = readNativeSettings();
  let loaded;
  if (native) {
    loaded = normalizeAutomationSettings(native);
  } else {
    try {
      loaded = normalizeAutomationSettings(JSON.parse(localStorage.getItem(AUTOMATION_SETTINGS_KEY) || '{}'));
    } catch {
      loaded = normalizeAutomationSettings();
    }
  }
  if (localStorage.getItem(AUTOMATION_OPT_IN_REVISION_KEY) === AUTOMATION_OPT_IN_REVISION) return loaded;
  const optedIn = {
    ...loaded,
    hangupEnabled: false,
    saltEnabled: false,
    legacyEnabled: false,
    activityFreeEnabled: false,
    notificationsEnabled: false,
    dailySummaryEnabled: false,
  };
  localStorage.setItem(AUTOMATION_OPT_IN_REVISION_KEY, AUTOMATION_OPT_IN_REVISION);
  localStorage.setItem(AUTOMATION_SETTINGS_KEY, JSON.stringify(optedIn));
  writeNativeSettings(optedIn);
  return optedIn;
}

export function saveAutomationSettings(value) {
  const normalized = normalizeAutomationSettings(value);
  localStorage.setItem(AUTOMATION_SETTINGS_KEY, JSON.stringify(normalized));
  writeNativeSettings(normalized);
  window.dispatchEvent(new CustomEvent(AUTOMATION_SETTINGS_EVENT, { detail: normalized }));
  return normalized;
}
