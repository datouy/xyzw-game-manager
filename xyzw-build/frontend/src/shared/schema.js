export const RESPONSE_SCHEMA_VERSION = 4;

export const RESPONSE_SCHEMAS = Object.freeze({
  role_getroleinfo: ['role.roleId', 'role.levelId', 'role.power', 'role.gold', 'role.diamond', 'role.heroes', 'role.battleTeam', 'role.items', 'role.hangUp', 'role.bottleHelpers', 'role.dailyTask'],
  legacy_getinfo: ['roleLegacy.scheduleId', 'roleLegacy.hangUpBeginTime'],
  activity_get: ['activity'],
  legion_getinfo: ['isOpenSaltRoadWar', 'legionWarType', 'info.signUp', 'info.warInfo', 'info.warMap'],
  legion_getpayloadtask: ['payloadTask.phase', 'payloadTask.progressMap', 'payloadTask.taskMap'],
  bottlehelper_getinfo: ['role.bottleHelpers.bottleHelper', 'role.bottleHelpers.helperStopTime'],
  fight_getlevelbattledata: ['battleData.id', 'battleData.version', 'battleData.leftTeam.power', 'battleData.leftTeam.team', 'battleData.rightTeam.team', 'battleData.options.levelId'],
  fight_startlevel: ['battleData.version', 'battleData.leftTeam.power', 'battleData.leftTeam.team', 'battleData.rightTeam.team', 'battleData.options.levelId'],
  fight_startboss: ['battleData.id', 'battleData.mode', 'battleData.version', 'battleData.leftTeam.roleId', 'battleData.leftTeam.team', 'battleData.rightTeam.team'],
  collection_getinfo: ['collection.collectMap', 'collection.heroSeries', 'collection.themeSeries', 'collection.suitSeries'],
  collection_goodslist: ['storeInfo.freeRewardTime', 'storeInfo.storeMap', 'storeInfo.exchangeStoreMap'],
  store_goodslist: ['goodsList'],
});

// A response is valid when every path in at least one group is present. This
// keeps old captured responses readable while requiring the fields used by the
// current game protocol.
export const RESPONSE_SCHEMA_ALTERNATIVES = Object.freeze({
  activity_get: [
    ['activity.activity', 'activity.activityShop', 'activity.myStoreInfo', 'activity.warOrderActivityInfo'],
    ['activity', 'myStoreInfo'],
  ],
  legacy_getinfo: [
    ['roleLegacy.scheduleId', 'roleLegacy.hangUpBeginTime'],
    ['scheduleId', 'hangUpBeginTime'],
  ],
  legion_getinfo: [
    ['isOpenSaltRoadWar', 'legionWarType', 'info.signUp', 'info.warInfo', 'info.warMap'],
    ['info.signUp'],
    ['info'],
  ],
});

function readPath(value, path) {
  return path.split('.').reduce((current, key) => (current == null ? undefined : current[key]), value);
}

function missingPaths(body, paths) {
  return paths.filter((path) => readPath(body, path) === undefined || readPath(body, path) === null);
}

function resolveSchema(command, schema) {
  const alternatives = RESPONSE_SCHEMA_ALTERNATIVES[command];
  if (alternatives && schema === RESPONSE_SCHEMAS[command]) return { groups: alternatives, selected: null };
  if (Array.isArray(schema)) return { groups: [schema], selected: schema };
  return { groups: [], selected: [] };
}

export function validateResponse(command, body, schema = RESPONSE_SCHEMAS[command]) {
  if (!schema) return { ok: true, command, version: RESPONSE_SCHEMA_VERSION, missing: [], errors: [], fields: [] };
  const resolved = resolveSchema(command, schema);
  const groups = resolved.groups.length ? resolved.groups : [resolved.selected];
  const evaluated = groups.map((paths) => ({ paths, missing: missingPaths(body, paths) }));
  const selected = evaluated.find((group) => group.missing.length === 0) || evaluated[0];
  const missing = selected.missing;
  const errors = [];
  if (!body || typeof body !== 'object') errors.push('响应不是对象');
  return {
    ok: missing.length === 0 && errors.length === 0,
    command,
    version: RESPONSE_SCHEMA_VERSION,
    missing,
    errors,
    fields: selected.paths,
    message: missing.length ? `协议字段缺失：${missing.join('、')}` : '',
  };
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export function responseFingerprint(command, body, schema = RESPONSE_SCHEMAS[command]) {
  const validation = validateResponse(command, body, schema);
  const paths = validation.fields || schema || [];
  return {
    command,
    version: RESPONSE_SCHEMA_VERSION,
    fields: Object.fromEntries(paths.map((path) => [path, typeOf(readPath(body, path))])),
  };
}

export function diffFingerprint(previous, current) {
  if (!previous || previous.command !== current.command) return [];
  if (previous.version !== current.version) return [];
  const changes = [];
  const keys = new Set([...Object.keys(previous.fields || {}), ...Object.keys(current.fields || {})]);
  for (const key of keys) {
    const before = previous.fields?.[key];
    const after = current.fields?.[key];
    if (before !== after) changes.push({ field: key, before: before || 'missing', after: after || 'missing' });
  }
  return changes;
}
