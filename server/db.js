// PostgreSQL bağlantısı, işlem (transaction) yardımcısı ve şema göçleri
import pg from 'pg';
import { log } from './log.js';

const MIGRATIONS = [
  {
    version: 1,
    name: 'temel-tablolar',
    sql: `
CREATE TABLE IF NOT EXISTS docs (
  coll text NOT NULL,
  id text NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coll, id)
);
CREATE INDEX IF NOT EXISTS docs_coll_updated ON docs (coll, updated_at DESC);
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  mode text NOT NULL,
  link_id text,
  mfa_pending boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip text,
  user_agent text
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS file_blobs (
  id text PRIMARY KEY,
  name text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  content bytea NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);`,
  },
  {
    version: 2,
    name: 'rapor-gorunumleri',
    sql: `
CREATE OR REPLACE FUNCTION fts_num(t text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN RETURN NULLIF(t, '')::numeric; EXCEPTION WHEN others THEN RETURN NULL; END $$;
CREATE OR REPLACE VIEW rapor_rezervasyon AS
SELECT d.id, d.data->>'no' AS rezervasyon_no, d.data->>'channel' AS kanal, (d.data->>'draft') = 'true' AS taslak,
  d.data->>'currency' AS para_birimi, d.data->>'saleDate' AS satis_tarihi, d.data->>'dueDate' AS vade,
  d.data->>'createdBy' AS olusturan_id, d.data->>'responsibleId' AS sorumlu_id, d.data->>'agencyId' AS acente_id,
  d.data->>'customerId' AS musteri_id, d.data->>'conciergeId' AS konsiyerj_id, d.data->>'payer' AS odeyen_taraf,
  fts_num(d.data->>'customerAmount') AS musteriden_alinacak, d.data->>'createdAt' AS olusturma_zamani
FROM docs d WHERE d.coll = 'reservations';
CREATE OR REPLACE VIEW rapor_hizmet AS
SELECT d.id AS rezervasyon_id, d.data->>'no' AS rezervasyon_no, s->>'id' AS hizmet_id, s->>'type' AS hizmet_turu, s->>'status' AS durum,
  COALESCE(s->>'checkIn', s->>'date') AS hizmet_tarihi, s->>'city' AS sehir, s->>'supplierId' AS tedarikci_id,
  fts_num(s->>'sale') AS satis, d.data->>'currency' AS satis_para_birimi, fts_num(s->>'cost') AS alis_maliyeti, s->>'costCurrency' AS maliyet_para_birimi
FROM docs d CROSS JOIN LATERAL jsonb_array_elements(COALESCE(d.data->'services', '[]'::jsonb)) s WHERE d.coll = 'reservations';
CREATE OR REPLACE VIEW rapor_cari_hareket AS
SELECT id, data->>'date' AS tarih, data->'account'->>'type' AS taraf_turu, data->'account'->>'id' AS taraf_id, data->>'currency' AS para_birimi,
  fts_num(data->>'amount') AS tutar, data->>'kind' AS hareket_turu, data->>'label' AS aciklama, data->>'resId' AS rezervasyon_id
FROM docs WHERE coll = 'ledger';
CREATE OR REPLACE VIEW rapor_tahsilat_odeme AS
SELECT id, data->>'no' AS islem_no, data->>'kind' AS islem_turu, data->>'date' AS islem_tarihi, fts_num(data->>'amount') AS tutar,
  data->>'currency' AS para_birimi, data->>'method' AS yontem, data->>'accountId' AS hesap_id, data->'party'->>'type' AS taraf_turu,
  data->>'partyName' AS taraf, data->>'reversalOf' AS ters_kaydi_yapilan, data->>'createdAt' AS giris_zamani
FROM docs WHERE coll = 'payments';`,
  },
];

export function createDb(url, { max = 10 } = {}) {
  const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000, application_name: 'fts-crm' });
  pool.on('error', (e) => log.error('PostgreSQL havuz hatası', { err: e }));
  const db = {
    pool,
    query: (text, params) => pool.query(text, params),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn(c);
        await c.query('COMMIT');
        return r;
      } catch (e) {
        try { await c.query('ROLLBACK'); } catch {}
        throw e;
      } finally { c.release(); }
    },
    close: () => pool.end(),
  };
  return db;
}

export async function waitForDb(db, { attempts = 40, delayMs = 1500 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    try { await db.query('SELECT 1'); return; } catch (e) {
      if (i === attempts) throw e;
      log.warn('Veritabanı bekleniyor', { attempt: i, err: e.message });
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export async function migrate(db) {
  await db.tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(7271001)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text, applied_at timestamptz NOT NULL DEFAULT now())');
    const { rows } = await c.query('SELECT version FROM schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      await c.query(m.sql);
      await c.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
      log.info('Şema göçü uygulandı', { version: m.version, name: m.name });
    }
  });
}

// Bellek içi depo tek süreçte çalışır: ikinci bir örneğin aynı veritabanına bağlanması engellenir.
export async function acquireInstanceLock(db) {
  const c = await db.pool.connect();
  const { rows } = await c.query('SELECT pg_try_advisory_lock(7271002) AS ok');
  if (!rows[0].ok) { c.release(); throw new Error('Bu veritabanına bağlı başka bir uygulama örneği çalışıyor. Aynı anda yalnızca bir örnek çalıştırın.'); }
  return () => { try { c.release(); } catch {} };
}

export async function metaGet(db, key) {
  const { rows } = await db.query('SELECT value FROM app_meta WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : null;
}
export async function metaSet(db, key, value) {
  await db.query('INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [key, JSON.stringify(value)]);
}
