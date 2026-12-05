export async function requestJson(pathname, { method = 'GET', body } = {}) {
  const options = { method, cache: 'no-store' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(pathname, options);
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  return data;
}

export function nowTime(withMilliseconds = false) {
  const date = new Date();
  const base = date.toTimeString().slice(0, 8);
  return withMilliseconds ? `${base}.${String(date.getMilliseconds()).padStart(3, '0')}` : base;
}
