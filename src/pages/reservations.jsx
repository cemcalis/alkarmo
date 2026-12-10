import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Table, ChannelPill, StatusPill, PayPill, Money, Btn, Select, DateInput, Empty, PageHead, Pill, Field } from '../ui/kit.jsx';
import { Icon, SVC_ICON } from '../ui/icons.jsx';
import { visibleRes, guestOf, firstDate, resStatus, nameOf, searchRes, exportSheets, svcMain } from '../ui/data.js';
import { can, isAdmin } from '../engine/perms.js';
import { resFinance } from '../engine/finance.js';
import { fmtDate, todayISO, addDays, CHANNEL_SHORT, SERVICE_STATUS, PAY_STATUS, EPS, SERVICE_TYPES } from '../util.js';

export function ResIcons({ r }) {
  const counts = {};
  for (const s of r.services || []) if (s.status !== 'cancelled') counts[s.type] = (counts[s.type] || 0) + 1;
  return <span class="svc-icons">{Object.entries(counts).map(([t, n]) => <span key={t} title={`${SERVICE_TYPES[t]} × ${n}`} class="row" style={{ gap: '1px' }}><Icon name={SVC_ICON[t]} size={16} />{n > 1 ? <span class="tiny">{n}</span> : null}</span>)}</span>;
}
export function Flags({ r }) {
  const f = r.flags || {};
  const u = app.user;
  return (
    <span class="row" style={{ gap: '4px' }}>
      {f.priceChanged && isAdmin(u) ? <Pill tone="violet" icon="tag" title="Satış fiyatı standarttan farklı">Fiyat değişti</Pill> : null}
      {f.tariffMissing ? <Pill tone="bad" icon="alert" title="Tarife bulunamadı">Eksik fiyat</Pill> : null}
      {f.costProposal && (isAdmin(u) || can(u, 'price.tourCost')) ? <Pill tone="warn" title="Yeni maliyet hesaplandı, onay bekliyor">Maliyet kontrolü</Pill> : null}
    </span>
  );
}

export function Reservations() {
  const store = app.store;
  const u = app.user;
  const init = app.listFilter || {};
  app.listFilter = null;
  const [q, setQ] = useState(app.listQuery || '');
  app.listQuery = null;
  const [channel, setChannel] = useState(init.channel || null);
  const [status, setStatus] = useState(init.status || null);
  const [pay, setPay] = useState(init.pay || null);
  const [flag, setFlag] = useState(init.flag || null);
  const [basis, setBasis] = useState('service');
  const [from, setFrom] = useState(null);
  const [to, setTo] = useState(null);
  const [resp, setResp] = useState(null);
  const [agency, setAgency] = useState(null);
  const T = todayISO();
  let rows = q.trim() ? searchRes(q.trim()) : visibleRes(u);
  const fin = new Map();
  const F = (r) => { if (!fin.has(r.id)) fin.set(r.id, resFinance(store, r)); return fin.get(r.id); };
  rows = rows.filter((r) => {
    if (channel && r.channel !== channel) return false;
    if (status && resStatus(r) !== status) return false;
    if (resp && r.responsibleId !== resp) return false;
    if (agency && r.agencyId !== agency) return false;
    if (flag === 'priceChanged' && !(r.flags && r.flags.priceChanged)) return false;
    if (flag === 'cost' && !(r.flags && (r.flags.tariffMissing || r.flags.costProposal || r.flags.costMissing))) return false;
    const d = basis === 'sale' ? r.saleDate : firstDate(r);
    if (from && (!d || d < from)) return false;
    if (to && (!d || d > to)) return false;
    if (pay) {
      const f = F(r);
      if (pay === 'overdue') { if (!(r.dueDate && r.dueDate < T && f.remaining > EPS)) return false; }
      else if (pay === 'outstanding') { if (!(f.remaining > EPS && f.payStatus !== 'refund')) return false; }
      else if (f.payStatus !== pay) return false;
    }
    return true;
  });
  rows.sort((a, b) => ((firstDate(a) || '9') < (firstDate(b) || '9') ? -1 : 1));
  if (!from && !to && !q && !status) {
    // varsayılan: yaklaşanlar önce, geçmiş sonda
    const up = rows.filter((r) => (firstDate(r) || T) >= addDays(T, -1));
    const past = rows.filter((r) => (firstDate(r) || T) < addDays(T, -1)).reverse();
    rows = [...up, ...past];
  }
  const users = store.filter('users', (x) => x.role !== 'admin' || true);
  const doExport = () => exportSheets(`rezervasyonlar-${T}.xlsx`, [{
    name: 'Rezervasyonlar', title: 'Rezervasyonlar', note: `Ölçü: rezervasyon satırı. Tarih filtresi: ${basis === 'sale' ? 'satış tarihi' : 'hizmet tarihi'}. Oluşturan: ${u.fullName}, ${fmtDate(T)}`,
    columns: [{ label: 'Rezervasyon no', width: 16 }, { label: 'Kanal', width: 10 }, { label: 'Acente / konsiyerj', width: 24 }, { label: 'Misafir', width: 22 }, { label: 'Hizmetler', width: 30 }, { label: 'İlk hizmet', width: 12 }, { label: 'Satış tarihi', width: 12 }, { label: 'Durum', width: 14 }, { label: 'Ödeme', width: 18 }, { label: 'Para birimi', width: 8 }, { label: 'Satış', type: 'money', width: 12 }, { label: 'Tahsil edilen', type: 'money', width: 12 }, { label: 'Kalan', type: 'money', width: 12 }, { label: 'Maliyet', type: 'money', width: 12, sensitive: 'cost' }, { label: 'Hizmet kârı', type: 'money', width: 12, sensitive: 'profit' }, { label: 'Oluşturan', width: 16 }, { label: 'Sorumlu', width: 16 }],
    rows: rows.map((r) => { const f = F(r); return [r.no, CHANNEL_SHORT[r.channel], r.channel === 'B2B' ? nameOf('agency', r.agencyId) : r.channel === 'KONS' ? nameOf('concierge', r.conciergeId) : '', guestOf(r), (r.services || []).map((s) => `${SERVICE_TYPES[s.type]}: ${svcMain(s)}`).join(' | '), fmtDate(firstDate(r)), fmtDate(r.saleDate), r.draft ? 'Taslak' : SERVICE_STATUS[resStatus(r)], PAY_STATUS[f.payStatus], r.currency, f.sale, f.collected, f.remaining, f.costInCur, f.profit, nameOf('user', r.createdBy), nameOf('user', r.responsibleId)]; }),
  }]);
  const active = [channel, status, pay, flag, from, to, resp, agency].filter(Boolean).length;
  return (
    <div class="stack">
      <PageHead title="Rezervasyonlar" sub={`${rows.length} kayıt${active ? ` · ${active} filtre` : ''}`} actions={<>
        {can(u, 'export') ? <Btn variant="secondary" icon="download" onClick={doExport}>Excel</Btn> : null}
        {can(u, 'res.create') ? <Btn icon="plus" onClick={() => navigate('yeni-rezervasyon')}>Yeni rezervasyon</Btn> : null}
      </>} />
      <div class="card"><div class="card-body">
        <div class="form-grid">
          <Field label="Ara"><input class="inp" type="search" value={q} placeholder="No, misafir, acente, otel, uçuş…" onInput={(e) => setQ(e.currentTarget.value)} /></Field>
          <Field label="Kanal"><Select value={channel} onChange={setChannel} placeholder="Tümü" options={Object.entries(CHANNEL_SHORT)} /></Field>
          <Field label="Durum"><Select value={status} onChange={setStatus} placeholder="Tümü" options={[['draft', 'Taslak'], ['pending', 'Onay bekliyor'], ['confirmed', 'Onaylı'], ['completed', 'Tamamlandı'], ['cancelled', 'İptal']]} /></Field>
          <Field label="Ödeme"><Select value={pay} onChange={setPay} placeholder="Tümü" options={[['outstanding', 'Açık bakiyesi olanlar'], ['unpaid', 'Tahsil edilmedi'], ['partial', 'Kısmi tahsil edildi'], ['paid', 'Tamamı tahsil edildi'], ['refund', 'İade bekliyor'], ['overdue', 'Vadesi geçmiş']]} /></Field>
          <Field label="Tarih türü"><Select value={basis} onChange={(v) => setBasis(v || 'service')} options={[['service', 'Hizmet tarihi'], ['sale', 'Satış tarihi']]} /></Field>
          <Field label="Başlangıç"><DateInput value={from} onChange={setFrom} /></Field>
          <Field label="Bitiş"><DateInput value={to} onChange={setTo} /></Field>
          {isAdmin(u) || can(u, 'res.all') ? <Field label="Sorumlu"><Select value={resp} onChange={setResp} placeholder="Tümü" options={users.map((x) => [x.id, x.fullName + (x.active === false ? ' (kapalı)' : '')])} /></Field> : null}
          <Field label="Acente"><Select value={agency} onChange={setAgency} placeholder="Tümü" options={store.all('agencies').map((a) => [a.id, a.title])} /></Field>
          {isAdmin(u) ? <Field label="Uyarı"><Select value={flag} onChange={setFlag} placeholder="Tümü" options={[['priceChanged', 'Satış fiyatı değiştirildi'], ['cost', 'Maliyet / tarife kontrolü']]} /></Field> : null}
        </div>
        {active ? <button class="link-btn small" style={{ marginTop: '10px' }} onClick={() => { setChannel(null); setStatus(null); setPay(null); setFlag(null); setFrom(null); setTo(null); setResp(null); setAgency(null); }}>Filtreleri temizle</button> : null}
      </div></div>
      <Table rows={rows} onRow={(r) => navigate('rez-' + r.id)} rowClass={(r) => (r.draft ? 'row-muted' : resStatus(r) === 'cancelled' ? 'row-muted' : '')}
        empty={<Empty icon="list" title="Eşleşen rezervasyon yok" text="Filtreleri değiştirin veya yeni rezervasyon oluşturun." />}
        columns={[
          { key: 'no', label: 'No', render: (r) => <span><span class="resno">{r.no}</span><span class="block"><Flags r={r} /></span></span> },
          { key: 'ch', label: 'Kanal', render: (r) => <ChannelPill channel={r.channel} /> },
          { key: 'src', label: 'Acente / konsiyerj', render: (r) => (r.channel === 'B2B' ? nameOf('agency', r.agencyId) : r.channel === 'KONS' ? nameOf('concierge', r.conciergeId) : <span class="muted">Direkt</span>) },
          { key: 'g', label: 'Misafir', render: (r) => guestOf(r) },
          { key: 'sv', label: 'Hizmetler', render: (r) => <ResIcons r={r} /> },
          { key: 'd', label: 'İlk hizmet', render: (r) => <span class="nowrap">{fmtDate(firstDate(r))}</span> },
          { key: 'st', label: 'Durum', render: (r) => <StatusPill status={resStatus(r)} draft={r.draft} /> },
          { key: 'p', label: 'Ödeme', render: (r) => <PayPill status={F(r).payStatus} /> },
          { key: 'a', label: 'Satış', align: 'right', render: (r) => <Money v={F(r).sale} cur={r.currency} /> },
          { key: 'u', label: 'Sorumlu', render: (r) => <span class="small">{nameOf('user', r.responsibleId)}</span> },
        ]} />
    </div>
  );
}
