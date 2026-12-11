import {
  isDpapiAvailable,
  listVaultAccounts,
  readVaultBin,
  readVaultCredentials,
  removeVaultAccount,
  replaceVaultCredentials,
  clearVault,
} from './dpapi-vault.mjs';

export function createCredentialProvider() {
  return {
    available: isDpapiAvailable(),
    list: () => listVaultAccounts(),
    read: () => readVaultCredentials(),
    readBin: (account) => readVaultBin(account),
    replace: (value, options) => replaceVaultCredentials(value, options),
    remove: (key) => removeVaultAccount(key),
    clear: () => clearVault(),
    persistAccount(account) {
      const credentials = readVaultCredentials();
      const current = credentials.accounts.find((row) => String(row.roleId || row.uid || row.id || row.name) === String(account.roleId || account.uid || account.id || account.name));
      const bins = {};
      if (account.binKey && credentials.bins[account.binKey]) bins[account.binKey] = credentials.bins[account.binKey];
      return replaceVaultCredentials({ accounts: [{ ...(current || {}), ...account }], bins });
    },
  };
}
