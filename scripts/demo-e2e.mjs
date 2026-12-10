import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import http from 'http';
import fs from 'fs';
import path from 'path';
const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]); fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(d); }); }).listen(8766);
const browser = await chromium.launch();
const errors = [];
async function mk(viewport) {
  const ctx = await browser.newContext({ viewport, locale: 'tr-TR', timezoneId: 'Europe/Istanbul' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts|ERR_FAILED/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message + '\n' + (e.stack || '').split('\n').slice(0, 4).join('\n')));
  await page.route('**/fonts.googleapis.com/**', (r) => r.abort());
  await page.route('**/fonts.gstatic.com/**', (r) => r.abort());
  await page.route('**/cdnjs.cloudflare.com/**', (r) => r.abort());
  return { ctx, page };
}
async function setup(page) {
  await page.goto('http://localhost:8766/');
  await page.waitForSelector('text=İlk yönetici hesabı', { timeout: 15000 });
  await page.fill('label:has-text("Ad soyad") + input', 'Cem Yönetici');
  await page.locator('label:has-text("Şifre") + input').first().fill('Yonetici2026');
  await page.locator('label:has-text("Şifre (tekrar)") + input').fill('Yonetici2026');
  await page.locator('label:has-text("WhatsApp numarası") + input').fill('+90 532 000 00 01');
  await page.click('button:has-text("Kurulumu tamamla")');
  await page.waitForSelector('text=Örnek veriler yüklendi', { timeout: 60000 });
  await page.click('button:has-text("Panele geç")');
  await page.waitForTimeout(300);
}
const go = async (page, h, wait = 350) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(wait); };

// --- masaüstü
{
  const { page } = await mk({ width: 1360, height: 900 });
  await setup(page);
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem('fts-crm-v1:reservations')).map((r) => [r.no, r.id]));
  const r3 = ids.find(([n]) => n.endsWith('00003'))[1];
  await go(page, 'rez-' + r3);
  await page.screenshot({ path: 'shots/x-r3.png' });
  // belge görüntüleyici
  await go(page, 'belgeler');
  await page.locator('.tbl tbody tr').first().click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: 'shots/x-doc.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  // kabul testleri
  await go(page, 'kabul-testleri');
  await page.click('button:has-text("Tüm testleri çalıştır")');
  const t0 = Date.now();
  await page.waitForSelector('text=senaryo geçti', { timeout: 180000 });
  console.log('test süresi ms', Date.now() - t0);
  await page.waitForTimeout(300);
  const summary = await page.evaluate(() => Array.from(document.querySelectorAll('.test-head')).map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 120)));
  console.log('tests:\n' + summary.join('\n'));
  await page.screenshot({ path: 'shots/x-tests.png', fullPage: true });
  // personel bağlantısıyla giriş (satış)
  const ali = await page.evaluate(() => JSON.parse(localStorage.getItem('fts-crm-v1:users')).find((u) => u.username === 'ali'));
  await page.locator('button[aria-label="Çıkış yap"]').click();
  await page.waitForTimeout(300);
  await go(page, 'p-' + ali.linkId, 500);
  await page.screenshot({ path: 'shots/x-staff-login.png' });
  await page.locator('label:has-text("Kullanıcı adı") + input').fill('ali');
  await page.locator('label:has-text("Şifre") + input').first().fill('Satis2026');
  await page.locator('button:has-text("Giriş yap")').click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: 'shots/x-staff-dash.png' });
  // satış personeli için tur rezervasyonu detayı (alış gizli olmalı)
  const r4 = ids.find(([n]) => n.endsWith('00004'))[1];
  await go(page, 'rez-' + r4, 500);
  await page.screenshot({ path: 'shots/x-staff-r4.png', fullPage: true });
  // yönetici paneline personel girişi denemesi
  await page.locator('button[aria-label="Çıkış yap"]').click();
  await page.waitForTimeout(300);
  await go(page, 'yonetici', 400);
  await page.locator('label:has-text("Kullanıcı adı") + input').fill('ali');
  await page.locator('label:has-text("Şifre") + input').first().fill('Satis2026');
  await page.locator('button:has-text("Giriş yap")').click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'shots/x-admin-deny.png' });
}
// --- mobil
{
  const { page } = await mk({ width: 390, height: 844 });
  await setup(page);
  await page.screenshot({ path: 'shots/m-dash.png', fullPage: false });
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem('fts-crm-v1:reservations')).map((r) => [r.no, r.id]));
  await go(page, 'rez-' + ids.find(([n]) => n.endsWith('00001'))[1]);
  await page.screenshot({ path: 'shots/m-r1.png', fullPage: true });
  await go(page, 'rezervasyonlar');
  await page.screenshot({ path: 'shots/m-list.png' });
  await go(page, 'yeni-rezervasyon');
  await page.screenshot({ path: 'shots/m-new.png' });
  await page.locator('button[aria-label="Menüyü aç"], .mobile-bar button').first().click().catch(() => {});
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'shots/m-menu.png' });
}
console.log('errors:', errors.length);
for (const e of errors.slice(0, 30)) console.log(e);
await browser.close();
srv.close();
