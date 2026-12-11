import { clearAccountCredentials } from '../../lib/tokens.js';

/** Clears secure credentials plus the non-sensitive browser selection keys. */
export async function clearAccountStorage() {
  await clearAccountCredentials();
  ['selectedGameToken', 'gameRoles', 'selectedRole'].forEach((key) => localStorage.removeItem(key));
}
