// Bakım komutları. Sunucu çalışırken de kullanılabilir (değişiklik PostgreSQL NOTIFY ile sunucuya iletilir).
//   node server/cli.js status
//   node server/cli.js reset-password <kullanıcı> [yeni-şifre]
//   node server/cli.js disable-2fa <kullanıcı>
//   node server/cli.js create-admin <kullanıcı> <ad soyad> <whatsapp> [şifre]
//   node server/cli.js backup
//   node server/cli.js verify-backup <dosya.json.gz>
//   node server/cli.js restore <dosya.json.gz>      (uygulama durdurulmuş olmalı)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadConfig } from './config.js';
import { createDb, waitForDb, migrate } from './db.js';
import { checksumOf, loadAll } from './store.js';
import { COLLECTIONS } from '../src/store.js';
import { auditDoc } from '../src/engine/audit.js';
import { checkPasswordPolicy } from '../src/engine/ops.js';
import { roleTemplate } from '../src/engine/perms.js';
import { uid, nowISO, normPhone, validPhone } from '../src/util.js';

const cfg = loadConfig();
const [cmd, ...args] = process.argv.slice(2);
const out = (s) => process.stdout.write(s + '\n');
const fail = (s) => { process.stderr.write('Hata: ' + s + '\n'); process.exit(1); };
const CLI = { id: 'cli', fullName: 'Bakım komutu', role: 'admin' };
const genPass = () => { const a = 'abcdefghjkmnpqrstuvwxyz'; let s = ''; for (const b of crypto.randomBytes(7)) s += a[b % a.length]; return s[0].toUpperCase() + s.slice(1) + String(100 + (crypto.randomBytes(1)[0] % 900)); };
const hashPass = (pw) => { const salt = crypto.randomBytes(12).toString('base64url').slice(0, 16); const iter = cfg.passwordIterations; return { salt, iter, hash: crypto.pbkdf2Sync(pw, salt, iter, 32, 'sha256').toString('base64') }; };

async function findUser(db, username) {
  const { rows } = await db.query("SELECT data FROM docs WHERE coll = 'users' AND lower(data->>'username') = lower($1)", [username]);
  return rows[0] ? rows[0].data : null;
}
async function writeDocs(db, docs, { revokeUser } = {}) {
  await db.tx(async (c) => {
    for (const [coll, d] of docs) await c.query('INSERT INTO docs (coll, id, data, updated_at) VALUES ($1,$2,$3::jsonb, now()) ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()', [coll, d.id, JSON.stringify(d)]);
    if (revokeUser) await c.query('DELETE FROM sessions WHERE user_id = $1', [revokeUser]);
    await c.query("SELECT pg_notify('fts_docs', $1)", [JSON.stringify({ docs: docs.map(([coll, d]) => ({ c: coll, id: d.id })) })]);
    if (revokeUser) await c.query("SELECT pg_notify('fts_sessions', $1)", [JSON.stringify({ userId: revokeUser, reason: 'Bakım komutu' })]);
  });
}
async function serverRunning(db) {
  const { rows } = await db.query('SELECT pg_try_advisory_lock(7271002) AS ok');
  if (rows[0].ok) { await db.query('SELECT pg_advisory_unlock(7271002)'); return false; }
  return true;
}

const db = createDb(cfg.databaseUrl, { max: 2 });
try {
  await waitForDb(db, { attempts: 10, delayMs: 1000 });
  await migrate(db);
  if (cmd === 'status') {
    const { rows } = await db.query('SELECT coll, count(*)::int AS n FROM docs GROUP BY coll ORDER BY coll');
    const s = await db.query('SELECT count(*)::int AS n FROM sessions WHERE expires_at > now()');
    out(`Veritabanı: ${cfg.databaseUrl.replace(/:[^:@/]+@/, ':***@')}`);
    out(`Uygulama çalışıyor: ${(await serverRunning(db)) ? 'evet' : 'hayır'}`);
    for (const r of rows) out(`  ${r.coll.padEnd(14)} ${r.n}`);
    out(`  oturumlar      ${s.rows[0].n}`);
    if (!rows.find((r) => r.coll === 'users')) out('İlk kurulum yapılmamış: paneli açıp kurulum anahtarıyla yönetici oluşturun veya create-admin komutunu kullanın.');
  } else if (cmd === 'reset-password') {
    const [username, given] = args;
    if (!username) fail('Kullanıcı adı yazın: reset-password <kullanıcı> [yeni-şifre]');
    const u = await findUser(db, username);
    if (!u) fail('Kullanıcı bulunamadı: ' + username);
    const pw = given || genPass();
    const pe = checkPasswordPolicy(pw); if (pe) fail(pe);
    await writeDocs(db, [['users', { ...u, pass: hashPass(pw), active: true, updatedAt: nowISO() }], ['audit', auditDoc(CLI, 'user', u.id, u.username, 'password-reset', [], 'Bakım komutuyla şifre sıfırlandı; açık oturumlar kapatıldı')]], { revokeUser: u.id });
    out(`${u.fullName} (${u.username}) şifresi sıfırlandı. Yeni şifre: ${pw}`);
  } else if (cmd === 'disable-2fa') {
    const [username] = args;
    const u = username && (await findUser(db, username));
    if (!u) fail('Kullanıcı bulunamadı.');
    await writeDocs(db, [['users', { ...u, twoFA: { enabled: false }, updatedAt: nowISO() }], ['audit', auditDoc(CLI, 'user', u.id, u.username, '2fa', [], 'Bakım komutuyla iki aşamalı doğrulama kapatıldı')]], { revokeUser: u.id });
    out(`${u.username} için iki aşamalı doğrulama kapatıldı. Girişten sonra yeniden kurulması istenecek (REQUIRE_ADMIN_2FA açıksa).`);
  } else if (cmd === 'create-admin') {
    const [username, fullName, whatsapp, given] = args;
    if (!username || !fullName || !whatsapp) fail('Kullanım: create-admin <kullanıcı> "<ad soyad>" "<+90 5xx...>" [şifre]');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) fail('Kullanıcı adı 3-32 karakter olmalı (harf, rakam, nokta, tire).');
    if (await findUser(db, username)) fail('Bu kullanıcı adı kullanılıyor.');
    if (!validPhone(whatsapp)) fail('WhatsApp numarasını ülke koduyla yazın.');
    const pw = given || genPass();
    const pe = checkPasswordPolicy(pw); if (pe) fail(pe);
    const admin = { id: uid(), username, fullName, role: 'admin', perms: roleTemplate('admin'), whatsapp: normPhone(whatsapp), active: true, linkId: uid(10), linkActive: true, pass: hashPass(pw), twoFA: { enabled: false }, createdAt: nowISO(), createdBy: 'cli' };
    const { rows } = await db.query("SELECT data FROM docs WHERE coll = 'settings' AND id = 'main'");
    const docs = [['users', admin], ['audit', auditDoc(CLI, 'user', admin.id, admin.username, 'create', [], 'Bakım komutuyla yönetici oluşturuldu')]];
    if (!rows[0]) docs.push(['settings', { id: 'main', setupDone: true, panelUrl: cfg.publicUrl ? cfg.publicUrl + '/' : '' }]);
    await writeDocs(db, docs);
    out(`Yönetici oluşturuldu: ${username} · şifre: ${pw}`);
  } else if (cmd === 'backup') {
    fs.mkdirSync(cfg.backupDir, { recursive: true });
    const data = await loadAll(db);
    const checksum = checksumOf(data);
    const { rows } = await db.query("SELECT id, name, mime, size, sha256, created_by, created_at, encode(content, 'base64') AS b64 FROM file_blobs ORDER BY id");
    const fileBlobs = rows.map((r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, sha256: r.sha256, createdBy: r.created_by, createdAt: r.created_at, content: r.b64 }));
    const t = new Date(Date.now() + 3 * 3600000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const name = `fts-${t}-manual.json.gz`;
    const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, (data[c] || []).length]));
    const payload = { app: 'fts-travel-crm', format: 2, kind: 'manual', exportedAt: nowISO(), version: cfg.version, checksum, counts, files: fileBlobs.length, data, fileBlobs };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
    fs.writeFileSync(path.join(cfg.backupDir, name), gz);
    const dumpName = name.replace('.json.gz', '.dump');
    const r = spawnSync(cfg.backup.pgDump, ['--format=custom', '--no-owner', '--no-privileges', '--file', path.join(cfg.backupDir, dumpName), '--dbname', cfg.databaseUrl], { stdio: 'inherit' });
    fs.writeFileSync(path.join(cfg.backupDir, name.replace('.json.gz', '.meta.json')), JSON.stringify({ name, kind: 'manual', exportedAt: payload.exportedAt, checksum, counts, files: fileBlobs.length, size: gz.length, pgDump: r.status === 0 ? dumpName : null, by: 'Bakım komutu' }));
    out(`Yedek: ${path.join(cfg.backupDir, name)} (${Math.round(gz.length / 1024)} KB)${r.status === 0 ? ' + ' + dumpName : ' (pg_dump alınamadı)'}`);
  } else if (cmd === 'verify-backup' || cmd === 'restore') {
    const file = args[0];
    if (!file || !fs.existsSync(file)) fail('Yedek dosyasını yazın.');
    let buf = fs.readFileSync(file);
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    const p = JSON.parse(buf.toString('utf8'));
    if (p.app !== 'fts-travel-crm' || !p.data) fail('Bu dosya FTS Travel CRM yedeği değil.');
    const sum = checksumOf(p.data);
    if (p.checksum && sum !== p.checksum) fail('Bütünlük özeti tutmuyor; dosya bozuk.');
    for (const f of p.fileBlobs || []) if (crypto.createHash('sha256').update(Buffer.from(f.content, 'base64')).digest('hex') !== f.sha256) fail('Ek dosya bozuk: ' + f.name);
    const n = COLLECTIONS.reduce((a, c) => a + (p.data[c] || []).length, 0);
    out(`Yedek sağlam: ${n} kayıt, ${(p.fileBlobs || []).length} ek, özet ${sum}${p.checksum ? ' (doğrulandı)' : ''}`);
    if (cmd === 'restore') {
      if (await serverRunning(db)) fail('Uygulama çalışıyor. Önce durdurun (docker compose stop app) ya da panelden Ayarlar → Yedekleme ile geri yükleyin.');
      await db.tx(async (c) => {
        await c.query('DELETE FROM docs');
        for (const coll of COLLECTIONS) {
          const list = p.data[coll] || [];
          for (let i = 0; i < list.length; i += 400) {
            const ch = list.slice(i, i + 400);
            await c.query('INSERT INTO docs (coll, id, data) SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[])', [ch.map(() => coll), ch.map((d) => d.id), ch.map((d) => JSON.stringify(d))]);
          }
        }
        await c.query('DELETE FROM file_blobs');
        for (const f of p.fileBlobs || []) await c.query("INSERT INTO file_blobs (id, name, mime, size, sha256, content, created_by) VALUES ($1,$2,$3,$4,$5,decode($6,'base64'),$7)", [f.id, f.name, f.mime, f.size, f.sha256, f.content, f.createdBy]);
        await c.query('DELETE FROM sessions');
      });
      const back = checksumOf(await loadAll(db));
      out(back === sum ? 'Geri yüklendi ve doğrulandı. Uygulamayı başlatın; kullanıcılar yeniden giriş yapar.' : 'UYARI: Geri yüklenen veri özeti yedektekiyle aynı değil!');
    }
  } else {
    out('Komutlar: status | reset-password <kullanıcı> [şifre] | disable-2fa <kullanıcı> | create-admin <kullanıcı> "<ad soyad>" "<whatsapp>" [şifre] | backup | verify-backup <dosya> | restore <dosya>');
  }
} catch (e) {
  fail(e.message);
} finally {
  await db.close().catch(() => {});
}
