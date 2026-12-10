import { useState, useEffect, useRef } from 'preact/hooks';
import { app, navigate, saveFile, canDownload } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Table, Card, Pill, Money, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, confirmDialog, promptDialog, Segmented } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { nameOf, guestOf, svcMain } from '../ui/data.js';
import { can, isAdmin } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { invoiceBasis, servicesInOtherInvoices, invoiceModel, invoiceTotals, LANG_NAMES } from '../engine/documents.js';
import { b2bAmounts } from '../engine/finance.js';
import { renderDocCanvas } from '../render/canvasdoc.js';
import { canvasToPdf } from '../render/pdf.js';
import { fmtDate, fmtDateTime, fmtMoney, round2, num, sum, todayISO, waLink, SERVICE_TYPES, EPS } from '../util.js';
import { driverMessage } from '../engine/reminders.js';
import { DriverWa } from './operations.jsx';
import { api } from '../client/api.js';

const VT = { hotel: 'Otel voucher', transfer: 'Transfer voucher', tour: 'Tur voucher' };
export const docTypeLabel = (d) => (d.kind === 'voucher' ? VT[d.vtype] : d.kind === 'proforma' ? 'Proforma' : 'Invoice');

export function openDoc(docId) { openModal((close) => <DocViewer docId={docId} close={close} />, { size: 'xl' }); }

function DocViewer({ docId, close }) {
  const store = app.store;
  const u = app.user;
  const d = store.get('documents', docId);
  const [v, setV] = useState(d ? d.versions.length : 1);
  const [img, setImg] = useState(null);
  const [lazy, setLazy] = useState({});
  const [busy, run] = useBusy();
  const canvasRef = useRef(null);
  const raw = d && d.versions[Math.min(v, d.versions.length) - 1];
  // Sunucu sürümü: eski sürümlerin içeriği istenince yüklenir
  useEffect(() => {
    if (!raw || !raw.lazy || lazy[raw.v]) return;
    api.get(`/api/documents/${encodeURIComponent(d.id)}/versions/${raw.v}`).then((r) => setLazy((m) => ({ ...m, [raw.v]: r.version.model || {} }))).catch((e) => toast(e.message, 'bad'));
  }, [docId, v]);
  const ver = raw && raw.lazy ? (lazy[raw.v] ? { ...raw, model: lazy[raw.v] } : null) : raw;
  const latest = d && v === d.versions.length;
  const model = ver && (d.kind === 'voucher' ? ver.model : { ...invoiceModel(store, d), ...(ver.model || {}), cancelled: d.status === 'cancelled' && latest });
  useEffect(() => {
    let live = true;
    if (!model) return;
    setImg(null);
    renderDocCanvas(model, { superseded: !latest }).then((c) => { if (!live) return; canvasRef.current = c; setImg(c.toDataURL('image/png')); });
    return () => { live = false; };
  }, [docId, v, d && d.versions.length, d && d.status, ver && ver.model ? 1 : 0]);
  if (!d) return <ModalFrame title="Belge bulunamadı" onClose={close} />;
  const res = store.get('reservations', d.resId);
  const base = `${d.no}${latest ? '' : '-s' + v}`;
  const dlPdf = () => run(async () => { const pdf = await canvasToPdf(canvasRef.current); await saveFile(base + '.pdf', pdf, toast); });
  const dlPng = () => run(async () => { const blob = await new Promise((r) => canvasRef.current.toBlob(r, 'image/png')); await saveFile(base + '.png', blob, toast); });
  const setOpt = (patch) => run(async () => { await ops.setVoucherOptions(store, u, d.id, patch); setV(store.get('documents', d.id).versions.length); toast('Belge güncellendi; önceki sürüm geçmişte saklandı.'); });
  const cust = res && store.get('customers', res.customerId);
  const tr = d.kind === 'voucher' && d.vtype === 'transfer' && res ? res.services.find((s) => s.id === d.serviceIds[0]) : null;
  const shareText = res ? `${store.settings().company.brand} · ${docTypeLabel(d)} ${d.no}\nRezervasyon: ${res.no}\nMisafir: ${guestOf(res)}\n${(res.services || []).filter((s) => d.serviceIds && d.serviceIds.includes(s.id)).map((s) => `${SERVICE_TYPES[s.type]}: ${svcMain(s)} · ${fmtDate(s.type === 'hotel' ? s.checkIn : s.date)}`).join('\n')}` : '';
  return (
    <ModalFrame title={`${docTypeLabel(d)} · ${d.no}`} sub={`${d.resNo} · ${latest ? 'Güncel sürüm' : 'Geçmiş sürüm (yalnızca geçmiş kayıtlarda)'} ${ver ? v + '/' + d.versions.length : ''}`} onClose={close}>
      <div class="doc-view">
        <div>{img ? <img class="doc-canvas" src={img} alt={`${docTypeLabel(d)} önizleme`} /> : <div class="loading-screen" style={{ minHeight: '360px' }}><div class="spinner" />Belge hazırlanıyor…</div>}</div>
        <div class="doc-side">
          {d.status === 'cancelled' ? <Notice tone="bad" title="İptal edildi">Belge "İptal edildi" damgasıyla gösterilir.</Notice> : null}
          {d.status === 'converted' ? <Notice title="Invoice'a dönüştürüldü">{d.convertedTo}</Notice> : null}
          <div class="stack-sm">
            <Btn icon="download" onClick={dlPdf} busy={busy} disabled={!img || !canDownload()}>PDF indir</Btn>
            <Btn variant="secondary" icon="download" onClick={dlPng} disabled={!img || !canDownload()}>Fotoğraf (PNG) indir</Btn>
            {!canDownload() ? <p class="small muted">Bu görünümde indirme yok; önizlemeyi basılı tutarak kaydedebilirsiniz.</p> : null}
          </div>
          {d.kind === 'voucher' && latest && d.status !== 'cancelled' ? (
            <div class="stack-sm">
              <Field label="Belge dili"><Segmented value={d.lang} onChange={(l) => setOpt({ lang: l })} name="Dil" options={[['tr', 'Türkçe'], ['en', 'English'], ...(store.settings().docs.arabic ? [['ar', 'العربية']] : [])]} /></Field>
              {can(u, 'docs.priceToggle') ? <Check checked={d.showPrice} onChange={(x) => setOpt({ showPrice: x })} label="Satış fiyatını göster" hint="Alış maliyeti, kâr, acente payı ve tur tedarikçisi hiçbir zaman yazılmaz" /> : <p class="small muted">Satış fiyatı gösterimi: {d.showPrice ? 'açık' : 'kapalı'}</p>}
            </div>
          ) : null}
          <div class="stack-sm">
            <strong class="small">WhatsApp ile gönder</strong>
            {tr && tr.driverPhone ? <DriverWa r={res} s={tr} size="md" label="Şoföre transfer bilgisi" /> : null}
            {cust && (cust.whatsapp || cust.phone) ? <Btn variant="secondary" icon="whatsapp" href={waLink(cust.whatsapp || cust.phone, shareText)}>Müşteriye özet</Btn> : null}
            <p class="tiny muted">{app.server && app.caps.whatsapp ? 'Şoför mesajı otomatik gönderilir; müşteri özeti WhatsApp\'ta açılır. PDF\'i indirip mesaja ekleyebilirsiniz.' : 'WhatsApp mesajı metin olarak açılır; PDF\'i indirip mesaja ekleyebilirsiniz.'}</p>
          </div>
          <div class="stack-sm">
            <strong class="small">Sürüm geçmişi</strong>
            <ul class="version-list">
              {[...d.versions].reverse().map((x) => (
                <li key={x.v}><button class={x.v === v ? 'is-on' : ''} onClick={() => setV(x.v)}><strong>Sürüm {x.v}</strong>{x.v === d.versions.length ? ' · güncel' : ''}<span class="small muted block">{fmtDateTime(x.ts)} · {nameOf('user', x.by, 'Sistem')}</span><span class="small block">{x.reason}</span></button></li>
              ))}
            </ul>
          </div>
          {d.kind === 'proforma' && d.status === 'active' && can(u, 'docs.create') ? <Btn variant="secondary" onClick={() => run(async () => { const inv = await ops.convertProforma(store, u, d.id); toast(`${inv.no} oluşturuldu; yeni satış veya tahsilat kaydı oluşmadı.`); close(); openDoc(inv.id); })}>Invoice'a dönüştür</Btn> : null}
          {d.kind !== 'voucher' && d.status === 'active' && can(u, 'docs.create') ? <Btn variant="ghost" onClick={async () => { const reason = await promptDialog({ title: `${d.no} iptal`, label: 'Gerekçe' }); if (reason) run(async () => { await ops.cancelDocument(store, u, d.id, reason); toast('Belge iptal edildi.'); setV(store.get('documents', d.id).versions.length); }); }}>Belgeyi iptal et</Btn> : null}
          <a href={'#rez-' + d.resId} class="small" onClick={close}>Rezervasyona git</a>
        </div>
      </div>
    </ModalFrame>
  );
}

export function invoiceModal(resId) { openModal((close) => <InvoiceForm close={close} resId={resId} />, { size: 'lg', sticky: true }); }
function InvoiceForm({ close, resId }) {
  const store = app.store;
  const u = app.user;
  const res = store.get('reservations', resId);
  const st = store.settings();
  const b2b = res.channel === 'B2B';
  const [kind, setKind] = useState('invoice');
  const [partyType, setPartyType] = useState(b2b ? res.invoiceParty || (res.payer === 'agency' ? 'agency' : 'agency') : 'customer');
  const [lang, setLang] = useState('tr');
  const mkLines = (pt, r = res) => invoiceBasis(store, r, pt).map((bs) => { const s = r.services.find((x) => x.id === bs.serviceId); return { serviceId: s.id, include: true, description: `${SERVICE_TYPES[s.type]} – ${svcMain(s)} (${fmtDate(s.type === 'hotel' ? s.checkIn : s.date)})`, qty: 1, unitPrice: bs.amount, distributed: bs.distributed }; });
  const [lines, setLines] = useState(() => mkLines(partyType));
  const [discount, setDiscount] = useState(0);
  const [vatRate, setVatRate] = useState(st.finance.vatRate || 0);
  const [notes, setNotes] = useState('');
  const [extra, setExtra] = useState({ description: '', qty: 1, unitPrice: null });
  const [busy, run] = useBusy();
  const used = servicesInOtherInvoices(store, res, kind, null);
  const incl = lines.filter((l) => l.include);
  const totals = invoiceTotals(incl.map((l) => ({ amount: round2((Number(l.qty) || 1) * (num(l.unitPrice) || 0)) })), discount, vatRate, st.finance.vatMode);
  const b = b2b ? b2bAmounts(res, { planned: true }) : null;
  const setL = (i, patch) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const addExtra = () => run(async () => {
    if (!extra.description || !(num(extra.unitPrice) > 0)) throw new Error('Ek hizmet açıklaması ve birim fiyatı girin.');
    const r = JSON.parse(JSON.stringify(store.get('reservations', resId)));
    const s = { ...ops.newService('extra', r), description: extra.description, qty: Number(extra.qty) || 1, unitPrice: num(extra.unitPrice), status: 'confirmed' };
    r.services.push(s); r.baseRev = r.rev;
    await ops.saveReservation(store, u, r, { finalize: true });
    setLines([...lines, { serviceId: s.id, include: true, description: `Ek hizmet – ${s.description}`, qty: s.qty, unitPrice: s.unitPrice }]);
    setExtra({ description: '', qty: 1, unitPrice: null });
    toast('Ek hizmet rezervasyona eklendi ve satış olarak işlendi.');
  });
  const save = (force = false) => run(async () => {
    try {
      const doc = await ops.createInvoice(store, u, { resId, kind, partyType, lang, lines: incl.map((l) => ({ serviceId: l.serviceId, description: l.description, qty: l.qty, unitPrice: l.unitPrice })), discount, vatRate, notes, force });
      toast(`${doc.no} oluşturuldu. Belge satış veya cari borç oluşturmaz.`);
      close(); openDoc(doc.id);
    } catch (e) {
      if (e.details && e.details.duplicates && !force) {
        const ok = await confirmDialog({ title: 'Aynı hizmet başka belgede var', message: e.message + ' Yine de oluşturulsun mu? (Yeni satış veya borç oluşmaz.)', confirmLabel: 'Yine de oluştur' });
        if (ok) return save(true);
        return;
      }
      throw e;
    }
  });
  return (
    <ModalFrame title="Invoice / proforma oluştur" sub={`${res.no} · ${guestOf(res)}`} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={() => save(false)} icon="file">Belgeyi oluştur</Btn></>}>
      <div class="form-grid">
        <Field label="Belge türü"><Segmented value={kind} onChange={setKind} name="Tür" options={[['invoice', 'Invoice'], ['proforma', 'Proforma']]} /></Field>
        {b2b ? <Field label="Belge muhatabı" hint="Hangi tarafa, hangi tutar üzerinden"><Select value={partyType} onChange={(v) => { setPartyType(v); setLines(mkLines(v)); }} options={[['agency', `Acente: ${nameOf('agency', res.agencyId)} (acente satış fiyatı)`], ['customer', `Müşteri: ${nameOf('customer', res.customerId)} (müşteriden alınacak)`]]} /></Field> : <Field label="Belge muhatabı"><Input value={nameOf('customer', res.customerId)} readOnly /></Field>}
        <Field label="Dil"><Select value={lang} onChange={setLang} options={[['tr', 'Türkçe'], ['en', 'English'], ['ar', 'العربية']]} /></Field>
      </div>
      {b2b ? <Notice title="B2B tutarlar ayrı gösterilir">Acenteye satışımız <b>{fmtMoney(b.S, res.currency)}</b> · müşteriden alınacak <b>{fmtMoney(b.C, res.currency)}</b>{b.share > EPS ? <> · acenteye ait fark <b>{fmtMoney(b.share, res.currency)}</b> (FTS satış geliri değildir)</> : null}. Belge satırları seçilen muhatabın tutarıyla oluşur; resmî belge kuralı geliştirme öncesinde netleşecek.</Notice> : null}
      <Table rows={lines} keyOf={(l, i) => (l.serviceId || 'x') + i} dense columns={[
        { key: 'i', label: '', render: (l, i) => <Check checked={l.include} onChange={(x) => setL(i, { include: x })} label="" /> },
        { key: 'd', label: 'Açıklama', render: (l, i) => <span><Input value={l.description} onInput={(x) => setL(i, { description: x })} />{used.has(l.serviceId) ? <span class="small" style={{ color: 'var(--warn)' }}>Bu hizmet {used.get(l.serviceId)} belgesinde var</span> : null}{l.distributed ? <span class="tiny muted block">Paket toplamı hizmetlere orantılı dağıtıldı</span> : null}</span> },
        { key: 'q', label: 'Miktar', render: (l, i) => <div style={{ width: '70px' }}><NumInput value={l.qty} onChange={(x) => setL(i, { qty: x || 1 })} /></div> },
        { key: 'u', label: 'Birim fiyat', render: (l, i) => <div style={{ width: '120px' }}><NumInput value={l.unitPrice} onChange={(x) => setL(i, { unitPrice: x })} /></div> },
        { key: 'a', label: 'Tutar', align: 'right', render: (l) => <Money v={(Number(l.qty) || 1) * (num(l.unitPrice) || 0)} cur={res.currency} /> },
      ]} />
      <Card title="Ücretli ek hizmet" sub="Rezervasyona da hizmet olarak eklenir; yalnızca PDF'te kalan bağımsız tutar olmaz">
        <div class="form-grid">
          <Field label="Açıklama" className="wide"><Input value={extra.description} onInput={(x) => setExtra({ ...extra, description: x })} /></Field>
          <Field label="Miktar"><NumInput value={extra.qty} onChange={(x) => setExtra({ ...extra, qty: x || 1 })} /></Field>
          <Field label={`Birim fiyat (${res.currency})`}><NumInput value={extra.unitPrice} onChange={(x) => setExtra({ ...extra, unitPrice: x })} /></Field>
          <div class="field"><label>&nbsp;</label><Btn variant="secondary" icon="plus" busy={busy} onClick={addExtra}>Ekle</Btn></div>
        </div>
      </Card>
      <div class="form-grid">
        <Field label="İndirim"><NumInput value={discount} onChange={(x) => setDiscount(x || 0)} /></Field>
        {st.finance.vatMode !== 'none' ? <Field label={`KDV % (${st.finance.vatMode === 'inclusive' ? 'dahil' : 'hariç'})`}><NumInput value={vatRate} onChange={(x) => setVatRate(x || 0)} /></Field> : <Field label="KDV"><span class="small muted">Vergi hesaplama yöntemi Ayarlar'da netleştirilecek (şu an kapalı)</span></Field>}
        <Field label="Not" className="wide"><Textarea rows={2} value={notes} onInput={setNotes} /></Field>
      </div>
      <div class="price-box">
        <div class="price-line"><span>Ara toplam</span><Money v={totals.subtotal} cur={res.currency} /></div>
        {totals.discount ? <div class="price-line"><span>İndirim</span><Money v={-totals.discount} cur={res.currency} /></div> : null}
        {totals.vat ? <div class="price-line"><span>KDV</span><Money v={totals.vat} cur={res.currency} /></div> : null}
        <div class="price-line"><strong>Toplam</strong><Money v={totals.total} cur={res.currency} strong /></div>
      </div>
    </ModalFrame>
  );
}

export function Documents() {
  const store = app.store;
  const u = app.user;
  const [tab, setTab] = useState('voucher');
  const [q, setQ] = useState('');
  const all = store.all('documents').filter((d) => { const r = store.get('reservations', d.resId); return r && (isAdmin(u) || can(u, 'res.all') || r.createdBy === u.id || r.responsibleId === u.id); });
  const rows = all.filter((d) => (tab === 'voucher' ? d.kind === 'voucher' : d.kind !== 'voucher') && (!q || `${d.no} ${d.resNo} ${guestOf(store.get('reservations', d.resId) || {})}`.toLocaleLowerCase('tr').includes(q.toLocaleLowerCase('tr')))).sort((a, b) => ((a.ts || a.createdAt) < (b.ts || b.createdAt) ? 1 : -1));
  return (
    <div class="stack">
      <PageHead title="Voucher ve invoice" sub="Belgeler rezervasyon kaydından otomatik dolar; değişiklikte aynı numarada güncellenir, eski sürüm geçmişte kalır." />
      <Tabs value={tab} onChange={setTab} tabs={[['voucher', 'Voucher', all.filter((d) => d.kind === 'voucher').length], ['invoice', 'Invoice ve proforma', all.filter((d) => d.kind !== 'voucher').length]]} />
      <input class="inp" type="search" placeholder="Belge no, rezervasyon no veya misafir" value={q} onInput={(e) => setQ(e.currentTarget.value)} style={{ maxWidth: '420px' }} aria-label="Belge ara" />
      <Table rows={rows} onRow={(d) => openDoc(d.id)} empty={<Empty icon="file" title="Belge yok" text="Rezervasyon detayından voucher veya invoice oluşturun." />} columns={[
        { key: 'n', label: 'Belge no', render: (d) => <span class="resno">{d.no}</span> },
        { key: 't', label: 'Tür', render: (d) => docTypeLabel(d) },
        { key: 'r', label: 'Rezervasyon', render: (d) => <span><span class="resno">{d.resNo}</span><span class="muted small block">{guestOf(store.get('reservations', d.resId) || {})}</span></span> },
        tab === 'invoice' ? { key: 'p', label: 'Muhatap', render: (d) => (d.party ? d.party.name : '—') } : { key: 'l', label: 'Dil', render: (d) => LANG_NAMES[d.lang] || d.lang },
        tab === 'invoice' ? { key: 'a', label: 'Tutar', align: 'right', render: (d) => <Money v={d.total} cur={d.currency} /> } : { key: 'pr', label: 'Fiyat', render: (d) => (d.showPrice ? 'Gösteriliyor' : 'Gizli') },
        { key: 'v', label: 'Sürüm', render: (d) => d.versions.length },
        { key: 's', label: 'Durum', render: (d) => (d.status === 'cancelled' ? <Pill tone="bad">İptal edildi</Pill> : d.status === 'converted' ? <Pill tone="muted">Invoice'a dönüştü</Pill> : <Pill tone="ok">Geçerli</Pill>) },
        { key: 'd', label: 'Son güncelleme', render: (d) => <span class="small">{fmtDateTime(d.versions[d.versions.length - 1].ts)}</span> },
      ]} />
    </div>
  );
}
