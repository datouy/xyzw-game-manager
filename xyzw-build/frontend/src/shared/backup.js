export const BACKUP_FORMAT = 'xyzw-account-backup';
export const BACKUP_VERSION = 2;
export const MAX_BACKUP_ACCOUNTS = 500;
export const MAX_BACKUP_BINS = 500;

function text(value) {
  return String(value ?? '').trim();
}

function time(account) {
  return Date.parse(account?.updatedAt || account?.lastUsed || account?.createdAt || '') || 0;
}

export function accountKey(account) {
  const roleId = text(account?.roleId);
  if (roleId && !roleId.startsWith('pending:')) return `role:${roleId}`;
  const uid = text(account?.uid);
  if (uid) return `uid:${uid}`;
  const id = text(account?.id);
  if (id) return `id:${id}`;
  const name = text(account?.name);
  return name ? `name:${name}` : '';
}

function validBase64(value) {
  const normalized = text(value).replace(/\s/g, '');
  return normalized.length === 0 || (normalized.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(normalized));
}

function normalizeBin(row, index) {
  if (!row || typeof row !== 'object') throw new Error(`第 ${index + 1} 个 bin 记录不是对象`);
  const key = text(row.key);
  const valueBase64 = text(row.valueBase64 ?? row.base64);
  if (!key) throw new Error(`第 ${index + 1} 个 bin 记录缺少 key`);
  if (!valueBase64) throw new Error(`第 ${index + 1} 个 bin 记录为空`);
  if (!validBase64(valueBase64)) throw new Error(`第 ${index + 1} 个 bin 记录不是有效 base64`);
  return {
    key,
    roleId: text(row.roleId),
    name: text(row.name),
    valueBase64,
    updatedAt: text(row.updatedAt),
  };
}

function normalizeAccount(row, index) {
  if (!row || typeof row !== 'object') throw new Error(`第 ${index + 1} 个账号不是对象`);
  const token = text(row.token);
  if (token.length < 10) throw new Error(`第 ${index + 1} 个账号缺少有效 Token`);
  const normalized = { ...row, token };
  if (!accountKey(normalized)) throw new Error(`第 ${index + 1} 个账号缺少角色标识`);
  return normalized;
}

function normalizeSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_:-]{1,80}$/.test(key)) continue;
    try {
      JSON.stringify(item);
      result[key] = item;
    } catch (_) {
      // Ignore values that cannot be represented safely in a backup.
    }
  }
  return result;
}

export function createBackup({ accounts = [], bins = [], settings = {}, theme = 'light', exportedAt = new Date().toISOString() } = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    containsCredentials: true,
    accounts: accounts.map(normalizeAccount),
    bins: bins.map(normalizeBin),
    settings: normalizeSettings(settings),
    theme: text(theme) || 'light',
  };
}

export function parseBackup(input) {
  let value = input;
  if (typeof input === 'string') {
    try { value = JSON.parse(input); } catch (_) { throw new Error('备份文件不是有效 JSON'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('备份文件内容不是对象');

  const version = Number(value.version || 1);
  if (!Number.isInteger(version) || version < 1 || version > BACKUP_VERSION) {
    throw new Error(`不支持的备份版本：${value.version}`);
  }
  if (version >= 2 && value.format !== BACKUP_FORMAT) throw new Error('备份格式标识不正确');

  const accounts = value.accounts;
  if (!Array.isArray(accounts)) throw new Error('备份缺少 accounts 数组');
  if (accounts.length > MAX_BACKUP_ACCOUNTS) throw new Error(`账号数量超过上限 ${MAX_BACKUP_ACCOUNTS}`);
  const bins = value.bins == null ? [] : value.bins;
  if (!Array.isArray(bins)) throw new Error('备份中的 bins 不是数组');
  if (bins.length > MAX_BACKUP_BINS) throw new Error(`bin 数量超过上限 ${MAX_BACKUP_BINS}`);

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    migratedFrom: version,
    exportedAt: text(value.exportedAt) || new Date().toISOString(),
    containsCredentials: true,
    accounts: accounts.map(normalizeAccount),
    bins: bins.map(normalizeBin),
    settings: normalizeSettings(value.settings),
    theme: text(value.theme) || 'light',
  };
}

export function mergeAccounts(current = [], incoming = []) {
  const grouped = new Map();
  for (const row of [...current, ...incoming]) {
    const key = accountKey(row);
    if (!key) continue;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...row });
      continue;
    }
    const newer = time(row) >= time(existing) ? row : existing;
    const older = newer === row ? existing : row;
    grouped.set(key, {
      ...older,
      ...newer,
      roleId: text(newer.roleId) || text(older.roleId),
      uid: text(newer.uid) || text(older.uid),
      name: text(newer.name) || text(older.name),
      server: text(newer.server) || text(older.server),
      token: text(newer.token) || text(older.token),
      createdAt: older.createdAt || newer.createdAt || '',
    });
  }
  return [...grouped.values()].sort((left, right) => time(right) - time(left));
}

function mergeBins(current = [], incoming = []) {
  const grouped = new Map();
  for (const row of [...current, ...incoming]) {
    const existing = grouped.get(row.key);
    if (!existing || (Date.parse(row.updatedAt || '') || 0) >= (Date.parse(existing.updatedAt || '') || 0)) {
      grouped.set(row.key, { ...row });
    }
  }
  return [...grouped.values()];
}

export function applyBackup(current, backup, mode = 'merge') {
  const parsed = backup?.format === BACKUP_FORMAT ? backup : parseBackup(backup);
  const overwrite = mode === 'overwrite';
  const currentAccounts = Array.isArray(current?.accounts) ? current.accounts : [];
  const currentBins = Array.isArray(current?.bins) ? current.bins : [];
  return {
    accounts: overwrite ? mergeAccounts([], parsed.accounts) : mergeAccounts(currentAccounts, parsed.accounts),
    bins: overwrite ? mergeBins([], parsed.bins) : mergeBins(currentBins, parsed.bins),
    settings: overwrite ? { ...parsed.settings } : { ...(current?.settings || {}), ...parsed.settings },
    theme: overwrite ? parsed.theme : (text(current?.theme) || parsed.theme),
    importedAccounts: parsed.accounts.length,
    importedBins: parsed.bins.length,
  };
}
