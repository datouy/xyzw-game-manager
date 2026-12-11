const SECRET_KEYS = /(token|roleToken|gameToken|bin|cookie|authorization|password|secret|private.?key|uKey|openId|roleId|uid|headImg|avatar|nickname|roleName|name)/i;
const SAFE_NAME_KEYS = new Set(['commandName', 'activityName', 'taskName', 'fieldName']);

function redactString(value) {
  return value
    .replace(/([?&](?:p|token|roleToken)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:roleToken|token|openId|uKey)\b\s*[:=]\s*["']?)[^"',}\s]+/gi, '$1[REDACTED]');
}

export function sanitizeDiagnostic(value, key = '', depth = 0) {
  if (depth > 12) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return SECRET_KEYS.test(key) && !SAFE_NAME_KEYS.has(key) ? '[REDACTED]' : redactString(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => sanitizeDiagnostic(item, key, depth + 1));
  const result = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    if (SECRET_KEYS.test(childKey) && !SAFE_NAME_KEYS.has(childKey)) {
      result[childKey] = '[REDACTED]';
      continue;
    }
    result[childKey] = sanitizeDiagnostic(childValue, childKey, depth + 1);
  }
  return result;
}

export function createDiagnosticPackage({ state = {}, health = [], schema = [], generatedAt = new Date().toISOString(), appVersion = '' } = {}) {
  return {
    format: 'xyzw-diagnostic-package',
    version: 1,
    generatedAt,
    appVersion,
    containsCredentials: false,
    state: sanitizeDiagnostic(state),
    health: sanitizeDiagnostic(health),
    schema: sanitizeDiagnostic(schema),
  };
}
