// Arayüz için veri yardımcıları
import { app } from './app.js';
import { canSeeRes, canSeeCost, can, isAdmin } from '../engine/perms.js';
import { serviceDate, resFinance } from '../engine/finance.js';
import { todayISO, fmtDate, SERVICE_TYPES, matches, nowISO } from '../util.js';
import { buildXlsx } from '../render/xlsx.js';
import { saveFile } from './app.js';
import { toast } from './kit.jsx';
import { auditDoc } from '../engine/audit.js';
import { api } from '../client/api.js';

export const st = () => app.store;
export const me = () => app.user;
const NAME = { agency: ['agencies', 'title'], customer: ['customers', 'fullName'], supplier: ['suppliers', 'title'], concierge: ['concierges', 'fullName'], user: ['users', 'fullName'], tour: ['tours', 'name'] };
export function nameOf(kind, id, fallback = '—') {
  if (!id) return fallback;
  const m = NAME[kind];
  const d = m && st().get(m[0], id);
  return d ? d[m[1]] : fallback;
}
export function partyName(p) { return p ? nameOf(p.type, p.id, p.name || '—') : '—'; }
export const PARTY_TYPE = { customer: 'Müşteri', agency: 'Acente', supplier: 'Tedarikçi', concierge: 'Konsiyerj' };
export function guestOf(r) { return r.guestName || nameOf('customer', r.customerId, '—'); }
export function firstDate(r) {
  const ds = (r.services || []).filter((s) => s.status !== 'cancelled').map(serviceDate).filter(Boolean).sort();
  return ds[0] || (r.services || []).map(serviceDate).filter(Boolean).sort()[0] || null;
}
export function resStatus(r) {
  if (r.draft) return 'draft';
  const s = (r.services || []).map((x) => x.status);
  if (!s.length) return 'pending';
  if (s.every((x) => x === 'cancelled')) return 'cancelled';
  const live = s.filter((x) => x !== 'cancelled');
  if (live.every((x) => x === 'completed')) return 'completed';
  if (live.some((x) => x === 'pending')) return 'pending';
  return 'confirmed';
}
export function visibleRes(user = me()) { return st().filter('reservations', (r) => canSeeRes(user, r)); }
export function searchRes(q, user = me()) {
  return visibleRes(user).filter((r) => matches([r.no, guestOf(r), nameOf('agency', r.agencyId, ''), nameOf('concierge', r.conciergeId, ''), nameOf('user', r.responsibleId, ''), nameOf('user', r.createdBy, ''), ...(r.services || []).flatMap((s) => [s.hotelName, s.city, s.from, s.to, s.flightNo, nameOf('tour', s.tourId, ''), s.date, s.checkIn && fmtDate(s.checkIn), s.date && fmtDate(s.date)])].filter(Boolean).join(' '), q));
}
export function svcMain(s) {
  if (s.type === 'hotel') return s.hotelName || 'Otel';
  if (s.type === 'transfer') return `${s.from || '?'} → ${s.to || '?'}`;
  if (s.type === 'tour') return nameOf('tour', s.tourId, 'Tur');
  return s.description || 'Ek hizmet';
}
export function svcWhen(s) {
  if (s.type === 'hotel') return s.checkIn ? `${fmtDate(s.checkIn)} – ${fmtDate(s.checkOut)}` : '—';
  if (s.type === 'transfer') return s.date ? `${fmtDate(s.date)} ${s.pickupTime || ''}`.trim() : '—';
  if (s.type === 'tour') return s.date ? `${fmtDate(s.date)} ${s.pickupTime || ''}`.trim() : '—';
  return '';
}
export function paxOf(s) {
  if (s.type === 'transfer') return Number(s.pax) || 0;
  return (Number(s.adults) || 0) + (Number(s.children) || 0);
}
export function myDueNotifications(user = me()) {
  const now = nowISO();
  const mine = (n) => (isAdmin(user) ? true : n.toUserId === user.id);
  // Otomatik gönderimde elle gönderilecek bir şey kalmaz; dikkat isteyen başarısız gönderimlerdir
  if (app.server && app.caps && app.caps.whatsapp) return st().filter('notifications', (n) => n.status === 'failed' && mine(n));
  return st().filter('notifications', (n) => n.status === 'planned' && n.dueAt <= now && mine(n));
}
export function financeCached(r) { return resFinance(st(), r); }

// Dışa aktarma: kullanıcının göremediği sütunlar dosyaya da girmez
export async function exportSheets(filename, sheets, { sensitive = [] } = {}) {
  const u = me();
  if (!can(u, 'export')) { toast('Dışa aktarma yetkiniz yok.', 'warn'); return false; }
  const allowed = (key) => {
    if (key === 'cost') return can(u, 'price.cost') || can(u, 'price.tourCost');
    if (key === 'tourCost') return can(u, 'price.tourCost');
    if (key === 'profit') return can(u, 'price.profit');
    return true;
  };
  const clean = sheets.map((sh) => {
    const keep = sh.columns.map((c, i) => [c, i]).filter(([c]) => !c.sensitive || allowed(c.sensitive));
    return { ...sh, columns: keep.map(([c]) => c), rows: sh.rows.map((r) => keep.map(([, i]) => r[i])) };
  });
  const blob = buildXlsx(clean);
  const ok = await saveFile(filename, blob, toast);
  if (ok && app.server) await api.post('/api/audit/export', { filename, note: clean.map((s) => s.name).join(', ') }).catch(() => {});
  else if (ok) await st().put('audit', auditDoc(u, 'export', filename, filename, 'export', [], `${clean.map((s) => s.name).join(', ')}`));
  return ok;
}
export { canSeeCost, can, isAdmin, todayISO, SERVICE_TYPES };
