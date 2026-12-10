// Voucher ve invoice/proforma: planlama, içerik modeli, sürüm geçmişi
// Kural: müşteri belgesinde alış maliyeti, kâr, acente payı, tur tedarikçisi ve iç notlar yer almaz.
import { fmtDate, nowISO, todayISO, hashId, daysBetween, fmtPhone, round2, sum, EPS } from '../util.js';
import { restOf, b2bAmounts, isActive } from './finance.js';

export const L = {
  tr: {
    hotel: 'OTEL VOUCHER', transfer: 'TRANSFER VOUCHER', tour: 'TUR VOUCHER', invoice: 'INVOICE', proforma: 'PROFORMA INVOICE',
    voucherNo: 'Voucher no', resRef: 'Rezervasyon no', issueDate: 'Düzenleme tarihi', version: 'Sürüm', guests: 'Misafirler', pax: 'Kişi',
    adult: 'yetişkin', child: 'çocuk', childAges: 'Çocuk yaşları', hotelName: 'Otel', city: 'Şehir', checkIn: 'Giriş', checkOut: 'Çıkış', nights: 'Gece',
    rooms: 'Oda', roomType: 'Oda tipi', board: 'Pansiyon', confirmation: 'Otel onay no', transferInfo: 'Transfer', transferYes: 'Transfer var', transferNo: 'Transfer yok',
    transferPending: 'Transfer var (detaylar ayrıca bildirilecek)', route: 'Güzergâh', date: 'Tarih', pickupTime: 'Alınış saati', flight: 'Uçuş', arrival: 'varış', departure: 'kalkış',
    vehicle: 'Araç', serviceClass: 'Hizmet tipi', driver: 'Şoför', pickupPoint: 'Alınış noktası', tourName: 'Tur', tourDate: 'Tur tarihi', language: 'Rehber dili',
    included: 'Dahil olanlar', rest: 'Turda tedarikçiye ödenecek (REST)', restNone: 'REST yok', restPaid: 'REST ödendi', restRemaining: 'Kalan REST',
    price: 'Satış fiyatı', notes: 'Notlar', contact: 'İletişim', cancelled: 'İPTAL EDİLDİ', superseded: 'GEÇMİŞ SÜRÜM', special: 'Özel istekler',
    dir_arrival: 'Geliş transferi', dir_departure: 'Dönüş transferi', dir_other: 'Transfer', directionLabel: 'Yön',
    boards: { RO: 'Sadece oda', BB: 'Oda + kahvaltı', HB: 'Yarım pansiyon', FB: 'Tam pansiyon', AI: 'Her şey dahil', UAI: 'Ultra her şey dahil' },
    invNo: 'Belge no', invDate: 'Belge tarihi', billTo: 'Muhatap', description: 'Açıklama', qty: 'Miktar', unitPrice: 'Birim fiyat', amount: 'Tutar',
    subtotal: 'Ara toplam', discount: 'İndirim', vat: 'KDV', total: 'Toplam', taxOffice: 'Vergi dairesi', taxNo: 'Vergi no', currencyLbl: 'Para birimi',
    footer: 'Bu belge rezervasyon kaydından otomatik oluşturulmuştur.',
  },
  en: {
    hotel: 'HOTEL VOUCHER', transfer: 'TRANSFER VOUCHER', tour: 'TOUR VOUCHER', invoice: 'INVOICE', proforma: 'PROFORMA INVOICE',
    voucherNo: 'Voucher no.', resRef: 'Booking ref.', issueDate: 'Issue date', version: 'Version', guests: 'Guests', pax: 'Pax',
    adult: 'adult(s)', child: 'child(ren)', childAges: 'Child ages', hotelName: 'Hotel', city: 'City', checkIn: 'Check-in', checkOut: 'Check-out', nights: 'Nights',
    rooms: 'Rooms', roomType: 'Room type', board: 'Board', confirmation: 'Hotel confirmation no.', transferInfo: 'Transfer', transferYes: 'Transfer included', transferNo: 'No transfer',
    transferPending: 'Transfer included (details to follow)', route: 'Route', date: 'Date', pickupTime: 'Pick-up time', flight: 'Flight', arrival: 'arrival', departure: 'departure',
    vehicle: 'Vehicle', serviceClass: 'Service', driver: 'Driver', pickupPoint: 'Pick-up point', tourName: 'Tour', tourDate: 'Tour date', language: 'Guide language',
    included: 'Included', rest: 'Payable to the tour operator on the day (REST)', restNone: 'No balance on tour day', restPaid: 'REST paid', restRemaining: 'Remaining REST',
    price: 'Price', notes: 'Notes', contact: 'Contact', cancelled: 'CANCELLED', superseded: 'SUPERSEDED VERSION', special: 'Special requests',
    dir_arrival: 'Arrival transfer', dir_departure: 'Departure transfer', dir_other: 'Transfer', directionLabel: 'Direction',
    boards: { RO: 'Room only', BB: 'Bed & breakfast', HB: 'Half board', FB: 'Full board', AI: 'All inclusive', UAI: 'Ultra all inclusive' },
    invNo: 'Document no.', invDate: 'Date', billTo: 'Bill to', description: 'Description', qty: 'Qty', unitPrice: 'Unit price', amount: 'Amount',
    subtotal: 'Subtotal', discount: 'Discount', vat: 'VAT', total: 'Total', taxOffice: 'Tax office', taxNo: 'Tax no.', currencyLbl: 'Currency',
    footer: 'This document was generated from the booking record.',
  },
  ar: {
    hotel: 'قسيمة الفندق', transfer: 'قسيمة النقل', tour: 'قسيمة الجولة', invoice: 'فاتورة', proforma: 'فاتورة مبدئية',
    voucherNo: 'رقم القسيمة', resRef: 'رقم الحجز', issueDate: 'تاريخ الإصدار', version: 'النسخة', guests: 'الضيوف', pax: 'عدد الأشخاص',
    adult: 'بالغ', child: 'طفل', childAges: 'أعمار الأطفال', hotelName: 'الفندق', city: 'المدينة', checkIn: 'الوصول', checkOut: 'المغادرة', nights: 'الليالي',
    rooms: 'الغرف', roomType: 'نوع الغرفة', board: 'نظام الإقامة', confirmation: 'رقم تأكيد الفندق', transferInfo: 'النقل', transferYes: 'يشمل النقل', transferNo: 'لا يشمل النقل',
    transferPending: 'يشمل النقل (سيتم إرسال التفاصيل لاحقًا)', route: 'المسار', date: 'التاريخ', pickupTime: 'وقت الاستلام', flight: 'الرحلة', arrival: 'الوصول', departure: 'المغادرة',
    vehicle: 'المركبة', serviceClass: 'نوع الخدمة', driver: 'السائق', pickupPoint: 'مكان الاستلام', tourName: 'الجولة', tourDate: 'تاريخ الجولة', language: 'لغة المرشد',
    included: 'يشمل', rest: 'المبلغ المستحق لمنظم الجولة يوم الجولة', restNone: 'لا يوجد مبلغ مستحق يوم الجولة', restPaid: 'تم دفع المبلغ', restRemaining: 'المبلغ المتبقي',
    price: 'السعر', notes: 'ملاحظات', contact: 'للتواصل', cancelled: 'ملغاة', superseded: 'نسخة سابقة', special: 'طلبات خاصة',
    dir_arrival: 'نقل الوصول', dir_departure: 'نقل المغادرة', dir_other: 'نقل', directionLabel: 'الاتجاه',
    boards: { RO: 'غرفة فقط', BB: 'مبيت وإفطار', HB: 'نصف إقامة', FB: 'إقامة كاملة', AI: 'شامل كليًا', UAI: 'شامل كليًا فاخر' },
    invNo: 'رقم المستند', invDate: 'التاريخ', billTo: 'إلى', description: 'الوصف', qty: 'الكمية', unitPrice: 'سعر الوحدة', amount: 'المبلغ',
    subtotal: 'المجموع الفرعي', discount: 'الخصم', vat: 'الضريبة', total: 'الإجمالي', taxOffice: 'مكتب الضرائب', taxNo: 'الرقم الضريبي', currencyLbl: 'العملة',
    footer: 'تم إنشاء هذا المستند من سجل الحجز.',
  },
};
export const LANG_NAMES = { tr: 'Türkçe', en: 'İngilizce', ar: 'Arapça' };

// --- Hangi belgeler oluşacak? (doküman 5. bölüm tablosu) ---
export function planVouchers(res) {
  const svcs = res.services || [];
  const hotels = svcs.filter((s) => s.type === 'hotel');
  const transfers = svcs.filter((s) => s.type === 'transfer');
  const tours = svcs.filter((s) => s.type === 'tour');
  const out = [];
  const attached = new Set();
  for (const h of hotels) {
    let tids = [];
    if (h.transfer === 'yes') {
      tids = transfers.filter((t) => !attached.has(t.id) && (!t.linkedHotelId || t.linkedHotelId === h.id)).map((t) => t.id);
      tids.forEach((id) => attached.add(id));
    }
    out.push({ key: 'h:' + h.id, vtype: 'hotel', serviceIds: [h.id, ...tids] });
  }
  for (const t of transfers) if (!attached.has(t.id)) out.push({ key: 't:' + t.id, vtype: 'transfer', serviceIds: [t.id] });
  for (const r of tours) out.push({ key: 'r:' + r.id, vtype: 'tour', serviceIds: [r.id] });
  return out;
}
export const voucherId = (res, key) => 'V' + hashId(res.id + '|' + key);

function guestNamesOf(store, res, svcs) {
  const names = [];
  for (const s of svcs) for (const g of s.guests || []) if (g && !names.includes(g)) names.push(g);
  if (!names.length) {
    const c = store.get('customers', res.customerId);
    if (res.guestName) names.push(res.guestName); else if (c) names.push(c.fullName);
  }
  return names;
}

function transferRows(t, s) {
  const dirKey = s.direction === 'departure' ? 'dir_departure' : s.direction === 'arrival' ? 'dir_arrival' : 'dir_other';
  const rows = [
    [t.directionLabel, t[dirKey]],
    [t.route, `${s.from || '—'} → ${s.to || '—'}`],
    [t.date, fmtDate(s.date)],
    [t.pickupTime, s.pickupTime || '—'],
  ];
  if (s.flightNo) rows.push([t.flight, `${s.flightNo}${s.flightTime ? ` (${s.direction === 'departure' ? t.departure : t.arrival} ${s.flightTime})` : ''}`]);
  rows.push([t.pax, String(Number(s.pax) || '—')]);
  if (s.vehicle || s.serviceClass) rows.push([t.vehicle, [s.vehicle, s.serviceClass].filter(Boolean).join(' · ')]);
  if (s.driverName) rows.push([t.driver, `${s.driverName}${s.driverPhone ? ' ' + fmtPhone(s.driverPhone) : ''}`]);
  if (s.special) rows.push([t.special, s.special]);
  return rows;
}

export function voucherModel(store, res, plan, { lang = 'tr', showPrice = false } = {}) {
  const t = L[lang] || L.tr;
  const co = store.settings().company;
  const svcs = plan.serviceIds.map((id) => (res.services || []).find((s) => s.id === id)).filter(Boolean);
  const primary = svcs[0];
  const cancelled = !primary || primary.status === 'cancelled';
  const blocks = [];
  let price = null;
  if (plan.vtype === 'hotel' && primary) {
    const h = primary;
    const nights = h.checkIn && h.checkOut ? daysBetween(h.checkIn, h.checkOut) : null;
    const rows = [
      [t.hotelName, h.hotelName || '—'], [t.city, h.city || '—'],
      [t.checkIn, fmtDate(h.checkIn)], [t.checkOut, fmtDate(h.checkOut)], [t.nights, nights != null ? String(nights) : '—'],
      [t.rooms, `${h.rooms || 1} × ${h.roomType || '—'}`], [t.board, t.boards[h.board] || h.board || '—'],
      [t.pax, `${Number(h.adults) || 0} ${t.adult}${Number(h.children) ? `, ${h.children} ${t.child}` : ''}`],
    ];
    if (Number(h.children) && (h.childAges || []).length) rows.push([t.childAges, h.childAges.join(', ')]);
    if (h.confirmationNo) rows.push([t.confirmation, h.confirmationNo]);
    const trs = svcs.slice(1).filter((s) => s.status !== 'cancelled');
    rows.push([t.transferInfo, h.transfer === 'yes' ? (trs.length ? t.transferYes : t.transferPending) : t.transferNo]);
    blocks.push({ heading: t.hotelName, rows, emphasis: t.transferInfo });
    for (const s of trs) blocks.push({ heading: `${t.transferInfo} · ${s.direction === 'departure' ? t.dir_departure : s.direction === 'arrival' ? t.dir_arrival : t.dir_other}`, rows: transferRows(t, s).slice(1) });
    if (showPrice) price = sum(svcs.filter((s) => s.status !== 'cancelled'), (s) => s.sale);
  }
  if (plan.vtype === 'transfer' && primary) {
    blocks.push({ heading: t.transferInfo, rows: transferRows(t, primary) });
    if (showPrice) price = Number(primary.sale) || 0;
  }
  if (plan.vtype === 'tour' && primary) {
    const s = primary;
    const tour = store.get('tours', s.tourId) || {};
    const rows = [
      [t.tourName, tour.name || s.tourName || '—'], [t.tourDate, fmtDate(s.date)],
      [t.pickupPoint, s.pickupPoint || '—'], [t.pickupTime, s.pickupTime || '—'],
      [t.pax, `${Number(s.adults) || 0} ${t.adult}${Number(s.children) ? `, ${s.children} ${t.child}` : ''}`],
      [t.language, s.language || '—'],
    ];
    if (s.included || tour.included) rows.push([t.included, s.included || tour.included]);
    blocks.push({ heading: t.tourName, rows });
    // REST: tutar, para birimi; tedarikçi adı, maliyet ve kâr yazılmaz
    if (s.rest && s.rest.has) {
      const r = restOf(store, res).items.find((x) => x.serviceId === s.id) || { planned: Number(s.rest.amount) || 0, verified: 0, remaining: Number(s.rest.amount) || 0, currency: s.rest.currency };
      const rr = [[t.rest, `${fmtAmt(r.planned)} ${r.currency || s.rest.currency}`]];
      if (r.verified > EPS) rr.push([t.restPaid, `${fmtAmt(r.verified)} ${r.currency}`]);
      rr.push([t.restRemaining, `${fmtAmt(Math.max(0, r.remaining))} ${r.currency}`]);
      blocks.push({ heading: 'REST', rows: rr, emphasis: t.restRemaining });
    } else blocks.push({ heading: 'REST', rows: [['REST', t.restNone]] });
    if (showPrice) price = Number(s.sale) || 0;
  }
  const notes = [res.notesCustomer, ...svcs.map((s) => s.customerNote)].filter(Boolean).join('\n');
  const a = svcs.reduce((x, s) => Math.max(x, Number(s.adults) || 0), 0);
  return {
    kind: 'voucher', vtype: plan.vtype, lang, rtl: lang === 'ar', title: t[plan.vtype], labels: t,
    resNo: res.no, guests: guestNamesOf(store, res, svcs), blocks, notes,
    price: price != null ? { amount: round2(price), currency: res.currency, label: t.price } : null,
    company: { brand: co.brand, legalName: co.legalName, address: co.address, phone: co.phone, whatsapp: co.whatsapp, email: co.email, website: co.website, logo: co.logo, note: co.voucherNote },
    cancelled, paxAdults: a,
  };
}
const fmtAmt = (n) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0);
export function modelSig(model) {
  const { issueDate, version, no, ...rest } = model;
  return hashId(JSON.stringify(rest));
}

// Rezervasyon için voucher belgelerini oluştur/güncelle. Aynı numara korunur, önceki sürüm geçmişte saklanır.
export async function syncVouchers(store, actor, res, { create = false, lang, showPrice, nextNo } = {}) {
  const st = store.settings();
  const plan = planVouchers(res);
  const out = [];
  const now = nowISO();
  const planIds = new Set();
  for (const p of plan) {
    const id = voucherId(res, p.key);
    planIds.add(id);
    const ex = store.get('documents', id);
    if (!ex && !create) continue;
    const lg = (ex && ex.lang) || lang || st.docs.defaultLang || 'tr';
    const sp = ex ? !!ex.showPrice : showPrice != null ? !!showPrice : !!st.docs.showPriceDefault;
    const model = voucherModel(store, res, p, { lang: lg, showPrice: sp });
    const sig = modelSig(model);
    if (!ex) {
      const no = nextNo ? await nextNo('V') : 'VCH-' + id.slice(1, 7).toUpperCase();
      out.push({ id, no, kind: 'voucher', vtype: p.vtype, key: p.key, resId: res.id, resNo: res.no, serviceIds: p.serviceIds, lang: lg, showPrice: sp,
        status: model.cancelled ? 'cancelled' : 'active', createdAt: now, createdBy: actor.id, ts: now,
        versions: [{ v: 1, ts: now, by: actor.id, sig, model: { ...model, no, version: 1, issueDate: todayISO() }, reason: 'Oluşturuldu' }] });
    } else {
      const last = ex.versions[ex.versions.length - 1];
      if (last.sig !== sig || ex.serviceIds.join() !== p.serviceIds.join()) {
        const v = last.v + 1;
        const reason = model.cancelled ? 'Rezervasyon/hizmet iptal edildi' : 'Rezervasyon bilgileri güncellendi';
        out.push({ ...ex, serviceIds: p.serviceIds, status: model.cancelled ? 'cancelled' : 'active', ts: now, updatedAt: now,
          versions: [...ex.versions, { v, ts: now, by: actor.id, sig, model: { ...model, no: ex.no, version: v, issueDate: todayISO() }, reason }] });
      }
    }
  }
  // Plandan çıkan voucher'lar (ör. transfer otel voucher'ına taşındı, hizmet kaldırıldı): iptal olarak işaretlenir, silinmez
  for (const d of store.filter('documents', (x) => x.kind === 'voucher' && x.resId === res.id && x.status !== 'cancelled')) {
    if (planIds.has(d.id)) continue;
    const last = d.versions[d.versions.length - 1];
    const v = last.v + 1;
    const model = { ...last.model, cancelled: true, version: v, issueDate: todayISO() };
    out.push({ ...d, status: 'cancelled', ts: now, updatedAt: now, versions: [...d.versions, { v, ts: now, by: actor.id, sig: modelSig(model), model, reason: 'Belge yapısı değişti (hizmet kaldırıldı veya başka voucher\'a taşındı)' }] });
  }
  return out;
}

// --- Invoice / proforma ---
// Belge, satış veya cari borç OLUŞTURMAZ. Ücretli ek hizmet rezervasyona hizmet olarak eklenir.
export function invoiceBasis(store, res, partyType) {
  // Satır tutarları: acenteye -> hizmet satış fiyatları; müşteriye (B2B) -> müşteriden alınacak tutarın hizmetlere dağılımı
  const svcs = (res.services || []).filter((s) => s.status !== 'cancelled');
  if (res.channel === 'B2B' && partyType === 'customer') {
    const b = b2bAmounts(res, { planned: true });
    const S = sum(svcs, (s) => s.sale);
    let acc = 0;
    return svcs.map((s, i) => {
      let amt = S > EPS ? round2((b.C * (Number(s.sale) || 0)) / S) : 0;
      if (i === svcs.length - 1) amt = round2(b.C - acc);
      acc = round2(acc + amt);
      return { serviceId: s.id, amount: amt, distributed: true };
    });
  }
  return svcs.map((s) => ({ serviceId: s.id, amount: Number(s.sale) || 0, distributed: false }));
}
export function servicesInOtherInvoices(store, res, kind, excludeId) {
  const used = new Map();
  for (const d of store.filter('documents', (x) => x.resId === res.id && x.kind === kind && x.status === 'active' && x.id !== excludeId)) {
    for (const l of d.lines || []) if (l.serviceId) used.set(l.serviceId, d.no);
  }
  return used;
}
export function invoiceModel(store, doc, { superseded = false } = {}) {
  const t = L[doc.lang] || L.tr;
  const co = store.settings().company;
  return {
    kind: doc.kind, lang: doc.lang, rtl: doc.lang === 'ar', title: doc.kind === 'proforma' ? t.proforma : t.invoice, labels: t, no: doc.no, date: doc.date,
    resNo: doc.resNo, party: doc.party, lines: doc.lines, currency: doc.currency, subtotal: doc.subtotal, discount: doc.discount, vatRate: doc.vatRate,
    vat: doc.vat, total: doc.total, notes: doc.notes, cancelled: doc.status === 'cancelled', superseded,
    company: { brand: co.brand, legalName: co.legalName, address: co.address, phone: co.phone, email: co.email, website: co.website, taxOffice: co.taxOffice, taxNo: co.taxNo, logo: co.logo },
  };
}
export function invoiceTotals(lines, discount, vatRate, vatMode) {
  const subtotal = round2(sum(lines, (l) => l.amount));
  const disc = round2(Number(discount) || 0);
  const base = round2(subtotal - disc);
  let vat = 0, total = base;
  const r = Number(vatRate) || 0;
  if (r > 0 && vatMode === 'exclusive') { vat = round2((base * r) / 100); total = round2(base + vat); }
  if (r > 0 && vatMode === 'inclusive') { vat = round2(base - base / (1 + r / 100)); total = base; }
  return { subtotal, discount: disc, vat, total };
}
export { isActive };
