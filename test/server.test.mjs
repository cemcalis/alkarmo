// Sunucu entegrasyon testleri: gerçek PostgreSQL + sahte TCMB / WhatsApp / Anthropic sunucusu.
// Çalıştırma: TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres node --test test/server.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { totpCode } from '../src/engine/ops.js';
import { addDays, todayISO, nowISO } from '../src/util.js';
import { client } from './client.mjs';

const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:5433/postgres';
const dbName = 'fts_test_' + crypto.randomBytes(4).toString('hex');
const dbUrl = ADMIN_URL.replace(/\/[^/]*$/, '/' + dbName);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fts-test-'));

// ---------- Sahte dış servisler ----------
const mock = { wa: [], waFail: new Map(), tcmbDown: false, today: null, archive: new Map(), ai: [] };
const ddmmyyyy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
function tcmbXml(date, usd = 41.5) {
  const cur = (code, v) => `<Currency CrossOrder="0" Kod="${code}" CurrencyCode="${code}"><Unit>1</Unit><Isim>${code}</Isim><CurrencyName>${code}</CurrencyName><ForexBuying>${v}</ForexBuying><ForexSelling>${(v * 1.002).toFixed(4)}</ForexSelling><BanknoteBuying>${(v * 0.999).toFixed(4)}</BanknoteBuying><BanknoteSelling>${(v * 1.003).toFixed(4)}</BanknoteSelling></Currency>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Tarih_Date Tarih="${ddmmyyyy(date)}" Date="${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}" Bulten_No="2026/1">${cur('USD', usd)}${cur('EUR', usd * 1.12)}${cur('GBP', usd * 1.33)}</Tarih_Date>`;
}
const SARAH = 'Dalaman havalimanı → Jiva Beach Resort\nİsim: Sarah Ashraf\nTarih: 18.10.2026\nVarış saati: 11:20\nUçak kodu: VF3422\nVİP TRANSFER';
const mockServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const u = req.url;
    if (u.startsWith('/kurlar/')) {
      if (mock.tcmbDown) { res.writeHead(503); res.end('bakımda'); return; }
      if (u === '/kurlar/today.xml') { res.writeHead(200, { 'content-type': 'text/xml' }); res.end(mock.today); return; }
      const x = mock.archive.get(u);
      if (x) { res.writeHead(200, { 'content-type': 'text/xml' }); res.end(x); return; }
      res.writeHead(404); res.end('yok'); return;
    }
    if (u.startsWith('/wa/')) {
      const j = JSON.parse(body || '{}');
      mock.wa.push({ url: u, auth: req.headers.authorization, body: j });
      const f = mock.waFail.get(j.to);
      res.setHeader('content-type', 'application/json');
      if (f) { res.writeHead(f.status); res.end(JSON.stringify({ error: { message: f.message, code: f.code } })); return; }
      res.end(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.T' + mock.wa.length }] }));
      return;
    }
    if (u === '/ai/v1/messages') {
      const j = JSON.parse(body || '{}');
      mock.ai.push({ key: req.headers['x-api-key'], version: req.headers['anthropic-version'], body: j });
      const draft = { channel: null, agencyName: null, conciergeName: null, customer: { fullName: 'Sarah Ashraf', phone: null, email: null, country: null, language: null }, currency: null,
        services: [{ type: 'transfer', from: 'Dalaman Havalimanı', to: 'Jiva Beach Resort', date: '2026-10-18', pickupTime: null, flightNo: 'VF3422', flightTime: '11:20', direction: 'arrival', pax: null, vehicle: null, serviceClass: 'VIP', special: null, saleAmount: null }], notes: null, warnings: [] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 'msg_1', type: 'message', content: [{ type: 'text', text: 'İşte taslak:\n```json\n' + JSON.stringify(draft) + '\n```' }] }));
      return;
    }
    res.writeHead(404); res.end();
  });
});

let app, base, A, S;
const APP_SECRET = 'test-app-secret';
const sig = (raw) => 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex');

test.before(async () => {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  await c.query(`CREATE DATABASE ${dbName}`);
  await c.end();
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const m = `http://127.0.0.1:${mockServer.address().port}`;
  const cfg = loadConfig({
    DATABASE_URL: dbUrl, DATA_DIR: tmp, STATIC_DIR: path.resolve('dist-server'), SETUP_TOKEN: 'test-kurulum', ALLOW_DEMO: '1', REQUIRE_ADMIN_2FA: '0',
    PUBLIC_URL: 'http://crm.test', COOKIE_SECURE: '0', JOBS_ENABLED: '0', LOG_LEVEL: 'error', TRUST_PROXY: '1',
    WHATSAPP_PROVIDER: 'meta', WHATSAPP_TOKEN: 'wa-token', WHATSAPP_PHONE_NUMBER_ID: '123456', WHATSAPP_BASE_URL: m + '/wa', WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: 'dogrula',
    ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: m + '/ai', TCMB_BASE_URL: m + '/kurlar', TCMB_BACKFILL_DAYS: '6', PG_DUMP_PATH: 'pg_dump',
  });
  app = await createApp(cfg);
  const addr = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${addr.port}`;
  A = client(base);
});

test.after(async () => {
  if (app) await app.close();
  mockServer.close();
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.end();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let users = {};
const staff = (name) => users[name];
async function loginStaff(name, password) {
  const c = client(base);
  const r = await c.post('/api/auth/login', { username: name, password, mode: 'link', linkId: staff(name).linkId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

test('sağlık ve ilk kurulum', async () => {
  let r = await A.get('/api/health');
  assert.equal(r.data.ok, true);
  r = await A.get('/api/public');
  assert.equal(r.data.setupNeeded, true);
  r = await A.post('/api/setup', { setupToken: 'yanlis', fullName: 'Cem', username: 'yonetici', password: 'Yonetici2026', password2: 'Yonetici2026', whatsapp: '+90 532 000 00 01' });
  assert.equal(r.status, 403);
  r = await A.post('/api/setup', { setupToken: 'test-kurulum', brand: 'FTS Travel', fullName: 'Cem Yönetici', username: 'yonetici', password: 'Yonetici2026', password2: 'Yonetici2026', whatsapp: '+90 532 000 00 01', demo: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.demo && r.data.demo.users.ali);
  r = await A.post('/api/setup', { setupToken: 'test-kurulum', fullName: 'X', username: 'ikinci', password: 'Yonetici2026', password2: 'Yonetici2026', whatsapp: '+90 532 000 00 02' });
  assert.equal(r.status, 409, 'kurulum ikinci kez yapılamaz');
  r = await A.get('/api/bootstrap');
  assert.equal(r.status, 200);
  for (const u of r.data.data.users) { assert.ok(!('pass' in u), 'şifre özeti istemciye gitmez'); assert.ok(!(u.twoFA && u.twoFA.secret)); users[u.username] = u; }
  assert.equal(r.data.data.reservations.length, 12);
});

test('giriş kuralları: yönetici paneli, personel bağlantısı, kilitleme', async () => {
  const c = client(base);
  let r = await c.post('/api/auth/login', { username: 'ali', password: 'Satis2026', mode: 'admin' });
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /personel bağlantısından/);
  r = await c.post('/api/auth/login', { username: 'ali', password: 'Satis2026', mode: 'link', linkId: staff('ayse').linkId });
  assert.match(r.data.error.message, /başka bir personele ait/);
  r = await c.post('/api/auth/login', { username: 'yonetici', password: 'Yonetici2026', mode: 'link', linkId: staff('ali').linkId });
  assert.match(r.data.error.message, /yönetici paneli bağlantısından/);
  r = await c.post('/api/auth/login', { username: 'ali', password: 'x', mode: 'link', linkId: 'yokboylebirlink' });
  assert.match(r.data.error.message, /geçersiz veya yenilenmiş/);
  const k = client(base);
  for (let i = 0; i < 5; i++) await k.post('/api/auth/login', { username: 'kerem', password: 'yanlis' + i, mode: 'link', linkId: staff('kerem').linkId });
  r = await k.post('/api/auth/login', { username: 'kerem', password: 'Operasyon26', mode: 'link', linkId: staff('kerem').linkId });
  assert.equal(r.status, 429, 'beş hatalı denemeden sonra geçici kilit');
  S = await loginStaff('ali', 'Satis2026');
  r = await S.get('/api/me');
  assert.equal(r.data.user.username, 'ali');
});

test('veri gizleme: satış personeli', async () => {
  const r = await S.get('/api/bootstrap');
  const d = r.data.data;
  const aliId = staff('ali').id;
  assert.ok(d.reservations.length > 0 && d.reservations.length < 12);
  assert.ok(d.reservations.every((x) => x.createdBy === aliId || x.responsibleId === aliId), 'yalnızca kendi rezervasyonları');
  const tours = d.reservations.flatMap((x) => x.services).filter((s) => s.type === 'tour');
  assert.ok(tours.length > 0);
  assert.ok(tours.every((s) => !('cost' in s) && !('costHistory' in s) && s.costHidden), 'tur alış maliyeti hiç gelmez');
  assert.ok(d.tariffs.every((t) => t.buyHidden && Object.values(t.months).every((m) => m.buy.adult == null && m.buy.group == null)), 'tarife alış fiyatları gizli');
  assert.ok(d.users.every((u) => u.id === aliId || (!('whatsapp' in u) && !('linkId' in u) && !('perms' in u))), 'diğer kullanıcıların iletişim ve bağlantısı gizli');
  assert.equal(d.expenses.length, 0);
  assert.ok(d.payments.every((p) => !(p.party && p.party.type === 'supplier' && p.kind !== 'rest')));
  const visible = new Set(d.reservations.map((x) => x.id));
  assert.ok(d.ledger.every((e) => e.resId && visible.has(e.resId)));
  const tourSvcIds = new Set(d.reservations.flatMap((x) => x.services.filter((s) => s.type === 'tour').map((s) => s.id)));
  assert.ok(d.ledger.every((e) => !(e.account.type === 'supplier' && tourSvcIds.has(e.serviceId))), 'tur tedarikçi borcu (maliyet) gizli');
  assert.ok(d.audit.every((a) => a.entity !== 'settings' && a.entity !== 'agency'));
  const st = await S.get('/api/admin/status');
  assert.equal(st.status, 403);
});

test('işlem yetkileri ve girdi temizleme', async () => {
  await assert.rejects(S.rpc('saveAgency', { title: 'Kendi acentem' }), /yalnızca yöneticidedir/);
  await assert.rejects(S.rpc('createUser', { fullName: 'X', username: 'xx1', password: 'Abcdef12', whatsapp: '+90 530 111 22 33' }), /yalnızca yönetici/);
  await assert.rejects(S.rpc('nonexistent'), /Bilinmeyen işlem/);
  const ayseRes = app.store.find('reservations', (r) => r.createdBy === staff('ayse').id && r.responsibleId === staff('ayse').id && !r.draft);
  const svc = ayseRes.services.find((s) => s.status !== 'cancelled');
  await assert.rejects(S.rpc('setServiceStatus', ayseRes.id, svc.id, 'completed'), /erişim yetkiniz yok/);
  await assert.rejects(S.rpc('generateVouchers', ayseRes.id, {}), /erişim yetkiniz yok/);
  // Yeni rezervasyon: başka personele atama yok sayılır, iptal durumu doğrudan yazılamaz
  const cust = (await S.get('/api/bootstrap')).data.data.customers[0];
  const date = addDays(todayISO(), 12);
  const base = { id: null, channel: 'B2C', customerId: cust.id, currency: 'EUR', responsibleId: staff('ayse').id, payer: 'customer', saleDate: todayISO(), services: [{ id: 'svc1', type: 'transfer', status: 'pending', direction: 'arrival', from: 'Antalya Havalimanı (AYT)', to: 'Lara Otel', date, pickupTime: '10:00', flightNo: 'TK1', flightTime: '09:30', pax: 2, vehicle: 'Vito', supplierId: app.store.find('suppliers', (s) => (s.types || []).includes('transfer')).id, cost: 30, costCurrency: 'EUR', sale: 60 }], attachments: [], handovers: [{ fake: true }] };
  const r = await S.rpc('saveReservation', base, { finalize: true });
  assert.equal(r.result.res.responsibleId, staff('ali').id, 'sorumlu satışçının kendisi');
  assert.deepEqual(app.store.get('reservations', r.result.res.id).handovers, [], 'istemciden gelen devir geçmişi yok sayılır');
  assert.ok(r.changes.some((c) => c[1] === 'reservations'));
  const bad = { ...app.store.get('reservations', r.result.res.id), baseRev: app.store.get('reservations', r.result.res.id).rev };
  bad.services = bad.services.map((s) => ({ ...s, status: 'cancelled' }));
  await assert.rejects(S.rpc('saveReservation', bad, {}), /İptal işlemini kullanın/);
  // Eşzamanlı düzenleme çakışması
  const stale = { ...app.store.get('reservations', r.result.res.id), baseRev: 0 };
  await assert.rejects(S.rpc('saveReservation', stale, {}), /başka bir kullanıcı tarafından güncellendi/);
});

test('başkası kayda dokununca sorumlu personele geri bildirim (maliyetsiz)', async () => {
  const mine = app.store.find('reservations', (x) => x.responsibleId === staff('ali').id && !x.draft && x.services.some((s) => s.status === 'pending' || s.status === 'confirmed'));
  const svc = mine.services.find((s) => s.status === 'pending' || s.status === 'confirmed');
  await A.rpc('setServiceStatus', mine.id, svc.id, svc.status === 'pending' ? 'confirmed' : 'completed');
  const n = app.store.find('notifications', (x) => x.kind === 'system' && x.toUserId === staff('ali').id && x.resId === mine.id && /hizmet durumu/.test(x.title));
  assert.ok(n, 'Ali\'ye bildirim oluştu');
  assert.match(n.message, /İşlemi yapan: Cem Yönetici/);
  assert.equal(n.toPhone, staff('ali').whatsapp);
  const own = await S.get('/api/bootstrap');
  assert.ok(own.data.data.notifications.some((x) => x.id === n.id), 'personel kendi bildirimini görür');
});

test('ek dosyalar: yetkili erişim, tür kontrolü', async () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
  let r = await S.raw('/api/files', pdf, { 'content-type': 'application/pdf', 'x-file-name': encodeURIComponent('pasaport tarama.pdf') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const att = r.data;
  r = await S.raw('/api/files', Buffer.from('not a pdf'), { 'content-type': 'application/pdf', 'x-file-name': 'x.pdf' });
  assert.equal(r.status, 415);
  r = await S.raw('/api/files', Buffer.from('MZ...'), { 'content-type': 'application/x-msdownload', 'x-file-name': 'x.exe' });
  assert.equal(r.status, 415);
  const mine = app.store.find('reservations', (x) => x.createdBy === staff('ali').id && !x.draft && x.services.every((s) => s.type !== 'tour'));
  const out = await S.rpc('saveReservation', { ...mine, baseRev: mine.rev, attachments: [att, { id: 'zz', name: 'sahte', fileId: 'Fyok' }] }, {});
  assert.equal(out.result.res.attachments.length, 1, 'yüklenmemiş dosya bağlanamaz');
  const ayse = await loginStaff('ayse', 'Satis2026');
  assert.equal((await ayse.get('/api/files/' + att.fileId)).status, 404, 'başka personel göremez');
  const ok = await A.get('/api/files/' + att.fileId);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/pdf');
  assert.match(ok.headers.get('content-security-policy'), /sandbox/);
});

test('WhatsApp: şablon gönderimi, teslim durumu, hata ve tekrar deneme', async () => {
  // Fiyat değişikliği uyarısı (yöneticiye sistem bildirimi) kuyrukta: gönder
  const before = mock.wa.length;
  await app.jobs.dispatch();
  const sent = mock.wa.slice(before);
  assert.ok(sent.length > 0, 'kuyruktaki bildirimler gönderildi');
  assert.equal(sent[0].auth, 'Bearer wa-token');
  assert.match(sent[0].url, /\/wa\/v[\d.]+\/123456\/messages$/);
  const sys = sent.find((m) => m.body.template.name === 'fts_sistem_bildirimi');
  assert.ok(sys, 'sistem bildirimi şablonu');
  assert.equal(sys.body.template.components[0].parameters.length, 3);
  assert.ok(sys.body.template.components[0].parameters.every((p) => !/[\n\t]/.test(p.text)), 'değişkenlerde satır sonu yok');
  const n = app.store.find('notifications', (x) => x.wa && x.wa.id === 'wamid.T' + (before + 1));
  assert.equal(n.status, 'sent');
  // Teslim durumu (webhook, imzalı)
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: n.wa.id, status: 'delivered', timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
  let r = await fetch(base + '/api/wa/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' }, body: payload });
  assert.equal(r.status, 401, 'imzasız webhook reddedilir');
  r = await fetch(base + '/api/wa/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig(payload) }, body: payload });
  assert.equal(r.status, 200);
  assert.equal(app.store.get('notifications', n.id).wa.status, 'delivered');
  r = await fetch(base + '/api/wa/webhook?hub.mode=subscribe&hub.verify_token=dogrula&hub.challenge=42');
  assert.equal(await r.text(), '42');
  // Personel hatırlatması (D-1): zamanı gelmiş say ve gönder
  const rem = app.store.find('notifications', (x) => x.kind === 'reminder' && x.audience === 'staff' && x.status === 'planned');
  await app.runner.run('test', (st) => st.put('notifications', { ...rem, dueAt: nowISO() }));
  await app.jobs.dispatch();
  const staffMsg = mock.wa.find((m) => m.body.template.name === 'fts_hizmet_hatirlatma');
  assert.ok(staffMsg, 'personel hatırlatma şablonu');
  assert.equal(staffMsg.body.template.components[0].parameters.length, 7);
  assert.ok(staffMsg.body.template.components[0].parameters[6].text.startsWith('http://crm.test/'), 'kayda erişim bağlantısı panel adresiyle');
  assert.equal(app.store.get('notifications', rem.id).status, 'sent');
  // Kalıcı hata: başarısız sayılır, panelden tekrar denenir; aynı bildirim iki kez gitmez
  const rem2 = app.store.find('notifications', (x) => x.kind === 'reminder' && x.status === 'planned');
  mock.waFail.set(rem2.toPhone.replace(/\D/g, ''), { status: 400, code: 131026, message: 'Message undeliverable' });
  await app.runner.run('test', (st) => st.put('notifications', { ...rem2, dueAt: nowISO() }));
  await app.jobs.dispatch();
  let x = app.store.get('notifications', rem2.id);
  assert.equal(x.status, 'failed');
  assert.match(x.attempts[x.attempts.length - 1].note, /131026/);
  mock.waFail.clear();
  await A.rpc('retryNotification', rem2.id);
  await app.jobs.dispatch();
  x = app.store.get('notifications', rem2.id);
  assert.equal(x.status, 'sent');
  const count = mock.wa.length;
  await app.jobs.dispatch();
  assert.equal(mock.wa.length, count, 'gönderilmiş bildirim tekrar gönderilmez');
  await assert.rejects(A.rpc('retryNotification', rem2.id), /zaten gönderildi/);
  // Geçici hata (HTTP 500): otomatik yeniden deneme planlanır
  const rem3 = app.store.find('notifications', (y) => y.kind === 'reminder' && y.status === 'planned');
  if (rem3) {
    mock.waFail.set(rem3.toPhone.replace(/\D/g, ''), { status: 500, message: 'Internal' });
    await app.runner.run('test', (st) => st.put('notifications', { ...rem3, dueAt: nowISO() }));
    await app.jobs.dispatch();
    x = app.store.get('notifications', rem3.id);
    assert.equal(x.status, 'planned');
    assert.ok(x.nextAttemptAt > nowISO() && x.autoTries === 1);
    mock.waFail.clear();
  }
});

test('hesap kapatma: oturum düşer, bekleyen bildirimler iptal, açık rezervasyonlar devredilir', async () => {
  const ali = staff('ali');
  const open = app.store.filter('reservations', (r) => r.responsibleId === ali.id && !r.draft).length;
  await A.rpc('setUserActive', ali.id, false, { transferTo: staff('ayse').id });
  assert.equal((await S.get('/api/me')).status, 401, 'kapatılan hesabın oturumu düşer');
  assert.ok(app.store.filter('notifications', (n) => n.toUserId === ali.id && n.status === 'planned').length === 0);
  assert.ok(open > 0);
  const moved = app.store.filter('reservations', (r) => r.createdBy === ali.id && r.responsibleId === staff('ayse').id);
  assert.ok(moved.length > 0, 'açık rezervasyonlar devredildi, oluşturan Ali kaldı');
  const c = client(base);
  const r = await c.post('/api/auth/login', { username: 'ali', password: 'Satis2026', mode: 'link', linkId: ali.linkId });
  assert.match(r.data.error.message, /kapatılmış/);
  await A.rpc('setUserActive', ali.id, true);
  S = await loginStaff('ali', 'Satis2026');
});

test('TCMB: günlük kur, geçmiş tamamlama, bağlantı hatası ayrımı', async () => {
  const d1 = addDays(todayISO(), -1), d2 = addDays(todayISO(), -2), d3 = addDays(todayISO(), -3);
  mock.today = tcmbXml(d1, 41.7);
  const weekday = (d) => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6; };
  const arc = (d) => `/kurlar/${d.slice(0, 4)}${d.slice(5, 7)}/${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(0, 4)}.xml`;
  if (weekday(d2)) mock.archive.set(arc(d2), tcmbXml(d2, 41.6));
  let r = await app.jobs.syncTcmb();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(app.store.get('fxRates', 'USD_' + d1), 'bugün yayımlanan kur eklendi');
  assert.equal(app.store.get('fxRates', 'USD_' + d1).source, 'TCMB');
  if (weekday(d2)) assert.ok(app.store.get('fxRates', 'USD_' + d2), 'eksik gün arşivden tamamlandı');
  if (weekday(d3)) assert.ok(r.notPublished.includes(d3) || app.store.get('fxRates', 'USD_' + d3), 'yayımlanmamış gün hata sayılmaz');
  const rate = app.store.get('fxRates', 'USD_' + d1).ForexBuying;
  mock.today = tcmbXml(d1, 99.9);
  await app.jobs.syncTcmb();
  assert.equal(app.store.get('fxRates', 'USD_' + d1).ForexBuying, rate, 'kayıtlı kur değişmez');
  mock.tcmbDown = true;
  r = await app.jobs.syncTcmb();
  assert.equal(r.ok, false);
  const ev = app.store.all('fxEvents').sort((a, b) => (a.ts < b.ts ? 1 : -1))[0];
  assert.equal(ev.type, 'connection-error');
  assert.ok(app.store.find('notifications', (n) => n.kind === 'system' && /TCMB/.test(n.title)), 'yöneticiye bildirim');
  mock.tcmbDown = false;
  const fx = await A.rpc('fetchTcmb');
  assert.equal(fx.result.ok, true);
});

test('AI hızlı giriş: anahtar sunucuda, yalnızca taslak', async () => {
  const resBefore = app.store.count('reservations');
  const r = await S.post('/api/ai/parse', { text: SARAH });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = r.data.draft.services[0];
  assert.equal(t.type, 'transfer');
  assert.equal(t.flightNo, 'VF3422');
  assert.equal(t.flightTime, '11:20');
  assert.equal(t.pickupTime, null, 'varış saati alınış saati sayılmaz');
  assert.equal(mock.ai[0].key, 'sk-test');
  assert.equal(mock.ai[0].version, '2023-06-01');
  assert.equal(app.store.count('reservations'), resBefore, 'AI kayıt oluşturmaz');
});

test('iki aşamalı doğrulama: kurulum, giriş, tekrar kullanım engeli, yedek kod', async () => {
  let r = await A.post('/api/auth/2fa/setup');
  const secret = r.data.secret;
  assert.match(r.data.uri, /^otpauth:\/\/totp\//);
  r = await A.post('/api/auth/2fa/enable', { code: '000000' });
  assert.equal(r.status, 400);
  r = await A.post('/api/auth/2fa/enable', { code: await totpCode(secret) });
  assert.equal(r.status, 200);
  const codes = r.data.backupCodes;
  assert.equal(codes.length, 8);
  const c = client(base);
  r = await c.post('/api/auth/login', { username: 'yonetici', password: 'Yonetici2026', mode: 'admin' });
  assert.equal(r.data.needs2fa, true);
  assert.equal((await c.get('/api/bootstrap')).status, 401, 'kod girilmeden oturum açılmaz');
  r = await c.post('/api/auth/2fa', { code: '123456' });
  assert.equal(r.status, 400);
  // Aynı zaman adımındaki kod (etkinleştirmede kullanılan) tekrar kullanılamaz; yedek kod bir kez geçer
  r = await c.post('/api/auth/2fa', { code: codes[0] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await c.get('/api/bootstrap')).status, 200);
  const c2 = client(base);
  await c2.post('/api/auth/login', { username: 'yonetici', password: 'Yonetici2026', mode: 'admin' });
  r = await c2.post('/api/auth/2fa', { code: codes[0] });
  assert.equal(r.status, 400, 'yedek kod ikinci kez geçmez');
  r = await c2.post('/api/auth/2fa', { code: await totpCode(secret, Date.now() + 30000) });
  assert.equal(r.status, 200, 'yeni zaman adımındaki kod geçer');
});

test('zorunlu yönetici 2FA ve oturum yönetimi', async () => {
  const u = await A.rpc('createUser', { fullName: 'İkinci Yönetici', username: 'yonetici2', password: 'Yonetici2026', role: 'admin', whatsapp: '+90 532 000 00 09' });
  app.cfg.requireAdmin2fa = true;
  const c = client(base);
  await c.post('/api/auth/login', { username: 'yonetici2', password: 'Yonetici2026', mode: 'admin' });
  let r = await c.get('/api/me');
  assert.equal(r.status, 200);
  assert.equal(r.data.caps.needs2faSetup, true);
  r = await c.get('/api/bootstrap');
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, '2fa_setup_required');
  app.cfg.requireAdmin2fa = false;
  r = await A.get('/api/admin/sessions?userId=' + u.result.id);
  assert.ok(r.data.sessions.length >= 1);
  await A.post('/api/admin/sessions/revoke', { userId: u.result.id });
  assert.equal((await c.get('/api/me')).status, 401, 'yönetici oturumu kapattı');
});

test('yedek, geri yükleme testi ve geri yükleme', async () => {
  let r = await A.post('/api/admin/backups');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const name = r.data.backup.name;
  assert.ok(fs.existsSync(path.join(tmp, 'backups', name)));
  r = await A.post('/api/admin/backups/drill');
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.ok(r.data.docs > 100);
  const ag = await A.rpc('saveAgency', { title: 'Geri Yükleme Testi Acentesi', country: 'Türkiye', city: 'Antalya' });
  assert.ok(app.store.get('agencies', ag.result.id));
  r = await A.post('/api/admin/backups/restore', { name, password: 'yanlis', confirm: 'GERİ YÜKLE' });
  assert.equal(r.status, 400, 'şifre onayı gerekir');
  r = await A.post('/api/admin/backups/restore', { name, password: 'Yonetici2026', confirm: 'GERİ YÜKLE' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(app.store.get('agencies', ag.result.id), null, 'yedek sonrası eklenen kayıt geri alındı');
  const { rows } = await app.db.query("SELECT count(*)::int AS n FROM docs WHERE coll = 'agencies'");
  assert.equal(rows[0].n, app.store.count('agencies'), 'veritabanı ile bellek aynı');
  assert.ok(app.backups.list().some((m) => m.kind === 'pre-restore'), 'geri yükleme öncesi güvenlik yedeği alındı');
  const dl = await A.get('/api/admin/backups/' + name);
  assert.equal(dl.status, 200);
  assert.equal(dl.data[0], 0x1f);
});

test('dışa aktarma, kabul testleri, kaynak denetimi, bakım komutu', async () => {
  let r = await A.get('/api/admin/export.xlsx');
  assert.equal(r.status, 200);
  assert.equal(r.data.subarray(0, 2).toString(), 'PK');
  r = await A.post('/api/admin/acceptance');
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
  assert.equal(r.data.results.length, 11);
  assert.ok(r.data.results.every((x) => x.pass), r.data.results.filter((x) => !x.pass).map((x) => x.title).join(', '));
  const evil = await fetch(base + '/api/rpc/saveAgency', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://kotu.example', cookie: A.cookie }, body: JSON.stringify({ args: [{ title: 'x' }] }) });
  assert.equal(evil.status, 403, 'başka kaynaktan istek reddedilir');
  const form = await fetch(base + '/api/rpc/saveAgency', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: A.cookie }, body: 'args=1' });
  assert.equal(form.status, 415, 'form gönderimi kabul edilmez');
  // Sunucu çalışırken bakım komutuyla şifre sıfırlama (NOTIFY ile anında geçerli)
  const outp = execFileSync('node', ['server/cli.js', 'reset-password', 'zeynep', 'YeniSifre2026'], { env: { ...process.env, DATABASE_URL: dbUrl, DATA_DIR: tmp, PASSWORD_ITERATIONS: '600000' } }).toString();
  assert.match(outp, /şifresi sıfırlandı/);
  await new Promise((res) => setTimeout(res, 400));
  const z = client(base);
  r = await z.post('/api/auth/login', { username: 'zeynep', password: 'YeniSifre2026', mode: 'link', linkId: staff('zeynep').linkId });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const h = await A.get('/');
  assert.match(h.headers.get('content-security-policy') || '', /default-src 'self'/);
});
