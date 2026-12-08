import { mergeTokenRecords } from '../xyzw-build/frontend/src/lib/tokens.js';

const token = (suffix) => JSON.stringify({ roleToken: `test-${suffix}`, roleId: 63699057, sessId: suffix, connId: suffix, isRestore: 0 });
const base = { uid: '63699057', server: '5717服', verified: true, nameSource: 'game' };
const records = [
  { ...base, id: '68825536', roleId: '68825536', name: '桂林理工大学', token: token(1), updatedAt: '2026-12-08T07:01:00.000Z' },
  { ...base, id: '685730102', roleId: '685730102', name: '大头', token: token(2), updatedAt: '2026-12-08T07:02:00.000Z' },
  { ...base, id: '440498912', roleId: '440498912', name: '盐场rbq', token: token(3), updatedAt: '2026-12-08T07:03:00.000Z' },
  { ...base, id: '685730102', roleId: '685730102', name: '大头', token: token(4), updatedAt: '2026-12-08T07:04:00.000Z' },
];
const rows = mergeTokenRecords(records);
const result = {
  count: rows.length,
  roles: rows.map((row) => ({ roleId: row.roleId, uid: row.uid, name: row.name })),
  deduped: rows.length === 3,
  latestTokenKept: rows.find((row) => row.roleId === '685730102')?.token === token(4),
};
console.log(JSON.stringify(result, null, 2));
if (!result.deduped || !result.latestTokenKept) process.exitCode = 1;
