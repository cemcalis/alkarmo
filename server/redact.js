// Kullanıcıya göre görünürlük ve alan gizleme. Gizli alanlar sunucudan hiç çıkmaz: ekran, rapor, Excel ve PDF
// istemcide üretildiği için kullanıcının göremediği bilgi bu çıktılara da giremez (talep dosyası 1. bölüm).
import { can, isAdmin } from '../src/engine/perms.js';
import { COLLECTIONS } from '../src/store.js';

const COST_FIELDS = ['cost', 'costCurrency', 'costSource', 'costMonth', 'costHistory', 'costProposal', 'costReason'];
const AUDIT_LIMIT_ADMIN = 1500;
const AUDIT_LIMIT_STAFF = 400;
const NOTIF_DAYS = 120;

export function viewer(store, user) {
  const admin = isAdmin(user);
  const resAll = admin || can(user, 'res.all');
  const finView = admin || can(user, 'fin.view');
  const finAny = finView || can(user, 'fin.collect') || can(user, 'fin.manage') || can(user, 'fin.reports');
  const finBooks = finView || can(user, 'fin.manage') || can(user, 'fin.reports');
  const cost = can(user, 'price.cost');
  const tourCost = can(user, 'price.tourCost');
  const visRes = new Map();
  let custIds = null;
  const ctx = {
    store, user, admin, resAll, finView, finAny, finBooks, cost, tourCost,
    seesRes(r) {
      if (!r) return false;
      if (resAll) return true;
      return r.createdBy === user.id || r.responsibleId === user.id;
    },
    seesResId(id) {
      if (!id) return false;
      if (visRes.has(id)) return visRes.get(id);
      const v = ctx.seesRes(store.get('reservations', id));
      visRes.set(id, v);
      return v;
    },
    custSet() {
      if (!custIds) {
        custIds = new Set();
        for (const r of store.all('reservations')) if (r.customerId && ctx.seesRes(r)) custIds.add(r.customerId);
      }
      return custIds;
    },
    seesCustomer(c) {
      if (!c) return false;
      if (resAll) return true;
      return c.ownerId === user.id || c.createdBy === user.id || ctx.custSet().has(c.id);
    },
    costType(t) { return t === 'tour' ? tourCost : cost; },
    svcType(resId, svcId) {
      const r = store.get('reservations', resId);
      const s = r && (r.services || []).find((x) => x.id === svcId);
      return s ? s.type : null;
    },
  };
  return ctx;
}

function redactService(ctx, s) {
  if (ctx.costType(s.type)) return s;
  const x = { ...s };
  for (const f of COST_FIELDS) delete x[f];
  if (x.cancel) { x.cancel = { ...x.cancel }; delete x.cancel.penalty; delete x.cancel.penaltyCurrency; }
  x.costHidden = true;
  return x;
}

function redactUser(ctx, u) {
  const twoFA = { enabled: !!(u.twoFA && u.twoFA.enabled), enabledAt: (u.twoFA && u.twoFA.enabledAt) || null };
  if (ctx.admin || u.id === ctx.user.id) {
    const x = { ...u, twoFA };
    delete x.pass;
    return x;
  }
  return { id: u.id, fullName: u.fullName, role: u.role, active: u.active };
}

function redactTariff(ctx, t) {
  if (ctx.tourCost) return t;
  const months = {};
  for (const [ym, m] of Object.entries(t.months || {})) months[ym] = { ...m, buy: { adult: null, child: null, group: null } };
  const history = (t.history || []).map((h) => ({ ...h, changes: (h.changes || []).filter((c) => !String(c.path || '').startsWith('buy')) }));
  return { ...t, months, history, buyHidden: true };
}

function seesLedger(ctx, e) {
  if (!e.resId) return ctx.finView;
  if (!ctx.seesResId(e.resId)) return false;
  if (e.account && e.account.type === 'supplier') {
    const t = e.serviceId ? ctx.svcType(e.resId, e.serviceId) : null;
    return t ? ctx.costType(t) : ctx.cost && ctx.tourCost;
  }
  return true;
}

function redactPayment(ctx, p) {
  if (ctx.finView) return p;
  const allocs = p.allocations || [];
  const ids = [...allocs.map((a) => a.resId), p.resId].filter(Boolean);
  if (!ids.some((id) => ctx.seesResId(id))) return null;
  if (p.party && p.party.type === 'supplier' && p.kind !== 'rest') return null;
  const vis = allocs.filter((a) => ctx.seesResId(a.resId));
  if (vis.length === allocs.length) return p;
  // Toplu ödemenin yalnızca görülebilen rezervasyonlara düşen kısmı gösterilir
  const amount = Math.round(vis.reduce((a, x) => a + x.amount * (x.rate || 1), 0) * 100) / 100;
  return { ...p, allocations: vis, amount, partialView: true };
}

function seesAudit(ctx, a) {
  if (ctx.admin) return true;
  const st = ctx.store;
  if (a.entity === 'reservation') return ctx.seesResId(a.entityId);
  if (a.entity === 'customer') return ctx.seesCustomer(st.get('customers', a.entityId));
  if (a.entity === 'document') { const d = st.get('documents', a.entityId); return !!d && ctx.seesResId(d.resId); }
  if (a.entity === 'payment') { const p = st.get('payments', a.entityId); return ctx.finView || (!!p && !!redactPayment(ctx, p)); }
  if (a.entity === 'user') return a.entityId === ctx.user.id;
  return false;
}
function redactAudit(ctx, a) {
  if (!seesAudit(ctx, a)) return null;
  if (ctx.admin) return a;
  const changes = (a.changes || []).map((c) => {
    if (c.sensitive !== 'cost') return c;
    const t = c.serviceId && a.entity === 'reservation' ? ctx.svcType(a.entityId, c.serviceId) : null;
    const ok = t ? ctx.costType(t) : ctx.cost && ctx.tourCost;
    return ok ? c : { ...c, old: 'gizli', new: 'gizli' };
  });
  const note = a.action === 'cost-correction' && !(ctx.cost && ctx.tourCost) ? '' : a.note;
  return { ...a, changes, note };
}

function seesNotification(ctx, n) {
  if (ctx.admin) return true;
  if (n.toUserId && n.toUserId === ctx.user.id) return true;
  if ((n.audience === 'customer' || n.audience === 'driver') && n.resId && ctx.seesResId(n.resId)) return true;
  return false;
}

function redactDocument(ctx, d) {
  if (!ctx.seesResId(d.resId)) return null;
  const vs = d.versions || [];
  if (vs.length <= 1) return d;
  // Eski sürümlerin içeriği istenince yüklenir (geçmiş kayıtlar bölümü)
  return { ...d, versions: vs.map((v, i) => (i === vs.length - 1 ? v : { v: v.v, ts: v.ts, by: v.by, reason: v.reason, lazy: true })) };
}

export function redact(ctx, coll, doc) {
  if (!doc) return null;
  switch (coll) {
    case 'counters': case 'files': return null;
    case 'settings': return doc;
    case 'users': return redactUser(ctx, doc);
    case 'customers': return ctx.seesCustomer(doc) ? doc : null;
    case 'reservations': return ctx.seesRes(doc) ? { ...doc, services: (doc.services || []).map((s) => redactService(ctx, s)) } : null;
    case 'tariffs': return redactTariff(ctx, doc);
    case 'documents': return redactDocument(ctx, doc);
    case 'ledger': return seesLedger(ctx, doc) ? doc : null;
    case 'payments': return redactPayment(ctx, doc);
    case 'accounts': return ctx.finAny ? doc : null;
    case 'transfers': case 'expenses': return ctx.finBooks ? doc : null;
    case 'notifications': return seesNotification(ctx, doc) ? doc : null;
    case 'audit': return redactAudit(ctx, doc);
    default: return doc; // agencies, concierges, suppliers, tours, seasons, fxRates, fxEvents
  }
}

const desc = (k) => (a, b) => (a[k] < b[k] ? 1 : a[k] > b[k] ? -1 : 0);

export function bootstrap(store, user) {
  const ctx = viewer(store, user);
  const data = {};
  const since = new Date(Date.now() - NOTIF_DAYS * 86400000).toISOString();
  for (const c of COLLECTIONS) {
    if (c === 'counters' || c === 'files') { data[c] = []; continue; }
    let list = store.all(c);
    if (c === 'notifications') list = list.filter((n) => ['planned', 'failed', 'sending'].includes(n.status) || (n.dueAt || n.ts || '') >= since);
    if (c === 'fxEvents') list = list.sort(desc('ts')).slice(0, 300);
    const out = [];
    if (c === 'audit') {
      const lim = ctx.admin ? AUDIT_LIMIT_ADMIN : AUDIT_LIMIT_STAFF;
      for (const a of list.sort(desc('ts'))) { const r = redact(ctx, c, a); if (r) out.push(r); if (out.length >= lim) break; }
    } else for (const d of list) { const r = redact(ctx, c, d); if (r) out.push(r); }
    data[c] = out;
  }
  return data;
}

// İşlem geçmişi sorgusu (eski kayıtlar istemciye toplu gönderilmez)
export function queryAudit(store, user, { entity, entityId, userId, from, to, q, limit = 200, before } = {}) {
  const ctx = viewer(store, user);
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
  const needle = q ? String(q).toLocaleLowerCase('tr') : '';
  const out = [];
  for (const a of store.all('audit').sort(desc('ts'))) {
    if (before && a.ts >= before) continue;
    if (entity && a.entity !== entity) continue;
    if (entityId && a.entityId !== entityId) continue;
    if (userId && a.userId !== userId) continue;
    if (from && a.ts.slice(0, 10) < from) continue;
    if (to && a.ts.slice(0, 10) > to) continue;
    const r = redact(ctx, 'audit', a);
    if (!r) continue;
    if (needle) {
      const hay = [r.userName, r.entityNo, r.note, r.action, ...(r.changes || []).map((c) => `${c.label} ${c.old} ${c.new}`)].join(' ').toLocaleLowerCase('tr');
      if (!hay.includes(needle)) continue;
    }
    out.push(r);
    if (out.length >= lim) break;
  }
  return out;
}

export function redactValue(ctx, coll, doc) { return redact(ctx, coll, doc); }
