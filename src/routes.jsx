// Ortak yönlendirme: sayfa eşlemesi, ekran kapıları, örnek veri bilgisi (yerel ve sunucu sürümü aynı sayfaları kullanır)
import { navigate, copyText } from './ui/app.js';
import { app } from './ui/app.js';
import { toast, ModalFrame, Btn, Notice, KV } from './ui/kit.jsx';
import { Dashboard } from './pages/dashboard.jsx';
import { Operations } from './pages/operations.jsx';
import { Reservations } from './pages/reservations.jsx';
import { ReservationForm } from './pages/resform.jsx';
import { ReservationDetail } from './pages/resdetail.jsx';
import { Customers, CustomerCard, Agencies, AgencyCard, Concierges, Suppliers, SupplierCard } from './pages/parties.jsx';
import { Tours, TourDetail, TariffPage } from './pages/tours.jsx';
import { Documents } from './pages/documents.jsx';
import { Accounts, Payments, CashBank, Expenses } from './pages/finance.jsx';
import { FxPage } from './pages/fx.jsx';
import { Reports } from './pages/reports.jsx';
import { Notifications } from './pages/notifications.jsx';
import { Users, AuditPage, SettingsPage, MyAccount, staffLink } from './pages/admin.jsx';
import { Acceptance } from './pages/acceptance.jsx';

export function parseRoute(h) {
  const m = h.match(/^(rez-duzenle|rez|musteri|acente|tedarikci|tarife|tur)-([a-z0-9]+)$/);
  if (m) return [m[1], m[2]];
  return [h || 'panel', null];
}
export const GATE = { rez: 'rezervasyonlar', 'rez-duzenle': 'yeni-rezervasyon', musteri: 'musteriler', acente: 'acenteler', tedarikci: 'tedarikciler', tarife: 'turlar', tur: 'turlar' };

export function Page({ name, id }) {
  switch (name) {
    case 'panel': return <Dashboard />;
    case 'operasyon': return <Operations />;
    case 'rezervasyonlar': return <Reservations />;
    case 'yeni-rezervasyon': return <ReservationForm key="new" />;
    case 'rez': return <ReservationDetail key={id} id={id} />;
    case 'rez-duzenle': return <ReservationForm key={'e' + id} id={id} />;
    case 'musteriler': return <Customers />;
    case 'musteri': return <CustomerCard key={id} id={id} />;
    case 'acenteler': return <Agencies />;
    case 'acente': return <AgencyCard key={id} id={id} />;
    case 'konsiyerjler': return <Concierges />;
    case 'tedarikciler': return <Suppliers />;
    case 'tedarikci': return <SupplierCard key={id} id={id} />;
    case 'turlar': return <Tours />;
    case 'tur': return <TourDetail key={id} id={id} />;
    case 'tarife': return <TariffPage key={id} id={id} />;
    case 'belgeler': return <Documents />;
    case 'cari': return <Accounts />;
    case 'tahsilat-odeme': return <Payments />;
    case 'kasa-banka': return <CashBank />;
    case 'giderler': return <Expenses />;
    case 'kurlar': return <FxPage />;
    case 'raporlar': return <Reports />;
    case 'bildirimler': return <Notifications />;
    case 'kullanicilar': return <Users />;
    case 'islem-gecmisi': return <AuditPage />;
    case 'ayarlar': return <SettingsPage />;
    case 'kabul-testleri': return <Acceptance />;
    case 'hesabim': return <MyAccount />;
    default: return <Dashboard />;
  }
}

export function DemoInfo({ close, demo }) {
  const store = app.store;
  const rows = Object.entries(demo.users).map(([k, u]) => [u, demo.passwords[k]]);
  return (
    <ModalFrame title="Örnek veriler yüklendi" sub="Dokümandaki senaryolar ve 4 personel hesabı hazır" onClose={close} footer={<><Btn variant="secondary" onClick={() => { close(); navigate('kabul-testleri'); }}>Kabul testlerine git</Btn><Btn onClick={close}>Panele geç</Btn></>}>
      <Notice>Personel hesapları yönetici panelinden giriş yapamaz; her biri kendi bağlantısıyla girer. {app.server ? 'Denemek için bağlantıyı başka bir tarayıcıda veya gizli pencerede açın (bu pencerede yönetici oturumu açık).' : 'Denemek için bağlantıyı açıp aşağıdaki kullanıcı adı ve şifreyi kullanın.'} Şifreleri Kullanıcılar ekranından değiştirebilirsiniz.</Notice>
      <div class="stack-sm">
        {rows.map(([u, pw]) => (
          <div key={u.id} class="price-box">
            <div class="row-between"><strong>{u.fullName}</strong><span class="muted small">{({ sales: 'Satış', ops: 'Operasyon', accounting: 'Muhasebe' })[u.role]}</span></div>
            <KV cols={2} items={[['Kullanıcı adı', u.username], ['Şifre', pw]]} />
            <div class="row">{app.server ? <span class="small muted">{staffLink(store.get('users', u.id))}</span> : <a class="btn btn-ghost btn-sm" href={'#p-' + u.linkId} onClick={close}>Bu bağlantıyla giriş yap</a>}<Btn size="sm" variant="ghost" icon="copy" onClick={() => copyText(staffLink(store.get('users', u.id)), toast)}>Bağlantıyı kopyala</Btn></div>
          </div>
        ))}
      </div>
    </ModalFrame>
  );
}

export function Boot({ text }) {
  return <div class="loading-screen"><div class="spinner" /><span>{text}</span></div>;
}

