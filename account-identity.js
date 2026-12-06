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

function roleIdFromToken(token) {
  if (!token) return '';
  const text = String(token).trim();
  try {
    const parsed = JSON.parse(text);
    return parsed && parsed.roleId ? String(parsed.roleId) : '';
  } catch {
    try {
      if (typeof atob !== 'function') return '';
      const parsed = JSON.parse(atob(text));
      return parsed && parsed.roleId ? String(parsed.roleId) : '';
    } catch {
      return '';
    }
  }
}

/** Stable identity shared by the browser console, local server and salt daemon. */
export function accountIdentity(account = {}) {
  const roleId = String(account.roleId || roleIdFromToken(account.token) || '').trim();
  if (roleId) return `role:${roleId}`;

  const token = String(account.token || '').trim();
  if (token) return `token:${stableHash(token)}`;

  const id = String(account.id || '').trim();
  if (id) return `id:${id}`;

  const name = String(account.name || account.roleName || '').trim();
  if (name) return `name:${name}`;

  throw new Error('账号缺少可用于连接互斥的标识');
}
