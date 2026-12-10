import { aggregate } from '../engine/reporting.js';
import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Select, DateInput, Table, Card, Pill, Money, Tabs, Empty, PageHead, Notice, CurrencyAmounts, Segmented } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { visibleRes, nameOf, guestOf, paxOf, exportSheets, firstDate } from '../ui/data.js';
import { can, canSeeProfit, canSeeCost } from '../engine/perms.js';
import { resFinance, linesFor, balancesOf, accountBalance, fxDiffs, restOf, PAYMENT_KINDS, isActive } from '../engine/finance.js';
import { toTRY, convert } from '../engine/fx.js';
import { fmtDate, fmtMoney, todayISO, addDays, daysBetween, round2, monthOf, EPS, SERVICE_TYPES, CHANNEL_SHORT, MONTHS_TR, sum } from '../util.js';

function monthRange() {
  const T = todayISO(); const ym = monthOf(T);
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [ym + '-01', `${ym}-${String(last).padStart(2, '0')}`];
}
const inR = (d, from, to) => !!d && (!from || d >= from) && (!to || d <= to);

function collectRows(store, user, { basis, from, to }) {
  const rows = [];
  const payDates = new Map();
  if (basis === 'payment') for (const p of store.all('payments')) if (p.kind === 'collection' && inR(p.date, from, to)) for (const a of p.allocations || []) payDates.set(a.resId, true);
  for (const r of visibleRes(user)) {
    if (r.draft) continue;
    const cust = store.get('customers', r.customerId) || {};
    for (const s of r.services || []) {
      if (!isActive(s)) continue;
      const d = s.type === 'hotel' ? s.checkIn : s.date;
      if (basis === 'service' && !inR(d, from, to)) continue;
      if (basis === 'sale' && !inR(r.saleDate, from, to)) continue;
      if (basis === 'payment' && !payDates.has(r.id)) continue;
      const sale = Number(s.sale) || 0;
      const hasCost = s.cost != null && s.cost !== '';
      const costInCur = !hasCost ? null : s.costCurrency === r.currency ? Number(s.cost) : (convert(store, Number(s.cost), s.costCurrency, r.currency, r.saleDate) || {}).amount ?? null;
      const saleTRY = (toTRY(store, sale, r.currency, r.saleDate) || {}).try ?? null;
      const costTRY = hasCost ? (toTRY(store, Number(s.cost), s.costCurrency, r.saleDate) || {}).try ?? null : null;
      const nights = s.type === 'hotel' && s.checkIn && s.checkOut ? daysBetween(s.checkIn, s.checkOut) : 0;
      const tour = s.type === 'tour' ? store.get('tours', s.tourId) : null;
      const sup = store.get('suppliers', s.supplierId) || {};
      rows.push({ r, s, type: s.type, currency: r.currency, sale, costInCur, saleTRY, costTRY, pax: paxOf(s), rooms: s.type === 'hotel' ? Number(s.rooms) || 1 : 0, roomNights: s.type === 'hotel' ? (Number(s.rooms) || 1) * nights : 0, channel: r.channel, agencyId: r.agencyId, conciergeId: r.conciergeId, staff: r.createdBy, city: s.city || (tour && tour.city) || sup.city || '—', country: cust.country || '—' });
    }
  }
  return rows;
}

function ReportMoney({ v, ...props }) { return v == null ? <span class="muted small">Kur / maliyet eksik</span> : <Money v={v} {...props} />; }

function Bars({ groups, label, color }) {
  const max = Math.max(1, ...groups.map((g) => g.saleTRY));
  return (
    <div class="bars">
      {groups.map((g) => (
        <div key={g.key} class="bar-row">
          <span>{label(g.key)}</span>
          <div class="bar-track" aria-hidden="true"><div class={'bar-fill ' + (color || '')} style={{ width: `${Math.max(2, (g.saleTRY / max) * 100)}%` }} /></div>
          <span class="ta-right tnum small"><ReportMoney v={g.saleTRY} cur="TRY" /></span>
        </div>
      ))}
    </div>
  );
}

function GroupTable({ groups, label, keyLabel, tl, showRooms }) {
  const u = app.user;
  const profit = canSeeProfit(u);
  const cost = canSeeCost(u, 'hotel') || canSeeCost(u, 'tour');
  return (
    <Table rows={groups} keyOf={(g) => g.key} dense empty={<Empty title="Bu filtrede kayıt yok" />} columns={[
      { key: 'k', label: keyLabel, render: (g) => <strong>{label(g.key)}</strong> },
      { key: 'r', label: 'Rezervasyon sayısı', align: 'right', render: (g) => g.resCount },
      { key: 'p', label: 'Kişi (pax)', align: 'right', render: (g) => g.pax },
      showRooms ? { key: 'o', label: 'Oda', align: 'right', render: (g) => g.rooms || '—' } : null,
      showRooms ? { key: 'n', label: 'Gece (oda × gece)', align: 'right', render: (g) => g.roomNights || '—' } : null,
      { key: 's', label: tl ? 'Satış (TL)' : 'Satış', align: 'right', render: (g) => (tl ? <ReportMoney v={g.saleTRY} cur="TRY" /> : <CurrencyAmounts map={g.sale} />) },
      cost ? { key: 'c', label: tl ? 'Maliyet (TL)' : 'Maliyet', align: 'right', render: (g) => (tl ? <ReportMoney v={g.costTRY} cur="TRY" /> : <CurrencyAmounts map={g.cost} />) } : null,
      profit ? { key: 'pr', label: tl ? 'Hizmet kârı (TL)' : 'Hizmet kârı', align: 'right', render: (g) => (tl ? <ReportMoney v={g.profitTRY} cur="TRY" strong /> : <CurrencyAmounts map={g.profit} />) } : null,
    ].filter(Boolean)} />
  );
}
function groupSheet(name, keyLabel, groups, label, tl, showRooms) {
  return {
    name, title: name, note: tl ? 'Tutarlar TL: her satır satış tarihinden bir gün önceki TCMB kuruyla çevrildi.' : 'Para birimleri ayrı gösterilir; toplanmamıştır.',
    columns: [{ label: keyLabel, width: 28 }, { label: 'Rezervasyon sayısı' }, { label: 'Kişi (pax)' }, ...(showRooms ? [{ label: 'Oda' }, { label: 'Gece (oda × gece)' }] : []), { label: tl ? 'Satış (TL)' : 'Satış', type: tl ? 'money' : 'text', width: 22 }, { label: tl ? 'Maliyet (TL)' : 'Maliyet', type: tl ? 'money' : 'text', width: 22, sensitive: 'cost' }, { label: tl ? 'Hizmet kârı (TL)' : 'Hizmet kârı', type: tl ? 'money' : 'text', width: 22, sensitive: 'profit' }],
    rows: groups.map((g) => {
      const fm = (m) => Object.entries(m).map(([c, v]) => fmtMoney(v, c)).join(' + ');
      return [label(g.key), g.resCount, g.pax, ...(showRooms ? [g.rooms, g.roomNights] : []), tl ? g.saleTRY : fm(g.sale), tl ? g.costTRY : fm(g.cost), tl ? g.profitTRY : fm(g.profit)];
    }),
  };
}

export function Reports() {
  const store = app.store;
  const u = app.user;
  const [r0, r1] = monthRange();
  const [tab, setTab] = useState('sales');
  const [basis, setBasis] = useState('service');
  const [from, setFrom] = useState(r0);
  const [to, setTo] = useState(r1);
  const [tl, setTl] = useState(true);
  const rows = collectRows(store, u, { basis, from, to });
  const byType = aggregate(rows, (x) => x.type);
  const byChannel = aggregate(rows, (x) => x.channel);
  const byKons = aggregate(rows.filter((x) => x.channel === 'KONS'), (x) => x.conciergeId);
  const byAgency = aggregate(rows.filter((x) => x.channel === 'B2B'), (x) => x.agencyId);
  const byStaff = aggregate(rows, (x) => x.staff);
  const byCity = aggregate(rows, (x) => x.city);
  const byCountry = aggregate(rows, (x) => x.country);
  const basisLabel = { service: 'hizmet tarihi', sale: 'satış tarihi', payment: 'tahsilat tarihi' }[basis];
  const fin = can(u, 'fin.reports') || can(u, 'fin.view');
  const T = todayISO();

  // Tahsilat ve ödemeler (tahsilat tarihine göre)
  const pays = store.all('payments').filter((p) => inR(p.date, from, to) && p.kind !== 'advance-apply');
  const payAgg = {};
  for (const p of pays) { const k = p.kind; payAgg[k] ||= {}; payAgg[k][p.currency] = round2((payAgg[k][p.currency] || 0) + (p.reversalOf ? -1 : 1) * p.amount); }
  // Alacak / borç
  const parties = [];
  if (fin) for (const [type, coll] of [['customer', 'customers'], ['agency', 'agencies'], ['supplier', 'suppliers']]) for (const p of store.all(coll)) { const b = balancesOf(linesFor(store, type, p.id)); for (const [c, v] of Object.entries(b)) if (Math.abs(v.balance) > EPS) parties.push({ type, p, currency: c, balance: v.balance }); }
  const recv = parties.filter((x) => x.balance > 0), payb = parties.filter((x) => x.balance < 0);
  const dueRows = visibleRes(u).filter((r) => !r.draft && r.dueDate).map((r) => ({ r, f: resFinance(store, r) })).filter((x) => x.f.remaining > EPS && x.f.payStatus !== 'refund' && x.r.dueDate <= addDays(T, 14)).sort((a, b) => (a.r.dueDate < b.r.dueDate ? -1 : 1));
  const refunds = visibleRes(u).filter((r) => !r.draft).map((r) => ({ r, f: resFinance(store, r) })).filter((x) => x.f.refundToCustomer > EPS || (x.f.supplierRefunds || []).length);
  // Kasa, gider, kur farkı
  const accs = store.all('accounts').map((a) => ({ a, bal: accountBalance(store, a.id) }));
  const exps = store.all('expenses').filter((x) => inR(x.date, from, to));
  const expCat = {};
  let expTRY = 0;
  for (const x of exps) { const s = x.reversalOf ? -1 : 1; expCat[x.category] ||= {}; expCat[x.category][x.currency] = round2((expCat[x.category][x.currency] || 0) + s * x.amount); const t = toTRY(store, x.amount, x.currency, x.date); if (t) expTRY = round2(expTRY + s * t.try); }
  const fxd = fxDiffs(store).filter((x) => inR(x.date, from, to));
  const fxTot = round2(sum(fxd, (x) => x.diff));
  const incompleteProfit = byType.some(g => g.profitTRY == null);
  const profitTRY = incompleteProfit ? null : round2(sum(byType, (g) => g.profitTRY));
  // REST
  const restSup = {};
  for (const r of visibleRes(u)) { if (r.draft) continue; for (const it of restOf(store, r).items) { const k = it.supplierId + '|' + it.currency; const g = (restSup[k] ||= { supplierId: it.supplierId, currency: it.currency, planned: 0, verified: 0, remaining: 0 }); g.planned = round2(g.planned + it.planned); g.verified = round2(g.verified + it.verified); g.remaining = round2(g.remaining + it.remaining); } }
  const restRows = Object.values(restSup).map((g) => ({ ...g, net: (balancesOf(linesFor(store, 'supplier', g.supplierId))[g.currency] || { balance: 0 }).balance }));
  // İptaller
  const cancels = [];
  for (const r of visibleRes(u)) for (const s of r.services || []) if (s.status === 'cancelled' && s.cancel && inR((s.cancel.at || '').slice(0, 10), from, to)) cancels.push({ r, s });

  const lbl = {
    type: (k) => SERVICE_TYPES[k] || k, channel: (k) => CHANNEL_SHORT[k] || k, kons: (k) => nameOf('concierge', k), agency: (k) => nameOf('agency', k), staff: (k) => nameOf('user', k), plain: (k) => k,
  };
  const doExport = () => {
    const sheets = [];
    if (tab === 'sales') sheets.push(groupSheet('Hizmet türüne göre', 'Hizmet türü', byType, lbl.type, tl, true), { name: 'Tahsilat ve ödemeler', title: 'Tahsilat ve ödemeler (tahsilat tarihine göre)', columns: [{ label: 'İşlem türü', width: 30 }, { label: 'Tutar', width: 30 }], rows: Object.entries(payAgg).map(([k, m]) => [PAYMENT_KINDS[k].label, Object.entries(m).map(([c, v]) => fmtMoney(v, c)).join(' + ')]) });
    if (tab === 'channel') sheets.push(groupSheet('Kanal', 'Kanal', byChannel, lbl.channel, tl), groupSheet('Konsiyerj', 'Konsiyerj', byKons, lbl.kons, tl), groupSheet('Acente', 'Acente', byAgency, lbl.agency, tl), groupSheet('Satış personeli', 'Satış personeli', byStaff, lbl.staff, tl), groupSheet('Şehir', 'Şehir', byCity, lbl.plain, tl), groupSheet('Misafir ülkesi', 'Ülke', byCountry, lbl.plain, tl));
    if (tab === 'ar') sheets.push({ name: 'Alacaklar', title: 'Müşteri ve acente alacakları, tedarikçi alacakları', columns: [{ label: 'Tür' }, { label: 'Taraf', width: 30 }, { label: 'Para birimi' }, { label: 'Bakiye', type: 'money' }], rows: recv.map((x) => [x.type, x.p.title || x.p.fullName, x.currency, x.balance]) }, { name: 'Borçlar', title: 'Tedarikçi ve acente borçları / avanslar', columns: [{ label: 'Tür' }, { label: 'Taraf', width: 30 }, { label: 'Para birimi' }, { label: 'Bakiye', type: 'money' }], rows: payb.map((x) => [x.type, x.p.title || x.p.fullName, x.currency, -x.balance]) });
    if (tab === 'rest') sheets.push({ name: 'REST', title: 'Tedarikçi bazında REST', columns: [{ label: 'Tedarikçi', width: 30 }, { label: 'Para birimi' }, { label: 'Planlanan', type: 'money' }, { label: 'Tahsil edilen', type: 'money' }, { label: 'Kalan', type: 'money' }, { label: 'Mahsup sonrası net bakiye', type: 'money' }], rows: restRows.map((g) => [nameOf('supplier', g.supplierId), g.currency, g.planned, g.verified, g.remaining, g.net]) });
    if (tab === 'cash') sheets.push({ name: 'Kasa banka', columns: [{ label: 'Hesap', width: 26 }, { label: 'Para birimi' }, { label: 'Bakiye', type: 'money' }], rows: accs.map((x) => [x.a.name, x.a.currency, x.bal]) }, { name: 'Kur farkları', title: 'Kur farkları (hizmet kârından ayrı)', columns: [{ label: 'Tarih' }, { label: 'Tahsilat' }, { label: 'Rezervasyon' }, { label: 'Tutar' }, { label: 'Satış kuru' }, { label: 'Tahsilat kuru' }, { label: 'Kur farkı (TL)', type: 'money' }], rows: fxd.map((x) => [fmtDate(x.date), x.paymentNo, x.resNo, fmtMoney(x.amount, x.currency), x.saleRate, x.collRate, x.diff]) });
    if (tab === 'cancel') sheets.push({ name: 'İptaller', columns: [{ label: 'Rezervasyon' }, { label: 'Hizmet', width: 30 }, { label: 'İptal tarihi' }, { label: 'İptal bedeli', type: 'money' }, { label: 'Tedarikçi cezası', type: 'money', sensitive: 'cost' }], rows: cancels.map(({ r, s }) => [r.no, SERVICE_TYPES[s.type], fmtDate(s.cancel.at), s.cancel.fee || 0, s.cancel.penalty || 0]) });
    exportSheets(`rapor-${tab}-${from || ''}-${to || ''}.xlsx`, sheets);
  };
  return (
    <div class="stack">
      <PageHead title="Yönetim raporları" sub={`Filtre: ${basisLabel} ${fmtDate(from)} – ${fmtDate(to)}`} actions={can(u, 'export') ? <Btn variant="secondary" icon="download" onClick={doExport}>Excel</Btn> : null} />
      <div class="card"><div class="card-body"><div class="form-grid">
        <Field label="Tarih filtresi"><Select value={basis} onChange={(v) => setBasis(v || 'service')} options={[['service', 'Hizmet tarihi'], ['sale', 'Satış tarihi'], ['payment', 'Tahsilat tarihi']]} /></Field>
        <Field label="Başlangıç"><DateInput value={from} onChange={setFrom} /></Field>
        <Field label="Bitiş"><DateInput value={to} onChange={setTo} /></Field>
        <Field label="Para birimi gösterimi"><Segmented value={tl ? 'tl' : 'sep'} onChange={(v) => setTl(v === 'tl')} name="Para birimi" options={[['tl', 'TL karşılığı'], ['sep', 'Ayrı ayrı']]} /></Field>
      </div>
      <p class="small muted" style={{ marginTop: '8px' }}>{tl ? 'TL karşılığı: her satır satış tarihinden bir gün önceki TCMB kuruyla çevrilir. Farklı para birimleri doğrudan toplanmaz.' : 'Para birimleri ayrı listelenir ve toplanmaz.'} Yalnızca onaylı ve tamamlanmış hizmetler satış sayılır.</p></div></div>
      {incompleteProfit && canSeeProfit(u) ? <Notice tone="warn" title="Kâr hesabı tamamlanamadı">Bazı hizmetlerde maliyet veya gerekli kur eksik. Eksik tutarlar sıfır kabul edilmez; ilgili TL kârı ve dönem sonucu hesaplanmaz.</Notice> : null}
      <Tabs value={tab} onChange={setTab} tabs={[['sales', 'Satış ve kâr'], ['channel', 'Kanal ve kaynak'], fin ? ['ar', 'Alacak ve borç'] : null, fin ? ['cash', 'Kasa, gider, kur farkı'] : null, fin ? ['rest', 'REST'] : null, ['cancel', 'İptal ve iade']]} />
      {tab === 'sales' ? (
        <div class="stack">
          <div class="split">
            <Card title="Hizmet türüne göre satış" sub="TL karşılığı, ölçü: satış tutarı"><Bars groups={byType} label={lbl.type} /></Card>
            <Card title="Tahsilat ve ödemeler" sub={`Tahsilat tarihine göre · ${fmtDate(from)} – ${fmtDate(to)}`}>
              <div class="stack-sm">{Object.keys(payAgg).length ? Object.entries(payAgg).map(([k, m]) => <div key={k} class="price-line"><span>{PAYMENT_KINDS[k].label}</span><CurrencyAmounts map={m} /></div>) : <p class="muted small">Bu aralıkta tahsilat/ödeme yok.</p>}</div>
            </Card>
          </div>
          <Card title="Otel, transfer ve tur dağılımı" pad={false}><GroupTable groups={byType} label={lbl.type} keyLabel="Hizmet türü" tl={tl} showRooms /></Card>
        </div>
      ) : null}
      {tab === 'channel' ? (
        <div class="stack">
          <Card title="B2B, B2C ve Konsiyerj" pad={false}><GroupTable groups={byChannel} label={lbl.channel} keyLabel="Kanal" tl={tl} /></Card>
          <div class="split">
            <Card title="Konsiyerj adına göre" sub="Tur satışları" pad={false}><GroupTable groups={byKons} label={lbl.kons} keyLabel="Konsiyerj" tl={tl} /></Card>
            <Card title="Acenteye göre" pad={false}><GroupTable groups={byAgency} label={lbl.agency} keyLabel="Acente" tl={tl} /></Card>
          </div>
          <div class="split">
            <Card title="Satış personeline göre" sub="Kaydı oluşturan personel; devir satış performansını değiştirmez" pad={false}><GroupTable groups={byStaff} label={lbl.staff} keyLabel="Personel" tl={tl} /></Card>
            <Card title="Şehre göre" pad={false}><GroupTable groups={byCity} label={lbl.plain} keyLabel="Şehir" tl={tl} /></Card>
          </div>
          <Card title="Misafir ülkesine göre" pad={false}><GroupTable groups={byCountry} label={lbl.plain} keyLabel="Ülke" tl={tl} /></Card>
        </div>
      ) : null}
      {tab === 'ar' ? (
        <div class="stack">
          <div class="split">
            <Card title="Alacaklarımız" sub="Müşteri ve acente alacakları, tedarikçiden alacaklar" pad={false}>
              <Table rows={recv} keyOf={(x) => x.type + x.p.id + x.currency} dense empty={<Empty title="Alacak yok" />} columns={[
                { key: 'p', label: 'Taraf', render: (x) => <span>{x.p.title || x.p.fullName}<span class="muted tiny block">{({ customer: 'Müşteri', agency: 'Acente', supplier: 'Tedarikçi' })[x.type]}</span></span> },
                { key: 'b', label: 'Bakiye', align: 'right', render: (x) => <Money v={x.balance} cur={x.currency} strong /> },
              ]} />
            </Card>
            <Card title="Borçlarımız / avanslar" sub="Tedarikçi ve acente borçları, alınan avanslar" pad={false}>
              <Table rows={payb} keyOf={(x) => x.type + x.p.id + x.currency} dense empty={<Empty title="Borç yok" />} columns={[
                { key: 'p', label: 'Taraf', render: (x) => <span>{x.p.title || x.p.fullName}<span class="muted tiny block">{({ customer: 'Müşteri', agency: 'Acente', supplier: 'Tedarikçi' })[x.type]}</span></span> },
                { key: 'b', label: 'Bakiye', align: 'right', render: (x) => <Money v={-x.balance} cur={x.currency} strong /> },
              ]} />
            </Card>
          </div>
          <Card title="Vadesi geçmiş ve yaklaşan alacaklar" sub="Önümüzdeki 14 gün dahil" pad={false}>
            <Table rows={dueRows} keyOf={(x) => x.r.id} onRow={(x) => navigate('rez-' + x.r.id)} dense empty={<Empty title="Vadeli alacak yok" />} columns={[
              { key: 'v', label: 'Vade', render: (x) => <Pill tone={x.r.dueDate < T ? 'bad' : 'warn'}>{fmtDate(x.r.dueDate)}{x.r.dueDate < T ? ' · geçti' : ''}</Pill> },
              { key: 'n', label: 'Rezervasyon', render: (x) => <span><span class="resno">{x.r.no}</span><span class="muted small block">{guestOf(x.r)}</span></span> },
              { key: 'k', label: 'Kalan', align: 'right', render: (x) => <Money v={x.f.remaining} cur={x.r.currency} strong /> },
            ]} />
          </Card>
        </div>
      ) : null}
      {tab === 'cash' ? (
        <div class="stack">
          <div class="split">
            <Card title="Kasa ve banka bakiyeleri" pad={false}><Table rows={accs} keyOf={(x) => x.a.id} dense columns={[{ key: 'n', label: 'Hesap', render: (x) => x.a.name }, { key: 'b', label: 'Bakiye', align: 'right', render: (x) => <Money v={x.bal} cur={x.a.currency} strong /> }]} /></Card>
            <Card title="Dönem sonucu (yaklaşık, TL)" sub="Hizmet kârı − genel giderler; kur farkı ayrı">
              <div class="stack-sm">
                {canSeeProfit(u) ? <div class="price-line"><span>Hizmet kârı ({basisLabel})</span><ReportMoney v={profitTRY} cur="TRY" /></div> : null}
                <div class="price-line"><span>Genel giderler</span><Money v={-expTRY} cur="TRY" /></div>
                {canSeeProfit(u) ? <div class="price-line"><strong>Sonuç</strong><ReportMoney v={profitTRY == null ? null : round2(profitTRY - expTRY)} cur="TRY" strong signed /></div> : null}
                <div class="price-line"><span>Kur farkı (hizmet kârına eklenmez)</span><Money v={fxTot} cur="TRY" signed /></div>
              </div>
            </Card>
          </div>
          <Card title="Genel giderler" sub={`${fmtDate(from)} – ${fmtDate(to)}`}><div class="stack-sm">{Object.keys(expCat).length ? Object.entries(expCat).map(([c, m]) => <div key={c} class="price-line"><span>{c}</span><CurrencyAmounts map={m} /></div>) : <p class="muted small">Gider yok.</p>}</div></Card>
          <Card title="Kur farkları" sub="Satış kaydı kendi kurunda kalır; tahsilattaki fark ayrı izlenir" pad={false}>
            <Table rows={fxd} keyOf={(x, i) => x.paymentId + i} dense empty={<Empty title="Kur farkı yok" />} columns={[
              { key: 'd', label: 'Tahsilat', render: (x) => <span>{fmtDate(x.date)}<span class="muted tiny block">{x.paymentNo}</span></span> },
              { key: 'r', label: 'Rezervasyon', render: (x) => <span class="resno">{x.resNo}</span> },
              { key: 'a', label: 'Tutar', align: 'right', render: (x) => <Money v={x.amount} cur={x.currency} /> },
              { key: 's', label: 'Satış / tahsilat kuru', align: 'right', render: (x) => <span class="small tnum">{x.saleRate.toFixed(4)} → {x.collRate.toFixed(4)}</span> },
              { key: 'f', label: 'Kur farkı', align: 'right', render: (x) => <Money v={x.diff} cur="TRY" signed /> },
            ]} />
          </Card>
        </div>
      ) : null}
      {tab === 'rest' ? (
        <Card title="Tedarikçi bazında REST" sub="Planlanan, tahsil edilen, kalan REST ve mahsup sonrası net bakiye" pad={false}>
          <Table rows={restRows} keyOf={(g) => g.supplierId + g.currency} onRow={(g) => navigate('tedarikci-' + g.supplierId)} dense empty={<Empty title="REST kaydı yok" />} columns={[
            { key: 's', label: 'Tedarikçi', render: (g) => <strong>{nameOf('supplier', g.supplierId)}</strong> },
            { key: 'p', label: 'Planlanan', align: 'right', render: (g) => <Money v={g.planned} cur={g.currency} /> },
            { key: 'v', label: 'Tahsil edilen', align: 'right', render: (g) => <Money v={g.verified} cur={g.currency} /> },
            { key: 'k', label: 'Kalan', align: 'right', render: (g) => <Money v={g.remaining} cur={g.currency} strong /> },
            { key: 'n', label: 'Net bakiye', align: 'right', render: (g) => <span><Money v={Math.abs(g.net)} cur={g.currency} /> <span class="muted small">{g.net > EPS ? 'alacak' : g.net < -EPS ? 'borç' : 'kapalı'}</span></span> },
          ]} />
        </Card>
      ) : null}
      {tab === 'cancel' ? (
        <div class="stack">
          <Card title="İade bekleyen işlemler" pad={false}>
            <Table rows={refunds} keyOf={(x) => x.r.id} onRow={(x) => navigate('rez-' + x.r.id)} dense empty={<Empty title="İade bekleyen yok" />} columns={[
              { key: 'n', label: 'Rezervasyon', render: (x) => <span><span class="resno">{x.r.no}</span><span class="muted small block">{guestOf(x.r)}</span></span> },
              { key: 'c', label: 'Müşteriye iade edilecek', align: 'right', render: (x) => (x.f.refundToCustomer > EPS ? <Money v={x.f.refundToCustomer} cur={x.r.currency} strong /> : '—') },
              { key: 's', label: 'Tedarikçiden iade alınacak', align: 'right', render: (x) => <span class="cur-stack">{(x.f.supplierRefunds || []).map((y) => <Money key={y.supplierId + y.currency} v={y.balance} cur={y.currency} />)}</span> },
            ]} />
          </Card>
          <Card title="İptal edilen hizmetler" sub={`İptal tarihine göre · ${fmtDate(from)} – ${fmtDate(to)}`} pad={false}>
            <Table rows={cancels} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} dense empty={<Empty title="İptal yok" />} columns={[
              { key: 'n', label: 'Rezervasyon', render: (x) => <span class="resno">{x.r.no}</span> },
              { key: 't', label: 'Hizmet', render: (x) => SERVICE_TYPES[x.s.type] },
              { key: 'd', label: 'İptal', render: (x) => fmtDate(x.s.cancel.at) },
              { key: 'f', label: 'İptal bedeli', align: 'right', render: (x) => <Money v={x.s.cancel.fee || 0} cur={x.r.currency} /> },
              canSeeCost(u, 'hotel') ? { key: 'p', label: 'Tedarikçi cezası', align: 'right', render: (x) => <Money v={x.s.cancel.penalty || 0} cur={x.s.cancel.penaltyCurrency || x.s.costCurrency} /> } : null,
            ].filter(Boolean)} />
          </Card>
        </div>
      ) : null}
    </div>
  );
}
