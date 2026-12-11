#!/usr/bin/env node
/**
 * Reusable bin -> token conversion and token verification helpers.
 *
 * Credentials are returned to the caller and are never written to stdout.
 */
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { Agent, BON, CLIENT_VERSION, decryptAny, normalizeToken } from './xyzw-build/xyzw-proto.js';

export const AUTH_URL = 'https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1';
export const ROLE_REQUEST = Object.freeze({
  clientVersion: CLIENT_VERSION,
  inviteUid: 0,
  platform: 'hortor',
  platformExt: 'mix',
  scene: '',
});

let webSocketReady = false;
export function ensureWebSocket() {
  if (webSocketReady || typeof globalThis.WebSocket !== 'undefined') {
    webSocketReady = true;
    return;
  }
  const requireFromFrontend = createRequire(new URL('./xyzw-build/package.json', import.meta.url));
  globalThis.WebSocket = requireFromFrontend('ws');
  webSocketReady = true;
}

function post(urlString, body, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const transport = url.protocol === 'http:' ? http : https;
    const request = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'http:' ? 80 : 443),
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        'User-Agent': 'okhttp/3.12.13',
      },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }));
    });
    request.on('timeout', () => request.destroy(new Error('登录接口请求超时')));
    request.on('error', reject);
    request.end(body);
  });
}

export async function responseToToken(responseBody) {
  const bytes = responseBody instanceof Uint8Array ? responseBody : new Uint8Array(responseBody);
  if (!bytes.length) throw new Error('登录接口返回空数据');
  let packet;
  try {
    packet = BON.decode(await decryptAny(bytes));
  } catch (_) {
    packet = BON.decode(bytes);
  }
  if (!packet || typeof packet !== 'object') throw new Error('登录返回不是 BON 对象');
  const data = packet.body instanceof Uint8Array && packet.body.length ? (BON.decode(packet.body) || {}) : packet;
  const code = Number(packet.code || data.code || 0);
  const error = packet.error || data.error;
  if (error || (code && code !== 0)) throw new Error(`登录接口返回错误 code=${code} ${error || ''}`);
  if (!data.roleToken && !data.token) throw new Error('登录返回里没有 roleToken/token');
  const now = Date.now();
  return {
    token: JSON.stringify({
      ...data,
      sessId: now * 100 + Math.floor(Math.random() * 100),
      connId: now + Math.floor(Math.random() * 10),
      isRestore: 0,
    }),
    data,
  };
}

export async function binToToken(buffer, { url = AUTH_URL, timeoutMs = 20_000 } = {}) {
  const bytes = Buffer.from(buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer);
  if (!bytes.length) throw new Error('bin 文件为空');
  const response = await post(url, bytes, timeoutMs);
  if (response.status !== 200) throw new Error(`登录接口返回 HTTP ${response.status}`);
  return responseToToken(response.body);
}

export async function verifyToken(token, timeoutMs = 20_000) {
  ensureWebSocket();
  const agent = new Agent(normalizeToken(token), { onLog: () => {} });
  try {
    await agent.connect(timeoutMs);
    const response = await agent.send('role_getroleinfo', ROLE_REQUEST, 15_000);
    if (response.error || Number(response.code || 0) !== 0) throw new Error(response.error || `code=${response.code}`);
    const body = response.body || {};
    const role = body.role || body;
    return {
      name: role.name || role.roleName || '',
      roleId: String(role.roleId || role.id || ''),
      uid: String(role.uid || ''),
      level: role.level || role.lv || '',
      server: role.serverName || role.server || '',
      role,
    };
  } finally {
    agent.close();
  }
}
