// TCMB kurları: kayıtlı kurlar asla değişmez; işlem için "bir gün önceki kur" kuralı
import { round2 } from '../util.js';

export const RATE_TYPES = {
  ForexBuying: 'Döviz alış',
  ForexSelling: 'Döviz satış',
  BanknoteBuying: 'Efektif alış',
  BanknoteSelling: 'Efektif satış',
};
export const FX_CURRENCIES = ['USD', 'EUR', 'GBP'];

const cache = new WeakMap();
function index(store) {
  const c = cache.get(store);
  if (c && c.v === store.version) return c.idx;
  const idx = {};
  for (const r of store.all('fxRates')) (idx[r.currency] ||= []).push(r);
  for (const k in idx) idx[k].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  cache.set(store, { v: store.version, idx });
  return idx;
}
export function ratesOf(store, currency) { return index(store)[currency] || []; }
export function rateType(store) { return store.settings().fx.rateType || 'ForexBuying'; }

// İşlem tarihinden ÖNCE yayımlanmış en son kur (tatil/yayımlanmamış gün -> son yayımlanan)
export function rateFor(store, currency, txDate, type) {
  if (!currency || currency === 'TRY') return { rate: 1, rateDate: txDate, source: 'TRY', type: 'TRY' };
  type = type || rateType(store);
  for (const r of ratesOf(store, currency)) {
    if (r.date < txDate && Number(r[type]) > 0) {
      return { rate: Number(r[type]) / (Number(r.unit) || 1), rateDate: r.date, source: r.source, type, id: r.id, manual: r.source !== 'TCMB' };
    }
  }
  return null; // kur yoksa sıfır kabul edilmez
}
export function latestRate(store, currency) { return ratesOf(store, currency)[0] || null; }

export function toTRY(store, amount, currency, date) {
  const r = rateFor(store, currency, date);
  if (!r) return null;
  return { try: round2(amount * r.rate), ...r };
}
export function crossRate(store, from, to, date) {
  if (from === to) return { ok: true, rate: 1 };
  const a = rateFor(store, from, date);
  const b = rateFor(store, to, date);
  if (!a || !b) return { ok: false, rate: null, missing: !a ? from : to };
  return { ok: true, rate: a.rate / b.rate, rateDate: a.rateDate < b.rateDate ? a.rateDate : b.rateDate, a, b };
}
export function convert(store, amount, from, to, date) {
  const x = crossRate(store, from, to, date);
  if (!x.ok) return null;
  return { amount: round2(amount * x.rate), rate: x.rate, rateDate: x.rateDate };
}

// TCMB today.xml / arşiv dosyası ayrıştırma (tarayıcı ve Node'da çalışır)
export function parseTcmbXml(text) {
  const dm = String(text).match(/Tarih="(\d{2})\.(\d{2})\.(\d{4})"/);
  if (!dm) throw new Error('Dosya TCMB kur formatında değil (Tarih bilgisi bulunamadı).');
  const date = `${dm[3]}-${dm[2]}-${dm[1]}`;
  const blocks = String(text).match(/<Currency\b[\s\S]*?<\/Currency>/g) || [];
  const tag = (b, t) => {
    const m = b.match(new RegExp('<' + t + '>\\s*([\\d.]+)\\s*</' + t + '>'));
    return m ? Number(m[1]) : null;
  };
  const rates = [];
  for (const b of blocks) {
    const code = (b.match(/CurrencyCode="([A-Z]{3})"/) || [])[1];
    if (!code) continue;
    rates.push({
      currency: code, date, unit: tag(b, 'Unit') || 1,
      ForexBuying: tag(b, 'ForexBuying'), ForexSelling: tag(b, 'ForexSelling'),
      BanknoteBuying: tag(b, 'BanknoteBuying'), BanknoteSelling: tag(b, 'BanknoteSelling'),
    });
  }
  if (!rates.length) throw new Error('Dosyada kur satırı bulunamadı.');
  return { date, rates };
}
