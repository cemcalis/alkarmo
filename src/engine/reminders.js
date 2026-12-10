// WhatsApp hatırlatmaları ve sistem bildirimleri
// Plan: her hizmet için gerçekleşme tarihinden 2 ve 1 gün önce, Türkiye saatiyle ayarlanan saatte.
import { addDays, trDateTimeToISO, nowISO, hashId, fmtDate, weekdayTR, fmtPhone, BOARDS } from '../util.js';
import { svcLabel } from './finance.js';

export function serviceMoment(s) {
  if (s.type === 'hotel') return s.checkIn ? { date: s.checkIn, time: null } : null;
  if (s.type === 'transfer') return s.date ? { date: s.date, time: s.pickupTime || null } : null;
  if (s.type === 'tour') return s.date ? { date: s.date, time: s.pickupTime || null } : null;
  return null;
}

export function loginLinkFor(store, user) {
  const base = store.settings().panelUrl || '';
  if (!user) return base;
  if (user.role === 'admin') return base + '#yonetici';
  return base + '#p-' + user.linkId;
}

function paxText(s) {
  const a = Number(s.adults) || 0, c = Number(s.children) || 0;
  const pax = s.type === 'transfer' ? Number(s.pax) || a + c : a + c;
  if (s.type === 'transfer') return `${pax || '?'} kişi`;
  return `${a} yetişkin${c ? `, ${c} çocuk` : ''}`;
}

export function serviceDetailLine(store, s) {
  if (s.type === 'hotel') {
    return `Giriş ${fmtDate(s.checkIn)} · Çıkış ${fmtDate(s.checkOut)} · ${s.rooms || 1} oda ${s.roomType || ''} · ${BOARDS[s.board] || s.board || ''}${s.transfer === 'yes' ? ' · Transfer var' : ' · Transfer yok'}`;
  }
  if (s.type === 'transfer') {
    const fl = s.flightNo ? ` · Uçuş ${s.flightNo}${s.flightTime ? ` (${s.direction === 'departure' ? 'kalkış' : 'varış'} ${s.flightTime})` : ''}` : '';
    return `${fmtDate(s.date)} ${weekdayTR(s.date)} · Alınış ${s.pickupTime || 'belirtilmedi'}${fl}\nAraç: ${s.vehicle || 'belirtilmedi'} · Şoför: ${s.driverName ? `${s.driverName} ${fmtPhone(s.driverPhone)}` : 'henüz atanmadı'}`;
  }
  if (s.type === 'tour') {
    return `${fmtDate(s.date)} ${weekdayTR(s.date)} · Alınış ${s.pickupPoint || '—'} ${s.pickupTime || ''} · Dil: ${s.language || '—'}`;
  }
  return '';
}

export function staffMessage(store, res, s, d, user) {
  const brand = store.settings().company.brand;
  const when = d.late ? 'Son dakika rezervasyonu' : `${d.o} gün kaldı`;
  const guest = res.guestName || (store.get('customers', res.customerId) || {}).fullName || '—';
  return [
    `[${brand}] Hizmet hatırlatması – ${when}`,
    `Rezervasyon: ${res.no || 'taslak'}`,
    `Misafir: ${guest} · ${paxText(s)}`,
    `Hizmet: ${svcLabel(store, s)}`,
    serviceDetailLine(store, s),
    `Kayda erişim (giriş gerekir): ${loginLinkFor(store, user)}`,
  ].join('\n');
}

export function customerMessage(store, res, s, d) {
  const co = store.settings().company;
  const cust = store.get('customers', res.customerId) || {};
  const en = cust.language && cust.language !== 'Türkçe';
  const tour = s.type === 'tour' ? store.get('tours', s.tourId) : null;
  if (en) {
    const what = s.type === 'hotel' ? `your stay at ${s.hotelName} (check-in ${fmtDate(s.checkIn)})`
      : s.type === 'transfer' ? `your transfer ${s.from} → ${s.to} on ${fmtDate(s.date)}${s.pickupTime ? `, pick-up ${s.pickupTime}` : ''}`
        : `your tour "${(tour && tour.name) || ''}" on ${fmtDate(s.date)}${s.pickupTime ? `, pick-up ${s.pickupTime} at ${s.pickupPoint || 'your hotel'}` : ''}`;
    return `Dear ${cust.fullName || 'guest'}, this is a reminder from ${co.brand} about ${what}. Booking ref: ${res.no}. Contact: ${co.phone || co.whatsapp || ''}`.trim();
  }
  const what = s.type === 'hotel' ? `${s.hotelName} konaklamanızı (giriş ${fmtDate(s.checkIn)})`
    : s.type === 'transfer' ? `${fmtDate(s.date)} tarihli ${s.from} → ${s.to} transferinizi${s.pickupTime ? ` (alınış ${s.pickupTime})` : ''}`
      : `${fmtDate(s.date)} tarihli "${(tour && tour.name) || ''}" turunuzu${s.pickupTime ? ` (alınış ${s.pickupTime}, ${s.pickupPoint || 'oteliniz'})` : ''}`;
  return `Sayın ${cust.fullName || 'misafirimiz'}, ${co.brand} olarak ${what} hatırlatırız. Rezervasyon no: ${res.no}. İletişim: ${co.phone || co.whatsapp || ''}`.trim();
}

export function driverMessage(store, res, s) {
  const co = store.settings().company;
  const guest = res.guestName || (store.get('customers', res.customerId) || {}).fullName || '—';
  const cust = store.get('customers', res.customerId) || {};
  return [
    `[${co.brand}] Transfer görevi – ${res.no}`,
    `Tarih: ${fmtDate(s.date)} ${weekdayTR(s.date)} · Alınış: ${s.pickupTime || 'belirtilmedi'}`,
    `Güzergâh: ${s.from} → ${s.to}`,
    s.flightNo ? `Uçuş: ${s.flightNo}${s.flightTime ? ` (${s.direction === 'departure' ? 'kalkış' : 'varış'} ${s.flightTime})` : ''}` : null,
    `Misafir: ${guest} · ${Number(s.pax) || '?'} kişi`,
    cust.whatsapp || cust.phone ? `Misafir tel: ${fmtPhone(cust.whatsapp || cust.phone)}` : null,
    `Araç: ${s.vehicle || '—'}${s.serviceClass ? ` · ${s.serviceClass}` : ''}`,
    s.special ? `Not: ${s.special}` : null,
  ].filter(Boolean).join('\n');
}

export function syncReminders(store, res) {
  const st = store.settings().reminders;
  const now = nowISO();
  const out = [];
  const existing = store.filter('notifications', (n) => n.kind === 'reminder' && n.resId === res.id);
  const exByKey = new Map(existing.map((n) => [n.key, n]));
  const desired = new Map();
  const responsible = store.get('users', res.responsibleId);
  const cust = res.customerId ? store.get('customers', res.customerId) : null;
  for (const s of res.services || []) {
    const mo = serviceMoment(s);
    if (!mo) continue;
    const active = !res.draft && (s.status === 'pending' || s.status === 'confirmed');
    if (!active) continue;
    const auds = [['staff', responsible]];
    if (res.remindCustomer && cust && (cust.whatsapp || cust.phone)) auds.push(['customer', cust]);
    const momentISO = trDateTimeToISO(mo.date, mo.time || '23:59');
    const dues = (st.offsets || [2, 1]).map((o) => ({ o, dueAt: trDateTimeToISO(addDays(mo.date, -o), st.time || '09:00') }));
    const allPast = dues.every((x) => x.dueAt <= now);
    for (const [aud, who] of auds) {
      for (const { o, dueAt } of dues) {
        const key = `rem|${res.id}|${s.id}|${aud}|${mo.date}|D-${o}`;
        if (dueAt <= now && !exByKey.has(key)) continue; // geçmiş plan zamanı için yeni kayıt açılmaz
        desired.set(key, { key, aud, who, s, o, dueAt, late: false });
      }
      const lateKey = `rem|${res.id}|${s.id}|${aud}|${mo.date}|late`;
      if ((allPast && st.lastMinute === 'immediate' && momentISO > now) || exByKey.has(lateKey)) {
        const ex = exByKey.get(lateKey);
        desired.set(lateKey, { key: lateKey, aud, who, s, o: 0, dueAt: ex ? ex.dueAt : now, late: true });
      }
    }
  }
  for (const [key, d] of desired) {
    const ex = exByKey.get(key);
    const staff = d.aud === 'staff';
    const toUserId = staff ? (d.who && d.who.id) || null : null;
    const toPhone = staff ? (d.who && d.who.whatsapp) || '' : (d.who && (d.who.whatsapp || d.who.phone)) || '';
    const toName = (d.who && d.who.fullName) || (staff ? 'Sorumlu atanmadı' : 'Müşteri');
    const message = staff ? staffMessage(store, res, d.s, d, d.who) : customerMessage(store, res, d.s, d);
    const title = `${d.late ? 'Son dakika' : `${d.o} gün kala`} · ${svcLabel(store, d.s)}`;
    if (!ex) {
      out.push({
        id: 'N' + hashId(key), key, ts: now, kind: 'reminder', audience: d.aud, resId: res.id, resNo: res.no || null, serviceId: d.s.id,
        offset: d.o, late: d.late, dueAt: d.dueAt, toUserId, toPhone, toName, title, message, status: 'planned', attempts: [],
        log: [{ ts: now, text: d.late ? 'Hizmete 1 günden az kaldığı için anında bildirim planlandı' : 'Plan oluşturuldu' }],
      });
    } else if (ex.status === 'planned' || ex.status === 'failed' || ex.status === 'cancelled') {
      const recipientChanged = ex.toUserId !== toUserId || ex.toPhone !== toPhone;
      const changed = recipientChanged || ex.message !== message || ex.dueAt !== d.dueAt || ex.status === 'cancelled';
      if (changed) {
        const text = ex.status === 'cancelled' ? 'Plan yeniden etkinleştirildi' : recipientChanged ? `Alıcı güncellendi: ${toName}` : 'Plan güncellendi';
        out.push({ ...ex, toUserId, toPhone, toName, message, title, dueAt: d.dueAt, status: ex.status === 'cancelled' ? 'planned' : ex.status, cancelledReason: null, updatedAt: now, log: [...(ex.log || []), { ts: now, text }] });
      }
    }
  }
  for (const ex of existing) {
    if (desired.has(ex.key)) continue;
    if (ex.status === 'planned' || ex.status === 'failed') {
      const svc = (res.services || []).find((s) => s.id === ex.serviceId);
      const reason = !svc ? 'Hizmet kaldırıldı' : svc.status === 'cancelled' ? 'Hizmet iptal edildi' : res.draft ? 'Rezervasyon taslak durumda' : svc.status === 'completed' ? 'Hizmet tamamlandı' : 'Hizmet tarihi değişti; yeni plan oluşturuldu';
      out.push({ ...ex, status: 'cancelled', cancelledReason: reason, updatedAt: now, log: [...(ex.log || []), { ts: now, text: 'Gönderilmeyecek: ' + reason }] });
    }
  }
  return out;
}

// Sistem bildirimi (geri bildirim, değişiklik uyarısı): uygulama içinde + WhatsApp kuyruğunda
export function systemNotices(store, { key, to = 'admins', userId = null, title, message, resId = null, resNo = null }) {
  const now = nowISO();
  const targets = to === 'admins'
    ? store.filter('users', (u) => u.role === 'admin' && u.active !== false)
    : [store.get('users', userId)].filter((u) => u && u.active !== false);
  const out = [];
  for (const u of targets) {
    const k = `${key}|${u.id}`;
    const id = 'N' + hashId(k);
    if (store.get('notifications', id)) continue; // aynı bildirim ikinci kez oluşmaz
    out.push({
      id, key: k, ts: now, kind: 'system', audience: to === 'admins' ? 'admin' : 'staff', resId, resNo, serviceId: null, offset: null,
      dueAt: now, toUserId: u.id, toPhone: u.whatsapp || '', toName: u.fullName, title, message: `[${store.settings().company.brand}] ${title}\n${message}`,
      status: 'planned', attempts: [], log: [{ ts: now, text: 'Oluşturuldu' }], read: false,
    });
  }
  return out;
}
