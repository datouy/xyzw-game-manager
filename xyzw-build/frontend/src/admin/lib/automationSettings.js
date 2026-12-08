export const AUTOMATION_SETTINGS_KEY = 'xyzwAutomationSettingsV1';
export const AUTOMATION_SETTINGS_EVENT = 'xyzw:automation-settings';

export const DEFAULT_AUTOMATION_SETTINGS = Object.freeze({
  hangupEnabled: true,
  hangupIntervalHours: 8,
  saltEnabled: true,
  saltCheckIntervalMinutes: 30,
  saltRenewBeforeMinutes: 30,
  saltOnlyRenew: true,
  legacyEnabled: true,
  legacyIntervalHours: 6,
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
    saltRenewBeforeMinutes: integer(value.saltRenewBeforeMinutes, 30, 1, 1440),
    saltOnlyRenew: value.saltOnlyRenew !== false,
    legacyEnabled: value.legacyEnabled !== false,
    legacyIntervalHours: integer(value.legacyIntervalHours, 6, 1, 72),
  };
}

export function loadAutomationSettings() {
  try {
    return normalizeAutomationSettings(JSON.parse(localStorage.getItem(AUTOMATION_SETTINGS_KEY) || '{}'));
  } catch {
    return normalizeAutomationSettings();
  }
}

export function saveAutomationSettings(value) {
  const normalized = normalizeAutomationSettings(value);
  localStorage.setItem(AUTOMATION_SETTINGS_KEY, JSON.stringify(normalized));
  window.dispatchEvent(new CustomEvent(AUTOMATION_SETTINGS_EVENT, { detail: normalized }));
  return normalized;
}
