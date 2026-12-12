/**
 * Windows DPAPI credential vault.
 *
 * The vault file contains ciphertext only. Plaintext credentials exist in
 * memory for the lifetime of a request and are never returned by public APIs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_VAULT_FILE = path.join(__dirname, '..', '_runtime', 'background', 'accounts.vault.json');
const POWERSHELL = 'powershell';

function vaultFile() {
  const configured = String(process.env.XYZW_BACKGROUND_VAULT_FILE || '').trim();
  return configured ? path.resolve(configured) : DEFAULT_VAULT_FILE;
}

function runPowerShell(script, input) {
  return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
    timeout: 30_000,
  }).trim();
}

function protect(value) {
  const script = [
    '$ErrorActionPreference="Stop"',
    'Add-Type -AssemblyName System.Security',
    '$encoded=[Console]::In.ReadToEnd().Trim()',
    '$bytes=[Convert]::FromBase64String($encoded)',
    'try { $protected=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($protected)) } finally { [Array]::Clear($bytes,0,$bytes.Length) }',
  ].join('; ');
  // PowerShell 5 reads redirected stdin using the active code page. Passing
  // raw UTF-8 through that pipe corrupts Chinese names and server labels.
  return runPowerShell(script, Buffer.from(String(value), 'utf8').toString('base64'));
}

function unprotect(value) {
  const script = [
    '$ErrorActionPreference="Stop"',
    'Add-Type -AssemblyName System.Security',
    '$encoded=[Console]::In.ReadToEnd().Trim()',
    '$protected=[Convert]::FromBase64String($encoded)',
    '$bytes=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($bytes))',
  ].join('; ');
  return Buffer.from(runPowerShell(script, value), 'base64').toString('utf8');
}

function readEnvelope() {
  const VAULT_FILE = vaultFile();
  try {
    const value = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
    if (value?.format !== 'xyzw-dpapi-vault' || value.version !== 1) throw new Error('凭证仓库格式不正确');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return { format: 'xyzw-dpapi-vault', version: 1, protected: '', updatedAt: '' };
    throw error;
  }
}

function writeEnvelope(envelope) {
  const VAULT_FILE = vaultFile();
  const directory = path.dirname(VAULT_FILE);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${VAULT_FILE}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(envelope, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, VAULT_FILE);
}

function load() {
  const envelope = readEnvelope();
  if (!envelope.protected) return { accounts: [], bins: {} };
  const value = JSON.parse(unprotect(envelope.protected));
  return {
    accounts: Array.isArray(value.accounts) ? value.accounts : [],
    bins: value.bins && typeof value.bins === 'object' ? value.bins : {},
  };
}

function save(value) {
  writeEnvelope({
    format: 'xyzw-dpapi-vault',
    version: 1,
    scope: 'CurrentUser',
    protected: protect(JSON.stringify(value)),
    updatedAt: new Date().toISOString(),
  });
}

function normalizeAccount(account) {
  if (!account || typeof account !== 'object' || !String(account.token || '').trim()) throw new Error('账号缺少 Token');
  return {
    ...account,
    token: String(account.token),
    roleId: String(account.roleId || ''),
    name: String(account.name || '未命名角色'),
    server: String(account.server || ''),
    updatedAt: account.updatedAt || new Date().toISOString(),
  };
}

function accountKey(account) {
  return String(account.roleId || account.uid || account.id || account.name || '').trim();
}

export function vaultPath() {
  return vaultFile();
}

export function isDpapiAvailable() {
  return process.platform === 'win32';
}

export function listVaultAccounts() {
  return load().accounts.map((account) => ({
    key: accountKey(account),
    roleId: String(account.roleId || ''),
    uid: String(account.uid || ''),
    name: String(account.name || '未命名角色'),
    server: String(account.server || ''),
    updatedAt: account.updatedAt || '',
    hasBin: Boolean(account.binKey),
  }));
}

export function readVaultAccount(key) {
  const account = load().accounts.find((row) => accountKey(row) === String(key));
  if (!account) throw new Error('后台凭证仓库中没有这个账号');
  return account;
}

export function readVaultBin(account) {
  const value = load().bins[String(account.binKey || '')];
  if (!value) return null;
  return Buffer.from(value, 'base64');
}

/** Internal credential read used only by the local background worker. */
export function readVaultCredentials() {
  const value = load();
  return {
    accounts: value.accounts,
    bins: Object.fromEntries(Object.entries(value.bins).map(([key, encoded]) => [key, Buffer.from(encoded, 'base64')])),
  };
}

/**
 * Atomically replace or merge credentials. The caller must already be a
 * trusted local process. Public list APIs never expose the returned secrets.
 */
export function replaceVaultCredentials({ accounts = [], bins = {} } = {}, { replace = false } = {}) {
  if (!isDpapiAvailable()) throw new Error('Windows DPAPI 仅在 Windows 本机可用');
  const current = load();
  const rows = replace ? [] : [...current.accounts];
  const nextBins = replace ? {} : { ...current.bins };
  for (const raw of accounts) {
    const account = normalizeAccount(raw);
    const key = accountKey(account);
    if (!key) throw new Error('账号缺少角色标识');
    const index = rows.findIndex((row) => accountKey(row) === key);
    if (index >= 0) rows[index] = { ...rows[index], ...account };
    else rows.push(account);
  }
  for (const [key, value] of Object.entries(bins || {})) {
    if (!key) continue;
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value?.base64 || value || '', 'base64');
    if (!buffer.length) continue;
    nextBins[String(key)] = buffer.toString('base64');
  }
  if (replace) {
    const activeKeys = new Set(rows.map((row) => String(row.binKey || '')).filter(Boolean));
    for (const key of Object.keys(nextBins)) if (!activeKeys.has(key)) delete nextBins[key];
  }
  save({ accounts: rows, bins: nextBins });
  return listVaultAccounts();
}

export function upsertVaultAccounts(accounts, { replace = false } = {}) {
  if (!isDpapiAvailable()) throw new Error('Windows DPAPI 仅在 Windows 本机可用');
  const current = load();
  const rows = replace ? [] : [...current.accounts];
  for (const raw of accounts || []) {
    const account = normalizeAccount(raw);
    const key = accountKey(account);
    if (!key) throw new Error('账号缺少角色标识');
    const index = rows.findIndex((row) => accountKey(row) === key);
    if (index >= 0) rows[index] = { ...rows[index], ...account };
    else rows.push(account);
  }
  save({ accounts: rows, bins: current.bins });
  return listVaultAccounts();
}

export function upsertVaultBin(key, buffer) {
  if (!isDpapiAvailable()) throw new Error('Windows DPAPI 仅在 Windows 本机可用');
  if (!key) throw new Error('bin 缺少 key');
  const current = load();
  current.bins[String(key)] = Buffer.from(buffer).toString('base64');
  save(current);
  return true;
}

export function removeVaultAccount(key) {
  const current = load();
  const removed = current.accounts.filter((row) => accountKey(row) === String(key));
  current.accounts = current.accounts.filter((row) => accountKey(row) !== String(key));
  const retainedBinKeys = new Set(current.accounts.map((account) => String(account.binKey || '')).filter(Boolean));
  for (const account of removed) {
    const binKey = String(account.binKey || '');
    if (binKey && !retainedBinKeys.has(binKey)) delete current.bins[binKey];
  }
  save(current);
  return { removed: removed.length };
}

export function clearVault() {
  const VAULT_FILE = vaultFile();
  if (fs.existsSync(VAULT_FILE)) fs.unlinkSync(VAULT_FILE);
  return { ok: true };
}
