import { useState } from 'preact/hooks';
import { app } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, DateInput, Table, Card, Pill, Money, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, KV } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { can, isAdmin } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { rateFor, RATE_TYPES, FX_CURRENCIES, convert, ratesOf } from '../engine/fx.js';
import { fmtDate, fmtDateTime, fmtRate, fmtMoney, todayISO, addDays, CURRENCIES, weekdayTR } from '../util.js';

function ManualRate({ close }) {
  const [f, setF] = useState({ currency: 'USD', date: todayISO(), unit: 1, ForexBuying: null, ForexSelling: null, BanknoteBuying: null, BanknoteSelling: null, source: '', reason: '' });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const save = () => run(async () => { await ops.addManualRate(app.store, app.user, f); toast('Manuel kur kaydedildi; kaynak ve gerekçe saklandı.'); close(); });
  return (
    <ModalFrame title="Manuel kur girişi" sub="Yalnızca TCMB verisi alınamadığında; kaynak ve gerekçe zorunlu. Kayıtlı TCMB kurları değiştirilemez." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Para birimi"><Select value={f.currency} onChange={set('currency')} options={FX_CURRENCIES} /></Field>
        <Field label="Kur tarihi" hint="Bu tarih bir sonraki günün işlemlerinde kullanılır"><DateInput value={f.date} max={todayISO()} onChange={set('date')} /></Field>
        <Field label="Birim"><NumInput value={f.unit} onChange={set('unit')} /></Field>
        <Field label="Döviz alış"><NumInput value={f.ForexBuying} onChange={set('ForexBuying')} /></Field>
        <Field label="Döviz satış"><NumInput value={f.ForexSelling} onChange={set('ForexSelling')} /></Field>
        <Field label="Efektif alış"><NumInput value={f.BanknoteBuying} onChange={set('BanknoteBuying')} /></Field>
        <Field label="Efektif satış"><NumInput value={f.BanknoteSelling} onChange={set('BanknoteSelling')} /></Field>
        <Field label="Kaynak" required className="wide"><Input value={f.source} onInput={set('source')} placeholder="Ör. TCMB web sitesi ekran görüntüsü, banka kuru" /></Field>
        <Field label="Gerekçe" required className="wide"><Input value={f.reason} onInput={set('reason')} placeholder="Ör. TCMB bağlantı hatası" /></Field>
      </div>
    </ModalFrame>
  );
}

export function FxPage() {
  const store = app.store;
  const u = app.user;
  const T = todayISO();
  const st = store.settings();
  const [busy, run] = useBusy();
  const [cv, setCv] = useState({ amount: 1000, from: 'USD', to: 'TRY', date: T });
  const canManage = isAdmin(u) || can(u, 'fin.manage');
  const dates = [...new Set(store.all('fxRates').map((r) => r.date))].sort().reverse();
  const byKey = new Map(store.all('fxRates').map((r) => [r.currency + '_' + r.date, r]));
  const events = store.all('fxEvents').sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 20);
  const tryFetch = () => run(async () => {
    const r = await ops.fetchTcmb(store, u);
    if (r.ok) toast(r.message); else toast('TCMB\'ye bağlanılamadı. Hata yöneticiye bildirildi; son yayımlanan kur kullanılmaya devam ediyor. XML dosyasını yükleyebilir veya manuel kur girebilirsiniz.', 'warn', 9000);
  });
  const onXml = (e) => {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!file) return;
    run(async () => { const text = await file.text(); const r = await ops.importTcmb(store, u, text); toast(r.message); });
  };
  const conv = convert(store, Number(cv.amount) || 0, cv.from, cv.to, cv.date);
  return (
    <div class="stack">
      <PageHead title="TCMB kurları" sub="Her kur ait olduğu tarih ve kur türüyle saklanır. Günlük güncelleme geçmiş kayıtların kurlarını değiştirmez." actions={canManage ? <>
        <Btn variant="secondary" icon="refresh" busy={busy} onClick={tryFetch}>TCMB'den güncelle</Btn>
        <label class="btn btn-secondary" style={{ position: 'relative' }}><Icon name="upload" /><span>TCMB XML yükle</span><input type="file" accept=".xml,text/xml" onChange={onXml} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
        <Btn icon="plus" onClick={() => openModal((close) => <ManualRate close={close} />, { size: 'lg' })}>Manuel kur</Btn>
      </> : null} />
      <div class="split">
        <Card title={`Bugün (${fmtDate(T)} ${weekdayTR(T)}) işlemlerde kullanılan kur`} sub={`Kur türü: ${RATE_TYPES[st.fx.rateType]} · kur alma zamanı: bir gün önceki kur`}>
          <div class="stack-sm">
            {FX_CURRENCIES.map((c) => { const r = rateFor(store, c, T); return (
              <div key={c} class="price-line"><span><strong>{c}</strong> {r ? <span class="muted small">· {fmtDate(r.rateDate)} {r.source === 'TCMB' ? 'TCMB' : 'manuel'}{r.rateDate !== addDays(T, -1) ? ' · son yayımlanan' : ''}</span> : null}</span>{r ? <strong class="tnum">{fmtRate(r.rate)}</strong> : <Pill tone="bad">kur yok</Pill>}</div>
            ); })}
            <p class="small muted">İlgili günün kuru henüz yayımlanmamışsa veya tatil nedeniyle veri yoksa son yayımlanan kur kullanılır ve gerçek kur tarihi gösterilir. Kur bulunamazsa sıfır kabul edilmez.</p>
          </div>
        </Card>
        <Card title="Kur çevirici">
          <div class="form-grid">
            <Field label="Tutar"><NumInput value={cv.amount} onChange={(v) => setCv({ ...cv, amount: v })} /></Field>
            <Field label="Kaynak"><Select value={cv.from} onChange={(v) => setCv({ ...cv, from: v })} options={CURRENCIES} /></Field>
            <Field label="Hedef"><Select value={cv.to} onChange={(v) => setCv({ ...cv, to: v })} options={CURRENCIES} /></Field>
            <Field label="İşlem tarihi"><DateInput value={cv.date} onChange={(v) => setCv({ ...cv, date: v || T })} /></Field>
          </div>
          <div class="price-box" style={{ marginTop: '10px' }}>{conv ? <><div class="statement-bal"><Money v={conv.amount} cur={cv.to} /></div><span class="small muted">Çapraz kur {fmtRate(conv.rate)} · kur tarihi {fmtDate(conv.rateDate)}</span></> : <span class="small" style={{ color: 'var(--bad)' }}>Bu tarih için kur yok.</span>}</div>
        </Card>
      </div>
      <Card title="Kayıtlı kurlar" sub="Alış / satış (döviz)" pad={false}>
        <Table className="keep" rows={dates} keyOf={(d) => d} dense empty={<Empty title="Kur yok" />} columns={[
          { key: 'd', label: 'Tarih', render: (d) => <span class="nowrap">{fmtDate(d)} <span class="muted small">{weekdayTR(d)}</span></span> },
          ...FX_CURRENCIES.map((c) => ({ key: c, label: c, align: 'right', render: (d) => { const r = byKey.get(c + '_' + d); return r ? <span class="tnum">{fmtRate(r.ForexBuying)} / {fmtRate(r.ForexSelling)}</span> : '—'; } })),
          { key: 's', label: 'Kaynak', render: (d) => { const r = byKey.get('USD_' + d) || byKey.get('EUR_' + d); return r ? (r.source === 'TCMB' ? <Pill tone="ok">TCMB</Pill> : <Pill tone="warn" title={`${r.sourceNote} – ${r.reason}`}>Manuel</Pill>) : null; } },
        ]} />
      </Card>
      <Card title="Kur olayları" sub="Bağlantı hatası ile yeni kur yayımlanmaması ayrı kaydedilir">
        {events.length ? <ul class="issue-list">{events.map((e) => <li key={e.id} class={e.type === 'connection-error' ? 'issue-err' : e.type === 'not-published' ? 'issue-warn' : 'issue-ok'}><Icon name={e.type === 'connection-error' ? 'alert' : e.type === 'not-published' ? 'clock' : 'check'} size={15} /><span><strong>{({ 'connection-error': 'Bağlantı hatası', 'not-published': 'Yeni kur yok', import: 'İçe aktarıldı', manual: 'Manuel giriş' })[e.type] || e.type}</strong> · {fmtDateTime(e.ts)}<span class="block small">{e.message}</span></span></li>)}</ul> : <p class="muted">Kayıt yok.</p>}
        <p class="small muted" style={{ marginTop: '10px' }}>{app.server ? 'Sunucu her iş günü 09:05, 15:40, 16:10 ve 17:10\'da (Türkiye saati) TCMB\'den kuru alır, eksik günleri arşivden tamamlar. Bağlantı hatası yöneticiye bildirilir; tatil gibi yayın olmayan günler hata sayılmaz.' : 'Canlı kurulumda sunucu her gün TCMB\'den kuru alır. Bu panel tarayıcıda çalıştığı için doğrudan bağlantı engellenebilir; o durumda TCMB\'nin today.xml dosyası yüklenebilir.'}</p>
      </Card>
    </div>
  );
}
