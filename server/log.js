// Tek satır JSON günlük (Docker / journald ile toplanır). Şifre, belirteç gibi alanlar yazılmaz.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let min = LEVELS.info;
const SECRET = /pass|token|secret|code|cookie|authorization/i;

function clean(v, depth = 0) {
  if (v instanceof Error) return { message: v.message, name: v.name, stack: (v.stack || '').split('\n').slice(0, 6).join('\n') };
  if (!v || typeof v !== 'object' || depth > 3) return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clean(x, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = SECRET.test(k) ? '[gizli]' : clean(x, depth + 1);
  return o;
}
function write(level, msg, extra) {
  if (LEVELS[level] < min) return;
  const line = { t: new Date().toISOString(), level, msg, ...(extra ? clean(extra) : {}) };
  const out = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  out.write(JSON.stringify(line) + '\n');
}
export const log = {
  setLevel(l) { min = LEVELS[l] || LEVELS.info; },
  debug: (m, x) => write('debug', m, x),
  info: (m, x) => write('info', m, x),
  warn: (m, x) => write('warn', m, x),
  error: (m, x) => write('error', m, x),
};
