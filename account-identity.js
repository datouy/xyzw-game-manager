function stableHash(value) {
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first ^= code;
    first = Math.imul(first, 16777619) >>> 0;
    second = ((Math.imul(second, 33) >>> 0) + code) >>> 0;
  }
  return first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0');
}

function tokenRecord(token) {
  if (!token) return '';
  const text = String(token).trim();
  try {
    return JSON.parse(text);
  } catch {
    try {
      if (typeof atob !== 'function') return '';
      return JSON.parse(atob(text));
    } catch {
      return '';
    }
  }
}

/** Stable identity shared by the browser console, local server and salt daemon. */
export function accountIdentity(account = {}) {
  const token = tokenRecord(account.token);
  const uid = String(account.uid || token?.uid || token?.roleId || '').trim();
  if (uid) return `uid:${uid}`;

  const roleId = String(account.roleId || '').trim();
  if (roleId) return `role:${roleId}`;

  const rawToken = String(account.token || '').trim();
  if (rawToken) return `token:${stableHash(rawToken)}`;

  const id = String(account.id || '').trim();
  if (id) return `id:${id}`;

  const name = String(account.name || account.roleName || '').trim();
  if (name) return `name:${name}`;

  throw new Error('账号缺少可用于连接互斥的标识');
}
