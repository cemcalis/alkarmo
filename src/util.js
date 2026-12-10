// Genel yardımcılar: kimlik, tarih (Türkiye saati), para biçimi, normalleştirme, sabit listeler

export const EPS = 0.005;

export function uid(len = 12) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const buf = new Uint32Array(len);
  globalThis.crypto.getRandomValues(buf);
  for (let i = 0; i < len; i++) s += a[buf[i] % a.length];
  return s;
}

// FNV-1a 32 bit + ikinci tur: deterministik belge kimlikleri için
export function hashId(str) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i; h2 = Math.imul(h2, 0x5bd1e995) >>> 0;
  }
  return (h1.toString(36) + h2.toString(36)).replace(/[^a-z0-9]/g, '');
}

export const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const num = (v) => {
  if (v === '' || v == null) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).trim().replace(/\s/g, '');
  // Türkçe biçim: 1.234,56 -> 1234.56 ; 1234.56 da kabul
  if (/,\d{1,}$/.test(s) && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return isFinite(n) ? n : null;
};
export const sum = (arr, f = (x) => x) => round2(arr.reduce((a, x) => a + (Number(f(x)) || 0), 0));
export const isZero = (n) => Math.abs(Number(n) || 0) < EPS;

// ---------- Tarih / saat (Türkiye UTC+3, yaz saati yok) ----------
const TR_OFFSET_MS = 3 * 3600 * 1000;
let _clock = null; // testler için sabit saat
export function setClock(fn) { _clock = fn; }
export const nowMs = () => (_clock ? _clock() : Date.now());
export const nowISO = () => new Date(nowMs()).toISOString();
export function todayISO() {
  return new Date(nowMs() + TR_OFFSET_MS).toISOString().slice(0, 10);
}
export function trTimeNow() {
  return new Date(nowMs() + TR_OFFSET_MS).toISOString().slice(11, 16);
}
export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
}
export const monthOf = (iso) => (iso ? iso.slice(0, 7) : null);
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
// "2026-10-18" + "09:00" (TR) -> ISO UTC
export function trDateTimeToISO(dateISO, hhmm = '00:00') {
  const [h, mi] = (hhmm || '00:00').split(':').map(Number);
  const ms = Date.parse(dateISO + 'T00:00:00Z') + ((h || 0) * 60 + (mi || 0)) * 60000 - TR_OFFSET_MS;
  return new Date(ms).toISOString();
}
export function isoToTR(iso) {
  // ISO UTC -> {date, time} Türkiye saati
  const d = new Date(Date.parse(iso) + TR_OFFSET_MS).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 16) };
}
export const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
export const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS_TR = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}.${m}.${y}`;
}
export function fmtMonth(ym) {
  if (!ym) return '';
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS_TR[m - 1]} ${y}`;
}
export function fmtDateTime(iso) {
  if (!iso) return '';
  const t = isoToTR(iso);
  return `${fmtDate(t.date)} ${t.time}`;
}
export function weekdayTR(iso) {
  return DAYS_TR[new Date(iso + 'T00:00:00Z').getUTCDay()];
}
export function parseDateLoose(s) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (m) {
    let y = m[3];
    if (y.length === 2) y = '20' + y;
    const mm = Number(m[2]), dd = Number(m[1]);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    return `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  }
  return null;
}
export function relDayLabel(iso) {
  const d = daysBetween(todayISO(), iso);
  if (d === 0) return 'Bugün';
  if (d === 1) return 'Yarın';
  if (d === -1) return 'Dün';
  if (d > 1 && d < 7) return weekdayTR(iso);
  return fmtDate(iso);
}

// ---------- Para ----------
export const CURRENCIES = ['USD', 'EUR', 'TRY', 'GBP'];
export const CUR_LABEL = { TRY: 'TL', USD: 'USD', EUR: 'EUR', GBP: 'GBP' };
const nf2 = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });
const nf4 = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
export const fmtNum = (n, d = 2) => (n == null || n === '' || isNaN(n) ? '–' : d === 0 ? nf0.format(n) : d === 4 ? nf4.format(n) : nf2.format(n));
export function fmtMoney(n, cur, opts = {}) {
  if (n == null || n === '' || isNaN(n)) return '–';
  const v = isZero(n) ? 0 : n;
  const s = nf2.format(opts.abs ? Math.abs(v) : v);
  return `${s} ${CUR_LABEL[cur] || cur || ''}`.trim();
}
export const fmtRate = (r) => (r == null ? '–' : nf4.format(r));

// ---------- Metin ----------
const TR_MAP = { ı: 'i', İ: 'i', I: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c', â: 'a', î: 'i', û: 'u' };
export function norm(s) {
  return String(s || '')
    .replace(/[ıİIşŞğĞüÜöÖçÇâîû]/g, (c) => TR_MAP[c] || c)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
export const trUpper = (s) => String(s || '').toLocaleUpperCase('tr-TR');
export function titleCaseTR(s) {
  return String(s || '').split(/\s+/).map((w) => (w ? w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1) : w)).join(' ');
}
export function matches(hay, q) {
  if (!q) return true;
  const h = norm(hay);
  return norm(q).split(' ').every((t) => h.includes(t));
}
export const collator = new Intl.Collator('tr-TR', { sensitivity: 'base', numeric: true });
export const byText = (f) => (a, b) => collator.compare(String(f(a) ?? ''), String(f(b) ?? ''));

// ---------- Telefon ----------
export function phoneDigits(s) { return String(s || '').replace(/\D/g, ''); }
export function normPhone(s) {
  // E.164 benzeri: +905321112233
  let d = phoneDigits(s);
  if (!d) return '';
  if (String(s).trim().startsWith('+')) return '+' + d;
  if (d.startsWith('00')) return '+' + d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return '+90' + d.slice(1);
  if (d.length === 10 && d.startsWith('5')) return '+90' + d;
  return '+' + d;
}
export function phoneKey(s) {
  const d = phoneDigits(normPhone(s));
  return d.length >= 10 ? d.slice(-10) : d;
}
export function fmtPhone(s) {
  const p = normPhone(s);
  if (!p) return '';
  if (p.startsWith('+90') && p.length === 13) return `+90 ${p.slice(3, 6)} ${p.slice(6, 9)} ${p.slice(9, 11)} ${p.slice(11)}`;
  return p.replace(/^(\+\d{1,3})(\d{3})(\d{3})(\d+)$/, '$1 $2 $3 $4');
}
export const validPhone = (s) => /^\+\d{10,15}$/.test(normPhone(s));
export const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim());
export function waLink(phone, text) {
  const d = phoneDigits(normPhone(phone));
  return `https://wa.me/${d}?text=${encodeURIComponent(text || '')}`;
}

// ---------- Sabit listeler ----------
export const CITIES = ['Adana', 'Adıyaman', 'Afyonkarahisar', 'Ağrı', 'Aksaray', 'Amasya', 'Ankara', 'Antalya', 'Ardahan', 'Artvin', 'Aydın', 'Balıkesir', 'Bartın', 'Batman', 'Bayburt', 'Bilecik', 'Bingöl', 'Bitlis', 'Bolu', 'Burdur', 'Bursa', 'Çanakkale', 'Çankırı', 'Çorum', 'Denizli', 'Diyarbakır', 'Düzce', 'Edirne', 'Elazığ', 'Erzincan', 'Erzurum', 'Eskişehir', 'Gaziantep', 'Giresun', 'Gümüşhane', 'Hakkari', 'Hatay', 'Iğdır', 'Isparta', 'İstanbul', 'İzmir', 'Kahramanmaraş', 'Karabük', 'Karaman', 'Kars', 'Kastamonu', 'Kayseri', 'Kilis', 'Kırıkkale', 'Kırklareli', 'Kırşehir', 'Kocaeli', 'Konya', 'Kütahya', 'Malatya', 'Manisa', 'Mardin', 'Mersin', 'Muğla', 'Muş', 'Nevşehir', 'Niğde', 'Ordu', 'Osmaniye', 'Rize', 'Sakarya', 'Samsun', 'Şanlıurfa', 'Siirt', 'Sinop', 'Şırnak', 'Sivas', 'Tekirdağ', 'Tokat', 'Trabzon', 'Tunceli', 'Uşak', 'Van', 'Yalova', 'Yozgat', 'Zonguldak'];

export const COUNTRIES = ['Türkiye', 'Almanya', 'Amerika Birleşik Devletleri', 'Arnavutluk', 'Avustralya', 'Avusturya', 'Azerbaycan', 'Bahreyn', 'Belarus', 'Belçika', 'Birleşik Arap Emirlikleri', 'Birleşik Krallık', 'Bosna-Hersek', 'Brezilya', 'Bulgaristan', 'Cezayir', 'Çekya', 'Çin', 'Danimarka', 'Endonezya', 'Ermenistan', 'Estonya', 'Fas', 'Filistin', 'Finlandiya', 'Fransa', 'Güney Afrika', 'Güney Kore', 'Gürcistan', 'Hindistan', 'Hırvatistan', 'Hollanda', 'Irak', 'İran', 'İrlanda', 'İspanya', 'İsrail', 'İsveç', 'İsviçre', 'İtalya', 'İzlanda', 'Japonya', 'Kanada', 'Karadağ', 'Katar', 'Kazakistan', 'Kıbrıs', 'Kırgızistan', 'KKTC', 'Kosova', 'Kuveyt', 'Kuzey Makedonya', 'Letonya', 'Libya', 'Litvanya', 'Lübnan', 'Lüksemburg', 'Macaristan', 'Malezya', 'Malta', 'Meksika', 'Mısır', 'Moldova', 'Norveç', 'Özbekistan', 'Pakistan', 'Polonya', 'Portekiz', 'Romanya', 'Rusya', 'Sırbistan', 'Singapur', 'Slovakya', 'Slovenya', 'Suriye', 'Suudi Arabistan', 'Tacikistan', 'Tayland', 'Tunus', 'Türkmenistan', 'Umman', 'Ukrayna', 'Ürdün', 'Yemen', 'Yeni Zelanda', 'Yunanistan', 'Diğer'];

export const LANGUAGES = ['Türkçe', 'İngilizce', 'Almanca', 'Rusça', 'Arapça', 'Farsça', 'Fransızca', 'Felemenkçe', 'Lehçe', 'Ukraynaca', 'İtalyanca', 'İspanyolca', 'Romence', 'Çekçe', 'İsveççe', 'Danca', 'Çince', 'Japonca'];
export const TOUR_LANGS = ['Türkçe', 'İngilizce', 'Almanca', 'Rusça', 'Arapça', 'Lehçe', 'Felemenkçe', 'Fransızca'];

export const BOARDS = { RO: 'Sadece oda', BB: 'Oda + kahvaltı', HB: 'Yarım pansiyon', FB: 'Tam pansiyon', AI: 'Her şey dahil', UAI: 'Ultra her şey dahil' };
export const VEHICLES = ['Sedan', 'Vito', 'VIP Vito', 'Sprinter', 'VIP Sprinter', 'Minibüs', 'Midibüs', 'Otobüs'];
export const TRANSFER_CLASSES = ['Standart', 'VIP', 'Paylaşımlı (shuttle)', 'Özel'];
export const PAY_METHODS = ['Nakit', 'Havale / EFT', 'Kredi kartı', 'POS', 'Çek', 'Diğer'];
export const EXPENSE_CATS = ['Kira', 'Reklam', 'İnternet', 'Yazılım', 'Ofis', 'Personel', 'Ulaşım', 'Vergi / harç', 'Banka masrafı', 'Diğer'];

export const SERVICE_TYPES = { hotel: 'Otel', transfer: 'Transfer', tour: 'Tur', extra: 'Ek hizmet' };
export const CHANNELS = { B2B: 'B2B (acente)', B2C: 'B2C (direkt)', KONS: 'Konsiyerj' };
export const CHANNEL_SHORT = { B2B: 'B2B', B2C: 'B2C', KONS: 'Konsiyerj' };
export const SERVICE_STATUS = { draft: 'Taslak', pending: 'Onay bekliyor', confirmed: 'Onaylı', completed: 'Tamamlandı', cancelled: 'İptal' };
export const PAY_STATUS = { unpaid: 'Tahsil edilmedi', partial: 'Kısmi tahsil edildi', paid: 'Tamamı tahsil edildi', refund: 'İade bekliyor', none: '—' };
export const PAYER = { agency: 'Acente', customer: 'Müşteri', split: 'Kısmen acente, kısmen müşteri' };

export const AIRPORT_RE = /(havaliman|havaalan|airport|\bAYT\b|\bDLM\b|\bIST\b|\bSAW\b|\bADB\b|\bBJV\b|\bGZP\b|\bESB\b|\bNAV\b|\bASR\b)/i;

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
export function groupBy(arr, f) {
  const m = new Map();
  for (const x of arr) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}
export function initials(name) {
  return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toLocaleUpperCase('tr-TR')).join('');
}
