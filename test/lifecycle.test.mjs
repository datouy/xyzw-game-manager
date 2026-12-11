import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  probeBackgroundWorker,
  startBackgroundWorker,
  stopBackgroundWorker,
} from '../background/lifecycle.mjs';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('persistent worker starts once, survives its launcher and stops gracefully', { skip: process.platform !== 'win32' }, async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-worker-lifecycle-'));
  const port = await freePort();
  const env = { ...process.env, XYZW_BACKGROUND_VAULT_FILE: path.join(stateDir, 'test.vault.json') };
  let started = null;
  try {
    started = await startBackgroundWorker({ port, stateDir, env, paused: true });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.alreadyRunning, false);
    assert.equal(started.status.running, false);
    assert.ok(started.pid > 0);

    const duplicate = await startBackgroundWorker({ port, stateDir, env, paused: true });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.alreadyRunning, true);
    assert.equal(duplicate.pid, started.pid);

    const probe = await probeBackgroundWorker({ port, stateDir });
    assert.equal(probe.ok, true);
    assert.equal(probe.status.accounts.length, 0);

    const stopped = await stopBackgroundWorker({ stateDir });
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(stopped.stopped, true);
    assert.equal((await probeBackgroundWorker({ port, stateDir })).ok, false);
    assert.equal(fs.existsSync(path.join(stateDir, 'worker.pid')), false);
    assert.equal(fs.existsSync(path.join(stateDir, 'worker.instance.json')), false);
  } finally {
    await stopBackgroundWorker({ stateDir });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('stopping an absent worker is idempotent', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xyzw-worker-absent-'));
  try {
    assert.deepEqual(await stopBackgroundWorker({ stateDir }), { ok: true, stopped: false, reason: 'not-running' });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
