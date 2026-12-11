export const AUTOMATION_SETTINGS_KEY = 'xyzwAutomationSettingsV1';
export const AUTOMATION_SETTINGS_EVENT = 'xyzw:automation-settings';
export const NATIVE_AUTOMATION_SETTINGS_KEY = 'automation-settings';

export const DEFAULT_AUTOMATION_SETTINGS = Object.freeze({
  hangupEnabled: true,
  hangupIntervalHours: 8,
  saltEnabled: true,
  saltCheckIntervalMinutes: 30,
  saltOnlyRenew: true,
  legacyEnabled: true,
  legacyIntervalHours: 6,
  activityFreeEnabled: false,
  activityFreeIntervalHours: 24,
  cautiousMode: false,
  notificationsEnabled: true,
  dailySummaryEnabled: true,
});

function integer(value, fallback, min, max) {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function normalizeAutomationSettings(value = {}) {
  return {
    hangupEnabled: value.hangupEnabled !== false,
    hangupIntervalHours: integer(value.hangupIntervalHours, 8, 1, 72),
    saltEnabled: value.saltEnabled !== false,
    saltCheckIntervalMinutes: integer(value.saltCheckIntervalMinutes, 30, 5, 360),
    saltOnlyRenew: value.saltOnlyRenew !== false,
    legacyEnabled: value.legacyEnabled !== false,
    legacyIntervalHours: integer(value.legacyIntervalHours, 6, 1, 72),
    activityFreeEnabled: value.activityFreeEnabled === true,
    activityFreeIntervalHours: integer(value.activityFreeIntervalHours, 24, 1, 72),
    cautiousMode: value.cautiousMode === true,
    notificationsEnabled: value.notificationsEnabled !== false,
    dailySummaryEnabled: value.dailySummaryEnabled !== false,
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
  if (native) return normalizeAutomationSettings(native);
  try {
    return normalizeAutomationSettings(JSON.parse(localStorage.getItem(AUTOMATION_SETTINGS_KEY) || '{}'));
  } catch {
    return normalizeAutomationSettings();
  }
}

export function saveAutomationSettings(value) {
  const normalized = normalizeAutomationSettings(value);
  localStorage.setItem(AUTOMATION_SETTINGS_KEY, JSON.stringify(normalized));
  writeNativeSettings(normalized);
  window.dispatchEvent(new CustomEvent(AUTOMATION_SETTINGS_EVENT, { detail: normalized }));
  return normalized;
}
