import { computed, ref } from 'vue';
import {
  hydrateCredentials,
  readTokens,
  roleIdFromAccount,
  subscribeCredentialStatus,
  uidFromAccount,
  writeTokens,
} from '../../lib/tokens.js';

const selectedKey = 'selectedGameToken';

export function useAccounts() {
  const accounts = ref([]);
  const selected = ref(localStorage.getItem(selectedKey) || '');
  const credentialStatus = ref(null);

  const selectedAccount = computed(() => {
    return accounts.value.find((item) => accountKey(item) === selected.value) || accounts.value[0] || null;
  });

  function accountKey(account) {
    return String(roleIdFromAccount(account) || account?.id || account?.name || '');
  }

  function refresh() {
    accounts.value = readTokens().filter((item) => item && item.token);
    if (!accounts.value.some((item) => accountKey(item) === selected.value)) {
      selected.value = accounts.value[0] ? accountKey(accounts.value[0]) : '';
      if (selected.value) localStorage.setItem(selectedKey, selected.value);
      else localStorage.removeItem(selectedKey);
    }
    return accounts.value;
  }

  function select(account) {
    selected.value = accountKey(account);
    localStorage.setItem(selectedKey, selected.value);
  }

  async function add(account) {
    const list = readTokens();
    const roleId = roleIdFromAccount(account);
    const uid = uidFromAccount(account);
    const key = roleId || account.id;
    const now = new Date().toISOString();
    const index = list.findIndex((item) => item && (
      (roleId && roleIdFromAccount(item) === roleId)
      || (!roleId && uid && uidFromAccount(item) === uid)
      || (!roleId && !uid && (item.name === account.name || item.id === key))
    ));
    const existing = index >= 0 ? list[index] : null;
    const record = {
      id: roleId || existing?.id || account.id || `token_${Date.now()}`,
      roleId: roleId || existing?.roleId || '',
      uid: uid || existing?.uid || '',
      name: account.name,
      token: account.token,
      wsUrl: account.wsUrl || null,
      server: account.server || existing?.server || '',
      level: account.level || existing?.level || 1,
      profession: account.profession || '',
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      lastUsed: now,
      isActive: true,
      sourceUrl: null,
      importMethod: account.importMethod || 'manual',
      nameSource: account.verified === true ? 'game' : existing?.nameSource || 'manual',
      verified: Boolean(account.verified || existing?.verified),
    };
    if (index >= 0) list[index] = { ...list[index], ...record };
    else list.push(record);
    await writeTokens(list);
    refresh();
    select(record);
    return record;
  }

  async function remove(account) {
    const key = accountKey(account);
    await writeTokens(readTokens().filter((item) => accountKey(item) !== key));
    refresh();
  }

  refresh();
  subscribeCredentialStatus((status) => { credentialStatus.value = status; });
  hydrateCredentials().then(refresh).catch(() => refresh());

  return { accounts, selected, selectedAccount, credentialStatus, refresh, select, add, remove, accountKey };
}
