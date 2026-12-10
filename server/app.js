// Uygulama kurulumu: veritabanı, depo, kimlik doğrulama, işlemler, canlı akış, zamanlanmış işler ve HTTP uçları.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PASSWORD, OpError } from '../src/engine/ops.js';
import { can, isAdmin, canSeeRes } from '../src/engine/perms.js';
import { auditDoc } from '../src/engine/audit.js';
import { COLLECTIONS } from '../src/store.js';
import { uid, nowISO, todayISO } from '../src/util.js';
import { buildXlsx } from '../src/render/xlsx.js';
import { Worker } from 'node:worker_threads';
import { WA_READY } from './config.js';
import { createDb, waitForDb, migrate, acquireInstanceLock } from './db.js';
import { openStore, createRunner, storeChecksum } from './store.js';
import { createAuth, verifyPassword } from './auth.js';
import { createEvents } from './events.js';
import { createRpc } from './rpc.js';
import { createWhatsApp, templatesFrom, DEFAULT_TEMPLATES } from './whatsapp.js';
import { createBackups } from './backup.js';
import { createJobs } from './jobs.js';
import { createAi } from './ai.js';
import { bootstrap, viewer, redact, queryAudit } from './redact.js';
import { HttpError, securityHeaders, createRouter, createStatic, readJson, readRaw, sendJson, sendError, clientIp, createLimiter } from './http.js';
import { log } from './log.js';

const ALLOWED_MIME = new Map([
  ['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/heic', 'heic'], ['text/plain', 'txt'],
  ['application/msword', 'doc'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.ms-excel', 'xls'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
]);
function magicOk(mime, buf) {
  const b = buf.subarray(0, 8);
  if (mime === 'application/pdf') return b.toString('latin1', 0, 5) === '%PDF-';
  if (mime === 'image/png') return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (mime === 'image/webp') return buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
  if (mime.includes('openxmlformats')) return b[0] === 0x50 && b[1] === 0x4b;
  return true;
}
const flat = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v);

export async function createApp(cfg) {
  log.setLevel(cfg.logLevel);
  PASSWORD.iter = cfg.passwordIterations;
  fs.mkdirSync(cfg.backupDir, { recursive: true });
  const db = createDb(cfg.databaseUrl);
  await waitForDb(db);
  await migrate(db);
  const releaseLock = await acquireInstanceLock(db);
  const store = await openStore(db);
  const runner = createRunner({ db, store });
  const events = createEvents({ store, runner });
  const auth = createAuth({ db, store, runner, cfg, events });
  const wa = createWhatsApp(cfg);
  const backups = createBackups({ cfg, store, runner, db, events });
  const jobs = createJobs({ cfg, store, runner, db, wa, auth, backups });
  const rpc = createRpc({ store, runner, db, auth, cfg, jobs });
  const ai = createAi(cfg);
  const serveStatic = createStatic(cfg.staticDir);
  const router = createRouter();
  const rpcLimiter = createLimiter({ windowMs: 60000, max: 240 });
  const started = Date.now();
  const https = cfg.publicUrl.startsWith('https://');
  const publicOrigin = cfg.publicUrl ? new URL(cfg.publicUrl).origin : null;

  // Bakım komutları (server/cli.js) çalışan sunucuya PostgreSQL NOTIFY ile haber verir
  const listenClient = await db.pool.connect();
  await listenClient.query('LISTEN fts_docs');
  await listenClient.query('LISTEN fts_sessions');
  listenClient.on('notification', async (msg) => {
    try {
      const x = JSON.parse(msg.payload || '{}');
      if (msg.channel === 'fts_sessions') { auth.dropUserCache(x.userId); events.kickUser(x.userId, { reason: x.reason || 'Bakım işlemi' }); return; }
      const items = [];
      for (const { c, id } of x.docs || []) {
        const { rows } = await db.query('SELECT data FROM docs WHERE coll = $1 AND id = $2', [c, id]);
        items.push({ c, id, doc: rows[0] ? rows[0].data : null });
      }
      if (items.length) { await runner.applyExternal(items); log.info('Bakım komutuyla gelen değişiklik uygulandı', { n: items.length }); }
    } catch (e) { log.error('Bakım bildirimi işlenemedi', { err: e }); }
  });

  // Panel adresi ortam değişkeninden (WhatsApp mesajlarındaki ve personel bağlantılarındaki adres)
  if (store.count('users') > 0 && cfg.publicUrl) {
    const st = store.settings();
    if (st.panelUrl !== cfg.publicUrl + '/') await runner.run('panel-url', (s) => s.put('settings', { ...st, panelUrl: cfg.publicUrl + '/' }));
  }

  const caps = (user) => ({
    whatsapp: wa.ready, waProvider: wa.provider, ai: ai.ready, allowDemo: cfg.allowDemo, publicUrl: cfg.publicUrl || null,
    requireAdmin2fa: cfg.requireAdmin2fa, needs2faSetup: user ? auth.needs2faSetup(user) : false, version: cfg.version, maxUploadMb: cfg.maxUploadMb,
  });
  const adminOnly = (user) => { if (!isAdmin(user)) throw new HttpError(403, 'Bu işlem yalnızca yöneticiye açıktır.'); };
  const confirmSensitive = async (user, body) => {
    if (!(await verifyPassword(String(body.password || ''), user.pass))) throw new HttpError(400, 'Onay için şifrenizi doğru girin.');
  };
  // Kabul senaryoları ayrı bir iş parçacığında, ayrı saat ve boş sanal depoyla çalışır (canlı veriye ve saate dokunmaz)
  const runAcceptance = () => new Promise((resolve, reject) => {
    const w = new Worker(new URL('./acceptance-worker.js', import.meta.url));
    const t = setTimeout(() => { w.terminate(); reject(new HttpError(504, 'Kabul testleri zaman aşımına uğradı.')); }, 120000);
    w.once('message', (m) => { clearTimeout(t); w.terminate(); m && m.error ? reject(new HttpError(500, m.error)) : resolve(m.results); });
    w.once('error', (e) => { clearTimeout(t); reject(e); });
  });

  // ---------------- Açık uçlar ----------------
  router.get('/api/health', async (req, res) => {
    let dbOk = true;
    try { await db.query('SELECT 1'); } catch { dbOk = false; }
    sendJson(req, res, dbOk ? 200 : 503, { ok: dbOk, db: dbOk, version: cfg.version, uptimeSec: Math.round((Date.now() - started) / 1000) });
  });
  router.get('/api/public', async (req, res) => {
    const st = store.settings();
    sendJson(req, res, 200, { brand: st.company.brand || 'FTS Travel', logo: st.company.logo || null, setupNeeded: store.count('users') === 0, localQuickAccess: !!cfg.localQuickAccess && cfg.host === '127.0.0.1', allowDemo: cfg.allowDemo, version: cfg.version, publicUrl: cfg.publicUrl || null, today: todayISO() });
  });
  router.post('/api/local/enter', async (req, res, p, ip) => {
    if (!cfg.localQuickAccess || cfg.host !== '127.0.0.1' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) throw new HttpError(404, 'Bulunamadı.');
    const session = await auth.getSession(req);
    if (session && auth.sessionUser(session) && !session.mfaPending) return sendJson(req, res, 200, { ok: true });
    sendJson(req, res, 200, await auth.login(req, res, { username: 'yerel', password: cfg.localAdminPassword, mode: 'admin' }, ip));
  });
  router.get('/api/auth/link/:id', async (req, res, p) => {
    const owner = store.find('users', (x) => x.linkId === p.id);
    if (!owner) return sendJson(req, res, 200, { ok: false, message: 'Bu giriş bağlantısı geçersiz veya yenilenmiş. Yöneticinizden güncel bağlantıyı isteyin.' });
    if (owner.linkActive === false) return sendJson(req, res, 200, { ok: false, message: 'Bu giriş bağlantısı yönetici tarafından devre dışı bırakıldı.' });
    sendJson(req, res, 200, { ok: true });
  });
  router.post('/api/auth/login', async (req, res, p, ip) => sendJson(req, res, 200, await auth.login(req, res, await readJson(req, 20000), ip)));
  router.post('/api/auth/2fa', async (req, res, p, ip) => sendJson(req, res, 200, await auth.verify2fa(req, res, await readJson(req, 20000), ip)));
  router.post('/api/auth/logout', async (req, res) => sendJson(req, res, 200, await auth.logout(req, res)));
  router.post('/api/setup', async (req, res, p, ip) => sendJson(req, res, 200, await auth.setup(req, res, await readJson(req, 50000), ip)));

  // WhatsApp Cloud API webhook (doğrulama + teslim durumları)
  router.get('/api/wa/webhook', async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('hub.mode') === 'subscribe' && cfg.whatsapp.verifyToken && u.searchParams.get('hub.verify_token') === cfg.whatsapp.verifyToken) {
      res.statusCode = 200; res.setHeader('Content-Type', 'text/plain'); res.end(u.searchParams.get('hub.challenge') || ''); return;
    }
    throw new HttpError(403, 'Doğrulama başarısız.');
  });
  router.post('/api/wa/webhook', async (req, res) => {
    const raw = await readRaw(req, 2 * 1048576);
    if (!wa.verifySignature(raw, req.headers['x-hub-signature-256'])) throw new HttpError(401, 'İmza doğrulanamadı.');
    let body = {};
    try { body = JSON.parse(raw.toString('utf8')); } catch {}
    const n = await jobs.applyStatuses(wa.statusesOf(body));
    sendJson(req, res, 200, { ok: true, updated: n });
  });

  // ---------------- Oturum gerektiren uçlar ----------------
  router.get('/api/me', async (req, res) => {
    const { user } = await auth.requireUser(req, { allow2faSetup: true });
    const ctx = viewer(store, user);
    sendJson(req, res, 200, { user: redact(ctx, 'users', user), caps: caps(user), serverTime: nowISO() });
  });
  router.get('/api/bootstrap', async (req, res) => {
    const { user } = await auth.requireUser(req);
    sendJson(req, res, 200, { seq: runner.seq, data: bootstrap(store, user), caps: caps(user), serverTime: nowISO() });
  });
  router.get('/api/events', async (req, res) => {
    const { user, sess } = await auth.requireUser(req);
    events.add(req, res, sess, user);
    return 'stream';
  });
  router.post('/api/rpc/:name', async (req, res, p) => {
    const { user, sess } = await auth.requireUser(req);
    if (!rpcLimiter('rpc|' + user.id)) throw new HttpError(429, 'Çok sık işlem gönderildi; birkaç saniye bekleyin.');
    const body = await readJson(req, 8 * 1048576);
    const out = await rpc.call(p.name, body.args, { user, sess });
    sendJson(req, res, 200, out);
  });
  router.post('/api/auth/password', async (req, res) => {
    const { user, sess } = await auth.requireUser(req, { allow2faSetup: true });
    sendJson(req, res, 200, await auth.changePassword(sess, user, await readJson(req, 20000)));
  });
  router.post('/api/auth/2fa/setup', async (req, res) => { const { user } = await auth.requireUser(req, { allow2faSetup: true }); sendJson(req, res, 200, await auth.start2fa(user)); });
  router.post('/api/auth/2fa/enable', async (req, res) => { const { user } = await auth.requireUser(req, { allow2faSetup: true }); sendJson(req, res, 200, await auth.enable2fa(user, await readJson(req, 20000))); });
  router.post('/api/auth/2fa/disable', async (req, res) => { const { user, sess } = await auth.requireUser(req); sendJson(req, res, 200, await auth.disable2fa(sess, user, await readJson(req, 20000))); });
  router.post('/api/auth/2fa/codes', async (req, res) => { const { user } = await auth.requireUser(req); sendJson(req, res, 200, await auth.newCodes(user, await readJson(req, 20000))); });

  router.get('/api/audit', async (req, res) => {
    const { user } = await auth.requireUser(req);
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    sendJson(req, res, 200, { entries: queryAudit(store, user, q) });
  });
  router.post('/api/audit/export', async (req, res) => {
    const { user } = await auth.requireUser(req);
    if (!can(user, 'export')) throw new HttpError(403, 'Dışa aktarma yetkiniz yok.');
    const b = await readJson(req, 20000);
    await runner.run('export-audit', (st) => st.put('audit', auditDoc(user, 'export', String(b.filename || '').slice(0, 120), String(b.filename || '').slice(0, 120), 'export', [], String(b.note || '').slice(0, 300))));
    sendJson(req, res, 200, { ok: true });
  });
  router.get('/api/documents/:id/versions/:v', async (req, res, p) => {
    const { user } = await auth.requireUser(req);
    const d = store.get('documents', p.id);
    if (!d || !canSeeRes(user, store.get('reservations', d.resId))) throw new HttpError(404, 'Belge bulunamadı.');
    const v = (d.versions || []).find((x) => String(x.v) === String(p.v));
    if (!v) throw new HttpError(404, 'Sürüm bulunamadı.');
    sendJson(req, res, 200, { version: v });
  });

  // Ek dosyalar: veritabanında saklanır, yalnızca ilgili rezervasyonu görebilen kullanıcı indirir
  router.post('/api/files', async (req, res) => {
    const { user } = await auth.requireUser(req);
    if (!(isAdmin(user) || can(user, 'res.create') || can(user, 'res.edit') || can(user, 'fin.manage') || can(user, 'fin.collect'))) throw new HttpError(403, 'Dosya yükleme yetkiniz yok.');
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_MIME.has(mime)) throw new HttpError(415, 'Bu dosya türü yüklenemez. PDF, görsel (JPG, PNG, WEBP), Word, Excel veya metin dosyası seçin.');
    let name = 'dosya';
    try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'dosya')).replace(/[\\/\r\n"]/g, '_').slice(0, 160) || 'dosya'; } catch {}
    const buf = await readRaw(req, cfg.maxUploadMb * 1048576);
    if (!buf.length) throw new HttpError(400, 'Dosya boş.');
    if (!magicOk(mime, buf)) throw new HttpError(415, 'Dosya içeriği türüyle uyuşmuyor.');
    const id = 'F' + crypto.randomBytes(12).toString('hex');
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    await db.query('INSERT INTO file_blobs (id, name, mime, size, sha256, content, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, name, mime, buf.length, sha, buf, user.id]);
    sendJson(req, res, 200, { id: uid(8), fileId: id, name, size: buf.length, type: mime, ts: nowISO(), by: user.id });
  });
  router.get('/api/files/:id', async (req, res, p) => {
    const { user } = await auth.requireUser(req);
    const { rows } = await db.query('SELECT id, name, mime, size, content, created_by FROM file_blobs WHERE id = $1', [p.id]);
    const f = rows[0];
    if (!f) throw new HttpError(404, 'Dosya bulunamadı.');
    const ctx = viewer(store, user);
    const allowed = isAdmin(user) || f.created_by === user.id
      || store.find('reservations', (r) => (r.attachments || []).some((a) => a.fileId === f.id) && canSeeRes(user, r))
      || store.find('payments', (p) => p.receipt && p.receipt.fileId === f.id && !!redact(ctx, 'payments', p))
      || store.find('expenses', (x) => x.receipt && x.receipt.fileId === f.id && !!redact(ctx, 'expenses', x));
    if (!allowed) throw new HttpError(404, 'Dosya bulunamadı.');
    const inline = /^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.mime);
    res.statusCode = 200;
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Length', f.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.end(f.content);
  });

  router.post('/api/ai/parse', async (req, res) => {
    const { user } = await auth.requireUser(req);
    if (!(can(user, 'res.create') || can(user, 'res.edit'))) throw new HttpError(403, 'Rezervasyon girme yetkiniz yok.');
    const b = await readJson(req, 100000);
    sendJson(req, res, 200, { draft: await ai.parse(user, b.text, store), model: ai.model });
  });

  // ---------------- Yönetici uçları ----------------
  router.get('/api/admin/status', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, store.count(c)]));
    const { rows } = await db.query('SELECT count(*)::int AS n FROM sessions WHERE expires_at > now() AND NOT mfa_pending');
    const fb = await db.query('SELECT count(*)::int AS n, COALESCE(sum(size),0)::bigint AS bytes FROM file_blobs');
    sendJson(req, res, 200, {
      version: cfg.version, uptimeSec: Math.round((Date.now() - started) / 1000), node: process.version, counts, sessions: rows[0].n, live: events.count(),
      files: { n: fb.rows[0].n, bytes: Number(fb.rows[0].bytes) }, whatsapp: { ready: wa.ready, provider: wa.provider, phoneNumberId: cfg.whatsapp.phoneNumberId ? '…' + cfg.whatsapp.phoneNumberId.slice(-4) : null, webhookVerify: !!cfg.whatsapp.verifyToken, signature: !!cfg.whatsapp.appSecret, lastDispatch: jobs.state.lastDispatch },
      ai: { ready: ai.ready, model: ai.model }, tcmb: { enabled: cfg.tcmb.enabled, last: jobs.state.lastTcmb }, backup: { enabled: cfg.backup.enabled, time: cfg.backup.time, last: backups.last() || backups.list()[0] || null, lastError: jobs.state.lastBackupError, lastDrill: backups.lastDrill() },
      templates: templatesFrom(store.settings()), defaultTemplates: DEFAULT_TEMPLATES, publicUrl: cfg.publicUrl, requireAdmin2fa: cfg.requireAdmin2fa, checksum: storeChecksum(store),
    });
  });
  router.get('/api/admin/sessions', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const userId = new URL(req.url, 'http://x').searchParams.get('userId');
    sendJson(req, res, 200, { sessions: await auth.listSessions(userId) });
  });
  router.post('/api/admin/sessions/revoke', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const b = await readJson(req, 10000);
    const n = b.userId ? await auth.revokeUser(String(b.userId), { reason: 'Yönetici tüm oturumları kapattı' }) : await auth.revokeRef(b.ref);
    await runner.run('sess-audit', (st) => st.put('audit', auditDoc(user, 'user', String(b.userId || ''), null, 'logout', [], `Yönetici ${n} oturumu kapattı`)));
    sendJson(req, res, 200, { ok: true, revoked: n });
  });
  router.get('/api/admin/backups', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    sendJson(req, res, 200, { backups: backups.list(), dir: cfg.backupDir, lastDrill: backups.lastDrill() });
  });
  router.post('/api/admin/backups', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    sendJson(req, res, 200, { backup: await backups.create('manual', user) });
  });
  router.post('/api/admin/backups/drill', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    sendJson(req, res, 200, await backups.drill(user));
  });
  router.get('/api/admin/backups/:name', async (req, res, p) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const file = p.name.endsWith('.dump') ? backups.filePath(p.name.replace('.dump', '.json.gz')).replace('.json.gz', '.dump') : backups.filePath(p.name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Yedek bulunamadı.');
    await runner.run('dl-audit', (st) => st.put('audit', auditDoc(user, 'export', 'backup', p.name, 'export', [], 'Yedek dosyası indirildi')));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${p.name}"`);
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(file).pipe(res);
    return 'stream';
  });
  router.post('/api/admin/backups/restore', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const b = await readJson(req, 20000);
    await confirmSensitive(user, b);
    if (String(b.confirm || '') !== 'GERİ YÜKLE') throw new HttpError(400, 'Onay için GERİ YÜKLE yazın.');
    const payload = await backups.read(String(b.name || ''));
    sendJson(req, res, 200, await backups.restore(payload, user, b.name));
  });
  router.post('/api/admin/restore-upload', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const u = new URL(req.url, 'http://x');
    await confirmSensitive(user, { password: req.headers['x-confirm-password'] ? decodeURIComponent(String(req.headers['x-confirm-password'])) : '' });
    if (u.searchParams.get('confirm') !== 'GERİ YÜKLE') throw new HttpError(400, 'Onay için GERİ YÜKLE yazın.');
    let buf = await readRaw(req, 400 * 1048576);
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = (await import('node:zlib')).gunzipSync(buf);
    let payload;
    try { payload = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Yedek dosyası okunamadı.'); }
    sendJson(req, res, 200, await backups.restore(payload, user, u.searchParams.get('name') || 'yüklenen dosya'));
  });
  router.get('/api/admin/export.xlsx', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const sheets = [];
    const LABEL = { reservations: 'Rezervasyonlar', customers: 'Müşteriler', agencies: 'Acenteler', concierges: 'Konsiyerjler', suppliers: 'Tedarikçiler', tours: 'Turlar', seasons: 'Sezonlar', tariffs: 'Tarifeler', documents: 'Belgeler', ledger: 'Cari hareketler', payments: 'Tahsilat ve ödeme', transfers: 'Virmanlar', expenses: 'Giderler', accounts: 'Kasa ve banka', fxRates: 'TCMB kurları', notifications: 'Bildirimler', audit: 'İşlem geçmişi', users: 'Kullanıcılar' };
    const svcRows = [];
    for (const r of store.all('reservations')) for (const s of r.services || []) svcRows.push([r.no, s.type, s.status, s.checkIn || s.date || '', s.checkOut || '', s.hotelName || s.from || '', s.to || '', s.supplierId || '', s.sale, r.currency, s.cost, s.costCurrency || '', s.city || '']);
    sheets.push({ name: 'Hizmetler', title: 'Hizmet satırları', note: 'Ölçü: hizmet satırı', columns: ['Rezervasyon', 'Tür', 'Durum', 'Tarih / giriş', 'Çıkış', 'Otel / alınış', 'Bırakılış', 'Tedarikçi', 'Satış', 'Satış para', 'Maliyet', 'Maliyet para', 'Şehir'].map((l) => ({ label: l, width: 16 })), rows: svcRows });
    for (const [c, label] of Object.entries(LABEL)) {
      let docs = store.all(c);
      if (c === 'users') docs = docs.map((u) => { const x = { ...u }; delete x.pass; x.twoFA = { enabled: !!(u.twoFA && u.twoFA.enabled) }; return x; });
      if (c === 'audit') docs = docs.sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 20000);
      const keys = [...new Set(docs.slice(0, 3000).flatMap((d) => Object.keys(d)))].slice(0, 60);
      sheets.push({ name: label.slice(0, 31), title: label, note: `${docs.length} kayıt · ${nowISO()}`, columns: keys.map((k) => ({ label: k, width: 18 })), rows: docs.map((d) => keys.map((k) => flat(d[k]))) });
    }
    const blob = buildXlsx(sheets);
    const buf = Buffer.from(await blob.arrayBuffer());
    await runner.run('xlsx-audit', (st) => st.put('audit', auditDoc(user, 'export', 'all', 'Tüm veriler (Excel)', 'export', [], `${sheets.length} sayfa`)));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="fts-crm-tum-veriler-${todayISO()}.xlsx"`);
    res.end(buf);
  });
  router.post('/api/admin/wa/test', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const b = await readJson(req, 10000);
    try {
      const r = await wa.test(String(b.to || user.whatsapp || ''), { template: b.template || 'hello_world', lang: b.lang || 'en_US' });
      await runner.run('wa-test', (st) => st.put('audit', auditDoc(user, 'settings', 'whatsapp', null, 'settings', [], `WhatsApp bağlantı testi gönderildi (${r.id || 'kimlik yok'})`)));
      sendJson(req, res, 200, { ok: true, id: r.id });
    } catch (e) { throw new HttpError(400, e.message); }
  });
  router.post('/api/admin/acceptance', async (req, res) => {
    const { user } = await auth.requireUser(req); adminOnly(user);
    const results = await runAcceptance();
    await runner.run('acc-audit', (st) => st.put('audit', auditDoc(user, 'settings', 'acceptance', null, 'settings', [], `Sunucuda kabul testleri: ${results.filter((r) => r.pass).length}/${results.length} senaryo geçti`)));
    sendJson(req, res, 200, { results, where: 'server', node: process.version });
  });

  // ---------------- HTTP sunucusu ----------------
  async function handle(req, res) {
    securityHeaders(res, { https });
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const ip = clientIp(req, cfg.trustProxy);
    try {
      if (pathname.startsWith('/api/')) {
        if (req.method === 'POST' && pathname !== '/api/wa/webhook') {
          const origin = req.headers.origin;
          if (origin) {
            const okOrigin = publicOrigin ? origin === publicOrigin : (() => { try { return new URL(origin).host === req.headers.host; } catch { return false; } })();
            if (!okOrigin) throw new HttpError(403, 'İstek kaynağı doğrulanamadı.');
          }
        }
        const m = router.match(req.method, pathname);
        if (!m) throw new HttpError(404, 'Bulunamadı.');
        const r = await m.handler(req, res, m.params, ip);
        if (r === 'stream') return;
        if (!res.writableEnded && !res.headersSent) sendJson(req, res, 200, { ok: true });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Desteklenmeyen istek.');
      const pm = pathname.match(/^\/p\/([a-z0-9]{6,20})\/?$/);
      if (pm) { res.statusCode = 302; res.setHeader('Location', '/#p-' + pm[1]); res.end(); return; }
      if (pathname === '/yonetici') { res.statusCode = 302; res.setHeader('Location', '/#yonetici'); res.end(); return; }
      if (!serveStatic(req, res, pathname)) { res.statusCode = 404; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end('Bulunamadı'); }
    } catch (e) {
      if (e && e.name === 'OpError') e.status = 400;
      sendError(req, res, e);
    }
  }

  const server = http.createServer((req, res) => { handle(req, res); });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 120000;

  async function close() {
    try { listenClient.release(); } catch {}
    jobs.stop();
    events.close();
    await new Promise((r) => server.close(() => r()));
    await runner.idle();
    releaseLock();
    await db.close();
  }

  return { server, store, runner, db, auth, events, jobs, backups, wa, ai, rpc, cfg, close, listen: (port = cfg.port, host = cfg.host) => new Promise((r) => server.listen(port, host, () => r(server.address()))) };
}
