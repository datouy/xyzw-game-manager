import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createBackgroundApi } from '../background/api.mjs';
import { createBackgroundEngine } from '../background/engine.mjs';
import { createBackgroundProxy } from '../background/proxy.mjs';
import { createCredentialSession } from '../xyzw-build/frontend/src/lib/credential-session.js';

function account(overrides = {}) {
  return {
    roleId: '10001',
    uid: '90001',
    name: '角色一',
    server: '一区',
    token: 'token-value-1234567890',
    binKey: 'role:10001',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

function secureStore({ failSave = false, failRead = false } = {}) {
  const state = { accounts: [], bins: {} };
  const calls = { save: 0, clear: 0 };
  return {
    state,
    calls,
    async load() {
      if (failRead) throw new Error('secure read failed');
      return {
        accounts: structuredClone(state.accounts),
        bins: Object.fromEntries(Object.entries(state.bins).map(([key, row]) => [key, { ...row }])),
      };
    },
    async save({ accounts, bins, replace }) {
      calls.save += 1;
      if (failSave) throw new Error('secure save failed');
      state.accounts = structuredClone(accounts);
      state.bins = replace ? structuredClone(bins) : { ...state.bins, ...structuredClone(bins) };
      return { ok: true };
    },
    async clear() {
      calls.clear += 1;
      state.accounts = [];
      state.bins = {};
      return { ok: true };
    },
  };
}

test('credential session migrates plaintext only after secure write and read-back', async () => {
  const secure = secureStore();
  let legacyCleared = 0;
  const legacy = {
    accounts: [account()],
    bins: [{ key: 'role:10001', roleId: '10001', name: '角色一', value: new Uint8Array([1, 2, 3]).buffer }],
  };
  const session = createCredentialSession({
    storageKind: 'windows-dpapi',
    loadSecure: secure.load,
    saveSecure: secure.save,
    clearSecure: secure.clear,
    readLegacy: async () => legacy,
    clearLegacy: async () => { legacyCleared += 1; },
    mergeAccounts: (rows) => rows,
  });

  const status = await session.hydrate();
  assert.equal(status.phase, 'ready');
  assert.equal(status.secure, true);
  assert.equal(legacyCleared, 1);
  assert.equal(secure.state.accounts.length, 1);
  assert.deepEqual([...new Uint8Array(secure.state.bins['role:10001'].buffer)], [1, 2, 3]);
  assert.equal(session.accounts()[0].token, 'token-value-1234567890');
});

test('credential session keeps legacy data and rejects failed secure mutations', async () => {
  const secure = secureStore({ failSave: true });
  let legacyCleared = 0;
  const session = createCredentialSession({
    storageKind: 'windows-dpapi',
    loadSecure: secure.load,
    saveSecure: secure.save,
    clearSecure: secure.clear,
    readLegacy: async () => ({ accounts: [account()], bins: [] }),
    clearLegacy: async () => { legacyCleared += 1; },
    mergeAccounts: (rows) => rows,
  });

  const status = await session.hydrate();
  assert.equal(status.phase, 'degraded');
  assert.equal(legacyCleared, 0);
  assert.equal(session.accounts().length, 1);

  const failed = await session.replaceAccounts([account({ roleId: '10002', name: '角色二', token: 'another-token-123456' })]);
  assert.equal(failed.phase, 'error');
  assert.equal(session.accounts().length, 1);
  assert.equal(session.accounts()[0].roleId, '10001');
  await assert.rejects(() => session.flush(), /secure save failed/);
});

test('credential session commits replace, bin retention and clear in order', async () => {
  const secure = secureStore();
  const changes = [];
  const session = createCredentialSession({
    storageKind: 'windows-dpapi',
    loadSecure: secure.load,
    saveSecure: secure.save,
    clearSecure: secure.clear,
    readLegacy: async () => ({ accounts: [], bins: [] }),
    clearLegacy: async () => {},
    mergeAccounts: (rows) => rows,
    onChange: (value) => changes.push(value.accounts.length),
  });
  await session.hydrate();
  await session.replaceAll({
    accounts: [
      account(),
      account({ roleId: '10002', uid: '90002', name: '角色二', binKey: 'role:10002' }),
    ],
    bins: [
      { key: 'role:10001', buffer: new Uint8Array([1]).buffer },
      { key: 'role:10002', buffer: new Uint8Array([2]).buffer },
      { key: 'orphan:99999', buffer: new Uint8Array([3]).buffer },
    ],
  });
  assert.equal(session.bins().length, 2);
  await session.retainBins(new Set(['role:10001']));
  assert.deepEqual(session.bins().map((row) => row.key), ['role:10001']);
  await session.clear();
  assert.equal(session.accounts().length, 0);
  assert.equal(session.bins().length, 0);
  assert.equal(secure.calls.clear, 1);
  assert.deepEqual(changes, [0, 2, 2, 0]);
});

test('memory-only credential session is explicit and remains usable for one run', async () => {
  const session = createCredentialSession({
    storageKind: 'memory-only',
    readLegacy: async () => ({ accounts: [], bins: [] }),
    clearLegacy: async () => {},
    mergeAccounts: (rows) => rows,
  });
  const status = await session.hydrate();
  assert.equal(status.phase, 'degraded');
  assert.equal(status.secure, false);
  await session.replaceAccounts([account()]);
  assert.equal(session.accounts().length, 1);
});

function memoryCredentials(accounts) {
  const state = { accounts: structuredClone(accounts), bins: {} };
  return {
    list: () => state.accounts.map((row) => ({ ...row, token: undefined })),
    read: () => state,
    readBin: () => null,
    replace(value, { replace = false } = {}) {
      state.accounts = replace ? structuredClone(value.accounts) : [...state.accounts, ...structuredClone(value.accounts)];
      return state.accounts.map((row) => ({ ...row, token: undefined }));
    },
    remove(key) {
      const before = state.accounts.length;
      state.accounts = state.accounts.filter((row) => String(row.roleId || row.uid || row.id || row.name) !== String(key));
      return { removed: before - state.accounts.length };
    },
    clear() {
      state.accounts = [];
      state.bins = {};
      return { ok: true };
    },
    persistAccount() {},
  };
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

test('background credential API reads and deletes only behind the local key', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-credentials-api-'));
  const credentials = memoryCredentials([account()]);
  const engine = createBackgroundEngine({
    stateDir,
    credentials,
    notifier: { notify: async () => ({ ok: true }) },
    sessionFactory: () => ({ connect: async () => {}, close: async () => {} }),
    taskRunner: {},
    tickMs: 60_000,
  });
  const server = createBackgroundApi(engine, { apiKey: 'secret-key', appVersion: 'test' });
  const port = await listen(server);
  try {
    const denied = await fetch(`http://127.0.0.1:${port}/api/background/credentials`);
    assert.equal(denied.status, 403);

    const status = await fetch(`http://127.0.0.1:${port}/api/background/status`, { headers: { 'x-xyzw-background-key': 'secret-key' } });
    const statusText = await status.text();
    assert.equal(statusText.includes('token-value-1234567890'), false);
    assert.equal(statusText.includes('10001'), false);

    const loaded = await fetch(`http://127.0.0.1:${port}/api/background/credentials`, { headers: { 'x-xyzw-background-key': 'secret-key' } });
    const payload = await loaded.json();
    assert.equal(payload.accounts[0].token, 'token-value-1234567890');

    const publicKey = (await (await fetch(`http://127.0.0.1:${port}/api/background/status`, { headers: { 'x-xyzw-background-key': 'secret-key' } })).json()).accounts[0].key;
    assert.match(publicKey, /^acct_[0-9a-f]{16}$/);
    const removed = await fetch(`http://127.0.0.1:${port}/api/background/credentials?key=${publicKey}`, {
      method: 'DELETE',
      headers: { 'x-xyzw-background-key': 'secret-key' },
    });
    assert.deepEqual(await removed.json(), { ok: true, removed: 1 });
    assert.equal(engine.status().accounts.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('serve background proxy injects the worker key and reports an offline worker', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-background-proxy-'));
  const keyFile = path.join(directory, 'api.key');
  fs.writeFileSync(keyFile, 'proxy-secret');
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ url: req.url, key: req.headers['x-xyzw-background-key'], body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = createBackgroundProxy({ port: upstreamPort, keyFile });
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/background/')) return proxy(req, res);
    res.writeHead(404).end();
  });
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/background/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accounts: [account()], replace: true }),
    });
    assert.equal(response.status, 200);
    assert.equal(seen[0].key, 'proxy-secret');
    assert.match(seen[0].body, /token-value-1234567890/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  }

  const offlineProxy = createBackgroundProxy({ port: 1, keyFile });
  const offlineServer = http.createServer((req, res) => offlineProxy(req, res));
  const offlinePort = await listen(offlineServer);
  try {
    const response = await fetch(`http://127.0.0.1:${offlinePort}/api/background/status`);
    const payload = await response.json();
    assert.equal(response.status, 503);
    assert.equal(payload.code, 'BACKGROUND_UNAVAILABLE');
  } finally {
    await new Promise((resolve) => offlineServer.close(resolve));
  }
});

test('background proxy and worker reject cross-origin browser requests', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-background-origin-'));
  const keyFile = path.join(directory, 'api.key');
  fs.writeFileSync(keyFile, 'proxy-secret');
  let upstreamCalls = 0;
  const upstream = http.createServer((req, res) => {
    upstreamCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createBackgroundProxy({ port: upstreamPort, keyFile });
  const server = http.createServer((req, res) => proxy(req, res));
  const port = await listen(server);
  try {
    const foreignOrigin = await fetch(`http://127.0.0.1:${port}/api/background/status`, {
      headers: { Origin: 'http://127.0.0.1:9999' },
    });
    assert.equal(foreignOrigin.status, 403);
    const crossSite = await fetch(`http://127.0.0.1:${port}/api/background/status`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);
    const reboundStatus = await new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/background/status',
        headers: { Host: 'attacker.example' },
      }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(reboundStatus, 403);
    assert.equal(upstreamCalls, 0);

    const sameOrigin = await fetch(`http://127.0.0.1:${port}/api/background/status`, {
      headers: { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(sameOrigin.status, 200);
    assert.equal(upstreamCalls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('same-origin browser request reaches the secured worker through the proxy', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-background-integration-'));
  const keyFile = path.join(directory, 'api.key');
  fs.writeFileSync(keyFile, 'proxy-secret');
  const engine = createBackgroundEngine({
    stateDir: path.join(directory, 'state'),
    taskRunner: {
      hangup: async () => ({ message: 'ok' }),
      salt: async () => ({ message: 'ok' }),
      legacy: async () => ({ message: 'ok' }),
      activityFree: async () => ({ message: 'ok' }),
    },
    tickMs: 60_000,
  });
  const worker = createBackgroundApi(engine, { apiKey: 'proxy-secret', appVersion: 'test' });
  const workerPort = await listen(worker);
  const proxy = createBackgroundProxy({ port: workerPort, keyFile });
  const server = http.createServer((req, res) => proxy(req, res));
  const port = await listen(server);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/background/status`, {
      headers: { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => worker.close(resolve));
  }
});
