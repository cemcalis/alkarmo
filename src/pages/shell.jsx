import { useState, useEffect, useRef } from 'preact/hooks';
import { app, navigate, saveSession, loadSession, lastLink } from '../ui/app.js';
import { api } from '../client/api.js';
import { Icon } from '../ui/icons.jsx';
import { cx, Btn, ChannelPill, StatusPill, useDebounced } from '../ui/kit.jsx';
import { canScreen, ROLES } from '../engine/perms.js';
import { myDueNotifications, searchRes, guestOf, firstDate, resStatus, nameOf } from '../ui/data.js';
import { fmtDate, initials } from '../util.js';
import * as ops from '../engine/ops.js';
import { auditDoc } from '../engine/audit.js';
import { ThemeToggle } from '../ui/theme.jsx';

export const NAV = [
  ['Bugün', [['panel', 'Panel', 'home'], ['operasyon', 'Günlük operasyon', 'calendar'], ['bildirimler', 'Bildirimler', 'bell']]],
  ['Satış', [['rezervasyonlar', 'Rezervasyonlar', 'list'], ['yeni-rezervasyon', 'Yeni rezervasyon', 'plus'], ['musteriler', 'Müşteriler (B2C)', 'user']]],
  ['Kayıtlar', [['acenteler', 'Acenteler', 'building'], ['konsiyerjler', 'Konsiyerjler', 'concierge'], ['tedarikciler', 'Tedarikçiler', 'truck'], ['turlar', 'Turlar ve tarifeler', 'compass']]],
  ['Belgeler', [['belgeler', 'Voucher ve invoice', 'file']]],
  ['Finans', [['cari', 'Cari hesaplar', 'wallet'], ['tahsilat-odeme', 'Tahsilat ve ödeme', 'receipt'], ['kasa-banka', 'Kasa ve banka', 'bank'], ['giderler', 'Genel giderler', 'coins'], ['kurlar', 'TCMB kurları', 'swap']]],
  ['Analiz', [['raporlar', 'Raporlar', 'chart']]],
  ['Yönetim', [['kullanicilar', 'Kullanıcılar ve yetkiler', 'shield'], ['islem-gecmisi', 'İşlem geçmişi', 'history'], ['ayarlar', 'Ayarlar', 'settings'], ['kabul-testleri', 'Kabul testleri', 'test']]],
];
const PREFIX = { rez: 'rezervasyonlar', 'rez-duzenle': 'rezervasyonlar', musteri: 'musteriler', acente: 'acenteler', tedarikci: 'tedarikciler', tarife: 'turlar', tur: 'turlar' };

export function logout() {
  if (app.server) {
    const staff = app.user && app.user.role !== 'admin';
    const ll = lastLink();
    api.post('/api/auth/logout').catch(() => {}).finally(() => { location.hash = staff && ll ? 'p-' + ll : 'yonetici'; location.reload(); });
    return;
  }
  const s = loadSession();
  const u = app.user;
  if (u) app.store.put('audit', auditDoc(u, 'user', u.id, u.username, 'logout')).catch(() => {});
  saveSession(null);
  app.user = null;
  navigate(s && s.via === 'link' && s.linkId ? 'p-' + s.linkId : 'yonetici');
  app.rerender && app.rerender();
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebounced(q, 120);
  const ref = useRef(null);
  useEffect(() => {
    const f = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', f);
    return () => document.removeEventListener('mousedown', f);
  }, []);
  useEffect(() => {
    const shortcut = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ref.current?.querySelector('input')?.focus();
      }
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);
  const results = dq.trim().length >= 2 ? searchRes(dq.trim()).slice(0, 8) : [];
  const go = (r) => { setOpen(false); setQ(''); navigate('rez-' + r.id); };
  return (
    <div class="gsearch" ref={ref}>
      <Icon name="search" />
      <input type="search" class="gsearch-inp" placeholder="Rezervasyon no, misafir, acente, uçuş…" value={q} aria-label="Rezervasyon ara"
        onInput={(e) => { setQ(e.currentTarget.value); setOpen(true); }} onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === 'Enter') { if (results[0]) go(results[0]); else { app.listQuery = q; navigate('rezervasyonlar'); setOpen(false); } } }} />
      <kbd class="search-shortcut">⌘ K</kbd>
      {open && results.length ? (
        <div class="gsearch-drop">
          {results.map((r) => (
            <button key={r.id} class="gsearch-item" onClick={() => go(r)}>
              <span class="resno">{r.no}</span>
              <span class="gs-main">{guestOf(r)}<span class="muted small"> · {fmtDate(firstDate(r))}</span></span>
              <ChannelPill channel={r.channel} />
              <StatusPill status={resStatus(r)} draft={r.draft} />
            </button>
          ))}
          <button class="gsearch-all" onClick={() => { app.listQuery = q; navigate('rezervasyonlar'); setOpen(false); }}>Tüm sonuçları listede göster</button>
        </div>
      ) : null}
      {open && dq.trim().length >= 2 && !results.length ? <div class="gsearch-drop search-empty"><Icon name="search" /><strong>Sonuç bulunamadı</strong><span>Farklı bir misafir adı veya rezervasyon numarası deneyin.</span></div> : null}
    </div>
  );
}

export function Shell({ route, children }) {
  const user = app.user;
  const [open, setOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  useEffect(() => setOpen(false), [route]);
  const base = PREFIX[route.split(':')[0]] || route;
  const due = myDueNotifications(user).length;
  const unread = app.store.filter('notifications', (n) => n.kind === 'system' && n.toUserId === user.id && !n.read).length;
  const st = app.store.settings();
  const brand = st.company.brand || 'FTS Travel';
  const currentPage = NAV.flatMap(([, items]) => items).find(([key]) => key === base)?.[1] || 'Çalışma alanı';
  const modeBanner = app.server ? (app.live === false ? 'Canlı bağlantı koptu; yeniden bağlanılıyor. Bu sırada yapılan kayıtlar sunucuya iletilir, ekran bağlantı gelince güncellenir.' : null) : app.store.kind !== 'db' ? (app.inArtifact
    ? 'Paylaşılan veritabanına bağlanılamadı (oturum kapalı olabilir). Veriler şimdilik yalnızca bu tarayıcıda tutuluyor.'
    : 'Yerel önizleme: veriler yalnızca bu tarayıcıda tutuluyor.') : app.canWrite === false ? 'Bu sayfada yalnızca görüntüleme yetkiniz var; kayıt yapılamaz. Sayfa sahibinden Katkıda bulunan (Contributor) erişimi isteyin.' : null;
  return (
    <div class={cx('shell', open && 'nav-open', compact && 'nav-compact')}>
      <a href="#main" class="skip-link" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>İçeriğe geç</a>
      <aside class="side" aria-label="Ana menü">
        <div class="side-brand">
          {st.company.logo ? <img src={st.company.logo} alt="" class="side-logo" /> : <div class="mono-badge sm">{brand.split(/\s+/)[0].slice(0, 4).toUpperCase()}</div>}
          <div><div class="side-brand-name">{brand}<span class="brand-label">BUSINESS</span></div><div class="side-brand-sub">Travel Management</div></div>
        </div>
        <div class="workspace-label"><span class="workspace-icon"><Icon name="building" size={16} /></span><span><strong>FTS çalışma alanı</strong><small>Merkez ofis</small></span><Icon name="chevronDown" size={14} /></div>
        <nav class="side-nav">
          {NAV.map(([g, items]) => {
            const vis = items.filter(([k]) => canScreen(user, k));
            if (!vis.length) return null;
            return (
              <div class="nav-group" key={g}>
                <div class="nav-label">{g}</div>
                {vis.map(([k, label, ic]) => (
                  <a key={k} href={'#' + k} title={label} class={cx('nav-item', base === k && 'is-on')} aria-current={base === k ? 'page' : undefined}>
                    <Icon name={ic} /><span>{label}</span>
                    {k === 'bildirimler' && due + unread > 0 ? <span class="nav-badge">{due + unread}</span> : null}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        <div class="side-status"><span class={cx('status-dot', app.live === false && 'offline')} /><span>{app.live === false ? 'Yeniden bağlanılıyor' : 'Çalışma alanı bağlı'}</span></div>
        <div class="side-foot">
          <a href="#hesabim" class="me-card">
            <span class="avatar">{initials(user.fullName)}</span>
            <span><strong>{user.fullName}</strong><span class="muted small block">{ROLES[user.role]}</span></span>
          </a>
          <button class="icon-btn" onClick={logout} title="Çıkış yap" aria-label="Çıkış yap"><Icon name="logout" /></button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="icon-btn menu-btn" onClick={() => window.matchMedia('(max-width: 1024px)').matches ? setOpen(!open) : setCompact(!compact)} aria-label="Menüyü aç" aria-expanded={open || !compact}><Icon name="menu" /></button>
          <div class="top-breadcrumb"><span>Çalışma alanı</span><Icon name="chevronRight" size={13} /><strong>{currentPage}</strong></div>
          <GlobalSearch />
          <div class="top-actions">
            <ThemeToggle />
            {canScreen(user, 'yeni-rezervasyon') ? <Btn icon="plus" size="sm" onClick={() => navigate('yeni-rezervasyon')} className="hide-xs">Yeni rezervasyon</Btn> : null}
            <a href="#bildirimler" class="icon-btn bell" title="Bildirimler" aria-label={`Bildirimler: ${due} gönderilecek`}>
              <Icon name="bell" />{due + unread > 0 ? <span class="bell-dot">{due + unread}</span> : null}
            </a>
            <a href="#hesabim" class="avatar top-avatar" title={user.fullName}>{initials(user.fullName)}</a>
          </div>
        </header>
        {modeBanner ? <div class="mode-banner"><Icon name="info" size={16} />{modeBanner}</div> : null}
        <main class="content" id="main" tabIndex={-1}><div key={route} class="page-enter">{children}</div></main>
      </div>
      <div class="scrim" onClick={() => setOpen(false)} />
    </div>
  );
}

export function Forbidden() {
  return (
    <div class="empty big">
      <Icon name="lock" size={30} />
      <strong>Bu ekrana erişim yetkiniz yok</strong>
      <p class="muted">Yetkiler yönetici tarafından tanımlanır. Gerekirse yöneticinizden bu ekranı açmasını isteyin.</p>
      <Btn variant="secondary" onClick={() => navigate('panel')}>Panele dön</Btn>
    </div>
  );
}
