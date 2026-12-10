import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Table, Card, Pill, Money, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, KV, ChannelPill, StatusPill, PayPill, promptDialog, IconBtn } from '../ui/kit.jsx';
import { Icon, SVC_ICON } from '../ui/icons.jsx';
import { nameOf, guestOf, firstDate, resStatus, svcMain, svcWhen, paxOf } from '../ui/data.js';
import { can, isAdmin, canSeeRes, canSeeCost, canSeeProfit } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { resFinance, resLinesAll, restOf, KIND_LABEL, b2bAmounts, svcLabel } from '../engine/finance.js';
import { planVouchers } from '../engine/documents.js';
import { serviceTitle } from '../engine/validate.js';
import { ACTION_LABEL } from '../engine/audit.js';
import { fmtDate, fmtDateTime, fmtMoney, fmtRate, round2, num, sum, EPS, BOARDS, SERVICE_STATUS, PAYER, CHANNELS, daysBetween, fmtPhone, waLink, CURRENCIES, todayISO } from '../util.js';
import { paymentModal, restModal } from './finance.jsx';
import { openDoc, invoiceModal, docTypeLabel } from './documents.jsx';
import { opsEditModal, DriverWa } from './operations.jsx';
import { NotificationRow } from './notifications.jsx';
import { attachmentUrl } from './resform.jsx';
import { useServerAudit } from '../client/admin-server.jsx';
import { Flags } from './reservations.jsx';

function Ticket({ r, f }) {
  const st = resStatus(r);
  const src = r.channel === 'B2B' ? nameOf('agency', r.agencyId) : r.channel === 'KONS' ? nameOf('concierge', r.conciergeId) : 'Direkt müşteri';
  const dates = (r.services || []).map((s) => (s.type === 'hotel' ? s.checkIn : s.date)).filter(Boolean).sort();
  return (
    <div class="ticket">
      <div class="ticket-stub">
        <div><div class="small">Rezervasyon</div><div class="ticket-no">{r.no}</div></div>
        <div class="small">Satış {fmtDate(r.saleDate)}<br />Oluşturan {nameOf('user', r.createdBy)}</div>
      </div>
      <div class="ticket-main">
        <div class="row-between">
          <div class="ticket-guest">{guestOf(r)}</div>
          <div class="row">
            {r.draft ? <span class="stamp stamp-warn">TASLAK</span> : st === 'cancelled' ? <span class="stamp stamp-bad">İPTAL EDİLDİ</span> : <StatusPill status={st} />}
            <PayPill status={f.payStatus} />
          </div>
        </div>
        <div class="ticket-meta">
          <span><ChannelPill channel={r.channel} /> <b>{src}</b></span>
          <span>Hizmet <b>{dates.length ? `${fmtDate(dates[0])}${dates.length > 1 && dates[dates.length - 1] !== dates[0] ? ' – ' + fmtDate(dates[dates.length - 1]) : ''}` : '—'}</b></span>
          <span>Sorumlu <b>{nameOf('user', r.responsibleId)}</b></span>
          <span>Tutar <b><Money v={f.sale} cur={r.currency} /></b></span>
          {r.dueDate ? <span>Vade <b style={{ color: r.dueDate < todayISO() && f.remaining > EPS ? 'var(--bad)' : undefined }}>{fmtDate(r.dueDate)}</b></span> : null}
        </div>
        <Flags r={r} />
      </div>
    </div>
  );
}

function ServiceView({ r, s, i }) {
  const store = app.store;
  const u = app.user;
  const [busy, run] = useBusy();
  const cancelled = s.status === 'cancelled';
  const seeCost = canSeeCost(u, s.type);
  const rest = s.type === 'tour' && s.rest && s.rest.has ? restOf(store, r).items.find((x) => x.serviceId === s.id) : null;
  const items = [];
  if (s.type === 'hotel') items.push(['Otel', s.hotelName], ['Şehir', s.city], ['Giriş – çıkış', `${fmtDate(s.checkIn)} – ${fmtDate(s.checkOut)} (${s.checkIn && s.checkOut ? daysBetween(s.checkIn, s.checkOut) : '?'} gece)`], ['Oda', `${s.rooms || 1} × ${s.roomType || '—'}`], ['Pansiyon', BOARDS[s.board] || s.board], ['Kişi', `${s.adults || 0} yetişkin${Number(s.children) ? `, ${s.children} çocuk (${(s.childAges || []).join(', ')})` : ''}`], ['Misafirler', (s.guests || []).join(', ')], ['Otel onay no', s.confirmationNo || <Pill tone="warn">bekleniyor</Pill>], ['Transfer', s.transfer === 'yes' ? 'Var' : 'Yok']);
  if (s.type === 'transfer') items.push(['Güzergâh', `${s.from} → ${s.to}`], ['Yön', s.direction === 'arrival' ? 'Geliş' : s.direction === 'departure' ? 'Dönüş' : 'Ara transfer'], ['Tarih / alınış', `${fmtDate(s.date)} · ${s.pickupTime || 'saat yok'}`], ['Uçuş', s.flightNo ? `${s.flightNo}${s.flightTime ? ` · ${s.direction === 'departure' ? 'kalkış' : 'varış'} ${s.flightTime}` : ''}` : '—'], ['Kişi', s.pax], ['Araç', [s.vehicle, s.serviceClass].filter(Boolean).join(' · ')], ['Şoför', s.driverName ? `${s.driverName} ${fmtPhone(s.driverPhone)}` : <Pill tone="bad">atanmadı</Pill>], ['Özel istek', s.special]);
  if (s.type === 'tour') items.push(['Tur', nameOf('tour', s.tourId)], ['Tarih', fmtDate(s.date)], ['Alınış', `${s.pickupPoint || '—'} · ${s.pickupTime || '—'}`], ['Katılımcı', `${s.adults || 0} yetişkin${Number(s.children) ? `, ${s.children} çocuk (${(s.childAges || []).join(', ')})` : ''}`], ['Dil', s.language], ['Dahil', s.included]);
  if (s.type === 'extra') items.push(['Açıklama', s.description], ['Miktar × birim', `${s.qty} × ${fmtMoney(s.unitPrice, r.currency)}`]);
  items.push(['Tedarikçi', s.type === 'tour' && !seeCost && u.role === 'sales' ? nameOf('supplier', s.supplierId) : nameOf('supplier', s.supplierId)]);
  items.push(['Satış', <Money v={s.sale} cur={r.currency} strong />]);
  if (s.type === 'tour' && s.priceStd) items.push(['Standart satış', <span>{fmtMoney(s.priceStd.total, r.currency)} {s.overridden ? <Pill tone="violet" icon="tag">değiştirildi: {nameOf('user', s.overrideBy)}</Pill> : <Pill tone="ok">standart</Pill>}</span>]);
  if (seeCost) items.push(['Alış maliyeti', s.cost == null ? <Pill tone="warn">girilmedi</Pill> : <span><Money v={s.cost} cur={s.costCurrency} />{s.costSource === 'tariff' ? <span class="muted small"> · tarife {s.costMonth || ''}</span> : s.costSource === 'admin' ? <span class="muted small"> · yönetici</span> : ''}</span>]);
  const setStatus = (st) => run(async () => { await ops.setServiceStatus(store, u, r.id, s.id, st); toast('Hizmet durumu güncellendi.'); });
  const correct = () => openModal((close) => <CostFix close={close} r={r} s={s} />, { size: 'sm' });
  const acceptProposal = () => run(async () => { const x = JSON.parse(JSON.stringify(r)); x.baseRev = x.rev; await ops.saveReservation(store, u, x, { finalize: true, acceptCost: { [s.id]: true } }); toast('Yeni maliyet uygulandı; değişiklik geçmişe yazıldı.'); });
  return (
    <div class={'svc' + (cancelled ? ' is-cancelled' : '')}>
      <div class="svc-head">
        <span class={'svc-ico ' + s.type}><Icon name={SVC_ICON[s.type]} size={16} /></span>
        <span class="svc-title">{serviceTitle(store, s, i)}</span>
        {cancelled ? <Pill tone="bad">İptal</Pill> : r.draft ? <Pill tone="muted">Taslak</Pill> : (can(u, 'res.edit') || can(u, 'ops.edit')) ? (
          <select class="inp sel sel-sm" value={s.status} disabled={busy} onChange={(e) => setStatus(e.currentTarget.value)} aria-label="Hizmet durumu">
            <option value="pending">Onay bekliyor</option><option value="confirmed">Onaylı</option><option value="completed">Tamamlandı</option>
          </select>
        ) : <StatusPill status={s.status} />}
        {!cancelled && (can(u, 'ops.edit') || can(u, 'res.edit')) ? <Btn size="sm" variant="ghost" icon="edit" onClick={() => opsEditModal(r, s)}>Operasyon</Btn> : null}
        {s.type === 'transfer' ? <DriverWa r={r} s={s} /> : null}
      </div>
      <div class="svc-body">
        <KV cols={3} items={items} />
        {s.type === 'tour' && s.rest && s.rest.has ? (
          <div class="price-box">
            <div class="row-between"><strong>REST · ödemeyi alacak: {nameOf('supplier', s.rest.supplierId || s.supplierId)}</strong>{can(u, 'fin.manage') && !cancelled && !r.draft && rest && rest.remaining > EPS ? <Btn size="sm" variant="secondary" icon="checkCircle" onClick={() => restModal(r, s)}>REST tahsilatını doğrula</Btn> : null}</div>
            <div class="price-line"><span>Planlanan REST</span><Money v={rest ? rest.planned : s.rest.amount} cur={s.rest.currency} /></div>
            <div class="price-line"><span>Tedarikçinin fiilen tahsil ettiği (doğrulanmış)</span><Money v={rest ? rest.verified : 0} cur={s.rest.currency} /></div>
            <div class="price-line"><strong>Kalan REST</strong><Money v={rest ? rest.remaining : s.rest.amount} cur={s.rest.currency} strong /></div>
            <span class="tiny muted">Voucher'a yazılması ödeme alındığı anlamına gelmez; doğrulanmadıkça müşteri borcundan düşülmez.</span>
          </div>
        ) : null}
        {s.costProposal && (isAdmin(u) || canSeeCost(u, 'tour')) ? <Notice tone="warn" title="Maliyet kontrolü" action={<Btn size="sm" busy={busy} onClick={acceptProposal}>Yeni maliyeti uygula</Btn>}>Tarih, tedarikçi veya kişi değişti. Güncel tarifeye göre maliyet {fmtMoney(s.costProposal.cost, s.costProposal.currency)}; kayıtlı maliyet {fmtMoney(s.cost, s.costCurrency)} korunuyor.</Notice> : null}
        {s.type === 'tour' && s.tariffMissing ? <Notice tone="bad" title="Eksik fiyat">Tarife bulunamadı. {isAdmin(u) ? 'Tarife girin veya gerekçeli maliyet onayı yapın.' : 'Yönetici kontrolü bekleniyor.'}</Notice> : null}
        {cancelled && s.cancel ? <Notice tone="bad" title={`İptal: ${fmtDateTime(s.cancel.at)} · ${nameOf('user', s.cancel.by)}`}>Müşteriden iptal bedeli {fmtMoney(s.cancel.fee || 0, r.currency)} · tedarikçi iptal cezası {seeCost ? fmtMoney(s.cancel.penalty || 0, s.cancel.penaltyCurrency || s.costCurrency) : 'gizli'}{s.cancel.reason ? ` · ${s.cancel.reason}` : ''}</Notice> : null}
        {(s.costHistory || []).length && seeCost ? <details><summary class="small">Maliyet geçmişi ({s.costHistory.length})</summary><ul class="issue-list small">{s.costHistory.map((h, k) => <li key={k}><Icon name="history" size={14} />{fmtDateTime(h.ts)} · {nameOf('user', h.by)}: {fmtMoney(h.old, h.currency)} → {fmtMoney(h.new, h.currency)} · {h.reason}</li>)}</ul></details> : null}
        {isAdmin(u) && !cancelled && s.type !== 'extra' ? <div><Btn size="sm" variant="ghost" icon="edit" onClick={correct}>Maliyeti düzelt (gerekçeli)</Btn></div> : null}
      </div>
    </div>
  );
}

function CostFix({ close, r, s }) {
  const [f, setF] = useState({ cost: s.cost, currency: s.costCurrency || r.currency, reason: '' });
  const [busy, run] = useBusy();
  const save = () => run(async () => { await ops.correctCost(app.store, app.user, r.id, s.id, f); toast('Maliyet düzeltildi; fark cari hesaba düzeltme kaydı olarak işlendi.'); close(); });
  return (
    <ModalFrame title="Maliyet düzeltme" sub={svcLabel(app.store, s)} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="grid-2">
        <Field label="Yeni maliyet"><NumInput value={f.cost} onChange={(v) => setF({ ...f, cost: v })} /></Field>
        <Field label="Para birimi"><Select value={f.currency} onChange={(v) => setF({ ...f, currency: v })} options={CURRENCIES} /></Field>
      </div>
      <Field label="Gerekçe" required><Textarea rows={2} value={f.reason} onInput={(v) => setF({ ...f, reason: v })} /></Field>
    </ModalFrame>
  );
}

function CancelModal({ close, r }) {
  const store = app.store;
  const u = app.user;
  const live = r.services.filter((s) => s.status !== 'cancelled');
  const [sel, setSel] = useState(() => Object.fromEntries(live.map((s) => [s.id, { on: live.length === 1, fee: 0, penalty: 0, feeParty: r.payer === 'customer' ? 'customer' : 'agency' }])));
  const [reason, setReason] = useState('');
  const S0 = sum(live, (s) => s.sale);
  const S1 = sum(live.filter((s) => !(sel[s.id] && sel[s.id].on)), (s) => s.sale);
  const propC = r.channel === 'B2B' && r.payer !== 'agency' && S0 > 0 ? round2((Number(r.customerAmount) || 0) * S1 / S0) : null;
  const [newC, setNewC] = useState(propC);
  const [busy, run] = useBusy();
  const items = live.filter((s) => sel[s.id] && sel[s.id].on).map((s) => ({ serviceId: s.id, fee: sel[s.id].fee, penalty: sel[s.id].penalty, feeParty: sel[s.id].feeParty }));
  const preview = { ...JSON.parse(JSON.stringify(r)), customerAmount: r.channel === 'B2B' && r.payer !== 'agency' && newC != null ? newC : r.customerAmount };
  for (const it of items) { const s = preview.services.find((x) => x.id === it.serviceId); s.status = 'cancelled'; s.cancel = { fee: it.fee, penalty: it.penalty, feeParty: it.feeParty, penaltyCurrency: s.costCurrency }; }
  const impact = items.length ? ops.previewImpact(store, preview) : [];
  const f0 = resFinance(store, r);
  const allCancelled = items.length === live.length;
  const save = () => run(async () => { await ops.cancelServices(store, u, r.id, items, { reason, newCustomerAmount: r.channel === 'B2B' && r.payer !== 'agency' ? (allCancelled ? newC : newC) : null }); toast('İptal kaydedildi. İade bekleyen tutarlar ayrıca izlenir; para gönderilmeden "iade edildi" yazmaz.'); close(); });
  const seeCost = canSeeCost(u, 'hotel') || canSeeCost(u, 'tour');
  return (
    <ModalFrame title="Hizmet iptali" sub="Bir hizmetin iptali aynı rezervasyondaki diğer hizmetleri iptal etmez. Geçmiş tahsilat silinmez." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn variant="danger" busy={busy} disabled={!items.length} onClick={save}>Seçilenleri iptal et</Btn></>}>
      <div class="stack-sm">
        {live.map((s, i) => (
          <div key={s.id} class="price-box">
            <Check checked={sel[s.id].on} onChange={(v) => setSel({ ...sel, [s.id]: { ...sel[s.id], on: v } })} label={<span><strong>{serviceTitle(store, s, i)}</strong> · {svcWhen(s)} · <Money v={s.sale} cur={r.currency} /></span>} />
            {sel[s.id].on ? (
              <div class="form-grid">
                <Field label={`İptal bedeli (${r.currency})`} hint="Müşteriden / acenteden alınacak"><NumInput value={sel[s.id].fee} onChange={(v) => setSel({ ...sel, [s.id]: { ...sel[s.id], fee: v || 0 } })} /></Field>
                {r.channel === 'B2B' ? <Field label="İptal bedelini ödeyen"><Select value={sel[s.id].feeParty} onChange={(v) => setSel({ ...sel, [s.id]: { ...sel[s.id], feeParty: v } })} options={[['agency', 'Acente'], ['customer', 'Müşteri']]} /></Field> : null}
                {seeCost ? <Field label={`Tedarikçi iptal cezası (${s.costCurrency || ''})`} hint="Tedarikçiden iade alınacak tutarı azaltır"><NumInput value={sel[s.id].penalty} onChange={(v) => setSel({ ...sel, [s.id]: { ...sel[s.id], penalty: v || 0 } })} /></Field> : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {r.channel === 'B2B' && r.payer !== 'agency' && items.length ? <Field label={`Müşteriden alınacak yeni tutar (${r.currency})`} hint={`Önceki ${fmtMoney(r.customerAmount, r.currency)}; iptal edilen hizmetlere göre orantılı öneri ${fmtMoney(propC, r.currency)}`}><NumInput value={newC} onChange={setNewC} /></Field> : null}
      <Field label="İptal gerekçesi"><Textarea rows={2} value={reason} onInput={setReason} /></Field>
      {impact.length ? (
        <Card title="Mali etkiler" sub="Kayıtlar silinmez; düzeltme ve ters kayıt olarak işlenir">
          <ul class="issue-list">{impact.filter((x) => seeCost || x.account.type !== 'supplier').map((x) => <li key={x.key}><Icon name="swap" size={15} /><span>{x.label} · {nameOf(x.account.type, x.account.id)}: <Money v={x.delta} cur={x.currency} signed /></span></li>)}</ul>
          {f0.collected > EPS ? <p class="small muted" style={{ marginTop: '8px' }}>Şu ana kadar tahsil edilen {fmtMoney(f0.collected, r.currency)}. İptal sonrası fazla tahsilat "iade bekliyor" olarak görünür; iade ödemesi girilince kapanır.</p> : null}
        </Card>
      ) : null}
    </ModalFrame>
  );
}

function HandoverModal({ close, r }) {
  const store = app.store;
  const [to, setTo] = useState(null);
  const [busy, run] = useBusy();
  const save = () => run(async () => { await ops.transferReservations(store, app.user, { fromUserId: r.responsibleId, toUserId: to, resIds: [r.id] }); toast('Sorumlu değişti; sonraki hatırlatmalar yeni sorumlunun WhatsApp numarasına gidecek.'); close(); });
  return (
    <ModalFrame title="Sorumlu personeli değiştir" sub="Kaydı ilk oluşturan ve satış performansı değişmez." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} disabled={!to} onClick={save}>Devret</Btn></>}>
      <KV cols={2} items={[['Oluşturan', nameOf('user', r.createdBy)], ['Güncel sorumlu', nameOf('user', r.responsibleId)]]} />
      <Field label="Yeni sorumlu"><Select value={to} onChange={setTo} placeholder="Seçin" options={store.filter('users', (x) => x.active !== false && x.id !== r.responsibleId).map((x) => [x.id, x.fullName])} /></Field>
    </ModalFrame>
  );
}

function FinanceTab({ r, f }) {
  const store = app.store;
  const u = app.user;
  const seeCost = canSeeCost(u, 'hotel') || canSeeCost(u, 'tour');
  let lines = resLinesAll(store, r.id);
  if (!seeCost && !can(u, 'fin.view')) lines = lines.filter((l) => l.account.type !== 'supplier');
  const b = f.b2b;
  return (
    <div class="stack">
      {f.refundToCustomer > EPS ? <Notice tone="warn" title={`Müşteriye ${fmtMoney(f.refundToCustomer, r.currency)} iade edilecek`} action={can(u, 'fin.manage') ? <Btn size="sm" onClick={() => paymentModal({ kind: 'customer-refund', party: { type: 'customer', id: r.customerId }, resId: r.id, currency: r.currency, amount: f.refundToCustomer })}>İadeyi öde</Btn> : null}>Para gönderilmeden "iade edildi" yazmaz. İade ödemesi girildiğinde kasa/banka ve cari bakiye güncellenir.</Notice> : null}
      {(f.supplierRefunds || []).filter(() => seeCost || can(u, 'fin.view')).map((x) => <Notice key={x.supplierId + x.currency} tone="warn" title={`Tedarikçiden ${fmtMoney(x.balance, x.currency)} iade alınacak · ${nameOf('supplier', x.supplierId)}`} action={can(u, 'fin.manage') ? <Btn size="sm" variant="secondary" onClick={() => paymentModal({ kind: 'supplier-refund', party: { type: 'supplier', id: x.supplierId }, resId: r.id, currency: x.currency, amount: x.balance })}>Gelen iadeyi kaydet</Btn> : null}>Tedarikçi parayı göndermeden kasa veya bankaya giriş görünmez.</Notice>)}
      {r.channel === 'B2B' && f.agencyBalance < -EPS && f.payStatus !== 'refund' ? <Notice title={`Acenteye borcumuz: ${fmtMoney(-f.agencyBalance, r.currency)}`} action={can(u, 'fin.manage') ? <Btn size="sm" variant="secondary" onClick={() => paymentModal({ kind: 'agency-payment', party: { type: 'agency', id: r.agencyId }, resId: r.id, currency: r.currency, amount: -f.agencyBalance })}>Acente payını öde</Btn> : null}>Müşteri tahsilatı tamamlandığında oluşan acente payı.</Notice> : null}
      {r.channel === 'B2B' && f.agencyBalance > EPS && f.payStatus === 'refund' ? <Notice tone="warn" title={`Acenteden geri alınacak: ${fmtMoney(f.agencyBalance, r.currency)}`}>Daha önce ödenen acente payı iptal düzeltmesiyle geri alınacak tutar olarak izlenir.</Notice> : null}
      <div class="split">
        <Card title="Tutarlar">
          <div class="stack-sm">
            {b ? (
              <>
                <div class="price-line"><span>Ödeme kimden: {PAYER[r.payer]}</span></div>
                <div class="price-line"><span>Acenteye satış fiyatımız (FTS geliri)</span><strong><Money v={b.S} cur={r.currency} /></strong></div>
                {b.C > EPS ? <div class="price-line"><span>Müşteriden alınacak tutar</span><Money v={b.C} cur={r.currency} /></div> : null}
                {b.A > EPS ? <div class="price-line"><span>Acenteden alınacak</span><Money v={b.A} cur={r.currency} /></div> : null}
                {b.share > EPS || (f.shareInfo && f.shareInfo.posted) ? <div class="price-line"><span>Acente payı (beklenen / cariye işlenen)</span><span><Money v={b.share} cur={r.currency} /> / <Money v={f.shareInfo ? f.shareInfo.posted : 0} cur={r.currency} strong /></span></div> : null}
              </>
            ) : <div class="price-line"><span>Müşteriye satış</span><strong><Money v={f.sale} cur={r.currency} /></strong></div>}
            {f.fees > EPS ? <div class="price-line"><span>İptal bedelleri</span><Money v={f.fees} cur={r.currency} /></div> : null}
            {seeCost ? <div class="price-line"><span>Tedarik maliyeti ({r.currency} karşılığı)</span><Money v={f.costInCur} cur={r.currency} /></div> : null}
            {canSeeProfit(u) ? <div class="price-line"><strong>Hizmet kârı</strong><Money v={f.profit} cur={r.currency} strong /></div> : null}
            {f.costMissing && seeCost ? <span class="small" style={{ color: 'var(--warn)' }}>Bazı hizmetlerde maliyet eksik veya kur bulunamadı.</span> : null}
          </div>
        </Card>
        <Card title="Tahsilat durumu" actions={<PayPill status={f.payStatus} />}>
          <div class="stack-sm">
            {f.partyRows.map((p) => (
              <div key={p.party.type} class="price-box">
                <div class="row-between"><strong>{nameOf(p.party.type, p.party.id)} <span class="muted small">({p.party.type === 'agency' ? 'acente' : 'müşteri'})</span></strong>
                  {(can(u, 'fin.collect') || can(u, 'fin.manage')) && p.remaining > EPS && !r.draft ? <Btn size="sm" icon="receipt" onClick={() => paymentModal({ kind: 'collection', party: p.party, resId: r.id, currency: r.currency, amount: p.remaining })}>Tahsilat gir</Btn> : null}</div>
                <div class="price-line"><span>Planlanan</span><Money v={p.planned} cur={r.currency} /></div>
                <div class="price-line"><span>Fiilen tahsil edilen</span><Money v={p.collected} cur={r.currency} /></div>
                <div class="price-line"><strong>Kalan</strong><Money v={p.remaining} cur={r.currency} strong signed /></div>
              </div>
            ))}
            {f.rest.planned > EPS ? <div class="price-line small"><span>REST (doğrulanan tutar müşteriden tahsil edilmiş sayılır)</span><span><Money v={f.rest.verified} cur={f.rest.currency} /> / <Money v={f.rest.planned} cur={f.rest.currency} /></span></div> : null}
          </div>
        </Card>
      </div>
      <Card title="Cari hareketler" sub="Bu rezervasyondan doğan tüm borç/alacak kayıtları; silinmez, düzeltme veya ters kayıtla izlenir" pad={false}>
        <Table rows={lines} keyOf={(l) => l.id} dense empty={<Empty title="Henüz mali hareket yok" text={r.draft ? 'Taslak rezervasyon cari hesaplara işlenmez.' : 'Onaylı hizmetler satış ve alış olarak işlenir.'} />} columns={[
          { key: 'd', label: 'Tarih', render: (l) => fmtDate(l.date) },
          { key: 'p', label: 'Hesap', render: (l) => <span>{nameOf(l.account.type, l.account.id)}<span class="muted tiny block">{({ customer: 'Müşteri', agency: 'Acente', supplier: 'Tedarikçi' })[l.account.type]}</span></span> },
          { key: 'k', label: 'İşlem', render: (l) => <span>{l.label}{l.paymentNo ? <span class="muted tiny block">{l.paymentNo}</span> : null}</span> },
          { key: 'b', label: 'Borç', align: 'right', render: (l) => (l.amount > 0 ? <Money v={l.amount} cur={l.currency} /> : '') },
          { key: 'a', label: 'Alacak', align: 'right', render: (l) => (l.amount < 0 ? <Money v={-l.amount} cur={l.currency} /> : '') },
          { key: 't', label: 'TL karşılığı', align: 'right', render: (l) => (l.currency === 'TRY' ? '' : l.try != null ? <span class="small"><Money v={l.try} cur="TRY" /><span class="tiny muted block">{fmtRate(l.fx.rate)} · {fmtDate(l.fx.rateDate)}</span></span> : '—') },
        ]} />
      </Card>
    </div>
  );
}

export function ReservationDetail({ id }) {
  const store = app.store;
  const u = app.user;
  const r = store.get('reservations', id);
  const [tab, setTab] = useState('svc');
  const [busy, run] = useBusy();
  const remoteAudit = useServerAudit({ entityId: id, limit: 500 });
  if (!r) return <Empty icon="alert" title="Rezervasyon bulunamadı" text="Kayıt silinmiş olamaz; numarayı kontrol edin." />;
  if (!canSeeRes(u, r)) return <Empty icon="lock" title="Bu rezervasyona erişim yetkiniz yok" />;
  const f = resFinance(store, r);
  const docs = store.filter('documents', (d) => d.resId === r.id).sort((a, b) => (a.no < b.no ? -1 : 1));
  const notes = store.filter('notifications', (n) => n.resId === r.id).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
  const audit = [...new Map([...(remoteAudit || []), ...store.filter('audit', (a) => a.entityId === r.id)].map((a) => [a.id, a])).values()].sort((a, b) => (a.ts < b.ts ? 1 : -1));
  const plan = planVouchers(r);
  const st = resStatus(r);
  const gen = () => run(async () => { const d = await ops.generateVouchers(store, u, r.id, {}); toast(d.length ? `${d.length} belge oluşturuldu/güncellendi.` : 'Voucher\'lar zaten güncel.'); });
  const seeCost = canSeeCost(u, 'hotel');
  return (
    <div class="stack">
      <PageHead back="rezervasyonlar" title={r.no} actions={<>
        {r.draft && can(u, 'res.edit') ? <Btn icon="check" onClick={() => navigate('rez-duzenle-' + r.id)}>Tamamla ve kesinleştir</Btn> : null}
        {!r.draft && can(u, 'res.edit') && st !== 'cancelled' ? <Btn variant="secondary" icon="edit" onClick={() => navigate('rez-duzenle-' + r.id)}>Düzenle</Btn> : null}
        {!r.draft && can(u, 'docs.create') && st !== 'cancelled' ? <Btn variant="secondary" icon="file" busy={busy} onClick={gen}>Voucher oluştur / güncelle</Btn> : null}
        {!r.draft && can(u, 'docs.create') ? <Btn variant="secondary" icon="receipt" onClick={() => invoiceModal(r.id)}>Invoice / proforma</Btn> : null}
        {isAdmin(u) && st !== 'cancelled' ? <Btn variant="ghost" icon="users" onClick={() => openModal((close) => <HandoverModal close={close} r={r} />, { size: 'sm' })}>Devret</Btn> : null}
        {can(u, 'res.cancel') && st !== 'cancelled' && !r.draft ? <Btn variant="ghost" icon="ban" onClick={() => openModal((close) => <CancelModal close={close} r={r} />, { size: 'lg', sticky: true })}>İptal</Btn> : null}
      </>} />
      <Ticket r={r} f={f} />
      {r.draft ? <Notice tone="warn" title="Taslak">Taslak rezervasyon cari hesaplara, hatırlatmalara ve belgelere işlenmez. Eksikleri tamamlayıp kesinleştirin.</Notice> : null}
      <Tabs value={tab} onChange={setTab} tabs={[['svc', 'Hizmetler', r.services.length], ['fin', 'Finans'], ['docs', 'Belgeler', docs.length], ['rem', 'Hatırlatmalar', notes.length], ['log', 'İşlem geçmişi', audit.length], ['notes', 'Notlar ve ekler']]} />
      {tab === 'svc' ? (
        <div class="stack">
          <Card><KV cols={3} items={[
            ['Satış kanalı', CHANNELS[r.channel]], r.channel === 'B2B' ? ['Talebi gönderen acente', <a href={'#acente-' + r.agencyId}>{nameOf('agency', r.agencyId)}</a>] : r.channel === 'KONS' ? ['Konsiyerj', nameOf('concierge', r.conciergeId)] : null,
            [r.channel === 'B2B' ? 'Misafir (hizmeti alan)' : 'Müşteri', <a href={'#musteri-' + r.customerId}>{nameOf('customer', r.customerId)}</a>],
            ['Telefon', fmtPhone((store.get('customers', r.customerId) || {}).whatsapp || (store.get('customers', r.customerId) || {}).phone)],
            r.channel === 'B2B' ? ['Ödeme yapan taraf', PAYER[r.payer]] : null, r.channel === 'B2B' ? ['Invoice muhatabı', r.invoiceParty === 'customer' ? 'Müşteri' : 'Acente'] : null,
            ['Oluşturan / güncel sorumlu', `${nameOf('user', r.createdBy)} / ${nameOf('user', r.responsibleId)}`], ['Müşteriye hatırlatma', r.remindCustomer ? 'Açık' : 'Kapalı'],
          ]} /></Card>
          {r.services.map((s, i) => <ServiceView key={s.id} r={r} s={s} i={i} />)}
        </div>
      ) : null}
      {tab === 'fin' ? <FinanceTab r={r} f={f} /> : null}
      {tab === 'docs' ? (
        <div class="stack">
          <Card title="Oluşacak belgeler" sub="Otel voucher'ı transfer var/yok bilgisini içerir; her tur için ayrı voucher">
            <ul class="issue-list">{plan.map((p) => { const d = docs.find((x) => x.key === p.key); return <li key={p.key}><Icon name="file" size={15} /><span><strong>{({ hotel: 'Otel voucher', transfer: 'Bağımsız transfer voucher', tour: 'Tur voucher' })[p.vtype]}</strong> · {p.serviceIds.map((sid) => svcMain(r.services.find((s) => s.id === sid))).join(' + ')} {d ? <Pill tone={d.status === 'cancelled' ? 'bad' : 'ok'}>{d.no} · sürüm {d.versions.length}</Pill> : <Pill tone="muted">henüz oluşturulmadı</Pill>}</span></li>; })}</ul>
          </Card>
          <Table rows={docs} onRow={(d) => openDoc(d.id)} empty={<Empty icon="file" title="Belge yok" text={r.draft ? 'Önce rezervasyonu kesinleştirin.' : 'Yukarıdaki düğmelerle voucher veya invoice oluşturun.'} />} columns={[
            { key: 'n', label: 'Belge no', render: (d) => <span class="resno">{d.no}</span> },
            { key: 't', label: 'Tür', render: (d) => docTypeLabel(d) },
            { key: 'l', label: 'Dil', render: (d) => d.lang.toUpperCase() },
            { key: 'v', label: 'Sürüm', render: (d) => d.versions.length },
            { key: 'a', label: 'Tutar', align: 'right', render: (d) => (d.total != null ? <Money v={d.total} cur={d.currency} /> : d.showPrice ? 'fiyatlı' : 'fiyatsız') },
            { key: 's', label: 'Durum', render: (d) => (d.status === 'cancelled' ? <Pill tone="bad">İptal edildi</Pill> : d.status === 'converted' ? <Pill tone="muted">Dönüştürüldü</Pill> : <Pill tone="ok">Geçerli</Pill>) },
          ]} />
        </div>
      ) : null}
      {tab === 'rem' ? (
        <div class="stack">
          <Notice>Hatırlatmalar hizmetten 2 ve 1 gün önce Türkiye saatiyle {store.settings().reminders.time} için planlanır. Tarih değişince plan güncellenir; iptal edilen hizmete gönderim yapılmaz; sorumlu değişince sonraki mesajlar yeni sorumluya gider.</Notice>
          {notes.length ? notes.map((n) => <NotificationRow key={n.id} n={n} />) : <Empty icon="bell" title="Planlanmış bildirim yok" />}
        </div>
      ) : null}
      {tab === 'log' ? <AuditList entries={audit} /> : null}
      {tab === 'notes' ? (
        <Card><KV cols={1} items={[['Müşteriye gösterilecek notlar', r.notesCustomer], ['İç notlar (müşteri belgelerinde görünmez)', r.notesInternal], ['İptal koşulları', r.cancelPolicy], ['Ekler', (r.attachments || []).length ? <span class="row">{r.attachments.map((a) => <a key={a.id} class="chip" href={attachmentUrl(a) || '#'} target="_blank" rel="noopener"><Icon name="file" size={14} />{a.name}</a>)}</span> : null]]} /></Card>
      ) : null}
    </div>
  );
}

export function AuditList({ entries }) {
  const u = app.user;
  const seeCost = canSeeCost(u, 'hotel') || canSeeCost(u, 'tour');
  if (!entries.length) return <Empty icon="history" title="Kayıt yok" />;
  return (
    <div class="card"><div class="card-body">
      <ul class="issue-list">
        {entries.map((a) => (
          <li key={a.id} style={{ display: 'block', borderBottom: '1px solid var(--line)', paddingBottom: '8px' }}>
            <div class="row-between"><span><strong>{a.userName}</strong> · {ACTION_LABEL[a.action] || a.action}{a.entityNo ? <span class="muted"> · {a.entityNo}</span> : null}</span><span class="muted small">{fmtDateTime(a.ts)}</span></div>
            {(a.changes || []).filter((c) => seeCost || c.sensitive !== 'cost').map((c, i) => <div key={i} class="small"><span class="muted">{c.label}:</span> {c.old} → <b>{c.new}</b></div>)}
            {a.note ? <div class="small muted">{a.note}</div> : null}
          </li>
        ))}
      </ul>
    </div></div>
  );
}
