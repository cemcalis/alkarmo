// Zamanlanmış işler (Türkiye saati): WhatsApp gönderim kuyruğu, TCMB kurları, günlük yedek, oturum temizliği.
import * as ops from '../src/engine/ops.js';
import { parseTcmbXml } from '../src/engine/fx.js';
import { systemNotices, driverMessage } from '../src/engine/reminders.js';
import { can, isAdmin, canSeeRes } from '../src/engine/perms.js';
import { nowISO, todayISO, addDays, hashId, uid, fmtDate } from '../src/util.js';
import { buildMessage } from './whatsapp.js';
import { log } from './log.js';

const { OpError } = ops;
export const SYSTEM_ACTOR = { id: 'system', fullName: 'Sistem', role: 'admin', active: true, perms: {} };
const trNow = () => { const t = new Date(Date.now() + 3 * 3600000); return { date: t.toISOString().slice(0, 10), hm: t.toISOString().slice(11, 16), dow: t.getUTCDay() }; };
const plusMin = (iso, m) => new Date(new Date(iso).getTime() + m * 60000).toISOString();
const dow = (d) => new Date(d + 'T12:00:00Z').getUTCDay();

export function createJobs({ cfg, store, runner, db, wa, auth, backups }) {
  let timer = null;
  let dispatching = false;
  let kicked = false;
  const ran = new Map(); // iş anahtarı -> son çalıştığı dilim
  const state = { lastTcmb: null, lastDispatch: null, lastBackup: null, lastBackupError: null };

  // ---------------- WhatsApp kuyruğu ----------------
  async function sendOne(id) {
    let claimed = null;
    await runner.run('wa-claim', async (st) => {
      const n = st.get('notifications', id);
      if (!n || n.status !== 'planned') return;
      claimed = { ...n, status: 'sending', sendingAt: nowISO(), updatedAt: nowISO() };
      await st.put('notifications', claimed);
    });
    if (!claimed) return;
    let out;
    try {
      if (claimed.toUserId) {
        const u = store.get('users', claimed.toUserId);
        if (!u || u.active === false) throw Object.assign(new Error('Kullanıcı hesabı kapalı; eski numarasına gönderilmez.'), { cancel: true });
      }
      if (claimed.resId && claimed.serviceId && claimed.kind === 'reminder') {
        const r = store.get('reservations', claimed.resId);
        const s = r && (r.services || []).find((x) => x.id === claimed.serviceId);
        if (!r || r.draft || !s || s.status === 'cancelled' || s.status === 'completed') throw Object.assign(new Error('Hizmet iptal edildi veya tamamlandı; gönderilmedi.'), { cancel: true });
      }
      if (!claimed.toPhone) throw new Error('Alıcının WhatsApp numarası tanımlı değil.');
      const built = buildMessage(store, claimed);
      const r = await wa.send(claimed.toPhone, built, claimed.message);
      out = { ok: true, id: r.id };
    } catch (e) {
      out = { ok: false, error: e.message, transient: !!e.transient, cancel: !!e.cancel };
    }
    await runner.run('wa-result', async (st) => {
      const n = st.get('notifications', id);
      if (!n) return;
      const now = nowISO();
      const attempt = { ts: now, by: 'system', channel: 'api', result: out.ok ? 'sent' : 'failed', note: out.ok ? 'WhatsApp API mesajı kabul etti' : out.error };
      let next;
      if (out.ok) next = { ...n, status: 'sent', sentAt: now, wa: { id: out.id, status: 'accepted', at: now }, attempts: [...(n.attempts || []), attempt], updatedAt: now };
      else if (out.cancel) next = { ...n, status: 'cancelled', cancelledReason: out.error, updatedAt: now, log: [...(n.log || []), { ts: now, text: 'Gönderilmeyecek: ' + out.error }] };
      else {
        const tries = (n.autoTries || 0) + 1;
        if (out.transient && tries < cfg.whatsapp.maxAttempts) {
          const wait = [1, 5, 15, 30][tries - 1] || 30;
          next = { ...n, status: 'planned', autoTries: tries, nextAttemptAt: plusMin(now, wait), attempts: [...(n.attempts || []), attempt], updatedAt: now, log: [...(n.log || []), { ts: now, text: `Geçici hata; ${wait} dakika sonra yeniden denenecek (${tries}/${cfg.whatsapp.maxAttempts})` }] };
        } else next = { ...n, status: 'failed', autoTries: tries, failedAt: now, attempts: [...(n.attempts || []), attempt], updatedAt: now, log: [...(n.log || []), { ts: now, text: 'Gönderilemedi; panelden tekrar denenebilir' }] };
      }
      await st.put('notifications', next);
    });
  }

  async function dispatch() {
    if (!wa.ready || dispatching) return;
    dispatching = true;
    try {
      for (let round = 0; round < 5; round++) {
        kicked = false;
        const now = nowISO();
        const due = store.filter('notifications', (n) => n.status === 'planned' && n.dueAt <= now && (!n.nextAttemptAt || n.nextAttemptAt <= now))
          .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1)).slice(0, 25);
        for (const n of due) await sendOne(n.id);
        state.lastDispatch = nowISO();
        if (!kicked && due.length < 25) break;
      }
    } catch (e) { log.error('WhatsApp kuyruğu hatası', { err: e }); }
    finally { dispatching = false; }
  }
  function kickDispatch() { kicked = true; if (timer) setTimeout(() => dispatch().catch(() => {}), 50); }

  // Çökme vb. nedeniyle sonucu bilinmeyen gönderimler tekrar gönderilmez; başarısız sayılır ve panelde görünür
  async function recoverSending() {
    const lim = new Date(Date.now() - 5 * 60000).toISOString();
    const stale = store.filter('notifications', (n) => n.status === 'sending' && (n.sendingAt || '') < lim);
    if (!stale.length) return;
    await runner.run('wa-stale', async (st) => {
      const now = nowISO();
      for (const n of stale) await st.put('notifications', { ...n, status: 'failed', failedAt: now, updatedAt: now, log: [...(n.log || []), { ts: now, text: 'Gönderim sonucu alınamadı (sunucu yeniden başladı). Çift mesaj olmaması için otomatik tekrar denenmedi; kontrol edip tekrar deneyin.' }] });
    });
  }

  // Teslim durumu (webhook): gönderildi → teslim edildi → okundu; başarısızsa panelde görünür
  async function applyStatuses(list) {
    if (!list.length) return 0;
    let n = 0;
    await runner.run('wa-status', async (st) => {
      for (const s of list) {
        const doc = st.find('notifications', (x) => x.wa && x.wa.id === s.id);
        if (!doc) continue;
        const rank = { accepted: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
        const cur = doc.wa.status || 'accepted';
        if (s.status !== 'failed' && (rank[s.status] ?? 0) <= (rank[cur] ?? 0)) continue;
        const wa2 = { ...doc.wa, status: s.status, [`${s.status}At`]: s.ts, error: s.error || doc.wa.error || null };
        const next = s.status === 'failed'
          ? { ...doc, wa: wa2, status: 'failed', failedAt: s.ts, updatedAt: nowISO(), log: [...(doc.log || []), { ts: s.ts, text: 'WhatsApp teslim edemedi: ' + (s.error || 'bilinmeyen neden') }] }
          : { ...doc, wa: wa2, updatedAt: nowISO() };
        await st.put('notifications', next);
        n++;
      }
    });
    return n;
  }

  async function sendDriver({ actor, resId, serviceId }) {
    if (!(isAdmin(actor) || can(actor, 'ops.edit') || can(actor, 'res.edit'))) throw new OpError('Şoföre mesaj gönderme yetkiniz yok.');
    const res = store.get('reservations', resId);
    if (!res || !canSeeRes(actor, res)) throw new OpError('Rezervasyon bulunamadı.');
    const s = (res.services || []).find((x) => x.id === serviceId);
    if (!s || s.type !== 'transfer') throw new OpError('Transfer hizmeti bulunamadı.');
    if (s.status === 'cancelled') throw new OpError('İptal edilmiş transfer için şoföre mesaj gönderilmez.');
    if (!s.driverPhone) throw new OpError('Şoför telefonu girilmemiş; önce operasyon bilgisinden şoförü atayın.');
    if (!wa.ready) throw new OpError('Otomatik WhatsApp gönderimi kurulu değil; "Şoföre WhatsApp" ile elle gönderin.');
    const now = nowISO();
    const doc = {
      id: 'N' + hashId(`drv|${res.id}|${s.id}|${now}`), key: `drv|${res.id}|${s.id}|${now}`, ts: now, kind: 'driver', audience: 'driver', resId: res.id, resNo: res.no, serviceId: s.id,
      dueAt: now, toUserId: null, toPhone: s.driverPhone, toName: s.driverName || 'Şoför', title: `Transfer görevi · ${fmtDate(s.date)} ${s.pickupTime || ''}`.trim(),
      message: driverMessage(store, res, s), status: 'planned', attempts: [], log: [{ ts: now, text: `${actor.fullName} şoföre gönderimi başlattı` }], createdBy: actor.id,
    };
    await runner.run('driver-wa', (st) => st.put('notifications', doc));
    kickDispatch();
    return { ok: true, id: doc.id };
  }

  // ---------------- TCMB ----------------
  async function fetchXml(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FTS-Travel-CRM/1.0)', Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' }, signal: ctl.signal });
      if (r.status === 404) return { notPublished: true };
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (!/Tarih_Date/.test(text)) return { notPublished: true, html: true };
      return { text };
    } catch (e) { throw new Error(e.name === 'AbortError' ? 'zaman aşımı' : e.message); }
    finally { clearTimeout(t); }
  }
  async function importIfNew(xml, note, actor) {
    const parsed = parseTcmbXml(xml);
    const missing = parsed.rates.filter((r) => ['USD', 'EUR', 'GBP'].includes(r.currency) && !store.get('fxRates', `${r.currency}_${r.date}`));
    if (!missing.length) return { date: parsed.date, added: 0 };
    const { result } = await runner.run('tcmb-import', (st) => ops.importTcmb(st, actor, xml, note));
    return result;
  }
  async function syncTcmb({ actor = SYSTEM_ACTOR, manual = false } = {}) {
    const out = { ok: true, added: [], notPublished: [], errors: [], latest: null };
    try {
      const r = await fetchXml(`${cfg.tcmb.baseUrl}/today.xml`);
      if (r.notPublished) throw new Error('today.xml okunamadı');
      const x = await importIfNew(r.text, manual ? `TCMB today.xml (${actor.fullName})` : 'TCMB today.xml (otomatik)', actor);
      out.latest = x.date;
      if (x.added) out.added.push(x.date);
    } catch (e) { out.errors.push('today.xml: ' + e.message); }
    if (!out.errors.length) {
      for (let i = 1; i <= cfg.tcmb.backfillDays; i++) {
        const d = addDays(todayISO(), -i);
        if (dow(d) === 0 || dow(d) === 6) continue;
        if (store.get('fxRates', `USD_${d}`)) continue;
        const url = `${cfg.tcmb.baseUrl}/${d.slice(0, 4)}${d.slice(5, 7)}/${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(0, 4)}.xml`;
        try {
          const r = await fetchXml(url);
          if (r.notPublished) { out.notPublished.push(d); continue; }
          const x = await importIfNew(r.text, `TCMB arşivi ${fmtDate(d)}`, actor);
          if (x.added) out.added.push(x.date);
        } catch (e) { out.errors.push(`${fmtDate(d)}: ${e.message}`); break; }
      }
    }
    const now = trNow();
    if (out.errors.length) {
      out.ok = false;
      const msg = `TCMB bağlantı hatası: ${out.errors[0]}. Kur sıfır kabul edilmedi; son yayımlanan kur kullanılmaya devam ediyor.`;
      await runner.run('tcmb-error', async (st) => {
        await st.put('fxEvents', { id: uid(), ts: nowISO(), type: 'connection-error', message: msg, by: actor.id });
        const notices = systemNotices(st, { key: 'fx-error|' + todayISO(), to: 'admins', title: 'TCMB kur bağlantısı kurulamadı', message: msg });
        await st.putMany(notices.map((n) => ['notifications', n]));
      });
      out.message = msg;
    } else if (now.dow >= 1 && now.dow <= 5 && now.hm >= '16:30' && out.latest && out.latest < now.date) {
      const key = 'fx-np|' + now.date;
      if (!store.find('fxEvents', (e) => e.key === key)) {
        await runner.run('tcmb-np', (st) => st.put('fxEvents', { id: uid(), key, ts: nowISO(), type: 'not-published', message: `${fmtDate(now.date)} için TCMB yeni kur yayımlamadı (resmî tatil olabilir). Son yayımlanan ${fmtDate(out.latest)} kuru kullanılıyor.`, by: 'system' }));
      }
      out.message = `Bugün için yeni kur yayımlanmadı; son kur ${fmtDate(out.latest)}.`;
    } else out.message = out.added.length ? `${out.added.map(fmtDate).join(', ')} tarihli kurlar eklendi.` : `Kurlar güncel (son yayın ${out.latest ? fmtDate(out.latest) : '—'}).`;
    state.lastTcmb = { at: nowISO(), ...out };
    log.info('TCMB eşitlemesi', { ok: out.ok, added: out.added, errors: out.errors.slice(0, 2) });
    return out;
  }

  // ---------------- Zamanlayıcı ----------------
  function slot(key, when) { if (ran.get(key) === when) return false; ran.set(key, when); return true; }
  async function tick() {
    const t = trNow();
    try { await recoverSending(); } catch (e) { log.error('Gönderim kurtarma hatası', { err: e }); }
    if (wa.ready) await dispatch();
    if (cfg.tcmb.enabled) {
      const times = t.dow >= 1 && t.dow <= 5 ? ['09:05', '15:40', '16:10', '17:10'] : ['09:05'];
      for (const hm of times) if (t.hm >= hm && t.hm < addHm(hm, 20) && slot('tcmb|' + hm, t.date)) await syncTcmb().catch((e) => log.error('TCMB işi hatası', { err: e }));
    }
    if (cfg.backup.enabled && t.hm >= cfg.backup.time && t.hm < addHm(cfg.backup.time, 30) && slot('backup', t.date)) {
      try { state.lastBackup = await backups.create('auto'); state.lastBackupError = null; }
      catch (e) { state.lastBackupError = { at: nowISO(), error: e.message }; log.error('Otomatik yedek alınamadı', { err: e }); await notifyAdmins('backup-error|' + t.date, 'Otomatik yedek alınamadı', e.message); }
    }
    if (slot('cleanup', t.date + t.hm.slice(0, 2))) auth.cleanup().catch(() => {});
  }
  function addHm(hm, m) { const [h, mi] = hm.split(':').map(Number); const x = h * 60 + mi + m; return `${String(Math.floor(x / 60) % 24).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; }
  async function notifyAdmins(key, title, message) {
    await runner.run('admin-notice', async (st) => { const ns = systemNotices(st, { key, to: 'admins', title, message }); await st.putMany(ns.map((n) => ['notifications', n])); }).catch(() => {});
    kickDispatch();
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log.error('Zamanlayıcı hatası', { err: e })); }, 20000);
    timer.unref();
    setTimeout(() => {
      tick().catch(() => {});
      if (cfg.tcmb.enabled && store.count('users') > 0) syncTcmb().catch(() => {});
    }, 4000).unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  // Yeni sistem bildirimlerinde (ör. fiyat değişikliği uyarısı) kuyruk hemen çalışır
  runner.onCommit((changes) => { if (timer && wa.ready && changes.some((c) => c.c === 'notifications' && c.doc && c.doc.status === 'planned' && c.doc.dueAt <= nowISO())) kickDispatch(); });

  return { start, stop, tick, dispatch, kickDispatch, whatsappReady: () => wa.ready, syncTcmb, sendDriver, applyStatuses, recoverSending, state };
}
