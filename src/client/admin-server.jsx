// Sunucu sürümüne özel yönetim bileşenleri: yedekler, geri yükleme, WhatsApp, sistem durumu, oturumlar, işlem geçmişi sorgusu
import { useState, useEffect } from 'preact/hooks';
import { app, copyText } from '../ui/app.js';
import { Btn, Field, Input, Card, Pill, Notice, KV, Table, Empty, toast, useBusy, confirmDialog, openModal, ModalFrame } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { api } from './api.js';
import * as ops from '../engine/ops.js';
import { fmtDateTime, fmtPhone } from '../util.js';
import { TwoFactorSetup } from './auth.jsx';

const kb = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const KIND = { auto: 'Otomatik', manual: 'Elle', 'pre-restore': 'Geri yükleme öncesi', drill: 'Test' };

function useLoad(fn, deps = []) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const reload = () => fn().then((d) => { setData(d); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { reload(); }, deps);
  return [data, reload, err];
}

function RestoreModal({ close, name, file, onDone }) {
  const [pw, setPw] = useState('');
  const [conf, setConf] = useState('');
  const [busy, run] = useBusy();
  const go = () => run(async () => {
    let r;
    if (file) {
      const q = `?confirm=${encodeURIComponent(conf)}&name=${encodeURIComponent(file.name)}`;
      r = await api.upload('/api/admin/restore-upload' + q, file, { 'X-Confirm-Password': encodeURIComponent(pw) });
    } else r = await api.post('/api/admin/backups/restore', { name, password: pw, confirm: conf });
    toast(`Yedek geri yüklendi. Önceki durum ${r.safety} olarak saklandı.`, 'ok', 8000);
    close(); onDone && onDone();
  });
  return (
    <ModalFrame title="Yedekten geri yükle" sub={file ? file.name : name} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn variant="danger" busy={busy} disabled={conf !== 'GERİ YÜKLE' || !pw} onClick={go}>Geri yükle</Btn></>}>
      <Notice tone="warn" title="Mevcut veriler yedektekiyle değiştirilir">Geri yüklemeden önce sistem otomatik olarak güncel durumun yedeğini alır; gerekirse ona dönebilirsiniz. Kullanıcılar yeniden giriş yapmak zorunda kalabilir.</Notice>
      <Field label="Şifreniz"><Input type="password" value={pw} onInput={setPw} autoComplete="current-password" /></Field>
      <Field label="Onay için GERİ YÜKLE yazın"><Input value={conf} onInput={setConf} /></Field>
    </ModalFrame>
  );
}

export function ServerBackups() {
  const [data, reload, err] = useLoad(() => api.get('/api/admin/backups'));
  const [drill, setDrill] = useState(null);
  const [busy, run] = useBusy();
  const make = () => run(async () => { const r = await api.post('/api/admin/backups'); toast(`Yedek alındı: ${r.backup.name}`); reload(); });
  const test = () => run(async () => { const r = await api.post('/api/admin/backups/drill'); setDrill(r); reload(); });
  const onFile = (e) => { const f = e.currentTarget.files && e.currentTarget.files[0]; e.currentTarget.value = ''; if (f) openModal((close) => <RestoreModal close={close} file={f} onDone={reload} />, { size: 'sm' }); };
  const list = (data && data.backups) || [];
  const last = drill || (data && data.lastDrill);
  return (
    <Card title="Yedekleme ve geri yükleme" sub="Her gece otomatik tam yedek (veriler + ekler) ve PostgreSQL dökümü; tüm veriler dışarı alınabilir">
      <div class="stack">
        <div class="row">
          <Btn icon="download" busy={busy} onClick={make}>Şimdi yedek al</Btn>
          <Btn variant="secondary" icon="test" busy={busy} onClick={test}>Geri yükleme testini çalıştır</Btn>
          <a class="btn btn-secondary" href="/api/admin/export.xlsx"><Icon name="download" /><span>Tüm veriler (Excel)</span></a>
          <label class="btn btn-ghost" style={{ position: 'relative' }}><Icon name="upload" /><span>Dosyadan geri yükle</span><input type="file" accept=".json,.gz,application/json,application/gzip" onChange={onFile} style={{ position: 'absolute', inset: 0, opacity: 0 }} /></label>
        </div>
        {last ? (
          <Notice tone={last.ok ? 'ok' : 'bad'} title={last.ok ? 'Geri yükleme testi başarılı' : 'Geri yükleme testi BAŞARISIZ'}>
            {fmtDateTime(last.at)} · {last.docs} kayıt ve {last.files} ek dosya yedekten ayrı, geçici bir PostgreSQL şemasına yüklendi, geri okundu ve canlı veriyle karşılaştırıldı ({last.ms} ms). Bütünlük özeti: yedek {String(last.checksumBackup).slice(0, 12)} · geri yüklenen {String(last.checksumRestored).slice(0, 12)} · canlı {String(last.checksumLive).slice(0, 12)}. Canlı veriye dokunulmadı.
          </Notice>
        ) : null}
        {err ? <Notice tone="bad">{err}</Notice> : null}
        <Table rows={list} empty={<Empty icon="download" title="Henüz yedek yok" text="İlk otomatik yedek bu gece alınır; isterseniz şimdi alın." />} columns={[
          { key: 'd', label: 'Tarih', render: (m) => fmtDateTime(m.exportedAt) },
          { key: 'k', label: 'Tür', render: (m) => <Pill tone={m.kind === 'auto' ? 'muted' : 'accent'}>{KIND[m.kind] || m.kind}</Pill> },
          { key: 'n', label: 'Kayıt', align: 'right', render: (m) => Object.values(m.counts || {}).reduce((a, b) => a + b, 0) + (m.files ? ` · ${m.files} ek` : '') },
          { key: 's', label: 'Boyut', align: 'right', render: (m) => kb(m.size) },
          { key: 'p', label: 'PostgreSQL dökümü', render: (m) => (m.pgDump ? <a href={'/api/admin/backups/' + encodeURIComponent(m.pgDump)}>İndir</a> : <span class="muted small">yok</span>) },
          { key: 'a', label: '', render: (m) => <span class="row"><a class="btn btn-ghost btn-sm" href={'/api/admin/backups/' + encodeURIComponent(m.name)}>İndir</a><Btn size="sm" variant="ghost" onClick={() => openModal((close) => <RestoreModal close={close} name={m.name} onDone={reload} />, { size: 'sm' })}>Geri yükle</Btn></span> },
        ]} />
        <p class="small muted">Yedekler sunucuda {data ? <code>{data.dir}</code> : 'veri klasöründe'} tutulur: son 14 gün, 8 hafta ve 12 ay saklanır. Sunucu dışına kopyalamak için README'deki uzak yedek adımını kullanın.</p>
      </div>
    </Card>
  );
}

export function ServerStatus() {
  const [s, reload] = useLoad(() => api.get('/api/admin/status'));
  const [busy, run] = useBusy();
  const [to, setTo] = useState('');
  useEffect(() => { if (s && !to) setTo((app.user && app.user.whatsapp) || ''); }, [s]);
  const [tpl, setTpl] = useState(null);
  useEffect(() => { if (s && !tpl) setTpl(s.templates); }, [s]);
  if (!s) return <Card title="Sistem durumu"><div class="loading-screen" style={{ minHeight: '80px' }}><div class="spinner" /></div></Card>;
  const test = () => run(async () => { const r = await api.post('/api/admin/wa/test', { to }); toast(`Test mesajı WhatsApp'a iletildi (${r.id || 'kimlik yok'}). Telefonunuzu kontrol edin.`, 'ok', 8000); });
  const saveTpl = () => run(async () => {
    const templates = Object.fromEntries(Object.entries(tpl).map(([k, t]) => [k, { name: t.name.trim(), lang: t.lang.trim() }]));
    await ops.saveSettings(app.store, app.user, { whatsapp: { ...(app.store.settings().whatsapp || {}), templates } }, 'WhatsApp şablon adları');
    toast('Şablon adları kaydedildi.'); reload();
  });
  const up = Math.round(s.uptimeSec / 3600);
  const w = s.whatsapp;
  return (
    <>
      <Card title="Sistem durumu" sub={`Sürüm ${s.version} · Node ${s.node}`} actions={<Btn size="sm" variant="ghost" icon="refresh" onClick={reload}>Yenile</Btn>}>
        <KV cols={3} items={[
          ['Çalışma süresi', up >= 1 ? `${up} saat` : `${Math.round(s.uptimeSec / 60)} dakika`],
          ['Açık oturum / canlı bağlantı', `${s.sessions} / ${s.live}`],
          ['Ek dosyalar', `${s.files.n} · ${kb(s.files.bytes)}`],
          ['Panel adresi', s.publicUrl || <Pill tone="warn">PUBLIC_URL tanımlı değil</Pill>],
          ['TCMB', s.tcmb.last ? `${fmtDateTime(s.tcmb.last.at)} · ${s.tcmb.last.ok ? s.tcmb.last.message : 'Hata: ' + (s.tcmb.last.errors || [])[0]}` : s.tcmb.enabled ? 'İlk eşitleme bekleniyor' : 'Kapalı'],
          ['Son yedek', s.backup.last ? `${fmtDateTime(s.backup.last.exportedAt)} · ${KIND[s.backup.last.kind] || ''}` : 'Henüz yok'],
          ['Yedek hatası', s.backup.lastError ? <Pill tone="bad">{s.backup.lastError.error}</Pill> : 'Yok'],
          ['AI hızlı giriş', s.ai.ready ? `Açık · ${s.ai.model}` : <Pill tone="warn">Kapalı (ANTHROPIC_API_KEY)</Pill>],
          ['Yönetici 2FA', s.requireAdmin2fa ? 'Zorunlu' : 'İsteğe bağlı'],
        ]} />
      </Card>
      <Card title="WhatsApp gönderimi" sub={w.ready ? (w.provider === 'meta' ? 'Meta WhatsApp Cloud API · onaylı şablon mesajları' : 'Sağlayıcı ağ geçidi') : 'Kurulu değil: mesajlar elle gönderilir (WhatsApp\'ta aç)'} actions={w.ready ? <Pill tone="ok" icon="whatsapp">Otomatik</Pill> : <Pill tone="warn">Elle</Pill>}>
        <div class="stack">
          <KV cols={3} items={[['Telefon numarası kimliği', w.phoneNumberId || '—'], ['Teslim durumu bildirimi (webhook)', w.webhookVerify ? 'Tanımlı' : 'Tanımlı değil'], ['İmza doğrulama', w.signature ? 'Açık' : 'Kapalı (WHATSAPP_APP_SECRET)'], ['Son kuyruk çalışması', w.lastDispatch ? fmtDateTime(w.lastDispatch) : '—']]} />
          {w.ready ? <div class="tpl-grid"><Field label="Test mesajı alıcısı"><Input value={to} onInput={setTo} placeholder="+90 5xx xxx xx xx" inputMode="tel" /></Field><div class="field"><label>&nbsp;</label><Btn size="sm" variant="secondary" icon="whatsapp" busy={busy} onClick={test}>Test mesajı gönder</Btn></div></div> : <Notice>Otomatik gönderim için sunucu ortam değişkenlerine WHATSAPP_TOKEN ve WHATSAPP_PHONE_NUMBER_ID yazın, aşağıdaki şablonları Meta Business Manager'da onaylatın (README → WhatsApp).</Notice>}
          {tpl ? (
            <div class="stack-sm">
              <strong class="small">Şablonlar (Meta'da onaylatılacak adlar ve diller)</strong>
              {Object.entries(tpl).map(([k, t]) => (
                <div key={k} class="price-box">
                  <div class="row-between"><strong class="small">{t.label}</strong><Btn size="sm" variant="ghost" icon="copy" onClick={() => copyText(t.body, toast)}>Metni kopyala</Btn></div>
                  <div class="tpl-grid"><Field label="Şablon adı"><Input value={t.name} onInput={(v) => setTpl({ ...tpl, [k]: { ...t, name: v } })} /></Field><Field label="Dil kodu"><Input value={t.lang} onInput={(v) => setTpl({ ...tpl, [k]: { ...t, lang: v } })} /></Field></div>
                  <div class="wa-msg small">{t.body}</div>
                </div>
              ))}
              <div><Btn size="sm" busy={busy} onClick={saveTpl}>Şablon adlarını kaydet</Btn></div>
            </div>
          ) : null}
        </div>
      </Card>
    </>
  );
}

export function SessionsCard({ userId }) {
  const [d, reload] = useLoad(() => api.get('/api/admin/sessions?userId=' + encodeURIComponent(userId)), [userId]);
  const [busy, run] = useBusy();
  const list = (d && d.sessions) || [];
  const kill = (ref) => run(async () => { await api.post('/api/admin/sessions/revoke', { ref }); toast('Oturum kapatıldı.'); reload(); });
  const killAll = () => run(async () => { const ok = await confirmDialog({ title: 'Tüm oturumlar kapatılsın mı?', message: 'Kullanıcı tüm cihazlarda yeniden giriş yapmak zorunda kalır.', confirmLabel: 'Kapat' }); if (!ok) return; await api.post('/api/admin/sessions/revoke', { userId }); toast('Oturumlar kapatıldı.'); reload(); });
  return (
    <Card title="Açık oturumlar" sub="Cihaz ve son etkinlik" actions={list.length ? <Btn size="sm" variant="ghost" busy={busy} onClick={killAll}>Tümünü kapat</Btn> : null}>
      {list.length ? (
        <ul class="issue-list small">
          {list.map((x) => <li key={x.ref}><Icon name="lock" size={13} />{fmtDateTime(x.lastSeen)} · {x.mode === 'admin' ? 'Yönetici paneli' : 'Personel bağlantısı'}{x.pending ? ' · doğrulama bekliyor' : ''} · {x.ip || '—'} · <span class="muted">{String(x.userAgent || '').slice(0, 60)}</span> <button class="link-btn" onClick={() => kill(x.ref)}>Kapat</button></li>)}
        </ul>
      ) : <p class="small muted">Açık oturum yok.</p>}
    </Card>
  );
}

export function ServerAccountSecurity({ user }) {
  const [pw, setPw] = useState({ current: '', next: '', next2: '' });
  const [busy, run] = useBusy();
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState(null);
  const [setup, setSetup] = useState(false);
  const change = () => run(async () => { await api.post('/api/auth/password', pw); setPw({ current: '', next: '', next2: '' }); toast('Şifreniz değiştirildi; diğer cihazlardaki oturumlar kapatıldı.'); });
  const regen = () => run(async () => { const r = await api.post('/api/auth/2fa/codes', { code }); setCodes(r.backupCodes); setCode(''); });
  const off = () => run(async () => { const password = pw.current; await api.post('/api/auth/2fa/disable', { code, password }); toast('İki aşamalı doğrulama kapatıldı.'); setCode(''); });
  const on = user.twoFA && user.twoFA.enabled;
  return (
    <div class="split">
      <Card title="Şifre değiştir">
        <div class="stack-sm">
          <Field label="Mevcut şifre"><Input type="password" value={pw.current} onInput={(v) => setPw({ ...pw, current: v })} autoComplete="current-password" /></Field>
          <Field label="Yeni şifre" hint="En az 8 karakter, harf ve rakam"><Input type="password" value={pw.next} onInput={(v) => setPw({ ...pw, next: v })} autoComplete="new-password" /></Field>
          <Field label="Yeni şifre (tekrar)"><Input type="password" value={pw.next2} onInput={(v) => setPw({ ...pw, next2: v })} autoComplete="new-password" /></Field>
          <div><Btn busy={busy} onClick={change}>Şifreyi değiştir</Btn></div>
        </div>
      </Card>
      {user.role === 'admin' ? (
        <Card title="İki aşamalı doğrulama" sub="Yönetici girişinde doğrulayıcı uygulama kodu" actions={on ? <Pill tone="ok" icon="shield">Açık</Pill> : <Pill tone="warn">Kapalı</Pill>}>
          {codes ? (
            <Notice tone="ok" title="Yeni yedek kodlar (bir kez gösterilir)"><div class="codebox">{codes.join('   ')}</div>Eski yedek kodlar artık geçersiz.<div style={{ marginTop: '8px' }}><Btn size="sm" variant="secondary" icon="copy" onClick={() => copyText(codes.join('\n'), toast)}>Kopyala</Btn></div></Notice>
          ) : on && !setup ? (
            <div class="stack-sm">
              <p class="small">Girişte şifreden sonra 6 haneli kod istenir. Telefon değiştiyse "Yeni cihaza taşı" ile yeniden kurun.</p>
              <Field label="Doğrulayıcı uygulamadaki güncel kod"><Input value={code} onInput={setCode} inputMode="numeric" maxLength={6} /></Field>
              <div class="row">
                <Btn size="sm" variant="secondary" busy={busy} disabled={code.length !== 6} onClick={regen}>Yedek kodları yenile</Btn>
                <Btn size="sm" variant="ghost" onClick={() => setSetup(true)}>Yeni cihaza taşı</Btn>
                {!app.caps.requireAdmin2fa ? <Btn size="sm" variant="ghost" busy={busy} disabled={code.length !== 6 || !pw.current} onClick={off} title="Mevcut şifre alanını da doldurun">Kapat</Btn> : null}
              </div>
            </div>
          ) : <TwoFactorSetup required={false} onDone={() => { setSetup(false); toast('İki aşamalı doğrulama kuruldu.'); }} />}
        </Card>
      ) : null}
    </div>
  );
}

// İşlem geçmişi: sunucuda süzülür; eski kayıtlar sayfalanarak gelir
export function useServerAudit(query) {
  const [rows, setRows] = useState(null);
  const key = JSON.stringify(query);
  useEffect(() => {
    if (!app.server) return undefined;
    let live = true;
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString();
    api.get('/api/audit?' + qs).then((r) => { if (live) setRows(r.entries); }).catch((e) => { if (live) { setRows([]); toast(e.message, 'bad'); } });
    return () => { live = false; };
  }, [key]);
  return rows;
}

// Kabul senaryolarını sunucuda (ayrı iş parçacığında) çalıştırma
export async function runServerAcceptance() { const r = await api.post('/api/admin/acceptance'); return r.results; }
export { fmtPhone };
