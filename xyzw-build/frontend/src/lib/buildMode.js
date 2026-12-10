export const STANDALONE_MOBILE = import.meta.env?.VITE_MOBILE_STANDALONE === 'true';

export function pageHref(path) {
  if (!path) return path;
  return STANDALONE_MOBILE && path.startsWith('/') ? `.${path}` : path;
}

export function assetHref(path) {
  return pageHref(path);
}
