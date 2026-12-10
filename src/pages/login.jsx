import { useState, useEffect } from 'preact/hooks';
import { app } from '../ui/app.js';
import { Btn, Field, Input, Check, Notice, openModal, ModalFrame, toast, Select } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import * as ops from '../engine/ops.js';
import { loadDemo } from '../seed.js';
import { fmtDate, todayISO, weekdayTR, validPhone } from '../util.js';

function Brand({ sub }) {
  const brand = app.store.settings().company.brand || 'FTS Travel';
  const logo = app.store.settings().company.logo;
  return (
    <div class="auth-brand">
      {logo ? <img src={logo} alt={brand} class="auth-logo" /> : <div class="mono-badge">{brand.split(/\s+/)[0].slice(0, 4).toUpperCase()}</div>}
      <div>
        <div class="auth-brand-name">{brand}</div>
        <div class="muted small">{sub}</div>
      </div>
    </div>
  );
}

export function LoginPage({ mode, linkId, onLogin }) {
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState('cred');
  const [pending, setPending] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => { if (app.ownerCheck) app.ownerCheck.then((v) => setIsOwner(!!v)).catch(() => {}); }, []);
  const owner = mode === 'link' ? app.store.find('users', (x) => x.linkId === linkId) : null;
  const linkProblem = mode === 'link' && (!owner ? 'Bu giriş bağlantısı geçersiz veya yenilenmiş. Yöneticinizden güncel bağlantıyı isteyin.' : owner.linkActive === false ? 'Bu giriş bağlantısı yönetici tarafından devre dışı bırakıldı.' : null);

  const submit = async (e) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      if (step === 'cred') {
        const r = await ops.login(app.store, { username: u, password: p, mode, linkId });
        if (r.needs2fa) { setPending(r.user); setStep('2fa'); }
        else onLogin(r.user, mode, linkId);
      } else {
        const ok = await ops.verify2fa(app.store, pending, code);
        if (!ok) throw new Error('Doğrulama kodu hatalı veya süresi geçmiş.');
        await ops.finishLogin(app.store, pending, mode);
        onLogin(pending, mode, linkId);
      }
    } catch (ex) { setErr(ex.message || String(ex)); }
    finally { setBusy(false); }
  };
  return (
    <div class="auth">
      <div class="auth-card">
        <Brand sub={mode === 'link' ? 'Personel girişi' : 'Yönetici paneli'} />
        {linkProblem ? <Notice tone="bad" title="Giriş yapılamıyor">{linkProblem}</Notice> : (
          <form onSubmit={submit} class="auth-form" autoComplete="on">
            <h1>{step === '2fa' ? 'İki aşamalı doğrulama' : mode === 'link' ? 'Personel girişi' : 'Yönetici girişi'}</h1>
            {step === 'cred' ? (
              <>
                <Field label="Kullanıcı adı"><Input value={u} onInput={setU} autoComplete="username" autoFocus /></Field>
                <Field label="Şifre"><Input type="password" value={p} onInput={setP} autoComplete="current-password" /></Field>
              </>
            ) : (
              <Field label="Doğrulayıcı uygulamadaki 6 haneli kod" hint="Kodunuz yoksa yedek kodlardan birini girebilirsiniz.">
                <Input value={code} onInput={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={12} autoFocus />
              </Field>
            )}
            {err ? <div class="form-error" role="alert">{err}</div> : null}
            <Btn type="submit" busy={busy} className="btn-block">{step === '2fa' ? 'Doğrula ve giriş yap' : 'Giriş yap'}</Btn>
            {mode === 'admin' && step === 'cred' ? <p class="muted small">Personel hesapları yöneticinin verdiği kişisel giriş bağlantısından açılır; bu sayfadan giriş yapamaz.</p> : null}
            {mode === 'link' ? <p class="muted small">Kullanıcı adı ve şifrenizi yöneticiniz tanımlar. E-posta ile giriş veya kendi kendine hesap açma yoktur.</p> : null}
          </form>
        )}
        {isOwner && mode === 'admin' ? <button class="link-btn small" onClick={() => openModal((close) => <OwnerRecovery close={close} />, { size: 'sm' })}>Yönetici şifresini unuttum (panelin sahibi olarak sıfırla)</button> : null}
      </div>
      <p class="auth-foot muted small">{fmtDate(todayISO())} {weekdayTR(todayISO())} · {app.store.kind === 'db' ? 'Paylaşılan veritabanı' : 'Bu tarayıcıda yerel veri'}</p>
    </div>
  );
}

function OwnerRecovery({ close }) {
  const admins = app.store.filter('users', (x) => x.role === 'admin');
  const [id, setId] = useState(admins[0] && admins[0].id);
  const [pw, setPw] = useState('');
  const [off2fa, setOff2fa] = useState(true);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const pe = ops.checkPasswordPolicy(pw); if (pe) throw new Error(pe);
      const u = app.store.get('users', id);
      await app.store.put('users', { ...u, pass: await ops.makePass(pw), active: true, twoFA: off2fa ? { enabled: false } : u.twoFA });
      toast('Yönetici şifresi yenilendi. Yeni şifreyle giriş yapabilirsiniz.');
      close();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <ModalFrame title="Yönetici erişimini kurtar" sub="Bu seçenek yalnızca panelin claude.ai sahibine görünür." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Şifreyi yenile</Btn></>}>
      <Field label="Yönetici hesabı"><Select value={id} onChange={setId} options={admins.map((a) => [a.id, `${a.fullName} (${a.username})`])} /></Field>
      <Field label="Yeni şifre" hint="En az 8 karakter, harf ve rakam."><Input type="password" value={pw} onInput={setPw} autoComplete="new-password" /></Field>
      <Check checked={off2fa} onChange={setOff2fa} label="İki aşamalı doğrulamayı kapat (yeniden kurulmalı)" />
    </ModalFrame>
  );
}

const MODULES = [
  ['shield', 'Yönetici tanımlı personel hesapları, ayrı giriş bağlantıları, alan ve işlem bazlı yetki'],
  ['list', 'Tek numara altında otel, transfer ve tur; B2B, B2C ve turlarda Konsiyerj kanalı'],
  ['sparkle', 'Serbest metinden AI destekli taslak, eksik alanların tek tek listesi'],
  ['compass', 'Sezon ve ay bazlı tur tarifeleri, bir aydan itibaren fiyat değiştirme'],
  ['file', 'Voucher (PDF / fotoğraf, TR-EN-AR), invoice ve proforma, sürüm geçmişi'],
  ['wallet', 'Cari hesaplar, acente payı, REST mahsubu, iptal ve iade takibi'],
  ['swap', 'TCMB kurları: bir gün önceki kur kuralı, kayıtlı kurlar değişmez'],
  ['bell', 'Hizmetten 2 ve 1 gün önce WhatsApp hatırlatma kuyruğu'],
  ['test', 'Dokümandaki kabul testlerini panel içinde çalıştırma'],
];

export function SetupPage({ onDone }) {
  const [f, setF] = useState({ brand: 'FTS Travel', fullName: '', username: 'yonetici', password: '', password2: '', whatsapp: '+90 ', demo: true });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [stepText, setStepText] = useState('');
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (f.password !== f.password2) { setErr('Şifreler aynı değil.'); return; }
    if (!f.fullName.trim()) { setErr('Ad soyad girin.'); return; }
    if (!validPhone(f.whatsapp)) { setErr('WhatsApp numarasını ülke koduyla girin (ör. +90 532 111 22 33).'); return; }
    setBusy(true);
    try {
      const admin = await ops.setupAdmin(app.store, { username: f.username, password: f.password, fullName: f.fullName, whatsapp: f.whatsapp, brand: f.brand });
      let demo = null;
      if (f.demo) demo = await loadDemo(app.store, admin, { onStep: setStepText });
      await ops.finishLogin(app.store, admin, 'admin');
      onDone(admin, demo);
    } catch (ex) { setErr(ex.message || String(ex)); setBusy(false); }
  };
  return (
    <div class="auth auth-wide">
      <div class="setup-grid">
        <div class="setup-intro">
          <Brand sub="Rezervasyon, operasyon ve ön muhasebe" />
          <h1 class="display">Kurulum</h1>
          <p>Talep dosyasındaki kapsamla hazırlanan panel. İlk yönetici hesabını siz oluşturursunuz; personel hesaplarını, şifrelerini ve giriş bağlantılarını daha sonra yönetici panelinden tanımlarsınız.</p>
          <ul class="module-list">
            {MODULES.map(([ic, t]) => <li key={t}><Icon name={ic} /><span>{t}</span></li>)}
          </ul>
        </div>
        <form class="auth-card" onSubmit={submit}>
          <h2>İlk yönetici hesabı</h2>
          <Field label="Şirket / marka adı" hint="Voucher ve invoice üzerinde görünür; Ayarlar'dan değiştirilebilir."><Input value={f.brand} onInput={set('brand')} /></Field>
          <Field label="Ad soyad" required><Input value={f.fullName} onInput={set('fullName')} autoComplete="name" /></Field>
          <div class="grid-2">
            <Field label="Kullanıcı adı" required hint="E-posta değil"><Input value={f.username} onInput={set('username')} autoComplete="username" /></Field>
            <Field label="WhatsApp numarası" required hint="Ülke koduyla"><Input value={f.whatsapp} onInput={set('whatsapp')} inputMode="tel" autoComplete="tel" /></Field>
          </div>
          <div class="grid-2">
            <Field label="Şifre" required hint="En az 8 karakter, harf ve rakam"><Input type="password" value={f.password} onInput={set('password')} autoComplete="new-password" /></Field>
            <Field label="Şifre (tekrar)" required><Input type="password" value={f.password2} onInput={set('password2')} autoComplete="new-password" /></Field>
          </div>
          <Check checked={f.demo} onChange={set('demo')} label="Örnek verilerle başla" hint="Dokümandaki senaryolar (800/1.000/1.200 acente payı, REST, haziran tarife değişikliği, tam iadeli iptal), 4 personel hesabı ve gerçek TCMB Ekim 2026 kurları yüklenir." />
          {err ? <div class="form-error" role="alert">{err}</div> : null}
          <Btn type="submit" busy={busy} className="btn-block">{busy ? stepText || 'Kuruluyor…' : 'Kurulumu tamamla'}</Btn>
          <p class="muted small">{app.store.kind === 'db' ? 'Veriler bu panelin paylaşılan veritabanında saklanır; paneli paylaştığınız kişiler aynı verileri görür.' : 'Paylaşılan veritabanına erişilemedi; veriler yalnızca bu tarayıcıda saklanır.'}</p>
        </form>
      </div>
    </div>
  );
}
