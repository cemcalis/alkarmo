import { useState, useEffect } from 'preact/hooks';
import { app, navigate, saveFile, copyText, canDownload } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Table, Card, Pill, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, KV, confirmDialog, Segmented, DateInput } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { nameOf } from '../ui/data.js';
import { ROLES, PERM_DEFS, roleTemplate, LOCKED, isAdmin } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { RATE_TYPES } from '../engine/fx.js';
import { auditDoc, ACTION_LABEL } from '../engine/audit.js';
import { Store, MemoryBackend, COLLECTIONS } from '../store.js';
import { fmtDate, fmtDateTime, fmtPhone, todayISO, uid, matches, hashId } from '../util.js';
import { AuditList } from './resdetail.jsx';
import { ServerBackups, ServerStatus, SessionsCard, ServerAccountSecurity, useServerAudit } from '../client/admin-server.jsx';

export function panelBase() {
  if (app.server) return ((app.caps && app.caps.publicUrl) || location.origin) + '/';
  const s = app.store.settings().panelUrl;
  return s || globalThis.__FTS_PANEL_URL__ || (location.origin + location.pathname);
}
// Sunucu sürümünde kısa bağlantı: https://alanadi/p/<kod> (sunucu #p-<kod> adresine yönlendirir)
export const staffLink = (u) => (app.server ? `${panelBase()}p/${u.linkId}` : `${panelBase()}#p-${u.linkId}`);
const genPass = () => { const a = 'abcdefghjkmnpqrstuvwxyz'; const b = '23456789'; let s = ''; for (let i = 0; i < 6; i++) s += a[Math.floor(Math.random() * a.length)]; s = s[0].toUpperCase() + s.slice(1); for (let i = 0; i < 3; i++) s += b[Math.floor(Math.random() * b.length)]; return s; };

function CredentialsCard({ user, password }) {
  const link = staffLink(user);
  const text = `${app.store.settings().company.brand} CRM giriş bilgileriniz\nBağlantı: ${link}\nKullanıcı adı: ${user.username}${password ? `\nŞifre: ${password}` : ''}\nŞifrenizi kimseyle paylaşmayın.`;
  return (
    <div class="stack-sm">
      <Notice tone="ok" title="Personel giriş bağlantısı">Bağlantı yönetici panelini açmaz; bağlantıyı bilen kişi kullanıcı adı ve şifre olmadan kayıtlara erişemez. Şifre bağlantının içine yazılmaz.</Notice>
      <div class="codebox">{link}</div>
      <KV cols={2} items={[['Kullanıcı adı', user.username], ['Şifre', password || '(değişmedi)']]} />
      <div class="row">
        <Btn variant="secondary" icon="copy" onClick={() => copyText(text, toast)}>Bilgileri kopyala</Btn>
        {user.whatsapp ? <Btn variant="wa" icon="whatsapp" href={`https://wa.me/${user.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`${app.store.settings().company.brand} CRM giriş bağlantınız: ${link}\nKullanıcı adı: ${user.username}`)}`}>Bağlantıyı WhatsApp ile gönder</Btn> : null}
      </div>
      <p class="tiny muted">WhatsApp mesajına şifre eklenmez; şifreyi ayrı bir kanaldan iletin.</p>
    </div>
  );
}

function UserModal({ close, user }) {
  const store = app.store;
  const me = app.user;
  const isNew = !user;
  const [f, setF] = useState(() => user ? { fullName: user.fullName, username: user.username, role: user.role, perms: { ...roleTemplate(user.role), ...(user.perms || {}) }, whatsapp: user.whatsapp } : { fullName: '', username: '', password: genPass(), role: 'sales', perms: roleTemplate('sales'), whatsapp: '+90 ' });
  const [done, setDone] = useState(null);
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const setRole = (r) => setF({ ...f, role: r, perms: roleTemplate(r) });
  const save = () => run(async () => {
    if (isNew) { const u = await ops.createUser(store, me, f); setDone({ user: u, password: f.password }); toast('Personel hesabı oluşturuldu.'); }
    else { await ops.updateUser(store, me, user.id, { fullName: f.fullName, whatsapp: f.whatsapp, role: f.role, perms: f.perms }); toast('Kullanıcı güncellendi.'); close(); }
  });
  if (done) return <ModalFrame title={`${done.user.fullName} hesabı hazır`} onClose={close} footer={<Btn onClick={close}>Tamam</Btn>}><CredentialsCard user={done.user} password={done.password} /></ModalFrame>;
  const groups = [...new Set(PERM_DEFS.map((p) => p[0]))];
  return (
    <ModalFrame title={isNew ? 'Yeni personel hesabı' : user.fullName} sub="Önce görebileceği alanları ve yapabileceği işlemleri belirleyin; kullanıcı adı ve şifreyi siz tanımlarsınız." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>{isNew ? 'Hesabı oluştur' : 'Kaydet'}</Btn></>}>
      <div class="form-grid">
        <Field label="Ad soyad" required><Input value={f.fullName} onInput={set('fullName')} /></Field>
        <Field label="Kullanıcı adı" required hint="E-posta ile giriş yok"><Input value={f.username} onInput={set('username')} readOnly={!isNew} /></Field>
        {isNew ? <Field label="Şifre" required hint="Personel ilk girişte bu şifreyi kullanır"><div class="row"><Input value={f.password} onInput={set('password')} /><Btn size="sm" variant="ghost" onClick={() => set('password')(genPass())}>Üret</Btn></div></Field> : null}
        <Field label="WhatsApp (ülke koduyla)" required hint="Bildirim ve hatırlatmalar bu numaraya gider"><Input value={f.whatsapp} onInput={set('whatsapp')} inputMode="tel" /></Field>
        <Field label="Rol şablonu" hint="Şablon seçince yetkiler sıfırlanır; sonra tek tek düzenleyin"><Select value={f.role} onChange={setRole} options={Object.entries(ROLES)} /></Field>
      </div>
      {f.role === 'admin' ? <Notice>Yönetici tüm kayıtlara, alış ve satış fiyatlarına, mali hesaplara, raporlara ve yetki ayarlarına erişir.</Notice> : (
        <div class="stack-sm">
          {groups.map((g) => (
            <fieldset key={g} class="price-box">
              <strong class="small">{g}</strong>
              {PERM_DEFS.filter((p) => p[0] === g).map(([, k, label]) => {
                const locked = LOCKED[f.role] && k in LOCKED[f.role];
                return <Check key={k} checked={locked ? LOCKED[f.role][k] : !!f.perms[k]} disabled={locked} onChange={(v) => setF({ ...f, perms: { ...f.perms, [k]: v } })} label={label} hint={locked ? 'Satış personeli tur alış fiyatını göremez (talep dosyası 1. bölüm)' : null} />;
              })}
            </fieldset>
          ))}
          <p class="small muted">Gizlenen bilgiler yalnızca ekrandan değil, personelin erişebildiği rapor, Excel ve PDF çıktılarından da gizlenir.</p>
        </div>
      )}
    </ModalFrame>
  );
}

function UserActions({ close, user }) {
  const store = app.store;
  const me = app.user;
  const u = store.get('users', user.id);
  const [pw, setPw] = useState(genPass());
  const [to, setTo] = useState(null);
  const [shown, setShown] = useState(null);
  const [busy, run] = useBusy();
  const open = ops.openReservationsOf(store, u.id);
  const others = store.filter('users', (x) => x.active !== false && x.id !== u.id);
  return (
    <ModalFrame title={`${u.fullName} · hesap ve bağlantı`} sub={`${ROLES[u.role]} · ${u.active === false ? 'Hesap kapalı' : 'Hesap açık'}`} onClose={close} footer={<Btn onClick={close}>Kapat</Btn>}>
      {u.role !== 'admin' ? (
        <Card title="Giriş bağlantısı" sub={u.linkActive === false ? 'Devre dışı' : 'Etkin'}>
          {shown ? <CredentialsCard user={store.get('users', u.id)} password={shown} /> : <div class="codebox">{staffLink(u)}</div>}
          <div class="row" style={{ marginTop: '10px' }}>
            <Btn size="sm" variant="secondary" icon="copy" onClick={() => copyText(staffLink(store.get('users', u.id)), toast)}>Kopyala</Btn>
            <Btn size="sm" variant="secondary" icon="refresh" busy={busy} onClick={() => run(async () => { await ops.setLink(store, me, u.id, 'regenerate'); toast('Yeni bağlantı üretildi; eski bağlantı artık çalışmaz.'); })}>Yenile</Btn>
            {u.linkActive === false ? <Btn size="sm" busy={busy} onClick={() => run(async () => { await ops.setLink(store, me, u.id, 'enable'); toast('Bağlantı açıldı.'); })}>Bağlantıyı aç</Btn> : <Btn size="sm" variant="ghost" busy={busy} onClick={() => run(async () => { await ops.setLink(store, me, u.id, 'disable'); toast('Bağlantı devre dışı.'); })}>Bağlantıyı kapat</Btn>}
            {app.server ? null : <a class="btn btn-ghost btn-sm" href={'#p-' + u.linkId} onClick={close}>Bu tarayıcıda dene</a>}
          </div>
        </Card>
      ) : null}
      <Card title="Şifre sıfırla">
        <div class="row"><Input value={pw} onInput={setPw} /><Btn size="sm" variant="ghost" onClick={() => setPw(genPass())}>Üret</Btn><Btn size="sm" busy={busy} onClick={() => run(async () => { await ops.resetPassword(store, me, u.id, pw); setShown(pw); toast('Şifre sıfırlandı.'); })}>Sıfırla</Btn></div>
      </Card>
      {u.id !== me.id ? (
        <Card title={u.active === false ? 'Hesabı yeniden aç' : 'Hesabı kapat'} sub="Kapatılan kullanıcı giremez; oluşturduğu müşteri ve rezervasyonlar silinmez">
          {u.active === false ? <Btn busy={busy} onClick={() => run(async () => { await ops.setUserActive(store, me, u.id, true); toast('Hesap açıldı.'); })}>Hesabı aç</Btn> : (
            <div class="stack-sm">
              <p class="small">Açık rezervasyon: <b>{open.length}</b>{open.length ? ` (${open.slice(0, 6).map((r) => r.no).join(', ')}${open.length > 6 ? '…' : ''})` : ''}</p>
              {open.length ? <Field label="Açık rezervasyonları devret" hint="Kaydı ilk oluşturan ve satış performansı değişmez; sonraki hatırlatmalar yeni sorumluya gider"><Select value={to} onChange={setTo} placeholder="Devretmeden kapat" options={others.map((x) => [x.id, x.fullName])} /></Field> : null}
              <Btn variant="danger" busy={busy} onClick={() => run(async () => { const ok = await confirmDialog({ title: `${u.fullName} hesabı kapatılsın mı?`, message: to ? `${open.length} açık rezervasyon ${nameOf('user', to)} kullanıcısına devredilecek.` : 'Açık rezervasyonlar bu kullanıcıda kalır; hatırlatmalar gönderilmez.', danger: true, confirmLabel: 'Hesabı kapat' }); if (!ok) return; await ops.setUserActive(store, me, u.id, false, { transferTo: to }); toast('Hesap kapatıldı.'); })}>Hesabı kapat</Btn>
            </div>
          )}
        </Card>
      ) : null}
      {app.server ? <SessionsCard userId={u.id} /> : null}
      {u.active !== false && open.length ? (
        <Card title="Açık rezervasyonları devret" sub="Hesabı kapatmadan">
          <div class="row"><Select value={to} onChange={setTo} placeholder="Personel seçin" options={others.map((x) => [x.id, x.fullName])} /><Btn size="sm" busy={busy} disabled={!to} onClick={() => run(async () => { const m = await ops.transferReservations(store, me, { fromUserId: u.id, toUserId: to, resIds: open.map((r) => r.id) }); toast(`${m.length} rezervasyon devredildi.`); })}>Devret</Btn></div>
        </Card>
      ) : null}
    </ModalFrame>
  );
}

export function Users() {
  const store = app.store;
  const rows = store.all('users').sort((a, b) => (a.active === b.active ? (a.role === b.role ? a.fullName.localeCompare(b.fullName, 'tr') : a.role === 'admin' ? -1 : 1) : a.active === false ? 1 : -1));
  return (
    <div class="stack">
      <PageHead title="Kullanıcılar ve yetkiler" sub="Personel hesabını yönetici oluşturur; personel kendi kendine hesap açamaz ve e-postayla giriş yapmaz." actions={<Btn icon="plus" onClick={() => openModal((close) => <UserModal close={close} />, { size: 'lg', sticky: true })}>Yeni personel</Btn>} />
      <Notice title="Yönetici paneli bağlantısı">{panelBase()}{app.server ? 'yonetici' : '#yonetici'} · personel bu adresten giriş yapamaz; her personelin ayrı bağlantısı vardır.</Notice>
      <Table rows={rows} onRow={(u) => openModal((close) => <UserModal close={close} user={u} />, { size: 'lg' })} columns={[
        { key: 'n', label: 'Ad soyad', render: (u) => <span><strong>{u.fullName}</strong><span class="muted small block">{u.username}</span></span> },
        { key: 'r', label: 'Rol', render: (u) => <Pill tone={u.role === 'admin' ? 'accent' : 'muted'}>{ROLES[u.role]}</Pill> },
        { key: 'w', label: 'WhatsApp', render: (u) => fmtPhone(u.whatsapp) },
        { key: 's', label: 'Hesap', render: (u) => (u.active === false ? <Pill tone="bad">Kapalı</Pill> : <Pill tone="ok">Açık</Pill>) },
        { key: 'l', label: 'Bağlantı', render: (u) => (u.role === 'admin' ? <span class="muted small">Yönetici paneli</span> : u.linkActive === false ? <Pill tone="warn">Kapalı</Pill> : <Pill tone="ok">Etkin</Pill>) },
        { key: 't', label: 'Son giriş', render: (u) => <span class="small">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '—'}</span> },
        { key: 'a', label: '', render: (u) => <Btn size="sm" variant="secondary" icon="key" onClick={() => openModal((close) => <UserActions close={close} user={u} />, { size: 'lg' })}>Hesap ve bağlantı</Btn> },
      ]} />
    </div>
  );
}

function useDebouncedValue(v, ms) {
  const [x, setX] = useState(v);
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v]);
  return x;
}
export function AuditPage() {
  const store = app.store;
  const [q, setQ] = useState('');
  const [user, setUser] = useState(null);
  const [entity, setEntity] = useState(null);
  const [from, setFrom] = useState(null);
  const dq = useDebouncedValue(q, 300);
  const remote = useServerAudit({ q: dq, userId: user, entity, from, limit: 300 });
  const local = store.all('audit').filter((a) => (!user || a.userId === user) && (!entity || a.entity === entity) && (!from || a.ts.slice(0, 10) >= from) && (!q || matches([a.userName, a.entityNo, a.note, ACTION_LABEL[a.action], ...(a.changes || []).map((c) => `${c.label} ${c.old} ${c.new}`)].join(' '), q)));
  const merged = new Map([...(remote || []), ...local].map((a) => [a.id, a]));
  const rows = [...merged.values()].sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 300);
  const ENT = { reservation: 'Rezervasyon', payment: 'Mali hareket', user: 'Kullanıcı', agency: 'Acente', customer: 'Müşteri', supplier: 'Tedarikçi', concierge: 'Konsiyerj', tariff: 'Tarife', tour: 'Tur', document: 'Belge', settings: 'Ayarlar', fx: 'Kur', expense: 'Gider', transfer: 'Virman', export: 'Dışa aktarma' };
  return (
    <div class="stack">
      <PageHead title="İşlem geçmişi" sub="Fiyat, tarih, acente, sorumlu, tahsilat ve iptal değişikliklerinde işlemi yapan kişi, zaman, önceki ve yeni değer saklanır." />
      <div class="card"><div class="card-body"><div class="form-grid">
        <Field label="Ara"><input class="inp" type="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Rezervasyon no, alan, değer" /></Field>
        <Field label="Kullanıcı"><Select value={user} onChange={setUser} placeholder="Tümü" options={store.all('users').map((u) => [u.id, u.fullName])} /></Field>
        <Field label="Kayıt türü"><Select value={entity} onChange={setEntity} placeholder="Tümü" options={Object.entries(ENT)} /></Field>
        <Field label="Başlangıç"><DateInput value={from} onChange={setFrom} /></Field>
      </div></div></div>
      <AuditList entries={rows} />
    </div>
  );
}

async function resizeLogo(file) {
  const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Görsel okunamadı.')); i.src = url; });
  const s = Math.min(1, 520 / img.width, 180 / img.height);
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

export function SettingsPage() {
  const store = app.store;
  const u = app.user;
  const st = store.settings();
  const [co, setCo] = useState({ ...st.company });
  const [fx, setFx] = useState({ ...st.fx });
  const [rem, setRem] = useState({ ...st.reminders });
  const [docs, setDocs] = useState({ ...st.docs });
  const [fin, setFin] = useState({ ...st.finance });
  const [panelUrl, setPanelUrl] = useState(st.panelUrl || '');
  const [busy, run] = useBusy();
  const [restoreInfo, setRestoreInfo] = useState(null);
  const [testRes, setTestRes] = useState(null);
  const save = (patch, note) => run(async () => { await ops.saveSettings(store, u, patch, note); toast('Ayarlar kaydedildi.'); });
  const onLogo = async (e) => { const f = e.currentTarget.files && e.currentTarget.files[0]; if (!f) return; try { setCo({ ...co, logo: await resizeLogo(f) }); } catch (ex) { toast(ex.message, 'bad'); } };
  const exportAll = () => run(async () => {
    const dump = store.exportAll();
    const ok = await saveFile(`fts-crm-yedek-${todayISO()}.json`, new Blob([JSON.stringify(dump)], { type: 'application/json' }), toast);
    if (ok) await store.put('audit', auditDoc(u, 'export', 'backup', 'Tam yedek', 'export', [], `${COLLECTIONS.reduce((a, c) => a + dump.data[c].length, 0)} kayıt`));
  });
  const onRestoreFile = async (e) => {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!f) return;
    try { const dump = JSON.parse(await f.text()); if (dump.app !== 'fts-travel-crm') throw new Error('Dosya FTS Travel CRM yedeği değil.'); setRestoreInfo({ dump, name: f.name }); } catch (ex) { toast(ex.message || 'Dosya okunamadı.', 'bad'); }
  };
  const doRestore = () => run(async () => {
    const ok = await confirmDialog({ title: 'Yedekten geri yükle', message: `Mevcut veriler "${restoreInfo.name}" yedeğindeki verilerle değiştirilecek. Bu işlem geri alınamaz; önce güncel verilerin yedeğini alın.`, danger: true, confirmLabel: 'Geri yükle', requireText: 'GERİ YÜKLE' });
    if (!ok) return;
    await store.importAll(restoreInfo.dump);
    await store.put('audit', auditDoc(u, 'settings', 'restore', null, 'restore', [], restoreInfo.name));
    setRestoreInfo(null);
    toast('Yedek geri yüklendi.');
  });
  const restoreTest = () => run(async () => {
    const t0 = performance.now();
    const dump = JSON.parse(JSON.stringify(store.exportAll()));
    const fresh = new Store(new MemoryBackend());
    await fresh.init();
    await fresh.importAll(dump);
    const a = store.checksum(), b = fresh.checksum();
    setTestRes({ ok: a === b, a, b, n: COLLECTIONS.reduce((s, c) => s + dump.data[c].length, 0), ms: Math.round(performance.now() - t0) });
  });
  const wipe = () => run(async () => {
    const ok = await confirmDialog({ title: 'Tüm verileri sil', message: 'Bu paneldeki tüm kayıtlar (kullanıcılar dahil) silinir ve kurulum ekranı açılır. Önce yedek alın.', danger: true, confirmLabel: 'Tümünü sil', requireText: 'SİL' });
    if (!ok) return;
    const all = [];
    for (const c of COLLECTIONS) for (const d of store.all(c)) all.push(store.remove(c, d.id));
    await Promise.all(all);
    location.hash = 'panel';
    location.reload();
  });
  const pending = [
    ['TCMB kur türü ve kur alma zamanı', `${RATE_TYPES[fx.rateType]} · bir gün önceki kur (dosyada kararlaştırıldı)`],
    ['Kısmi tahsilatta acente payının ödeme zamanı', fin.agencyShareMode === 'proportional' ? 'Tahsilat oranında işlenir' : 'Müşteri tahsilatı tamamlanınca bir kez işlenir'],
    ['B2B invoice muhatabı ve tutar kuralı', fin.b2bInvoiceRule === 'agency' ? 'Her zaman acente (acente satış fiyatı)' : fin.b2bInvoiceRule === 'customer' ? 'Her zaman müşteri (müşteriden alınacak)' : 'Her belgede seçilir'],
    ['Vergi ve indirim alanları', fin.vatMode === 'none' ? 'Kapalı (netleşecek)' : `KDV %${fin.vatRate} ${fin.vatMode === 'inclusive' ? 'dahil' : 'hariç'}; indirim belge toplamından`],
    ['Hizmet hatırlatma saati', `${rem.time} (Türkiye saati), ${(rem.offsets || []).join(' ve ')} gün önce`],
    ['Bir günden az kala açılan rezervasyon', rem.lastMinute === 'immediate' ? 'Anında bildirim' : 'Bildirim yok'],
    ['Personelin mali işlem yetkileri', 'Kullanıcılar ve yetkiler ekranında kişi bazında'],
    ['Komisyon modülü', 'Ayrı seçenek; ilk sürümde yok'],
  ];
  return (
    <div class="stack">
      <PageHead title="Ayarlar" sub="Şirket bilgileri, kur, hatırlatma, belge ve finans kuralları, yedekleme" />
      <Card title="Uygulamadan önce birlikte netleştirilecek ayarlar" sub="Talep dosyası 11. bölüm · güncel seçimler">
        <KV cols={2} items={pending} />
      </Card>
      <Card title="Şirket bilgileri" sub="Voucher ve invoice üzerinde görünür" actions={<Btn size="sm" busy={busy} onClick={() => save({ company: co }, 'Şirket bilgileri')}>Kaydet</Btn>}>
        <div class="form-grid">
          <Field label="Marka adı"><Input value={co.brand} onInput={(v) => setCo({ ...co, brand: v })} /></Field>
          <Field label="Şirket unvanı"><Input value={co.legalName} onInput={(v) => setCo({ ...co, legalName: v })} /></Field>
          <Field label="Adres" className="wide"><Input value={co.address} onInput={(v) => setCo({ ...co, address: v })} /></Field>
          <Field label="Telefon"><Input value={co.phone} onInput={(v) => setCo({ ...co, phone: v })} /></Field>
          <Field label="WhatsApp"><Input value={co.whatsapp} onInput={(v) => setCo({ ...co, whatsapp: v })} /></Field>
          <Field label="E-posta"><Input value={co.email} onInput={(v) => setCo({ ...co, email: v })} /></Field>
          <Field label="Web sitesi"><Input value={co.website} onInput={(v) => setCo({ ...co, website: v })} /></Field>
          <Field label="Vergi dairesi"><Input value={co.taxOffice} onInput={(v) => setCo({ ...co, taxOffice: v })} /></Field>
          <Field label="Vergi no"><Input value={co.taxNo} onInput={(v) => setCo({ ...co, taxNo: v })} /></Field>
          <Field label="Voucher alt notu" className="wide"><Input value={co.voucherNote} onInput={(v) => setCo({ ...co, voucherNote: v })} /></Field>
          <div class="field wide"><label>Logo</label><div class="row">{co.logo ? <img src={co.logo} alt="Logo" style={{ maxHeight: '48px', background: '#fff', padding: '4px', borderRadius: '6px', border: '1px solid var(--line)' }} /> : <span class="muted small">Logo yüklenmedi; belgelerde marka adı kısaltması kullanılır.</span>}<label class="btn btn-secondary btn-sm" style={{ position: 'relative' }}>Logo seç<input type="file" accept="image/*" onChange={onLogo} style={{ position: 'absolute', inset: 0, opacity: 0 }} /></label>{co.logo ? <Btn size="sm" variant="ghost" onClick={() => setCo({ ...co, logo: null })}>Kaldır</Btn> : null}</div></div>
        </div>
      </Card>
      <div class="split">
        <Card title="Kur" actions={<Btn size="sm" busy={busy} onClick={() => save({ fx }, 'Kur ayarı')}>Kaydet</Btn>}>
          <Field label="Kullanılacak kur türü"><Select value={fx.rateType} onChange={(v) => setFx({ ...fx, rateType: v })} options={Object.entries(RATE_TYPES)} /></Field>
          <p class="small muted" style={{ marginTop: '8px' }}>Kur alma zamanı: işlem tarihinden bir gün önce yayımlanan TCMB kuru; tatil veya yayımlanmamış günde son yayımlanan kur. Ayar değişikliği kayıtlı işlemlerin kurunu değiştirmez.</p>
        </Card>
        <Card title="Hatırlatmalar" actions={<Btn size="sm" busy={busy} onClick={() => save({ reminders: rem }, 'Hatırlatma ayarı')}>Kaydet</Btn>}>
          <div class="form-grid">
            <Field label="Gönderim saati (Türkiye)"><Input type="time" value={rem.time} onInput={(v) => setRem({ ...rem, time: v })} /></Field>
            <div class="field"><label>Kaç gün önce</label><div class="row">{[3, 2, 1].map((d) => <Check key={d} checked={(rem.offsets || []).includes(d)} onChange={(v) => setRem({ ...rem, offsets: (v ? [...(rem.offsets || []), d] : (rem.offsets || []).filter((x) => x !== d)).sort((a, b) => b - a) })} label={`${d} gün`} />)}</div></div>
            <Field label="Hizmete 1 günden az kala açılan kayıt" className="wide"><Select value={rem.lastMinute} onChange={(v) => setRem({ ...rem, lastMinute: v })} options={[['immediate', 'Sorumluya anında bildirim'], ['none', 'Bildirim yok']]} /></Field>
          </div>
          <Check checked={rem.changeAlerts !== false} onChange={(v) => setRem({ ...rem, changeAlerts: v })} label="Başka biri kaydı değiştirince sorumlu personele bildirim" hint="Tarih, saat, şoför, durum, iptal ve tahsilat değişiklikleri; maliyet bilgisi yazılmaz" />
          <p class="small muted">Ayar değişikliği sonraki kayıt ve güncellemelerde uygulanır.</p>
        </Card>
      </div>
      <div class="split">
        <Card title="Belgeler" actions={<Btn size="sm" busy={busy} onClick={() => save({ docs }, 'Belge ayarı')}>Kaydet</Btn>}>
          <div class="form-grid">
            <Field label="Varsayılan dil"><Select value={docs.defaultLang} onChange={(v) => setDocs({ ...docs, defaultLang: v })} options={[['tr', 'Türkçe'], ['en', 'İngilizce'], ['ar', 'Arapça']]} /></Field>
            <Field label="Satış fiyatı"><Select value={docs.showPriceDefault ? 'yes' : 'no'} onChange={(v) => setDocs({ ...docs, showPriceDefault: v === 'yes' })} options={[['no', 'Varsayılan gizli'], ['yes', 'Varsayılan göster']]} /></Field>
          </div>
          <Check checked={docs.arabic} onChange={(v) => setDocs({ ...docs, arabic: v })} label="Arapça şablon (ayrı seçenek)" />
        </Card>
        <Card title="Finans kuralları" actions={<Btn size="sm" busy={busy} onClick={() => save({ finance: fin }, 'Finans ayarı')}>Kaydet</Btn>}>
          <div class="form-grid">
            <Field label="Kısmi tahsilatta acente payı" className="wide"><Select value={fin.agencyShareMode} onChange={(v) => setFin({ ...fin, agencyShareMode: v })} options={[['full', 'Müşteri tahsilatı tamamlanınca bir kez (dosyadaki kural)'], ['proportional', 'Tahsilat oranında']]} /></Field>
            <Field label="B2B invoice muhatabı" className="wide"><Select value={fin.b2bInvoiceRule} onChange={(v) => setFin({ ...fin, b2bInvoiceRule: v })} options={[['choose', 'Her belgede seçilsin'], ['agency', 'Acente'], ['customer', 'Müşteri']]} /></Field>
            <Field label="KDV"><Select value={fin.vatMode} onChange={(v) => setFin({ ...fin, vatMode: v })} options={[['none', 'Kapalı'], ['exclusive', 'Hariç'], ['inclusive', 'Dahil']]} /></Field>
            <Field label="Varsayılan KDV %"><NumInput value={fin.vatRate} onChange={(v) => setFin({ ...fin, vatRate: v || 0 })} /></Field>
          </div>
        </Card>
      </div>
      {app.server ? <ServerStatus /> : null}
      {app.server ? (
        <Card title="Panel adresi" sub="WhatsApp mesajlarındaki ve personel bağlantılarındaki adres">
          <KV cols={1} items={[['Adres', (app.caps && app.caps.publicUrl) || location.origin], ['Yönetici girişi', panelBase() + 'yonetici'], ['Nereden değişir', 'Sunucudaki PUBLIC_URL ortam değişkeni (alan adı değiştiğinde güncelleyin)']]} />
        </Card>
      ) : (
      <Card title="Panel adresi" sub="WhatsApp mesajlarındaki ve personel bağlantılarındaki adres" actions={<Btn size="sm" busy={busy} onClick={() => save({ panelUrl: panelUrl.trim() }, 'Panel adresi')}>Kaydet</Btn>}>
        <Field label="Adres" hint={`Boşsa: ${globalThis.__FTS_PANEL_URL__ || 'bu sayfanın adresi'}`}><Input value={panelUrl} onInput={setPanelUrl} placeholder="https://…" /></Field>
      </Card>
      )}
      {app.server ? <ServerBackups /> : null}
      {app.server ? null : <Card title="Yedekleme ve geri yükleme" sub="Tüm veriler dışarı alınabilir; devreye almadan önce geri yükleme test edilir">
        <div class="stack">
          <div class="row">
            <Btn icon="download" busy={busy} disabled={!canDownload()} onClick={exportAll}>Tüm verileri dışa aktar (JSON)</Btn>
            <label class="btn btn-secondary" style={{ position: 'relative' }}><Icon name="upload" /><span>Yedek dosyası seç</span><input type="file" accept=".json,application/json" onChange={onRestoreFile} style={{ position: 'absolute', inset: 0, opacity: 0 }} /></label>
            <Btn variant="secondary" icon="test" busy={busy} onClick={restoreTest}>Geri yükleme testini çalıştır</Btn>
          </div>
          {testRes ? <Notice tone={testRes.ok ? 'ok' : 'bad'} title={testRes.ok ? 'Geri yükleme testi başarılı' : 'Geri yükleme testi başarısız'}>{testRes.n} kayıt dışa aktarıldı ve ayrı, boş bir depoya geri yüklendi ({testRes.ms} ms). Bütünlük özeti: {testRes.a} {testRes.ok ? '=' : '≠'} {testRes.b}. Gerçek verilere dokunulmadı.</Notice> : null}
          {restoreInfo ? (
            <Notice tone="warn" title={`Seçilen yedek: ${restoreInfo.name}`} action={<Btn variant="danger" busy={busy} onClick={doRestore}>Geri yükle</Btn>}>
              Oluşturma: {fmtDateTime(restoreInfo.dump.exportedAt)} · {COLLECTIONS.map((c) => `${c}: ${(restoreInfo.dump.data[c] || []).length}`).filter((x) => !x.endsWith(': 0')).join(' · ')}
            </Notice>
          ) : null}
          <p class="small muted">Canlı kurulumda otomatik yedekleme sunucu tarafında günlük çalışır. Bu panelde yedek, tek tıkla tam JSON dışa aktarımı ve geri yükleme ile alınır.</p>
        </div>
      </Card>}
      {app.server ? null : (
      <Card title="Tehlikeli işlemler">
        <Btn variant="danger" icon="ban" busy={busy} onClick={wipe}>Tüm verileri sil ve kurulumu yeniden başlat</Btn>
      </Card>
      )}
    </div>
  );
}

function loadQrLib() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return new Promise((res) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
    s.onload = () => res(window.qrcode || null);
    s.onerror = () => res(null);
    document.head.appendChild(s);
    setTimeout(() => res(window.qrcode || null), 6000);
  });
}

export function MyAccount() {
  const store = app.store;
  const u = store.get('users', app.user.id);
  const [pw, setPw] = useState({ cur: '', next: '', next2: '' });
  const [busy, run] = useBusy();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(null);
  const [qr, setQr] = useState(null);
  const brand = store.settings().company.brand;
  useEffect(() => {
    if (!setup) return;
    const uri = `otpauth://totp/${encodeURIComponent(brand + ' CRM')}:${encodeURIComponent(u.username)}?secret=${setup}&issuer=${encodeURIComponent(brand + ' CRM')}&digits=6&period=30`;
    loadQrLib().then((q) => { if (!q) return; try { const x = q(0, 'M'); x.addData(uri); x.make(); setQr(x.createDataURL(5, 2)); } catch {} });
  }, [setup]);
  const changePw = () => run(async () => {
    if (!(await ops.verifyPass(pw.cur, u.pass))) throw new Error('Mevcut şifre hatalı.');
    if (pw.next !== pw.next2) throw new Error('Yeni şifreler aynı değil.');
    await ops.resetPassword(store, u, u.id, pw.next);
    setPw({ cur: '', next: '', next2: '' });
    toast('Şifreniz değiştirildi.');
  });
  const enable = () => run(async () => {
    if (!(await ops.verifyTotp(setup, code))) throw new Error('Kod doğrulanamadı. Uygulamadaki güncel 6 haneli kodu girin.');
    const codes = Array.from({ length: 6 }, () => uid(8).toUpperCase());
    await store.putMany([['users', { ...u, twoFA: { enabled: true, secret: setup, backup: codes.map((c) => hashId('bk|' + c)), enabledAt: new Date().toISOString() } }], ['audit', auditDoc(u, 'user', u.id, u.username, '2fa', [], 'İki aşamalı doğrulama açıldı')]]);
    setBackup(codes); setSetup(null); setCode('');
    toast('İki aşamalı doğrulama açıldı.');
  });
  const disable = () => run(async () => {
    if (!(await ops.verifyTotp(u.twoFA.secret, code))) throw new Error('Kapatmak için doğrulayıcı uygulamadaki güncel kodu girin.');
    await store.putMany([['users', { ...u, twoFA: { enabled: false } }], ['audit', auditDoc(u, 'user', u.id, u.username, '2fa', [], 'İki aşamalı doğrulama kapatıldı')]]);
    setCode('');
    toast('İki aşamalı doğrulama kapatıldı.');
  });
  if (app.server) return (
    <div class="stack">
      <PageHead title="Hesabım" sub={`${u.fullName} · ${ROLES[u.role]}`} />
      <Card><KV cols={3} items={[['Kullanıcı adı', u.username], ['WhatsApp', fmtPhone(u.whatsapp)], ['Son giriş', u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '—']]} /></Card>
      <ServerAccountSecurity user={u} />
    </div>
  );
  return (
    <div class="stack">
      <PageHead title="Hesabım" sub={`${u.fullName} · ${ROLES[u.role]}`} />
      <Card><KV cols={3} items={[['Kullanıcı adı', u.username], ['WhatsApp', fmtPhone(u.whatsapp)], ['Son giriş', u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '—']]} /></Card>
      <div class="split">
        <Card title="Şifre değiştir">
          <div class="stack-sm">
            <Field label="Mevcut şifre"><Input type="password" value={pw.cur} onInput={(v) => setPw({ ...pw, cur: v })} autoComplete="current-password" /></Field>
            <Field label="Yeni şifre" hint="En az 8 karakter, harf ve rakam"><Input type="password" value={pw.next} onInput={(v) => setPw({ ...pw, next: v })} autoComplete="new-password" /></Field>
            <Field label="Yeni şifre (tekrar)"><Input type="password" value={pw.next2} onInput={(v) => setPw({ ...pw, next2: v })} autoComplete="new-password" /></Field>
            <div><Btn busy={busy} onClick={changePw}>Şifreyi değiştir</Btn></div>
          </div>
        </Card>
        {u.role === 'admin' ? (
          <Card title="İki aşamalı doğrulama" sub="Yönetici girişi için doğrulayıcı uygulama kodu (Google Authenticator, Microsoft Authenticator vb.)" actions={u.twoFA && u.twoFA.enabled ? <Pill tone="ok" icon="shield">Açık</Pill> : <Pill tone="warn">Kapalı</Pill>}>
            {backup ? (
              <Notice tone="ok" title="Yedek kodlarınız (bir kez gösterilir)"><div class="codebox">{backup.join('   ')}</div>Telefonunuza erişemezseniz her kod bir kez kullanılabilir. Güvenli bir yerde saklayın.<div style={{ marginTop: '8px' }}><Btn size="sm" variant="secondary" icon="copy" onClick={() => copyText(backup.join('\n'), toast)}>Kopyala</Btn></div></Notice>
            ) : u.twoFA && u.twoFA.enabled ? (
              <div class="stack-sm">
                <p class="small">Girişte şifreden sonra 6 haneli kod istenir.</p>
                <Field label="Kapatmak için güncel kod"><Input value={code} onInput={setCode} inputMode="numeric" maxLength={6} /></Field>
                <div><Btn variant="ghost" busy={busy} onClick={disable}>Kapat</Btn></div>
              </div>
            ) : setup ? (
              <div class="stack-sm">
                <p class="small">1. Doğrulayıcı uygulamada "kurulum anahtarı gir" seçeneğiyle aşağıdaki anahtarı ekleyin veya kodu okutun.</p>
                {qr ? <img class="qr" src={qr} alt="Kurulum karekodu" /> : null}
                <div class="codebox">{setup.replace(/(.{4})/g, '$1 ').trim()}</div>
                <a class="small" href={`otpauth://totp/${encodeURIComponent(brand + ' CRM')}:${encodeURIComponent(u.username)}?secret=${setup}&issuer=${encodeURIComponent(brand + ' CRM')}`}>Bu cihazdaki doğrulayıcı uygulamada aç</a>
                <Field label="2. Uygulamanın gösterdiği 6 haneli kod"><Input value={code} onInput={setCode} inputMode="numeric" maxLength={6} /></Field>
                <div class="row"><Btn busy={busy} onClick={enable}>Doğrula ve aç</Btn><Btn variant="ghost" onClick={() => setSetup(null)}>Vazgeç</Btn></div>
              </div>
            ) : <Btn icon="shield" onClick={() => { setSetup(ops.newTotpSecret()); setCode(''); }}>İki aşamalı doğrulamayı kur</Btn>}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
