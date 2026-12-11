import http from 'node:http';
import { isSameOriginLocalRequest } from './request-security.mjs';

const MAX_BODY = 8 * 1024 * 1024;

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('请求体不是有效 JSON')); }
    });
    req.on('error', reject);
  });
}

function trusted(req) {
  return isSameOriginLocalRequest(req);
}

export function createBackgroundApi(engine, { appVersion = '', apiKey = '' } = {}) {
  return http.createServer(async (req, res) => {
    if (!trusted(req)) return json(res, 403, { ok: false, error: '仅允许本机访问后台接口' });
    if (apiKey && req.headers['x-xyzw-background-key'] !== apiKey) {
      return json(res, 403, { ok: false, error: '后台接口密钥无效' });
    }
    let pathname = '/';
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch (_) {}
    try {
      if (req.method === 'GET' && pathname === '/api/background/status') return json(res, 200, engine.status());
      if (req.method === 'GET' && pathname === '/api/background/health') return json(res, 200, { ok: true, ...engine.health() });
      if (req.method === 'GET' && pathname === '/api/background/diagnostics') return json(res, 200, engine.diagnostics(appVersion));
      if (req.method === 'POST' && pathname === '/api/background/start') return json(res, 200, engine.start());
      if (req.method === 'POST' && pathname === '/api/background/stop') return json(res, 200, await engine.stop());
      if (req.method === 'POST' && pathname === '/api/background/run') {
        const body = await readBody(req);
        return json(res, 200, await engine.runDue({ force: Boolean(body.force), task: String(body.task || ''), accountKey: String(body.accountKey || '') }));
      }
      if (req.method === 'POST' && pathname === '/api/background/retry') return json(res, 200, await engine.retryIncomplete());
      if (req.method === 'POST' && pathname === '/api/background/protocol/clear') return json(res, 200, { ok: true, protocol: engine.clearProtocolBlock() });
      if (req.method === 'POST' && pathname === '/api/background/settings') {
        return json(res, 200, { ok: true, settings: engine.updateSettings(await readBody(req)) });
      }
      if (req.method === 'POST' && pathname === '/api/background/credentials') {
        const body = await readBody(req);
        const accounts = Array.isArray(body.accounts) ? body.accounts : [];
        const bins = body.bins && typeof body.bins === 'object' ? body.bins : {};
        return json(res, 200, { ok: true, accounts: engine.syncCredentials({ accounts, bins }, { replace: body.replace === true }) });
      }
      if (req.method === 'GET' && pathname === '/api/background/credentials') {
        const value = engine.exportCredentials();
        return json(res, 200, { ok: true, accounts: value.accounts, bins: value.bins });
      }
      if (req.method === 'DELETE' && pathname === '/api/background/credentials') {
        const key = new URL(req.url, 'http://localhost').searchParams.get('key') || '';
        if (key) return json(res, 200, { ok: true, ...engine.removeCredential(key) });
        return json(res, 200, { ok: true, ...engine.clearCredentials() });
      }
      return json(res, 404, { ok: false, error: 'unknown background api' });
    } catch (error) {
      return json(res, 500, { ok: false, error: error.message || String(error) });
    }
  });
}
