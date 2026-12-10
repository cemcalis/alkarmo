// Tarayıcı uçtan uca testi (sunucu sürümü). Çalışan bir sunucuya karşı: BASE_URL=http://localhost:3000 SETUP_TOKEN=... node test/e2e.mjs
// Gerekli: npx playwright install chromium
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { totpCode } from '../src/engine/ops.js';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.error('Playwright bulunamadı: npm i -D playwright && npx playwright install chromium'); process.exit(2); }

const BASE = process.env.BASE_URL || 'http://localhost:3311';
const TOKEN = process.env.SETUP_TOKEN || 'kurulum123';
const SHOTS = process.env.SHOTS || 'shots/server';
fs.mkdirSync(SHOTS, { recursive: true });
const errors = [];
const checks = [];
const ok = (label, cond, extra = '') => { checks.push({ label, pass: !!cond }); console.log(`${cond ? 'GEÇTİ' : 'KALDI'}  ${label}${extra ? ' · ' + extra : ''}`); };

const browser = await chromium.launch();
async function ctx(viewport = { width: 1360, height: 900 }) {
  const c = await browser.newContext({ viewport, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', acceptDownloads: true });
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/401|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  return { c, p };
}
const go = async (p, h, wait = 450) => { await p.evaluate((x) => { location.hash = x; }, h); await p.waitForTimeout(wait); };

// ---- 1. Kurulum (örnek verilerle)
const A = await ctx();
await A.p.goto(BASE + '/');
await A.p.waitForSelector('text=İlk yönetici hesabı', { timeout: 20000 });
await A.p.screenshot({ path: `${SHOTS}/01-setup.png` });
await A.p.fill('label:has-text("Kurulum anahtarı") + input', TOKEN);
await A.p.fill('label:has-text("Ad soyad") + input', 'Cem Yönetici');
await A.p.locator('label:has-text("Şifre") + input').first().fill('Yonetici2026');
await A.p.locator('label:has-text("Şifre (tekrar)") + input').fill('Yonetici2026');
await A.p.locator('label:has-text("WhatsApp numarası") + input').fill('+90 532 000 00 01');
const demo = A.p.locator('text=Örnek verilerle başla');
if (await demo.count()) await demo.click();
await A.p.click('button:has-text("Kurulumu tamamla")');
// Üretim varsayılanı: yönetici için iki aşamalı doğrulama zorunlu → kurulumdan hemen sonra istenir
let secret = null;
await A.p.locator('text=Örnek veriler yüklendi').or(A.p.locator('button:has-text("Kurulumu başlat")')).first().waitFor({ timeout: 60000 });
if (await A.p.locator('button:has-text("Kurulumu başlat")').count()) {
  await A.p.screenshot({ path: `${SHOTS}/02a-2fa-required.png` });
  await A.p.click('button:has-text("Kurulumu başlat")');
  await A.p.waitForSelector('.codebox');
  secret = (await A.p.locator('.codebox').first().innerText()).replace(/\s/g, '');
  await A.p.locator('label:has-text("6 haneli kod") + input').fill(await totpCode(secret));
  await A.p.click('button:has-text("Doğrula ve aç")');
  await A.p.waitForSelector('text=Kodları sakladım', { timeout: 15000 });
  await A.p.screenshot({ path: `${SHOTS}/02b-2fa-codes.png` });
  await A.p.click('button:has-text("Kodları sakladım")');
  await A.p.waitForSelector('text=Örnek veriler yüklendi', { timeout: 30000 });
  ok('Zorunlu yönetici 2FA kurulumu', true);
}
ok('Kurulum ve örnek veriler', true);
await A.p.screenshot({ path: `${SHOTS}/02-demo.png` });
await A.p.click('button:has-text("Panele geç")');
await A.p.waitForTimeout(500);
await A.p.screenshot({ path: `${SHOTS}/03-dashboard.png`, fullPage: true });

// ---- 2. Tüm ekranlar
const routes = ['operasyon', 'rezervasyonlar', 'yeni-rezervasyon', 'musteriler', 'acenteler', 'konsiyerjler', 'tedarikciler', 'turlar', 'belgeler', 'cari', 'tahsilat-odeme', 'kasa-banka', 'giderler', 'kurlar', 'raporlar', 'bildirimler', 'kullanicilar', 'islem-gecmisi', 'ayarlar', 'kabul-testleri', 'hesabim'];
for (const r of routes) { await go(A.p, r, 500); await A.p.screenshot({ path: `${SHOTS}/r-${r}.png`, fullPage: true }); }
ok('Tüm ekranlar hatasız açıldı', errors.length === 0, errors.slice(0, 3).join(' | '));

// ---- 3. Rezervasyon detayları ve belge indirme
const ids = await A.p.evaluate(async () => { const r = await fetch('/api/bootstrap').then((x) => x.json()); return r.data.reservations.map((x) => [x.no, x.id]); });
const R = (n) => ids.find(([no]) => no.endsWith(n))[1];
await go(A.p, 'rez-' + R('00001'));
await A.p.locator('.tab', { hasText: 'Finans' }).first().click();
await A.p.waitForTimeout(250);
await A.p.screenshot({ path: `${SHOTS}/res-00001-fin.png`, fullPage: true });
await A.p.locator('.tab', { hasText: 'İşlem geçmişi' }).first().click();
await A.p.waitForTimeout(500);
ok('Rezervasyon işlem geçmişi sunucudan geldi', (await A.p.locator('.audit-row, .audit-item, .timeline li, .audit li').count()) > 0 || (await A.p.locator('text=Oluşturdu').count()) > 0);
await go(A.p, 'belgeler');
await A.p.locator('.tbl tbody tr').first().click();
await A.p.waitForSelector('button:has-text("PDF indir")');
await A.p.waitForTimeout(900);
const [dl] = await Promise.all([A.p.waitForEvent('download', { timeout: 15000 }), A.p.click('button:has-text("PDF indir")')]);
const pdfPath = `${SHOTS}/voucher.pdf`;
await dl.saveAs(pdfPath);
ok('Voucher PDF indirildi', fs.readFileSync(pdfPath).subarray(0, 5).toString() === '%PDF-', dl.suggestedFilename());
await A.p.screenshot({ path: `${SHOTS}/doc.png` });
await A.p.keyboard.press('Escape');

// ---- 4. Yedek, geri yükleme testi, kabul testleri
await go(A.p, 'ayarlar', 900);
await A.p.click('button:has-text("Şimdi yedek al")');
await A.p.waitForSelector('text=Yedek alındı', { timeout: 30000 });
await A.p.click('button:has-text("Geri yükleme testini çalıştır")');
await A.p.waitForSelector('text=Geri yükleme testi başarılı', { timeout: 60000 });
ok('Geri yükleme testi (geçici PostgreSQL şeması)', true);
await A.p.screenshot({ path: `${SHOTS}/settings-backup.png`, fullPage: true });
await go(A.p, 'kabul-testleri');
await A.p.click('button:has-text("Sunucuda çalıştır")');
await A.p.waitForSelector('text=senaryo geçti', { timeout: 120000 });
const accText = await A.p.locator('.notice-ok, .notice-bad').first().innerText();
ok('Kabul testleri sunucuda', /11\/11 senaryo geçti/.test(accText), accText.split('\n')[0]);
await A.p.screenshot({ path: `${SHOTS}/acceptance.png`, fullPage: true });

// ---- 5. Personel bağlantısıyla giriş (satış): yetki ve gizleme
const users = await A.p.evaluate(async () => (await fetch('/api/bootstrap').then((x) => x.json())).data.users);
const ali = users.find((u) => u.username === 'ali');
const S = await ctx();
await S.p.goto(`${BASE}/p/${ali.linkId}`);
await S.p.waitForSelector('text=Personel girişi', { timeout: 15000 });
await S.p.locator('label:has-text("Kullanıcı adı") + input').fill('ali');
await S.p.waitForTimeout(2500);
ok('Oturumsuz giriş ekranı kendiliğinden yenilenmez', await S.p.locator('label:has-text("Kullanıcı adı") + input').inputValue() === 'ali');
ok('Kısa personel bağlantısı yönlendirmesi', S.p.url().includes('#p-' + ali.linkId));
await S.p.locator('label:has-text("Kullanıcı adı") + input').fill('ali');
await S.p.locator('label:has-text("Şifre") + input').fill('Satis2026');
await S.p.click('button:has-text("Giriş yap")');
await S.p.waitForSelector('.side-nav', { timeout: 20000 });
await S.p.waitForTimeout(600);
await S.p.screenshot({ path: `${SHOTS}/staff-dashboard.png` });
const staffData = await S.p.evaluate(async () => (await fetch('/api/bootstrap').then((x) => x.json())).data);
ok('Satış personeli yalnızca kendi rezervasyonlarını alır', staffData.reservations.every((r) => r.createdBy === staffData.users.find((u) => u.username === 'ali').id || r.responsibleId === staffData.users.find((u) => u.username === 'ali').id));
ok('Tur alış maliyeti tarayıcıya hiç gelmez', staffData.reservations.flatMap((r) => r.services).filter((s) => s.type === 'tour').every((s) => !('cost' in s)) && staffData.tariffs.every((t) => Object.values(t.months || {}).every((m) => !m.buy || m.buy.adult == null)));
const tourRes = staffData.reservations.find((r) => r.services.some((s) => s.type === 'tour'));
if (tourRes) {
  await go(S.p, 'rez-' + tourRes.id, 700);
  await S.p.screenshot({ path: `${SHOTS}/staff-tour.png`, fullPage: true });
}
const adminTry = await S.p.evaluate(async () => (await fetch('/api/admin/status')).status);
ok('Personel yönetici uçlarına erişemez', adminTry === 403);
const agencyTry = await S.p.evaluate(async () => { const r = await fetch('/api/rpc/saveAgency', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [{ title: 'Kendi acentem' }] }) }); return [r.status, (await r.json()).error.message]; });
ok('Satışçı yeni acente yazamaz', agencyTry[0] === 400, agencyTry[1]);

// ---- 6. Canlı güncelleme: personelin değişikliği yöneticinin ekranına yenilemeden düşer
const live = staffData.reservations.find((r) => !r.draft && r.services.some((s) => s.status === 'confirmed' && s.type !== 'tour'));
if (live) {
  await go(A.p, 'rez-' + live.id, 800);
  const svc = live.services.find((s) => s.status === 'confirmed' && s.type !== 'tour');
  await S.p.evaluate(async ([rid, sid]) => fetch('/api/rpc/setServiceStatus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [rid, sid, 'completed'] }) }), [live.id, svc.id]);
  await A.p.waitForTimeout(1500);
  const vals = await A.p.locator('select[aria-label="Hizmet durumu"]').evaluateAll((els) => els.map((e) => e.value));
  ok('Canlı güncelleme (SSE)', vals.includes('completed'), vals.join(','));
}

// ---- 7. Hesap kapatma: personelin oturumu anında düşer
await A.p.evaluate(async (id) => fetch('/api/rpc/setUserActive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [id, false, { transferTo: null }] }) }), ali.id);
await S.p.waitForTimeout(2500);
const meAfter = await S.p.evaluate(async () => (await fetch('/api/me')).status);
ok('Kapatılan hesabın oturumu düşer', meAfter === 401);
await A.p.evaluate(async (id) => fetch('/api/rpc/setUserActive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args: [id, true] }) }), ali.id);

// ---- 8. Mobil görünüm
const M = await ctx({ width: 390, height: 844 });
await M.p.goto(`${BASE}/yonetici`);
await M.p.waitForSelector('text=Yönetici girişi', { timeout: 15000 });
await M.p.locator('label:has-text("Kullanıcı adı") + input').fill('yonetici');
await M.p.locator('label:has-text("Şifre") + input').fill('Yonetici2026');
await M.p.click('button:has-text("Giriş yap")');
if (secret) {
  await M.p.waitForSelector('text=İki aşamalı doğrulama', { timeout: 15000 });
  await M.p.locator('input[autocomplete="one-time-code"]').fill(await totpCode(secret, Date.now() + 30000));
  await M.p.click('button:has-text("Doğrula ve giriş yap")');
  ok('Yönetici 2FA ile giriş', true);
}
await M.p.waitForSelector('.content', { timeout: 20000 });
await M.p.waitForTimeout(600);
await M.p.screenshot({ path: `${SHOTS}/m-dashboard.png` });
await go(M.p, 'rez-' + R('00003'), 700);
await M.p.screenshot({ path: `${SHOTS}/m-res.png`, fullPage: true });
await go(M.p, 'yeni-rezervasyon', 600);
await M.p.screenshot({ path: `${SHOTS}/m-new.png` });

// ---- 9. Çıkış
await A.p.click('button[aria-label="Çıkış yap"]');
await A.p.waitForSelector('text=Yönetici girişi', { timeout: 15000 });
ok('Çıkış', true);

await browser.close();
const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} kontrol geçti · sayfa hatası: ${errors.length}`);
for (const e of errors.slice(0, 20)) console.log('  ' + e);
process.exit(failed.length || errors.length ? 1 : 0);
