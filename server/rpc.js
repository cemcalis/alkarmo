// İzinli işlem listesi: istemci yalnızca buradaki işlemleri çağırabilir. Her işlem iş kurallarındaki yetki
// kontrolünden geçer (src/engine/ops.js), girdiler temizlenir, sonuç ve değişiklikler kullanıcıya göre gizlenir.
import * as ops from '../src/engine/ops.js';
import { ROLES, PERM_DEFS, isAdmin, can, canSeeRes } from '../src/engine/perms.js';
import { uid, nowISO } from '../src/util.js';
import { viewer, redact } from './redact.js';
import { HttpError } from './http.js';

const { OpError } = ops;
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v, max = 200) => (Array.isArray(v) ? v.slice(0, max) : []);
const str = (v, max = 4000) => (v == null ? '' : String(v).slice(0, max));
const boolMap = (v) => Object.fromEntries(Object.entries(obj(v)).slice(0, 50).map(([k, x]) => [String(k).slice(0, 40), !!x]));
const PERM_KEYS = new Set(PERM_DEFS.map((p) => p[1]));
const cleanPerms = (p) => Object.fromEntries(Object.entries(obj(p)).filter(([k]) => PERM_KEYS.has(k)).map(([k, v]) => [k, !!v]));
const cleanRole = (r) => (Object.prototype.hasOwnProperty.call(ROLES, r) ? r : 'sales');
const SETTINGS_KEYS = ['company', 'fx', 'reminders', 'docs', 'finance', 'whatsapp'];

function sizeGuard(v, maxBytes = 400000) {
  const n = JSON.stringify(v === undefined ? null : v).length;
  if (n > maxBytes) throw new OpError('Gönderilen kayıt çok büyük. Ek dosyaları "Ekler" bölümünden yükleyin.');
}

async function cleanReceipt(rec, { user, db }) {
  if (!rec || !rec.fileId) return null;
  const { rows } = await db.query('SELECT id, name, mime, size, created_by FROM file_blobs WHERE id = $1', [String(rec.fileId)]);
  const r = rows[0];
  if (!r || !(r.created_by === user.id || isAdmin(user))) return null;
  return { id: str(rec.id, 24) || uid(8), name: r.name, size: r.size, type: r.mime, fileId: r.id, ts: rec.ts || nowISO(), by: user.id };
}

async function cleanAttachments(list, { user, db, original }) {
  const prev = new Set(((original && original.attachments) || []).map((a) => a.fileId).filter(Boolean));
  const items = arr(list, 30).filter((a) => a && a.fileId);
  const fresh = items.map((a) => String(a.fileId)).filter((id) => !prev.has(id));
  const ok = new Set(prev);
  if (fresh.length) {
    const { rows } = await db.query('SELECT id, created_by FROM file_blobs WHERE id = ANY($1::text[])', [fresh]);
    for (const r of rows) if (r.created_by === user.id || isAdmin(user)) ok.add(r.id);
  }
  return items.filter((a) => ok.has(String(a.fileId))).map((a) => ({
    id: str(a.id, 24) || uid(8), name: str(a.name || 'dosya', 160), size: Number(a.size) || 0, type: str(a.type, 100), fileId: String(a.fileId), ts: a.ts || nowISO(), by: a.by || user.id,
  }));
}

function shapeDup(ctx, details) {
  if (!details || !Array.isArray(details.duplicates)) return details;
  return { duplicates: details.duplicates.map((d) => (d && d.fullName !== undefined ? (ctx.seesCustomer(d) ? { id: d.id, fullName: d.fullName, visible: true } : { id: null, fullName: 'Başka personele ait müşteri kaydı', visible: false }) : d)) };
}

export function createRpc({ store, runner, db, auth, cfg, jobs }) {
  // def: { prepare(args, ctx) -> args, result(r, R, ctx), after(r, ctx), direct(ctx, args) }
  const R1 = (coll) => (r, R) => R(coll, r);
  const OPS = {
    saveReservation: {
      async prepare([input, opts], c) {
        const r = { ...obj(input) };
        sizeGuard(r);
        r.services = arr(r.services, 40).map(obj);
        const original = r.id ? store.get('reservations', r.id) : null;
        r.attachments = await cleanAttachments(r.attachments, { ...c, original });
        return [r, { finalize: !!obj(opts).finalize, acceptCost: boolMap(obj(opts).acceptCost) }];
      },
      result: (r, R) => ({ res: R('reservations', r.res), validation: r.validation }),
    },
    correctCost: { result: R1('reservations') },
    cancelServices: { prepare: ([resId, items, o]) => [str(resId, 40), arr(items, 40).map(obj), obj(o)], result: (r, R) => ({ res: R('reservations', r.res) }) },
    setServiceStatus: { result: R1('reservations') },
    saveOpsInfo: { prepare: ([a, b, patch]) => [str(a, 40), str(b, 40), obj(patch)], result: R1('reservations') },
    savePayment: { prepare: async ([p], c) => { sizeGuard(p, 100000); const x = { ...obj(p) }; x.receipt = await cleanReceipt(x.receipt, c); return [x]; }, result: (r, R) => ({ payment: R('payments', r.payment), rateMissing: r.rateMissing }) },
    reversePayment: { result: R1('payments') },
    verifyRest: { prepare: ([p]) => [obj(p)], result: (r, R) => ({ payment: R('payments', r.payment), warning: r.warning }) },
    applyAdvance: { prepare: ([p]) => [obj(p)], result: R1('payments') },
    saveAccount: { prepare: ([d]) => [obj(d)], result: R1('accounts') },
    saveTransfer: { prepare: ([d]) => [obj(d)], result: R1('transfers') },
    saveExpense: { prepare: async ([d], c) => { const x = { ...obj(d) }; x.receipt = await cleanReceipt(x.receipt, c); return [x]; }, result: R1('expenses') },
    reverseExpense: { result: () => ({ ok: true }) },
    addManualRate: { prepare: ([d]) => [obj(d)], result: (r) => r },
    importTcmb: { prepare: ([xml, note]) => [str(xml, 2000000), str(note, 200) || 'TCMB XML dosyası'], result: (r) => r },
    generateVouchers: { prepare: ([id, o]) => [str(id, 40), obj(o)], result: (r, R) => r.map((d) => R('documents', d)) },
    setVoucherOptions: { prepare: ([id, o]) => [str(id, 40), obj(o)], result: R1('documents') },
    createInvoice: { prepare: ([d]) => { sizeGuard(d, 200000); return [obj(d)]; }, result: R1('documents') },
    convertProforma: { result: R1('documents') },
    cancelDocument: { result: () => ({ ok: true }) },
    markNotification: { result: R1('notifications') },
    saveSettings: {
      prepare([patch, note]) {
        const p = obj(patch);
        const out = {};
        for (const k of SETTINGS_KEYS) if (p[k] && typeof p[k] === 'object' && !Array.isArray(p[k])) out[k] = p[k];
        if ('panelUrl' in p && !cfg.publicUrl) out.panelUrl = str(p.panelUrl, 300);
        if (out.company && out.company.logo && String(out.company.logo).length > 450000) throw new OpError('Logo dosyası çok büyük; 300 KB altında bir görsel seçin.');
        sizeGuard(out, 600000);
        return [out, str(note, 200)];
      },
      result: (r) => r,
    },
    createUser: {
      prepare: ([d]) => { const x = obj(d); return [{ fullName: str(x.fullName, 120), username: str(x.username, 40), password: str(x.password, 200), role: cleanRole(x.role), perms: cleanPerms(x.perms), whatsapp: str(x.whatsapp, 40) }]; },
      result: R1('users'),
    },
    updateUser: {
      prepare: ([id, patch]) => { const x = obj(patch); const out = {}; if ('fullName' in x) out.fullName = str(x.fullName, 120); if ('whatsapp' in x) out.whatsapp = str(x.whatsapp, 40); if ('role' in x) out.role = cleanRole(x.role); if ('perms' in x) out.perms = cleanPerms(x.perms); return [str(id, 40), out]; },
      result: R1('users'),
      async after(r, c) { if (c.prev && c.prev.role !== r.role) await auth.revokeUser(r.id, { reason: 'Rol değişti' }); },
      before: (args) => ({ prev: store.get('users', args[0]) }),
    },
    resetPassword: {
      prepare: ([id, pw]) => [str(id, 40), str(pw, 200)],
      result: () => ({ ok: true }),
      async after(r, c) { await auth.revokeUser(c.args[0], { exceptId: c.args[0] === c.user.id ? c.sess.id : null, reason: 'Şifre sıfırlandı' }); },
    },
    setLink: {
      prepare: ([id, action]) => [str(id, 40), ['regenerate', 'disable', 'enable'].includes(action) ? action : 'enable'],
      result: R1('users'),
      async after(r, c) { if (c.args[1] !== 'enable') await auth.revokeUser(c.args[0], { reason: 'Giriş bağlantısı değişti' }); },
    },
    setUserActive: {
      prepare: ([id, active, o]) => [str(id, 40), !!active, { transferTo: obj(o).transferTo ? str(obj(o).transferTo, 40) : null }],
      result: () => ({ ok: true }),
      async after(r, c) { if (!c.args[1]) await auth.revokeUser(c.args[0], { reason: 'Hesap kapatıldı' }); },
    },
    transferReservations: { prepare: ([o]) => { const x = obj(o); return [{ fromUserId: str(x.fromUserId, 40), toUserId: str(x.toUserId, 40), resIds: arr(x.resIds, 2000).map((v) => str(v, 40)) }]; }, result: (r) => r.map((x) => ({ id: x.id, no: x.no })) },
    saveAgency: { prepare: ([d]) => [obj(d)], result: R1('agencies') },
    saveConcierge: { prepare: ([d]) => [obj(d)], result: R1('concierges') },
    saveCustomer: { prepare: ([d, o]) => [obj(d), { allowDuplicate: !!obj(o).allowDuplicate }], result: R1('customers') },
    saveSupplier: { prepare: ([d]) => [obj(d)], result: R1('suppliers') },
    saveTour: { prepare: ([d]) => [obj(d)], result: R1('tours') },
    saveSeason: { prepare: ([d]) => [obj(d)], result: R1('seasons') },
    saveTariff: { prepare: ([d]) => { sizeGuard(d, 300000); return [obj(d)]; }, result: R1('tariffs') },
    applyTariffChange: { prepare: ([id, from, patch, reason]) => [str(id, 40), str(from, 7), obj(patch), str(reason, 500)], result: (r, R, ctx) => ({ tariff: R('tariffs', r.tariff), changes: ctx.tourCost ? r.changes : r.changes.filter((x) => !String(x.path).startsWith('buy')) }) },
    // --- Sunucuya özel işlemler ---
    retryNotification: {
      server: async (st, actor, id) => {
        const n = st.get('notifications', id);
        if (!n) throw new OpError('Bildirim bulunamadı.');
        const resOk = n.resId && canSeeRes(actor, st.get('reservations', n.resId));
        if (!(isAdmin(actor) || n.toUserId === actor.id || ((n.audience === 'customer' || n.audience === 'driver') && resOk))) throw new OpError('Bu bildirimi yalnızca alıcısı veya yönetici yeniden gönderebilir.');
        if (!jobs.whatsappReady()) throw new OpError('Otomatik WhatsApp gönderimi kurulu değil; "WhatsApp\'ta aç" ile elle gönderin.');
        if (!['failed', 'planned'].includes(n.status)) throw new OpError(n.status === 'sent' ? 'Bu bildirim zaten gönderildi; tekrar gönderilmez.' : 'Bu bildirim gönderilmeyecek olarak işaretli.');
        const now = nowISO();
        const next = { ...n, status: 'planned', dueAt: n.dueAt > now ? now : n.dueAt, nextAttemptAt: null, autoTries: 0, updatedAt: now, log: [...(n.log || []), { ts: now, text: `Yeniden gönderim istendi (${actor.fullName})` }] };
        await st.put('notifications', next);
        return next;
      },
      prepare: ([id]) => [str(id, 40)],
      result: R1('notifications'),
      after: () => jobs.kickDispatch(),
    },
    fetchTcmb: {
      direct: async (c) => {
        if (!(isAdmin(c.user) || can(c.user, 'fin.manage'))) throw new OpError('Kur güncelleme yetkiniz yok.');
        return jobs.syncTcmb({ actor: c.user, manual: true });
      },
    },
    sendDriverWhatsApp: {
      direct: async (c, [resId, serviceId]) => jobs.sendDriver({ actor: c.user, resId: str(resId, 40), serviceId: str(serviceId, 40) }),
    },
  };

  async function call(name, rawArgs, { user, sess }) {
    const def = Object.prototype.hasOwnProperty.call(OPS, name) ? OPS[name] : null;
    if (!def) throw new HttpError(404, 'Bilinmeyen işlem: ' + name);
    const c = { user, sess, db, store, cfg };
    let args = Array.isArray(rawArgs) ? rawArgs.slice(0, 8) : [];
    if (def.direct) {
      const result = await def.direct(c, args);
      return { result, changes: [] };
    }
    if (def.prepare) args = await def.prepare(args, c);
    c.args = args;
    if (def.before) Object.assign(c, def.before(args));
    const fn = def.server || ops[name];
    if (typeof fn !== 'function') throw new HttpError(404, 'Bilinmeyen işlem: ' + name);
    let out;
    try {
      out = await runner.run(name, (st) => {
        const actor = st.get('users', user.id);
        if (!actor || actor.active === false) throw new HttpError(401, 'Hesap artık etkin değil.', { code: 'unauthorized' });
        return fn(st, actor, ...args);
      });
    } catch (e) {
      if (e && e.name === 'OpError' && e.details) {
        const ctx = viewer(store, store.get('users', user.id) || user);
        e.details = shapeDup(ctx, e.details);
      }
      throw e;
    }
    if (def.after) await def.after(out.result, c);
    const me = store.get('users', user.id) || user;
    const ctx = viewer(store, me);
    const Rf = (coll, d) => redact(ctx, coll, d);
    const result = def.result ? def.result(out.result, Rf, ctx) : { ok: true };
    const changes = [];
    for (const ch of out.changes) {
      if (ch.c === 'counters' || ch.c === 'files') continue;
      const now = ch.doc ? Rf(ch.c, ch.doc) : null;
      if (now) changes.push([ch.seq, ch.c, ch.id, now]);
      else if (ch.prev && Rf(ch.c, ch.prev)) changes.push([ch.seq, ch.c, ch.id, null]);
    }
    return { result, changes };
  }

  return { call, names: Object.keys(OPS) };
}
