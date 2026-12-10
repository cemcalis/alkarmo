// Kalıcı, yalnızca bu bilgisayardan erişilen PostgreSQL ve CRM.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const dir = path.resolve(process.env.LOCAL_DATA_DIR || 'data/local');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const credentialsFile = path.join(dir, 'credentials.json');
if (!fs.existsSync(credentialsFile)) fs.writeFileSync(credentialsFile, JSON.stringify({
  password: crypto.randomBytes(24).toString('hex'),
  setupToken: crypto.randomBytes(18).toString('hex'),
}, null, 2), { mode: 0o600 });
const credentials = JSON.parse(fs.readFileSync(credentialsFile, 'utf8'));
const port = Number(process.env.PORT || 3000);
const dbPort = Number(process.env.LOCAL_DB_PORT || 54329);
const databaseUrl = `postgres://postgres:${credentials.password}@127.0.0.1:${dbPort}/fts`;
const pg = new EmbeddedPostgres({ databaseDir: path.join(dir, 'postgres'),
  user: 'postgres', password: credentials.password, port: dbPort, persistent: true,
  authMethod: 'scram-sha-256', autoRehydrateSymlinks: true,
  postgresFlags: ['-h', '127.0.0.1', '-k', dir], onLog: () => {}, onError: () => {},
});
let app;
let closing;
const stopDatabase = pg.stop.bind(pg);
function close() {
  return closing ||= (async () => {
    try { if (app) await app.close(); }
    finally { await stopDatabase(); }
  })();
}
// embedded-postgres'ın çıkış kancası da önce CRM işlemlerinin bitmesini bekler.
pg.stop = close;
try {
  if (!fs.existsSync(path.join(dir, 'postgres', 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  const client = pg.getPgClient();
  await client.connect();
  try {
    if (!(await client.query("SELECT 1 FROM pg_database WHERE datname = 'fts'")).rowCount) await client.query('CREATE DATABASE fts');
  } finally { await client.end(); }
  if (process.argv.includes('--database-only')) {
    console.log(`Yerel PostgreSQL hazır: 127.0.0.1:${dbPort}`);
  } else {
    if (!fs.existsSync('dist-server/index.html')) throw new Error('Önce npm run build çalıştırın.');
    const cfg = loadConfig({ HOST: '127.0.0.1', PORT: String(port),
      PUBLIC_URL: `http://localhost:${port}`, DATABASE_URL: databaseUrl,
      DATA_DIR: dir, SETUP_TOKEN: credentials.setupToken,
      COOKIE_SECURE: '0', TRUST_PROXY: '0', ALLOW_DEMO: '1',
      REQUIRE_ADMIN_2FA: process.env.REQUIRE_ADMIN_2FA || '0',
    });
    const quick = process.env.LOCAL_QUICK_ACCESS !== '0' && !cfg.requireAdmin2fa;
    if (quick && !credentials.localAdminPassword) {
      credentials.localAdminPassword = crypto.randomBytes(24).toString('hex');
      fs.writeFileSync(credentialsFile, JSON.stringify(credentials, null, 2), { mode: 0o600 });
    }
    cfg.localQuickAccess = quick;
    cfg.localAdminPassword = credentials.localAdminPassword;
    app = await createApp(cfg);
    if (quick && !app.store.count('users')) {
      const headers = new Map();
      await app.auth.setup({ headers: {} }, { getHeader: k => headers.get(k), setHeader: (k, v) => headers.set(k, v) }, {
        setupToken: credentials.setupToken, username: 'yerel', fullName: 'FTS Yönetici',
        password: credentials.localAdminPassword, password2: credentials.localAdminPassword,
        whatsapp: '+90 532 000 00 01', brand: 'FTS Travel', demo: true,
      }, '127.0.0.1');
    }
    cfg.localQuickAccess = quick && !!app.store.find('users', u => u.username === 'yerel' && u.active !== false);
    await app.listen();
    if (cfg.jobs) app.jobs.start();
    console.log(`\nFTS Travel CRM: http://localhost:${port}\nVeriler: ${dir}`);
    if (!app.store.count('users')) console.log(`İlk kurulum anahtarı: ${credentials.setupToken}`);
  }
} catch (error) {
  console.error('Yerel başlatma başarısız:', error.message);
  await close();
  process.exitCode = 1;
}
