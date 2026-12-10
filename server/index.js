// Sunucu giriş noktası: node server/index.js
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { log } from './log.js';

const cfg = loadConfig();
if (!cfg.publicUrl) log.warn('PUBLIC_URL tanımlı değil: personel bağlantıları ve WhatsApp mesajlarındaki adres için alan adınızı yazın (ör. https://crm.ftstravel.com).');

let app;
try {
  app = await createApp(cfg);
} catch (e) {
  log.error('Sunucu başlatılamadı', { err: e });
  process.exit(1);
}
const addr = await app.listen();
log.info('FTS Travel CRM çalışıyor', { port: addr.port, publicUrl: cfg.publicUrl || null, whatsapp: app.wa.provider, ai: app.ai.ready, version: cfg.version });
if (app.store.count('users') === 0) {
  const hint = app.auth.setupTokenHint();
  log.warn(hint
    ? `İlk kurulum bekleniyor. Tarayıcıda paneli açın ve kurulum anahtarını girin: ${hint}`
    : 'İlk kurulum bekleniyor. Kurulum anahtarı SETUP_TOKEN ortam değişkenindeki değerdir.');
}
if (cfg.jobs) app.jobs.start();

let closing = false;
async function shutdown(sig) {
  if (closing) return;
  closing = true;
  log.info('Kapatılıyor', { signal: sig });
  const t = setTimeout(() => process.exit(1), 15000);
  try { await app.close(); } catch (e) { log.error('Kapatma hatası', { err: e }); }
  clearTimeout(t);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log.error('Yakalanmamış hata', { err: e }));
