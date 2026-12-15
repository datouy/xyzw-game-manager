import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RUN_HISTORY_KEY,
  appendRunHistory,
  clearRunHistory,
  loadRunHistory,
  normalizeRunHistory,
  recordRunHistory,
  saveRunHistory,
} from '../xyzw-build/frontend/src/shared/run-history.js';

class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    this.values.set(key, String(value));
  }
}

function entry(overrides = {}) {
  return {
    id: 'run-1',
    kind: 'task-batch',
    title: '标准日常任务',
    startedAt: 1_000,
    finishedAt: 5_000,
    durationMs: 4_000,
    accountCount: 1,
    taskCount: 2,
    successCount: 1,
    partialCount: 0,
    failedCount: 0,
    items: [{ name: '角色一', status: '成功', detail: '完成 2 项任务' }],
    ...overrides,
  };
}

test('run history normalizes, deduplicates, sorts and caps records', () => {
  const rows = normalizeRunHistory([
    entry({ id: 'old', finishedAt: 3_000 }),
    entry({ id: 'new', finishedAt: 9_000, title: '  标准\n日常  ', successCount: '2', accountCount: 99 }),
    entry({ id: 'new', finishedAt: 8_000, title: '重复项' }),
    null,
    { id: 'missing-time' },
  ], 2);

  assert.deepEqual(rows.map((row) => row.id), ['new', 'old']);
  assert.equal(rows[0].title, '标准 日常');
  assert.equal(rows[0].successCount, 2);
  assert.equal(rows[0].accountCount, 99);
});

test('run history storage tolerates corrupt data and persists bounded updates', () => {
  const storage = new MemoryStorage();
  storage.setItem(RUN_HISTORY_KEY, '{bad json');
  assert.deepEqual(loadRunHistory({ storage }), []);

  const first = recordRunHistory(entry({ id: 'first', finishedAt: 5_000 }), { storage, notify: false });
  assert.equal(first.length, 1);

  const appended = appendRunHistory(first, entry({ id: 'second', finishedAt: 7_000 }), 1);
  assert.deepEqual(appended.map((row) => row.id), ['second']);

  saveRunHistory([
    entry({ id: 'a', finishedAt: 1_000 }),
    entry({ id: 'b', finishedAt: 2_000 }),
    entry({ id: 'c', finishedAt: 3_000 }),
  ], { storage, limit: 2, notify: false });
  assert.deepEqual(loadRunHistory({ storage }).map((row) => row.id), ['c', 'b']);

  clearRunHistory({ storage, notify: false });
  assert.deepEqual(loadRunHistory({ storage }), []);
});
