import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isSameOriginLocalRequest } from './request-security.mjs';

export const MAX_BACKGROUND_BODY = 8 * 1024 * 1024;

function unavailable(res) {
  const body = JSON.stringify({
    ok: false,
    code: 'BACKGROUND_UNAVAILABLE',
    error: '后台常驻服务未运行，请先启动 XYZW 后台服务',
  });
  res.writeHead(503, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function forbidden(res) {
  const body = JSON.stringify({ ok: false, error: '仅允许当前本地页面的同源请求访问后台接口' });
  res.writeHead(403, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createBackgroundProxy({
  port = 8137,
  keyFile,
  maxBody = MAX_BACKGROUND_BODY,
  request = http.request,
} = {}) {
  if (!keyFile) throw new Error('后台代理缺少密钥文件');

  return function proxyBackground(req, res) {
    if (!isSameOriginLocalRequest(req)) return forbidden(res);
    let apiKey = '';
    try { apiKey = fs.readFileSync(keyFile, 'utf8').trim(); } catch (_) {}
    if (!apiKey) return unavailable(res);

    let failed = false;
    const headers = {
      ...req.headers,
      host: `127.0.0.1:${port}`,
      origin: `http://127.0.0.1:${port}`,
      'sec-fetch-site': 'same-origin',
      'x-xyzw-background-key': apiKey,
    };
    delete headers.connection;
    delete headers['content-length'];
    const upstream = request({
      hostname: '127.0.0.1',
      port,
      method: req.method,
      path: req.url,
      headers,
    }, (upstreamResponse) => {
      res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) unavailable(res);
      else res.destroy();
    });
    req.on('data', (chunk) => {
      if (failed) return;
      if ((req.__xyzwBodySize || 0) + chunk.length > maxBody) {
        failed = true;
        const body = JSON.stringify({ ok: false, error: '后台请求体过大' });
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
        upstream.destroy();
        req.destroy();
        return;
      }
      req.__xyzwBodySize = (req.__xyzwBodySize || 0) + chunk.length;
    });
    req.pipe(upstream);
  };
}

export function defaultBackgroundKeyFile(root) {
  return path.join(root, '_runtime', 'background', 'api.key');
}
