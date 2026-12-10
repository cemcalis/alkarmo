// Ortam değişkenlerinden sunucu ayarları. Gizli anahtarlar yalnızca burada, veritabanına yazılmaz.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const bool = (v, d = false) => (v == null || v === '' ? d : /^(1|true|yes|on|evet)$/i.test(String(v).trim()));
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

export function loadConfig(over = {}) {
  const e = { ...env, ...over };
  const publicUrl = trimUrl(e.PUBLIC_URL);
  const waToken = e.WHATSAPP_TOKEN || '';
  const cfg = {
    env: e.NODE_ENV || 'production',
    version: e.APP_VERSION || '1.0.0',
    port: int(e.PORT, 3000),
    host: e.HOST || '0.0.0.0',
    publicUrl,
    databaseUrl: e.DATABASE_URL || 'postgres://fts:fts@localhost:5432/fts',
    dataDir: path.resolve(e.DATA_DIR || path.join(here, '..', 'data')),
    staticDir: path.resolve(e.STATIC_DIR || path.join(here, '..', 'dist-server')),
    trustProxy: bool(e.TRUST_PROXY, true),
    cookieSecure: e.COOKIE_SECURE != null && e.COOKIE_SECURE !== '' ? bool(e.COOKIE_SECURE) : publicUrl.startsWith('https://'),
    sessionIdleHours: int(e.SESSION_IDLE_HOURS, 12),
    sessionMaxDays: int(e.SESSION_MAX_DAYS, 7),
    setupToken: e.SETUP_TOKEN || '',
    allowDemo: bool(e.ALLOW_DEMO, false),
    requireAdmin2fa: bool(e.REQUIRE_ADMIN_2FA, true),
    passwordIterations: int(e.PASSWORD_ITERATIONS, 600000),
    maxUploadMb: int(e.MAX_UPLOAD_MB, 15),
    jobs: bool(e.JOBS_ENABLED, true),
    logLevel: e.LOG_LEVEL || 'info',
    whatsapp: {
      provider: (e.WHATSAPP_PROVIDER || (waToken ? 'meta' : e.WHATSAPP_GATEWAY_URL ? 'gateway' : 'manual')).toLowerCase(),
      token: waToken,
      phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID || '',
      apiVersion: e.WHATSAPP_API_VERSION || 'v26.0',
      baseUrl: trimUrl(e.WHATSAPP_BASE_URL || 'https://graph.facebook.com'),
      verifyToken: e.WHATSAPP_VERIFY_TOKEN || '',
      appSecret: e.WHATSAPP_APP_SECRET || '',
      gatewayUrl: e.WHATSAPP_GATEWAY_URL || '',
      gatewayToken: e.WHATSAPP_GATEWAY_TOKEN || '',
      maxAttempts: int(e.WHATSAPP_MAX_ATTEMPTS, 3),
    },
    ai: {
      apiKey: e.ANTHROPIC_API_KEY || '',
      model: e.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      baseUrl: trimUrl(e.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'),
      perUserPerHour: int(e.AI_PER_USER_PER_HOUR, 60),
    },
    tcmb: {
      enabled: bool(e.TCMB_ENABLED, true),
      baseUrl: trimUrl(e.TCMB_BASE_URL || 'https://www.tcmb.gov.tr/kurlar'),
      backfillDays: int(e.TCMB_BACKFILL_DAYS, 10),
    },
    backup: {
      enabled: bool(e.BACKUP_ENABLED, true),
      time: e.BACKUP_TIME || '03:15',
      keepDaily: int(e.BACKUP_KEEP_DAILY, 14),
      keepWeekly: int(e.BACKUP_KEEP_WEEKLY, 8),
      keepMonthly: int(e.BACKUP_KEEP_MONTHLY, 12),
      pgDump: e.PG_DUMP_PATH || 'pg_dump',
    },
  };
  cfg.backupDir = path.join(cfg.dataDir, 'backups');
  return cfg;
}

export const WA_READY = (cfg) => (cfg.whatsapp.provider === 'meta' && !!cfg.whatsapp.token && !!cfg.whatsapp.phoneNumberId) || (cfg.whatsapp.provider === 'gateway' && !!cfg.whatsapp.gatewayUrl);
