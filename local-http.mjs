import path from 'node:path';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export const LOCAL_RESPONSE_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

// Keep the response header aligned with the CSP already embedded in each
// privileged HTML entry. The header protects responses before meta parsing.
export const LOCAL_HTML_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://xxz-xyzw.hortorgames.com wss://xxz-xyzw.hortorgames.com; img-src 'self' data: blob: https:; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'";

export function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTNAMES.has(String(hostname || '').toLowerCase());
}

export function isTrustedLocalRequest(req) {
  let requestUrl;
  try {
    requestUrl = new URL(`http://${req.headers.host || ''}`);
  } catch (_) {
    return false;
  }
  if (!isLoopbackHostname(requestUrl.hostname)) return false;
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false;

  const origin = req.headers.origin;
  // Command-line clients do not send Origin. Browser requests must match the
  // exact loopback authority instead of merely coming from any local port.
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    return (originUrl.protocol === 'http:' || originUrl.protocol === 'https:')
      && isLoopbackHostname(originUrl.hostname)
      && originUrl.host === requestUrl.host;
  } catch (_) {
    return false;
  }
}

export function resolveContainedPath(root, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) return null;
  const base = path.resolve(root);
  const stripped = relativePath.replace(/^[/\\]+/, '');
  const target = path.resolve(base, stripped || '.');
  const relation = path.relative(base, target);
  if (!relation) return target;
  if (relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) return null;
  return target;
}

export function weakEtag(stat) {
  if (!stat) return '';
  return `W/"${Number(stat.size || 0).toString(16)}-${Math.trunc(Number(stat.mtimeMs || 0)).toString(16)}"`;
}

export function ifNoneMatchMatches(header, etag) {
  if (!header || !etag) return false;
  return String(header).split(',').some((candidate) => {
    const value = candidate.trim();
    return value === '*' || value === etag || value.replace(/^W\//, '') === etag.replace(/^W\//, '');
  });
}

export function cacheControlForPath(pathname, ext) {
  if (/^\/assets\/.*-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(pathname)) {
    return 'public, max-age=31536000, immutable';
  }
  if (ext === '.html' || ext === '.js' || ext === '.mjs' || ext === '.json' || ext === '.css') {
    return 'no-cache';
  }
  return 'public, max-age=3600';
}
