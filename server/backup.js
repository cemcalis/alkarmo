// Yedekleme: günlük otomatik tam yedek (JSON + ekler, gzip) ve varsa pg_dump; saklama süresi; geri yükleme testi;
// geri yükleme (önce güvenlik yedeği alınır). Geri yükleme testi yedeği gerçekten PostgreSQL'e (geçici şemaya) yükler.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { COLLECTIONS } from '../src/store.js';
import { auditDoc } from '../src/engine/audit.js';
import { checksumOf, storeChecksum } from './store.js';
import { log } from './log.js';

const gunzip = promisify(zlib.gunzip);
const NAME_RE = /^fts-\d{8}-\d{6}-(auto|manual|pre-restore|drill)\.json\.gz$/;
const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  const t = new Date(d.getTime() + 3 * 3600000); // Türkiye saati
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}-${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}`;
}

export function createBackups({ cfg, store, runner, db, events }) {
  const dir = cfg.backupDir;
  fs.mkdirSync(dir, { recursive: true });
  let lastResult = null;

  async function fileRows() {
    const { rows } = await db.query("SELECT id, name, mime, size, sha256, created_by, created_at, encode(content, 'base64') AS b64 FROM file_blobs ORDER BY id");
    return rows.map((r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, sha256: r.sha256, createdBy: r.created_by, createdAt: r.created_at, content: r.b64 }));
  }

  function pgDump(target) {
    return new Promise((resolve) => {
      let err = '';
      let p;
      try { p = spawn(cfg.backup.pgDump, ['--format=custom', '--no-owner', '--no-privileges', '--file', target, '--dbname', cfg.databaseUrl], { stdio: ['ignore', 'ignore', 'pipe'] }); }
      catch (e) { resolve({ ok: false, error: e.message }); return; }
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => resolve({ ok: false, error: e.code === 'ENOENT' ? 'pg_dump bulunamadı' : e.message }));
      p.on('close', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: err.trim().slice(0, 300) || 'pg_dump hata kodu ' + code }));
    });
  }

  async function create(kind = 'manual', actor = null) {
    const t0 = Date.now();
    await runner.idle();
    const data = {};
    for (const c of COLLECTIONS) data[c] = store.all(c);
    const checksum = checksumOf(data);
    const files = await fileRows();
    const name = `fts-${stamp()}-${kind}.json.gz`;
    const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, data[c].length]));
    const payload = { app: 'fts-travel-crm', format: 2, kind, exportedAt: new Date().toISOString(), version: cfg.version, checksum, counts, files: files.length, data, fileBlobs: files };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 });
    const tmp = path.join(dir, '.' + name + '.tmp');
    fs.writeFileSync(tmp, gz);
    fs.renameSync(tmp, path.join(dir, name));
    let dump = null;
    if (kind !== 'drill') {
      const dumpName = name.replace('.json.gz', '.dump');
      const r = await pgDump(path.join(dir, dumpName));
      dump = r.ok ? dumpName : null;
      if (!r.ok) log.warn('pg_dump yedeği alınamadı (JSON yedek alındı)', { error: r.error });
    }
    const meta = { name, kind, exportedAt: payload.exportedAt, checksum, counts, files: files.length, size: gz.length, pgDump: dump, ms: Date.now() - t0, by: actor ? actor.fullName : 'Sistem' };
    fs.writeFileSync(path.join(dir, name.replace('.json.gz', '.meta.json')), JSON.stringify(meta));
    if (kind !== 'drill') {
      await runner.run('backup-audit', (st) => st.put('audit', auditDoc(actor, 'export', 'backup', name, 'export', [], `Tam yedek (${kind === 'auto' ? 'otomatik' : kind === 'pre-restore' ? 'geri yükleme öncesi' : 'elle'}) · ${Object.values(counts).reduce((a, b) => a + b, 0)} kayıt, ${files.length} ek`))).catch(() => {});
      prune();
    }
    lastResult = meta;
    log.info('Yedek alındı', { name, size: gz.length, ms: meta.ms, pgDump: !!dump });
    return meta;
  }

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.meta.json')); } catch { return []; }
    const out = [];
    for (const n of names) {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (fs.existsSync(path.join(dir, m.name))) out.push(m);
      } catch {}
    }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));
  }

  function prune() {
    const all = list();
    const autos = all.filter((m) => m.kind === 'auto');
    const keep = new Set();
    let w = 0, mo = 0;
    autos.forEach((m, i) => {
      const d = m.name.slice(4, 12);
      const date = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)));
      if (i < cfg.backup.keepDaily) keep.add(m.name);
      else if (date.getUTCDay() === 0 && w < cfg.backup.keepWeekly) { keep.add(m.name); w++; }
      else if (date.getUTCDate() === 1 && mo < cfg.backup.keepMonthly) { keep.add(m.name); mo++; }
    });
    const others = all.filter((m) => m.kind !== 'auto');
    others.slice(0, 20).forEach((m) => keep.add(m.name));
    for (const m of all) {
      if (keep.has(m.name)) continue;
      for (const f of [m.name, m.name.replace('.json.gz', '.meta.json'), m.pgDump].filter(Boolean)) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
      log.info('Eski yedek silindi', { name: m.name });
    }
  }

  function filePath(name) {
    if (!NAME_RE.test(name)) throw Object.assign(new Error('Geçersiz yedek adı.'), { status: 400 });
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) throw Object.assign(new Error('Yedek bulunamadı.'), { status: 404 });
    return p;
  }
  async function read(name) { return JSON.parse((await gunzip(fs.readFileSync(filePath(name)))).toString('utf8')); }

  function validate(payload) {
    if (!payload || payload.app !== 'fts-travel-crm' || !payload.data) throw Object.assign(new Error('Bu dosya FTS Travel CRM yedeği değil.'), { status: 400 });
    if (payload.checksum && checksumOf(payload.data) !== payload.checksum) throw Object.assign(new Error('Yedek dosyası bozuk: bütünlük özeti tutmuyor.'), { status: 400 });
    for (const f of payload.fileBlobs || []) {
      const buf = Buffer.from(f.content || '', 'base64');
      if (crypto.createHash('sha256').update(buf).digest('hex') !== f.sha256) throw Object.assign(new Error(`Yedekteki ek dosya bozuk: ${f.name}`), { status: 400 });
    }
  }

  // Geri yükleme testi: yeni yedek alınır, geçici bir PostgreSQL şemasına yüklenir, geri okunur ve canlı veriyle karşılaştırılır.
  async function drill(actor = null) {
    const t0 = Date.now();
    const meta = await create('drill', actor);
    // Yedeğin alındığı andaki canlı veri özeti (anlık görüntü işlem sırası beklenerek alınır)
    const live = meta.checksum;
    const payload = await read(meta.name);
    validate(payload);
    const schema = 'fts_restore_test_' + crypto.randomBytes(4).toString('hex');
    let restored = null, restoredDocs = 0, restoredFiles = 0;
    const client = await db.pool.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`CREATE TABLE ${schema}.docs (LIKE public.docs INCLUDING ALL)`);
      await client.query(`CREATE TABLE ${schema}.file_blobs (LIKE public.file_blobs INCLUDING ALL)`);
      const rows = [];
      for (const c of COLLECTIONS) for (const d of payload.data[c] || []) rows.push([c, d.id, JSON.stringify(d)]);
      for (let i = 0; i < rows.length; i += 400) {
        const ch = rows.slice(i, i + 400);
        await client.query(`INSERT INTO ${schema}.docs (coll, id, data) SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[])`, [ch.map((r) => r[0]), ch.map((r) => r[1]), ch.map((r) => r[2])]);
      }
      for (const f of payload.fileBlobs || []) {
        await client.query(`INSERT INTO ${schema}.file_blobs (id, name, mime, size, sha256, content, created_by) VALUES ($1,$2,$3,$4,$5,decode($6,'base64'),$7)`, [f.id, f.name, f.mime, f.size, f.sha256, f.content, f.createdBy]);
      }
      const back = await client.query(`SELECT coll, data FROM ${schema}.docs`);
      const by = Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
      for (const r of back.rows) if (by[r.coll]) by[r.coll].push(r.data);
      restored = checksumOf(by);
      restoredDocs = back.rows.length;
      const fb = await client.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE encode(sha256(content), 'hex') = sha256)::int AS ok FROM ${schema}.file_blobs`);
      restoredFiles = fb.rows[0].ok;
      if (fb.rows[0].ok !== fb.rows[0].n) restored = 'ek-dosya-uyusmazligi';
    } finally {
      try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } catch {}
      client.release();
      try { for (const f of [meta.name, meta.name.replace('.json.gz', '.meta.json')]) fs.unlinkSync(path.join(dir, f)); } catch {}
    }
    const ok = restored === payload.checksum && payload.checksum === live;
    const result = { ok, docs: restoredDocs, files: restoredFiles, checksumBackup: payload.checksum, checksumRestored: restored, checksumLive: live, changedSince: storeChecksum(store) !== live, ms: Date.now() - t0, at: new Date().toISOString() };
    await runner.run('drill-audit', (st) => st.put('audit', auditDoc(actor, 'settings', 'restore-test', null, 'restore', [], `Geri yükleme testi ${ok ? 'başarılı' : 'BAŞARISIZ'}: ${restoredDocs} kayıt, ${restoredFiles} ek, ${result.ms} ms (geçici PostgreSQL şemasına yüklendi, canlı veriye dokunulmadı)`))).catch(() => {});
    lastDrill = result;
    return result;
  }
  let lastDrill = null;

  async function restore(payload, actor, sourceName) {
    validate(payload);
    const safety = await create('pre-restore', actor);
    const files = payload.fileBlobs || [];
    await runner.run('restore', async (st) => {
      await st.importAll(payload);
      await st.put('audit', auditDoc(actor, 'settings', 'restore', null, 'restore', [], `${sourceName || 'yedek dosyası'} geri yüklendi · önceki durum ${safety.name} olarak saklandı`));
    }, {
      extraSql: async (client) => {
        await client.query('DELETE FROM file_blobs');
        for (const f of files) await client.query("INSERT INTO file_blobs (id, name, mime, size, sha256, content, created_by) VALUES ($1,$2,$3,$4,$5,decode($6,'base64'),$7)", [f.id, f.name, f.mime, f.size, f.sha256, f.content, f.createdBy]);
      },
    });
    if (events) events.resyncAll();
    log.warn('Yedekten geri yüklendi', { source: sourceName, safety: safety.name, by: actor && actor.username });
    return { ok: true, safety: safety.name, counts: Object.fromEntries(COLLECTIONS.map((c) => [c, (payload.data[c] || []).length])) };
  }

  return { create, list, read, filePath, drill, restore, validate, prune, last: () => lastResult, lastDrill: () => lastDrill, dir };
}
