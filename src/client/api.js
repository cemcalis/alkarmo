// Sunucu API istemcisi: JSON istekleri, hata eşleme, oturum düşmesi, dosya yükleme, canlı akış (SSE)
import { app } from '../ui/app.js';
import { OpError } from '../engine/ops.js';
import { COLLECTIONS } from '../store.js';

let authLost = false;
function onUnauthorized(msg) {
  if (authLost) return;
  authLost = true;
  if (app.onAuthLost) app.onAuthLost(msg);
}

async function request(method, path, body, { headers = {}, raw = false, notifyUnauthorized = true } = {}) {
  const h = { Accept: 'application/json', ...headers };
  let b = body;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, { method, headers: h, body: b, credentials: 'same-origin', cache: 'no-store' }); }
  catch { throw new OpError('Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin; kayıt yapılmadı.'); }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await r.json().catch(() => null) : null;
  if (!r.ok) {
    const err = (data && data.error) || {};
    if (notifyUnauthorized && r.status === 401 && err.code === 'unauthorized' && !path.startsWith('/api/auth/')) onUnauthorized(err.message);
    if (r.status === 403 && err.code === '2fa_setup_required' && app.on2faRequired) app.on2faRequired();
    const e = new OpError(err.message || `İstek başarısız (HTTP ${r.status}).`, err.details || null);
    e.status = r.status; e.code = err.code || null;
    throw e;
  }
  return data;
}

export const api = {
  get: (p, options) => request('GET', p, undefined, options),
  post: (p, body = {}) => request('POST', p, body),
  async upload(p, file, headers = {}) {
    return request('POST', p, file, { raw: true, headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name || 'dosya'), ...headers } });
  },
};

export async function rpc(name, args) {
  const r = await api.post('/api/rpc/' + name, { args: args || [] });
  if (r && r.changes && app.store) app.store.applyRemote(r.changes);
  return r ? r.result : null;
}

// Depo arka ucu: açılışta yetkiye göre süzülmüş veri, sonra canlı değişiklikler
export class ApiBackend {
  constructor() { this.kind = 'server'; this.es = null; this.store = null; this.connectedOnce = false; this.maxSeq = 0; this.retryTimer = null; }
  async connect(cb) {
    const r = await api.get('/api/bootstrap');
    for (const c of COLLECTIONS) cb(c, (r.data && r.data[c]) || []);
    this.maxSeq = r.seq || 0;
    if (r.caps) app.caps = { ...app.caps, ...r.caps };
    setTimeout(() => this.stream(), 0);
  }
  async resync() {
    try {
      const r = await api.get('/api/bootstrap');
      this.maxSeq = r.seq || 0;
      if (r.caps) app.caps = { ...app.caps, ...r.caps };
      this.store.replaceAll(r.data || {});
    } catch {}
  }
  stream() {
    if (typeof EventSource === 'undefined') return;
    if (this.es) try { this.es.close(); } catch {}
    const es = new EventSource('/api/events');
    this.es = es;
    es.addEventListener('hello', (e) => {
      let seq = 0;
      try { seq = JSON.parse(e.data).seq || 0; } catch {}
      // Yeniden bağlanınca (ör. sunucu yeniden başladı) arada kaçan değişiklik olmasın diye veri tazelenir
      if (this.connectedOnce || seq < this.maxSeq) this.resync();
      this.connectedOnce = true;
      app.live = true; app.rerender && app.rerender();
    });
    es.addEventListener('changes', (e) => {
      try {
        const list = JSON.parse(e.data);
        for (const x of list) if (x[0] > this.maxSeq) this.maxSeq = x[0];
        this.store.applyRemote(list);
      } catch {}
    });
    es.addEventListener('resync', () => this.resync());
    es.addEventListener('logout', (e) => { let m = ''; try { m = JSON.parse(e.data).reason; } catch {} try { es.close(); } catch {} onUnauthorized(m ? `Oturum kapatıldı: ${m}` : 'Oturumunuz kapatıldı.'); });
    es.onerror = () => {
      app.live = false; app.rerender && app.rerender();
      if (es.readyState === 2) {
        // Kalıcı hata (ör. oturum düştü): oturumu kontrol et, değilse yeniden bağlan
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(async () => {
          try { await api.get('/api/me'); this.stream(); } catch (ex) { if (ex.status !== 401) this.retryTimer = setTimeout(() => this.stream(), 5000); }
        }, 2000);
      }
    };
  }
  write() { return Promise.reject(new OpError('Sunucu sürümünde kayıtlar işlemler üzerinden yazılır.')); }
  remove() { return Promise.reject(new OpError('Sunucu sürümünde kayıtlar işlemler üzerinden silinir.')); }
}
