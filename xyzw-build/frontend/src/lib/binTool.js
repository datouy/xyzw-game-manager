import { Agent, BON, CLIENT_VERSION, decryptAny } from '../../../xyzw-proto.js';

export const AUTH_URL = 'https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1';

export async function binToToken(buffer, { timeoutMs = 20000 } = {}) {
  let response;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    response = await fetch(AUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
      referrerPolicy: 'no-referrer',
      mode: 'cors',
      signal: controller?.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`登录接口请求超时（${timeoutMs}ms），请检查网络`);
    throw new Error('请求被浏览器拦截（CORS 或网络不通）。请改用命令行：node bin-tool.mjs 文件.bin');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}`);
  const arrayBuffer = await response.arrayBuffer();
  if (!arrayBuffer || arrayBuffer.byteLength === 0) throw new Error('接口返回空数据');

  const bytes = new Uint8Array(arrayBuffer);
  let packet;
  try {
    const plain = await decryptAny(bytes);
    packet = BON.decode(plain);
  } catch {
    packet = BON.decode(bytes);
  }
  if (!packet || typeof packet !== 'object') throw new Error('返回无法解析为 BON 对象');

  let data = packet;
  if (packet.body instanceof Uint8Array && packet.body.length) {
    data = BON.decode(packet.body) || {};
  }

  const code = Number(packet.code || data.code || 0);
  const errorMessage = packet.error || data.error;
  if (errorMessage || (code && code !== 0)) {
    throw new Error(`服务端返回错误 code=${code} ${errorMessage || ''}（bin 多半失效或抓空了，重新抓一次）`);
  }
  if (!data.roleToken && !data.token) throw new Error('返回里没有 roleToken/token，bin 不对');

  const now = Date.now();
  const sessId = now * 100 + Math.floor(Math.random() * 100);
  const connId = now + Math.floor(Math.random() * 10);
  return {
    token: JSON.stringify({ ...data, sessId, connId, isRestore: 0 }),
    data,
  };
}

export async function verifyToken(token, timeoutMs = 20000) {
  const agent = new Agent(token, { onLog: () => {} });
  try {
    await agent.connect(timeoutMs);
    const result = await agent.send(
      'role_getroleinfo',
      {
        clientVersion: CLIENT_VERSION,
        inviteUid: 0,
        platform: 'hortor',
        platformExt: 'mix',
        scene: '',
      },
      15000,
    );
    if (result.error) throw new Error(`服务端返回错误: ${result.error}`);
    const body = result.body || {};
    const role = body.role || body;
    return {
      ok: true,
      name: role.name || role.roleName || body.name || '',
      roleId: String(role.roleId || role.id || ''),
      level: role.level || role.lv || body.level || '',
      server: role.serverName || role.server || '',
      raw: body,
    };
  } finally {
    agent.close();
  }
}

export function parseBinName(filename) {
  const match = String(filename).match(/^bin-(.*?)服-([0-2])-([0-9]{6,12})-(.*)\.bin$/i);
  if (match) {
    return {
      server: `${match[1]}服`,
      roleIndex: match[2],
      roleId: match[3],
      roleName: match[4],
      displayName: `${match[1]}_${match[2]}_${match[4]}`,
    };
  }
  const base = String(filename).replace(/\.bin$/i, '');
  return { server: '', roleIndex: '', roleId: '', roleName: base, displayName: base };
}
