/**
 * In-memory credential session with an atomic legacy migration boundary.
 *
 * Plaintext browser data is removed only after the secure store accepted the
 * complete state and a read-back check succeeded. A failed secure store keeps
 * the legacy data untouched and reports a degraded session instead.
 */
function defaultMergeAccounts(rows) {
  return Array.isArray(rows) ? rows.filter(Boolean) : [];
}

function asBuffer(value) {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return value.byteLength ? value : null;
  if (ArrayBuffer.isView(value)) {
    const buffer = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return buffer.byteLength ? buffer : null;
  }
  return null;
}

function sameBuffer(left, right) {
  const a = new Uint8Array(asBuffer(left) || new ArrayBuffer(0));
  const b = new Uint8Array(asBuffer(right) || new ArrayBuffer(0));
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function accountKey(account) {
  return String(account?.roleId || account?.uid || account?.id || account?.name || '').trim();
}

function binsFromRows(rows) {
  const bins = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const buffer = asBuffer(row?.buffer || row?.value);
    if (!row?.key || !buffer) continue;
    bins.set(String(row.key), {
      key: String(row.key),
      buffer,
      roleId: String(row.roleId || ''),
      name: String(row.name || ''),
      updatedAt: String(row.updatedAt || ''),
    });
  }
  return bins;
}

function binsFromObject(value) {
  const bins = new Map();
  for (const [key, row] of Object.entries(value || {})) {
    const buffer = asBuffer(row?.buffer || row?.value || row);
    if (!key || !buffer) continue;
    bins.set(String(key), {
      key: String(key),
      buffer,
      roleId: String(row?.roleId || ''),
      name: String(row?.name || ''),
      updatedAt: String(row?.updatedAt || ''),
    });
  }
  return bins;
}

function mergeBins(target, source) {
  for (const [key, row] of source.entries()) {
    const current = target.get(key);
    if (!current || (Date.parse(row.updatedAt || '') || 0) >= (Date.parse(current.updatedAt || '') || 0)) {
      target.set(key, row);
    }
  }
  return target;
}

function serializeBins(bins) {
  return Object.fromEntries([...bins.values()].map((row) => [row.key, {
    buffer: row.buffer,
    roleId: row.roleId,
    name: row.name,
    updatedAt: row.updatedAt,
  }]));
}

function pruneUnreferencedBins(accounts, bins) {
  const activeKeys = new Set(
    accounts
      .map((account) => String(account?.binKey || '').trim())
      .filter(Boolean),
  );
  return new Map([...bins.entries()].filter(([key]) => activeKeys.has(String(key))));
}

export function createCredentialSession({
  storageKind = 'memory-only',
  loadSecure = async () => ({ accounts: [], bins: {} }),
  saveSecure = async () => ({ ok: false, memoryOnly: true }),
  clearSecure = async () => ({ ok: true }),
  readLegacy = async () => ({ accounts: [], bins: [] }),
  clearLegacy = async () => {},
  mergeAccounts = defaultMergeAccounts,
  onStatus = () => {},
  onChange = () => {},
} = {}) {
  let accounts = [];
  let bins = new Map();
  let hydrated = false;
  let hydration = null;
  let legacyPending = false;
  let writeChain = Promise.resolve();
  let lastWriteError = null;
  const status = {
    kind: storageKind,
    secure: storageKind !== 'memory-only',
    phase: 'pending',
    hydrated: false,
    migrated: false,
    error: '',
  };

  function updateStatus(patch) {
    Object.assign(status, patch);
    onStatus({ ...status });
    return { ...status };
  }

  function snapshot() {
    return {
      accounts: accounts.map((account) => ({ ...account })),
      bins: new Map([...bins.entries()].map(([key, row]) => [key, { ...row }])),
    };
  }

  function hasLegacy(value) {
    return Boolean(value?.accounts?.length || value?.bins?.length);
  }

  async function verifyPersisted(expected) {
    const stored = await loadSecure();
    const storedAccounts = Array.isArray(stored?.accounts) ? stored.accounts : [];
    const storedBins = binsFromObject(stored?.bins || {});
    if (storedAccounts.length !== expected.accounts.length || storedBins.size !== expected.bins.size) return false;
    for (const account of expected.accounts) {
      const key = accountKey(account);
      const match = storedAccounts.find((row) => accountKey(row) === key);
      if (!match || String(match.token || '') !== String(account.token || '')) return false;
    }
    for (const [key, row] of expected.bins.entries()) {
      const storedRow = storedBins.get(key);
      if (!storedRow || !sameBuffer(storedRow.buffer, row.buffer)) return false;
    }
    return true;
  }

  async function persistSnapshot(value, { clearLegacyAfter = false } = {}) {
    const next = {
      accounts: value.accounts.map((account) => ({ ...account })),
      bins: pruneUnreferencedBins(value.accounts, value.bins),
    };
    if (storageKind === 'memory-only') {
      lastWriteError = null;
      updateStatus({ phase: 'degraded', secure: false, error: '当前环境没有安全凭证仓库，账号仅保留在本次运行内存中' });
      return next;
    }
    try {
      await saveSecure({ accounts: next.accounts, bins: serializeBins(next.bins), replace: true });
      if (!(await verifyPersisted(next))) throw new Error('安全凭证仓库回读校验失败');
      if (clearLegacyAfter || legacyPending) {
        await clearLegacy();
        legacyPending = false;
      }
      lastWriteError = null;
      updateStatus({ phase: 'ready', secure: true, migrated: true, error: '' });
      return next;
    } catch (error) {
      lastWriteError = error;
      updateStatus({ phase: 'error', secure: false, error: error.message || String(error) });
      return null;
    }
  }

  function queueMutation(value) {
    const operation = writeChain.then(async () => {
      const persisted = await persistSnapshot(value);
      if (!persisted) return { ...status };
      accounts = persisted.accounts;
      bins = persisted.bins;
      onChange(snapshot());
      return { ...status };
    });
    // Keep the queue usable after a failed mutation. The caller still receives
    // the rejected/errored status from its own operation.
    writeChain = operation.catch(() => {});
    return operation;
  }

  async function hydrate() {
    if (hydration) return hydration;
    hydration = (async () => {
      updateStatus({ phase: 'hydrating', error: '' });
      const legacy = await readLegacy();
      const legacyAccounts = Array.isArray(legacy?.accounts) ? legacy.accounts : [];
      const legacyBins = binsFromRows(legacy?.bins || []);
      legacyPending = hasLegacy(legacy);
      try {
        const secure = await loadSecure();
        const secureAccounts = Array.isArray(secure?.accounts) ? secure.accounts : [];
        const secureBins = binsFromObject(secure?.bins || {});
        const pending = {
          accounts: secureAccounts.length ? mergeAccounts(secureAccounts) : mergeAccounts(legacyAccounts),
          bins: secureAccounts.length ? secureBins : mergeBins(new Map(), legacyBins),
        };
        if (legacyPending) {
          if (secureAccounts.length) {
            await clearLegacy();
            legacyPending = false;
            updateStatus({ phase: 'ready', secure: true, migrated: true, error: '' });
          } else {
            const persisted = await persistSnapshot(pending, { clearLegacyAfter: true });
            if (!persisted) {
              throw new Error(status.error || '旧凭证迁移失败');
            }
            pending.accounts = persisted.accounts;
            pending.bins = persisted.bins;
          }
        } else if (storageKind === 'memory-only') {
          updateStatus({ phase: 'degraded', secure: false, error: '当前环境没有安全凭证仓库，账号仅保留在本次运行内存中' });
        } else {
          updateStatus({ phase: 'ready', secure: true, migrated: true, error: '' });
        }
        accounts = pending.accounts;
        bins = pending.bins;
      } catch (error) {
        accounts = mergeAccounts(legacyAccounts);
        bins = legacyBins;
        lastWriteError = error;
        updateStatus({ phase: 'degraded', secure: false, error: error.message || String(error) });
      }
      hydrated = true;
      updateStatus({ hydrated: true });
      onChange(snapshot());
      return { ...status };
    })();
    return hydration;
  }

  return {
    hydrate,
    get hydrated() { return hydrated; },
    status: () => ({ ...status }),
    accounts: () => accounts.map((account) => ({ ...account })),
    bins: () => [...bins.values()].map((row) => ({ ...row })),
    bin(key) { return bins.get(String(key)) || null; },
    replaceAccounts(rows) {
      return queueMutation({ accounts: mergeAccounts(rows), bins: new Map(bins) });
    },
    putBin(row) {
      const buffer = asBuffer(row?.buffer || row?.value);
      if (!row?.key || !buffer) return Promise.resolve(status());
      const nextBins = new Map(bins);
      nextBins.set(String(row.key), {
        key: String(row.key),
        buffer,
        roleId: String(row.roleId || ''),
        name: String(row.name || ''),
        updatedAt: String(row.updatedAt || new Date().toISOString()),
      });
      return queueMutation({ accounts: accounts.map((account) => ({ ...account })), bins: nextBins });
    },
    retainBins(keys) {
      const keep = new Set([...keys].map(String));
      const nextBins = new Map([...bins.entries()].filter(([key]) => keep.has(key)));
      return queueMutation({ accounts: accounts.map((account) => ({ ...account })), bins: nextBins });
    },
    replaceAll({ accounts: nextAccounts = [], bins: nextBins = [] } = {}) {
      return queueMutation({ accounts: mergeAccounts(nextAccounts), bins: binsFromRows(nextBins) });
    },
    async clear() {
      lastWriteError = null;
      try {
        if (storageKind !== 'memory-only') await clearSecure();
        await clearLegacy();
        legacyPending = false;
        accounts = [];
        bins = new Map();
        updateStatus({ phase: storageKind === 'memory-only' ? 'degraded' : 'ready', error: '' });
      } catch (error) {
        lastWriteError = error;
        updateStatus({ phase: 'error', secure: false, error: error.message || String(error) });
        onChange(snapshot());
        throw error;
      }
      onChange(snapshot());
      return { ...status };
    },
    async flush() {
      await writeChain;
      if (lastWriteError) throw lastWriteError;
      return { ...status };
    },
  };
}
