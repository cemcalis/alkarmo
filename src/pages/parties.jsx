import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Table, Card, Pill, Money, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, KV, Notice, ChannelPill, StatusPill, PayPill, CurrencyAmounts, IconBtn } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { nameOf, guestOf, firstDate, resStatus, visibleRes, exportSheets, svcMain } from '../ui/data.js';
import { can, isAdmin, canSeeRes, canSeeCustomer } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { linesFor, balancesOf, resFinance, restOf, KIND_LABEL, PAYMENT_KINDS } from '../engine/finance.js';
import { fmtDate, fmtMoney, fmtRate, matches, COUNTRIES, CITIES, LANGUAGES, CURRENCIES, fmtPhone, round2, todayISO, EPS, CUR_LABEL } from '../util.js';
import { paymentModal } from './finance.jsx';

// ---------- Cari ekstre ----------
export function Statement({ type, id, title }) {
  const store = app.store;
  const u = app.user;
  let lines = linesFor(store, type, id);
  if (!can(u, 'fin.view')) lines = lines.filter((l) => !l.resId || canSeeRes(u, store.get('reservations', l.resId)));
  const curs = [...new Set(lines.map((l) => l.currency))];
  const [cur, setCur] = useState(curs[0] || null);
  const c = cur && curs.includes(cur) ? cur : curs[0];
  const rows = [];
  let run = 0;
  for (const l of lines.filter((x) => x.currency === c)) { run = round2(run + l.amount); rows.push({ ...l, run }); }
  const bal = balancesOf(lines);
  const label = (v) => (Math.abs(v) < EPS ? 'Kapalı' : v > 0 ? (type === 'supplier' ? 'Tedarikçiden alacağımız' : 'Alacağımız (taraf borçlu)') : (type === 'supplier' ? 'Tedarikçiye borcumuz' : type === 'agency' ? 'Acenteye borcumuz / avans' : 'Müşteriye borcumuz / avans'));
  const doExport = () => exportSheets(`ekstre-${(title || id).replace(/\s+/g, '-')}-${todayISO()}.xlsx`, curs.map((cc) => {
    let r2 = 0;
    return { name: `${cc} ekstre`, title: `${title || ''} cari ekstre – ${cc}`, note: 'Borç: taraf FTS\'ye borçlanır. Alacak: FTS\'nin tarafa borcu artar veya taraf ödeme yaptı.', columns: [{ label: 'Tarih', width: 12 }, { label: 'Belge', width: 14 }, { label: 'İşlem', width: 40 }, { label: 'Rezervasyon', width: 16 }, { label: 'Borç', type: 'money' }, { label: 'Alacak', type: 'money' }, { label: 'Bakiye', type: 'money' }, { label: 'TL karşılığı', type: 'money' }, { label: 'Kur', width: 10 }],
      rows: lines.filter((l) => l.currency === cc).map((l) => { r2 = round2(r2 + l.amount); return [fmtDate(l.date), l.paymentNo || '', l.label, l.resNo || (l.resId && (store.get('reservations', l.resId) || {}).no) || '', l.amount > 0 ? l.amount : null, l.amount < 0 ? -l.amount : null, r2, l.try, l.fx ? l.fx.rate : null]; }) };
  }));
  if (!lines.length) return <Empty icon="wallet" title="Cari hareket yok" text="Satış, tahsilat veya ödeme kaydı oluştuğunda burada görünür." />;
  return (
    <div class="stack">
      <div class="row-between">
        <div class="row">{Object.entries(bal).map(([cc, b]) => (
          <button key={cc} class={'stat' + (cc === c ? ' stat-accent' : '') + ' clickable'} style={{ minWidth: '180px' }} onClick={() => setCur(cc)}>
            <div class="stat-label">{CUR_LABEL[cc] || cc} bakiye</div>
            <div class="statement-bal"><Money v={Math.abs(b.balance)} cur={cc} /></div>
            <div class="stat-sub">{label(b.balance)}</div>
          </button>
        ))}</div>
        {can(u, 'export') ? <Btn variant="secondary" icon="download" onClick={doExport}>Excel</Btn> : null}
      </div>
      <Table rows={rows} keyOf={(l) => l.id} dense columns={[
        { key: 'd', label: 'Tarih', render: (l) => <span class="nowrap">{fmtDate(l.date)}</span> },
        { key: 'k', label: 'İşlem', render: (l) => <span>{l.label}{l.paymentNo ? <span class="muted small block">{l.paymentNo}</span> : null}{l.correction ? <span class="muted small block">Düzeltme kaydı</span> : null}</span> },
        { key: 'r', label: 'Rezervasyon', render: (l) => (l.resId ? <a href={'#rez-' + l.resId} class="resno">{l.resNo || (store.get('reservations', l.resId) || {}).no}</a> : <span class="muted small">Avans</span>) },
        { key: 'b', label: 'Borç', align: 'right', render: (l) => (l.amount > 0 ? <Money v={l.amount} cur={l.currency} /> : '') },
        { key: 'a', label: 'Alacak', align: 'right', render: (l) => (l.amount < 0 ? <Money v={-l.amount} cur={l.currency} /> : '') },
        { key: 'run', label: 'Bakiye', align: 'right', render: (l) => <Money v={l.run} cur={l.currency} strong /> },
        { key: 'fx', label: 'TL karşılığı', align: 'right', render: (l) => (l.currency === 'TRY' ? '' : l.try != null ? <span class="small"><Money v={l.try} cur="TRY" /><span class="muted block tiny">{fmtRate(l.fx.rate)} · {fmtDate(l.fx.rateDate)}</span></span> : <Pill tone="warn">kur yok</Pill>) },
      ]} />
    </div>
  );
}

// ---------- Müşteri seçici ----------
export function CustomerPickerList({ onPick }) {
  const store = app.store;
  const u = app.user;
  const [q, setQ] = useState('');
  const list = store.filter('customers', (c) => canSeeCustomer(u, store, c) && (!q || matches([c.fullName, c.phone, c.whatsapp, c.email, c.country].join(' '), q))).slice(0, 8);
  return (
    <div class="stack-sm">
      <input class="inp" type="search" placeholder="Ad, telefon veya e-posta ile ara" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Müşteri ara" />
      <div class="stack-sm">
        {list.map((c) => (
          <button key={c.id} class="gsearch-item" style={{ border: '1px solid var(--line)' }} onClick={() => onPick(c)}>
            <Icon name="user" /><span class="gs-main"><strong>{c.fullName}</strong><span class="muted small"> · {[fmtPhone(c.phone), c.email, c.country].filter(Boolean).join(' · ')}</span></span>
          </button>
        ))}
        {!list.length ? <p class="muted small">Eşleşen kayıt yok. "Yeni kayıt" seçeneğiyle oluşturun.</p> : null}
      </div>
    </div>
  );
}

// ---------- Modallar ----------
export function AgencyModal({ close, agency, onSaved }) {
  const store = app.store;
  const [f, setF] = useState(() => agency ? JSON.parse(JSON.stringify(agency)) : { code: '', title: '', country: 'Almanya', city: '', phone: '', email: '', contacts: [{ name: '', title: '', phone: '', email: '' }], invoice: { title: '', taxOffice: '', taxNo: '', address: '' }, paymentTerms: '', responsibleId: null, active: true });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const setInv = (k) => (v) => setF({ ...f, invoice: { ...(f.invoice || {}), [k]: v } });
  const setC = (i, k) => (v) => { const c = [...(f.contacts || [])]; c[i] = { ...c[i], [k]: v }; setF({ ...f, contacts: c }); };
  const save = () => run(async () => { const a = await ops.saveAgency(store, app.user, { ...f, contacts: (f.contacts || []).filter((c) => c.name || c.phone || c.email) }); toast(`${a.title} kaydedildi.`); onSaved && onSaved(a); close(); });
  return (
    <ModalFrame title={agency ? 'Acente bilgileri' : 'Yeni acente'} sub="Acente tanımlama, değiştirme ve aktif/pasif yapma yalnızca yöneticidedir." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Acente kodu" hint="Boşsa otomatik"><Input value={f.code} onInput={set('code')} /></Field>
        <Field label="Unvan" required className="wide"><Input value={f.title} onInput={set('title')} /></Field>
        <Field label="Ülke"><Select value={f.country} onChange={set('country')} options={COUNTRIES} placeholder="Seçin" /></Field>
        <Field label="Şehir"><Input value={f.city} onInput={set('city')} /></Field>
        <Field label="Telefon"><Input value={f.phone} onInput={set('phone')} inputMode="tel" /></Field>
        <Field label="E-posta"><Input value={f.email} onInput={set('email')} inputMode="email" /></Field>
        <Field label="Ödeme koşulları"><Input value={f.paymentTerms} onInput={set('paymentTerms')} placeholder="Ör. hizmetten 7 gün önce" /></Field>
        <Field label="Sorumlu personel"><Select value={f.responsibleId} onChange={set('responsibleId')} placeholder="Seçin" options={store.filter('users', (x) => x.active !== false).map((x) => [x.id, x.fullName])} /></Field>
        <Field label="Durum"><Select value={f.active === false ? 'no' : 'yes'} onChange={(v) => setF({ ...f, active: v !== 'no' })} options={[['yes', 'Aktif'], ['no', 'Pasif (yeni rezervasyonda seçilemez)']]} /></Field>
      </div>
      <fieldset class="stack-sm">
        <div class="row-between"><strong>Yetkili kişiler</strong><Btn size="sm" variant="ghost" icon="plus" onClick={() => setF({ ...f, contacts: [...(f.contacts || []), { name: '', title: '', phone: '', email: '' }] })}>Kişi ekle</Btn></div>
        {(f.contacts || []).map((c, i) => (
          <div key={i} class="form-grid">
            <Field label="Ad soyad"><Input value={c.name} onInput={setC(i, 'name')} /></Field>
            <Field label="Görev"><Input value={c.title} onInput={setC(i, 'title')} /></Field>
            <Field label="Telefon"><Input value={c.phone} onInput={setC(i, 'phone')} /></Field>
            <Field label="E-posta"><Input value={c.email} onInput={setC(i, 'email')} /></Field>
          </div>
        ))}
      </fieldset>
      <fieldset class="form-grid">
        <Field label="Fatura unvanı" className="wide"><Input value={f.invoice && f.invoice.title} onInput={setInv('title')} /></Field>
        <Field label="Vergi dairesi"><Input value={f.invoice && f.invoice.taxOffice} onInput={setInv('taxOffice')} /></Field>
        <Field label="Vergi no"><Input value={f.invoice && f.invoice.taxNo} onInput={setInv('taxNo')} /></Field>
        <Field label="Fatura adresi" className="wide"><Input value={f.invoice && f.invoice.address} onInput={setInv('address')} /></Field>
      </fieldset>
    </ModalFrame>
  );
}
export function CustomerModal({ close, customer, onSaved }) {
  const store = app.store;
  const [f, setF] = useState(() => customer ? JSON.parse(JSON.stringify(customer)) : { fullName: '', pax: null, phone: '', whatsapp: '', email: '', country: null, language: null, invoice: { title: '', taxOffice: '', taxNo: '', address: '' }, note: '' });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const setInv = (k) => (v) => setF({ ...f, invoice: { ...(f.invoice || {}), [k]: v } });
  const dups = ops.findDuplicateCustomers(store, f);
  const save = (allowDuplicate) => run(async () => { const c = await ops.saveCustomer(store, app.user, f, { allowDuplicate }); toast(`${c.fullName} kaydedildi.`); onSaved && onSaved(c); close(); });
  return (
    <ModalFrame title={customer ? 'Müşteri bilgileri' : 'Yeni B2C müşteri'} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn>{dups.length ? <Btn variant="secondary" busy={busy} onClick={() => save(true)}>Yine de kaydet</Btn> : null}<Btn busy={busy} disabled={dups.length > 0} onClick={() => save(false)}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Ad soyad" required className="wide"><Input value={f.fullName} onInput={set('fullName')} /></Field>
        <Field label="Telefon" hint="Ülke koduyla"><Input value={f.phone} onInput={set('phone')} inputMode="tel" /></Field>
        <Field label="WhatsApp" hint="Boşsa telefon kullanılır"><Input value={f.whatsapp} onInput={set('whatsapp')} inputMode="tel" /></Field>
        <Field label="E-posta"><Input value={f.email} onInput={set('email')} inputMode="email" /></Field>
        <Field label="Pax"><NumInput value={f.pax} onChange={set('pax')} /></Field>
        <Field label="Ülke"><Select value={f.country} onChange={set('country')} options={COUNTRIES} placeholder="Seçin" /></Field>
        <Field label="Tercih edilen dil"><Select value={f.language} onChange={set('language')} options={LANGUAGES} placeholder="Seçin" /></Field>
        <Field label="Fatura unvanı"><Input value={f.invoice && f.invoice.title} onInput={setInv('title')} /></Field>
        <Field label="Vergi no / TCKN"><Input value={f.invoice && f.invoice.taxNo} onInput={setInv('taxNo')} /></Field>
        <Field label="Fatura adresi" className="wide"><Input value={f.invoice && f.invoice.address} onInput={setInv('address')} /></Field>
        {isAdmin(app.user) ? <Field label="Sorumlu personel" hint="Müşteriyi görebilecek ve rezervasyonunu girebilecek satış personeli"><Select value={f.ownerId || app.user.id} onChange={set('ownerId')} options={app.store.filter('users', (x) => x.active !== false).map((x) => [x.id, x.fullName])} /></Field> : null}
        <Field label="Not" className="wide"><Textarea rows={2} value={f.note} onInput={set('note')} /></Field>
      </div>
      {dups.length ? <Notice tone="warn" title="Olası mükerrer kayıt">Bu telefon veya e-posta ile kayıtlı: {dups.map((d) => d.fullName).join(', ')}. Ad tek başına eşleştirmede kullanılmaz.</Notice> : null}
    </ModalFrame>
  );
}
export function ConciergeModal({ close, item }) {
  const [f, setF] = useState(() => item ? { ...item } : { fullName: '', hotel: '', phone: '', email: '', active: true, note: '' });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const save = () => run(async () => { await ops.saveConcierge(app.store, app.user, f); toast('Konsiyerj kaydedildi.'); close(); });
  return (
    <ModalFrame title={item ? 'Konsiyerj bilgileri' : 'Yeni konsiyerj'} sub="Personel yeni isim yazamaz; yalnızca bu listedeki aktif kayıtlardan seçer." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Ad soyad" required><Input value={f.fullName} onInput={set('fullName')} /></Field>
        <Field label="Bağlı otel / işletme"><Input value={f.hotel} onInput={set('hotel')} /></Field>
        <Field label="Telefon"><Input value={f.phone} onInput={set('phone')} inputMode="tel" /></Field>
        <Field label="E-posta"><Input value={f.email} onInput={set('email')} /></Field>
        <Field label="Durum"><Select value={f.active === false ? 'no' : 'yes'} onChange={(v) => setF({ ...f, active: v !== 'no' })} options={[['yes', 'Aktif'], ['no', 'Pasif']]} /></Field>
        <Field label="Not" className="wide"><Input value={f.note} onInput={set('note')} /></Field>
      </div>
    </ModalFrame>
  );
}
export function SupplierModal({ close, item }) {
  const [f, setF] = useState(() => item ? JSON.parse(JSON.stringify(item)) : { code: '', title: '', types: ['hotel'], city: 'Antalya', contact: '', phone: '', email: '', invoice: { title: '', taxOffice: '', taxNo: '', address: '' }, paymentTerms: '', currencies: ['EUR'], active: true });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const toggle = (k, v) => setF({ ...f, [k]: (f[k] || []).includes(v) ? f[k].filter((x) => x !== v) : [...(f[k] || []), v] });
  const save = () => run(async () => { await ops.saveSupplier(app.store, app.user, f); toast('Tedarikçi kaydedildi.'); close(); });
  return (
    <ModalFrame title={item ? 'Tedarikçi bilgileri' : 'Yeni tedarikçi'} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Kod"><Input value={f.code} onInput={set('code')} /></Field>
        <Field label="Unvan" required className="wide"><Input value={f.title} onInput={set('title')} /></Field>
        <div class="field wide"><label>Hizmet türü</label><div class="row">{[['hotel', 'Otel'], ['transfer', 'Transfer'], ['tour', 'Tur']].map(([k, l]) => <Check key={k} checked={(f.types || []).includes(k)} onChange={() => toggle('types', k)} label={l} />)}</div></div>
        <Field label="Şehir"><Select value={f.city} onChange={set('city')} options={CITIES} placeholder="Seçin" /></Field>
        <Field label="Yetkili"><Input value={f.contact} onInput={set('contact')} /></Field>
        <Field label="Telefon"><Input value={f.phone} onInput={set('phone')} /></Field>
        <Field label="E-posta"><Input value={f.email} onInput={set('email')} /></Field>
        <Field label="Ödeme koşulları"><Input value={f.paymentTerms} onInput={set('paymentTerms')} /></Field>
        <div class="field"><label>Para birimleri</label><div class="row">{CURRENCIES.map((c) => <Check key={c} checked={(f.currencies || []).includes(c)} onChange={() => toggle('currencies', c)} label={c} />)}</div></div>
        <Field label="Fatura unvanı" className="wide"><Input value={f.invoice && f.invoice.title} onInput={(v) => setF({ ...f, invoice: { ...f.invoice, title: v } })} /></Field>
        <Field label="Vergi dairesi"><Input value={f.invoice && f.invoice.taxOffice} onInput={(v) => setF({ ...f, invoice: { ...f.invoice, taxOffice: v } })} /></Field>
        <Field label="Vergi no"><Input value={f.invoice && f.invoice.taxNo} onInput={(v) => setF({ ...f, invoice: { ...f.invoice, taxNo: v } })} /></Field>
        <Field label="Durum"><Select value={f.active === false ? 'no' : 'yes'} onChange={(v) => setF({ ...f, active: v !== 'no' })} options={[['yes', 'Aktif'], ['no', 'Pasif']]} /></Field>
      </div>
    </ModalFrame>
  );
}

function BalanceCell({ type, id }) {
  const b = balancesOf(linesFor(app.store, type, id));
  const ent = Object.entries(b).filter(([, v]) => Math.abs(v.balance) > EPS);
  if (!ent.length) return <span class="muted small">Kapalı</span>;
  return <span class="cur-stack">{ent.map(([c, v]) => <span key={c} class="small"><Money v={Math.abs(v.balance)} cur={c} /> <span class="muted">{v.balance > 0 ? (type === 'supplier' ? 'alacak' : 'alacağımız') : 'borcumuz'}</span></span>)}</span>;
}

// ---------- Listeler ----------
export function Customers() {
  const store = app.store;
  const u = app.user;
  const [q, setQ] = useState('');
  const rows = store.filter('customers', (c) => canSeeCustomer(u, store, c) && (!q || matches([c.fullName, c.phone, c.email, c.country].join(' '), q)));
  rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'tr'));
  return (
    <div class="stack">
      <PageHead title="Müşteriler" sub="B2C müşteriler ve B2B misafirleri. Mükerrer kontrolü telefon ve e-posta ile yapılır." actions={can(u, 'customers.manage') ? <Btn icon="plus" onClick={() => openModal((close) => <CustomerModal close={close} />, { size: 'lg' })}>Yeni müşteri</Btn> : null} />
      <input class="inp" type="search" placeholder="Ad, telefon, e-posta veya ülke ara" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Müşteri ara" style={{ maxWidth: '420px' }} />
      <Table rows={rows} onRow={(c) => navigate('musteri-' + c.id)} empty={<Empty icon="user" title="Müşteri yok" />} columns={[
        { key: 'n', label: 'Ad soyad', render: (c) => <strong>{c.fullName}</strong> },
        { key: 'p', label: 'Telefon / WhatsApp', render: (c) => fmtPhone(c.whatsapp || c.phone) || '—' },
        { key: 'e', label: 'E-posta', render: (c) => c.email || '—' },
        { key: 'c', label: 'Ülke · dil', render: (c) => [c.country, c.language].filter(Boolean).join(' · ') || '—' },
        { key: 'r', label: 'Rezervasyon', align: 'right', render: (c) => store.filter('reservations', (r) => r.customerId === c.id && canSeeRes(u, r)).length },
        can(u, 'fin.view') ? { key: 'b', label: 'Bakiye', align: 'right', render: (c) => <BalanceCell type="customer" id={c.id} /> } : null,
      ].filter(Boolean)} />
    </div>
  );
}

function PartyCard({ type, item, title, sub, info, actions, extraTabs = [] }) {
  const store = app.store;
  const u = app.user;
  const [tab, setTab] = useState('res');
  const field = type === 'agency' ? 'agencyId' : type === 'concierge' ? 'conciergeId' : 'customerId';
  const resList = store.filter('reservations', (r) => r[field] === item.id && canSeeRes(u, r)).sort((a, b) => ((firstDate(a) || '') < (firstDate(b) || '') ? 1 : -1));
  const ids = new Set(resList.map((r) => r.id));
  const docs = store.filter('documents', (d) => ids.has(d.resId));
  const pays = type === 'concierge' ? [] : store.filter('payments', (p) => (p.party && p.party.type === type && p.party.id === item.id) || (p.payerParty && p.payerParty.type === type && p.payerParty.id === item.id));
  return (
    <div class="stack">
      <PageHead back={type === 'agency' ? 'acenteler' : type === 'concierge' ? 'konsiyerjler' : 'musteriler'} title={title} sub={sub} actions={actions} />
      <Card><KV cols={3} items={info} /></Card>
      <Tabs value={tab} onChange={setTab} tabs={[['res', 'Rezervasyonlar', resList.length], ['docs', 'Belgeler', docs.length], type !== 'concierge' ? ['pay', 'Tahsilat ve ödemeler', pays.length] : null, type !== 'concierge' && (can(u, 'fin.view') || type === 'customer') ? ['cari', 'Cari hareketler'] : null, ...extraTabs.map((t) => [t[0], t[1]])]} />
      {tab === 'res' ? <Table rows={resList} onRow={(r) => navigate('rez-' + r.id)} empty={<Empty title="Rezervasyon yok" />} columns={[
        { key: 'no', label: 'No', render: (r) => <span class="resno">{r.no}</span> },
        { key: 'ch', label: 'Kanal', render: (r) => <ChannelPill channel={r.channel} /> },
        { key: 'g', label: 'Misafir', render: (r) => guestOf(r) },
        { key: 'd', label: 'İlk hizmet', render: (r) => fmtDate(firstDate(r)) },
        { key: 's', label: 'Durum', render: (r) => <StatusPill status={resStatus(r)} draft={r.draft} /> },
        { key: 'p', label: 'Ödeme', render: (r) => <PayPill status={resFinance(store, r).payStatus} /> },
        { key: 'a', label: 'Tutar', align: 'right', render: (r) => <Money v={resFinance(store, r).sale} cur={r.currency} /> },
      ]} /> : null}
      {tab === 'docs' ? <Table rows={docs} onRow={(d) => navigate('belgeler')} empty={<Empty title="Belge yok" />} columns={[
        { key: 'n', label: 'Belge no', render: (d) => <span class="resno">{d.no}</span> },
        { key: 't', label: 'Tür', render: (d) => (d.kind === 'voucher' ? `${({ hotel: 'Otel', transfer: 'Transfer', tour: 'Tur' })[d.vtype]} voucher` : d.kind === 'proforma' ? 'Proforma' : 'Invoice') },
        { key: 'r', label: 'Rezervasyon', render: (d) => d.resNo },
        { key: 's', label: 'Durum', render: (d) => (d.status === 'cancelled' ? <Pill tone="bad">İptal</Pill> : d.status === 'converted' ? <Pill tone="muted">Dönüştürüldü</Pill> : <Pill tone="ok">Geçerli</Pill>) },
      ]} /> : null}
      {tab === 'pay' ? <Table rows={pays} empty={<Empty title="Kayıt yok" />} columns={[
        { key: 'd', label: 'Tarih', render: (p) => fmtDate(p.date) },
        { key: 'n', label: 'No', render: (p) => p.no },
        { key: 'k', label: 'Tür', render: (p) => (PAYMENT_KINDS[p.kind] || {}).label + (p.reversalOf ? ' (ters kayıt)' : '') },
        { key: 'a', label: 'Tutar', align: 'right', render: (p) => <Money v={p.amount} cur={p.currency} /> },
        { key: 'm', label: 'Yöntem', render: (p) => p.method || '—' },
      ]} /> : null}
      {tab === 'cari' ? <Statement type={type} id={item.id} title={title} /> : null}
      {extraTabs.map((t) => (tab === t[0] ? <div key={t[0]}>{t[2]}</div> : null))}
    </div>
  );
}
export function CustomerCard({ id }) {
  const store = app.store;
  const c = store.get('customers', id);
  if (!c) return <Empty icon="alert" title="Müşteri bulunamadı" />;
  return <PartyCard type="customer" item={c} title={c.fullName} sub="Müşteri kartı" actions={<>
    {can(app.user, 'fin.collect') || can(app.user, 'fin.manage') ? <Btn variant="secondary" icon="receipt" onClick={() => paymentModal({ kind: 'collection', party: { type: 'customer', id } })}>Tahsilat gir</Btn> : null}
    {can(app.user, 'customers.manage') ? <Btn variant="secondary" icon="edit" onClick={() => openModal((close) => <CustomerModal close={close} customer={c} />, { size: 'lg' })}>Düzenle</Btn> : null}
  </>} info={[['Telefon', fmtPhone(c.phone)], ['WhatsApp', fmtPhone(c.whatsapp)], ['E-posta', c.email], ['Ülke', c.country], ['Dil', c.language], ['Pax', c.pax], ['Fatura', c.invoice && [c.invoice.title, c.invoice.taxNo].filter(Boolean).join(' · ')], ['Kaydı açan', nameOf('user', c.createdBy)], ['Not', c.note]]} />;
}

export function Agencies() {
  const store = app.store;
  const u = app.user;
  const [show, setShow] = useState('active');
  const rows = store.filter('agencies', (a) => (show === 'all' ? true : show === 'passive' ? a.active === false : a.active !== false)).sort((a, b) => a.code.localeCompare(b.code));
  return (
    <div class="stack">
      <PageHead title="Acenteler" sub="B2B rezervasyonda yalnızca buradaki aktif acenteler seçilebilir." actions={isAdmin(u) ? <Btn icon="plus" onClick={() => openModal((close) => <AgencyModal close={close} />, { size: 'lg' })}>Yeni acente</Btn> : null} />
      {!isAdmin(u) ? <Notice>Listede olmayan bir acenteyle çalışılacaksa yöneticinin önce acente kaydını oluşturması gerekir.</Notice> : null}
      <Tabs value={show} onChange={setShow} tabs={[['active', 'Aktif', store.filter('agencies', (a) => a.active !== false).length], ['passive', 'Pasif', store.filter('agencies', (a) => a.active === false).length], ['all', 'Tümü']]} />
      <Table rows={rows} onRow={(a) => navigate('acente-' + a.id)} empty={<Empty icon="building" title="Acente yok" />} columns={[
        { key: 'c', label: 'Kod', render: (a) => <span class="resno">{a.code}</span> },
        { key: 't', label: 'Unvan', render: (a) => <span><strong>{a.title}</strong><span class="muted small block">{[a.city, a.country].filter(Boolean).join(', ')}</span></span> },
        { key: 'k', label: 'Yetkili', render: (a) => (a.contacts && a.contacts[0] ? <span>{a.contacts[0].name}<span class="muted small block">{a.contacts[0].email || a.contacts[0].phone}</span></span> : '—') },
        { key: 'p', label: 'Ödeme koşulu', render: (a) => a.paymentTerms || '—' },
        { key: 'r', label: 'Sorumlu', render: (a) => nameOf('user', a.responsibleId) },
        { key: 's', label: 'Durum', render: (a) => (a.active === false ? <Pill tone="muted">Pasif</Pill> : <Pill tone="ok">Aktif</Pill>) },
        can(u, 'fin.view') ? { key: 'b', label: 'Bakiye', align: 'right', render: (a) => <BalanceCell type="agency" id={a.id} /> } : null,
      ].filter(Boolean)} />
    </div>
  );
}
export function AgencyCard({ id }) {
  const store = app.store;
  const u = app.user;
  const a = store.get('agencies', id);
  const [busy, run] = useBusy();
  if (!a) return <Empty icon="alert" title="Acente bulunamadı" />;
  const toggle = () => run(async () => { await ops.saveAgency(store, u, { ...a, active: a.active === false }); toast(a.active === false ? 'Acente aktif edildi.' : 'Acente pasife alındı: yeni rezervasyonda seçilemez; geçmiş kayıtlar ve cari korunur.'); });
  return <PartyCard type="agency" item={a} title={a.title} sub={`${a.code} · ${a.active === false ? 'Pasif' : 'Aktif'} acente`} actions={<>
    {can(u, 'fin.manage') ? <Btn variant="secondary" icon="receipt" onClick={() => paymentModal({ kind: 'collection', party: { type: 'agency', id } })}>Tahsilat</Btn> : null}
    {can(u, 'fin.manage') ? <Btn variant="secondary" icon="wallet" onClick={() => paymentModal({ kind: 'agency-payment', party: { type: 'agency', id } })}>Acente payı öde</Btn> : null}
    {isAdmin(u) ? <Btn variant="secondary" busy={busy} onClick={toggle}>{a.active === false ? 'Aktif et' : 'Pasife al'}</Btn> : null}
    {isAdmin(u) ? <Btn variant="secondary" icon="edit" onClick={() => openModal((close) => <AgencyModal close={close} agency={a} />, { size: 'lg' })}>Düzenle</Btn> : null}
  </>} info={[['Ülke / şehir', [a.city, a.country].filter(Boolean).join(', ')], ['Telefon', a.phone], ['E-posta', a.email], ['Yetkili kişiler', (a.contacts || []).map((c) => `${c.name}${c.title ? ' (' + c.title + ')' : ''}`).join(', ')], ['Fatura', a.invoice && [a.invoice.title, a.invoice.taxNo, a.invoice.address].filter(Boolean).join(' · ')], ['Ödeme koşulları', a.paymentTerms], ['Sorumlu personel', nameOf('user', a.responsibleId)], ['Durum', a.active === false ? 'Pasif' : 'Aktif']]} />;
}

export function Concierges() {
  const store = app.store;
  const u = app.user;
  const rows = store.all('concierges').sort((a, b) => (a.active === b.active ? a.fullName.localeCompare(b.fullName, 'tr') : a.active === false ? 1 : -1));
  const stats = (k) => {
    const list = store.filter('reservations', (r) => r.channel === 'KONS' && r.conciergeId === k.id && !r.draft);
    const pax = list.reduce((a, r) => a + (r.services || []).filter((s) => s.status !== 'cancelled').reduce((b, s) => b + (Number(s.adults) || 0) + (Number(s.children) || 0), 0), 0);
    return { n: list.length, pax };
  };
  return (
    <div class="stack">
      <PageHead title="Konsiyerjler" sub="Tur satışında talep kaynağı ve Konsiyerj fiyatını belirler; tek başına komisyon veya borç oluşturmaz." actions={isAdmin(u) ? <Btn icon="plus" onClick={() => openModal((close) => <ConciergeModal close={close} />)}>Yeni konsiyerj</Btn> : null} />
      <Table rows={rows} onRow={isAdmin(u) ? (k) => openModal((close) => <ConciergeModal close={close} item={k} />) : undefined} empty={<Empty icon="concierge" title="Konsiyerj yok" />} columns={[
        { key: 'n', label: 'Ad soyad', render: (k) => <strong>{k.fullName}</strong> },
        { key: 'h', label: 'Otel / işletme', render: (k) => k.hotel || '—' },
        { key: 'p', label: 'İletişim', render: (k) => [fmtPhone(k.phone), k.email].filter(Boolean).join(' · ') || '—' },
        { key: 'r', label: 'Tur satışı', align: 'right', render: (k) => { const s = stats(k); return `${s.n} rez. · ${s.pax} kişi`; } },
        { key: 's', label: 'Durum', render: (k) => (k.active === false ? <Pill tone="muted">Pasif</Pill> : <Pill tone="ok">Aktif</Pill>) },
      ]} />
    </div>
  );
}

export function Suppliers() {
  const store = app.store;
  const u = app.user;
  const [type, setType] = useState('all');
  const rows = store.filter('suppliers', (s) => type === 'all' || (s.types || []).includes(type)).sort((a, b) => a.title.localeCompare(b.title, 'tr'));
  return (
    <div class="stack">
      <PageHead title="Tedarikçiler" sub="Otel, transfer ve tur tedarikçileri; cari hesap ve REST mahsubu" actions={isAdmin(u) ? <Btn icon="plus" onClick={() => openModal((close) => <SupplierModal close={close} />, { size: 'lg' })}>Yeni tedarikçi</Btn> : null} />
      <Tabs value={type} onChange={setType} tabs={[['all', 'Tümü', store.count('suppliers')], ['hotel', 'Otel'], ['transfer', 'Transfer'], ['tour', 'Tur']]} />
      <Table rows={rows} onRow={(s) => navigate('tedarikci-' + s.id)} empty={<Empty icon="truck" title="Tedarikçi yok" />} columns={[
        { key: 'c', label: 'Kod', render: (s) => <span class="resno">{s.code || '—'}</span> },
        { key: 't', label: 'Unvan', render: (s) => <span><strong>{s.title}</strong><span class="muted small block">{s.city}</span></span> },
        { key: 'ty', label: 'Hizmet', render: (s) => <span class="row">{(s.types || []).map((t) => <Pill key={t} tone="muted">{({ hotel: 'Otel', transfer: 'Transfer', tour: 'Tur' })[t]}</Pill>)}</span> },
        { key: 'p', label: 'Ödeme koşulu', render: (s) => s.paymentTerms || '—' },
        can(u, 'fin.view') ? { key: 'b', label: 'Bakiye', align: 'right', render: (s) => <BalanceCell type="supplier" id={s.id} /> } : null,
      ].filter(Boolean)} />
    </div>
  );
}
export function SupplierCard({ id }) {
  const store = app.store;
  const u = app.user;
  const s = store.get('suppliers', id);
  const [tab, setTab] = useState('svc');
  if (!s) return <Empty icon="alert" title="Tedarikçi bulunamadı" />;
  const svcs = [];
  for (const r of store.all('reservations')) for (const x of r.services || []) if (x.supplierId === id || (x.rest && x.rest.supplierId === id)) if (canSeeRes(u, r)) svcs.push({ r, s: x });
  const rest = [];
  for (const { r, s: x } of svcs) if (x.type === 'tour' && x.rest && x.rest.has && (x.rest.supplierId || x.supplierId) === id) { const it = restOf(store, r).items.find((i) => i.serviceId === x.id); if (it) rest.push({ r, x, it }); }
  const restTot = {};
  for (const { it } of rest) { const t = (restTot[it.currency] ||= { planned: 0, verified: 0, remaining: 0 }); t.planned = round2(t.planned + it.planned); t.verified = round2(t.verified + it.verified); t.remaining = round2(t.remaining + it.remaining); }
  const bal = balancesOf(linesFor(store, 'supplier', id));
  return (
    <div class="stack">
      <PageHead back="tedarikciler" title={s.title} sub={`${(s.types || []).map((t) => ({ hotel: 'Otel', transfer: 'Transfer', tour: 'Tur' })[t]).join(', ')} tedarikçisi · ${s.city || ''}`} actions={<>
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="wallet" onClick={() => paymentModal({ kind: 'supplier-payment', party: { type: 'supplier', id } })}>Ödeme yap</Btn> : null}
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="receipt" onClick={() => paymentModal({ kind: 'supplier-refund', party: { type: 'supplier', id } })}>İade / alacak tahsil</Btn> : null}
        {isAdmin(u) ? <Btn variant="secondary" icon="edit" onClick={() => openModal((close) => <SupplierModal close={close} item={s} />, { size: 'lg' })}>Düzenle</Btn> : null}
      </>} />
      <Card><KV cols={3} items={[['Yetkili', s.contact], ['Telefon', s.phone], ['E-posta', s.email], ['Ödeme koşulları', s.paymentTerms], ['Para birimleri', (s.currencies || []).join(', ')], ['Fatura', s.invoice && [s.invoice.title, s.invoice.taxNo].filter(Boolean).join(' · ')]]} /></Card>
      <Tabs value={tab} onChange={setTab} tabs={[['svc', 'Hizmetler', svcs.length], ['rest', 'REST', rest.length], can(u, 'fin.view') ? ['cari', 'Cari hareketler'] : null]} />
      {tab === 'svc' ? <Table rows={svcs} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty title="Hizmet yok" />} columns={[
        { key: 'r', label: 'Rezervasyon', render: (x) => <span class="resno">{x.r.no}</span> },
        { key: 's', label: 'Hizmet', render: (x) => svcMain(x.s) },
        { key: 'd', label: 'Tarih', render: (x) => fmtDate(x.s.type === 'hotel' ? x.s.checkIn : x.s.date) },
        { key: 'st', label: 'Durum', render: (x) => <StatusPill status={x.s.status} /> },
        can(u, 'price.cost') || can(u, 'price.tourCost') ? { key: 'c', label: 'Alış', align: 'right', render: (x) => ((x.s.type === 'tour' ? can(u, 'price.tourCost') : can(u, 'price.cost')) ? <Money v={x.s.cost} cur={x.s.costCurrency} /> : '—') } : null,
      ].filter(Boolean)} /> : null}
      {tab === 'rest' ? (
        <div class="stack">
          <div class="row">{Object.entries(restTot).map(([c, t]) => <div key={c} class="stat" style={{ minWidth: '260px' }}><div class="stat-label">REST · {c}</div><div class="small">Planlanan <Money v={t.planned} cur={c} /> · Tahsil edilen <Money v={t.verified} cur={c} /></div><div class="stat-value"><Money v={t.remaining} cur={c} /></div><div class="stat-sub">kalan REST · mahsup sonrası net bakiye: <Money v={(bal[c] || { balance: 0 }).balance} cur={c} signed /></div></div>)}</div>
          <Table rows={rest} keyOf={(x) => x.x.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty title="REST kaydı yok" />} columns={[
            { key: 'r', label: 'Rezervasyon', render: (x) => <span class="resno">{x.r.no}</span> },
            { key: 'g', label: 'Misafir', render: (x) => guestOf(x.r) },
            { key: 'd', label: 'Tur tarihi', render: (x) => fmtDate(x.x.date) },
            { key: 'p', label: 'Planlanan', align: 'right', render: (x) => <Money v={x.it.planned} cur={x.it.currency} /> },
            { key: 'v', label: 'Tahsil edilen', align: 'right', render: (x) => <Money v={x.it.verified} cur={x.it.currency} /> },
            { key: 'k', label: 'Kalan', align: 'right', render: (x) => <Money v={x.it.remaining} cur={x.it.currency} strong /> },
          ]} />
        </div>
      ) : null}
      {tab === 'cari' ? <Statement type="supplier" id={id} title={s.title} /> : null}
    </div>
  );
}
