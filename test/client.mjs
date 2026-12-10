// Test için çerezli basit HTTP istemcisi
export function client(base, { origin } = {}) {
  let cookie = '';
  async function req(method, path, body, headers = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (origin) h.origin = origin;
    let b = body;
    if (body !== undefined && !(body instanceof Uint8Array) && typeof body !== 'string') { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(base + path, { method, headers: h, body: b, redirect: 'manual' });
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) {
      const kv = c.split(';')[0];
      const i = kv.indexOf('=');
      if (kv.slice(0, i) === 'fts_sid') cookie = kv.slice(i + 1) ? kv : '';
    }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  }
  const api = {
    get: (p, h) => req('GET', p, undefined, h),
    post: (p, b, h) => req('POST', p, b === undefined ? {} : b, h),
    raw: (p, buf, h) => req('POST', p, buf, h),
    async rpc(name, ...args) {
      const r = await req('POST', '/api/rpc/' + name, { args });
      if (r.status !== 200) { const e = new Error((r.data && r.data.error && r.data.error.message) || 'HTTP ' + r.status); e.status = r.status; e.data = r.data; throw e; }
      return r.data;
    },
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
  };
  return api;
}
