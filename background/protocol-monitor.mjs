import { diffFingerprint, responseFingerprint, validateResponse } from '../xyzw-build/frontend/src/shared/schema.js';

export const PROTOCOL_MONITOR_VERSION = 1;

export function createProtocolMonitor(saved = {}, { persist = () => {} } = {}) {
  const state = {
    version: PROTOCOL_MONITOR_VERSION,
    fingerprints: { ...(saved.fingerprints || {}) },
    alerts: Array.isArray(saved.alerts) ? saved.alerts.slice(-200) : [],
    updatedAt: Number(saved.updatedAt || 0),
  };
  let blocked = false;

  function save(now) {
    state.updatedAt = now;
    persist(state);
  }

  function alert(now, command, kind, message, changes = []) {
    const row = { at: now, command, kind, message, changes };
    state.alerts = [...state.alerts, row].slice(-200);
    blocked = true;
    save(now);
    return row;
  }

  return {
    state,
    get blocked() { return blocked; },
    clearBlocked({ resetFingerprints = true } = {}) {
      blocked = false;
      if (resetFingerprints) {
        state.fingerprints = {};
        save(Date.now());
      }
    },
    observe(command, body, now = Date.now()) {
      const validation = validateResponse(command, body);
      const fingerprint = responseFingerprint(command, body);
      const previous = state.fingerprints[command];
      const changes = previous ? diffFingerprint(previous, fingerprint) : [];
      if (!validation.ok) {
        alert(now, command, 'missing-fields', validation.message || '协议字段缺失', changes);
      } else if (changes.length) {
        alert(now, command, 'fingerprint-change', `协议字段类型变化：${changes.map((row) => row.field).join('、')}`, changes);
      } else {
        state.fingerprints[command] = fingerprint;
        save(now);
      }
      return { validation, fingerprint, changes, blocked };
    },
    publicState() {
      return {
        version: state.version,
        blocked,
        updatedAt: state.updatedAt,
        fingerprints: state.fingerprints,
        alerts: state.alerts.slice(-50),
      };
    },
  };
}
