// Rezervasyon doğrulama: eksik zorunlu alanlar tek tek listelenir; taslak kaydedilebilir, kesinleştirme engellenir.
import { todayISO, fmtDate, fmtMoney, num, EPS, AIRPORT_RE, SERVICE_TYPES, validPhone, normPhone } from '../util.js';
import { b2bAmounts } from './finance.js';
import { findTariff } from './pricing.js';

const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

export function serviceTitle(store, s, i) {
  const t = SERVICE_TYPES[s.type] || 'Hizmet';
  if (s.type === 'tour') { const tour = store.get('tours', s.tourId); return `${t}${tour ? ' (' + tour.name + ')' : ''}`; }
  if (s.type === 'hotel' && s.hotelName) return `${t} (${s.hotelName})`;
  if (s.type === 'transfer' && s.from) return `${t} (${s.from} → ${s.to || '?'})`;
  return `${t} ${i != null ? i + 1 : ''}`.trim();
}

export function serviceMissing(store, res, s) {
  const miss = [];
  const m = (cond, label, field) => { if (cond) miss.push({ label, field }); };
  m(empty(s.supplierId), 'Tedarikçi', 'supplierId');
  if (s.type === 'hotel') {
    m(empty(s.hotelName), 'Otel adı', 'hotelName');
    m(empty(s.city), 'Şehir', 'city');
    m(empty(s.checkIn), 'Giriş tarihi', 'checkIn');
    m(empty(s.checkOut), 'Çıkış tarihi', 'checkOut');
    m(!(Number(s.rooms) >= 1), 'Oda sayısı', 'rooms');
    m(empty(s.roomType), 'Oda tipi', 'roomType');
    m(empty(s.board), 'Pansiyon', 'board');
    m(!(Number(s.adults) >= 1), 'Yetişkin sayısı', 'adults');
    m(!(s.guests || []).filter(Boolean).length, 'Misafir adları', 'guests');
  }
  if (s.type === 'transfer') {
    m(empty(s.from), 'Alınış noktası', 'from');
    m(empty(s.to), 'Bırakılış noktası', 'to');
    m(empty(s.date), 'Transfer tarihi', 'date');
    m(empty(s.pickupTime), 'Araç alınış saati', 'pickupTime');
    m(!(Number(s.pax) >= 1), 'Kişi sayısı', 'pax');
    m(empty(s.vehicle), 'Araç tipi', 'vehicle');
    if (AIRPORT_RE.test(`${s.from || ''} ${s.to || ''}`)) m(empty(s.flightNo), 'Uçuş numarası', 'flightNo');
  }
  if (s.type === 'tour') {
    m(empty(s.tourId), 'Tur', 'tourId');
    m(empty(s.date), 'Tur tarihi', 'date');
    m(!(Number(s.adults) >= 1) && !(Number(s.children) >= 1), 'Katılımcı sayısı', 'adults');
    m(empty(s.pickupPoint), 'Alınış noktası', 'pickupPoint');
    m(empty(s.pickupTime), 'Alınış saati', 'pickupTime');
    m(empty(s.language), 'Tur dili', 'language');
    if (s.rest && s.rest.has) { m(!(Number(s.rest.amount) > 0), 'REST tutarı', 'restAmount'); m(empty(s.rest.currency), 'REST para birimi', 'restCurrency'); }
  }
  if (s.type === 'extra') m(empty(s.description), 'Açıklama', 'description');
  if (s.type === 'hotel' || s.type === 'tour') {
    const ch = Number(s.children) || 0;
    if (ch > 0 && (s.childAges || []).filter((x) => x !== '' && x != null).length !== ch) miss.push({ label: `Çocuk yaşları (${ch} çocuk)`, field: 'childAges' });
  }
  m(num(s.sale) == null, 'Satış tutarı', 'sale');
  return miss;
}

export function validateReservation(store, res, { original = null, user = null } = {}) {
  const errors = [], warnings = [];
  const E = (msg, field, serviceId = null, hard = false) => errors.push({ msg, field, serviceId, hard });
  const W = (msg, field, serviceId = null) => warnings.push({ msg, field, serviceId });
  const today = todayISO();
  const isNew = !original;

  if (!res.channel) E('Satış kanalı seçilmedi', 'channel');
  if (res.channel === 'B2B') {
    if (!res.agencyId) E('Acente seçilmedi (yalnızca tanımlı aktif acenteler seçilebilir)', 'agencyId');
    else {
      const ag = store.get('agencies', res.agencyId);
      if (!ag) E('Seçilen acente tanımlı değil; yöneticinin acente kaydını oluşturması gerekir', 'agencyId', null, true);
      else if (ag.active === false && (isNew || original.agencyId !== res.agencyId)) E(`${ag.title} pasif durumda; yeni rezervasyonda seçilemez`, 'agencyId', null, true);
    }
  }
  if (res.channel === 'KONS') {
    if (!res.conciergeId) E('Konsiyerj seçilmedi (yalnızca tanımlı aktif konsiyerjler)', 'conciergeId');
    else {
      const k = store.get('concierges', res.conciergeId);
      if (!k) E('Seçilen konsiyerj tanımlı değil', 'conciergeId', null, true);
      else if (k.active === false && (isNew || original.conciergeId !== res.conciergeId)) E(`${k.fullName} pasif durumda; seçilemez`, 'conciergeId', null, true);
    }
    if ((res.services || []).some((s) => s.type !== 'tour' && s.status !== 'cancelled')) E('Konsiyerj kanalı yalnızca tur satışında kullanılır; diğer hizmetler için B2B veya B2C seçin', 'channel', null, true);
  }
  const cust = store.get('customers', res.customerId);
  if (!res.customerId) E('Müşteri / misafir seçilmedi', 'customerId');
  else if (!cust) E('Müşteri kaydı bulunamadı', 'customerId');
  else if (!cust.phone && !cust.whatsapp) E('Müşteri iletişim numarası eksik', 'customerPhone');
  else if (!validPhone(cust.whatsapp || cust.phone)) W('Müşteri telefon numarası ülke koduyla girilmemiş olabilir', 'customerPhone');
  if (!res.currency) E('Satış para birimi seçilmedi', 'currency');
  if (!res.saleDate) E('Satış tarihi eksik', 'saleDate');
  const live = (res.services || []).filter((s) => s.status !== 'cancelled');
  if (!live.length) E('En az bir hizmet ekleyin', 'services');

  if (res.channel === 'B2B') {
    if (!res.payer) E('Ödemenin kimden alınacağını seçin', 'payer');
    if (res.payer && res.payer !== 'agency' && num(res.customerAmount) == null) E('Müşteriden alınacak tutar girilmedi', 'customerAmount');
    const b = b2bAmounts(res, { planned: true });
    if (res.payer === 'split' && b.shortfall > EPS) E(`Acente ve müşteri tutarlarının toplamı acente satış fiyatını ${fmtMoney(b.shortfall, res.currency)} karşılamıyor`, 'agencyAmount');
    if (res.payer === 'customer' && b.A > EPS) W(`Müşteriden alınacak tutar acente satışından düşük: kalan ${fmtMoney(b.A, res.currency)} acenteden alacak olarak işlenecek`, 'customerAmount');
    if (b.share > EPS) W(`Acente payı ${fmtMoney(b.share, res.currency)}: müşteri tahsilatı tamamlandığında acenteye borç olarak bir kez işlenecek`, 'customerAmount');
  }

  (res.services || []).forEach((s, i) => {
    if (s.status === 'cancelled') return;
    const title = serviceTitle(store, s, i);
    for (const m of serviceMissing(store, res, s)) E(`${title}: ${m.label} eksik`, m.field, s.id);
    const orig = original && (original.services || []).find((x) => x.id === s.id);
    const d = s.type === 'hotel' ? s.checkIn : s.date;
    const od = orig ? (orig.type === 'hotel' ? orig.checkIn : orig.date) : null;
    if (d && d < today && (!orig || od !== d)) W(`${title}: hizmet tarihi geçmişte (${fmtDate(d)}). Tarih değiştirilmedi, lütfen kontrol edin`, 'date', s.id);
    if (s.type === 'hotel' && s.checkIn && s.checkOut && s.checkOut <= s.checkIn) E(`${title}: çıkış tarihi girişten sonra olmalı`, 'checkOut', s.id, true);
    if (s.type === 'hotel' && s.transfer === 'yes' && !(res.services || []).some((x) => x.type === 'transfer' && x.status !== 'cancelled')) W(`${title}: "Transfer var" seçili ama transfer hizmeti eklenmedi`, 'transfer', s.id);
    if (s.type === 'transfer' && s.pickupTime && s.flightTime) {
      if (s.direction === 'arrival' && s.pickupTime < s.flightTime) W(`${title}: araç alınış saati (${s.pickupTime}) uçuş varışından (${s.flightTime}) önce`, 'pickupTime', s.id);
      if (s.direction === 'departure' && s.pickupTime > s.flightTime) W(`${title}: araç alınış saati (${s.pickupTime}) uçuş kalkışından (${s.flightTime}) sonra`, 'pickupTime', s.id);
    }
    if (s.type === 'tour' && s.tourId && s.supplierId && s.date) {
      const t = findTariff(store, s.tourId, s.supplierId, s.date);
      if (!t && s.costSource !== 'admin') E(`${title}: bu tedarikçi ve ay için tarife yok – eksik fiyat. Yönetici kontrolü tamamlanmadan kesinleştirilemez`, 'tariff', s.id);
      if (s.overridden) W(`${title}: satış fiyatı standarttan farklı (standart ${fmtMoney(s.priceStd && s.priceStd.total, res.currency)}, uygulanan ${fmtMoney(s.sale, res.currency)}); yöneticiye uyarı düşecek`, 'sale', s.id);
    }
    if (s.type !== 'tour' && s.type !== 'extra' && (s.cost == null || s.cost === '')) W(`${title}: alış maliyeti girilmedi; tedarikçi borcu maliyet girilince işlenir`, 'cost', s.id);
  });
  return { errors, warnings, ok: errors.length === 0, hard: errors.filter((e) => e.hard) };
}
export { normPhone };
