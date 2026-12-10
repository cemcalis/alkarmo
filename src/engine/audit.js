// İşlem geçmişi: kim, ne zaman, önceki ve yeni değer
import { nowISO, uid, fmtDate, fmtMoney, SERVICE_STATUS, CHANNEL_SHORT, PAYER, SERVICE_TYPES } from '../util.js';

export function auditDoc(actor, entity, entityId, entityNo, action, changes = [], note = '') {
  return {
    id: 'A' + Date.now().toString(36) + uid(6), ts: nowISO(),
    userId: (actor && actor.id) || 'system', userName: (actor && actor.fullName) || 'Sistem',
    entity, entityId, entityNo: entityNo || null, action, changes, note: note || '',
  };
}

export const ACTION_LABEL = {
  create: 'Oluşturdu', 'create-draft': 'Taslak oluşturdu', update: 'Güncelledi', finalize: 'Kesinleştirdi', cancel: 'İptal etti',
  transfer: 'Sorumlu devri', login: 'Giriş yaptı', 'login-failed': 'Başarısız giriş', logout: 'Çıkış yaptı', 'password-reset': 'Şifre sıfırladı',
  activate: 'Etkinleştirdi', deactivate: 'Pasife aldı', 'link-regenerate': 'Bağlantıyı yeniledi', 'link-disable': 'Bağlantıyı kapattı', 'link-enable': 'Bağlantıyı açtı',
  'cost-correction': 'Maliyet düzeltti', 'tariff-change': 'Tarife değiştirdi', payment: 'Mali hareket girdi', reversal: 'Ters kayıt yaptı',
  'rest-verify': 'REST doğruladı', document: 'Belge oluşturdu', 'document-update': 'Belge güncelledi', settings: 'Ayar değiştirdi', restore: 'Yedekten geri yükledi',
  'fx-manual': 'Manuel kur girdi', 'fx-import': 'Kur içe aktardı', 'perm-change': 'Yetki değiştirdi', export: 'Dışa aktardı', '2fa': 'İki aşamalı doğrulama',
};

function nameOf(store, kind, id) {
  if (!id) return '—';
  const map = { agency: ['agencies', 'title'], concierge: ['concierges', 'fullName'], customer: ['customers', 'fullName'], user: ['users', 'fullName'], supplier: ['suppliers', 'title'], tour: ['tours', 'name'] };
  const m = map[kind];
  if (!m) return String(id);
  const d = store.get(m[0], id);
  return d ? d[m[1]] : String(id);
}
function fmtVal(store, kind, v, cur) {
  if (v === undefined || v === null || v === '') return '—';
  if (kind === 'date') return fmtDate(v);
  if (kind === 'money') return fmtMoney(v, cur);
  if (kind === 'status') return SERVICE_STATUS[v] || v;
  if (kind === 'channel') return CHANNEL_SHORT[v] || v;
  if (kind === 'payer') return PAYER[v] || v;
  if (kind === 'bool') return v ? 'Evet' : 'Hayır';
  if (['agency', 'concierge', 'customer', 'user', 'supplier', 'tour'].includes(kind)) return nameOf(store, kind, v);
  return String(v);
}

const RES_FIELDS = [
  ['channel', 'Satış kanalı', 'channel'], ['agencyId', 'Acente', 'agency'], ['conciergeId', 'Konsiyerj', 'concierge'], ['customerId', 'Müşteri', 'customer'],
  ['responsibleId', 'Sorumlu personel', 'user'], ['payer', 'Ödeyen taraf', 'payer'], ['currency', 'Satış para birimi'],
  ['customerAmount', 'Müşteriden alınacak', 'money'], ['agencyAmount', 'Acenteden alınacak', 'money'], ['dueDate', 'Vade', 'date'],
  ['saleDate', 'Satış tarihi', 'date'], ['draft', 'Taslak', 'bool'],
];
const SVC_FIELDS = [
  ['status', 'Durum', 'status'], ['date', 'Tarih', 'date'], ['checkIn', 'Giriş', 'date'], ['checkOut', 'Çıkış', 'date'], ['pickupTime', 'Alınış saati'],
  ['supplierId', 'Tedarikçi', 'supplier'], ['sale', 'Satış tutarı', 'money'], ['cost', 'Alış maliyeti', 'money', 'cost'], ['adults', 'Yetişkin'], ['children', 'Çocuk'], ['pax', 'Kişi'],
  ['tourId', 'Tur', 'tour'], ['hotelName', 'Otel'], ['from', 'Alınış noktası'], ['to', 'Bırakılış noktası'], ['vehicle', 'Araç'], ['driverName', 'Şoför'], ['transfer', 'Transfer var/yok'],
  ['flightNo', 'Uçuş no'], ['confirmationNo', 'Otel onay no'],
];

export function diffReservation(store, a, b) {
  const out = [];
  for (const [f, label, kind] of RES_FIELDS) {
    const x = a[f] ?? null, y = b[f] ?? null;
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ field: f, label, old: fmtVal(store, kind, x, a.currency), new: fmtVal(store, kind, y, b.currency) });
  }
  const ai = new Map((a.services || []).map((s) => [s.id, s]));
  for (const s of b.services || []) {
    const o = ai.get(s.id);
    const tl = SERVICE_TYPES[s.type] || s.type;
    if (!o) { out.push({ field: 'service', label: `${tl} eklendi`, old: '—', new: fmtVal(store, 'status', s.status), serviceId: s.id }); continue; }
    for (const [f, label, kind, sens] of SVC_FIELDS) {
      const x = o[f] ?? null, y = s[f] ?? null;
      if (JSON.stringify(x) !== JSON.stringify(y)) {
        const cur = f === 'cost' ? s.costCurrency : b.currency;
        out.push({ field: f, label: `${tl} · ${label}`, old: fmtVal(store, kind, x, cur), new: fmtVal(store, kind, y, cur), serviceId: s.id, sensitive: sens || null });
      }
    }
  }
  for (const o of a.services || []) if (!(b.services || []).some((s) => s.id === o.id)) out.push({ field: 'service', label: `${SERVICE_TYPES[o.type] || o.type} kaldırıldı`, old: fmtVal(store, 'status', o.status), new: '—', serviceId: o.id });
  return out;
}
