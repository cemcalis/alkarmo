// Veri deposu: tek arayüz, üç arka uç (paylaşılan artifact veritabanı, tarayıcı yerel depolama, bellek)
import { clone, hashId, nowISO } from './util.js';

export const COLLECTIONS = [
  'settings', 'users', 'counters', 'agencies', 'concierges', 'customers', 'suppliers', 'tours', 'seasons', 'tariffs',
  'reservations', 'documents', 'ledger', 'payments', 'transfers', 'expenses', 'accounts', 'fxRates', 'fxEvents',
  'notifications', 'audit', 'files',
];
// Büyüyebilen günlükler: en yeni N kayıt izlenir
const LIMITED = { audit: 1000, notifications: 1000, fxEvents: 300 }; // db sorgu sınırı en fazla 1000

export const DEFAULT_SETTINGS = {
  id: 'main',
  company: {
    brand: 'FTS Travel', legalName: 'FTS Travel', address: 'Antalya, Türkiye', phone: '', whatsapp: '', email: '',
    website: '', taxOffice: '', taxNo: '', logo: null,
    voucherNote: 'Lütfen hizmet sırasında bu belgeyi ibraz ediniz.',
  },
  fx: { rateType: 'ForexBuying', reportCurrency: 'TRY' },
  reminders: { time: '09:00', offsets: [2, 1], lastMinute: 'immediate', customerDefault: false, changeAlerts: true },
  docs: { defaultLang: 'tr', arabic: true, showPriceDefault: false },
  finance: { agencyShareMode: 'full', b2bInvoiceRule: 'choose', vatRate: 0, vatMode: 'none' },
  panelUrl: '',
  setupDone: false,
};

function mergeDeep(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const k of Object.keys(over)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) && base[k] !== null ? mergeDeep(base[k], over[k]) : over[k];
  }
  return out;
}

export class Store {
  constructor(backend) {
    this.backend = backend;
    this.data = {};
    for (const c of COLLECTIONS) this.data[c] = new Map();
    this.version = 0;
    this.listeners = new Set();
    this.errorListeners = new Set();
    this.pending = new Map();
    this._notifyScheduled = false;
    this.ready = false;
    backend.onError = (e) => this.errorListeners.forEach((f) => f(e));
  }
  get kind() { return this.backend.kind; }
  async init() {
    await this.backend.connect((coll, docs) => {
      const m = new Map();
      for (const d of docs) if (d && d.id) m.set(d.id, d);
      // Henüz onaylanmamış yerel yazımları koru
      for (const [key, doc] of this.pending) {
        const [c, id] = key.split('/');
        if (c === coll) m.set(id, doc);
      }
      this.data[coll] = m;
      this.bump();
    });
    this.ready = true;
    this.bump();
  }
  bump() {
    this.version++;
    if (this._notifyScheduled) return;
    this._notifyScheduled = true;
    queueMicrotask(() => {
      this._notifyScheduled = false;
      this.listeners.forEach((f) => f(this.version));
    });
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onError(fn) { this.errorListeners.add(fn); return () => this.errorListeners.delete(fn); }

  get(coll, id) { return (id && this.data[coll].get(id)) || null; }
  all(coll) { return [...this.data[coll].values()]; }
  filter(coll, pred) { const out = []; for (const d of this.data[coll].values()) if (pred(d)) out.push(d); return out; }
  find(coll, pred) { for (const d of this.data[coll].values()) if (pred(d)) return d; return null; }
  count(coll) { return this.data[coll].size; }

  settings() {
    return mergeDeep(DEFAULT_SETTINGS, this.get('settings', 'main') || {});
  }

  put(coll, doc) {
    if (!COLLECTIONS.includes(coll)) throw new Error('Bilinmeyen koleksiyon: ' + coll);
    if (!doc || !doc.id) throw new Error('Kimliksiz belge yazılamaz');
    const d = clone(doc);
    this.data[coll].set(d.id, d);
    const key = coll + '/' + d.id;
    this.pending.set(key, d);
    this.bump();
    const p = this.backend.write(coll, d.id, d);
    return Promise.resolve(p).then(
      () => { if (this.pending.get(key) === d) this.pending.delete(key); },
      (e) => { if (this.pending.get(key) === d) this.pending.delete(key); throw e; },
    );
  }
  async putMany(list) {
    // list: [[coll, doc], ...] — farklı belgeler paralel yazılır
    const ps = list.map(([c, d]) => this.put(c, d));
    await Promise.all(ps);
  }
  remove(coll, id) {
    this.data[coll].delete(id);
    this.pending.delete(coll + '/' + id);
    this.bump();
    return this.backend.remove(coll, id);
  }
  async nextNumber(series) {
    if (this.backend.nextNumber) return this.backend.nextNumber(series);
    const c = this.get('counters', series) || { id: series, n: 0 };
    const n = (c.n || 0) + 1;
    await this.put('counters', { id: series, n });
    return n;
  }

  // Sunucu sürümü: sunucudan gelen (yetkiye göre süzülmüş) değişiklikleri uygula. Eski sıra numaralı güncelleme yok sayılır.
  applyRemote(changes) {
    this.seqs = this.seqs || new Map();
    let n = 0;
    for (const [seq, c, id, doc] of changes || []) {
      if (!this.data[c]) continue;
      const k = c + '/' + id;
      if ((this.seqs.get(k) || 0) > seq) continue;
      this.seqs.set(k, seq);
      if (doc) this.data[c].set(id, doc); else this.data[c].delete(id);
      n++;
    }
    if (n) this.bump();
    return n;
  }
  replaceAll(dataByColl) {
    this.seqs = new Map();
    for (const c of COLLECTIONS) this.data[c] = new Map((dataByColl[c] || []).filter((d) => d && d.id).map((d) => [d.id, d]));
    this.bump();
  }

  exportAll() {
    const data = {};
    for (const c of COLLECTIONS) data[c] = this.all(c).sort((a, b) => (a.id < b.id ? -1 : 1));
    return { app: 'fts-travel-crm', format: 1, exportedAt: nowISO(), data };
  }
  checksum() {
    const dump = this.exportAll().data;
    const parts = COLLECTIONS.map((c) => c + ':' + dump[c].length + ':' + hashId(JSON.stringify(dump[c])));
    return hashId(parts.join('|'));
  }
  async importAll(dump, { replace = true } = {}) {
    if (!dump || dump.app !== 'fts-travel-crm' || !dump.data) throw new Error('Bu dosya FTS Travel CRM yedeği değil.');
    const writes = [];
    for (const c of COLLECTIONS) {
      const incoming = Array.isArray(dump.data[c]) ? dump.data[c] : [];
      const ids = new Set(incoming.map((d) => d.id));
      if (replace) for (const id of [...this.data[c].keys()]) if (!ids.has(id)) writes.push(this.remove(c, id));
      for (const d of incoming) if (d && d.id) writes.push(this.put(c, d));
    }
    await Promise.all(writes);
  }
}

// ---------- Bellek arka ucu (testler, kabul senaryoları) ----------
export class MemoryBackend {
  constructor(initial) { this.kind = 'memory'; this.initial = initial || {}; }
  async connect(cb) { for (const c of COLLECTIONS) cb(c, clone(this.initial[c] || [])); }
  write() { return Promise.resolve(); }
  remove() { return Promise.resolve(); }
}

// ---------- Tarayıcı yerel depolama (paylaşılan veritabanı yoksa) ----------
export class LocalBackend {
  constructor(prefix = 'fts-crm-v1') {
    this.kind = 'local';
    this.prefix = prefix;
    this.cache = {};
    this.timers = {};
  }
  _ls() { try { return globalThis.localStorage || null; } catch { return null; } }
  async connect(cb) {
    const ls = this._ls();
    for (const c of COLLECTIONS) {
      let docs = [];
      try { docs = JSON.parse((ls && ls.getItem(this.prefix + ':' + c)) || '[]'); } catch { docs = []; }
      this.cache[c] = new Map(docs.map((d) => [d.id, d]));
      cb(c, docs);
    }
  }
  _save(c) {
    clearTimeout(this.timers[c]);
    this.timers[c] = setTimeout(() => {
      const ls = this._ls();
      if (!ls) return;
      try { ls.setItem(this.prefix + ':' + c, JSON.stringify([...this.cache[c].values()])); }
      catch (e) { this.onError && this.onError({ code: 'quota_exceeded', message: 'Tarayıcı depolama alanı doldu: ' + c }); }
    }, 150);
  }
  write(c, id, doc) { this.cache[c].set(id, doc); this._save(c); return Promise.resolve(); }
  remove(c, id) { this.cache[c].delete(id); this._save(c); return Promise.resolve(); }
  wipe() { const ls = this._ls(); if (ls) for (const c of COLLECTIONS) ls.removeItem(this.prefix + ':' + c); }
}

// ---------- Paylaşılan artifact veritabanı ----------
export class DbBackend {
  constructor(db, holder) {
    this.kind = 'db';
    this.db = db;
    this.holder = holder || 'tab-' + Math.random().toString(36).slice(2);
    this.queue = new Map();
    this.latest = new Map();
    this.unsubs = [];
  }
  connect(cb) {
    return new Promise((resolve) => {
      const waiting = new Set(COLLECTIONS);
      const done = () => { if (waiting.size === 0) resolve(); };
      const timer = setTimeout(() => resolve(), 20000);
      for (const c of COLLECTIONS) {
        let q = this.db.collection(c);
        if (LIMITED[c]) q = q.orderBy('ts', 'desc').limit(LIMITED[c]);
        const unsub = q.onSnapshot(
          (snap) => {
            cb(c, snap.docs.map((d) => d.data()));
            if (waiting.delete(c)) { if (waiting.size === 0) { clearTimeout(timer); done(); } }
          },
          (err) => {
            this.onError && this.onError({ code: err && err.code, message: (err && err.message) || 'Veritabanı bağlantısı kesildi', coll: c });
            if (waiting.delete(c)) done();
          },
        );
        this.unsubs.push(unsub);
      }
    });
  }
  write(c, id, doc) {
    const key = c + '/' + id;
    this.latest.set(key, doc);
    const prev = this.queue.get(key) || Promise.resolve();
    const p = prev.catch(() => {}).then(async () => {
      const d = this.latest.get(key);
      if (!d) return;
      this.latest.delete(key);
      try {
        await this.db.collection(c).doc(id).set(d);
      } catch (e) {
        if (e && e.code === 'unavailable') {
          await new Promise((r) => setTimeout(r, 400 + Math.random() * 600));
          await this.db.collection(c).doc(id).set(d);
        } else {
          this.onError && this.onError({ code: e && e.code, message: (e && e.message) || 'Yazma hatası', coll: c, id });
          throw e;
        }
      }
    });
    this.queue.set(key, p);
    p.finally(() => { if (this.queue.get(key) === p) this.queue.delete(key); }).catch(() => {});
    return p;
  }
  remove(c, id) { return this.db.collection(c).doc(id).delete(); }
  async nextNumber(series) {
    const ref = this.db.doc('counters/' + series);
    for (let i = 0; i < 12; i++) {
      const r = await ref.acquire({ holder: this.holder, ttlMs: 2500 });
      if (r && r.acquired) {
        const s = await ref.get();
        const n = (((s.exists && s.data()) || {}).n || 0) + 1;
        await ref.set({ id: series, n });
        return n;
      }
      await new Promise((res) => setTimeout(res, 250 + Math.random() * 500));
    }
    throw new Error('Belge numarası alınamadı; birkaç saniye sonra tekrar deneyin.');
  }
}
