// Tur alış ve satış tarifeleri: sezon/ay bazlı, tedarikçiye göre farklı, kanal bazlı standart satış
import { monthOf, addMonths, clone, nowISO, round2 } from '../util.js';

export const CH_KEY = { B2B: 'b2b', B2C: 'b2c', KONS: 'kons' };
export const CH_LABEL = { b2b: 'B2B', b2c: 'B2C', kons: 'Konsiyerj' };

export function seasonMonths(season) {
  if (!season || !season.start || !season.end) return [];
  const out = [];
  let m = season.start;
  for (let i = 0; i < 24 && m <= season.end; i++) { out.push(m); m = addMonths(m, 1); }
  return out;
}
export function emptyMonth() {
  return { buy: { adult: null, child: null, group: null }, sale: { b2b: { adult: null, child: null, group: null }, b2c: { adult: null, child: null, group: null }, kons: { adult: null, child: null, group: null } } };
}
export function tariffsForTour(store, tourId) {
  return store.filter('tariffs', (t) => t.tourId === tourId && t.active !== false);
}
// Tarife seçimi turun gerçekleşeceği aya göre yapılır (girildiği güne göre değil)
export function findTariff(store, tourId, supplierId, dateISO) {
  const ym = monthOf(dateISO);
  if (!ym) return null;
  return store.find('tariffs', (t) => t.active !== false && t.tourId === tourId && t.supplierId === supplierId && t.months && t.months[ym]) || null;
}
export function suppliersForTour(store, tourId, dateISO) {
  const ym = monthOf(dateISO);
  const ids = new Set();
  for (const t of tariffsForTour(store, tourId)) if (!ym || (t.months && t.months[ym])) ids.add(t.supplierId);
  return [...ids];
}

// Yaş kuralları tedarikçi + tura göre tanımlanır
export function classify(ageRules, adults, childAges) {
  const fm = ageRules && ageRules.freeMax != null ? Number(ageRules.freeMax) : 2;
  const cm = ageRules && ageRules.childMax != null ? Number(ageRules.childMax) : 11;
  let a = Number(adults) || 0, ch = 0, free = 0;
  for (const raw of childAges || []) {
    const age = raw === '' || raw == null ? null : Number(raw);
    if (age == null || isNaN(age)) { ch++; continue; }
    if (age <= fm) free++;
    else if (age <= cm) ch++;
    else a++;
  }
  return { adults: a, children: ch, free, freeMax: fm, childMax: cm };
}

const has = (v) => v !== null && v !== undefined && v !== '' && !isNaN(Number(v));

export function tourQuote(tariff, dateISO, channel, adults, childAges) {
  const ym = monthOf(dateISO);
  const m = tariff && tariff.months ? tariff.months[ym] : null;
  if (!tariff || !m) return { ok: false, missing: ['Bu tur, tedarikçi ve ay için tarife tanımlı değil'], month: ym };
  const counts = classify(tariff.ageRules, adults, childAges);
  const ck = CH_KEY[channel] || 'b2c';
  const sale = (m.sale && m.sale[ck]) || {};
  const buy = m.buy || {};
  const missing = [];
  const hid = !!tariff.buyHidden; // alış fiyatı bu kullanıcıdan gizli: eksik kontrolü sunucuda yapılır
  let buyTotal = 0, saleTotal = 0, groups = null;
  if (tariff.unit === 'group') {
    const pax = counts.adults + counts.children + counts.free;
    groups = tariff.groupSize ? Math.max(1, Math.ceil(pax / Number(tariff.groupSize))) : 1;
    if (!hid && !(Number(buy.group) > 0)) missing.push('Grup alış fiyatı');
    if (!(Number(sale.group) > 0)) missing.push(`${CH_LABEL[ck]} grup satış fiyatı`);
    buyTotal = groups * (Number(buy.group) || 0);
    saleTotal = groups * (Number(sale.group) || 0);
  } else {
    if (!hid && counts.adults > 0 && !(Number(buy.adult) > 0)) missing.push('Yetişkin alış fiyatı');
    if (!hid && counts.children > 0 && !has(buy.child)) missing.push('Çocuk alış fiyatı');
    if (counts.adults > 0 && !(Number(sale.adult) > 0)) missing.push(`${CH_LABEL[ck]} yetişkin satış fiyatı`);
    if (counts.children > 0 && !has(sale.child)) missing.push(`${CH_LABEL[ck]} çocuk satış fiyatı`);
    buyTotal = counts.adults * (Number(buy.adult) || 0) + counts.children * (Number(buy.child) || 0);
    saleTotal = counts.adults * (Number(sale.adult) || 0) + counts.children * (Number(sale.child) || 0);
  }
  return {
    ok: missing.length === 0,
    missing, month: ym, currency: tariff.currency, unit: tariff.unit, groups, counts, channelKey: ck, tariffId: tariff.id,
    buy: { adult: buy.adult ?? null, child: buy.child ?? null, group: buy.group ?? null, total: round2(buyTotal) },
    sale: { adult: sale.adult ?? null, child: sale.child ?? null, group: sale.group ?? null, total: round2(saleTotal) },
  };
}

// --- Bir aydan itibaren fiyat değiştirme ---
function getPath(o, path) { return path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o); }
function setPath(o, path, v) {
  const ks = path.split('.');
  let a = o;
  for (let i = 0; i < ks.length - 1; i++) { a[ks[i]] = a[ks[i]] && typeof a[ks[i]] === 'object' ? a[ks[i]] : {}; a = a[ks[i]]; }
  a[ks[ks.length - 1]] = v;
}
export const PRICE_PATHS = [
  ['buy.adult', 'Alış yetişkin'], ['buy.child', 'Alış çocuk'], ['buy.group', 'Alış grup'],
  ['sale.b2b.adult', 'B2B yetişkin'], ['sale.b2b.child', 'B2B çocuk'], ['sale.b2b.group', 'B2B grup'],
  ['sale.b2c.adult', 'B2C yetişkin'], ['sale.b2c.child', 'B2C çocuk'], ['sale.b2c.group', 'B2C grup'],
  ['sale.kons.adult', 'Konsiyerj yetişkin'], ['sale.kons.child', 'Konsiyerj çocuk'], ['sale.kons.group', 'Konsiyerj grup'],
];
export const pathLabel = (p) => (PRICE_PATHS.find((x) => x[0] === p) || [p, p])[1];

// patch: { 'buy.adult': 25, ... } -> seçilen ay ve sezonun sonraki ayları; geçmiş aylar değişmez
export function previewChange(tariff, season, fromMonth, patch) {
  return seasonMonths(season).map((ym) => {
    const before = (tariff.months && tariff.months[ym]) || emptyMonth();
    const affected = ym >= fromMonth;
    const changes = [];
    if (affected) for (const [path, v] of Object.entries(patch)) {
      const old = getPath(before, path);
      if (v !== undefined && v !== null && v !== '' && Number(old) !== Number(v)) changes.push({ path, old: old ?? null, new: Number(v) });
    }
    return { ym, affected, before, changes };
  });
}
export function applyChange(tariff, season, fromMonth, patch, actor, reason) {
  const t = clone(tariff);
  t.months = t.months || {};
  const all = [];
  for (const row of previewChange(tariff, season, fromMonth, patch)) {
    if (!row.affected || !row.changes.length) continue;
    const m = clone(t.months[row.ym] || emptyMonth());
    for (const c of row.changes) { setPath(m, c.path, c.new); all.push({ ym: row.ym, ...c }); }
    t.months[row.ym] = m;
  }
  t.history = [...(t.history || []), { ts: nowISO(), by: actor ? actor.id : 'system', fromMonth, reason: reason || '', changes: all }];
  t.updatedAt = nowISO();
  return { tariff: t, changes: all };
}
