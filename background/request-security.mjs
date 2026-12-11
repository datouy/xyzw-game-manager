const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname || '').toLowerCase());
}

function requestOrigin(req) {
  const host = String(req?.headers?.host || '').trim();
  if (!host || /[\s/@\\]/.test(host)) return '';
  try {
    const url = new URL(`http://${host}`);
    if (url.username || url.password || !isLoopbackHostname(url.hostname)) return '';
    return url.origin;
  } catch (_) {
    return '';
  }
}

/**
 * A request is trusted when it targets a loopback host and, for browser
 * requests, is exactly same-origin. Native local clients may omit both Origin
 * and Sec-Fetch-Site. A present cross-site marker or a different loopback port
 * is never accepted.
 */
export function isSameOriginLocalRequest(req) {
  const expected = requestOrigin(req);
  if (!expected) return false;

  const fetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin') return false;

  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) return true;
  try {
    return new URL(origin).origin === expected;
  } catch (_) {
    return false;
  }
}
