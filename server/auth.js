// Kimlik doğrulama: çerezli oturum (veritabanında), yönetici / personel bağlantısı kuralları, iki aşamalı doğrulama,
// deneme sınırı ve geçici kilit, ilk kurulum anahtarı, şifre değiştirme, oturum yönetimi.
import crypto from 'node:crypto';
import { findUserByName, checkPasswordPolicy, totpCode, newTotpSecret, setupAdmin, makePass, OpError } from '../src/engine/ops.js';
import { auditDoc } from '../src/engine/audit.js';
import { nowISO, hashId } from '../src/util.js';
import { loadDemo } from '../src/seed.js';
import { HttpError, setCookie, parseCookies, createLimiter } from './http.js';
import { log } from './log.js';

const COOKIE = 'fts_sid';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const pbkdf2 = (pw, salt, iter) => new Promise((res, rej) => crypto.pbkdf2(String(pw), String(salt), iter, 32, 'sha256', (e, k) => (e ? rej(e) : res(k))));

export async function verifyPassword(pw, pass) {
  if (!pass || !pass.salt || !pass.hash) return false;
  const k = await pbkdf2(pw, pass.salt, pass.iter || 120000);
  const h = Buffer.from(pass.hash, 'base64');
  return h.length === k.length && crypto.timingSafeEqual(h, k);
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function backupCodeHash(code) { return 's:' + sha256('bk|' + String(code).trim().toUpperCase()); }
function newBackupCodes(n = 8) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: n }, () => Array.from(crypto.randomBytes(10), (b) => A[b % A.length]).join('').replace(/(.{5})/, '$1-'));
}

export function createAuth({ db, store, runner, cfg, events }) {
  const idleMs = cfg.sessionIdleHours * 3600000;
  const maxMs = cfg.sessionMaxDays * 86400000;
  const cache = new Map(); // oturum kimliği özeti -> { row, at }
  const failures = new Map(); // kullanıcı adı -> { n, first, lockedUntil }
  const pending2fa = new Map(); // userId -> { secret, exp }
  const mfaTries = new Map(); // oturum -> deneme sayısı
  const ipLimiter = createLimiter({ windowMs: 10 * 60000, max: 40 });
  const generatedSetupToken = cfg.setupToken || crypto.randomBytes(9).toString('base64url');
  const dummyPass = { salt: 'zzzzzzzzzzzzzzzz', iter: cfg.passwordIterations, hash: crypto.randomBytes(32).toString('base64') };
  const audit = (actor, ...a) => runner.run('audit', (st) => st.put('audit', auditDoc(actor, ...a))).catch((e) => log.warn('İşlem geçmişi yazılamadı', { err: e.message }));

  function setupTokenHint() { return cfg.setupToken ? null : generatedSetupToken; }

  function cookieOpts(maxAge) { return { maxAge, secure: cfg.cookieSecure, httpOnly: true, sameSite: 'Lax' }; }

  async function createSession(res, user, mode, { mfaPending = false, ip, ua } = {}) {
    const token = newToken();
    const id = sha256(token);
    const exp = new Date(Date.now() + maxMs);
    await db.query('INSERT INTO sessions (id, user_id, mode, link_id, mfa_pending, expires_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, user.id, mode, mode === 'link' ? user.linkId : null, mfaPending, exp, ip || null, String(ua || '').slice(0, 300)]);
    setCookie(res, COOKIE, token, cookieOpts(maxMs / 1000));
    return id;
  }

  async function getSession(req) {
    const token = parseCookies(req)[COOKIE];
    if (!token || token.length > 100) return null;
    const id = sha256(token);
    const now = Date.now();
    let c = cache.get(id);
    if (!c || now - c.at > 60000) {
      const { rows } = await db.query('SELECT id, user_id, mode, link_id, mfa_pending, created_at, last_seen, expires_at FROM sessions WHERE id = $1', [id]);
      if (!rows[0]) { cache.delete(id); return null; }
      c = { row: rows[0], at: now };
      cache.set(id, c);
    }
    const r = c.row;
    if (new Date(r.expires_at).getTime() < now || new Date(r.last_seen).getTime() + idleMs < now) { await deleteSession(id); return null; }
    if (now - new Date(r.last_seen).getTime() > 60000) {
      r.last_seen = new Date();
      db.query('UPDATE sessions SET last_seen = now() WHERE id = $1', [id]).catch(() => {});
    }
    return { id: r.id, userId: r.user_id, mode: r.mode, linkId: r.link_id, mfaPending: r.mfa_pending, createdAt: r.created_at };
  }

  async function deleteSession(id) {
    cache.delete(id);
    await db.query('DELETE FROM sessions WHERE id = $1', [id]).catch(() => {});
  }

  // Hesap kapatma, şifre sıfırlama, bağlantı yenileme: kullanıcının açık oturumları düşer
  async function revokeUser(userId, { exceptId = null, reason = '' } = {}) {
    const { rows } = await db.query('DELETE FROM sessions WHERE user_id = $1 AND ($2::text IS NULL OR id <> $2) RETURNING id', [userId, exceptId]);
    for (const r of rows) cache.delete(r.id);
    if (events) events.kickUser(userId, { exceptSession: exceptId, reason });
    return rows.length;
  }

  // Oturumun hâlâ geçerli olduğu: hesap açık, rol ve bağlantı kuralı aynı
  function sessionUser(sess) {
    const u = store.get('users', sess.userId);
    if (!u || u.active === false) return null;
    if (sess.mode === 'admin' && u.role !== 'admin') return null;
    if (sess.mode === 'link' && (u.role === 'admin' || u.linkActive === false || u.linkId !== sess.linkId)) return null;
    return u;
  }

  async function requireUser(req, { allowMfa = false, allow2faSetup = false } = {}) {
    const sess = await getSession(req);
    if (!sess) throw new HttpError(401, 'Oturumunuz sona erdi. Yeniden giriş yapın.', { code: 'unauthorized' });
    if (sess.mfaPending && !allowMfa) throw new HttpError(401, 'İki aşamalı doğrulama tamamlanmadı.', { code: 'unauthorized' });
    const user = sessionUser(sess);
    if (!user) { await deleteSession(sess.id); throw new HttpError(401, 'Hesap veya bağlantı artık geçerli değil. Yeniden giriş yapın.', { code: 'unauthorized' }); }
    if (needs2faSetup(user) && !allow2faSetup) throw new HttpError(403, 'Yönetici hesabı için önce iki aşamalı doğrulamayı kurun.', { code: '2fa_setup_required' });
    return { sess, user };
  }
  function needs2faSetup(user) { return cfg.requireAdmin2fa && user.role === 'admin' && !(user.twoFA && user.twoFA.enabled); }

  function lockState(uname) {
    const f = failures.get(uname);
    if (!f) return null;
    if (f.lockedUntil && f.lockedUntil > Date.now()) return f;
    if (Date.now() - f.first > 15 * 60000) { failures.delete(uname); return null; }
    return null;
  }
  function noteFailure(uname) {
    const now = Date.now();
    let f = failures.get(uname);
    if (!f || now - f.first > 15 * 60000) f = { n: 0, first: now, lockedUntil: 0 };
    f.n++;
    if (f.n >= 5) f.lockedUntil = now + 15 * 60000;
    failures.set(uname, f);
  }

  async function login(req, res, body, ip) {
    if (!ipLimiter('login|' + ip)) throw new HttpError(429, 'Çok fazla giriş denemesi. Birkaç dakika sonra tekrar deneyin.');
    const mode = body.mode === 'link' ? 'link' : 'admin';
    const linkId = String(body.linkId || '');
    const uname = String(body.username || '').trim().toLowerCase().slice(0, 64);
    const password = String(body.password || '').slice(0, 200);
    if (lockState(uname)) throw new HttpError(429, 'Bu hesap için çok fazla hatalı deneme yapıldı. 15 dakika sonra tekrar deneyin veya yöneticinize başvurun.');
    if (mode === 'link') {
      const owner = store.find('users', (x) => x.linkId === linkId);
      if (!owner) throw new HttpError(400, 'Bu giriş bağlantısı geçersiz veya yenilenmiş. Yöneticinizden güncel bağlantıyı isteyin.');
      if (owner.linkActive === false) throw new HttpError(400, 'Bu giriş bağlantısı yönetici tarafından devre dışı bırakıldı.');
    }
    const user = findUserByName(store, uname);
    const ok = user ? await verifyPassword(password, user.pass) : (await verifyPassword(password, dummyPass), false);
    const fail = async (msg, status = 400) => {
      noteFailure(uname);
      if (user) await audit(user, 'user', user.id, user.username, 'login-failed', [], `${msg} · IP ${ip}`);
      throw new HttpError(status, msg);
    };
    if (!ok) return fail('Kullanıcı adı veya şifre hatalı.');
    if (user.active === false) return fail('Bu hesap kapatılmış. Yöneticinizle görüşün.');
    if (mode === 'admin' && user.role !== 'admin') return fail('Personel hesapları yalnızca kendilerine verilen personel bağlantısından giriş yapabilir.');
    if (mode === 'link') {
      if (user.role === 'admin') return fail('Yönetici hesabı yönetici paneli bağlantısından giriş yapar.');
      if (user.linkId !== linkId) return fail('Bu bağlantı başka bir personele ait. Kendi giriş bağlantınızı kullanın.');
    }
    failures.delete(uname);
    // Eski, daha zayıf şifre özeti ilk başarılı girişte güçlendirilir
    if ((user.pass.iter || 120000) < cfg.passwordIterations) {
      await runner.run('rehash', async (st) => { const u = st.get('users', user.id); await st.put('users', { ...u, pass: await makePass(password) }); });
    }
    const fresh = store.get('users', user.id);
    if (fresh.role === 'admin' && fresh.twoFA && fresh.twoFA.enabled) {
      await createSession(res, fresh, mode, { mfaPending: true, ip, ua: req.headers['user-agent'] });
      return { needs2fa: true };
    }
    await createSession(res, fresh, mode, { ip, ua: req.headers['user-agent'] });
    await finish(fresh, mode, ip);
    return { ok: true };
  }

  async function finish(user, mode, ip) {
    await runner.run('login', async (st) => {
      const u = st.get('users', user.id);
      await st.putMany([['users', { ...u, lastLoginAt: nowISO() }], ['audit', auditDoc(u, 'user', u.id, u.username, 'login', [], `${mode === 'admin' ? 'Yönetici paneli' : 'Personel bağlantısı'} · IP ${ip}`)]]);
    });
  }

  // TOTP: aynı kod ikinci kez kullanılamaz (son kullanılan zaman adımı saklanır)
  async function checkTotp(user, secret, code) {
    const c = String(code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(c)) return null;
    const now = Date.now();
    for (const w of [0, -1, 1]) {
      const t = now + w * 30000;
      if ((await totpCode(secret, t)) === c) {
        const step = Math.floor(t / 30000);
        if (user.twoFA && user.twoFA.lastStep && step <= user.twoFA.lastStep) return null;
        return step;
      }
    }
    return null;
  }

  async function verify2fa(req, res, body, ip) {
    const sess = await getSession(req);
    if (!sess || !sess.mfaPending) throw new HttpError(401, 'Doğrulama süresi doldu. Yeniden giriş yapın.', { code: 'unauthorized' });
    const tries = (mfaTries.get(sess.id) || 0) + 1;
    mfaTries.set(sess.id, tries);
    if (tries > 6) { await deleteSession(sess.id); throw new HttpError(429, 'Çok fazla hatalı kod. Yeniden giriş yapın.'); }
    const user = sessionUser(sess);
    if (!user || !user.twoFA || !user.twoFA.enabled) { await deleteSession(sess.id); throw new HttpError(401, 'Oturum geçersiz. Yeniden giriş yapın.', { code: 'unauthorized' }); }
    const code = String(body.code || '').trim();
    const step = await checkTotp(user, user.twoFA.secret, code);
    let patch = null;
    if (step) patch = { ...user.twoFA, lastStep: step };
    else {
      const list = user.twoFA.backup || [];
      const h1 = backupCodeHash(code), h2 = hashId('bk|' + code.toUpperCase());
      const hit = list.find((x) => x === h1 || x === h2);
      if (hit) patch = { ...user.twoFA, backup: list.filter((x) => x !== hit) };
    }
    if (!patch) {
      await audit(user, 'user', user.id, user.username, 'login-failed', [], `Hatalı doğrulama kodu · IP ${ip}`);
      throw new HttpError(400, 'Doğrulama kodu hatalı veya süresi geçmiş.');
    }
    await runner.run('2fa-ok', async (st) => { const u = st.get('users', user.id); await st.put('users', { ...u, twoFA: patch }); });
    await db.query('UPDATE sessions SET mfa_pending = false WHERE id = $1', [sess.id]);
    cache.delete(sess.id);
    mfaTries.delete(sess.id);
    await finish(user, sess.mode, ip);
    return { ok: true, backupLeft: patch.backup ? patch.backup.length : undefined };
  }

  async function logout(req, res) {
    const sess = await getSession(req);
    if (sess) {
      const u = store.get('users', sess.userId);
      if (u && !sess.mfaPending) await audit(u, 'user', u.id, u.username, 'logout');
      await deleteSession(sess.id);
    }
    setCookie(res, COOKIE, '', cookieOpts(0));
    return { ok: true };
  }

  async function setup(req, res, body, ip) {
    if (store.count('users') > 0) throw new HttpError(409, 'Kurulum zaten yapılmış.');
    if (!ipLimiter('setup|' + ip)) throw new HttpError(429, 'Çok fazla deneme.');
    if (!safeEqual(String(body.setupToken || '').trim(), generatedSetupToken)) throw new HttpError(403, 'Kurulum anahtarı hatalı. Anahtar sunucu ortam değişkeninde (SETUP_TOKEN) veya ilk açılış günlüğünde yazar.');
    if (body.password !== body.password2) throw new HttpError(400, 'Şifreler aynı değil.');
    const wantDemo = !!body.demo && cfg.allowDemo;
    const { result } = await runner.run('setup', async (st) => {
      const admin = await setupAdmin(st, { username: body.username, password: body.password, fullName: body.fullName, whatsapp: body.whatsapp, brand: body.brand });
      const sset = st.settings();
      await st.put('settings', { ...sset, panelUrl: cfg.publicUrl ? cfg.publicUrl + '/' : sset.panelUrl });
      let demo = null;
      if (wantDemo) demo = await loadDemo(st, admin, {});
      return { admin, demo };
    });
    const admin = store.get('users', result.admin.id);
    await createSession(res, admin, 'admin', { ip, ua: req.headers['user-agent'] });
    await finish(admin, 'admin', ip);
    log.info('İlk kurulum tamamlandı', { admin: admin.username, demo: wantDemo });
    const demo = result.demo ? { passwords: result.demo.passwords, users: Object.fromEntries(Object.entries(result.demo.users).map(([k, u]) => [k, { id: u.id, fullName: u.fullName, username: u.username, role: u.role, linkId: store.get('users', u.id).linkId }])) } : null;
    return { ok: true, demo };
  }

  async function changePassword(sess, user, body) {
    if (!(await verifyPassword(String(body.current || ''), user.pass))) throw new HttpError(400, 'Mevcut şifre hatalı.');
    if (body.next !== body.next2) throw new HttpError(400, 'Yeni şifreler aynı değil.');
    const pe = checkPasswordPolicy(body.next); if (pe) throw new HttpError(400, pe);
    if (await verifyPassword(body.next, user.pass)) throw new HttpError(400, 'Yeni şifre eskisiyle aynı olamaz.');
    await runner.run('password', async (st) => {
      const u = st.get('users', user.id);
      await st.putMany([['users', { ...u, pass: await makePass(body.next), updatedAt: nowISO() }], ['audit', auditDoc(u, 'user', u.id, u.username, 'password-reset', [], 'Kullanıcı kendi şifresini değiştirdi')]]);
    });
    await revokeUser(user.id, { exceptId: sess.id, reason: 'Şifre değişti' });
    return { ok: true };
  }

  async function start2fa(user) {
    if (user.role !== 'admin') throw new HttpError(403, 'İki aşamalı doğrulama yönetici hesapları içindir.');
    const secret = newTotpSecret();
    pending2fa.set(user.id, { secret, exp: Date.now() + 15 * 60000 });
    const brand = store.settings().company.brand || 'FTS Travel';
    const issuer = encodeURIComponent(brand + ' CRM');
    return { secret, uri: `otpauth://totp/${issuer}:${encodeURIComponent(user.username)}?secret=${secret}&issuer=${issuer}&digits=6&period=30` };
  }
  async function enable2fa(user, body) {
    const p = pending2fa.get(user.id);
    if (!p || p.exp < Date.now()) throw new HttpError(400, 'Kurulum süresi doldu; yeniden başlatın.');
    const step = await checkTotp({}, p.secret, body.code);
    if (!step) throw new HttpError(400, 'Kod doğrulanamadı. Uygulamadaki güncel 6 haneli kodu girin.');
    const codes = newBackupCodes();
    await runner.run('2fa-enable', async (st) => {
      const u = st.get('users', user.id);
      await st.putMany([['users', { ...u, twoFA: { enabled: true, secret: p.secret, backup: codes.map(backupCodeHash), enabledAt: nowISO(), lastStep: step } }], ['audit', auditDoc(u, 'user', u.id, u.username, '2fa', [], 'İki aşamalı doğrulama açıldı')]]);
    });
    pending2fa.delete(user.id);
    return { backupCodes: codes };
  }
  async function newCodes(user, body) {
    if (!user.twoFA || !user.twoFA.enabled) throw new HttpError(400, 'İki aşamalı doğrulama kapalı.');
    const step = await checkTotp(user, user.twoFA.secret, body.code);
    if (!step) throw new HttpError(400, 'Doğrulayıcı uygulamadaki güncel kodu girin.');
    const codes = newBackupCodes();
    await runner.run('2fa-codes', async (st) => {
      const u = st.get('users', user.id);
      await st.putMany([['users', { ...u, twoFA: { ...u.twoFA, backup: codes.map(backupCodeHash), lastStep: step } }], ['audit', auditDoc(u, 'user', u.id, u.username, '2fa', [], 'Yedek kodlar yenilendi')]]);
    });
    return { backupCodes: codes };
  }
  async function disable2fa(sess, user, body) {
    if (cfg.requireAdmin2fa) throw new HttpError(400, 'Bu kurulumda yönetici için iki aşamalı doğrulama zorunlu; kapatılamaz. Telefon değiştiyse yedek kodla girip yeniden kurun.');
    if (!(await verifyPassword(String(body.password || ''), user.pass))) throw new HttpError(400, 'Şifre hatalı.');
    const step = user.twoFA && user.twoFA.enabled ? await checkTotp(user, user.twoFA.secret, body.code) : null;
    if (!step) throw new HttpError(400, 'Kapatmak için doğrulayıcı uygulamadaki güncel kodu girin.');
    await runner.run('2fa-disable', async (st) => {
      const u = st.get('users', user.id);
      await st.putMany([['users', { ...u, twoFA: { enabled: false } }], ['audit', auditDoc(u, 'user', u.id, u.username, '2fa', [], 'İki aşamalı doğrulama kapatıldı')]]);
    });
    return { ok: true };
  }
  // Telefon değişti: yedek kodla girildikten sonra yeni anahtar kurulur (eski anahtar yenisi doğrulanınca geçersizleşir)
  async function reset2fa(user, body) { return start2fa(user, body); }

  async function listSessions(userId) {
    const { rows } = await db.query(`SELECT id, user_id, mode, mfa_pending, created_at, last_seen, expires_at, ip, user_agent FROM sessions
      WHERE ($1::text IS NULL OR user_id = $1) AND expires_at > now() ORDER BY last_seen DESC LIMIT 200`, [userId || null]);
    return rows.map((r) => ({ ref: r.id.slice(0, 12), userId: r.user_id, mode: r.mode, pending: r.mfa_pending, createdAt: r.created_at, lastSeen: r.last_seen, ip: r.ip, userAgent: r.user_agent }));
  }
  async function revokeRef(ref) {
    if (!/^[a-f0-9]{12}$/.test(String(ref))) throw new HttpError(400, 'Geçersiz oturum.');
    const { rows } = await db.query('DELETE FROM sessions WHERE id LIKE $1 RETURNING id, user_id', [ref + '%']);
    for (const r of rows) { cache.delete(r.id); if (events) events.kickSession(r.id); }
    return rows.length;
  }
  async function cleanup() {
    await db.query("DELETE FROM sessions WHERE expires_at < now() OR last_seen < now() - ($1 || ' hours')::interval", [String(cfg.sessionIdleHours)]);
    const now = Date.now();
    for (const [k, v] of pending2fa) if (v.exp < now) pending2fa.delete(k);
    for (const [k, c] of cache) if (now - c.at > 600000) cache.delete(k);
  }

  function dropUserCache(userId) { for (const [k, c] of cache) if (!userId || c.row.user_id === userId) cache.delete(k); }

  return { dropUserCache, login, verify2fa, logout, setup, changePassword, start2fa, enable2fa, disable2fa, newCodes, reset2fa, requireUser, getSession, sessionUser, revokeUser, listSessions, revokeRef, cleanup, needs2faSetup, setupTokenHint, COOKIE };
}

export { OpError };
