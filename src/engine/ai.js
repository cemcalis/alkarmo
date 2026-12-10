// AI destekli hızlı kayıt: serbest metin -> taslak. AI yalnızca taslak hazırlar; tahmin etmez.
// İki çözümleyici: Claude (artifact "sample" yeteneği) ve kural tabanlı yerel çözümleyici (yedek / test).
import { parseDateLoose, titleCaseTR, norm, normPhone, validEmail, AIRPORT_RE, CURRENCIES, num } from '../util.js';

const T = (s) => (s == null ? null : String(s).trim() || null);
const timeOf = (s) => {
  const m = String(s || '').match(/(\d{1,2})[:.](\d{2})/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
};
const cleanPlace = (s) => {
  const v = T(s);
  if (!v) return null;
  // Tamamı küçük harfle yazılmış kelimeleri baş harfi büyük yap; marka yazımına dokunma
  return v.split(/\s+/).map((w) => (w === w.toLocaleLowerCase('tr-TR') ? titleCaseTR(w) : w)).join(' ');
};

// Etiketler Türkçe karakterlerden arındırılmış (norm) hâliyle eşleştirilir: "İsim", "Uçak kodu", "VARIŞ" hepsi tanınır
const LABELS = [
  ['name', /^(isim|ad ?soyad[i]?|adi ?soyadi|ad|misafir(?: adi)?|guest(?: name)?|name|yolcu|passenger)$/],
  ['date', /^(tarih|date|transfer tarihi|tur tarihi|gun)$/],
  ['arrival', /^(varis saati|varis|inis saati|inis|arrival time|arrival|landing)$/],
  ['departure', /^(kalkis saati|kalkis|ucus saati|departure time|departure)$/],
  ['pickup', /^(alinis saati|alis saati|arac saati|alinma saati|pick ?-?up time|pick ?-?up|alinis)$/],
  ['flight', /^(ucak kodu|ucus kodu|ucus no|ucus numarasi|ucus|flight no\.?|flight number|flight|sefer)$/],
  ['pax', /^(kisi sayisi|kisi|pax|yolcu sayisi|persons|people|yetiskin|adults?)$/],
  ['children', /^(cocuk|cocuklar|child|children|kids)$/],
  ['phone', /^(tel|telefon|phone|whatsapp|wp|gsm|cep|mobile)$/],
  ['email', /^(e-?posta|e-?mail|mail)$/],
  ['hotel', /^(otel|hotel|konaklama)$/],
  ['checkin', /^(giris(?: tarihi)?|check ?-?in)$/],
  ['checkout', /^(cikis(?: tarihi)?|check ?-?out)$/],
  ['room', /^(oda(?: tipi)?|room(?: type)?)$/],
  ['board', /^(pansiyon|board|konsept)$/],
  ['tour', /^(tur(?: adi)?|tour)$/],
  ['agency', /^(acente|agency)$/],
  ['concierge', /^(konsiyerj|concierge)$/],
  ['price', /^(fiyat|tutar|ucret|price|satis(?: fiyati)?)$/],
  ['language', /^(dil|rehber dili|language)$/],
  ['from', /^(nereden|alinis yeri|alinis noktasi|from|pick ?-?up point)$/],
  ['to', /^(nereye|birakilis(?: yeri| noktasi)?|to|drop ?-?off)$/],
  ['vehicle', /^(arac(?: tipi)?|vehicle)$/],
  ['country', /^(ulke|uyruk|country|nationality)$/],
  ['note', /^(not|notlar|note|notes|aciklama|ozel istek)$/],
];
function labelOf(line) {
  const m = line.match(/^([^:：=]{1,40}?)\s*(?:[:：=]| - )\s*(.+)$/);
  if (!m) return null;
  const lab = norm(m[1]);
  for (const [k, re] of LABELS) if (re.test(lab)) return [k, m[2].trim()];
  return null;
}
const BOARD_MAP = [[/ultra/i, 'UAI'], [/her şey dahil|all inc|\bai\b/i, 'AI'], [/tam pansiyon|full board|\bfb\b/i, 'FB'], [/yarım pansiyon|half board|\bhb\b/i, 'HB'], [/kahvaltı|breakfast|\bbb\b/i, 'BB'], [/sadece oda|room only|\bro\b/i, 'RO']];

function moneyOf(s) {
  const m = String(s || '').match(/([\d.,]+)\s*(usd|\$|eur|€|euro|try|tl|₺|gbp|£)?/i);
  if (!m) return { amount: null, currency: null };
  const amount = num(m[1]);
  const c = (m[2] || '').toLowerCase();
  const currency = c === '$' || c === 'usd' ? 'USD' : c === '€' || c.startsWith('eur') ? 'EUR' : c === 'tl' || c === 'try' || c === '₺' ? 'TRY' : c === '£' || c === 'gbp' ? 'GBP' : null;
  return { amount, currency };
}

export function localParse(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const kv = {};
  const unlabeled = [];
  for (const line of lines) {
    const hit = labelOf(line);
    if (hit) { if (!kv[hit[0]]) kv[hit[0]] = hit[1]; } else unlabeled.push(line);
  }
  const warnings = [];
  let route = null;
  for (const line of unlabeled) {
    const m = line.match(/^(.+?)\s*(?:→|->|=>|➡️?|⇒|—>|–>|\s>\s)\s*(.+)$/);
    if (m) { route = [cleanPlace(m[1]), cleanPlace(m[2])]; break; }
  }
  const vip = /\bv[iİı]p\b/i.test(raw);
  let flightNo = kv.flight ? kv.flight.replace(/\s+/g, '').toUpperCase() : null;
  if (!flightNo) {
    const fm = raw.match(/\b([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{2,4})\b/);
    if (fm && /uçuş|uçak|flight|sefer/i.test(raw)) flightNo = (fm[1] + fm[2]).toUpperCase();
  }
  const dateStr = kv.date || (raw.match(/\b(\d{1,2}[./-]\d{1,2}[./-]\d{2,4})\b/) || [])[1];
  const date = parseDateLoose(dateStr);
  if (dateStr && !date) warnings.push(`Tarih anlaşılamadı: "${dateStr}"`);
  const paxN = kv.pax ? Number((kv.pax.match(/\d+/) || [])[0]) || null : (() => { const m = raw.match(/(\d+)\s*(kişi|pax|yetişkin|adults?|people|persons)\b/i); return m ? Number(m[1]) : null; })();
  const childN = kv.children ? Number((kv.children.match(/\d+/) || [])[0]) || 0 : (() => { const m = raw.match(/(\d+)\s*(çocuk|child|children|kids)\b/i); return m ? Number(m[1]) : null; })();
  const childAges = (() => { const m = raw.match(/(?:yaş|yaşları|ages?)\s*[:：]?\s*([\d,\s]+)/i); return m ? m[1].split(/[,\s]+/).filter(Boolean).map(Number) : []; })();
  const phoneRaw = kv.phone || (raw.match(/(\+?\d[\d\s()-]{8,}\d)/) || [])[1] || null;
  const email = kv.email || (raw.match(/[^\s@]+@[^\s@]+\.[^\s@]{2,}/) || [])[0] || null;
  const price = kv.price ? moneyOf(kv.price) : { amount: null, currency: null };

  const draft = {
    source: 'local', channel: null,
    agencyName: T(kv.agency), conciergeName: T(kv.concierge),
    customer: { fullName: T(kv.name), phone: phoneRaw ? normPhone(phoneRaw) : null, email: email && validEmail(email) ? email : null, country: T(kv.country), language: null },
    currency: price.currency, services: [], notes: T(kv.note), warnings,
  };
  if (draft.agencyName) draft.channel = 'B2B';
  if (draft.conciergeName) draft.channel = 'KONS';

  const isTransfer = !!route || /transfer/i.test(raw) || !!kv.from || !!kv.to || !!kv.arrival || !!kv.departure;
  const isHotel = !!kv.hotel || !!kv.checkin || !!kv.checkout;
  const isTour = !!kv.tour;

  if (isTransfer) {
    const from = route ? route[0] : cleanPlace(kv.from);
    const to = route ? route[1] : cleanPlace(kv.to);
    let direction = null;
    if (from && AIRPORT_RE.test(from)) direction = 'arrival';
    else if (to && AIRPORT_RE.test(to)) direction = 'departure';
    const flightTime = timeOf(direction === 'departure' ? kv.departure || kv.arrival : kv.arrival || kv.departure);
    const pickupTime = timeOf(kv.pickup);
    if (flightTime && !pickupTime) warnings.push(`Uçuş ${direction === 'departure' ? 'kalkış' : 'varış'} saati (${flightTime}) araç alınış saati olarak alınmadı; alınış saatini ayrıca girin.`);
    draft.services.push({
      type: 'transfer', from, to, date, direction: direction || 'other', flightNo, flightTime, pickupTime,
      pax: paxN, vehicle: kv.vehicle ? T(kv.vehicle) : null, serviceClass: vip ? 'VIP' : null,
      special: null, saleAmount: !isHotel && !isTour ? price.amount : null,
    });
  }
  if (isHotel) {
    let board = null;
    if (kv.board) for (const [re, code] of BOARD_MAP) if (re.test(kv.board)) { board = code; break; }
    draft.services.push({
      type: 'hotel', hotelName: cleanPlace(kv.hotel), city: null, checkIn: parseDateLoose(kv.checkin), checkOut: parseDateLoose(kv.checkout),
      rooms: null, roomType: T(kv.room), board, adults: paxN, children: childN, childAges, guests: draft.customer.fullName ? [draft.customer.fullName] : [],
      saleAmount: !isTour ? price.amount : null,
    });
  }
  if (isTour) {
    draft.services.push({
      type: 'tour', tourName: T(kv.tour), date, adults: paxN, children: childN, childAges, pickupPoint: null, pickupTime: timeOf(kv.pickup),
      language: T(kv.language), saleAmount: price.amount,
    });
  }
  if (!draft.services.length) warnings.push('Metinden hizmet türü (otel, transfer, tur) anlaşılamadı.');
  return draft;
}

// Claude için istem: fiyat/maliyet bilgisi GÖNDERİLMEZ
export function buildPrompt(text, store) {
  const tours = store.filter('tours', (t) => t.active !== false).map((t) => t.name).slice(0, 80);
  const agencies = store.filter('agencies', (a) => a.active !== false).map((a) => a.title).slice(0, 120);
  const konsiyerj = store.filter('concierges', (k) => k.active !== false).map((k) => `${k.fullName}${k.hotel ? ' (' + k.hotel + ')' : ''}`).slice(0, 120);
  return `Bir Türk seyahat acentesinin rezervasyon asistanısın. Aşağıdaki serbest metinden rezervasyon TASLAĞI çıkar.
KURALLAR:
- Yalnızca metinde açıkça yazan bilgileri doldur. Metinde olmayan bilgiyi tahmin etme, null bırak. Kişi sayısı, telefon, fiyat, para birimi, tedarikçi, satış kanalı yazmıyorsa null.
- Uçuş varış/kalkış saatini "flightTime" alanına yaz. Araç alınış saati metinde ayrıca yazmıyorsa "pickupTime" null kalsın; varış saatini alınış saati yapma.
- Tarihleri YYYY-MM-DD biçimine çevir ama değerini değiştirme (geçmiş tarih olsa bile değiştirme).
- Yer adlarını metindeki gibi yaz; yalnızca büyük/küçük harfi düzelt (ör. "Dalaman havalimanı" -> "Dalaman Havalimanı").
- "VIP" yazıyorsa transfer serviceClass "VIP" olsun; araç modeli yazmıyorsa vehicle null.
- Havalimanından otele giden transfer "arrival", otelden havalimanına "departure".
- Acente/konsiyerj/tur adlarını metinde geçtiği gibi yaz; eşleştirmeyi sistem yapar. Listede olmayan bir ad yazma.
- Alış fiyatı/maliyet alanı yoktur. Metinde satış fiyatı varsa saleAmount ve currency olarak yaz.
- Çelişki veya belirsizlik varsa "warnings" listesine Türkçe kısa not ekle.
Tanımlı turlar: ${JSON.stringify(tours)}
Tanımlı aktif acenteler: ${JSON.stringify(agencies)}
Tanımlı aktif konsiyerjler: ${JSON.stringify(konsiyerj)}
Yanıt YALNIZCA şu yapıda tek bir JSON nesnesi olsun:
{"channel":"B2B"|"B2C"|"KONS"|null,"agencyName":null,"conciergeName":null,
"customer":{"fullName":null,"phone":null,"email":null,"country":null,"language":null},
"currency":"USD"|"EUR"|"TRY"|"GBP"|null,
"services":[{"type":"transfer","from":null,"to":null,"date":null,"pickupTime":null,"flightNo":null,"flightTime":null,"direction":"arrival"|"departure"|"other"|null,"pax":null,"vehicle":null,"serviceClass":null,"special":null,"saleAmount":null},
{"type":"hotel","hotelName":null,"city":null,"checkIn":null,"checkOut":null,"rooms":null,"roomType":null,"board":"RO"|"BB"|"HB"|"FB"|"AI"|"UAI"|null,"adults":null,"children":null,"childAges":[],"guests":[],"saleAmount":null},
{"type":"tour","tourName":null,"date":null,"adults":null,"children":null,"childAges":[],"pickupPoint":null,"pickupTime":null,"language":null,"saleAmount":null}],
"notes":null,"warnings":[]}
"services" listesine yalnızca metinde geçen hizmetleri koy.
METİN:
"""
${String(text).slice(0, 6000)}
"""`;
}

export function sanitizeAiDraft(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const c = o.customer || {};
  const svc = Array.isArray(o.services) ? o.services : [];
  const okType = (t) => ['transfer', 'hotel', 'tour'].includes(t);
  return {
    source: 'claude',
    channel: ['B2B', 'B2C', 'KONS'].includes(o.channel) ? o.channel : null,
    agencyName: T(o.agencyName), conciergeName: T(o.conciergeName),
    customer: { fullName: T(c.fullName), phone: c.phone ? normPhone(c.phone) : null, email: c.email && validEmail(c.email) ? c.email : null, country: T(c.country), language: T(c.language) },
    currency: CURRENCIES.includes(o.currency) ? o.currency : null,
    services: svc.filter((s) => s && okType(s.type)).map((s) => ({
      ...s,
      date: s.date ? parseDateLoose(s.date) : null, checkIn: s.checkIn ? parseDateLoose(s.checkIn) : null, checkOut: s.checkOut ? parseDateLoose(s.checkOut) : null,
      pickupTime: s.pickupTime ? timeOf(s.pickupTime) : null, flightTime: s.flightTime ? timeOf(s.flightTime) : null,
      flightNo: s.flightNo ? String(s.flightNo).replace(/\s+/g, '').toUpperCase() : null,
      saleAmount: num(s.saleAmount), pax: num(s.pax), adults: num(s.adults), children: num(s.children), rooms: num(s.rooms),
      childAges: Array.isArray(s.childAges) ? s.childAges.map(Number).filter((x) => !isNaN(x)) : [],
      guests: Array.isArray(s.guests) ? s.guests.map(String) : [],
    })),
    notes: T(o.notes), warnings: Array.isArray(o.warnings) ? o.warnings.map(String).slice(0, 10) : [],
  };
}

// Ad eşleştirme yalnızca tanımlı AKTİF kayıtlarla yapılır
function matchByName(list, name, field) {
  if (!name) return null;
  const n = norm(name);
  let hit = list.find((x) => norm(x[field]) === n);
  if (!hit) hit = list.find((x) => norm(x[field]).includes(n) || n.includes(norm(x[field])));
  return hit || null;
}

// Taslak -> form verisi (kaydedilmemiş). Hiçbir kayıt veya mali hareket oluşturmaz.
export function draftToForm(store, draft, { newServiceId, existingCustomers = true } = {}) {
  const filled = [];
  const notes = [...(draft.warnings || [])];
  const f = (label, v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) filled.push({ label, value: Array.isArray(v) ? v.join(', ') : String(v) }); };
  const form = { channel: draft.channel || null, agencyId: null, conciergeId: null, currency: draft.currency || null, customerDraft: { ...draft.customer }, services: [], notesInternal: draft.notes || '' };
  if (draft.agencyName) {
    const a = matchByName(store.filter('agencies', (x) => x.active !== false), draft.agencyName, 'title');
    if (a) { form.agencyId = a.id; form.channel = 'B2B'; f('Acente', a.title); }
    else notes.push(`Metindeki acente "${draft.agencyName}" tanımlı aktif acenteler arasında yok; yöneticiye başvurun.`);
  }
  if (draft.conciergeName) {
    const k = matchByName(store.filter('concierges', (x) => x.active !== false), draft.conciergeName, 'fullName');
    if (k) { form.conciergeId = k.id; form.channel = 'KONS'; f('Konsiyerj', k.fullName); }
    else notes.push(`Metindeki konsiyerj "${draft.conciergeName}" tanımlı değil; yöneticiye başvurun.`);
  }
  f('Misafir', draft.customer.fullName); f('Telefon', draft.customer.phone); f('E-posta', draft.customer.email); f('Ülke', draft.customer.country);
  if (existingCustomers && (draft.customer.phone || draft.customer.email)) {
    const dup = store.find('customers', (c) => (draft.customer.phone && c.phone && normPhone(c.phone).slice(-10) === normPhone(draft.customer.phone).slice(-10)) || (draft.customer.email && c.email && c.email.toLowerCase() === draft.customer.email.toLowerCase()));
    if (dup) { form.customerMatchId = dup.id; notes.push(`Bu telefon/e-posta ile kayıtlı müşteri var: ${dup.fullName}. Mükerrer kayıt yerine mevcut kaydı kullanabilirsiniz.`); }
  }
  for (const s of draft.services || []) {
    const id = newServiceId ? newServiceId() : Math.random().toString(36).slice(2, 10);
    if (s.type === 'transfer') {
      form.services.push({ id, type: 'transfer', status: 'pending', from: s.from, to: s.to, date: s.date, direction: s.direction || 'other', flightNo: s.flightNo, flightTime: s.flightTime, pickupTime: s.pickupTime, pax: s.pax, vehicle: s.vehicle, serviceClass: s.serviceClass, special: s.special || '', supplierId: null, cost: null, costCurrency: 'EUR', sale: s.saleAmount });
      f('Alınış noktası', s.from); f('Bırakılış noktası', s.to); f('Transfer tarihi', s.date); f('Uçuş numarası', s.flightNo); f(s.direction === 'departure' ? 'Uçuş kalkış saati' : 'Uçuş varış saati', s.flightTime); f('Araç alınış saati', s.pickupTime); f('Kişi sayısı', s.pax); f('Hizmet tipi', s.serviceClass ? s.serviceClass + ' transfer' : null); f('Araç', s.vehicle);
    }
    if (s.type === 'hotel') {
      form.services.push({ id, type: 'hotel', status: 'pending', hotelName: s.hotelName, city: s.city, checkIn: s.checkIn, checkOut: s.checkOut, rooms: s.rooms, roomType: s.roomType, board: s.board, adults: s.adults, children: s.children || 0, childAges: s.childAges || [], guests: s.guests && s.guests.length ? s.guests : draft.customer.fullName ? [draft.customer.fullName] : [], transfer: (draft.services || []).some((x) => x.type === 'transfer') ? 'yes' : 'no', supplierId: null, cost: null, costCurrency: 'EUR', sale: s.saleAmount });
      f('Otel', s.hotelName); f('Giriş', s.checkIn); f('Çıkış', s.checkOut); f('Oda tipi', s.roomType); f('Pansiyon', s.board); f('Yetişkin', s.adults);
    }
    if (s.type === 'tour') {
      const tour = matchByName(store.filter('tours', (x) => x.active !== false), s.tourName, 'name');
      if (s.tourName && !tour) notes.push(`Metindeki tur "${s.tourName}" katalogda yok.`);
      form.services.push({ id, type: 'tour', status: 'pending', tourId: tour ? tour.id : null, date: s.date, adults: s.adults, children: s.children || 0, childAges: s.childAges || [], pickupPoint: s.pickupPoint, pickupTime: s.pickupTime, language: s.language, supplierId: null, sale: s.saleAmount, saleFromText: s.saleAmount, rest: { has: false, amount: null, currency: null } });
      f('Tur', tour ? tour.name : null); f('Tur tarihi', s.date); f('Yetişkin', s.adults); f('Alınış saati', s.pickupTime); f('Dil', s.language);
    }
  }
  return { form, filled, notes };
}
