// Küçük HTTP katmanı: yönlendirme, gövde okuma, çerez, sıkıştırma, güvenlik başlıkları, statik dosyalar.
// Bağımlılık yok (yalnızca Node.js çekirdek modülleri); denetlemesi kolay.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { log } from './log.js';

export class HttpError extends Error {
  constructor(status, message, { code, details } = {}) { super(message); this.status = status; this.code = code || null; this.details = details || null; }
}

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
  "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'", "worker-src 'self' blob:",
].join('; ');

export function securityHeaders(res, { https } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP);
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

export function setCookie(res, name, value, { maxAge, secure, httpOnly = true, sameSite = 'Lax', path: p = '/' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${p}; SameSite=${sameSite}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  if (maxAge != null) c += `; Max-Age=${Math.floor(maxAge)}`;
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
    const xr = req.headers['x-real-ip'];
    if (xr) return String(xr).trim();
  }
  return (req.socket && req.socket.remoteAddress) || '';
}

export function readRaw(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len && len > limitBytes) { reject(new HttpError(413, `Dosya veya istek çok büyük (en fazla ${Math.round(limitBytes / 1048576)} MB).`)); req.resume(); return; }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limitBytes) { done = true; reject(new HttpError(413, `Dosya veya istek çok büyük (en fazla ${Math.round(limitBytes / 1048576)} MB).`)); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

export async function readJson(req, limitBytes = 5 * 1048576) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) throw new HttpError(415, 'İstek JSON biçiminde olmalı.');
  const buf = await readRaw(req, limitBytes);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'İstek gövdesi okunamadı.'); }
}

export function sendJson(req, res, status, obj, headers = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  const ae = String(req.headers['accept-encoding'] || '');
  if (body.length > 1400 && /\bgzip\b/.test(ae)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.end(zlib.gzipSync(body, { level: 6 }));
  } else res.end(body);
}

export function sendError(req, res, e) {
  const status = e.status || (e.name === 'OpError' ? 400 : 500);
  if (status >= 500) log.error('İstek hatası', { path: req.url, err: e });
  const message = status >= 500 && !e.status ? 'Sunucuda beklenmeyen bir hata oluştu. Kayıt yapılmadı; tekrar deneyin.' : e.message;
  if (res.headersSent) { try { res.end(); } catch {} return; }
  sendJson(req, res, status, { error: { message, code: e.code || null, details: e.details || null } });
}

// Basit yönlendirici: '/api/files/:id' kalıpları
export function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler });
  };
  return {
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    del: (p, h) => add('DELETE', p, h),
    match(method, pathname) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = pathname.match(r.re);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; } });
        return { handler: r.handler, params };
      }
      return null;
    },
  };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };

export function createStatic(dir) {
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file);
    const full = path.join(dir, file);
    if (!full.startsWith(dir + path.sep) && full !== dir) return null;
    let buf;
    try { buf = fs.readFileSync(full); } catch { cache.set(file, null); return null; }
    const ext = path.extname(full).toLowerCase();
    const entry = { buf, gz: /\.(html|js|css|svg|json|webmanifest|txt)$/.test(ext) ? zlib.gzipSync(buf, { level: 9 }) : null, type: MIME[ext] || 'application/octet-stream', ext };
    cache.set(file, entry);
    return entry;
  };
  return function serve(req, res, pathname) {
    let file = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (file.includes('..') || file.includes('\0')) return false;
    let entry = load(file);
    if (!entry) {
      if (path.extname(file)) return false; // bilinmeyen dosya
      entry = load('index.html'); // tek sayfa uygulaması
      file = 'index.html';
      if (!entry) return false;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', entry.type);
    res.setHeader('Cache-Control', file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    const ae = String(req.headers['accept-encoding'] || '');
    if (entry.gz && /\bgzip\b/.test(ae)) { res.setHeader('Content-Encoding', 'gzip'); res.setHeader('Vary', 'Accept-Encoding'); res.end(req.method === 'HEAD' ? undefined : entry.gz); }
    else res.end(req.method === 'HEAD' ? undefined : entry.buf);
    return true;
  };
}

// Bellek içi oran sınırlayıcı (IP / kullanıcı başına)
export function createLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, Math.max(10000, windowMs)).unref();
  return (key) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    h.n++;
    return h.n <= max;
  };
}
