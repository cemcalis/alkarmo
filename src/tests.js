// Doküman 11. bölüm: "Teslimde örnek kayıtlarla görmek istediğim kontroller"
// Her senaryo, gerçek veriye dokunmayan ayrı bir bellek deposunda, uygulamanın kendi iş kurallarıyla çalışır.
import { Store, MemoryBackend } from './store.js';
import * as ops from './engine/ops.js';
import { setClock, todayISO, addDays, round2, fmtMoney, nowMs } from './util.js';
import { can, canScreen } from './engine/perms.js';
import { resFinance, linesFor, balancesOf, accountBalance, fxDiffs } from './engine/finance.js';
import { planVouchers, voucherModel } from './engine/documents.js';
import { localParse, draftToForm } from './engine/ai.js';
import { validateReservation } from './engine/validate.js';
import { previewChange, emptyMonth } from './engine/pricing.js';

const SARAH = `Dalaman havalimanı → Jiva Beach Resort
İsim: Sarah Ashraf
Tarih: 18.10.2026
Varış saati: 11:20
Uçak kodu: VF3422
VİP TRANSFER`;
export { SARAH };

async function sandbox() {
  const store = new Store(new MemoryBackend());
  await store.init();
  const admin = await ops.setupAdmin(store, { username: 'yonetici', password: 'Yonetici2026', fullName: 'Test Yönetici', whatsapp: '+90 530 000 00 99' });
  return { store, admin };
}
async function base(store, admin) {
  const ali = await ops.createUser(store, admin, { username: 'ali', password: 'Satis2026', fullName: 'Ali Yılmaz', role: 'sales', whatsapp: '+90 530 000 00 11' });
  const ayse = await ops.createUser(store, admin, { username: 'ayse', password: 'Satis2026', fullName: 'Ayşe Demir', role: 'sales', whatsapp: '+90 530 000 00 12' });
  const agency = await ops.saveAgency(store, admin, { title: 'A Acentesi', country: 'Almanya', city: 'Köln', active: true });
  const passive = await ops.saveAgency(store, admin, { title: 'Pasif Acente Ltd', country: 'Türkiye', active: false });
  // Mehmet Bey, Ali'nin müşterisi (yönetici sorumlu personeli atar)
  const cust = await ops.saveCustomer(store, admin, { fullName: 'Mehmet Bey', phone: '+49 151 000 1122', country: 'Almanya', language: 'Türkçe', ownerId: ali.id });
  const hotelSup = await ops.saveSupplier(store, admin, { title: 'Test Otel', types: ['hotel'] });
  const trSup = await ops.saveSupplier(store, admin, { title: 'Test Transfer', types: ['transfer'] });
  const tourSup = await ops.saveSupplier(store, admin, { title: 'Test Tur Tedarikçisi', types: ['tour'] });
  const cashUSD = await ops.saveAccount(store, admin, { name: 'Kasa USD', type: 'cash', currency: 'USD' });
  const bankUSD = await ops.saveAccount(store, admin, { name: 'Banka USD', type: 'bank', currency: 'USD' });
  const cashTRY = await ops.saveAccount(store, admin, { name: 'Kasa TL', type: 'cash', currency: 'TRY' });
  return { ali, ayse, agency, passive, cust, hotelSup, trSup, tourSup, cashUSD, bankUSD, cashTRY };
}
async function tourSetup(store, admin, sup, { start, end, currency = 'USD', buy = 20, kons = 30, b2c = 35, b2b = 26 }) {
  const season = await ops.saveSeason(store, admin, { name: 'Test sezonu', start, end });
  const tour = await ops.saveTour(store, admin, { name: 'Test turu', city: 'Antalya' });
  const months = {};
  let m = start;
  while (m <= end) {
    const e = emptyMonth();
    e.buy.adult = buy; e.buy.child = buy / 2;
    e.sale.b2b = { adult: b2b, child: b2b / 2 }; e.sale.b2c = { adult: b2c, child: b2c / 2 }; e.sale.kons = { adult: kons, child: kons / 2 };
    months[m] = e;
    const [y, mo] = m.split('-').map(Number);
    m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  }
  const tariff = await ops.saveTariff(store, admin, { tourId: tour.id, supplierId: sup.id, seasonId: season.id, currency, unit: 'person', ageRules: { freeMax: 2, childMax: 11 }, months });
  return { season, tour, tariff };
}
function hotelSvc(res, sup, d, cost, sale, extra = {}) {
  return { ...ops.newService('hotel', res), status: 'confirmed', hotelName: 'Test Otel', city: 'Antalya', supplierId: sup.id, checkIn: d, checkOut: addDays(d, 4), rooms: 1, roomType: 'Standart', board: 'AI', adults: 2, guests: ['Mehmet Bey'], cost, costCurrency: res.currency, sale, ...extra };
}
const errOf = async (fn) => { try { await fn(); return null; } catch (e) { return (e && e.message) || String(e); } };
const custBal = (store, id, cur) => (balancesOf(linesFor(store, 'customer', id))[cur] || { balance: 0 }).balance;
const agBal = (store, id, cur) => (balancesOf(linesFor(store, 'agency', id))[cur] || { balance: 0 }).balance;
const supBal = (store, id, cur) => (balancesOf(linesFor(store, 'supplier', id))[cur] || { balance: 0 }).balance;

function runner(id, title, doc) {
  const steps = [];
  const ok = (label, expected, actual, pass) => steps.push({ label, expected: String(expected), actual: String(actual), pass: !!pass });
  return { id, title, doc, steps, ok };
}

export const SCENARIOS = [
  {
    id: 'acente-kullanici', title: 'Acente ve kullanıcı',
    doc: 'Satışçı yeni acente yazamaz; pasif acente seçemez. Aynı personel B2B ve B2C, turlarda ayrıca Konsiyerj seçimi yapabilir. Yönetici tanımlı kullanıcı adı, şifre ve ayrı personel bağlantısıyla yalnızca verilen yetkilere erişilir.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const e1 = await errOf(() => ops.saveAgency(store, b.ali, { title: 'Ali\'nin yazdığı acente' }));
      t.ok('Satış personeli acente kaydı açmayı dener', 'Reddedilir', e1 || 'Kabul edildi', !!e1 && /yönetici/i.test(e1));
      const r0 = { ...ops.newReservation(b.ali), channel: 'B2B', agencyId: 'serbest-metin-acente', customerId: b.cust.id, payer: 'agency', currency: 'USD' };
      r0.services = [hotelSvc(r0, b.hotelSup, addDays(todayISO(), 10), 800, 1000)];
      const e2 = await errOf(() => ops.saveReservation(store, b.ali, r0, { finalize: true }));
      t.ok('Listede olmayan acente ile B2B kayıt', 'Tamamlanamaz', e2 || 'Kaydedildi', !!e2);
      const r1 = { ...r0, agencyId: b.passive.id };
      const e3 = await errOf(() => ops.saveReservation(store, b.ali, r1, { finalize: true }));
      t.ok('Pasif acente seçimi', 'Seçilemez', e3 || 'Kaydedildi', !!e3 && /pasif/i.test(e3));
      const okB2B = await ops.saveReservation(store, b.ali, { ...r0, agencyId: b.agency.id }, { finalize: true });
      t.ok('Aynı personel B2B rezervasyon', 'Oluşur', okB2B.res.no, !!okB2B.res.no);
      const r2 = { ...ops.newReservation(b.ali), channel: 'B2C', customerId: b.cust.id, currency: 'USD' };
      r2.services = [hotelSvc(r2, b.hotelSup, addDays(todayISO(), 12), 500, 700)];
      const okB2C = await ops.saveReservation(store, b.ali, r2, { finalize: true });
      t.ok('Aynı personel B2C rezervasyon', 'Oluşur', okB2C.res.no, !!okB2C.res.no);
      const ym = todayISO().slice(0, 7);
      const ts = await tourSetup(store, admin, b.tourSup, { start: ym, end: addDays(todayISO(), 60).slice(0, 7) });
      const kons = await ops.saveConcierge(store, admin, { fullName: 'Elif Konsiyerj', hotel: 'Test Otel', active: true });
      const r3 = { ...ops.newReservation(b.ali), channel: 'KONS', conciergeId: kons.id, customerId: b.cust.id, currency: 'USD' };
      r3.services = [{ ...ops.newService('tour', r3), status: 'confirmed', tourId: ts.tour.id, supplierId: b.tourSup.id, date: addDays(todayISO(), 5), adults: 2, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'İngilizce' }];
      const okK = await ops.saveReservation(store, b.ali, r3, { finalize: true });
      t.ok('Aynı personel turda Konsiyerj seçimi', 'Oluşur', okK.res.no, !!okK.res.no);
      const e4 = await errOf(() => ops.login(store, { username: 'ali', password: 'Satis2026', mode: 'admin' }));
      t.ok('Personel yönetici paneli bağlantısından giriş', 'Reddedilir', e4 || 'Giriş yaptı', !!e4);
      const l1 = await ops.login(store, { username: 'ali', password: 'Satis2026', mode: 'link', linkId: b.ali.linkId });
      t.ok('Personel kendi bağlantısı + yönetici tanımlı şifre', 'Giriş yapar', l1.user ? l1.user.fullName : 'Hata', !!l1.user);
      const e5 = await errOf(() => ops.login(store, { username: 'ali', password: 'Satis2026', mode: 'link', linkId: b.ayse.linkId }));
      t.ok('Başka personelin bağlantısı', 'Reddedilir', e5 || 'Giriş yaptı', !!e5);
      const e6 = await errOf(() => ops.login(store, { username: 'ali', password: 'yanlis123', mode: 'link', linkId: b.ali.linkId }));
      t.ok('Bağlantıyı bilen ama şifresi olmayan kişi', 'Kayıtlara erişemez', e6 || 'Giriş yaptı', !!e6);
      await ops.setLink(store, admin, b.ali.id, 'disable');
      const e7 = await errOf(() => ops.login(store, { username: 'ali', password: 'Satis2026', mode: 'link', linkId: b.ali.linkId }));
      t.ok('Yönetici bağlantıyı devre dışı bırakınca', 'Giriş yapılamaz', e7 || 'Giriş yaptı', !!e7);
      const ali = store.get('users', b.ali.id);
      t.ok('Satış personeli yetki ekranı / ayarlar / tur alış fiyatı', 'Erişemez', `kullanıcılar:${canScreen(ali, 'kullanicilar')}, ayarlar:${canScreen(ali, 'ayarlar')}, tur alış:${can(ali, 'price.tourCost')}`, !canScreen(ali, 'kullanicilar') && !canScreen(ali, 'ayarlar') && !can(ali, 'price.tourCost'));
      t.ok('Şifre bağlantının içinde değil', 'Bağlantıda yalnızca kimlik', `#p-${ali.linkId}`, !String(ali.linkId).includes('Satis2026'));
      return t;
    },
  },
  {
    id: 'acente-hesabi', title: 'Acente hesabı',
    doc: '800 USD alış, 1.000 USD acente satışı, 1.200 USD tam müşteri tahsilatında acente payı 200 USD, FTS hizmet kârı 200 USD olur.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const r = { ...ops.newReservation(b.ali), channel: 'B2B', agencyId: b.agency.id, customerId: b.cust.id, payer: 'customer', currency: 'USD', customerAmount: 1200 };
      r.services = [hotelSvc(r, b.hotelSup, addDays(todayISO(), 15), 800, 1000)];
      const res = (await ops.saveReservation(store, b.ali, r, { finalize: true })).res;
      t.ok('Müşteri henüz ödemedi: müşteri borcu / acente carisi', '1.200 USD / işlenmez', `${fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD')} / ${fmtMoney(agBal(store, b.agency.id, 'USD'), 'USD')}`, custBal(store, b.cust.id, 'USD') === 1200 && agBal(store, b.agency.id, 'USD') === 0);
      const pay = (amount) => ops.savePayment(store, b.ali, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: todayISO(), amount, currency: 'USD', method: 'Nakit', accountId: b.cashUSD.id, allocations: [{ resId: res.id, amount, currency: 'USD' }] });
      await pay(600);
      t.ok('Müşteri 600 USD ödedi', 'Kalan 600 USD, acenteye işlenmez', `${fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD')} / ${fmtMoney(agBal(store, b.agency.id, 'USD'), 'USD')}`, custBal(store, b.cust.id, 'USD') === 600 && agBal(store, b.agency.id, 'USD') === 0);
      await pay(600);
      const ag = agBal(store, b.agency.id, 'USD');
      t.ok('Müşteri kalan 600 USD\'yi de ödedi', 'Müşteri 0, acenteye 200 USD borç', `${fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD')} / acente ${fmtMoney(ag, 'USD')}`, custBal(store, b.cust.id, 'USD') === 0 && ag === -200);
      await ops.saveReservation(store, admin, { ...store.get('reservations', res.id), baseRev: store.get('reservations', res.id).rev }, { finalize: true });
      const shares = store.filter('ledger', (e) => e.kind === 'acente-payi' && e.resId === res.id);
      t.ok('Yeniden hesaplamada acente payı', 'Yalnızca bir kez işlenir', `${shares.length} kayıt, toplam ${fmtMoney(shares.reduce((a, x) => a + x.amount, 0), 'USD')}`, shares.length === 1 && agBal(store, b.agency.id, 'USD') === -200);
      const f = resFinance(store, store.get('reservations', res.id));
      t.ok('FTS hizmet kârı', '200 USD (1.200 kâr değildir)', fmtMoney(f.profit, 'USD'), f.profit === 200);
      t.ok('Kasaya giren', '1.200 USD (200 USD acenteye ait)', fmtMoney(accountBalance(store, b.cashUSD.id), 'USD'), accountBalance(store, b.cashUSD.id) === 1200);
      return t;
    },
  },
  {
    id: 'kur-tahsilat', title: 'Kur ve tahsilat',
    doc: '24 Ekim satışı ve 1 Kasım tahsilatı kendi kurlarını korur; tam USD ödemede döviz borcu kapanır. (Kur alma zamanı: bir gün önceki kur.)',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      setClock(() => Date.parse('2026-11-10T08:00:00Z'));
      try {
        const { store, admin } = await sandbox();
        const b = await base(store, admin);
        const R = (date, val) => store.put('fxRates', { id: 'USD_' + date, currency: 'USD', date, unit: 1, ForexBuying: val, ForexSelling: val, BanknoteBuying: val, BanknoteSelling: val, source: 'TCMB' });
        await R('2026-10-23', 40); await R('2026-10-30', 42); await R('2026-11-06', 43);
        const r = { ...ops.newReservation(b.ali), channel: 'B2C', customerId: b.cust.id, currency: 'USD', saleDate: '2026-10-24' };
        r.services = [hotelSvc(r, b.hotelSup, '2026-11-20', 700, 1000)];
        const res = (await ops.saveReservation(store, b.ali, r, { finalize: true })).res;
        const sale = store.find('ledger', (e) => e.resId === res.id && e.kind === 'satis');
        t.ok('24 Ekim 1.000 USD satış (23 Ekim kuru 40)', '40.000 TL', `${fmtMoney(sale.try, 'TRY')} (kur ${sale.fx.rate}, kur tarihi ${sale.fx.rateDate})`, sale.try === 40000 && sale.fx.rateDate === '2026-10-23');
        const p = await ops.savePayment(store, b.ali, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: '2026-11-01', amount: 1000, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 1000, currency: 'USD' }] });
        t.ok('1 Kasım tahsilatı (pazar; son yayımlanan 30 Ekim kuru 42)', '42.000 TL', `${fmtMoney(1000 * p.payment.tcmb.rate, 'TRY')} (kur tarihi ${p.payment.tcmb.rateDate})`, p.payment.tcmb.rate === 42 && p.payment.tcmb.rateDate === '2026-10-30');
        t.ok('Geçmiş tarihli tahsilat 10 Kasım\'da girildi', 'Giriş gününün (43) değil, tahsilat gününün kuru (42)', String(p.payment.tcmb.rate), p.payment.tcmb.rate === 42);
        t.ok('Döviz borcu', '0 USD', fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD'), custBal(store, b.cust.id, 'USD') === 0);
        const sale2 = store.find('ledger', (e) => e.resId === res.id && e.kind === 'satis');
        t.ok('Satış kaydı tahsilattan sonra', '40.000 TL olarak kalır', fmtMoney(sale2.try, 'TRY'), sale2.try === 40000);
        const d = fxDiffs(store).find((x) => x.resId === res.id);
        t.ok('Kur farkı ayrı gösterilir', '2.000 TL (müşteri borcu değildir)', d ? fmtMoney(d.diff, 'TRY') : '—', d && d.diff === 2000);
        const r2 = { ...ops.newReservation(b.ali), channel: 'B2C', customerId: b.cust.id, currency: 'USD', saleDate: '2026-10-24' };
        r2.services = [hotelSvc(r2, b.hotelSup, '2026-11-25', 700, 1000)];
        const res2 = (await ops.saveReservation(store, b.ali, r2, { finalize: true })).res;
        await ops.savePayment(store, admin, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: '2026-11-01', amount: 42000, currency: 'TRY', method: 'Nakit', accountId: b.cashTRY.id, allocations: [{ resId: res2.id, amount: 1000, currency: 'USD', rate: 42 }] });
        const bal2 = round2(linesFor(store, 'customer', b.cust.id).filter((l) => l.resId === res2.id && l.currency === 'USD').reduce((a, l) => a + l.amount, 0));
        t.ok('1.000 USD borca karşı 42.000 TL alındı (42 TL/USD)', 'Kasaya 42.000 TL, 1.000 USD borç kapanır', `Kasa ${fmtMoney(accountBalance(store, b.cashTRY.id), 'TRY')} · borç ${fmtMoney(bal2, 'USD')}`, accountBalance(store, b.cashTRY.id) === 42000 && bal2 === 0);
      } finally { setClock(null); }
      return t;
    },
  },
  {
    id: 'tur-tarifesi', title: 'Tur tarifesi',
    doc: 'Hazirandan itibaren fiyat değişince geçmiş aylar ve kayıtlı rezervasyon maliyetleri değişmez; yeni rezervasyon yeni tarifeyi alır.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      setClock(() => Date.parse('2026-05-20T08:00:00Z'));
      try {
        const { store, admin } = await sandbox();
        const b = await base(store, admin);
        const ts = await tourSetup(store, admin, b.tourSup, { start: '2026-04', end: '2026-10', buy: 20 });
        const mk = (date) => { const r = { ...ops.newReservation(b.ali), channel: 'B2C', customerId: b.cust.id, currency: 'USD' }; r.services = [{ ...ops.newService('tour', r), status: 'confirmed', tourId: ts.tour.id, supplierId: b.tourSup.id, date, adults: 1, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'İngilizce' }]; return r; };
        const julyOld = (await ops.saveReservation(store, b.ali, mk('2026-07-15'), { finalize: true })).res;
        t.ok('Temmuz rezervasyonu (değişiklikten önce)', 'Maliyet 20 USD', fmtMoney(julyOld.services[0].cost, 'USD'), julyOld.services[0].cost === 20);
        const pv = previewChange(store.get('tariffs', ts.tariff.id), ts.season, '2026-06', { 'buy.adult': 25 });
        const aff = pv.filter((x) => x.changes.length).map((x) => x.ym);
        t.ok('Kaydetmeden önce etkilenecek aylar', 'Haziran – Ekim', aff.join(', '), aff[0] === '2026-06' && aff.length === 5);
        await ops.applyTariffChange(store, admin, ts.tariff.id, '2026-06', { 'buy.adult': 25 }, 'Test: haziran zammı');
        const tf = store.get('tariffs', ts.tariff.id);
        t.ok('Nisan ve mayıs', '20 USD olarak kalır', `${tf.months['2026-04'].buy.adult} / ${tf.months['2026-05'].buy.adult}`, tf.months['2026-04'].buy.adult === 20 && tf.months['2026-05'].buy.adult === 20);
        t.ok('Haziran, temmuz ve sonrası', '25 USD olur', `${tf.months['2026-06'].buy.adult} / ${tf.months['2026-07'].buy.adult} / ${tf.months['2026-10'].buy.adult}`, tf.months['2026-06'].buy.adult === 25 && tf.months['2026-10'].buy.adult === 25);
        const again = (await ops.saveReservation(store, admin, { ...store.get('reservations', julyOld.id), baseRev: store.get('reservations', julyOld.id).rev }, { finalize: true })).res;
        t.ok('Kayıtlı temmuz rezervasyonu', '20 USD olarak kalır', fmtMoney(again.services[0].cost, 'USD'), again.services[0].cost === 20);
        const julyNew = (await ops.saveReservation(store, b.ali, mk('2026-07-20'), { finalize: true })).res;
        t.ok('Yeni temmuz rezervasyonu', 'Güncel 25 USD tarifeyi kullanır', fmtMoney(julyNew.services[0].cost, 'USD'), julyNew.services[0].cost === 25);
        const moved = clone(store.get('reservations', julyOld.id));
        moved.services[0].date = '2026-08-10'; moved.baseRev = moved.rev;
        const mv = (await ops.saveReservation(store, admin, moved, { finalize: true })).res;
        t.ok('Kayıtlı rezervasyonun tarihi değişti', 'Maliyet sessizce değişmez; yeni maliyet yetkiliye gösterilir', `mevcut ${mv.services[0].cost}, öneri ${mv.services[0].costProposal && mv.services[0].costProposal.cost}`, mv.services[0].cost === 20 && mv.services[0].costProposal && mv.services[0].costProposal.cost === 25);
        const e = await errOf(() => ops.saveReservation(store, b.ali, mk('2026-11-05'), { finalize: true }));
        t.ok('Tarifesi olmayan ay (kasım)', 'Sıfır maliyet kabul edilmez; eksik fiyat uyarısı', e || 'Kaydedildi', !!e && /tarife|eksik fiyat/i.test(e));
      } finally { setClock(null); }
      return t;
    },
  },
  {
    id: 'belgeler', title: 'Belgeler',
    doc: 'Otel voucher\'ında transfer var veya yok görünür. Yalnız transfer belgesi çıkar; tur ayrı kalır. Invoice çift satış oluşturmaz.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const ts = await tourSetup(store, admin, b.tourSup, { start: todayISO().slice(0, 7), end: addDays(todayISO(), 90).slice(0, 7) });
      const d = addDays(todayISO(), 20);
      const H = (r, extra) => hotelSvc(r, b.hotelSup, d, 500, 700, extra);
      const TR = (r) => ({ ...ops.newService('transfer', r), status: 'confirmed', from: 'Antalya Havalimanı (AYT)', to: 'Test Otel', date: d, pickupTime: '12:00', flightNo: 'TK2412', flightTime: '11:20', pax: 2, vehicle: 'Vito', supplierId: b.trSup.id, cost: 30, costCurrency: 'USD', sale: 50 });
      const TU = (r) => ({ ...ops.newService('tour', r), status: 'confirmed', tourId: ts.tour.id, supplierId: b.tourSup.id, date: addDays(d, 1), adults: 2, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'İngilizce' });
      const mk = (fn) => { const r = { ...ops.newReservation(admin), channel: 'B2C', customerId: b.cust.id, currency: 'USD' }; r.services = fn(r); return r; };
      const cases = [
        ['Yalnızca otel', (r) => [H(r, { transfer: 'no' })], 'hotel', 'Otel voucher\'ı; transfer yok bilgisiyle'],
        ['Otel ve transfer', (r) => [H(r, { transfer: 'yes' }), TR(r)], 'hotel', 'Otel voucher\'ı; transfer var ve transfer detaylarıyla'],
        ['Yalnızca transfer', (r) => [TR(r)], 'transfer', 'Bağımsız transfer voucher\'ı'],
        ['Otel, transfer ve tur', (r) => [H(r, { transfer: 'yes' }), TR(r), TU(r)], 'hotel+tour', 'Transfer bilgili otel voucher\'ı + ayrı tur voucher\'ı'],
        ['Transfer ve tur', (r) => [TR(r), TU(r)], 'transfer+tour', 'Bağımsız transfer voucher\'ı + tur voucher\'ı'],
      ];
      for (const [label, fn, expect, text] of cases) {
        const res = (await ops.saveReservation(store, admin, mk(fn), { finalize: true })).res;
        const plan = planVouchers(res);
        const types = plan.map((p) => p.vtype).join('+');
        let detail = types;
        let pass = types === expect;
        if (plan[0].vtype === 'hotel') {
          const m = voucherModel(store, res, plan[0], { lang: 'tr' });
          const tr = m.blocks[0].rows.find((x) => x[0] === 'Transfer');
          detail += ` · "${tr && tr[1]}"` + (m.blocks.length > 1 ? ' + transfer detayı' : '');
          pass = pass && (label === 'Yalnızca otel' ? tr[1] === 'Transfer yok' : tr[1] === 'Transfer var' && m.blocks.length > 1);
        }
        t.ok(label, text, detail, pass);
      }
      const res = (await ops.saveReservation(store, admin, mk((r) => [H(r, { transfer: 'yes' }), TR(r), TU(r)]), { finalize: true })).res;
      const docs = await ops.generateVouchers(store, admin, res.id, { lang: 'tr' });
      const json = JSON.stringify(docs.map((x) => x.versions[0].model));
      t.ok('Müşteri voucher\'ında alış maliyeti, kâr, tur tedarikçisi', 'Yer almaz', /Test Tur Tedarikçisi|"cost"|profit/.test(json) ? 'Var' : 'Yok', !/Test Tur Tedarikçisi|"cost"|profit/.test(json));
      const ledgerBefore = store.count('ledger');
      const balBefore = custBal(store, b.cust.id, 'USD');
      const lines = res.services.map((s) => ({ serviceId: s.id, description: s.type, qty: 1, unitPrice: s.sale }));
      const inv = await ops.createInvoice(store, admin, { resId: res.id, kind: 'invoice', partyType: 'customer', lines });
      t.ok('Invoice oluşturuldu', 'Yeni satış veya cari borç oluşmaz', `${inv.no} · defter kaydı ${ledgerBefore} → ${store.count('ledger')} · bakiye ${fmtMoney(balBefore, 'USD')} → ${fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD')}`, store.count('ledger') === ledgerBefore && custBal(store, b.cust.id, 'USD') === balBefore);
      const e = await errOf(() => ops.createInvoice(store, admin, { resId: res.id, kind: 'invoice', partyType: 'customer', lines }));
      t.ok('Aynı hizmet tekrar belgeye eklenir', 'Uyarı verilir', e || 'Uyarı yok', !!e);
      const pf = await ops.createInvoice(store, admin, { resId: res.id, kind: 'proforma', partyType: 'customer', lines });
      await ops.convertProforma(store, admin, pf.id);
      t.ok('Proforma invoice\'a dönüştü', 'Tahsilat ya da satış kaydı oluşmaz', `defter ${store.count('ledger')}, tahsilat ${store.count('payments')}`, store.count('ledger') === ledgerBefore && store.count('payments') === 0);
      const r2 = clone(store.get('reservations', res.id));
      r2.services[0].adults = 3; r2.baseRev = r2.rev;
      await ops.saveReservation(store, admin, r2, { finalize: true });
      const hv = store.find('documents', (x) => x.kind === 'voucher' && x.resId === res.id && x.vtype === 'hotel');
      t.ok('Rezervasyon değişti', 'Voucher aynı numarada güncellenir, eskisi geçmişte', `${hv.no} · ${hv.versions.length} sürüm`, hv.versions.length === 2 && hv.no === docs.find((x) => x.vtype === 'hotel').no);
      await ops.cancelServices(store, admin, res.id, res.services.map((s) => ({ serviceId: s.id })), { reason: 'Test' });
      const hv2 = store.get('documents', hv.id);
      t.ok('Rezervasyon iptal edildi', 'Voucher "İptal edildi" olarak işaretlenir', `${hv2.status} · ${hv2.versions[hv2.versions.length - 1].model.cancelled ? 'İPTAL EDİLDİ damgası' : '—'}`, hv2.status === 'cancelled');
      return t;
    },
  },
  {
    id: 'hatirlatma-devir', title: 'Hatırlatma ve devir',
    doc: 'WhatsApp hatırlatması iptal hizmete gitmez; tarih değişikliği planı günceller. Kullanıcı kapanınca kayıtlar korunur ve yeni sorumlu WhatsApp bildirimi alır.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const mk = (d) => { const r = { ...ops.newReservation(b.ali), channel: 'B2C', customerId: b.cust.id, currency: 'USD' }; r.services = [{ ...ops.newService('transfer', r), status: 'confirmed', from: 'Antalya Havalimanı (AYT)', to: 'Test Otel', date: d, pickupTime: '12:00', flightNo: 'TK2412', flightTime: '11:20', pax: 2, vehicle: 'Vito', supplierId: b.trSup.id, cost: 30, costCurrency: 'USD', sale: 50 }]; return r; };
      const d5 = addDays(todayISO(), 5);
      let res = (await ops.saveReservation(store, b.ali, mk(d5), { finalize: true })).res;
      const planned = () => store.filter('notifications', (n) => n.resId === res.id && n.status === 'planned' && n.kind === 'reminder');
      t.ok('Hizmetten 2 ve 1 gün önce', 'Sorumlunun WhatsApp numarasına plan', planned().map((n) => `${n.offset} gün önce → ${n.toPhone}`).join(' · '), planned().length === 2 && planned().every((n) => n.toPhone === b.ali.whatsapp));
      const moved = clone(res); moved.services[0].date = addDays(todayISO(), 8); moved.baseRev = moved.rev;
      res = (await ops.saveReservation(store, b.ali, moved, { finalize: true })).res;
      const cancelled = store.filter('notifications', (n) => n.resId === res.id && n.status === 'cancelled');
      t.ok('Tarih değişti', 'Eski plan iptal, yeni tarihe göre plan', `iptal ${cancelled.length} · yeni ${planned().map((n) => n.dueAt.slice(0, 10)).join(', ')}`, cancelled.length === 2 && planned().length === 2 && planned().every((n) => n.dueAt.slice(0, 10) >= addDays(todayISO(), 6)));
      await ops.cancelServices(store, admin, res.id, [{ serviceId: res.services[0].id }], { reason: 'Test' });
      t.ok('Hizmet iptal edildi', 'Gönderim yapılmaz', `planlı ${planned().length}`, planned().length === 0);
      const res2 = (await ops.saveReservation(store, b.ali, mk(addDays(todayISO(), 6)), { finalize: true })).res;
      await ops.setUserActive(store, admin, b.ali.id, false, { transferTo: b.ayse.id });
      const r2 = store.get('reservations', res2.id);
      t.ok('Ali\'nin hesabı kapatıldı, açık kayıtlar Ayşe\'ye devredildi', 'Kayıt korunur; oluşturan Ali, sorumlu Ayşe', `oluşturan ${store.get('users', r2.createdBy).fullName}, sorumlu ${store.get('users', r2.responsibleId).fullName}`, r2.createdBy === b.ali.id && r2.responsibleId === b.ayse.id);
      const pl2 = store.filter('notifications', (n) => n.resId === res2.id && n.status === 'planned' && n.kind === 'reminder');
      t.ok('Sonraki hatırlatmalar', 'Ayşe\'nin WhatsApp numarasına', pl2.map((n) => n.toPhone).join(', '), pl2.length > 0 && pl2.every((n) => n.toPhone === b.ayse.whatsapp));
      const handover = store.find('notifications', (n) => n.kind === 'system' && n.toUserId === b.ayse.id);
      t.ok('Yeni sorumluya bildirim', 'WhatsApp bildirim kuyruğunda', handover ? handover.title : '—', !!handover);
      const e = await errOf(() => ops.login(store, { username: 'ali', password: 'Satis2026', mode: 'link', linkId: b.ali.linkId }));
      t.ok('Kapatılan kullanıcı', 'Sisteme giremez', e || 'Giriş yaptı', !!e);
      t.ok('Kapatılan kullanıcının numarasına', 'Yeni bildirim gitmez', `${store.filter('notifications', (n) => n.toUserId === b.ali.id && n.status === 'planned').length} planlı`, store.filter('notifications', (n) => n.toUserId === b.ali.id && n.status === 'planned').length === 0);
      return t;
    },
  },
  {
    id: 'konsiyerj', title: 'Konsiyerj fiyatı',
    doc: 'Konsiyerj adı seçildiğinde yönetici tanımlı Konsiyerj fiyatı gelir. Personelin farklı fiyat kaydetmesi yönetici ekranında uyarı oluşturur.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const ts = await tourSetup(store, admin, b.tourSup, { start: todayISO().slice(0, 7), end: addDays(todayISO(), 60).slice(0, 7), kons: 30, b2c: 35 });
      const kons = await ops.saveConcierge(store, admin, { fullName: 'Elif Arslan', hotel: 'Lara Palace', active: true });
      const r = { ...ops.newReservation(b.ali), channel: 'KONS', conciergeId: kons.id, customerId: b.cust.id, currency: 'USD' };
      r.services = [{ ...ops.newService('tour', r), status: 'confirmed', tourId: ts.tour.id, supplierId: b.tourSup.id, date: addDays(todayISO(), 6), adults: 1, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'Rusça' }];
      const res = (await ops.saveReservation(store, b.ali, r, { finalize: true })).res;
      t.ok('Konsiyerj kanalı + konsiyerj adı', 'Yönetici tanımlı Konsiyerj fiyatı (30 USD) gelir', fmtMoney(res.services[0].sale, 'USD'), res.services[0].sale === 30 && !res.services[0].overridden);
      t.ok('Satış personeli tur alış fiyatını', 'Görmez', can(store.get('users', b.ali.id), 'price.tourCost') ? 'Görüyor' : 'Görmüyor', !can(store.get('users', b.ali.id), 'price.tourCost'));
      const x = clone(res); x.services[0].sale = 27; x.services[0].saleManual = true; x.baseRev = x.rev;
      const res2 = (await ops.saveReservation(store, b.ali, x, { finalize: true })).res;
      const s = res2.services[0];
      t.ok('Personel 27 USD kaydetti', 'Standart, uygulanan, fark ve değiştiren saklanır', `standart ${s.priceStd.total}, uygulanan ${s.sale}, fark ${round2(s.sale - s.priceStd.total)}, değiştiren ${store.get('users', s.overrideBy).fullName}`, s.overridden && s.priceStd.total === 30 && s.sale === 27 && s.overrideBy === b.ali.id);
      const note = store.find('notifications', (n) => n.kind === 'system' && n.resId === res.id && /Satış fiyatı değiştirildi/.test(n.title));
      t.ok('Yönetici ekranında uyarı', '"Satış fiyatı değiştirildi"', `${res2.flags.priceChanged ? 'Rezervasyon işaretli' : '—'} · ${note ? 'yönetici bildirimi var' : 'bildirim yok'}`, res2.flags.priceChanged && !!note);
      t.ok('Konsiyerj seçimi', 'Tek başına komisyon veya konsiyerje borç oluşturmaz', `${store.filter('ledger', (e) => e.account.type === 'concierge').length} cari kayıt`, store.filter('ledger', (e) => e.account.type === 'concierge').length === 0);
      return t;
    },
  },
  {
    id: 'rest', title: 'REST hesabı',
    doc: '80 USD alış, 120 USD satış, FTS\'ye 20 USD ve tedarikçiye doğrulanmış 100 USD ödemede müşteri borcu sıfır, tedarikçiden alacak 20 USD olur. FTS kasasına yalnızca aldığı para işlenir.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const ts = await tourSetup(store, admin, b.tourSup, { start: todayISO().slice(0, 7), end: addDays(todayISO(), 60).slice(0, 7), buy: 80, b2c: 120 });
      const mk = (restAmt) => { const r = { ...ops.newReservation(admin), channel: 'B2C', customerId: b.cust.id, currency: 'USD' }; r.services = [{ ...ops.newService('tour', r), status: 'confirmed', tourId: ts.tour.id, supplierId: b.tourSup.id, date: addDays(todayISO(), 3), adults: 1, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'İngilizce', rest: { has: true, amount: restAmt, currency: 'USD', supplierId: b.tourSup.id } }]; return r; };
      const res = (await ops.saveReservation(store, admin, mk(100), { finalize: true })).res;
      t.ok('Tur alış / satış', '80 / 120 USD', `${res.services[0].cost} / ${res.services[0].sale}`, res.services[0].cost === 80 && res.services[0].sale === 120);
      t.ok('Voucher\'a REST yazıldı ama doğrulanmadı', 'Ödeme sayılmaz (müşteri borcu 120)', fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD'), custBal(store, b.cust.id, 'USD') === 120);
      await ops.savePayment(store, admin, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: todayISO(), amount: 20, currency: 'USD', method: 'Nakit', accountId: b.cashUSD.id, allocations: [{ resId: res.id, amount: 20, currency: 'USD' }] });
      await ops.verifyRest(store, admin, { resId: res.id, serviceId: res.services[0].id, date: todayISO(), amount: 100, currency: 'USD' });
      t.ok('Müşteri borcu', '0 USD', fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD'), custBal(store, b.cust.id, 'USD') === 0);
      t.ok('Tedarikçi carisi (80 borç − 100 REST)', 'Tedarikçiden 20 USD alacak', fmtMoney(supBal(store, b.tourSup.id, 'USD'), 'USD'), supBal(store, b.tourSup.id, 'USD') === 20);
      t.ok('FTS kasası', 'Yalnızca alınan 20 USD', fmtMoney(accountBalance(store, b.cashUSD.id), 'USD'), accountBalance(store, b.cashUSD.id) === 20);
      const f = resFinance(store, store.get('reservations', res.id));
      t.ok('Hizmet kârı', '120 − 80 = 40 USD korunur', fmtMoney(f.profit, 'USD'), f.profit === 40);
      await ops.savePayment(store, admin, { kind: 'supplier-refund', party: { type: 'supplier', id: b.tourSup.id }, date: todayISO(), amount: 20, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 20, currency: 'USD' }] });
      t.ok('Tedarikçi kalan 20 USD\'yi gönderdi', 'Ayrı banka girişi; tedarikçi alacağı kapanır', `banka ${fmtMoney(accountBalance(store, b.bankUSD.id), 'USD')} · tedarikçi ${fmtMoney(supBal(store, b.tourSup.id, 'USD'), 'USD')}`, accountBalance(store, b.bankUSD.id) === 20 && supBal(store, b.tourSup.id, 'USD') === 0);
      const { store: s2, admin: a2 } = await sandbox();
      const b2 = await base(s2, a2);
      const ts2 = await tourSetup(s2, a2, b2.tourSup, { start: todayISO().slice(0, 7), end: addDays(todayISO(), 60).slice(0, 7), buy: 80, b2c: 120 });
      const rr = { ...ops.newReservation(a2), channel: 'B2C', customerId: b2.cust.id, currency: 'USD' };
      rr.services = [{ ...ops.newService('tour', rr), status: 'confirmed', tourId: ts2.tour.id, supplierId: b2.tourSup.id, date: addDays(todayISO(), 3), adults: 1, pickupPoint: 'Lobi', pickupTime: '09:00', language: 'İngilizce', rest: { has: true, amount: 100, currency: 'USD', supplierId: b2.tourSup.id } }];
      const res2 = (await ops.saveReservation(s2, a2, rr, { finalize: true })).res;
      await ops.savePayment(s2, a2, { kind: 'collection', party: { type: 'customer', id: b2.cust.id }, date: todayISO(), amount: 20, currency: 'USD', method: 'Nakit', accountId: b2.cashUSD.id, allocations: [{ resId: res2.id, amount: 20, currency: 'USD' }] });
      await ops.verifyRest(s2, a2, { resId: res2.id, serviceId: res2.services[0].id, date: todayISO(), amount: 50, currency: 'USD' });
      t.ok('Tedarikçi yalnızca 50 USD REST tahsil etseydi', 'Müşteri 50 USD borçlu, tedarikçiye 30 USD borç', `müşteri ${fmtMoney(custBal(s2, b2.cust.id, 'USD'), 'USD')} · tedarikçi ${fmtMoney(supBal(s2, b2.tourSup.id, 'USD'), 'USD')}`, custBal(s2, b2.cust.id, 'USD') === 50 && supBal(s2, b2.tourSup.id, 'USD') === -30);
      return t;
    },
  },
  {
    id: 'iptal-iade', title: 'İptal ve iade (9. bölüm örneği)',
    doc: '1.200 USD tahsilat, 1.000 USD acente satışı, tedarikçiye 800 USD ödendi, acenteye 200 USD borç yazıldı; kesintisiz tam iadeli iptal.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const r = { ...ops.newReservation(admin), channel: 'B2B', agencyId: b.agency.id, customerId: b.cust.id, payer: 'customer', currency: 'USD', customerAmount: 1200 };
      r.services = [hotelSvc(r, b.hotelSup, addDays(todayISO(), 15), 800, 1000)];
      const res = (await ops.saveReservation(store, admin, r, { finalize: true })).res;
      await ops.savePayment(store, admin, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: todayISO(), amount: 1200, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 1200, currency: 'USD' }] });
      await ops.savePayment(store, admin, { kind: 'supplier-payment', party: { type: 'supplier', id: b.hotelSup.id }, date: todayISO(), amount: 800, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 800, currency: 'USD' }] });
      t.ok('İptal öncesi acente carisi', '200 USD borç yazıldı', fmtMoney(agBal(store, b.agency.id, 'USD'), 'USD'), agBal(store, b.agency.id, 'USD') === -200);
      await ops.cancelServices(store, admin, res.id, [{ serviceId: res.services[0].id, fee: 0, penalty: 0 }], { reason: 'Tam iade' });
      const f = resFinance(store, store.get('reservations', res.id));
      t.ok('Müşteriye yapılacak iade', '"Müşteriye 1.200 USD iade edilecek" (henüz iade edildi değil)', `${fmtMoney(f.refundToCustomer, 'USD')} iade bekliyor · durum: ${f.payStatus}`, f.refundToCustomer === 1200 && f.payStatus === 'refund');
      t.ok('Tedarikçiden alınacak iade', '"Tedarikçiden 800 USD iade alınacak"; kasaya giriş yok', `tedarikçi ${fmtMoney(supBal(store, b.hotelSup.id, 'USD'), 'USD')} · banka ${fmtMoney(accountBalance(store, b.bankUSD.id), 'USD')}`, supBal(store, b.hotelSup.id, 'USD') === 800 && accountBalance(store, b.bankUSD.id) === 400);
      const sh = store.filter('ledger', (e) => e.kind === 'acente-payi' && e.resId === res.id);
      t.ok('Acente payındaki düzeltme', '200 USD iptal düzeltmesi; acente bakiyesi 0', `${sh.map((e) => `${e.label.split(' – ')[0]} ${fmtMoney(e.amount, 'USD')}`).join(', ')} · bakiye ${fmtMoney(agBal(store, b.agency.id, 'USD'), 'USD')}`, sh.length === 2 && agBal(store, b.agency.id, 'USD') === 0 && /İptal düzeltmesi/.test(sh[1].label));
      t.ok('İptal geçmiş tahsilatı silmez', '+1.200 tahsilat kaydı durur', `${store.filter('payments', (p) => p.kind === 'collection').length} tahsilat kaydı`, store.filter('payments', (p) => p.kind === 'collection' && !p.reversedBy).length === 1);
      await ops.savePayment(store, admin, { kind: 'customer-refund', party: { type: 'customer', id: b.cust.id }, date: todayISO(), amount: 1200, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 1200, currency: 'USD' }] });
      await ops.savePayment(store, admin, { kind: 'supplier-refund', party: { type: 'supplier', id: b.hotelSup.id }, date: todayISO(), amount: 800, currency: 'USD', method: 'Havale / EFT', accountId: b.bankUSD.id, allocations: [{ resId: res.id, amount: 800, currency: 'USD' }] });
      t.ok('İadeler gerçekleşince', 'Banka ve cari güncellenir: müşteri 0, tedarikçi 0', `müşteri ${fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD')} · tedarikçi ${fmtMoney(supBal(store, b.hotelSup.id, 'USD'), 'USD')} · banka ${fmtMoney(accountBalance(store, b.bankUSD.id), 'USD')}`, custBal(store, b.cust.id, 'USD') === 0 && supBal(store, b.hotelSup.id, 'USD') === 0 && accountBalance(store, b.bankUSD.id) === 0);
      const { store: s2, admin: a2 } = await sandbox();
      const b2 = await base(s2, a2);
      const rr = { ...ops.newReservation(a2), channel: 'B2B', agencyId: b2.agency.id, customerId: b2.cust.id, payer: 'customer', currency: 'USD', customerAmount: 1200 };
      rr.services = [hotelSvc(rr, b2.hotelSup, addDays(todayISO(), 15), 800, 1000)];
      const res2 = (await ops.saveReservation(s2, a2, rr, { finalize: true })).res;
      await ops.savePayment(s2, a2, { kind: 'collection', party: { type: 'customer', id: b2.cust.id }, date: todayISO(), amount: 1200, currency: 'USD', method: 'Nakit', accountId: b2.cashUSD.id, allocations: [{ resId: res2.id, amount: 1200, currency: 'USD' }] });
      await ops.savePayment(s2, a2, { kind: 'agency-payment', party: { type: 'agency', id: b2.agency.id }, date: todayISO(), amount: 200, currency: 'USD', method: 'Nakit', accountId: b2.cashUSD.id, allocations: [{ resId: res2.id, amount: 200, currency: 'USD' }] });
      await ops.cancelServices(s2, a2, res2.id, [{ serviceId: res2.services[0].id }], { reason: 'Tam iade' });
      t.ok('200 USD acenteye önceden ödenmiş olsaydı', 'Acenteden geri alınacak para olarak izlenir', fmtMoney(agBal(s2, b2.agency.id, 'USD'), 'USD') + ' (acente borçlu)', agBal(s2, b2.agency.id, 'USD') === 200);
      return t;
    },
  },
  {
    id: 'ai-giris', title: 'AI destekli giriş',
    doc: 'Sarah Ashraf örneği doğru alanlara aktarılır; eksik kişi sayısı ve diğer zorunlu alanlar gösterilir. Personel tamamlayıp kaydetmeden kesin rezervasyon veya mali hareket oluşmaz.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store } = await sandbox();
      const counts = () => `${store.count('reservations')} rez · ${store.count('ledger')} defter · ${store.count('payments')} tahsilat`;
      const before = counts();
      const d = localParse(SARAH);
      const s = d.services[0] || {};
      const pairs = [['Alınış', s.from, 'Dalaman Havalimanı'], ['Bırakılış', s.to, 'Jiva Beach Resort'], ['Misafir', d.customer.fullName, 'Sarah Ashraf'], ['Tarih', s.date, '2026-10-18'], ['Uçuş varış', s.flightTime, '11:20'], ['Uçuş no', s.flightNo, 'VF3422'], ['Hizmet', s.serviceClass, 'VIP']];
      for (const [k, got, exp] of pairs) t.ok(k, exp, got || '—', got === exp);
      t.ok('Varış saati araç alınış saati olarak', 'Otomatik kabul edilmez', s.pickupTime || 'boş', !s.pickupTime);
      const { form } = draftToForm(store, d, {});
      const res = { ...ops.newReservation(null), ...form, channel: form.channel, customerId: null };
      const v = validateReservation(store, res, {});
      const msgs = v.errors.map((e) => e.msg).join(' | ');
      const need = ['Kişi sayısı', 'Araç alınış saati', 'Tedarikçi', 'Satış tutarı', 'Araç tipi', 'Müşteri'];
      t.ok('Eksik zorunlu alanlar tek tek', need.join(', '), need.filter((x) => msgs.includes(x)).join(', '), need.every((x) => msgs.includes(x)));
      const past = v.warnings.find((w) => /geçmişte/.test(w.msg));
      t.ok('Geçmiş tarih (18.10.2026)', 'Kontrol uyarısı; tarih değiştirilmez', past ? past.msg : '—', !!past && res.services[0].date === '2026-10-18');
      t.ok('Personel kaydetmeden', 'Kesin rezervasyon veya mali hareket oluşmaz', `${before} → ${counts()}`, before === counts());
      return t;
    },
  },
  {
    id: 'yedek', title: 'Yedekten geri yükleme',
    doc: 'Devreye almadan önce yedekten geri yüklemenin çalıştığı gösterilir: tüm veriler dışa aktarılır ve boş bir sisteme geri yüklenir.',
    async run() {
      const t = runner(this.id, this.title, this.doc);
      const { store, admin } = await sandbox();
      const b = await base(store, admin);
      const r = { ...ops.newReservation(admin), channel: 'B2C', customerId: b.cust.id, currency: 'USD' };
      r.services = [hotelSvc(r, b.hotelSup, addDays(todayISO(), 9), 500, 700)];
      const res = (await ops.saveReservation(store, admin, r, { finalize: true })).res;
      await ops.savePayment(store, admin, { kind: 'collection', party: { type: 'customer', id: b.cust.id }, date: todayISO(), amount: 300, currency: 'USD', method: 'Nakit', accountId: b.cashUSD.id, allocations: [{ resId: res.id, amount: 300, currency: 'USD' }] });
      const dump = JSON.stringify(store.exportAll());
      const fresh = new Store(new MemoryBackend());
      await fresh.init();
      await fresh.importAll(JSON.parse(dump));
      t.ok('Yedek dosyası', 'Tüm koleksiyonlar', `${(dump.length / 1024).toFixed(1)} KB`, dump.length > 1000);
      t.ok('Geri yüklenen sistemde kayıt sayıları', 'Aynı', `rez ${fresh.count('reservations')}/${store.count('reservations')}, defter ${fresh.count('ledger')}/${store.count('ledger')}, kullanıcı ${fresh.count('users')}/${store.count('users')}`, fresh.count('reservations') === store.count('reservations') && fresh.count('ledger') === store.count('ledger') && fresh.count('users') === store.count('users'));
      t.ok('Bütünlük özeti (checksum)', store.checksum(), fresh.checksum(), store.checksum() === fresh.checksum());
      t.ok('Geri yüklenen sistemde bakiye', fmtMoney(custBal(store, b.cust.id, 'USD'), 'USD'), fmtMoney(custBal(fresh, b.cust.id, 'USD'), 'USD'), custBal(fresh, b.cust.id, 'USD') === custBal(store, b.cust.id, 'USD'));
      const l = await ops.login(fresh, { username: 'yonetici', password: 'Yonetici2026', mode: 'admin' });
      t.ok('Geri yüklenen sistemde giriş', 'Yönetici giriş yapar', l.user ? 'Başarılı' : 'Başarısız', !!l.user);
      return t;
    },
  },
];

function clone(o) { return JSON.parse(JSON.stringify(o)); }

export async function runAll(onResult) {
  const out = [];
  for (const sc of SCENARIOS) {
    const started = nowMs();
    let r;
    try { r = await sc.run(); r.pass = r.steps.length > 0 && r.steps.every((s) => s.pass); }
    catch (e) { r = { id: sc.id, title: sc.title, doc: sc.doc, steps: [{ label: 'Senaryo çalıştırılamadı', expected: '—', actual: (e && e.message) || String(e), pass: false }], pass: false }; }
    r.ms = nowMs() - started;
    out.push(r);
    if (onResult) onResult(r, out);
  }
  return out;
}
