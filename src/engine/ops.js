// Uygulama işlemleri: yetki kontrolü + doğrulama + kayıt + defter/hatırlatma/belge senkronu + işlem geçmişi
import {
  uid, clone, nowISO, todayISO, round2, num, EPS, sum, normPhone, phoneKey, validPhone, validEmail, fmtMoney, fmtDate, hashId, SERVICE_TYPES, SERVICE_STATUS,
} from '../util.js';
import { can, isAdmin, canSeeRes, canSeeCost, canSeeCustomer, roleTemplate } from './perms.js';
import { rateFor, convert, parseTcmbXml, FX_CURRENCIES } from './fx.js';
import { findTariff, tourQuote, applyChange, previewChange } from './pricing.js';
import { syncLedger, desiredPostings, postedForRes, PAYMENT_KINDS, consumedOf, resFinance, restOf, svcLabel, b2bAmounts } from './finance.js';
import { syncReminders, systemNotices } from './reminders.js';
import { syncVouchers, invoiceTotals, servicesInOtherInvoices, invoiceBasis, invoiceModel } from './documents.js';
import { validateReservation } from './validate.js';
import { auditDoc, diffReservation } from './audit.js';

export class OpError extends Error {
  constructor(message, details) { super(message); this.name = 'OpError'; this.details = details || null; }
}
const need = (cond, msg) => { if (!cond) throw new OpError(msg); };
const yy = () => todayISO().slice(2, 4);
export async function nextNo(store, prefix) {
  const series = prefix + yy();
  const n = await store.nextNumber(series);
  return `${prefix}-${yy()}-${String(n).padStart(5, '0')}`;
}
const NO_PREFIX = { R: 'FTS', V: 'VCH', I: 'INV', P: 'PRF', T: 'TH', O: 'OD', S: 'RST', M: 'MHS', G: 'GDR', X: 'VRM' };
const numberer = (store) => (k) => nextNo(store, NO_PREFIX[k] || k);

// ===================== Kimlik doğrulama =====================
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export async function hashPassword(pw, salt, iter = 120000) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256);
  return b64(bits);
}
// Şifre özeti (PBKDF2-SHA256). Sunucu, açılışta yineleme sayısını yükseltir (OWASP önerisi 600.000).
export const PASSWORD = { iter: 120000 };
export async function makePass(pw) { const salt = uid(16); const iter = PASSWORD.iter; return { salt, iter, hash: await hashPassword(pw, salt, iter) }; }
export async function verifyPass(pw, pass) { if (!pass || !pass.salt) return false; return (await hashPassword(pw, pass.salt, pass.iter || 120000)) === pass.hash; }
export const newLinkId = () => uid(10);
export function checkPasswordPolicy(pw) {
  if (!pw || pw.length < 8) return 'Şifre en az 8 karakter olmalı.';
  if (!/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(pw) || !/\d/.test(pw)) return 'Şifre harf ve rakam içermeli.';
  return null;
}

// TOTP (RFC 6238) — yönetici için iki aşamalı doğrulama
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out = [];
  for (const c of clean) { value = (value << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
export function newTotpSecret() { const b = new Uint8Array(20); crypto.getRandomValues(b); return base32Encode(b); }
export async function totpCode(secret, t = Date.now(), step = 30) {
  const counter = Math.floor(t / 1000 / step);
  const msg = new ArrayBuffer(8); const dv = new DataView(msg);
  dv.setUint32(0, Math.floor(counter / 2 ** 32)); dv.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const code = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6;
  return String(code).padStart(6, '0');
}
export async function verifyTotp(secret, code, t = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  for (const w of [0, -1, 1]) if ((await totpCode(secret, t + w * 30000)) === c) return true;
  return false;
}

export function findUserByName(store, username) {
  const u = String(username || '').trim().toLowerCase();
  return store.find('users', (x) => x.username === u) || null;
}

// mode: 'admin' (yönetici paneli bağlantısı) | 'link' (personele özel bağlantı)
export async function login(store, { username, password, mode, linkId }) {
  const fail = async (msg, user) => {
    if (user) await store.put('audit', auditDoc(user, 'user', user.id, user.username, 'login-failed', [], msg));
    throw new OpError(msg);
  };
  if (mode === 'link') {
    const owner = store.find('users', (x) => x.linkId === linkId);
    if (!owner) throw new OpError('Bu giriş bağlantısı geçersiz veya yenilenmiş. Yöneticinizden güncel bağlantıyı isteyin.');
    if (owner.linkActive === false) throw new OpError('Bu giriş bağlantısı yönetici tarafından devre dışı bırakıldı.');
  }
  const user = findUserByName(store, username);
  if (!user || !(await verifyPass(password, user.pass))) return fail('Kullanıcı adı veya şifre hatalı.', user);
  if (user.active === false) return fail('Bu hesap kapatılmış. Yöneticinizle görüşün.', user);
  if (mode === 'admin' && user.role !== 'admin') return fail('Personel hesapları yalnızca kendilerine verilen personel bağlantısından giriş yapabilir.', user);
  if (mode === 'link') {
    if (user.role === 'admin') return fail('Yönetici hesabı yönetici paneli bağlantısından giriş yapar.', user);
    if (user.linkId !== linkId) return fail('Bu bağlantı başka bir personele ait. Kendi giriş bağlantınızı kullanın.', user);
  }
  if (user.role === 'admin' && user.twoFA && user.twoFA.enabled) return { needs2fa: true, user };
  await finishLogin(store, user, mode);
  return { user };
}
export async function finishLogin(store, user, mode) {
  await store.putMany([
    ['users', { ...user, lastLoginAt: nowISO() }],
    ['audit', auditDoc(user, 'user', user.id, user.username, 'login', [], mode === 'admin' ? 'Yönetici paneli' : 'Personel bağlantısı')],
  ]);
}
export async function verify2fa(store, user, code) {
  if (await verifyTotp(user.twoFA.secret, code)) return true;
  const hc = hashId('bk|' + String(code).trim().toUpperCase());
  const backup = user.twoFA.backup || [];
  if (backup.includes(hc)) { await store.put('users', { ...user, twoFA: { ...user.twoFA, backup: backup.filter((x) => x !== hc) } }); return true; }
  return false;
}

// İlk kurulum: sistemde kullanıcı yoksa ilk yönetici
export async function setupAdmin(store, { username, password, fullName, whatsapp, brand }) {
  need(store.count('users') === 0, 'Kurulum zaten yapılmış.');
  const u = String(username || '').trim().toLowerCase();
  need(/^[a-z0-9._-]{3,32}$/.test(u), 'Kullanıcı adı 3-32 karakter olmalı (harf, rakam, nokta, tire).');
  const pe = checkPasswordPolicy(password); need(!pe, pe);
  need(validPhone(whatsapp), 'WhatsApp numarasını ülke koduyla girin (ör. +90 532 111 22 33).');
  const admin = { id: uid(), username: u, fullName: String(fullName || 'Yönetici').trim(), role: 'admin', perms: roleTemplate('admin'), whatsapp: normPhone(whatsapp), active: true, linkId: newLinkId(), linkActive: true, pass: await makePass(password), twoFA: { enabled: false }, createdAt: nowISO(), createdBy: 'setup' };
  const st = store.settings();
  await store.putMany([
    ['users', admin],
    ['settings', { ...st, company: { ...st.company, brand: brand || st.company.brand }, setupDone: true }],
    ['audit', auditDoc(admin, 'user', admin.id, admin.username, 'create', [], 'İlk kurulum: yönetici hesabı')],
  ]);
  return admin;
}

// ===================== Kullanıcılar =====================
export async function createUser(store, actor, data) {
  need(isAdmin(actor), 'Personel hesabını yalnızca yönetici oluşturabilir.');
  const u = String(data.username || '').trim().toLowerCase();
  need(/^[a-z0-9._-]{3,32}$/.test(u), 'Kullanıcı adı 3-32 karakter olmalı (harf, rakam, nokta, tire). E-posta ile giriş kullanılmaz.');
  need(!findUserByName(store, u), 'Bu kullanıcı adı kullanılıyor.');
  const pe = checkPasswordPolicy(data.password); need(!pe, pe);
  need(String(data.fullName || '').trim(), 'Ad soyad girin.');
  need(validPhone(data.whatsapp), 'WhatsApp numarasını ülke koduyla girin (ör. +90 532 111 22 33).');
  const role = data.role || 'sales';
  const user = {
    id: uid(), username: u, fullName: String(data.fullName).trim(), role, perms: data.perms || roleTemplate(role), whatsapp: normPhone(data.whatsapp),
    active: true, linkId: newLinkId(), linkActive: true, pass: await makePass(data.password), twoFA: { enabled: false }, createdAt: nowISO(), createdBy: actor.id,
  };
  await store.putMany([['users', user], ['audit', auditDoc(actor, 'user', user.id, user.username, 'create', [], `Rol: ${role}`)]]);
  return user;
}
export async function updateUser(store, actor, id, patch) {
  need(isAdmin(actor), 'Yetkileri yalnızca yönetici değiştirebilir.');
  const u = store.get('users', id); need(u, 'Kullanıcı bulunamadı.');
  const next = { ...u };
  const changes = [];
  if (patch.fullName != null && patch.fullName !== u.fullName) { changes.push({ field: 'fullName', label: 'Ad soyad', old: u.fullName, new: patch.fullName }); next.fullName = patch.fullName.trim(); }
  if (patch.whatsapp != null && normPhone(patch.whatsapp) !== u.whatsapp) {
    need(validPhone(patch.whatsapp), 'WhatsApp numarasını ülke koduyla girin.');
    changes.push({ field: 'whatsapp', label: 'WhatsApp', old: u.whatsapp, new: normPhone(patch.whatsapp) }); next.whatsapp = normPhone(patch.whatsapp);
  }
  if (patch.role && patch.role !== u.role) {
    if (u.role === 'admin') need(store.filter('users', (x) => x.role === 'admin' && x.active !== false).length > 1, 'Son yönetici hesabının rolü değiştirilemez.');
    changes.push({ field: 'role', label: 'Rol', old: u.role, new: patch.role }); next.role = patch.role;
  }
  if (patch.perms) {
    for (const k of Object.keys(patch.perms)) if (!!patch.perms[k] !== !!(u.perms || {})[k]) changes.push({ field: 'perm:' + k, label: 'Yetki: ' + k, old: (u.perms || {})[k] ? 'Açık' : 'Kapalı', new: patch.perms[k] ? 'Açık' : 'Kapalı' });
    next.perms = { ...patch.perms };
  }
  next.updatedAt = nowISO();
  await store.putMany([['users', next], ['audit', auditDoc(actor, 'user', u.id, u.username, changes.some((c) => c.field.startsWith('perm:')) ? 'perm-change' : 'update', changes)]]);
  if (patch.whatsapp != null) await resyncAllRemindersFor(store, id);
  return next;
}
export async function resetPassword(store, actor, id, password) {
  need(isAdmin(actor) || actor.id === id, 'Şifreyi yalnızca yönetici sıfırlayabilir.');
  const pe = checkPasswordPolicy(password); need(!pe, pe);
  const u = store.get('users', id); need(u, 'Kullanıcı bulunamadı.');
  await store.putMany([['users', { ...u, pass: await makePass(password), updatedAt: nowISO() }], ['audit', auditDoc(actor, 'user', u.id, u.username, 'password-reset')]]);
}
export async function setLink(store, actor, id, action) {
  need(isAdmin(actor), 'Bağlantıları yalnızca yönetici yönetir.');
  const u = store.get('users', id); need(u, 'Kullanıcı bulunamadı.');
  const next = { ...u };
  if (action === 'regenerate') { next.linkId = newLinkId(); next.linkActive = true; }
  if (action === 'disable') next.linkActive = false;
  if (action === 'enable') next.linkActive = true;
  await store.putMany([['users', next], ['audit', auditDoc(actor, 'user', u.id, u.username, 'link-' + action)]]);
  return next;
}
// Hesap kapatma: kullanıcı giremez; müşteri ve rezervasyonları silinmez; açık rezervasyonlar devredilebilir
export async function setUserActive(store, actor, id, active, { transferTo } = {}) {
  need(isAdmin(actor), 'Hesapları yalnızca yönetici açıp kapatabilir.');
  const u = store.get('users', id); need(u, 'Kullanıcı bulunamadı.');
  need(u.id !== actor.id || active, 'Kendi hesabınızı kapatamazsınız.');
  if (!active && u.role === 'admin') need(store.filter('users', (x) => x.role === 'admin' && x.active !== false && x.id !== id).length > 0, 'Son yönetici hesabı kapatılamaz.');
  if (!active && transferTo) {
    const open = openReservationsOf(store, id);
    if (open.length) await transferReservations(store, actor, { fromUserId: id, toUserId: transferTo, resIds: open.map((r) => r.id) });
  }
  await store.putMany([['users', { ...u, active, updatedAt: nowISO(), closedAt: active ? null : nowISO() }], ['audit', auditDoc(actor, 'user', u.id, u.username, active ? 'activate' : 'deactivate')]]);
  if (!active) {
    // Kapatılan kullanıcının numarasına yeni bildirim gitmez
    const now = nowISO();
    const cancels = store.filter('notifications', (n) => n.toUserId === id && n.status === 'planned').map((n) => ({ ...n, status: 'cancelled', cancelledReason: 'Kullanıcı hesabı kapatıldı', updatedAt: now, log: [...(n.log || []), { ts: now, text: 'Kullanıcı hesabı kapatıldı; gönderilmeyecek' }] }));
    await store.putMany(cancels.map((n) => ['notifications', n]));
  }
}
export function openReservationsOf(store, userId) {
  const today = todayISO();
  return store.filter('reservations', (r) => r.responsibleId === userId && (r.services || []).some((s) => ['pending', 'confirmed', 'draft'].includes(s.status) && ((s.type === 'hotel' ? s.checkOut || s.checkIn : s.date) || today) >= today));
}
export async function transferReservations(store, actor, { fromUserId, toUserId, resIds }) {
  need(isAdmin(actor), 'Rezervasyon devrini yalnızca yönetici yapabilir.');
  const to = store.get('users', toUserId); need(to && to.active !== false, 'Devralacak personel aktif olmalı.');
  const from = store.get('users', fromUserId);
  const writes = [];
  const moved = [];
  for (const id of resIds) {
    const r = store.get('reservations', id);
    if (!r || r.responsibleId === toUserId) continue;
    const next = { ...r, responsibleId: toUserId, rev: (r.rev || 0) + 1, updatedAt: nowISO(), updatedBy: actor.id, handovers: [...(r.handovers || []), { ts: nowISO(), by: actor.id, from: r.responsibleId, to: toUserId }] };
    writes.push(['reservations', next]);
    writes.push(['audit', auditDoc(actor, 'reservation', r.id, r.no, 'transfer', [{ field: 'responsibleId', label: 'Sorumlu personel', old: (store.get('users', r.responsibleId) || {}).fullName || '—', new: to.fullName }], 'Kaydı ilk oluşturan değişmez; satış performansı oluşturan personelde kalır.')]);
    moved.push(next);
  }
  await store.putMany(writes);
  const rem = [];
  for (const r of moved) rem.push(...syncReminders(store, r));
  const notices = systemNotices(store, { key: `handover|${fromUserId}|${toUserId}|${moved.map((r) => r.id).join(',')}`, to: 'user', userId: toUserId, title: `${moved.length} rezervasyon size devredildi`, message: `${from ? from.fullName : 'Önceki sorumlu'} → ${to.fullName}: ${moved.map((r) => r.no).join(', ')}` });
  await store.putMany([...rem.map((n) => ['notifications', n]), ...notices.map((n) => ['notifications', n])]);
  return moved;
}
async function resyncAllRemindersFor(store, userId) {
  const list = store.filter('reservations', (r) => r.responsibleId === userId);
  const out = [];
  for (const r of list) out.push(...syncReminders(store, r));
  await store.putMany(out.map((n) => ['notifications', n]));
}

// ===================== Ana kayıtlar =====================
export async function saveAgency(store, actor, data) {
  need(isAdmin(actor), 'Acente tanımlama, değiştirme ve aktif/pasif yapma yalnızca yöneticidedir.');
  need(String(data.title || '').trim(), 'Acente unvanı girin.');
  const ex = data.id ? store.get('agencies', data.id) : null;
  let code = String(data.code || '').trim().toUpperCase();
  if (!code) code = 'AC-' + String(store.count('agencies') + 1).padStart(3, '0');
  need(!store.find('agencies', (a) => a.code === code && a.id !== data.id), 'Bu acente kodu başka bir acentede kullanılıyor.');
  const doc = { ...(ex || {}), ...data, code, id: (ex && ex.id) || uid(), active: data.active !== false, updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO(), createdBy: (ex && ex.createdBy) || actor.id };
  const changes = ex ? Object.keys(data).filter((k) => JSON.stringify(ex[k]) !== JSON.stringify(data[k]) && !['updatedAt'].includes(k)).map((k) => ({ field: k, label: k, old: JSON.stringify(ex[k] ?? '—'), new: JSON.stringify(data[k] ?? '—') })) : [];
  await store.putMany([['agencies', doc], ['audit', auditDoc(actor, 'agency', doc.id, doc.code, ex ? (ex.active !== doc.active ? (doc.active ? 'activate' : 'deactivate') : 'update') : 'create', changes)]]);
  return doc;
}
export async function saveConcierge(store, actor, data) {
  need(isAdmin(actor), 'Konsiyerj kayıtlarını yalnızca yönetici oluşturur ve düzenler.');
  need(String(data.fullName || '').trim(), 'Konsiyerj ad soyad girin.');
  const ex = data.id ? store.get('concierges', data.id) : null;
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), active: data.active !== false, phone: data.phone ? normPhone(data.phone) : '', updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO(), createdBy: (ex && ex.createdBy) || actor.id };
  await store.putMany([['concierges', doc], ['audit', auditDoc(actor, 'concierge', doc.id, doc.fullName, ex ? (ex.active !== doc.active ? (doc.active ? 'activate' : 'deactivate') : 'update') : 'create')]]);
  return doc;
}
export function findDuplicateCustomers(store, { id, phone, whatsapp, email }) {
  const keys = [phone, whatsapp].filter(Boolean).map(phoneKey).filter((k) => k.length >= 7);
  const em = String(email || '').trim().toLowerCase();
  return store.filter('customers', (c) => c.id !== id && ((keys.length && [c.phone, c.whatsapp].filter(Boolean).map(phoneKey).some((k) => keys.includes(k))) || (em && String(c.email || '').toLowerCase() === em)));
}
export async function saveCustomer(store, actor, data, { allowDuplicate = false } = {}) {
  need(can(actor, 'customers.manage') || isAdmin(actor), 'Müşteri kaydı oluşturma yetkiniz yok.');
  need(String(data.fullName || '').trim(), 'Ad soyad girin.');
  if (data.email) need(validEmail(data.email), 'E-posta adresi geçerli değil.');
  const ex = data.id ? store.get('customers', data.id) : null;
  if (data.id && !ex) throw new OpError('Müşteri bulunamadı.');
  if (ex) need(canSeeCustomer(actor, store, ex), 'Bu müşteri kaydına erişim yetkiniz yok.');
  const dups = findDuplicateCustomers(store, data);
  if (dups.length && !allowDuplicate) throw new OpError(`Bu telefon veya e-posta ile kayıtlı müşteri var: ${dups.map((d) => d.fullName).join(', ')}`, { duplicates: dups });
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), fullName: data.fullName.trim(), phone: data.phone ? normPhone(data.phone) : '', whatsapp: data.whatsapp ? normPhone(data.whatsapp) : data.phone ? normPhone(data.phone) : '', updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO(), createdBy: (ex && ex.createdBy) || actor.id,
    // Müşterinin sorumlu personelini yalnızca yönetici belirler / değiştirir
    ownerId: isAdmin(actor) && data.ownerId && store.get('users', data.ownerId) ? data.ownerId : (ex && ex.ownerId) || actor.id };
  const ownerChange = ex && ex.ownerId !== doc.ownerId ? [{ field: 'ownerId', label: 'Sorumlu personel', old: (store.get('users', ex.ownerId) || {}).fullName || '—', new: (store.get('users', doc.ownerId) || {}).fullName || '—' }] : [];
  await store.putMany([['customers', doc], ['audit', auditDoc(actor, 'customer', doc.id, doc.fullName, ex ? 'update' : 'create', ownerChange)]]);
  return doc;
}
export async function saveSupplier(store, actor, data) {
  need(isAdmin(actor), 'Tedarikçi kayıtlarını yönetici düzenler.');
  need(String(data.title || '').trim(), 'Tedarikçi unvanı girin.');
  need((data.types || []).length, 'Hizmet türünü seçin (otel, transfer, tur).');
  const ex = data.id ? store.get('suppliers', data.id) : null;
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), active: data.active !== false, updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO() };
  await store.putMany([['suppliers', doc], ['audit', auditDoc(actor, 'supplier', doc.id, doc.title, ex ? 'update' : 'create')]]);
  return doc;
}
export async function saveTour(store, actor, data) {
  need(isAdmin(actor), 'Tur kataloğunu yönetici düzenler.');
  need(String(data.name || '').trim(), 'Tur adı girin.');
  const ex = data.id ? store.get('tours', data.id) : null;
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), active: data.active !== false, updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO() };
  await store.putMany([['tours', doc], ['audit', auditDoc(actor, 'tour', doc.id, doc.name, ex ? 'update' : 'create')]]);
  return doc;
}
export async function saveSeason(store, actor, data) {
  need(isAdmin(actor), 'Sezonları yönetici tanımlar.');
  need(data.name && data.start && data.end && data.start <= data.end, 'Sezon adı, başlangıç ve bitiş ayını girin.');
  const doc = { ...data, id: data.id || uid() };
  await store.put('seasons', doc);
  return doc;
}
// Sezon başında fiyat listesi bir kez girilir: seçilen sezonun tüm aylarına uygulanır
export async function saveTariff(store, actor, data) {
  need(isAdmin(actor), 'Tarifeleri yalnızca yönetici girer.');
  need(data.tourId && data.supplierId && data.seasonId, 'Tur, tedarikçi ve sezon seçin.');
  need(data.currency, 'Para birimi seçin.');
  const ex = data.id ? store.get('tariffs', data.id) : null;
  if (!ex) need(!store.find('tariffs', (t) => t.tourId === data.tourId && t.supplierId === data.supplierId && t.seasonId === data.seasonId && t.active !== false), 'Bu tur, tedarikçi ve sezon için tarife zaten var. Fiyat değişikliği için "Bir aydan itibaren değiştir" kullanın.');
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), active: true, history: (ex && ex.history) || [{ ts: nowISO(), by: actor.id, fromMonth: null, reason: 'İlk tanımlama', changes: [] }], updatedAt: nowISO(), createdAt: (ex && ex.createdAt) || nowISO(), createdBy: (ex && ex.createdBy) || actor.id };
  await store.putMany([['tariffs', doc], ['audit', auditDoc(actor, 'tariff', doc.id, null, ex ? 'update' : 'create')]]);
  return doc;
}
export async function applyTariffChange(store, actor, tariffId, fromMonth, patch, reason) {
  need(isAdmin(actor), 'Tarife değişikliğini yalnızca yönetici yapar.');
  const t = store.get('tariffs', tariffId); need(t, 'Tarife bulunamadı.');
  const season = store.get('seasons', t.seasonId); need(season, 'Sezon bulunamadı.');
  need(fromMonth >= season.start && fromMonth <= season.end, 'Başlangıç ayı sezon içinde olmalı.');
  const { tariff, changes } = applyChange(t, season, fromMonth, patch, actor, reason);
  need(changes.length, 'Değişecek fiyat yok.');
  await store.putMany([['tariffs', tariff], ['audit', auditDoc(actor, 'tariff', t.id, null, 'tariff-change', changes.map((c) => ({ field: c.path, label: `${c.ym} ${c.path}`, old: String(c.old ?? '—'), new: String(c.new) })), reason)]]);
  return { tariff, changes };
}
export { previewChange };

// Başka bir kullanıcı kayda dokunduğunda sorumlu personele geri bildirim (uygulama içi + WhatsApp kuyruğu).
// Mesaja yalnızca kullanıcının görebileceği, maliyet içermeyen bilgiler girer.
function notifyResponsible(store, actor, res, { key, title, lines }) {
  if (!res || res.draft || !res.responsibleId || !actor || res.responsibleId === actor.id) return [];
  if (store.settings().reminders.changeAlerts === false) return [];
  const body = (lines || []).filter(Boolean);
  if (!body.length) return [];
  return systemNotices(store, { key, to: 'user', userId: res.responsibleId, title, message: `${body.join('\n')}\nİşlemi yapan: ${actor.fullName}`, resId: res.id, resNo: res.no });
}

// ===================== Rezervasyon =====================
export function newReservation(actor) {
  return {
    id: null, no: null, draft: true, channel: 'B2C', agencyId: null, conciergeId: null, customerId: null, guestName: '', payer: 'customer',
    currency: 'EUR', customerAmount: null, agencyAmount: null, saleDate: todayISO(), dueDate: null, cancelPolicy: '', notesInternal: '', notesCustomer: '',
    responsibleId: actor ? actor.id : null, remindCustomer: false, attachments: [], services: [], invoiceParty: null, rev: 0,
  };
}
export function newService(type, res) {
  const base = { id: uid(8), type, status: 'pending', supplierId: null, cost: null, costCurrency: (res && res.currency) || 'EUR', sale: null, customerNote: '', note: '' };
  if (type === 'hotel') return { ...base, hotelName: '', city: 'Antalya', checkIn: '', checkOut: '', rooms: 1, roomType: '', board: 'AI', adults: 2, children: 0, childAges: [], guests: [], confirmationNo: '', transfer: 'no' };
  if (type === 'transfer') return { ...base, direction: 'arrival', from: '', to: '', date: '', pickupTime: '', flightNo: '', flightTime: '', pax: 2, vehicle: '', serviceClass: 'Standart', driverName: '', driverPhone: '', special: '' };
  if (type === 'tour') return { ...base, tourId: null, date: '', adults: 2, children: 0, childAges: [], pickupPoint: '', pickupTime: '', language: 'İngilizce', included: '', rest: { has: false, amount: null, currency: (res && res.currency) || 'EUR', supplierId: null }, overridden: false, saleManual: false };
  return { ...base, type: 'extra', description: '', qty: 1, unitPrice: null, status: 'confirmed' };
}

// Tur fiyatı: tedarikçi + tur + ay + kanal -> standart satış ve arka planda alış maliyeti
export function priceTour(store, res, s, original) {
  const out = { ...s };
  const tariff = s.tourId && s.supplierId && s.date ? findTariff(store, s.tourId, s.supplierId, s.date) : null;
  if (!tariff) {
    out.tariffId = null;
    out.priceStd = null;
    if (!original || original.costSource !== 'admin') { if (!original) { out.cost = null; out.costSource = null; } }
    out.tariffMissing = !!(s.tourId && s.supplierId && s.date);
    return out;
  }
  out.tariffMissing = false;
  const q = tourQuote(tariff, s.date, res.channel, s.adults, s.childAges);
  let stdSale = q.sale.total;
  let fxNote = null;
  if (tariff.currency !== res.currency && res.currency) {
    const c = convert(store, stdSale, tariff.currency, res.currency, res.saleDate || todayISO());
    if (c) { fxNote = { from: tariff.currency, rate: c.rate, rateDate: c.rateDate, original: stdSale }; stdSale = c.amount; }
  }
  out.tariffId = tariff.id;
  out.priceStd = { total: round2(stdSale), currency: res.currency, tariffCurrency: tariff.currency, month: q.month, channel: q.channelKey, unit: q.unit, adult: q.sale.adult, child: q.sale.child, counts: q.counts, missing: q.missing, fx: fxNote };
  if (!s.saleManual || num(s.sale) == null) out.sale = round2(stdSale);
  out.overridden = num(out.sale) != null && Math.abs(Number(out.sale) - stdSale) > EPS;
  // Maliyet: yeni hizmette tarifeden; kayıtlı hizmette sessizce değişmez, öneri olarak gösterilir
  const inputsChanged = original && (original.date?.slice(0, 7) !== s.date?.slice(0, 7) || original.supplierId !== s.supplierId || Number(original.adults) !== Number(s.adults) || JSON.stringify(original.childAges || []) !== JSON.stringify(s.childAges || []) || original.tourId !== s.tourId);
  if (!original || original.cost == null) {
    out.cost = q.buy.total; out.costCurrency = tariff.currency; out.costSource = 'tariff'; out.costMonth = q.month; out.costProposal = null;
  } else if (inputsChanged && (Math.abs(q.buy.total - Number(original.cost)) > EPS || tariff.currency !== original.costCurrency)) {
    out.cost = original.cost; out.costCurrency = original.costCurrency; out.costSource = original.costSource;
    out.costProposal = { cost: q.buy.total, currency: tariff.currency, month: q.month, at: nowISO() };
  } else if (!inputsChanged) {
    out.cost = original.cost; out.costCurrency = original.costCurrency; out.costSource = original.costSource; out.costProposal = original.costProposal || null;
  } else out.costProposal = null;
  return out;
}

export function computeFlags(store, res) {
  const f = { priceChanged: false, costMissing: false, tariffMissing: false, costProposal: false };
  for (const s of res.services || []) {
    if (s.status === 'cancelled') continue;
    if (s.type === 'tour' && s.overridden) f.priceChanged = true;
    if (s.type === 'tour' && s.tariffMissing && s.costSource !== 'admin') f.tariffMissing = true;
    if (s.type !== 'extra' && (s.cost == null || s.cost === '')) f.costMissing = true;
    if (s.costProposal) f.costProposal = true;
  }
  return f;
}

export function previewImpact(store, res) {
  // Kaydetmeden önce: defterde oluşacak farklar
  const desired = desiredPostings(store, { ...res, draft: false });
  const posted = res.id ? postedForRes(store, res.id) : new Map();
  const rows = [];
  const keys = new Set([...desired.map((d) => d.key), ...posted.keys()]);
  for (const k of keys) {
    const d = desired.find((x) => x.key === k);
    const p = posted.get(k);
    const delta = round2((d ? d.amount : 0) - (p ? p.amount : 0));
    if (Math.abs(delta) >= EPS) rows.push({ key: k, label: (d || (p && p.entries[0]) || {}).label, account: (d || (p && p.entries[0])).account, currency: (d || (p && p.entries[0])).currency, before: p ? p.amount : 0, after: d ? d.amount : 0, delta });
  }
  return rows;
}

export async function saveReservation(store, actor, input, { finalize = false, acceptCost = {} } = {}) {
  const original = input.id ? store.get('reservations', input.id) : null;
  if (original) {
    need(can(actor, 'res.edit') || can(actor, 'ops.edit'), 'Kayıt düzenleme yetkiniz yok.');
    need(canSeeRes(actor, original), 'Bu rezervasyona erişim yetkiniz yok.');
    if (input.baseRev != null && (original.rev || 0) !== input.baseRev) throw new OpError('Bu rezervasyon siz düzenlerken başka bir kullanıcı tarafından güncellendi. Kaydı yeniden açıp tekrar deneyin.');
  } else need(can(actor, 'res.create'), 'Rezervasyon oluşturma yetkiniz yok.');
  const res = clone(input);
  delete res.baseRev;
  // Sunucunun belirlediği alanlar istemciden alınmaz
  res.handovers = (original && original.handovers) || [];
  res.finalizedAt = (original && original.finalizedAt) || null;
  delete res.flags; delete res.updatedBy; delete res.updatedAt;
  const origSvc = new Map(((original && original.services) || []).map((s) => [s.id, s]));
  // Gizli alanlar: yetkisi olmayanın gönderdiği değer dikkate alınmaz
  res.services = (res.services || []).map((s) => {
    const o = origSvc.get(s.id);
    let x = { ...s };
    // Maliyet geçmişi, iptal kaydı ve fiyat değişikliği izi yalnızca sunucuda oluşur
    x.costHistory = o ? o.costHistory : undefined;
    x.cancel = o ? o.cancel : undefined;
    x.overrideBy = o ? o.overrideBy : undefined; x.overrideAt = o ? o.overrideAt : undefined;
    if (x.status === 'cancelled' && !(o && o.status === 'cancelled')) throw new OpError('Hizmet iptali için rezervasyondaki İptal işlemini kullanın; iptal bedeli ve iadeler orada ayrı kaydedilir.');
    if (!['pending', 'confirmed', 'completed', 'cancelled'].includes(x.status)) x.status = 'pending';
    if (!canSeeCost(actor, x.type)) {
      if (o) { x.cost = o.cost; x.costCurrency = o.costCurrency; x.costSource = o.costSource; x.costHistory = o.costHistory; }
      else if (x.type !== 'tour') { x.cost = null; x.costSource = null; }
    }
    if (o && o.cost != null && x.cost !== o.cost && x.type !== 'tour' && canSeeCost(actor, x.type)) x.costHistory = [...(o.costHistory || []), { ts: nowISO(), by: actor.id, old: o.cost, new: x.cost, currency: x.costCurrency, reason: x.costReason || 'Düzenleme' }];
    if (x.type === 'tour') {
      x = priceTour(store, res, x, o);
      if (acceptCost[x.id] && x.costProposal && canSeeCost(actor, 'tour')) {
        x.costHistory = [...(x.costHistory || []), { ts: nowISO(), by: actor.id, old: x.cost, new: x.costProposal.cost, currency: x.costProposal.currency, reason: 'Tarih/tedarikçi/kişi değişikliği sonrası yeni maliyet onaylandı' }];
        x.cost = x.costProposal.cost; x.costCurrency = x.costProposal.currency; x.costSource = 'tariff'; x.costMonth = x.costProposal.month; x.costProposal = null;
      }
      if (x.overridden && !can(actor, 'price.override')) throw new OpError('Standart tur satış fiyatını değiştirme yetkiniz yok.');
    }
    if (x.type === 'extra') x.sale = round2((Number(x.qty) || 1) * (num(x.unitPrice) || 0));
    if (o && o.status === 'cancelled' && x.status !== 'cancelled') x.status = 'cancelled'; // iptal geri alınmaz
    return x;
  });
  if (res.customerId && (!original || original.customerId !== res.customerId)) {
    const cu = store.get('customers', res.customerId);
    need(cu, 'Müşteri kaydı bulunamadı.');
    need(canSeeCustomer(actor, store, cu), 'Bu müşteri kaydına erişim yetkiniz yok.');
  }
  if (res.channel !== 'B2B') { res.agencyId = null; res.payer = 'customer'; res.agencyAmount = null; res.customerAmount = null; }
  if (res.channel !== 'KONS') res.conciergeId = null;
  const v = validateReservation(store, res, { original, user: actor });
  if (v.hard.length) throw new OpError(v.hard[0].msg, v);
  if (finalize || (original && !original.draft)) {
    if (!v.ok) {
      const first = v.errors.slice(0, 2).map((e) => e.msg).join(' · ');
      const more = v.errors.length > 2 ? ` (+${v.errors.length - 2} eksik daha)` : '';
      throw new OpError((original && !original.draft ? 'Kesinleşmiş rezervasyonda zorunlu alan boş bırakılamaz: ' : 'Kesinleştirilemedi, taslak olarak kaydedebilirsiniz. Eksik: ') + first + more, v);
    }
    res.draft = false;
  } else res.draft = true;
  const now = nowISO();
  if (!original) {
    res.id = res.id || uid();
    res.no = await nextNo(store, 'FTS');
    res.createdAt = now; res.createdBy = actor.id; res.rev = 1;
    // Sorumlu personeli yalnızca yönetici başkasına atayabilir
    res.responsibleId = isAdmin(actor) && res.responsibleId && store.get('users', res.responsibleId) ? res.responsibleId : actor.id;
  } else {
    res.no = original.no; res.createdAt = original.createdAt; res.createdBy = original.createdBy; res.rev = (original.rev || 0) + 1;
    if (res.responsibleId !== original.responsibleId && !isAdmin(actor)) res.responsibleId = original.responsibleId;
    if (original.draft === false && finalize === false) res.draft = false;
  }
  if (!res.saleDate) res.saleDate = todayISO();
  if (!original || original.draft) { if (finalize) res.finalizedAt = now; }
  res.updatedAt = now; res.updatedBy = actor.id;
  const writes = [];
  // Konsiyerj / B2B / B2C fiyat değişikliği uyarısı yöneticiye
  for (const s of res.services) {
    if (s.type !== 'tour' || !s.overridden) continue;
    const o = origSvc.get(s.id);
    if (o && o.overridden && Number(o.sale) === Number(s.sale)) continue;
    s.overrideBy = actor.id; s.overrideAt = now;
    const tour = store.get('tours', s.tourId);
    if (!res.draft) writes.push(...systemNotices(store, { key: `override|${res.id}|${s.id}|${s.sale}`, to: 'admins', title: 'Satış fiyatı değiştirildi', message: `${res.no} · ${(tour && tour.name) || 'Tur'} (${res.channel === 'KONS' ? 'Konsiyerj' : res.channel}): standart ${fmtMoney(s.priceStd && s.priceStd.total, res.currency)}, uygulanan ${fmtMoney(s.sale, res.currency)} – ${actor.fullName}`, resId: res.id, resNo: res.no }).map((n) => ['notifications', n]));
  }
  res.flags = computeFlags(store, res);
  const changes = original ? diffReservation(store, original, res) : [];
  writes.push(['audit', auditDoc(actor, 'reservation', res.id, res.no, original ? (finalize && original.draft ? 'finalize' : 'update') : res.draft ? 'create-draft' : 'create', changes)]);
  await store.put('reservations', res);
  const entries = syncLedger(store, res, actor, { reason: 'edit' });
  const rems = syncReminders(store, res);
  const vdocs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  if (original && original.responsibleId !== res.responsibleId) writes.push(...systemNotices(store, { key: `handover1|${res.id}|${res.rev}`, to: 'user', userId: res.responsibleId, title: 'Rezervasyon size devredildi', message: `${res.no} artık sizin sorumluluğunuzda.`, resId: res.id, resNo: res.no }).map((n) => ['notifications', n]));
  else if (original) writes.push(...notifyResponsible(store, actor, res, { key: `chg|${res.id}|${res.rev}`, title: `${res.no} rezervasyonunuz güncellendi`, lines: changes.filter((c) => !c.sensitive).slice(0, 5).map((c) => `${c.label}: ${c.old} → ${c.new}`) }).map((n) => ['notifications', n]));
  await store.putMany([...entries.map((e) => ['ledger', e]), ...rems.map((n) => ['notifications', n]), ...vdocs.map((d) => ['documents', d]), ...writes]);
  return { res, validation: v, ledger: entries, reminders: rems };
}

// Yönetici maliyet düzeltmesi (gerekçeli, geçmişi saklanır)
export async function correctCost(store, actor, resId, serviceId, { cost, currency, reason }) {
  need(isAdmin(actor) || (can(actor, 'fin.manage') && can(actor, 'price.cost')), 'Maliyet düzeltmesini yönetici yapar.');
  need(String(reason || '').trim(), 'Düzeltme gerekçesi girin.');
  need(num(cost) != null && num(cost) >= 0, 'Geçerli bir maliyet girin.');
  const r = store.get('reservations', resId); need(r, 'Rezervasyon bulunamadı.');
  const res = clone(r);
  const s = res.services.find((x) => x.id === serviceId); need(s, 'Hizmet bulunamadı.');
  const old = s.cost;
  s.costHistory = [...(s.costHistory || []), { ts: nowISO(), by: actor.id, old, new: num(cost), currency: currency || s.costCurrency, reason }];
  s.cost = num(cost); s.costCurrency = currency || s.costCurrency; s.costSource = 'admin'; s.costProposal = null;
  if (s.type === 'tour') s.tariffMissing = s.tariffMissing && false;
  res.rev = (res.rev || 0) + 1; res.updatedAt = nowISO(); res.updatedBy = actor.id; res.flags = computeFlags(store, res);
  await store.put('reservations', res);
  const entries = syncLedger(store, res, actor, { reason: 'edit', note: reason });
  await store.putMany([...entries.map((e) => ['ledger', e]), ['audit', auditDoc(actor, 'reservation', res.id, res.no, 'cost-correction', [{ field: 'cost', label: `${svcLabel(store, s)} · Alış maliyeti`, old: fmtMoney(old, s.costCurrency), new: fmtMoney(s.cost, s.costCurrency), sensitive: 'cost' }], reason)]]);
  return res;
}

// Hizmet iptali: diğer hizmetler etkilenmez; iptal bedeli, müşteriye iade ve tedarikçiden iade ayrı izlenir
export async function cancelServices(store, actor, resId, items, { reason = '', newCustomerAmount = null } = {}) {
  need(can(actor, 'res.cancel'), 'İptal yetkiniz yok.');
  const r = store.get('reservations', resId); need(r, 'Rezervasyon bulunamadı.');
  need(canSeeRes(actor, r), 'Bu rezervasyona erişim yetkiniz yok.');
  const res = clone(r);
  const now = nowISO();
  const changes = [];
  for (const it of items) {
    const s = res.services.find((x) => x.id === it.serviceId);
    if (!s || s.status === 'cancelled') continue;
    changes.push({ field: 'status', label: `${svcLabel(store, s)} · Durum`, old: s.status, new: 'cancelled', serviceId: s.id });
    s.status = 'cancelled';
    s.cancel = { at: now, by: actor.id, reason, fee: num(it.fee) || 0, feeParty: it.feeParty || null, penalty: num(it.penalty) || 0, penaltyCurrency: s.costCurrency };
  }
  need(changes.length, 'İptal edilecek hizmet seçilmedi.');
  if (res.channel === 'B2B' && newCustomerAmount != null && res.payer !== 'agency') {
    changes.push({ field: 'customerAmount', label: 'Müşteriden alınacak', old: fmtMoney(res.customerAmount, res.currency), new: fmtMoney(newCustomerAmount, res.currency) });
    res.customerAmount = num(newCustomerAmount);
  }
  res.rev = (res.rev || 0) + 1; res.updatedAt = now; res.updatedBy = actor.id; res.flags = computeFlags(store, res);
  await store.put('reservations', res);
  const entries = syncLedger(store, res, actor, { reason: 'cancel', note: reason });
  const rems = syncReminders(store, res);
  const vdocs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  const cn = notifyResponsible(store, actor, res, { key: `cancel|${res.id}|${res.rev}`, title: `${res.no} rezervasyonunda iptal`, lines: [...changes.filter((c) => c.field === 'status').map((c) => c.label.replace(' · Durum', '') + ' iptal edildi'), reason ? 'Gerekçe: ' + reason : null] });
  await store.putMany([...entries.map((e) => ['ledger', e]), ...rems.map((n) => ['notifications', n]), ...vdocs.map((d) => ['documents', d]), ...cn.map((n) => ['notifications', n]), ['audit', auditDoc(actor, 'reservation', res.id, res.no, 'cancel', changes, reason)]]);
  return { res, ledger: entries };
}

export async function setServiceStatus(store, actor, resId, serviceId, status) {
  need(can(actor, 'res.edit') || can(actor, 'ops.edit'), 'Durum değiştirme yetkiniz yok.');
  need(['pending', 'confirmed', 'completed'].includes(status), 'Geçersiz durum. İptal için iptal işlemini kullanın.');
  const r = store.get('reservations', resId); need(r && !r.draft, 'Taslak rezervasyonda önce kesinleştirme yapın.');
  need(canSeeRes(actor, r), 'Bu rezervasyona erişim yetkiniz yok.');
  const res = clone(r);
  const s = res.services.find((x) => x.id === serviceId); need(s && s.status !== 'cancelled', 'Hizmet bulunamadı veya iptal edilmiş.');
  if (s.type === 'tour' && s.tariffMissing && s.costSource !== 'admin' && status !== 'pending') throw new OpError('Eksik tarife: yönetici kontrolü tamamlanmadan onaylanamaz.');
  const old = s.status; s.status = status;
  res.rev = (res.rev || 0) + 1; res.updatedAt = nowISO(); res.updatedBy = actor.id;
  await store.put('reservations', res);
  const entries = syncLedger(store, res, actor, { reason: 'edit' });
  const rems = syncReminders(store, res);
  const vdocs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  const sn = notifyResponsible(store, actor, res, { key: `st|${res.id}|${res.rev}`, title: `${res.no} hizmet durumu değişti`, lines: [`${svcLabel(store, s)}: ${SERVICE_STATUS[old] || old} → ${SERVICE_STATUS[status] || status}`] });
  await store.putMany([...entries.map((e) => ['ledger', e]), ...rems.map((n) => ['notifications', n]), ...vdocs.map((d) => ['documents', d]), ...sn.map((n) => ['notifications', n]), ['audit', auditDoc(actor, 'reservation', res.id, res.no, 'update', [{ field: 'status', label: `${svcLabel(store, s)} · Durum`, old, new: status, serviceId }])]]);
  return res;
}

// Operasyon bilgisi (şoför, araç, onay no): mali alanlara dokunmaz
export async function saveOpsInfo(store, actor, resId, serviceId, patch) {
  need(can(actor, 'ops.edit') || can(actor, 'res.edit'), 'Operasyon bilgisi girme yetkiniz yok.');
  const r = store.get('reservations', resId); need(r, 'Rezervasyon bulunamadı.');
  need(canSeeRes(actor, r), 'Bu rezervasyona erişim yetkiniz yok.');
  const res = clone(r);
  const s = res.services.find((x) => x.id === serviceId); need(s, 'Hizmet bulunamadı.');
  const allowed = ['driverName', 'driverPhone', 'vehicle', 'confirmationNo', 'pickupTime', 'flightNo', 'flightTime', 'special', 'note'];
  const changes = [];
  for (const k of allowed) if (k in patch && patch[k] !== s[k]) { changes.push({ field: k, label: `${svcLabel(store, s)} · ${k}`, old: s[k] || '—', new: patch[k] || '—' }); s[k] = k === 'driverPhone' && patch[k] ? normPhone(patch[k]) : patch[k]; }
  if (!changes.length) return res;
  res.rev = (res.rev || 0) + 1; res.updatedAt = nowISO(); res.updatedBy = actor.id;
  await store.put('reservations', res);
  const rems = syncReminders(store, res);
  const vdocs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  const LBL = { driverName: 'Şoför', driverPhone: 'Şoför telefonu', vehicle: 'Araç', confirmationNo: 'Otel onay no', pickupTime: 'Alınış saati', flightNo: 'Uçuş no', flightTime: 'Uçuş saati', special: 'Özel istek', note: 'Not' };
  const on = notifyResponsible(store, actor, res, { key: `ops|${res.id}|${res.rev}`, title: `${res.no} operasyon bilgisi güncellendi`, lines: [svcLabel(store, s), ...changes.map((c) => `${LBL[c.field] || c.field}: ${c.new}`)] });
  await store.putMany([...rems.map((n) => ['notifications', n]), ...vdocs.map((d) => ['documents', d]), ...on.map((n) => ['notifications', n]), ['audit', auditDoc(actor, 'reservation', res.id, res.no, 'update', changes)]]);
  return res;
}

// ===================== Tahsilat, ödeme, iade, REST =====================
export async function savePayment(store, actor, input) {
  const def = PAYMENT_KINDS[input.kind]; need(def, 'Geçersiz işlem türü.');
  const own = input.kind === 'collection' && can(actor, 'fin.collect') && !can(actor, 'fin.manage');
  need(can(actor, 'fin.manage') || own, 'Bu mali işlemi girme yetkiniz yok.');
  const p = clone(input);
  need(p.party && p.party.type && p.party.id, 'İşlemin tarafını seçin.');
  need(def.parties.includes(p.party.type), 'Bu işlem türü için taraf uygun değil.');
  need(p.date, 'İşlem tarihini girin.');
  need(p.date <= todayISO(), 'Gelecek tarihli tahsilat/ödeme girilemez.');
  p.amount = num(p.amount); need(p.amount > 0, 'Tutar sıfırdan büyük olmalı.');
  need(p.currency, 'Para birimi seçin.');
  if (def.dir !== 'none') {
    need(p.accountId, 'Kasa veya banka hesabını seçin.');
    const acc = store.get('accounts', p.accountId); need(acc, 'Hesap bulunamadı.');
    need(acc.currency === p.currency, `${acc.name} hesabı ${acc.currency}; işlem para birimi ile aynı olmalı.`);
    need(p.method, 'Ödeme yöntemini seçin.');
  }
  p.allocations = (p.allocations || []).filter((a) => num(a.amount) > 0).map((a) => ({ ...a, amount: round2(num(a.amount)), rate: a.currency === p.currency ? 1 : num(a.rate) }));
  for (const a of p.allocations) {
    const res = store.get('reservations', a.resId); need(res, 'Dağıtılan rezervasyon bulunamadı.');
    if (own) need(canSeeRes(actor, res), `${res.no}: yalnızca kendi satışlarınızın tahsilatını girebilirsiniz.`);
    need(a.currency === res.currency, `${res.no} rezervasyonu ${res.currency}; borçtan düşülecek tutar bu para biriminde olmalı.`);
    if (a.currency !== p.currency) need(a.rate > 0, `${res.no}: farklı para biriminde tahsilat için dönüşüm kurunu girin.`);
  }
  if (own) need(p.allocations.length > 0, 'Tahsilatı en az bir rezervasyona bağlayın.');
  const consumed = consumedOf(p);
  need(consumed <= p.amount + EPS, `Dağıtım toplamı (${fmtMoney(consumed, p.currency)}) tahsilatı aşamaz.`);
  const tcmb = rateFor(store, p.currency, p.date);
  p.tcmb = tcmb ? { rate: tcmb.rate, rateDate: tcmb.rateDate, source: tcmb.source } : p.currency === 'TRY' ? { rate: 1, rateDate: p.date, source: 'TRY' } : null;
  p.id = uid(); p.no = await nextNo(store, def.dir === 'in' ? 'TH' : 'OD');
  p.createdAt = nowISO(); p.ts = p.createdAt; p.createdBy = actor.id; p.enteredAt = p.createdAt;
  p.partyName = partyName(store, p.party);
  await store.put('payments', p);
  const affected = [...new Set(p.allocations.map((a) => a.resId))];
  const entries = [];
  for (const id of affected) entries.push(...syncLedger(store, store.get('reservations', id), actor, { reason: 'payment', date: p.date }));
  const pn = [];
  if (p.kind === 'collection') for (const a of p.allocations) {
    const r = store.get('reservations', a.resId);
    const rcpt = r && store.get('users', r.responsibleId);
    if (rcpt && (can(rcpt, 'fin.collect') || can(rcpt, 'fin.view'))) pn.push(...notifyResponsible(store, actor, r, { key: `pay|${p.id}|${r.id}`, title: `${r.no} için tahsilat girildi`, lines: [`${fmtMoney(a.amount, a.currency)} · ${p.partyName} · ${fmtDate(p.date)}`] }));
  }
  await store.putMany([...entries.map((e) => ['ledger', e]), ...pn.map((n) => ['notifications', n]), ['audit', auditDoc(actor, 'payment', p.id, p.no, 'payment', [], `${def.label}: ${fmtMoney(p.amount, p.currency)} · ${p.partyName}${p.tcmb ? '' : ' · TCMB kuru bulunamadı'}`)]]);
  return { payment: p, ledger: entries, rateMissing: !p.tcmb };
}
export function partyName(store, party) {
  if (!party) return '';
  const m = { customer: ['customers', 'fullName'], agency: ['agencies', 'title'], supplier: ['suppliers', 'title'], concierge: ['concierges', 'fullName'] }[party.type];
  const d = m && store.get(m[0], party.id);
  return d ? d[m[1]] : party.name || '—';
}
export async function reversePayment(store, actor, paymentId, reason) {
  need(can(actor, 'fin.manage'), 'Ters kayıt yetkiniz yok.');
  need(String(reason || '').trim(), 'Ters kayıt gerekçesi girin.');
  const p = store.get('payments', paymentId); need(p, 'Kayıt bulunamadı.');
  need(!p.reversalOf, 'Ters kaydın ters kaydı yapılamaz.');
  need(!p.reversedBy, 'Bu kayıt zaten ters kayıtla düzeltilmiş.');
  const rev = { ...clone(p), id: uid(), no: p.no + '-T', reversalOf: p.id, reason, createdAt: nowISO(), ts: nowISO(), createdBy: actor.id, date: todayISO() < p.date ? p.date : todayISO() };
  rev.date = p.date; // ters kayıt orijinal işlem tarihini korur, giriş zamanı ayrı tutulur
  await store.putMany([['payments', rev], ['payments', { ...p, reversedBy: rev.id, reversedAt: rev.createdAt }]]);
  const ids = [...new Set([...(p.allocations || []).map((a) => a.resId), p.resId].filter(Boolean))];
  const entries = [];
  for (const id of ids) entries.push(...syncLedger(store, store.get('reservations', id), actor, { reason: 'payment' }));
  await store.putMany([...entries.map((e) => ['ledger', e]), ['audit', auditDoc(actor, 'payment', p.id, p.no, 'reversal', [], reason)]]);
  return rev;
}
// REST doğrulama: tedarikçinin müşteri adına tahsil ettiği tutar. FTS kasasına giriş YAPMAZ.
export async function verifyRest(store, actor, { resId, serviceId, date, amount, currency, rateToRes, rateToCost, note }) {
  need(can(actor, 'fin.manage'), 'REST doğrulama yetkiniz yok.');
  const res = store.get('reservations', resId); need(res && !res.draft, 'Kesinleşmiş rezervasyon bulunamadı.');
  const s = (res.services || []).find((x) => x.id === serviceId); need(s && s.type === 'tour' && s.rest && s.rest.has, 'Bu turda REST tanımlı değil.');
  need(s.status !== 'cancelled', 'İptal edilmiş hizmette REST doğrulanamaz.');
  amount = num(amount); need(amount > 0, 'Tahsil edilen REST tutarını girin.');
  need(date && date <= todayISO(), 'Tahsilat tarihini girin.');
  const cur = currency || s.rest.currency;
  const supplierId = s.rest.supplierId || s.supplierId; need(supplierId, 'REST tedarikçisi tanımlı değil.');
  const r = restOf(store, res).items.find((x) => x.serviceId === s.id);
  const warn = r && amount > r.remaining + EPS ? `Girilen tutar kalan REST'ten (${fmtMoney(r.remaining, r.currency)}) fazla.` : null;
  const toRes = cur === res.currency ? 1 : num(rateToRes) || (convert(store, 1, cur, res.currency, date) || {}).rate;
  const costCur = s.costCurrency || cur;
  const toCost = cur === costCur ? 1 : num(rateToCost) || (convert(store, 1, cur, costCur, date) || {}).rate;
  need(toRes > 0 && toCost > 0, 'Para birimi dönüşümü için kur bulunamadı; kuru elle girin.');
  const payer = res.channel === 'B2B' && res.payer === 'agency' ? { type: 'agency', id: res.agencyId } : { type: 'customer', id: res.customerId };
  const p = {
    id: uid(), no: await nextNo(store, 'RST'), kind: 'rest', party: { type: 'supplier', id: supplierId }, payerParty: payer, resId, serviceId, date, amount, currency: cur,
    customerApplied: { amount: round2(amount * toRes), currency: res.currency, rate: toRes }, supplierApplied: { amount: round2(amount * toCost), currency: costCur, rate: toCost },
    note: note || '', createdAt: nowISO(), ts: nowISO(), createdBy: actor.id, partyName: partyName(store, { type: 'supplier', id: supplierId }), allocations: [],
  };
  await store.put('payments', p);
  const entries = syncLedger(store, res, actor, { reason: 'payment', date });
  const vdocs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  await store.putMany([...entries.map((e) => ['ledger', e]), ...vdocs.map((d) => ['documents', d]), ['audit', auditDoc(actor, 'payment', p.id, p.no, 'rest-verify', [], `${fmtMoney(amount, cur)} REST doğrulandı · ${p.partyName}`)]]);
  return { payment: p, warning: warn };
}
export async function applyAdvance(store, actor, { party, currency, allocations, date }) {
  need(can(actor, 'fin.manage'), 'Avans mahsubu yetkiniz yok.');
  const allocs = (allocations || []).filter((a) => num(a.amount) > 0).map((a) => ({ ...a, amount: round2(num(a.amount)), rate: a.currency === currency ? 1 : num(a.rate) }));
  need(allocs.length, 'Mahsup edilecek rezervasyon ve tutar girin.');
  const p = { id: uid(), no: await nextNo(store, 'MHS'), kind: 'advance-apply', party, currency, amount: round2(allocs.reduce((a, x) => a + x.amount * (x.rate || 1), 0)), allocations: allocs, date: date || todayISO(), createdAt: nowISO(), ts: nowISO(), createdBy: actor.id, partyName: partyName(store, party) };
  await store.put('payments', p);
  const entries = [];
  for (const id of new Set(allocs.map((a) => a.resId))) entries.push(...syncLedger(store, store.get('reservations', id), actor, { reason: 'payment' }));
  await store.putMany([...entries.map((e) => ['ledger', e]), ['audit', auditDoc(actor, 'payment', p.id, p.no, 'payment', [], 'Avans mahsubu')]]);
  return p;
}

// ===================== Kasa, banka, gider =====================
export async function saveAccount(store, actor, data) {
  need(isAdmin(actor), 'Kasa ve banka hesaplarını yönetici tanımlar.');
  need(data.name && data.currency && data.type, 'Hesap adı, türü ve para birimini girin.');
  const ex = data.id ? store.get('accounts', data.id) : null;
  if (ex) need(ex.currency === data.currency, 'Hareket gören hesabın para birimi değiştirilemez.');
  const doc = { ...(ex || {}), ...data, id: (ex && ex.id) || uid(), opening: num(data.opening) || 0, createdAt: (ex && ex.createdAt) || nowISO() };
  await store.put('accounts', doc);
  return doc;
}
export async function saveTransfer(store, actor, data) {
  need(can(actor, 'fin.manage'), 'Virman yetkiniz yok.');
  const a = store.get('accounts', data.fromAccountId), b = store.get('accounts', data.toAccountId);
  need(a && b && a.id !== b.id, 'İki farklı hesap seçin.');
  const amountFrom = num(data.amountFrom); need(amountFrom > 0, 'Tutar girin.');
  const amountTo = a.currency === b.currency ? amountFrom : num(data.amountTo); need(amountTo > 0, 'Farklı para birimli virmanda giren tutarı yazın.');
  need(data.date && data.date <= todayISO(), 'Tarih girin.');
  const doc = { id: uid(), no: await nextNo(store, 'VRM'), date: data.date, fromAccountId: a.id, toAccountId: b.id, amountFrom, amountTo, currencyFrom: a.currency, currencyTo: b.currency, note: data.note || '', createdAt: nowISO(), createdBy: actor.id };
  await store.putMany([['transfers', doc], ['audit', auditDoc(actor, 'transfer', doc.id, doc.no, 'payment', [], `Virman: ${a.name} → ${b.name} (gelir/gider değildir)`)]]);
  return doc;
}
export async function saveExpense(store, actor, data) {
  need(can(actor, 'fin.manage'), 'Gider girme yetkiniz yok.');
  need(data.category, 'Gider kategorisi seçin.');
  const amount = num(data.amount); need(amount > 0, 'Tutar girin.');
  need(data.date && data.date <= todayISO(), 'Tarih girin.');
  const acc = store.get('accounts', data.accountId); need(acc, 'Ödemenin çıktığı kasa/banka hesabını seçin.');
  need(acc.currency === data.currency, 'Hesap ve gider para birimi aynı olmalı.');
  const tcmb = rateFor(store, data.currency, data.date);
  const doc = { id: uid(), no: await nextNo(store, 'GDR'), date: data.date, category: data.category, amount, currency: data.currency, accountId: acc.id, description: data.description || '', receipt: data.receipt || null, tcmb: tcmb ? { rate: tcmb.rate, rateDate: tcmb.rateDate } : null, createdAt: nowISO(), createdBy: actor.id };
  await store.putMany([['expenses', doc], ['audit', auditDoc(actor, 'expense', doc.id, doc.no, 'payment', [], `${data.category}: ${fmtMoney(amount, data.currency)}`)]]);
  return doc;
}
export async function reverseExpense(store, actor, id, reason) {
  need(can(actor, 'fin.manage'), 'Yetkiniz yok.');
  const x = store.get('expenses', id); need(x && !x.reversalOf && !x.reversedBy, 'Kayıt ters kayda uygun değil.');
  const rev = { ...x, id: uid(), no: x.no + '-T', reversalOf: x.id, reason, createdAt: nowISO(), createdBy: actor.id };
  await store.putMany([['expenses', rev], ['expenses', { ...x, reversedBy: rev.id }], ['audit', auditDoc(actor, 'expense', x.id, x.no, 'reversal', [], reason)]]);
}

// ===================== Kurlar =====================
export async function addManualRate(store, actor, data) {
  need(isAdmin(actor) || can(actor, 'fin.manage'), 'Manuel kur girişi yetkiniz yok.');
  need(FX_CURRENCIES.includes(data.currency), 'Para birimi seçin.');
  need(data.date && data.date <= todayISO(), 'Kur tarihini girin.');
  need(String(data.source || '').trim() && String(data.reason || '').trim(), 'Manuel kurda kaynak ve gerekçe zorunludur.');
  const id = `${data.currency}_${data.date}`;
  const ex = store.get('fxRates', id);
  need(!ex || ex.source !== 'TCMB', 'Bu tarihte TCMB kuru kayıtlı; kayıtlı kurlar değiştirilemez.');
  const vals = ['ForexBuying', 'ForexSelling', 'BanknoteBuying', 'BanknoteSelling'].reduce((o, k) => ({ ...o, [k]: num(data[k]) }), {});
  need(vals.ForexBuying > 0 || vals.ForexSelling > 0, 'En az döviz alış veya satış kurunu girin (sıfır kabul edilmez).');
  const doc = { id, currency: data.currency, date: data.date, unit: num(data.unit) || 1, ...vals, source: 'Manuel', sourceNote: data.source, reason: data.reason, by: actor.id, ts: nowISO() };
  await store.putMany([['fxRates', doc], ['fxEvents', { id: uid(), ts: nowISO(), type: 'manual', message: `${data.currency} ${data.date} manuel kur: ${data.source} – ${data.reason}`, by: actor.id }], ['audit', auditDoc(actor, 'fx', id, id, 'fx-manual', [], `${data.source} – ${data.reason}`)]]);
  return doc;
}
export async function importTcmb(store, actor, xmlText, sourceNote = 'TCMB XML dosyası') {
  need(isAdmin(actor) || can(actor, 'fin.manage'), 'Kur içe aktarma yetkiniz yok.');
  const parsed = parseTcmbXml(xmlText);
  const writes = [];
  let added = 0, existing = 0;
  for (const r of parsed.rates) {
    if (!FX_CURRENCIES.includes(r.currency)) continue;
    const id = `${r.currency}_${r.date}`;
    if (store.get('fxRates', id)) { existing++; continue; }
    writes.push(['fxRates', { id, ...r, source: 'TCMB', sourceNote, by: actor.id, ts: nowISO() }]);
    added++;
  }
  const msg = added ? `${parsed.date} tarihli TCMB kurları eklendi (${added} para birimi).` : `${parsed.date} tarihli kurlar zaten kayıtlı; yeni kur yok.`;
  writes.push(['fxEvents', { id: uid(), ts: nowISO(), type: added ? 'import' : 'not-published', message: msg, by: actor.id }]);
  await store.putMany(writes);
  return { date: parsed.date, added, existing, message: msg };
}
// TCMB'ye doğrudan bağlantı denemesi. Bağlantı hatası ile "yeni kur yayımlanmadı" ayrı kaydedilir.
export async function fetchTcmb(store, actor, fetcher = globalThis.fetch) {
  try {
    const r = await fetcher('https://www.tcmb.gov.tr/kurlar/today.xml', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    return { ok: true, ...(await importTcmb(store, actor, text, 'TCMB today.xml')) };
  } catch (e) {
    const msg = `TCMB bağlantı hatası: ${e && e.message ? e.message : e}. Kur sıfır kabul edilmedi; son yayımlanan kur kullanılmaya devam ediyor.`;
    const ev = { id: uid(), ts: nowISO(), type: 'connection-error', message: msg, by: actor ? actor.id : 'system' };
    const notices = systemNotices(store, { key: 'fx-error|' + todayISO(), to: 'admins', title: 'TCMB kur bağlantısı kurulamadı', message: msg });
    await store.putMany([['fxEvents', ev], ...notices.map((n) => ['notifications', n])]);
    return { ok: false, error: msg };
  }
}

// ===================== Belgeler =====================
export async function generateVouchers(store, actor, resId, { lang, showPrice } = {}) {
  need(can(actor, 'docs.create'), 'Belge oluşturma yetkiniz yok.');
  const res = store.get('reservations', resId); need(res, 'Rezervasyon bulunamadı.');
  need(canSeeRes(actor, res), 'Bu rezervasyona erişim yetkiniz yok.');
  need(!res.draft, 'Taslak rezervasyon için voucher oluşturulamaz; önce kesinleştirin.');
  if (showPrice && !can(actor, 'docs.priceToggle')) showPrice = false;
  const docs = await syncVouchers(store, actor, res, { create: true, lang, showPrice, nextNo: numberer(store) });
  await store.putMany([...docs.map((d) => ['documents', d]), ...docs.map((d) => ['audit', auditDoc(actor, 'document', d.id, d.no, d.versions.length > 1 ? 'document-update' : 'document', [], `${d.vtype} voucher`)])]);
  return docs;
}
export async function setVoucherOptions(store, actor, docId, { lang, showPrice }) {
  need(can(actor, 'docs.create'), 'Belge yetkiniz yok.');
  const d = store.get('documents', docId); need(d, 'Belge bulunamadı.');
  need(canSeeRes(actor, store.get('reservations', d.resId)), 'Bu belgeye erişim yetkiniz yok.');
  if (showPrice !== undefined && showPrice !== d.showPrice) need(can(actor, 'docs.priceToggle'), 'Satış fiyatı gösterimini değiştirme yetkiniz yok.');
  const res = store.get('reservations', d.resId);
  const next = { ...d, lang: lang || d.lang, showPrice: showPrice !== undefined ? !!showPrice : d.showPrice };
  await store.put('documents', next);
  const docs = await syncVouchers(store, actor, res, { create: false, nextNo: numberer(store) });
  await store.putMany(docs.map((x) => ['documents', x]));
  return store.get('documents', docId);
}
export async function createInvoice(store, actor, { resId, kind = 'invoice', partyType, lines, lang = 'tr', discount = 0, vatRate = 0, notes = '', date, force = false }) {
  need(can(actor, 'docs.create'), 'Belge oluşturma yetkiniz yok.');
  const res = store.get('reservations', resId); need(res, 'Rezervasyon bulunamadı.');
  need(canSeeRes(actor, res), 'Bu rezervasyona erişim yetkiniz yok.');
  need(!res.draft, 'Taslak rezervasyon için belge oluşturulamaz.');
  need(['invoice', 'proforma'].includes(kind), 'Belge türü seçin.');
  const L = (lines || []).filter((l) => l.include !== false);
  need(L.length, 'Belgeye en az bir satır ekleyin.');
  const used = servicesInOtherInvoices(store, res, kind, null);
  const dups = L.filter((l) => l.serviceId && used.has(l.serviceId));
  if (dups.length && !force) throw new OpError(`Bu hizmet(ler) başka bir ${kind === 'proforma' ? 'proforma' : 'invoice'} belgesinde zaten var: ${[...new Set(dups.map((l) => used.get(l.serviceId)))].join(', ')}`, { duplicates: dups });
  const party = partyType === 'agency' ? store.get('agencies', res.agencyId) : store.get('customers', res.customerId);
  need(party, 'Belge muhatabı bulunamadı.');
  const pinfo = partyType === 'agency'
    ? { type: 'agency', id: party.id, name: (party.invoice && party.invoice.title) || party.title, address: (party.invoice && party.invoice.address) || `${party.city || ''} ${party.country || ''}`.trim(), taxOffice: party.invoice && party.invoice.taxOffice, taxNo: party.invoice && party.invoice.taxNo }
    : { type: 'customer', id: party.id, name: (party.invoice && party.invoice.title) || party.fullName, address: (party.invoice && party.invoice.address) || party.country || '', taxOffice: party.invoice && party.invoice.taxOffice, taxNo: party.invoice && party.invoice.taxNo };
  const st = store.settings();
  const cleanLines = L.map((l) => ({ serviceId: l.serviceId || null, description: l.description, qty: Number(l.qty) || 1, unitPrice: round2(num(l.unitPrice) || 0), amount: round2((Number(l.qty) || 1) * (num(l.unitPrice) || 0)) }));
  const totals = invoiceTotals(cleanLines, discount, vatRate, st.finance.vatMode);
  const doc = { id: uid(), no: await nextNo(store, kind === 'proforma' ? 'PRF' : 'INV'), kind, resId, resNo: res.no, party: pinfo, partyType, basis: partyType === 'customer' && res.channel === 'B2B' ? 'customer-amount' : 'sale-price', date: date || todayISO(), lang, currency: res.currency, lines: cleanLines, ...totals, vatRate: Number(vatRate) || 0, notes, status: 'active', createdAt: nowISO(), createdBy: actor.id, ts: nowISO(), versions: [] };
  doc.versions = [{ v: 1, ts: doc.createdAt, by: actor.id, model: invoiceModel(store, doc), reason: 'Oluşturuldu' }];
  await store.putMany([['documents', doc], ['audit', auditDoc(actor, 'document', doc.id, doc.no, 'document', [], `${kind} · ${pinfo.name} · ${fmtMoney(doc.total, doc.currency)} (satış veya cari borç oluşturmaz)`)]]);
  return doc;
}
export async function convertProforma(store, actor, id) {
  need(can(actor, 'docs.create'), 'Belge yetkiniz yok.');
  const p = store.get('documents', id); need(p && p.kind === 'proforma' && p.status === 'active', 'Dönüştürülebilir proforma bulunamadı.');
  need(canSeeRes(actor, store.get('reservations', p.resId)), 'Bu belgeye erişim yetkiniz yok.');
  const inv = { ...clone(p), id: uid(), no: await nextNo(store, 'INV'), kind: 'invoice', fromProforma: p.no, date: todayISO(), createdAt: nowISO(), createdBy: actor.id, ts: nowISO() };
  inv.versions = [{ v: 1, ts: inv.createdAt, by: actor.id, model: invoiceModel(store, inv), reason: `${p.no} proformasından dönüştürüldü` }];
  await store.putMany([['documents', inv], ['documents', { ...p, status: 'converted', convertedTo: inv.no, updatedAt: nowISO() }], ['audit', auditDoc(actor, 'document', inv.id, inv.no, 'document', [], `${p.no} → ${inv.no} (yeni satış/tahsilat oluşmadı)`)]]);
  return inv;
}
export async function cancelDocument(store, actor, id, reason) {
  need(can(actor, 'docs.create'), 'Belge yetkiniz yok.');
  const d = store.get('documents', id); need(d && d.status === 'active', 'Belge bulunamadı.');
  need(canSeeRes(actor, store.get('reservations', d.resId)), 'Bu belgeye erişim yetkiniz yok.');
  const v = (d.versions || []).length + 1;
  const model = d.kind === 'voucher' ? { ...d.versions[d.versions.length - 1].model, cancelled: true } : invoiceModel(store, { ...d, status: 'cancelled' });
  await store.putMany([['documents', { ...d, status: 'cancelled', cancelReason: reason, versions: [...(d.versions || []), { v, ts: nowISO(), by: actor.id, model, reason: 'İptal: ' + (reason || '') }] }], ['audit', auditDoc(actor, 'document', d.id, d.no, 'cancel', [], reason)]]);
}

// ===================== Bildirimler =====================
export async function markNotification(store, actor, id, result, note = '') {
  const n = store.get('notifications', id); need(n, 'Bildirim bulunamadı.');
  need(isAdmin(actor) || n.toUserId === actor.id, 'Bu bildirimi yalnızca alıcısı veya yönetici işaretleyebilir.');
  if (n.status === 'sent' && result === 'sent') return n; // aynı bildirim ikinci kez gönderilmiş sayılmaz
  need(n.status !== 'cancelled', 'İptal edilmiş bildirim gönderilmez.');
  const now = nowISO();
  const next = { ...n, attempts: [...(n.attempts || []), { ts: now, by: actor.id, result, note }], updatedAt: now };
  if (result === 'sent') { next.status = 'sent'; next.sentAt = now; }
  if (result === 'failed') next.status = 'failed';
  if (result === 'opened') next.openedAt = now;
  if (result === 'read') { next.read = true; next.attempts = n.attempts || []; }
  await store.put('notifications', next);
  return next;
}

// ===================== Ayarlar =====================
export async function saveSettings(store, actor, patch, note) {
  need(isAdmin(actor), 'Ayarları yalnızca yönetici değiştirir.');
  const cur = store.settings();
  const next = { ...cur, ...patch, id: 'main' };
  await store.putMany([['settings', next], ['audit', auditDoc(actor, 'settings', 'main', null, 'settings', Object.keys(patch).map((k) => ({ field: k, label: k, old: '…', new: '…' })), note || '')]]);
  return next;
}
export { resFinance, b2bAmounts, invoiceBasis };

// Sunucu sürümüne özel işlemler (src/client/remote-ops.js sunucuya yönlendirir); yerel önizlemede yoktur.
export async function retryNotification() { throw new OpError('Otomatik WhatsApp gönderimi yalnızca sunucu sürümünde vardır.'); }
export async function sendDriverWhatsApp() { throw new OpError('Otomatik WhatsApp gönderimi yalnızca sunucu sürümünde vardır.'); }
