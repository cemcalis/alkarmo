// Örnek veri: dokümandaki senaryolar (800/1.000/1.200, REST 80/120, haziran tarife değişikliği, iptal-iade) + gerçek TCMB kurları
import { uid, todayISO, addDays, nowISO, monthOf } from './util.js';
import { roleTemplate } from './engine/perms.js';
import {
  createUser, saveAgency, saveConcierge, saveCustomer, saveSupplier, saveTour, saveSeason, saveTariff, applyTariffChange, saveAccount,
  saveReservation, newReservation, newService, savePayment, verifyRest, cancelServices, saveExpense, saveTransfer, generateVouchers,
  createInvoice, markNotification, saveSettings, invoiceBasis,
} from './engine/ops.js';
import { emptyMonth, seasonMonths } from './engine/pricing.js';

// TCMB gösterge niteliğindeki kurlar (tcmb.gov.tr/kurlar, Ekim 2026). 28-29 Ekim'de yayım yok (Cumhuriyet Bayramı).
export const TCMB_OCT_2026 = [
  ['2026-10-16', { USD: [49.3573, 49.4463, 49.3228, 49.5204], EUR: [55.5179, 55.618, 55.4791, 55.7014], GBP: [65.6633, 66.0056, 65.6173, 66.1047] }],
  ['2026-10-19', { USD: [49.4632, 49.5523, 49.4286, 49.6267], EUR: [55.4677, 55.5676, 55.4288, 55.6509], GBP: [65.8058, 66.1489, 65.7598, 66.2481] }],
  ['2026-10-20', { USD: [49.4889, 49.578, 49.4542, 49.6524], EUR: [55.5191, 55.6191, 55.4802, 55.7025], GBP: [65.9375, 66.2813, 65.8913, 66.3807] }],
  ['2026-10-21', { USD: [49.5123, 49.6015, 49.4776, 49.6759], EUR: [55.578, 55.6781, 55.5391, 55.7616], GBP: [66.1944, 66.5396, 66.1481, 66.6394] }],
  ['2026-10-22', { USD: [49.5389, 49.6281, 49.5042, 49.7026], EUR: [55.6041, 55.7043, 55.5652, 55.7878], GBP: [66.2399, 66.5852, 66.1935, 66.6851] }],
  ['2026-10-23', { USD: [49.5647, 49.654, 49.53, 49.7285], EUR: [55.4997, 55.5997, 55.4608, 55.6831], GBP: [66.1874, 66.5325, 66.1411, 66.6323] }],
  ['2026-10-26', { USD: [49.6732, 49.7627, 49.6385, 49.8374], EUR: [55.6539, 55.7542, 55.6149, 55.8378], GBP: [66.2204, 66.5656, 66.174, 66.6655] }],
  ['2026-10-27', { USD: [49.6997, 49.7892, 49.6649, 49.8639], EUR: [55.4243, 55.5241, 55.3855, 55.6074], GBP: [66.0944, 66.4389, 66.0481, 66.5386] }],
];
export function tcmbRateDocs() {
  const out = [];
  for (const [date, m] of TCMB_OCT_2026) for (const [cur, v] of Object.entries(m)) {
    out.push({ id: `${cur}_${date}`, currency: cur, date, unit: 1, ForexBuying: v[0], ForexSelling: v[1], BanknoteBuying: v[2], BanknoteSelling: v[3], source: 'TCMB', sourceNote: 'tcmb.gov.tr/kurlar', by: 'system', ts: nowISO() });
  }
  return out;
}

function monthsTable(season, f) {
  const months = {};
  for (const ym of seasonMonths(season)) months[ym] = f(ym);
  return months;
}
const P = (buyA, buyC, b2b, b2c, kons) => ({ buy: { adult: buyA, child: buyC, group: null }, sale: { b2b: { adult: b2b[0], child: b2b[1], group: null }, b2c: { adult: b2c[0], child: b2c[1], group: null }, kons: { adult: kons[0], child: kons[1], group: null } } });
const G = (buy, b2b, b2c, kons) => ({ buy: { adult: null, child: null, group: buy }, sale: { b2b: { adult: null, child: null, group: b2b }, b2c: { adult: null, child: null, group: b2c }, kons: { adult: null, child: null, group: kons } } });

export async function loadDemo(store, admin, { onStep } = {}) {
  const T = todayISO();
  const D = (n) => addDays(T, n);
  const step = (s) => onStep && onStep(s);
  step('Şirket ve kur bilgileri');
  const st = store.settings();
  await saveSettings(store, admin, { company: { ...st.company, brand: st.company.brand || 'FTS Travel', legalName: st.company.legalName || 'FTS Travel', address: 'Lara, Muratpaşa / Antalya', phone: '+90 242 555 01 01', whatsapp: '+90 532 555 01 01', email: 'operasyon@ftstravel.example', website: 'ftstravel.example' }, demo: true }, 'Örnek veriler');
  await store.putMany(tcmbRateDocs().map((d) => ['fxRates', d]));
  await store.put('fxEvents', { id: uid(), ts: nowISO(), type: 'not-published', message: '28-29 Ekim 2026 resmi tatil: TCMB kur yayımlamadı; işlemlerde son yayımlanan 27.10.2026 kuru kullanılır.', by: 'system' });

  step('Kasa ve banka hesapları');
  const acc = {};
  for (const [k, name, type, cur, opening] of [
    ['kTRY', 'Kasa – TL', 'cash', 'TRY', 15000], ['kUSD', 'Kasa – USD', 'cash', 'USD', 0], ['kEUR', 'Kasa – EUR', 'cash', 'EUR', 0],
    ['bTRY', 'Banka – TL hesabı', 'bank', 'TRY', 250000], ['bUSD', 'Banka – USD hesabı', 'bank', 'USD', 3000], ['bEUR', 'Banka – EUR hesabı', 'bank', 'EUR', 5000],
  ]) acc[k] = await saveAccount(store, admin, { name, type, currency: cur, opening, openingDate: D(-20) });

  step('Personel hesapları');
  const ali = await createUser(store, admin, { username: 'ali', password: 'Satis2026', fullName: 'Ali Yılmaz', role: 'sales', whatsapp: '+90 530 000 00 11' });
  const ayse = await createUser(store, admin, { username: 'ayse', password: 'Satis2026', fullName: 'Ayşe Demir', role: 'sales', whatsapp: '+90 530 000 00 12' });
  const kerem = await createUser(store, admin, { username: 'kerem', password: 'Operasyon26', fullName: 'Kerem Aksoy', role: 'ops', whatsapp: '+90 530 000 00 13' });
  const zeynep = await createUser(store, admin, { username: 'zeynep', password: 'Muhasebe26', fullName: 'Zeynep Kaya', role: 'accounting', whatsapp: '+90 530 000 00 14' });

  step('Acente, konsiyerj, müşteri ve tedarikçiler');
  const ag = {};
  ag.anatolia = await saveAgency(store, admin, { code: 'AC-001', title: 'Anatolia Reisen GmbH', country: 'Almanya', city: 'Köln', phone: '+49 221 000 1100', email: 'booking@anatolia-reisen.example', contacts: [{ name: 'Petra Schulz', title: 'Rezervasyon', phone: '+49 221 000 1101', email: 'petra@anatolia-reisen.example' }], invoice: { title: 'Anatolia Reisen GmbH', taxNo: 'DE000111222', address: 'Domstraße 1, 50668 Köln' }, paymentTerms: 'Hizmetten 7 gün önce', responsibleId: ali.id, active: true });
  ag.blue = await saveAgency(store, admin, { code: 'AC-002', title: 'Blue Coast Holidays Ltd', country: 'Birleşik Krallık', city: 'Londra', phone: '+44 20 0000 2200', email: 'ops@bluecoast.example', contacts: [{ name: 'James Carter', title: 'Operasyon', phone: '+44 20 0000 2201', email: 'james@bluecoast.example' }], invoice: { title: 'Blue Coast Holidays Ltd', taxNo: 'GB000333444', address: '12 Harbour St, London' }, paymentTerms: 'Aylık cari, 30 gün', responsibleId: ayse.id, active: true });
  ag.baltic = await saveAgency(store, admin, { code: 'AC-003', title: 'Baltic Sun Travel', country: 'Letonya', city: 'Riga', phone: '+371 6000 3300', email: 'info@balticsun.example', contacts: [{ name: 'Ilze Berzina', title: 'Satış', phone: '+371 6000 3301', email: 'ilze@balticsun.example' }], invoice: { title: 'SIA Baltic Sun Travel', taxNo: 'LV000555666', address: 'Brivibas iela 10, Riga' }, paymentTerms: 'Misafir girişinde', responsibleId: ali.id, active: true });
  ag.old = await saveAgency(store, admin, { code: 'AC-004', title: 'Eski Rota Turizm', country: 'Türkiye', city: 'İzmir', phone: '+90 232 000 44 00', email: 'eskirota@example.com', contacts: [], invoice: { title: 'Eski Rota Turizm Ltd. Şti.' }, paymentTerms: 'Peşin', responsibleId: ali.id, active: false });

  const ko = {};
  ko.elif = await saveConcierge(store, admin, { fullName: 'Elif Arslan', hotel: 'Lara Palace Hotel', phone: '+90 530 000 21 01', email: 'konsiyerj@larapalace.example', active: true });
  ko.murat = await saveConcierge(store, admin, { fullName: 'Murat Çelik', hotel: 'Side Garden Resort', phone: '+90 530 000 21 02', active: true });
  ko.selin = await saveConcierge(store, admin, { fullName: 'Selin Aydın', hotel: 'Kaleiçi Butik Otel', phone: '+90 530 000 21 03', active: true });
  ko.burak = await saveConcierge(store, admin, { fullName: 'Burak Şen', hotel: 'Belek Sahil Otel', phone: '+90 530 000 21 04', active: false });

  const cu = {};
  const C = (d, by = admin) => saveCustomer(store, by, d);
  cu.mehmet = await C({ fullName: 'Mehmet Yıldız', pax: 2, phone: '+49 151 0000 1122', email: 'mehmet.yildiz@example.com', country: 'Almanya', language: 'Türkçe' }, ali);
  cu.emma = await C({ fullName: 'Emma Clarke', pax: 2, phone: '+44 7700 900111', email: 'emma.clarke@example.com', country: 'Birleşik Krallık', language: 'İngilizce' }, ayse);
  cu.hans = await C({ fullName: 'Hans Müller', pax: 4, phone: '+49 160 0000 2233', email: 'hans.mueller@example.com', country: 'Almanya', language: 'Almanca' }, ayse);
  cu.olga = await C({ fullName: 'Olga Petrova', pax: 2, phone: '+7 916 000 3344', country: 'Rusya', language: 'Rusça' }, ali);
  cu.jan = await C({ fullName: 'Jan Kowalski', pax: 2, phone: '+48 600 000 455', email: 'jan.k@example.com', country: 'Polonya', language: 'Lehçe' }, ali);
  cu.liga = await C({ fullName: 'Liga Ozola', pax: 2, phone: '+371 2000 5566', country: 'Letonya', language: 'İngilizce' }, ali);
  cu.ahmet = await C({ fullName: 'Ahmet Kaya', pax: 3, phone: '+90 532 000 66 77', email: 'ahmet.kaya@example.com', country: 'Türkiye', language: 'Türkçe' }, ayse);
  cu.fatima = await C({ fullName: 'Fatima Al-Hassan', pax: 3, phone: '+966 50 000 7788', country: 'Suudi Arabistan', language: 'Arapça' }, ayse);
  cu.klaus = await C({ fullName: 'Klaus Weber', pax: 2, phone: '+49 170 0000 8899', email: 'klaus.weber@example.com', country: 'Almanya', language: 'Almanca' }, ali);
  cu.anna = await C({ fullName: 'Anna Novak', pax: 2, phone: '+420 600 000 990', country: 'Çekya', language: 'İngilizce' }, ayse);

  const su = {};
  const S = (d) => saveSupplier(store, admin, { currencies: ['EUR', 'USD', 'TRY'], paymentTerms: 'Aylık', active: true, ...d });
  su.lara = await S({ code: 'TD-01', title: 'Lara Palace Hotel', types: ['hotel'], city: 'Antalya', phone: '+90 242 000 10 10', email: 'rez@larapalace.example' });
  su.kaleici = await S({ code: 'TD-02', title: 'Kaleiçi Butik Otel', types: ['hotel'], city: 'Antalya', phone: '+90 242 000 10 20' });
  su.jiva = await S({ code: 'TD-03', title: 'Jiva Beach Resort', types: ['hotel'], city: 'Muğla', phone: '+90 252 000 10 30' });
  su.magara = await S({ code: 'TD-04', title: 'Kapadokya Mağara Suites', types: ['hotel'], city: 'Nevşehir', phone: '+90 384 000 10 40' });
  su.akdeniz = await S({ code: 'TD-05', title: 'Akdeniz VIP Transfer', types: ['transfer'], city: 'Antalya', phone: '+90 530 000 31 01' });
  su.dalaman = await S({ code: 'TD-06', title: 'Dalaman Shuttle Turizm', types: ['transfer'], city: 'Muğla', phone: '+90 530 000 31 02' });
  su.istPrime = await S({ code: 'TD-07', title: 'İstanbul Prime Transfer', types: ['transfer'], city: 'İstanbul', phone: '+90 530 000 31 03' });
  su.pamukkale = await S({ code: 'TD-08', title: 'Pamukkale Gezi Organizasyon', types: ['tour'], city: 'Denizli', phone: '+90 258 000 41 01', currencies: ['USD'] });
  su.balon = await S({ code: 'TD-09', title: 'Kapadokya Balon Hizmetleri', types: ['tour'], city: 'Nevşehir', phone: '+90 384 000 41 02', currencies: ['EUR'] });
  su.tekne = await S({ code: 'TD-10', title: 'Kemer Mavi Tekne', types: ['tour'], city: 'Antalya', phone: '+90 242 000 41 03', currencies: ['USD'] });
  su.rafting = await S({ code: 'TD-11', title: 'Toros Rafting', types: ['tour'], city: 'Antalya', phone: '+90 242 000 41 04', currencies: ['EUR'] });
  su.sehir = await S({ code: 'TD-12', title: 'Antalya Şehir Turları', types: ['tour'], city: 'Antalya', phone: '+90 242 000 41 05' });
  su.bogaz = await S({ code: 'TD-13', title: 'Boğaz Tekne Turları', types: ['tour'], city: 'İstanbul', phone: '+90 212 000 41 06', currencies: ['TRY', 'EUR'] });

  step('Tur kataloğu, sezonlar ve tarifeler');
  const ty = Number(T.slice(0, 4)), tm = Number(T.slice(5, 7));
  const Y = tm >= 4 ? ty : ty - 1;
  const yaz = await saveSeason(store, admin, { name: `${Y} Yaz`, start: `${Y}-04`, end: `${Y}-10` });
  const kis = await saveSeason(store, admin, { name: `${Y}-${String(Y + 1).slice(2)} Kış`, start: `${Y}-11`, end: `${Y + 1}-03` });
  const yaz2 = await saveSeason(store, admin, { name: `${Y + 1} Yaz`, start: `${Y + 1}-04`, end: `${Y + 1}-10` });
  const to = {};
  to.pamukkale = await saveTour(store, admin, { code: 'TR-01', name: 'Pamukkale & Hierapolis günübirlik', city: 'Denizli', duration: '14 saat', included: 'Ulaşım, öğle yemeği, ören yeri girişi, rehber', defaultPickup: 'Otel lobisi', languages: ['İngilizce', 'Almanca', 'Rusça', 'Lehçe'] });
  to.balon = await saveTour(store, admin, { code: 'TR-02', name: 'Kapadokya balon turu', city: 'Nevşehir', duration: '3 saat', included: 'Otel transferi, 1 saat uçuş, sertifika, hafif kahvaltı', defaultPickup: 'Otel önü 04:30', languages: ['İngilizce', 'Türkçe'] });
  to.tekne = await saveTour(store, admin, { code: 'TR-03', name: 'Kemer korsan tekne turu', city: 'Antalya', duration: '7 saat', included: 'Tekne, öğle yemeği, transfer', defaultPickup: 'Otel lobisi', languages: ['İngilizce', 'Rusça', 'Almanca'] });
  to.rafting = await saveTour(store, admin, { code: 'TR-04', name: 'Köprülü Kanyon rafting', city: 'Antalya', duration: '8 saat', included: 'Ekipman, rehber, öğle yemeği, transfer', defaultPickup: 'Otel lobisi', languages: ['İngilizce', 'Almanca', 'Rusça'] });
  to.sehir = await saveTour(store, admin, { code: 'TR-05', name: 'Kaleiçi & Düden Şelalesi şehir turu', city: 'Antalya', duration: '6 saat', included: 'Transfer, rehber, müze girişi', defaultPickup: 'Otel lobisi', languages: ['İngilizce', 'Almanca', 'Türkçe'] });
  to.jeep = await saveTour(store, admin, { code: 'TR-06', name: 'Toros Dağları jeep safari', city: 'Antalya', duration: '7 saat', included: 'Jeep (6 kişiye kadar), öğle yemeği', defaultPickup: 'Otel lobisi', languages: ['İngilizce', 'Rusça'] });
  to.bogaz = await saveTour(store, admin, { code: 'TR-07', name: 'İstanbul Boğaz turu', city: 'İstanbul', duration: '3 saat', included: 'Tekne, rehber, çay ikramı', defaultPickup: 'Eminönü iskele', languages: ['Türkçe', 'İngilizce', 'Arapça'] });

  const ages = { freeMax: 2, childMax: 11 };
  const tf = (tour, sup, season, currency, f, extra = {}) => saveTariff(store, admin, { tourId: tour.id, supplierId: sup.id, seasonId: season.id, currency, unit: 'person', ageRules: ages, months: monthsTable(season, f), ...extra });
  for (const season of [yaz, yaz2]) {
    await tf(to.pamukkale, su.pamukkale, season, 'USD', () => P(40, 20, [48, 24], [60, 30], [52, 26]));
    await tf(to.balon, su.balon, season, 'EUR', () => P(150, 150, [175, 175], [230, 230], [205, 205]), { ageRules: { freeMax: 5, childMax: 5 } });
    await tf(to.rafting, su.rafting, season, 'EUR', () => P(25, 15, [32, 19], [45, 25], [38, 22]), { ageRules: { freeMax: 6, childMax: 12 } });
    await tf(to.sehir, su.sehir, season, 'EUR', () => P(18, 9, [24, 12], [35, 18], [29, 15]));
    await tf(to.bogaz, su.bogaz, season, 'TRY', () => P(1000, 500, [1250, 625], [1750, 875], [1500, 750]));
    await saveTariff(store, admin, { tourId: to.jeep.id, supplierId: su.rafting.id, seasonId: season.id, currency: 'EUR', unit: 'group', groupSize: 6, ageRules: ages, months: monthsTable(season, () => G(170, 210, 290, 255)) });
  }
  // Doküman örneği: Nisan-Mayıs 20 USD; Haziran'dan itibaren 25 USD (önceki aylar ve kayıtlı rezervasyonlar değişmez)
  const tekneYaz = await tf(to.tekne, su.tekne, yaz, 'USD', () => P(20, 10, [26, 13], [35, 18], [30, 15]));
  await applyTariffChange(store, admin, tekneYaz.id, `${Y}-06`, { 'buy.adult': 25, 'buy.child': 12.5 }, 'Tedarikçi fiyat listesi: haziran zammı');
  await tf(to.tekne, su.tekne, yaz2, 'USD', () => P(25, 12.5, [31, 16], [40, 20], [35, 18]));
  await tf(to.tekne, su.tekne, kis, 'USD', () => P(25, 12.5, [31, 16], [40, 20], [35, 18]));
  await tf(to.pamukkale, su.pamukkale, kis, 'USD', () => P(40, 20, [48, 24], [60, 30], [52, 26]));
  await tf(to.pamukkale, su.sehir, kis, 'USD', () => P(42, 21, [50, 25], [62, 31], [54, 27]), { ageRules: { freeMax: 3, childMax: 12 } });
  await tf(to.balon, su.balon, kis, 'EUR', () => P(130, 130, [155, 155], [200, 200], [180, 180]), { ageRules: { freeMax: 5, childMax: 5 } });
  await tf(to.rafting, su.rafting, kis, 'EUR', () => P(22, 13, [29, 17], [40, 22], [34, 20]), { ageRules: { freeMax: 6, childMax: 12 } });
  await tf(to.sehir, su.sehir, kis, 'EUR', () => P(16, 8, [22, 11], [30, 15], [26, 13]));
  await saveTariff(store, admin, { tourId: to.jeep.id, supplierId: su.rafting.id, seasonId: kis.id, currency: 'EUR', unit: 'group', groupSize: 6, ageRules: ages, months: monthsTable(kis, () => G(150, 190, 260, 230)) });
  await tf(to.bogaz, su.bogaz, kis, 'TRY', () => P(900, 450, [1150, 575], [1600, 800], [1400, 700]));

  step('Rezervasyonlar');
  const R = async (actor, base, services, finalize = true) => {
    const r = { ...newReservation(actor), ...base };
    r.services = services.map((s) => ({ ...newService(s.type, r), ...s }));
    const out = await saveReservation(store, actor, r, { finalize });
    return out.res;
  };
  // 1) Doküman 7. bölüm: A acentesi (Anatolia) talebi, Mehmet Bey otelde ödüyor. 800 alış / 1.000 acente / 1.200 müşteri
  const r1 = await R(ali, { channel: 'B2B', agencyId: ag.anatolia.id, customerId: cu.mehmet.id, guestName: 'Mehmet Yıldız', payer: 'customer', currency: 'USD', customerAmount: 1200, saleDate: D(-6), dueDate: D(3), notesCustomer: 'Erken giriş talebi iletilmiştir; otel teyidine bağlıdır.', invoiceParty: 'agency' }, [
    { type: 'hotel', status: 'confirmed', hotelName: 'Lara Palace Hotel', city: 'Antalya', supplierId: su.lara.id, checkIn: D(3), checkOut: D(10), rooms: 1, roomType: 'Deluxe deniz manzaralı', board: 'AI', adults: 2, children: 0, guests: ['Mehmet Yıldız', 'Ayten Yıldız'], confirmationNo: 'LP-88412', transfer: 'no', cost: 800, costCurrency: 'USD', sale: 1000 },
  ]);
  // 2) B2C yalnızca transfer: Dalaman Havalimanı → Jiva Beach Resort, bugün
  const r2 = await R(ayse, { channel: 'B2C', customerId: cu.emma.id, guestName: 'Emma Clarke', currency: 'EUR', saleDate: D(-9), remindCustomer: true }, [
    { type: 'transfer', status: 'confirmed', direction: 'arrival', from: 'Dalaman Havalimanı', to: 'Jiva Beach Resort', date: T, pickupTime: '14:30', flightNo: 'BA2724', flightTime: '13:55', pax: 2, vehicle: 'VIP Vito', serviceClass: 'VIP', supplierId: su.dalaman.id, driverName: 'Hakan Öz', driverPhone: '+90 530 000 51 01', cost: 55, costCurrency: 'EUR', sale: 85 },
  ]);
  // 3) Otel + gidiş/dönüş transfer + tur (otel voucher'ında transfer var; tur ayrı voucher)
  const r3 = await R(ayse, { channel: 'B2C', customerId: cu.hans.id, guestName: 'Hans Müller', currency: 'EUR', saleDate: D(-8), dueDate: D(1) }, [
    { type: 'hotel', status: 'confirmed', hotelName: 'Kaleiçi Butik Otel', city: 'Antalya', supplierId: su.kaleici.id, checkIn: D(1), checkOut: D(5), rooms: 2, roomType: 'Standart', board: 'BB', adults: 2, children: 2, childAges: [8, 13], guests: ['Hans Müller', 'Greta Müller', 'Lena Müller', 'Paul Müller'], transfer: 'yes', confirmationNo: 'KB-2231', cost: 480, costCurrency: 'EUR', sale: 720 },
    { type: 'transfer', status: 'confirmed', direction: 'arrival', from: 'Antalya Havalimanı (AYT)', to: 'Kaleiçi Butik Otel', date: D(1), pickupTime: '10:45', flightNo: 'XQ141', flightTime: '10:15', pax: 4, vehicle: 'Vito', serviceClass: 'Standart', supplierId: su.akdeniz.id, cost: 30, costCurrency: 'EUR', sale: 50 },
    { type: 'transfer', status: 'confirmed', direction: 'departure', from: 'Kaleiçi Butik Otel', to: 'Antalya Havalimanı (AYT)', date: D(5), pickupTime: '08:30', flightNo: 'XQ142', flightTime: '11:40', pax: 4, vehicle: 'Vito', serviceClass: 'Standart', supplierId: su.akdeniz.id, cost: 30, costCurrency: 'EUR', sale: 50 },
    { type: 'tour', status: 'confirmed', tourId: to.sehir.id, supplierId: su.sehir.id, date: D(3), adults: 3, children: 1, childAges: [8], pickupPoint: 'Kaleiçi Butik Otel lobisi', pickupTime: '09:00', language: 'Almanca' },
  ]);
  // 4) Konsiyerj kanalı: Elif Arslan, standart Konsiyerj fiyatı yerine farklı fiyat -> yöneticiye uyarı
  const r4 = { ...newReservation(ali), channel: 'KONS', conciergeId: ko.elif.id, customerId: cu.olga.id, guestName: 'Olga Petrova', currency: 'USD', saleDate: D(-2) };
  r4.services = [{ ...newService('tour', r4), status: 'confirmed', tourId: to.tekne.id, supplierId: su.tekne.id, date: D(2), adults: 2, children: 0, pickupPoint: 'Lara Palace Hotel lobisi', pickupTime: '08:15', language: 'Rusça' }];
  let r4s = (await saveReservation(store, ali, r4, { finalize: true })).res;
  r4s = (await saveReservation(store, ali, { ...r4s, baseRev: r4s.rev, services: r4s.services.map((s) => ({ ...s, sale: 56, saleManual: true })) }, { finalize: true })).res;
  // 5) REST: alış 80, satış 120, müşteri FTS'ye 20, tedarikçiye 100 REST
  const r5 = await R(ali, { channel: 'B2C', customerId: cu.jan.id, guestName: 'Jan Kowalski', currency: 'USD', saleDate: D(-5) }, [
    { type: 'tour', status: 'completed', tourId: to.pamukkale.id, supplierId: su.pamukkale.id, date: D(-1), adults: 2, children: 0, pickupPoint: 'Side Garden Resort', pickupTime: '05:30', language: 'Lehçe', rest: { has: true, amount: 100, currency: 'USD', supplierId: su.pamukkale.id } },
  ]);
  // 6-7) Blue Coast: acente öder; toplu ödeme iki rezervasyona dağıtılır, kalanı avans
  const r6 = await R(ayse, { channel: 'B2B', agencyId: ag.blue.id, customerId: cu.anna.id, guestName: 'Anna Novak', payer: 'agency', currency: 'EUR', saleDate: D(-7), dueDate: D(-1) }, [
    { type: 'transfer', status: 'confirmed', direction: 'arrival', from: 'Antalya Havalimanı (AYT)', to: 'Side Garden Resort', date: D(1), pickupTime: '16:20', flightNo: 'LS1781', flightTime: '15:40', pax: 2, vehicle: 'Vito', serviceClass: 'Standart', supplierId: su.akdeniz.id, cost: 35, costCurrency: 'EUR', sale: 48 },
    { type: 'tour', status: 'confirmed', tourId: to.rafting.id, supplierId: su.rafting.id, date: D(2), adults: 2, children: 0, pickupPoint: 'Side Garden Resort', pickupTime: '08:00', language: 'İngilizce' },
  ]);
  const r7 = await R(ayse, { channel: 'B2B', agencyId: ag.blue.id, customerId: cu.emma.id, guestName: 'Emma Clarke', payer: 'agency', currency: 'EUR', saleDate: D(-4), dueDate: D(10) }, [
    { type: 'hotel', status: 'pending', hotelName: 'Kapadokya Mağara Suites', city: 'Nevşehir', supplierId: su.magara.id, checkIn: D(12), checkOut: D(15), rooms: 1, roomType: 'Mağara süit', board: 'BB', adults: 2, children: 0, guests: ['Emma Clarke', 'Tom Clarke'], transfer: 'no', cost: 540, costCurrency: 'EUR', sale: 690 },
    { type: 'tour', status: 'confirmed', tourId: to.balon.id, supplierId: su.balon.id, date: D(13), adults: 2, children: 0, pickupPoint: 'Kapadokya Mağara Suites', pickupTime: '04:30', language: 'İngilizce' },
  ]);
  // 8) Doküman 9. bölüm: tahsilat 1.200, acente satışı 1.000, tedarikçiye 800 ödendi, sonra tam iadeli iptal
  const r8 = await R(ali, { channel: 'B2B', agencyId: ag.baltic.id, customerId: cu.liga.id, guestName: 'Liga Ozola', payer: 'customer', currency: 'USD', customerAmount: 1200, saleDate: D(-12) }, [
    { type: 'hotel', status: 'confirmed', hotelName: 'Lara Palace Hotel', city: 'Antalya', supplierId: su.lara.id, checkIn: D(6), checkOut: D(13), rooms: 1, roomType: 'Deluxe', board: 'AI', adults: 2, children: 0, guests: ['Liga Ozola', 'Martins Ozols'], transfer: 'no', confirmationNo: 'LP-88019', cost: 800, costCurrency: 'USD', sale: 1000 },
  ]);
  // 9) Taslak: eksik bilgiyle kaydedilmiş (kişi sayısı, satış tutarı, tedarikçi)
  await R(ayse, { channel: 'B2C', customerId: cu.fatima.id, guestName: 'Fatima Al-Hassan', currency: 'EUR', saleDate: T, notesInternal: 'WhatsApp üzerinden gelen talep; otel seçimi bekleniyor.' }, [
    { type: 'hotel', status: 'pending', hotelName: 'Lara Palace Hotel', city: 'Antalya', checkIn: D(18), checkOut: D(25), rooms: 1, roomType: 'Aile odası', board: 'AI', adults: null, children: 1, childAges: [], guests: ['Fatima Al-Hassan'], transfer: 'no', sale: null },
  ], false);
  // 10) İstanbul, TL: transfer + Boğaz turu, ödenmemiş, vadesi yakın
  const r10 = await R(ayse, { channel: 'B2C', customerId: cu.ahmet.id, guestName: 'Ahmet Kaya', currency: 'TRY', saleDate: D(-3), dueDate: D(2) }, [
    { type: 'transfer', status: 'confirmed', direction: 'arrival', from: 'İstanbul Havalimanı (IST)', to: 'Sultanahmet Palas Otel', date: D(7), pickupTime: '19:10', flightNo: 'TK2413', flightTime: '18:30', pax: 3, vehicle: 'Vito', serviceClass: 'Standart', supplierId: su.istPrime.id, cost: 1800, costCurrency: 'TRY', sale: 2900 },
    { type: 'tour', status: 'confirmed', tourId: to.bogaz.id, supplierId: su.bogaz.id, date: D(8), adults: 2, children: 1, childAges: [9], pickupPoint: 'Eminönü iskele', pickupTime: '13:30', language: 'Türkçe' },
  ]);
  // 11) Doküman: acenteye satış 1.000, müşteriden 700 -> 300 acenteden alacak; acente 300'ü önceden ödedi
  const r11 = await R(ali, { channel: 'B2B', agencyId: ag.anatolia.id, customerId: cu.klaus.id, guestName: 'Klaus Weber', payer: 'split', currency: 'EUR', customerAmount: 700, agencyAmount: 300, saleDate: D(-10), dueDate: D(15) }, [
    { type: 'hotel', status: 'confirmed', hotelName: 'Lara Palace Hotel', city: 'Antalya', supplierId: su.lara.id, checkIn: D(20), checkOut: D(27), rooms: 1, roomType: 'Standart kara manzaralı', board: 'AI', adults: 2, children: 0, guests: ['Klaus Weber', 'Ute Weber'], transfer: 'no', cost: 780, costCurrency: 'EUR', sale: 1000 },
  ]);
  // 12) Tamamlanmış geçmiş satış
  const r12 = await R(ayse, { channel: 'B2C', customerId: cu.anna.id, guestName: 'Anna Novak', currency: 'EUR', saleDate: D(-13) }, [
    { type: 'tour', status: 'completed', tourId: to.sehir.id, supplierId: su.sehir.id, date: D(-3), adults: 2, children: 0, pickupPoint: 'Side Garden Resort', pickupTime: '08:45', language: 'İngilizce' },
  ]);

  step('Tahsilat, ödeme, REST ve iptal kayıtları');
  const pay = (actor, p) => savePayment(store, actor, p);
  await pay(ali, { kind: 'collection', party: { type: 'customer', id: cu.mehmet.id }, payerName: 'Mehmet Yıldız', date: D(-1), amount: 600, currency: 'USD', method: 'Nakit', accountId: acc.kUSD.id, allocations: [{ resId: r1.id, amount: 600, currency: 'USD' }], note: 'Ön ödeme, kalanı otelde' });
  await pay(ayse, { kind: 'collection', party: { type: 'customer', id: cu.emma.id }, payerName: 'Emma Clarke', date: D(-9), amount: 85, currency: 'EUR', method: 'Kredi kartı', accountId: acc.bEUR.id, allocations: [{ resId: r2.id, amount: 85, currency: 'EUR' }] });
  await pay(ayse, { kind: 'collection', party: { type: 'customer', id: cu.hans.id }, payerName: 'Hans Müller', date: D(-5), amount: 500, currency: 'EUR', method: 'Havale / EFT', accountId: acc.bEUR.id, allocations: [{ resId: r3.id, amount: 500, currency: 'EUR' }], note: 'Kapora' });
  await pay(ali, { kind: 'collection', party: { type: 'customer', id: cu.jan.id }, payerName: 'Jan Kowalski', date: D(-2), amount: 20, currency: 'USD', method: 'Nakit', accountId: acc.kUSD.id, allocations: [{ resId: r5.id, amount: 20, currency: 'USD' }] });
  await verifyRest(store, zeynep, { resId: r5.id, serviceId: r5.services[0].id, date: D(-1), amount: 100, currency: 'USD', note: 'Pamukkale Gezi tur günü tahsilatı bildirdi' });
  const f6 = store.get('reservations', r6.id);
  const total6 = f6.services.reduce((a, s) => a + (Number(s.sale) || 0), 0);
  await pay(zeynep, { kind: 'collection', party: { type: 'agency', id: ag.blue.id }, payerName: 'Blue Coast Holidays Ltd', date: D(-4), amount: 2000, currency: 'EUR', method: 'Havale / EFT', accountId: acc.bEUR.id, allocations: [{ resId: r6.id, amount: total6, currency: 'EUR' }, { resId: r7.id, amount: 900, currency: 'EUR' }], note: 'Toplu ödeme – kalan tutar avans' });
  await pay(zeynep, { kind: 'collection', party: { type: 'customer', id: cu.liga.id }, payerName: 'Liga Ozola', date: D(-8), amount: 1200, currency: 'USD', method: 'Havale / EFT', accountId: acc.bUSD.id, allocations: [{ resId: r8.id, amount: 1200, currency: 'USD' }] });
  await pay(zeynep, { kind: 'supplier-payment', party: { type: 'supplier', id: su.lara.id }, payerName: 'FTS Travel', date: D(-7), amount: 800, currency: 'USD', method: 'Havale / EFT', accountId: acc.bUSD.id, allocations: [{ resId: r8.id, amount: 800, currency: 'USD' }] });
  await cancelServices(store, admin, r8.id, [{ serviceId: r8.services[0].id, fee: 0, penalty: 0 }], { reason: 'Misafir seyahatini iptal etti – kesintisiz tam iade' });
  await pay(zeynep, { kind: 'collection', party: { type: 'agency', id: ag.anatolia.id }, payerName: 'Anatolia Reisen GmbH', date: D(-9), amount: 300, currency: 'EUR', method: 'Havale / EFT', accountId: acc.bEUR.id, allocations: [{ resId: r11.id, amount: 300, currency: 'EUR' }], note: 'Acente payı önceden ödendi' });
  const f12 = store.get('reservations', r12.id);
  await pay(ayse, { kind: 'collection', party: { type: 'customer', id: cu.anna.id }, payerName: 'Anna Novak', date: D(-13), amount: Number(f12.services[0].sale), currency: 'EUR', method: 'Nakit', accountId: acc.kEUR.id, allocations: [{ resId: r12.id, amount: Number(f12.services[0].sale), currency: 'EUR' }] });
  // TL ile USD borca karşı tahsilat yok; Ahmet Kaya ödememiş (vade yaklaşan)
  await pay(zeynep, { kind: 'supplier-payment', party: { type: 'supplier', id: su.akdeniz.id }, payerName: 'FTS Travel', date: D(-3), amount: 300, currency: 'EUR', method: 'Havale / EFT', accountId: acc.bEUR.id, allocations: [], note: 'Ekim avansı' });
  await saveTransfer(store, zeynep, { fromAccountId: acc.kUSD.id, toAccountId: acc.bUSD.id, amountFrom: 500, date: D(-1), note: 'Kasa fazlası bankaya yatırıldı' });

  step('Genel giderler');
  await saveExpense(store, zeynep, { category: 'Kira', amount: 45000, currency: 'TRY', accountId: acc.bTRY.id, date: D(-12), description: 'Ofis kirası – Ekim' });
  await saveExpense(store, zeynep, { category: 'Reklam', amount: 12500, currency: 'TRY', accountId: acc.bTRY.id, date: D(-10), description: 'Arama motoru reklamları' });
  await saveExpense(store, zeynep, { category: 'İnternet', amount: 1250, currency: 'TRY', accountId: acc.bTRY.id, date: D(-6), description: 'Fiber internet' });
  await saveExpense(store, zeynep, { category: 'Yazılım', amount: 3400, currency: 'TRY', accountId: acc.bTRY.id, date: D(-5), description: 'Muhasebe ve e-posta abonelikleri' });

  step('Belgeler ve bildirimler');
  for (const r of [r1, r2, r3, r5, r6]) await generateVouchers(store, admin, r.id, { lang: r === r3 ? 'en' : 'tr' });
  const r6now = store.get('reservations', r6.id);
  await createInvoice(store, admin, { resId: r6.id, kind: 'invoice', partyType: 'agency', lang: 'en', lines: invoiceBasis(store, r6now, 'agency').map((b) => { const s = r6now.services.find((x) => x.id === b.serviceId); return { serviceId: b.serviceId, description: s.type === 'tour' ? 'Köprülü Kanyon rafting – 2 pax' : 'Airport transfer AYT → Side Garden Resort', qty: 1, unitPrice: b.amount }; }) });
  const r10now = store.get('reservations', r10.id);
  await createInvoice(store, admin, { resId: r10.id, kind: 'proforma', partyType: 'customer', lang: 'tr', lines: invoiceBasis(store, r10now, 'customer').map((b) => { const s = r10now.services.find((x) => x.id === b.serviceId); return { serviceId: b.serviceId, description: s.type === 'tour' ? 'İstanbul Boğaz turu – 2 yetişkin, 1 çocuk' : 'Havalimanı transferi IST → Sultanahmet', qty: 1, unitPrice: b.amount }; }) });
  // Bildirim geçmişi örnekleri: biri gönderildi, biri başarısız
  const n2 = store.filter('notifications', (n) => n.resId === r2.id && n.audience === 'staff').sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
  if (n2[0]) await markNotification(store, admin, n2[0].id, 'sent', 'WhatsApp ile gönderildi');
  const n3 = store.filter('notifications', (n) => n.resId === r3.id && n.audience === 'staff' && n.status === 'planned');
  if (n3[0]) await markNotification(store, admin, n3[0].id, 'failed', 'Numaraya ulaşılamadı');
  step('Tamamlandı');
  return { users: { ali, ayse, kerem, zeynep }, passwords: { ali: 'Satis2026', ayse: 'Satis2026', kerem: 'Operasyon26', zeynep: 'Muhasebe26' } };
}
