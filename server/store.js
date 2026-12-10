// Sunucu deposu: tüm kayıtlar bellekte (hızlı okuma), her işlem tek bir PostgreSQL işlemiyle (transaction) kalıcı.
// İşlemler sırayla çalışır; hata olursa bellekteki değişiklikler geri alınır, veritabanına hiçbir şey yazılmaz.
import { Store, COLLECTIONS } from '../src/store.js';
import { createHash } from 'node:crypto';
import { log } from './log.js';

const SEP = '\u0000';

export class TxBackend {
  constructor() { this.kind = 'server'; this.tx = null; this.loader = null; }
  async connect(cb) { const by = await this.loader(); for (const c of COLLECTIONS) cb(c, by[c] || []); }
  write(c, id, doc) {
    if (!this.tx) return Promise.reject(new Error('Kayıt yazımı işlem dışında yapılamaz: ' + c));
    this.tx.writes.set(c + SEP + id, { c, id, doc });
    return Promise.resolve();
  }
  remove(c, id) {
    if (!this.tx) return Promise.reject(new Error('Kayıt silme işlem dışında yapılamaz: ' + c));
    this.tx.writes.set(c + SEP + id, { c, id, doc: null });
    return Promise.resolve();
  }
}

export class ServerStore extends Store {
  _remember(c, id) {
    const tx = this.backend.tx;
    if (!tx || !id) return;
    const k = c + SEP + id;
    if (!tx.undo.has(k)) tx.undo.set(k, this.data[c].get(id) || null);
  }
  put(coll, doc) { this._remember(coll, doc && doc.id); return super.put(coll, scrub(doc)); }
  remove(coll, id) { this._remember(coll, id); return super.remove(coll, id); }
}

// PostgreSQL JSONB metinde \u0000 kabul etmez
function scrub(v) {
  if (typeof v === 'string') return v.includes('\u0000') ? v.replace(/\u0000/g, '') : v;
  if (!v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(scrub);
  const o = {};
  for (const k of Object.keys(v)) if (v[k] !== undefined) o[k] = scrub(v[k]);
  return o;
}

export async function loadAll(db) {
  const by = Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
  const { rows } = await db.query('SELECT coll, data FROM docs');
  for (const r of rows) if (by[r.coll]) by[r.coll].push(r.data);
  return by;
}

export async function openStore(db) {
  const backend = new TxBackend();
  backend.loader = () => loadAll(db);
  const store = new ServerStore(backend);
  await store.init();
  return store;
}

async function commit(client, writes) {
  const puts = [], dels = [];
  for (const w of writes) (w.doc ? puts : dels).push(w);
  for (let i = 0; i < puts.length; i += 400) {
    const ch = puts.slice(i, i + 400);
    await client.query(
      `INSERT INTO docs (coll, id, data, updated_at)
       SELECT u.coll, u.id, u.data, now() FROM unnest($1::text[], $2::text[], $3::jsonb[]) AS u(coll, id, data)
       ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [ch.map((w) => w.c), ch.map((w) => w.id), ch.map((w) => JSON.stringify(w.doc))],
    );
  }
  for (let i = 0; i < dels.length; i += 400) {
    const ch = dels.slice(i, i + 400);
    await client.query('DELETE FROM docs d USING unnest($1::text[], $2::text[]) AS u(coll, id) WHERE d.coll = u.coll AND d.id = u.id', [ch.map((w) => w.c), ch.map((w) => w.id)]);
  }
}

// İşlem yürütücü: tek sıra (mutex), atomik kayıt, hata durumunda bellekte geri alma
export function createRunner({ db, store }) {
  let chain = Promise.resolve();
  let seq = 0;
  const listeners = new Set();
  function revert(tx) {
    for (const [k, prev] of tx.undo) {
      const [c, id] = k.split(SEP);
      if (prev) store.data[c].set(id, prev); else store.data[c].delete(id);
    }
    store.bump();
  }
  function run(label, fn, { extraSql } = {}) {
    const p = chain.then(async () => {
      const tx = { writes: new Map(), undo: new Map(), label };
      store.backend.tx = tx;
      let result;
      try {
        result = await fn(store, tx);
      } catch (e) {
        store.backend.tx = null;
        revert(tx);
        throw e;
      }
      store.backend.tx = null;
      const writes = [...tx.writes.values()];
      if (writes.length || extraSql) {
        try {
          await db.tx(async (client) => {
            if (writes.length) await commit(client, writes);
            if (extraSql) await extraSql(client);
          });
        } catch (e) {
          revert(tx);
          log.error('Veritabanı kaydı başarısız; değişiklikler geri alındı', { op: label, err: e });
          const err = new Error('Kayıt veritabanına yazılamadı; değişiklik uygulanmadı. Birkaç saniye sonra tekrar deneyin.');
          err.status = 503;
          throw err;
        }
      }
      const changes = writes.map((w) => ({ c: w.c, id: w.id, doc: w.doc, prev: tx.undo.get(w.c + SEP + w.id) ?? null, seq: ++seq }));
      if (changes.length) for (const f of listeners) { try { f(changes, label); } catch (e) { log.error('Değişiklik dinleyicisi hatası', { err: e }); } }
      return { result, changes };
    });
    chain = p.catch(() => {});
    return p;
  }
  // Dışarıdan (bakım komutu) yazılan kayıtları belleğe al ve canlı akışa ilet
  function applyExternal(list) {
    const p = chain.then(async () => {
      const changes = [];
      for (const { c, id, doc } of list) {
        if (!store.data[c]) continue;
        const prev = store.data[c].get(id) || null;
        if (doc) store.data[c].set(id, doc); else store.data[c].delete(id);
        changes.push({ c, id, doc, prev, seq: ++seq });
      }
      store.bump();
      if (changes.length) for (const f of listeners) { try { f(changes, 'external'); } catch {} }
      return changes.length;
    });
    chain = p.catch(() => {});
    return p;
  }
  return {
    run,
    applyExternal,
    onCommit(f) { listeners.add(f); return () => listeners.delete(f); },
    get seq() { return seq; },
    idle: () => chain,
  };
}

// Anahtar sırasından bağımsız bütünlük özeti (JSONB anahtar sırasını değiştirebilir)
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
const sha = (s) => createHash('sha256').update(s).digest('hex');
export function checksumOf(dataByColl) {
  const parts = COLLECTIONS.map((c) => {
    const docs = [...(dataByColl[c] || [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return c + ':' + docs.length + ':' + sha(docs.map(canonical).join('\n'));
  });
  return sha(parts.join('|')).slice(0, 32);
}
export function storeChecksum(store) {
  const by = {};
  for (const c of COLLECTIONS) by[c] = store.all(c);
  return checksumOf(by);
}
