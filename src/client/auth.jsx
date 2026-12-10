// Sunucu sürümü giriş, ilk kurulum ve zorunlu iki aşamalı doğrulama ekranları
import { useState, useEffect } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import { app, rememberLink } from '../ui/app.js';
import { Btn, Field, Input, Check, Notice, toast } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { api } from './api.js';
import { fmtDate, todayISO, weekdayTR, validPhone } from '../util.js';
import { copyText } from '../ui/app.js';
import { ThemeToggle } from '../ui/theme.jsx';

export function qrDataUrl(text) {
  try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createDataURL(5, 2); } catch { return null; }
}

function Brand({ sub }) {
  const brand = (app.pub && app.pub.brand) || 'FTS Travel';
  const logo = app.pub && app.pub.logo;
  return (
    <div class="auth-brand">
      {logo ? <img src={logo} alt={brand} class="auth-logo" /> : <div class="mono-badge">{brand.split(/\s+/)[0].slice(0, 4).toUpperCase()}</div>}
      <div><div class="auth-brand-name">{brand}</div><div class="muted small">{sub}</div></div>
    </div>
  );
}
const enter = (mode, linkId) => { rememberLink(mode === 'link' ? linkId : null); location.hash = 'panel'; location.reload(); };

function AuthStory({ setup = false }) {
  return <aside class="auth-story">
    <Brand sub="TRAVEL BUSINESS PLATFORM" />
    <div class="auth-story-main">
      <span class="eyebrow story-eyebrow"><span class="status-dot" /> {setup ? 'YENİ BİR BAŞLANGIÇ' : 'FTS ÇALIŞMA ALANINIZ'}</span>
      <h1>Her yolculuğun<br />arkasında,<br /><em>kusursuz bir<br />operasyon.</em></h1>
      <p>Rezervasyondan son tahsilata kadar tüm işinizi tek bir merkezden, güvenle yönetin.</p>
      <div class="story-features">{[
        ['compass', 'Tüm operasyon, tek merkez', 'Otel, transfer ve tur rezervasyonları birlikte.'],
        ['chart', 'Finansta net bir bakış', 'Cari hesaplar, tahsilatlar ve kârlılık kontrolünüzde.'],
        ['shield', 'Ekibinize özel erişim', 'Her kullanıcıya doğru bilgi, doğru yetki.'],
      ].map(([icon, title, text]) => <div class="story-feature" key={title}><span class="story-feature-icon"><Icon name={icon} size={21} /></span><div><strong>{title}</strong><span>{text}</span></div></div>)}</div>
    </div>
    <div class="story-footer"><span>FTS Travel</span><span>Birlikte, daha ileriye. <Icon name="arrowRight" size={16} /></span></div>
  </aside>;
}

export function ServerLogin({ mode, linkId }) {
  const [link, setLink] = useState(mode === 'link' ? null : { ok: true });
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState('cred');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (mode !== 'link') return;
    api.get('/api/auth/link/' + encodeURIComponent(linkId)).then(setLink).catch((e) => setLink({ ok: false, message: e.message }));
  }, [mode, linkId]);
  const submit = async (e) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      if (step === 'cred') {
        const r = await api.post('/api/auth/login', { username: u, password: p, mode, linkId });
        if (r.needs2fa) { setStep('2fa'); setBusy(false); return; }
      } else await api.post('/api/auth/2fa', { code });
      enter(mode, linkId);
    } catch (ex) { setErr(ex.message || String(ex)); setBusy(false); if (ex.status === 401 && step === '2fa') setStep('cred'); }
  };
  return (
    <div class="auth auth-split">
      <AuthStory />
      <div class="auth-panel">
      <div class="auth-panel-top"><span>Güvenli çalışma alanı</span><ThemeToggle /></div>
      <div class="auth-card">
        <div class="auth-form-icon"><Icon name="lock" size={24} /></div>
        {link && !link.ok ? <Notice tone="bad" title="Giriş yapılamıyor">{link.message}</Notice> : !link ? <div class="loading-screen" style={{ minHeight: '120px' }}><div class="spinner" /></div> : (
          <form onSubmit={submit} class="auth-form" autoComplete="on">
            <h1>{step === '2fa' ? 'İki aşamalı doğrulama' : mode === 'link' ? 'Personel girişi' : 'Yönetici girişi'}</h1>
            <p class="muted auth-description">{step === '2fa' ? 'Hesabınızı korumak için doğrulama kodunuzu girin.' : 'Tekrar hoş geldiniz. Kaldığınız yerden devam edin.'}</p>
            {step === 'cred' ? (
              <>
                <Field label="Kullanıcı adı"><Input value={u} onInput={setU} autoComplete="username" autoFocus /></Field>
                <Field label="Şifre"><Input type="password" value={p} onInput={setP} autoComplete="current-password" /></Field>
              </>
            ) : (
              <Field label="Doğrulayıcı uygulamadaki 6 haneli kod" hint="Telefonunuz yanınızda değilse yedek kodlardan birini girin.">
                <Input value={code} onInput={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={14} autoFocus />
              </Field>
            )}
            {err ? <div class="form-error" role="alert">{err}</div> : null}
            <Btn type="submit" busy={busy} className="btn-block">{step === '2fa' ? 'Doğrula ve giriş yap' : 'Giriş yap'}</Btn>
            {mode === 'admin' && step === 'cred' ? <p class="muted small">Personel hesapları yöneticinin verdiği kişisel giriş bağlantısından açılır; bu sayfadan giriş yapamaz.</p> : null}
            {mode === 'link' ? <p class="muted small">Kullanıcı adı ve şifrenizi yöneticiniz tanımlar. E-posta ile giriş veya kendi kendine hesap açma yoktur.</p> : null}
          </form>
        )}
      </div>
      <p class="auth-foot muted small">{fmtDate(todayISO())} {weekdayTR(todayISO())} · Güvenli bağlantı</p>
      </div>
    </div>
  );
}

const MODULES = [
  ['shield', 'Yönetici tanımlı personel hesapları, ayrı giriş bağlantıları, sunucuda uygulanan alan ve işlem yetkileri'],
  ['list', 'Tek numara altında otel, transfer ve tur; B2B, B2C ve turlarda Konsiyerj kanalı'],
  ['sparkle', 'Serbest metinden AI destekli taslak, eksik alanların tek tek listesi'],
  ['file', 'Voucher (PDF / fotoğraf, TR-EN-AR), invoice ve proforma, sürüm geçmişi'],
  ['wallet', 'Cari hesaplar, acente payı, REST mahsubu, iptal ve iade takibi'],
  ['swap', 'TCMB kurları her gün otomatik; bir gün önceki kur kuralı'],
  ['bell', 'Hizmetten 2 ve 1 gün önce otomatik WhatsApp hatırlatması'],
  ['download', 'Günlük otomatik yedek, geri yükleme testi, tüm verileri dışa aktarma'],
];

export function ServerSetup() {
  const [f, setF] = useState({ setupToken: '', brand: (app.pub && app.pub.brand) || 'FTS Travel', fullName: '', username: 'yonetici', password: '', password2: '', whatsapp: '+90 ', demo: false });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (f.password !== f.password2) { setErr('Şifreler aynı değil.'); return; }
    if (!f.fullName.trim()) { setErr('Ad soyad girin.'); return; }
    if (!validPhone(f.whatsapp)) { setErr('WhatsApp numarasını ülke koduyla girin (ör. +90 532 111 22 33).'); return; }
    setBusy(true);
    try {
      const r = await api.post('/api/setup', f);
      if (r.demo) try { sessionStorage.setItem('fts-demo', JSON.stringify(r.demo)); } catch {}
      enter('admin');
    } catch (ex) { setErr(ex.message || String(ex)); setBusy(false); }
  };
  return (
    <div class="auth auth-wide auth-split">
      <AuthStory setup />
      <div class="auth-panel">
      <div class="auth-panel-top"><span>Çalışma alanınızı oluşturun</span><ThemeToggle /></div>
      <div class="setup-grid">
        <form class="auth-card" onSubmit={submit}>
          <span class="eyebrow">BAŞLAMAK İÇİN HER ŞEY HAZIR</span>
          <h2>İlk yönetici hesabı</h2>
          <p class="muted auth-description">Şirketinizi tanımlayın, hesabınızı oluşturun. Ekibinizi daha sonra davet edebilirsiniz.</p>
          <div class="form-section-label"><span>01</span> Çalışma alanı</div>
          <Field label="Kurulum anahtarı" required hint="İlk açılışta terminalde gösterilen anahtar."><Input value={f.setupToken} onInput={set('setupToken')} autoComplete="off" placeholder="Kurulum anahtarınızı girin" /></Field>
          <Field label="Şirket / marka adı"><Input value={f.brand} onInput={set('brand')} /></Field>
          <div class="form-section-label"><span>02</span> Yönetici bilgileri</div>
          <Field label="Ad soyad" required><Input value={f.fullName} onInput={set('fullName')} autoComplete="name" /></Field>
          <div class="grid-2">
            <Field label="Kullanıcı adı" required hint="E-posta değil"><Input value={f.username} onInput={set('username')} autoComplete="username" /></Field>
            <Field label="WhatsApp numarası" required hint="Ülke koduyla"><Input value={f.whatsapp} onInput={set('whatsapp')} inputMode="tel" autoComplete="tel" /></Field>
          </div>
          <div class="grid-2">
            <Field label="Şifre" required hint="En az 8 karakter, harf ve rakam"><Input type="password" value={f.password} onInput={set('password')} autoComplete="new-password" /></Field>
            <Field label="Şifre (tekrar)" required><Input type="password" value={f.password2} onInput={set('password2')} autoComplete="new-password" /></Field>
          </div>
          {app.pub && app.pub.allowDemo ? <Check checked={f.demo} onChange={set('demo')} label="Örnek verilerle başla (eğitim ortamı)" hint="Dokümandaki senaryolar ve 4 örnek personel hesabı yüklenir. Canlı kullanımda işaretlemeyin." /> : null}
          {err ? <div class="form-error" role="alert">{err}</div> : null}
          <Btn type="submit" busy={busy} className="btn-block">{busy ? 'Kuruluyor…' : 'Kurulumu tamamla'}</Btn>
        </form>
      </div>
      <p class="auth-foot muted small"><Icon name="shield" size={14} /> Verileriniz kendi sunucunuzda, kontrol sizde.</p>
      </div>
    </div>
  );
}

// Yönetici için iki aşamalı doğrulama zorunlu: kurulana kadar panel açılmaz
export function TwoFactorSetup({ required = true, onDone }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const start = async () => { setErr(''); setBusy(true); try { setSetup(await api.post('/api/auth/2fa/setup')); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const enable = async () => { setErr(''); setBusy(true); try { const r = await api.post('/api/auth/2fa/enable', { code }); setCodes(r.backupCodes); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const qr = setup ? qrDataUrl(setup.uri) : null;
  const body = codes ? (
    <div class="stack-sm">
      <Notice tone="ok" title="İki aşamalı doğrulama açıldı">Aşağıdaki yedek kodlar bir kez gösterilir. Telefonunuza erişemezseniz her kod bir kez kullanılabilir.</Notice>
      <div class="codebox">{codes.join('   ')}</div>
      <div class="row"><Btn variant="secondary" icon="copy" onClick={() => copyText(codes.join('\n'), toast)}>Kodları kopyala</Btn><Btn onClick={() => (onDone ? onDone() : (location.hash = 'panel', location.reload()))}>Kodları sakladım, devam et</Btn></div>
    </div>
  ) : setup ? (
    <div class="stack-sm">
      <p class="small">1. Doğrulayıcı uygulamada (Google Authenticator, Microsoft Authenticator vb.) karekodu okutun veya anahtarı elle girin.</p>
      {qr ? <img class="qr" src={qr} alt="Kurulum karekodu" /> : null}
      <div class="codebox">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</div>
      <Field label="2. Uygulamanın gösterdiği 6 haneli kod"><Input value={code} onInput={setCode} inputMode="numeric" maxLength={6} autoFocus /></Field>
      {err ? <div class="form-error" role="alert">{err}</div> : null}
      <div class="row"><Btn busy={busy} onClick={enable}>Doğrula ve aç</Btn><Btn variant="ghost" onClick={() => setSetup(null)}>Vazgeç</Btn></div>
    </div>
  ) : (
    <div class="stack-sm">
      {required ? <Notice title="Önce iki aşamalı doğrulamayı kurun">Bu kurulumda yönetici girişi için doğrulayıcı uygulama kodu zorunludur. Kurulum bir dakika sürer.</Notice> : null}
      {err ? <div class="form-error" role="alert">{err}</div> : null}
      <div class="row"><Btn icon="shield" busy={busy} onClick={start}>Kurulumu başlat</Btn>{required ? <Btn variant="ghost" onClick={() => api.post('/api/auth/logout').finally(() => { location.hash = 'yonetici'; location.reload(); })}>Çıkış yap</Btn> : null}</div>
    </div>
  );
  if (!required) return body;
  return <div class="auth"><div class="auth-card"><Brand sub="Yönetici paneli" /><h1>İki aşamalı doğrulama</h1>{body}</div></div>;
}
