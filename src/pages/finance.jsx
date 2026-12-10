import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, DateInput, Table, Card, Pill, Money, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, KV, promptDialog, CurrencyAmounts, Stat } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { nameOf, partyName, guestOf, visibleRes, exportSheets, PARTY_TYPE } from '../ui/data.js';
import { can, isAdmin, canSeeRes } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { PAYMENT_KINDS, resFinance, linesFor, balancesOf, accountMoves, accountBalance, restOf, consumedOf, balanceForRes, allLines } from '../engine/finance.js';
import { rateFor, crossRate } from '../engine/fx.js';
import { fmtDate, fmtDateTime, fmtMoney, fmtRate, todayISO, round2, num, EPS, CURRENCIES, PAY_METHODS, EXPENSE_CATS, sum, monthOf } from '../util.js';
import { Statement } from './parties.jsx';
import { uploadAttachment, attachmentUrl } from './resform.jsx';

const KIND_OPTS = [
  ['collection', 'Tahsilat (müşteri veya acenteden)'], ['supplier-payment', 'Tedarikçiye ödeme'], ['agency-payment', 'Acente payı ödemesi'],
  ['customer-refund', 'Müşteriye / acenteye iade'], ['supplier-refund', 'Tedarikçiden iade veya alacak tahsili'], ['agency-refund', 'Acenteden geri alınan'],
];

// Bir tarafın bu işlem türü için açık kalemleri (rezervasyon bazında, rezervasyon para biriminde)
export function openItems(store, user, kind, party) {
  const out = [];
  if (!party || !party.id) return out;
  for (const r of store.all('reservations')) {
    if (r.draft || !canSeeRes(user, r)) continue;
    if (party.type === 'supplier') {
      const touches = (r.services || []).some((s) => s.supplierId === party.id || (s.rest && s.rest.supplierId === party.id));
      if (!touches) continue;
      const byCur = {};
      for (const l of allLines(store)) if (l.resId === r.id && l.account.type === 'supplier' && l.account.id === party.id) byCur[l.currency] = round2((byCur[l.currency] || 0) + l.amount);
      for (const [cur, bal] of Object.entries(byCur)) {
        if (kind === 'supplier-payment' && bal < -EPS) out.push({ r, currency: cur, remaining: -bal, label: 'Tedarikçiye kalan borç' });
        if (kind === 'supplier-refund' && bal > EPS) out.push({ r, currency: cur, remaining: bal, label: 'Tedarikçiden alacak / iade' });
      }
      continue;
    }
    const mine = party.type === 'agency' ? r.agencyId === party.id : r.customerId === party.id;
    if (!mine) continue;
    const f = resFinance(store, r);
    const bal = balanceForRes(store, r, party);
    if (kind === 'collection') {
      const row = f.partyRows.find((x) => x.party.type === party.type && x.party.id === party.id);
      const rem = row ? row.remaining : 0;
      if (rem > EPS) out.push({ r, currency: r.currency, remaining: rem, label: 'Tahsil edilecek' });
    }
    if (kind === 'customer-refund' && bal < -EPS) out.push({ r, currency: r.currency, remaining: -bal, label: 'İade edilecek' });
    if (kind === 'agency-payment' && party.type === 'agency' && bal < -EPS) out.push({ r, currency: r.currency, remaining: -bal, label: 'Acenteye ödenecek pay' });
    if (kind === 'agency-refund' && party.type === 'agency' && bal > EPS) out.push({ r, currency: r.currency, remaining: bal, label: 'Acenteden geri alınacak' });
  }
  return out;
}

export function paymentModal(init = {}) {
  openModal((close) => <PaymentForm close={close} init={init} />, { size: 'lg', sticky: true });
}
function PaymentForm({ close, init }) {
  const store = app.store;
  const u = app.user;
  const onlyOwn = !can(u, 'fin.manage');
  const [kind, setKind] = useState(init.kind || 'collection');
  const def = PAYMENT_KINDS[kind];
  const [party, setParty] = useState(init.party || { type: def.parties[0], id: null });
  const [f, setF] = useState({ date: todayISO(), amount: init.amount || null, currency: init.currency || 'EUR', method: 'Havale / EFT', accountId: null, payerName: '', receiverName: '', note: '', receipt: null });
  const [alloc, setAlloc] = useState(() => (init.resId ? { [init.resId]: { amount: null, rate: null } } : {}));
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const ptypes = def.parties.filter((t) => !onlyOwn || t === 'customer' || t === 'agency');
  const plist = party.type === 'customer' ? store.all('customers') : party.type === 'agency' ? store.all('agencies') : store.all('suppliers');
  const items = openItems(store, u, kind, party).filter((x) => !onlyOwn || x.r.createdBy === u.id || x.r.responsibleId === u.id);
  const accounts = store.filter('accounts', (a) => a.currency === f.currency);
  const tc = rateFor(store, f.currency, f.date);
  const consumed = round2(Object.entries(alloc).reduce((a, [resId, x]) => {
    const it = items.find((i) => i.r.id === resId);
    if (!it || !(x.amount > 0)) return a;
    const rate = it.currency === f.currency ? 1 : x.rate || (crossRate(store, it.currency, f.currency, f.date).rate || 0);
    return a + x.amount * rate;
  }, 0));
  const rest = round2((f.amount || 0) - consumed);
  const autoFill = () => {
    let left = f.amount || 0;
    const next = {};
    for (const it of items) {
      if (left <= EPS) break;
      const rate = it.currency === f.currency ? 1 : crossRate(store, it.currency, f.currency, f.date).rate;
      if (!rate) continue;
      const maxInPay = it.remaining * rate;
      const take = Math.min(left, maxInPay);
      next[it.r.id] = { amount: round2(take / rate), rate: it.currency === f.currency ? 1 : round2(rate * 10000) / 10000 };
      left = round2(left - take);
    }
    setAlloc(next);
  };
  const save = () => run(async () => {
    const allocations = Object.entries(alloc).filter(([, x]) => x.amount > 0).map(([resId, x]) => {
      const it = items.find((i) => i.r.id === resId);
      const cur = it ? it.currency : store.get('reservations', resId).currency;
      return { resId, amount: x.amount, currency: cur, rate: cur === f.currency ? 1 : x.rate || crossRate(store, cur, f.currency, f.date).rate };
    });
    const out = await ops.savePayment(store, u, { kind, party, ...f, allocations });
    toast(`${out.payment.no} kaydedildi.${out.rateMissing ? ' Bu tarih için TCMB kuru bulunamadı; TL karşılığı boş.' : ''}`, out.rateMissing ? 'warn' : 'ok');
    close();
  });
  const onFile = async (e) => { const file = e.currentTarget.files && e.currentTarget.files[0]; if (!file) return; try { set('receipt')(await uploadAttachment(file)); } catch (ex) { toast(ex.message, 'bad'); } };
  return (
    <ModalFrame title={def.label} sub="Her tahsilatta ödeme yapan taraf, tarih, tutar, para birimi ve yöntem kaydedilir; kalan borç otomatik hesaplanır." onClose={close}
      footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save} icon="check">Kaydet</Btn></>}>
      <div class="form-grid">
        {!init.kind ? <Field label="İşlem türü" className="wide"><Select value={kind} onChange={(v) => { setKind(v); setParty({ type: PAYMENT_KINDS[v].parties[0], id: null }); setAlloc({}); }} options={KIND_OPTS.filter(([k]) => !onlyOwn || k === 'collection')} /></Field> : null}
        <Field label="Taraf türü"><Select value={party.type} onChange={(v) => { setParty({ type: v, id: null }); setAlloc({}); }} options={ptypes.map((t) => [t, PARTY_TYPE[t]])} /></Field>
        <Field label={PARTY_TYPE[party.type]} required className="wide"><Select value={party.id} onChange={(v) => { setParty({ ...party, id: v }); setAlloc({}); }} placeholder="Seçin" options={plist.map((p) => [p.id, p.title || p.fullName])} /></Field>
        <Field label="Tarih" required hint="İşlemin gerçekleştiği gün; kur bu tarihe göre alınır"><DateInput value={f.date} max={todayISO()} onChange={set('date')} /></Field>
        <Field label="Tutar" required><NumInput value={f.amount} onChange={set('amount')} /></Field>
        <Field label="Para birimi" required><Select value={f.currency} onChange={(v) => setF({ ...f, currency: v, accountId: null })} options={CURRENCIES} /></Field>
        <Field label="Yöntem" required><Select value={f.method} onChange={set('method')} options={PAY_METHODS} /></Field>
        <Field label="Kasa / banka" required><Select value={f.accountId} onChange={set('accountId')} placeholder={accounts.length ? 'Seçin' : `${f.currency} hesabı yok`} options={accounts.map((a) => [a.id, a.name])} /></Field>
        <Field label="Ödemeyi yapan"><Input value={f.payerName} onInput={set('payerName')} placeholder="Ör. Mehmet Bey (misafir)" /></Field>
        <Field label="Parayı teslim alan"><Input value={f.receiverName} onInput={set('receiverName')} placeholder="Ör. FTS kasası / tedarikçi" /></Field>
        <Field label="Açıklama" className="wide"><Input value={f.note} onInput={set('note')} /></Field>
        <div class="field"><label>Dekont</label>{f.receipt ? <span class="chip"><Icon name="file" size={14} />{f.receipt.name}</span> : <label class="btn btn-secondary btn-sm" style={{ position: 'relative' }}>Dosya seç<input type="file" accept="image/*,application/pdf" onChange={onFile} style={{ position: 'absolute', inset: 0, opacity: 0 }} /></label>}</div>
      </div>
      <div class="price-box">
        {f.currency === 'TRY' ? <span class="small muted">TL işlem; kur dönüşümü gerekmez.</span> : tc ? <span class="small">TCMB {fmtDate(tc.rateDate)} ({rateFor(store, f.currency, f.date).type === 'ForexBuying' ? 'döviz alış' : 'seçili kur'}): <b>{fmtRate(tc.rate)}</b> · TL karşılığı <b>{fmtMoney((f.amount || 0) * tc.rate, 'TRY')}</b>. Geçmiş tarihli işlemde giriş gününün değil işlem gününün kuru kullanılır.</span> : <Notice tone="warn">Bu tarih için TCMB kuru yok; kayıt TL karşılığı olmadan yapılır (sıfır kabul edilmez).</Notice>}
      </div>
      <div class="stack-sm">
        <div class="row-between"><strong>Rezervasyonlara dağıtım</strong>{items.length ? <Btn size="sm" variant="ghost" onClick={autoFill} disabled={!(f.amount > 0)}>Tutarı sırayla dağıt</Btn> : null}</div>
        {!party.id ? <p class="muted small">Önce tarafı seçin.</p> : !items.length ? <p class="muted small">Bu taraf için açık kalem yok. Tutar avans olarak kaydedilir; sonra mahsup edilebilir.</p> : (
          <Table rows={items} keyOf={(x) => x.r.id + x.currency} dense columns={[
            { key: 'r', label: 'Rezervasyon', render: (x) => <span><span class="resno">{x.r.no}</span><span class="muted small block">{guestOf(x.r)}</span></span> },
            { key: 'k', label: 'Kalan', render: (x) => <span class="small">{x.label}<span class="block"><Money v={x.remaining} cur={x.currency} strong /></span></span> },
            { key: 'a', label: 'Düşülecek', render: (x) => <div style={{ width: '130px' }}><NumInput value={(alloc[x.r.id] || {}).amount} suffix={x.currency} onChange={(v) => setAlloc({ ...alloc, [x.r.id]: { ...(alloc[x.r.id] || {}), amount: v } })} /></div> },
            { key: 'rt', label: 'Dönüşüm kuru', render: (x) => (x.currency === f.currency ? <span class="muted small">—</span> : <div style={{ width: '120px' }}><NumInput value={(alloc[x.r.id] || {}).rate ?? round2((crossRate(store, x.currency, f.currency, f.date).rate || 0) * 10000) / 10000} onChange={(v) => setAlloc({ ...alloc, [x.r.id]: { ...(alloc[x.r.id] || {}), rate: v } })} /><span class="tiny muted">1 {x.currency} = ? {f.currency}</span></div>) },
          ]} />
        )}
        <div class="price-line"><span>Dağıtılan</span><Money v={consumed} cur={f.currency} /></div>
        <div class="price-line"><span>{rest < -EPS ? 'Dağıtım tutarı aşıyor' : 'Avans olarak kalacak'}</span><Money v={rest} cur={f.currency} signed /></div>
      </div>
    </ModalFrame>
  );
}

export function restModal(r, s) { openModal((close) => <RestForm close={close} r={r} s={s} />, { size: 'sm' }); }
function RestForm({ close, r, s }) {
  const store = app.store;
  const it = restOf(store, r).items.find((x) => x.serviceId === s.id) || { remaining: s.rest.amount, currency: s.rest.currency };
  const [f, setF] = useState({ date: todayISO() < s.date ? todayISO() : s.date, amount: Math.max(0, it.remaining), currency: s.rest.currency || r.currency, note: '' });
  const [busy, run] = useBusy();
  const save = () => run(async () => { const out = await ops.verifyRest(store, app.user, { resId: r.id, serviceId: s.id, ...f }); toast(`${out.payment.no}: REST doğrulandı.${out.warning ? ' ' + out.warning : ''}`, out.warning ? 'warn' : 'ok'); close(); });
  return (
    <ModalFrame title="REST tahsilatını doğrula" sub={`${r.no} · tedarikçi: ${nameOf('supplier', s.rest.supplierId || s.supplierId)}`} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Doğrula</Btn></>}>
      <Notice>Doğrulanan REST müşterinin borcundan ve tedarikçiye olan borcumuzdan mahsup edilir. FTS kasa veya bankasına giriş olarak kaydedilmez; alış maliyeti ve satış tutarı değişmez.</Notice>
      <div class="price-line"><span>Planlanan / kalan REST</span><span><Money v={s.rest.amount} cur={s.rest.currency} /> / <Money v={it.remaining} cur={it.currency} strong /></span></div>
      <div class="grid-2">
        <Field label="Tedarikçinin tahsil ettiği tarih"><DateInput value={f.date} max={todayISO()} onChange={(v) => setF({ ...f, date: v })} /></Field>
        <Field label="Tutar"><NumInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} suffix={f.currency} /></Field>
      </div>
      <Field label="Not"><Input value={f.note} onInput={(v) => setF({ ...f, note: v })} placeholder="Ör. tedarikçi tur günü bildirdi" /></Field>
    </ModalFrame>
  );
}

export function transferModal() { openModal((close) => <TransferForm close={close} />, { size: 'sm' }); }
function TransferForm({ close }) {
  const store = app.store;
  const acc = store.all('accounts');
  const [f, setF] = useState({ fromAccountId: acc[0] && acc[0].id, toAccountId: acc[1] && acc[1].id, amountFrom: null, amountTo: null, date: todayISO(), note: '' });
  const [busy, run] = useBusy();
  const a = store.get('accounts', f.fromAccountId), b = store.get('accounts', f.toAccountId);
  const save = () => run(async () => { const t = await ops.saveTransfer(store, app.user, f); toast(`${t.no}: virman kaydedildi (gelir/gider değildir).`); close(); });
  return (
    <ModalFrame title="Hesaplar arası virman" sub="Kasa ve banka hesapları arasındaki aktarım gelir veya gider olarak sayılmaz." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="grid-2">
        <Field label="Çıkan hesap"><Select value={f.fromAccountId} onChange={(v) => setF({ ...f, fromAccountId: v })} options={acc.map((x) => [x.id, `${x.name} (${x.currency})`])} /></Field>
        <Field label="Giren hesap"><Select value={f.toAccountId} onChange={(v) => setF({ ...f, toAccountId: v })} options={acc.map((x) => [x.id, `${x.name} (${x.currency})`])} /></Field>
        <Field label="Çıkan tutar"><NumInput value={f.amountFrom} onChange={(v) => setF({ ...f, amountFrom: v })} suffix={a && a.currency} /></Field>
        {a && b && a.currency !== b.currency ? <Field label="Giren tutar" hint="Döviz bozdurma"><NumInput value={f.amountTo} onChange={(v) => setF({ ...f, amountTo: v })} suffix={b.currency} /></Field> : <Field label="Tarih"><DateInput value={f.date} max={todayISO()} onChange={(v) => setF({ ...f, date: v })} /></Field>}
      </div>
      {a && b && a.currency !== b.currency ? <Field label="Tarih"><DateInput value={f.date} max={todayISO()} onChange={(v) => setF({ ...f, date: v })} /></Field> : null}
      <Field label="Açıklama"><Input value={f.note} onInput={(v) => setF({ ...f, note: v })} /></Field>
    </ModalFrame>
  );
}

function AccountModal({ close, item }) {
  const [f, setF] = useState(() => item ? { ...item } : { name: '', type: 'bank', currency: 'TRY', opening: 0, openingDate: todayISO(), iban: '' });
  const [busy, run] = useBusy();
  const save = () => run(async () => { await ops.saveAccount(app.store, app.user, f); toast('Hesap kaydedildi.'); close(); });
  return (
    <ModalFrame title={item ? 'Hesap' : 'Yeni kasa / banka hesabı'} sub="Hesaplar para birimine göre ayrı tutulur." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="grid-2">
        <Field label="Hesap adı" required><Input value={f.name} onInput={(v) => setF({ ...f, name: v })} /></Field>
        <Field label="Tür"><Select value={f.type} onChange={(v) => setF({ ...f, type: v })} options={[['cash', 'Kasa'], ['bank', 'Banka']]} /></Field>
        <Field label="Para birimi"><Select value={f.currency} onChange={(v) => setF({ ...f, currency: v })} options={CURRENCIES} disabled={!!item} /></Field>
        <Field label="IBAN / not"><Input value={f.iban} onInput={(v) => setF({ ...f, iban: v })} /></Field>
        <Field label="Açılış bakiyesi"><NumInput value={f.opening} onChange={(v) => setF({ ...f, opening: v })} /></Field>
        <Field label="Açılış tarihi"><DateInput value={f.openingDate} onChange={(v) => setF({ ...f, openingDate: v })} /></Field>
      </div>
    </ModalFrame>
  );
}

export function expenseModal() { openModal((close) => <ExpenseForm close={close} />, { size: 'sm' }); }
function ExpenseForm({ close }) {
  const store = app.store;
  const [f, setF] = useState({ category: 'Kira', date: todayISO(), amount: null, currency: 'TRY', accountId: null, description: '', receipt: null });
  const [busy, run] = useBusy();
  const accs = store.filter('accounts', (a) => a.currency === f.currency);
  const save = () => run(async () => { const x = await ops.saveExpense(store, app.user, f); toast(`${x.no}: gider kaydedildi.`); close(); });
  const onFile = async (e) => { const file = e.currentTarget.files && e.currentTarget.files[0]; if (!file) return; try { setF({ ...f, receipt: await uploadAttachment(file) }); } catch (ex) { toast(ex.message, 'bad'); } };
  return (
    <ModalFrame title="Genel gider" sub="Kira, reklam, internet, yazılım ve ofis gibi şirket harcamaları" onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="grid-2">
        <Field label="Kategori"><Select value={f.category} onChange={(v) => setF({ ...f, category: v })} options={EXPENSE_CATS} /></Field>
        <Field label="Tarih"><DateInput value={f.date} max={todayISO()} onChange={(v) => setF({ ...f, date: v })} /></Field>
        <Field label="Tutar"><NumInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Para birimi"><Select value={f.currency} onChange={(v) => setF({ ...f, currency: v, accountId: null })} options={CURRENCIES} /></Field>
        <Field label="Ödendiği hesap" className="span-2"><Select value={f.accountId} onChange={(v) => setF({ ...f, accountId: v })} placeholder="Seçin" options={accs.map((a) => [a.id, a.name])} /></Field>
      </div>
      <Field label="Açıklama"><Input value={f.description} onInput={(v) => setF({ ...f, description: v })} /></Field>
      <div class="field"><label>Belge</label>{f.receipt ? <span class="chip"><Icon name="file" size={14} />{f.receipt.name}</span> : <label class="btn btn-secondary btn-sm" style={{ position: 'relative' }}>Dosya seç<input type="file" accept="image/*,application/pdf" onChange={onFile} style={{ position: 'absolute', inset: 0, opacity: 0 }} /></label>}</div>
    </ModalFrame>
  );
}

function AdvanceForm({ close, party }) {
  const store = app.store;
  const u = app.user;
  const bal = balancesOf(linesFor(store, party.type, party.id).filter((l) => !l.resId));
  const curs = Object.entries(bal).filter(([, v]) => (party.type === 'supplier' ? v.balance > EPS : v.balance < -EPS));
  const [cur, setCur] = useState(curs[0] ? curs[0][0] : null);
  const kind = party.type === 'supplier' ? 'supplier-payment' : 'collection';
  const items = openItems(store, u, kind, party).filter((x) => x.currency === cur);
  const [alloc, setAlloc] = useState({});
  const [busy, run] = useBusy();
  const avail = cur ? Math.abs(bal[cur].balance) : 0;
  const used = round2(Object.values(alloc).reduce((a, v) => a + (v || 0), 0));
  const save = () => run(async () => { await ops.applyAdvance(store, u, { party, currency: cur, allocations: Object.entries(alloc).filter(([, v]) => v > 0).map(([resId, amount]) => ({ resId, amount, currency: cur })) }); toast('Avans mahsubu kaydedildi.'); close(); });
  return (
    <ModalFrame title="Avans mahsubu" sub={`${partyName(party)} · rezervasyona bağlanmamış tutarı açık kalemlere dağıtın`} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} disabled={!used || used > avail + EPS} onClick={save}>Mahsup et</Btn></>}>
      {!curs.length ? <Empty title="Mahsup edilecek avans yok" /> : (
        <>
          <Field label="Para birimi"><Select value={cur} onChange={setCur} options={curs.map(([c]) => c)} /></Field>
          <div class="price-line"><span>Kullanılabilir avans</span><Money v={avail} cur={cur} strong /></div>
          <Table rows={items} keyOf={(x) => x.r.id} dense empty={<p class="muted small">Bu para biriminde açık kalem yok.</p>} columns={[
            { key: 'r', label: 'Rezervasyon', render: (x) => <span class="resno">{x.r.no}</span> },
            { key: 'k', label: 'Kalan', align: 'right', render: (x) => <Money v={x.remaining} cur={x.currency} /> },
            { key: 'a', label: 'Mahsup', render: (x) => <div style={{ width: '130px' }}><NumInput value={alloc[x.r.id]} onChange={(v) => setAlloc({ ...alloc, [x.r.id]: v })} /></div> },
          ]} />
          <div class="price-line"><span>Mahsup toplamı</span><Money v={used} cur={cur} /></div>
        </>
      )}
    </ModalFrame>
  );
}

// ---------- Sayfalar ----------
export function Accounts() {
  const store = app.store;
  const [tab, setTab] = useState('agency');
  const coll = tab === 'customer' ? 'customers' : tab === 'agency' ? 'agencies' : 'suppliers';
  const rows = store.all(coll).map((p) => ({ p, b: balancesOf(linesFor(store, tab, p.id)) })).filter((x) => Object.keys(x.b).length);
  const totals = {};
  for (const { b } of rows) for (const [c, v] of Object.entries(b)) { const t = (totals[c] ||= { recv: 0, pay: 0 }); if (v.balance > 0) t.recv = round2(t.recv + v.balance); else t.pay = round2(t.pay - v.balance); }
  const link = (p) => (tab === 'customer' ? 'musteri-' : tab === 'agency' ? 'acente-' : 'tedarikci-') + p.id;
  const statementModal = (p) => openModal((close) => (
    <ModalFrame title={`${p.title || p.fullName} · cari ekstre`} onClose={close} footer={<><Btn variant="ghost" onClick={() => { close(); navigate(link(p)); }}>Kartı aç</Btn>{can(app.user, 'fin.manage') ? <Btn variant="secondary" onClick={() => { close(); openModal((c2) => <AdvanceForm close={c2} party={{ type: tab, id: p.id }} />, { size: 'lg' }); }}>Avans mahsubu</Btn> : null}<Btn onClick={close}>Kapat</Btn></>}>
      <Statement type={tab} id={p.id} title={p.title || p.fullName} />
    </ModalFrame>
  ), { size: 'xl' });
  return (
    <div class="stack">
      <PageHead title="Cari hesaplar" sub="Her mali hareket ilgili rezervasyona, hizmete ve cari hesaba bağlıdır. Para birimleri ayrı tutulur." actions={can(app.user, 'fin.manage') || can(app.user, 'fin.collect') ? <Btn icon="receipt" onClick={() => paymentModal({})}>Yeni işlem</Btn> : null} />
      <Tabs value={tab} onChange={setTab} tabs={[['agency', 'Acenteler'], ['customer', 'Müşteriler'], ['supplier', 'Tedarikçiler']]} />
      <div class="row">{Object.entries(totals).map(([c, t]) => <div key={c} class="stat" style={{ minWidth: '210px' }}><div class="stat-label">{c}</div><div class="small">Alacak <Money v={t.recv} cur={c} strong /></div><div class="small">Borç / avans <Money v={t.pay} cur={c} strong /></div></div>)}</div>
      <Table rows={rows} keyOf={(x) => x.p.id} onRow={(x) => statementModal(x.p)} empty={<Empty icon="wallet" title="Hareket gören hesap yok" />} columns={[
        { key: 'n', label: tab === 'customer' ? 'Müşteri' : tab === 'agency' ? 'Acente' : 'Tedarikçi', render: (x) => <strong>{x.p.title || x.p.fullName}</strong> },
        { key: 'd', label: 'Borç', align: 'right', render: (x) => <CurrencyAmounts map={Object.fromEntries(Object.entries(x.b).map(([c, v]) => [c, v.debit]))} /> },
        { key: 'a', label: 'Alacak', align: 'right', render: (x) => <CurrencyAmounts map={Object.fromEntries(Object.entries(x.b).map(([c, v]) => [c, v.credit]))} /> },
        { key: 'b', label: 'Bakiye', align: 'right', render: (x) => <span class="cur-stack">{Object.entries(x.b).map(([c, v]) => <span key={c}><Money v={Math.abs(v.balance)} cur={c} strong /> <span class="muted small">{Math.abs(v.balance) < EPS ? 'kapalı' : v.balance > 0 ? (tab === 'supplier' ? 'tedarikçiden alacak' : 'alacağımız') : (tab === 'supplier' ? 'borcumuz' : 'borcumuz / avans')}</span></span>)}</span> },
      ]} />
    </div>
  );
}

export function Payments() {
  const store = app.store;
  const u = app.user;
  const [kind, setKind] = useState(null);
  const [from, setFrom] = useState(null);
  const [to, setTo] = useState(null);
  const own = !can(u, 'fin.view');
  let rows = store.all('payments').filter((p) => (!kind || p.kind === kind) && (!from || p.date >= from) && (!to || p.date <= to));
  if (own) rows = rows.filter((p) => p.createdBy === u.id || (p.allocations || []).some((a) => { const r = store.get('reservations', a.resId); return r && (r.createdBy === u.id || r.responsibleId === u.id); }));
  rows.sort((a, b) => (a.date === b.date ? (a.createdAt < b.createdAt ? 1 : -1) : a.date < b.date ? 1 : -1));
  const reverse = async (p) => {
    const reason = await promptDialog({ title: `${p.no} ters kayıt`, message: 'Mali kayıtlar silinmez; ters kayıtla düzeltilir. Bağlı cari ve kasa hareketleri de ters çevrilir.', label: 'Gerekçe', confirmLabel: 'Ters kaydı oluştur' });
    if (!reason) return;
    try { await ops.reversePayment(store, u, p.id, reason); toast('Ters kayıt oluşturuldu.'); } catch (e) { toast(e.message, 'bad'); }
  };
  const restCandidates = can(u, 'fin.manage') ? store.filter('reservations', (r) => !r.draft).flatMap((r) => restOf(store, r).items.filter((i) => i.remaining > EPS).map((i) => ({ r, i, s: r.services.find((x) => x.id === i.serviceId) }))) : [];
  const openRest = () => openModal((close) => (
    <ModalFrame title="REST doğrula" sub="Kalan REST'i olan tur hizmetleri" onClose={close}>
      <Table rows={restCandidates} keyOf={(x) => x.s.id} empty={<Empty title="Doğrulanacak REST yok" />} onRow={(x) => { close(); restModal(x.r, x.s); }} columns={[
        { key: 'r', label: 'Rezervasyon', render: (x) => <span class="resno">{x.r.no}</span> },
        { key: 'g', label: 'Misafir', render: (x) => guestOf(x.r) },
        { key: 'd', label: 'Tur tarihi', render: (x) => fmtDate(x.s.date) },
        { key: 'k', label: 'Kalan REST', align: 'right', render: (x) => <Money v={x.i.remaining} cur={x.i.currency} strong /> },
      ]} />
    </ModalFrame>
  ));
  return (
    <div class="stack">
      <PageHead title="Tahsilat ve ödeme" sub={own ? 'Kendi satışlarınızın tahsilatları' : 'Tahsilat, ödeme, iade, REST doğrulama ve avans mahsupları'} actions={<>
        <Btn icon="receipt" onClick={() => paymentModal({ kind: 'collection' })}>Tahsilat gir</Btn>
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="wallet" onClick={() => paymentModal({})}>Ödeme / iade</Btn> : null}
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="checkCircle" onClick={openRest}>REST doğrula</Btn> : null}
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="swap" onClick={transferModal}>Virman</Btn> : null}
      </>} />
      <div class="card"><div class="card-body"><div class="form-grid">
        <Field label="Tür"><Select value={kind} onChange={setKind} placeholder="Tümü" options={Object.entries(PAYMENT_KINDS).map(([k, v]) => [k, v.label])} /></Field>
        <Field label="Başlangıç"><DateInput value={from} onChange={setFrom} /></Field>
        <Field label="Bitiş"><DateInput value={to} onChange={setTo} /></Field>
      </div></div></div>
      <Table rows={rows} rowClass={(p) => (p.reversedBy || p.reversalOf ? 'row-muted' : '')} empty={<Empty icon="receipt" title="Kayıt yok" />} columns={[
        { key: 'd', label: 'İşlem tarihi', render: (p) => <span class="nowrap">{fmtDate(p.date)}<span class="muted tiny block">giriş {fmtDateTime(p.createdAt)}</span></span> },
        { key: 'n', label: 'No', render: (p) => <span class="resno">{p.no}</span> },
        { key: 'k', label: 'Tür', render: (p) => <span>{(PAYMENT_KINDS[p.kind] || {}).label}{p.reversalOf ? <Pill tone="violet">ters kayıt</Pill> : p.reversedBy ? <Pill tone="muted">düzeltildi</Pill> : null}</span> },
        { key: 'p', label: 'Taraf', render: (p) => <span>{partyName(p.party)}{p.payerName ? <span class="muted small block">Ödeyen: {p.payerName}</span> : null}</span> },
        { key: 'a', label: 'Tutar', align: 'right', render: (p) => <span><Money v={p.amount} cur={p.currency} strong />{p.tcmb && p.currency !== 'TRY' ? <span class="muted tiny block">{fmtRate(p.tcmb.rate)} · {fmtDate(p.tcmb.rateDate)}</span> : null}</span> },
        { key: 'h', label: 'Hesap / yöntem', render: (p) => (p.kind === 'rest' ? <span class="small">Kasaya girmez (tedarikçide)</span> : p.kind === 'advance-apply' ? <span class="small">Mahsup</span> : <span class="small">{nameOf('account', p.accountId, (store.get('accounts', p.accountId) || {}).name)}<span class="muted block">{p.method}</span></span>) },
        { key: 'r', label: 'Rezervasyon', render: (p) => <span class="small">{[...(p.allocations || []).map((a) => (store.get('reservations', a.resId) || {}).no), p.resId ? (store.get('reservations', p.resId) || {}).no : null].filter(Boolean).join(', ') || <span class="muted">Avans</span>}</span> },
        { key: 'u', label: 'Giren', render: (p) => <span class="small">{nameOf('user', p.createdBy)}</span> },
        { key: 'x', label: '', render: (p) => <span class="row">{p.receipt && attachmentUrl(p.receipt) ? <a class="icon-btn" href={attachmentUrl(p.receipt)} target="_blank" rel="noopener" title="Dekont"><Icon name="file" /></a> : null}{can(u, 'fin.manage') && !p.reversalOf && !p.reversedBy ? <Btn size="sm" variant="ghost" onClick={() => reverse(p)}>Ters kayıt</Btn> : null}</span> },
      ]} />
    </div>
  );
}

export function CashBank() {
  const store = app.store;
  const u = app.user;
  const accs = store.all('accounts');
  const [sel, setSel] = useState(accs[0] && accs[0].id);
  const moves = sel ? accountMoves(store, sel).slice().reverse() : [];
  const acc = store.get('accounts', sel);
  const tot = {};
  for (const a of accs) tot[a.currency] = round2((tot[a.currency] || 0) + accountBalance(store, a.id));
  return (
    <div class="stack">
      <PageHead title="Kasa ve banka" sub="Hesaplar para birimine göre ayrıdır. Virman gelir veya gider sayılmaz; REST kasaya girmez." actions={<>
        {can(u, 'fin.manage') ? <Btn variant="secondary" icon="swap" onClick={transferModal}>Virman</Btn> : null}
        {isAdmin(u) ? <Btn icon="plus" onClick={() => openModal((close) => <AccountModal close={close} />, { size: 'sm' })}>Hesap ekle</Btn> : null}
      </>} />
      <div class="row">{Object.entries(tot).map(([c, v]) => <div key={c} class="stat" style={{ minWidth: '170px' }}><div class="stat-label">Toplam {c}</div><div class="stat-value"><Money v={v} cur={c} /></div></div>)}</div>
      <div class="attention">
        {accs.map((a) => <Stat key={a.id} label={`${a.type === 'cash' ? 'Kasa' : 'Banka'} · ${a.currency}`} value={<Money v={accountBalance(store, a.id)} cur={a.currency} />} sub={a.name} tone={sel === a.id ? 'accent' : null} onClick={() => setSel(a.id)} />)}
      </div>
      {acc ? (
        <Card title={acc.name} sub={`${acc.currency} · hareketler (yeniden eskiye)`} pad={false} actions={isAdmin(u) ? <Btn size="sm" variant="ghost" icon="edit" onClick={() => openModal((close) => <AccountModal close={close} item={acc} />, { size: 'sm' })}>Düzenle</Btn> : null}>
          <Table rows={moves} keyOf={(m, i) => i} empty={<Empty title="Hareket yok" />} columns={[
            { key: 'd', label: 'Tarih', render: (m) => fmtDate(m.date) },
            { key: 'l', label: 'İşlem', render: (m) => <span>{m.label}{m.partyName ? <span class="muted small block">{m.partyName}</span> : null}</span> },
            { key: 'r', label: 'Belge', render: (m) => <span class="resno small">{m.ref}</span> },
            { key: 'i', label: 'Giriş', align: 'right', render: (m) => (m.amount > 0 ? <Money v={m.amount} cur={acc.currency} /> : '') },
            { key: 'o', label: 'Çıkış', align: 'right', render: (m) => (m.amount < 0 ? <Money v={-m.amount} cur={acc.currency} /> : '') },
            { key: 'b', label: 'Bakiye', align: 'right', render: (m) => <Money v={m.balance} cur={acc.currency} strong /> },
          ]} />
        </Card>
      ) : <Empty icon="bank" title="Hesap tanımlı değil" />}
    </div>
  );
}

export function Expenses() {
  const store = app.store;
  const u = app.user;
  const [month, setMonth] = useState(monthOf(todayISO()));
  const all = store.all('expenses').sort((a, b) => (a.date < b.date ? 1 : -1));
  const rows = all.filter((x) => !month || x.date.startsWith(month));
  const byCat = {};
  for (const x of rows) { const s = x.reversalOf ? -1 : 1; byCat[x.category] ||= {}; byCat[x.category][x.currency] = round2((byCat[x.category][x.currency] || 0) + s * x.amount); }
  const months = [...new Set(all.map((x) => x.date.slice(0, 7)))].sort().reverse();
  const reverse = async (x) => { const reason = await promptDialog({ title: `${x.no} ters kayıt`, label: 'Gerekçe' }); if (!reason) return; try { await ops.reverseExpense(store, u, x.id, reason); toast('Ters kayıt oluşturuldu.'); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <div class="stack">
      <PageHead title="Genel giderler" sub="Dönem sonucu hesaplanırken genel giderler dikkate alınır; hizmet kârından ayrı izlenir." actions={can(u, 'fin.manage') ? <Btn icon="plus" onClick={expenseModal}>Gider ekle</Btn> : null} />
      <Field label="Dönem"><Select value={month} onChange={setMonth} placeholder="Tüm dönemler" options={months.map((m) => [m, m])} /></Field>
      <div class="attention">{Object.entries(byCat).map(([c, m]) => <div key={c} class="stat"><div class="stat-label">{c}</div><div><CurrencyAmounts map={m} /></div></div>)}</div>
      <Table rows={rows} rowClass={(x) => (x.reversalOf || x.reversedBy ? 'row-muted' : '')} empty={<Empty icon="coins" title="Bu dönemde gider yok" />} columns={[
        { key: 'd', label: 'Tarih', render: (x) => fmtDate(x.date) },
        { key: 'n', label: 'No', render: (x) => <span class="resno">{x.no}</span> },
        { key: 'c', label: 'Kategori', render: (x) => <span>{x.category}{x.reversalOf ? <Pill tone="violet">ters kayıt</Pill> : null}</span> },
        { key: 'a', label: 'Açıklama', render: (x) => x.description || '—' },
        { key: 'h', label: 'Hesap', render: (x) => (store.get('accounts', x.accountId) || {}).name },
        { key: 't', label: 'Tutar', align: 'right', render: (x) => <Money v={(x.reversalOf ? -1 : 1) * x.amount} cur={x.currency} strong /> },
        { key: 'x', label: '', render: (x) => <span class="row">{x.receipt && attachmentUrl(x.receipt) ? <a class="icon-btn" href={attachmentUrl(x.receipt)} target="_blank" rel="noopener" title="Belge"><Icon name="file" /></a> : null}{can(u, 'fin.manage') && !x.reversalOf && !x.reversedBy ? <Btn size="sm" variant="ghost" onClick={() => reverse(x)}>Ters kayıt</Btn> : null}</span> },
      ]} />
    </div>
  );
}
