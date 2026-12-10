// Roller, alan/işlem bazlı yetkiler ve kayıt kapsamı

export const ROLES = {
  admin: 'Yönetici',
  sales: 'Satış personeli',
  ops: 'Operasyon',
  accounting: 'Muhasebe',
};

// [grup, anahtar, açıklama]
export const PERM_DEFS = [
  ['Rezervasyon', 'res.create', 'Rezervasyon oluşturma (B2B, B2C, turlarda Konsiyerj)'],
  ['Rezervasyon', 'res.edit', 'Kayıt düzenleme'],
  ['Rezervasyon', 'res.cancel', 'Hizmet / rezervasyon iptali'],
  ['Rezervasyon', 'res.all', 'Diğer personelin müşteri ve rezervasyonlarını görme'],
  ['Rezervasyon', 'customers.manage', 'B2C müşteri kaydı oluşturma ve düzenleme'],
  ['Fiyat', 'price.cost', 'Otel, transfer ve ek hizmet alış maliyetini görme'],
  ['Fiyat', 'price.tourCost', 'Tur alış fiyatını görme'],
  ['Fiyat', 'price.profit', 'Kâr bilgisini görme'],
  ['Fiyat', 'price.override', 'Standart tur satış fiyatını değiştirme (yöneticiye uyarı düşer)'],
  ['Belgeler', 'docs.create', 'Voucher, invoice ve proforma oluşturma'],
  ['Belgeler', 'docs.priceToggle', 'Voucher üzerinde satış fiyatı gösterimini seçme'],
  ['Belgeler', 'export', 'Excel ve PDF dışa aktarma'],
  ['Operasyon', 'ops.view', 'Günlük operasyon ekranı'],
  ['Operasyon', 'ops.edit', 'Operasyon bilgisi girme (şoför, araç, onay numarası)'],
  ['Finans', 'fin.collect', 'Kendi satışlarının tahsilatını girme'],
  ['Finans', 'fin.view', 'Cari hesapları ve tüm tahsilatları görme'],
  ['Finans', 'fin.manage', 'Ödeme, iade, virman, gider ve REST doğrulama'],
  ['Finans', 'fin.reports', 'Finansal raporlar, kasa ve banka'],
];

const ALL_KEYS = PERM_DEFS.map((p) => p[1]);

export function roleTemplate(role) {
  const p = Object.fromEntries(ALL_KEYS.map((k) => [k, false]));
  const on = (...ks) => ks.forEach((k) => (p[k] = true));
  if (role === 'admin') ALL_KEYS.forEach((k) => (p[k] = true));
  // Satış: otel/transfer maliyetini girer (yönetici kapatabilir); tur alış fiyatı ve kâr kapalı
  if (role === 'sales') on('res.create', 'res.edit', 'customers.manage', 'price.cost', 'price.override', 'docs.create', 'ops.view', 'fin.collect');
  if (role === 'ops') on('res.edit', 'res.all', 'ops.view', 'ops.edit', 'docs.create');
  if (role === 'accounting') on('res.all', 'price.cost', 'price.tourCost', 'price.profit', 'docs.create', 'export', 'fin.collect', 'fin.view', 'fin.manage', 'fin.reports');
  return p;
}

// Satış personeli tur alış fiyatını hiçbir koşulda görmez (doküman 1. bölüm)
export const LOCKED = { sales: { 'price.tourCost': false } };

export const isAdmin = (u) => !!u && u.role === 'admin';

export function can(user, key) {
  if (!user || user.active === false) return false;
  if (user.role === 'admin') return true;
  if (LOCKED[user.role] && key in LOCKED[user.role]) return LOCKED[user.role][key];
  return !!(user.perms && user.perms[key]);
}

export function canSeeRes(user, res) {
  if (!user || !res) return false;
  if (isAdmin(user) || can(user, 'res.all')) return true;
  return res.createdBy === user.id || res.responsibleId === user.id;
}
export function canSeeCost(user, serviceType) {
  return serviceType === 'tour' ? can(user, 'price.tourCost') : can(user, 'price.cost');
}
export function canSeeProfit(user) { return can(user, 'price.profit'); }
export function canSeeCustomer(user, store, cust) {
  if (isAdmin(user) || can(user, 'res.all')) return true;
  if (cust.ownerId === user.id || cust.createdBy === user.id) return true;
  return store.filter('reservations', (r) => r.customerId === cust.id && canSeeRes(user, r)).length > 0;
}

// Ekran erişimi (menü ve yönlendirme)
export const SCREENS = {
  panel: () => true,
  operasyon: (u) => can(u, 'ops.view'),
  rezervasyonlar: () => true,
  'yeni-rezervasyon': (u) => can(u, 'res.create'),
  musteriler: () => true,
  acenteler: () => true,
  konsiyerjler: () => true,
  tedarikciler: (u) => isAdmin(u) || can(u, 'fin.view') || can(u, 'ops.view'),
  turlar: () => true,
  belgeler: (u) => can(u, 'docs.create') || can(u, 'fin.view'),
  cari: (u) => can(u, 'fin.view'),
  'tahsilat-odeme': (u) => can(u, 'fin.view') || can(u, 'fin.collect'),
  'kasa-banka': (u) => can(u, 'fin.reports'),
  giderler: (u) => can(u, 'fin.manage') || can(u, 'fin.reports'),
  kurlar: () => true,
  raporlar: () => true,
  bildirimler: () => true,
  kullanicilar: (u) => isAdmin(u),
  'islem-gecmisi': (u) => isAdmin(u),
  ayarlar: (u) => isAdmin(u),
  'kabul-testleri': (u) => isAdmin(u),
  hesabim: () => true,
};
export function canScreen(user, name) {
  const f = SCREENS[name];
  return f ? !!f(user) : true;
}
