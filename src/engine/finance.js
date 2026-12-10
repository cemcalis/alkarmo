// Ön muhasebe motoru
// - Satış, alış, acente payı ve iptal kayıtları "istenen durum" ile karşılaştırılarak defterine işlenir;
//   fark varsa yalnızca düzeltme / ters kayıt eklenir, hiçbir kayıt silinmez.
// - Tahsilat, ödeme, iade ve REST doğrulamaları ayrı belgeler olarak tutulur; cari satırları bunlardan türetilir.
// İşaret: + borç (taraf FTS'ye borçlanır / alacağımız artar), − alacak (FTS'nin taraf'a borcu artar ya da taraf ödedi)
import { EPS, round2, sum, todayISO, nowISO, hashId, num, SERVICE_TYPES } from '../util.js';
import { rateFor, convert } from './fx.js';

export const ACTIVE = new Set(['confirmed', 'completed']);
export const PLANNED = new Set(['pending', 'confirmed', 'completed']);
export const isActive = (s) => ACTIVE.has(s.status);

export const KIND_LABEL = {
  satis: 'Satış', alis: 'Alış', 'acente-payi': 'Acente payı', 'iptal-bedeli': 'İptal bedeli', 'iptal-cezasi': 'Tedarikçi iptal cezası',
  tahsilat: 'Tahsilat', odeme: 'Ödeme', iade: 'İade', rest: 'REST tahsilatı', 'rest-mahsup': 'REST mahsubu', avans: 'Avans', 'avans-mahsup': 'Avans mahsubu',
};

export const PAYMENT_KINDS = {
  collection: { dir: 'in', label: 'Tahsilat', parties: ['customer', 'agency'], sign: -1, kind: 'tahsilat' },
  'supplier-refund': { dir: 'in', label: 'Tedarikçiden iade', parties: ['supplier'], sign: -1, kind: 'iade' },
  'agency-refund': { dir: 'in', label: 'Acenteden geri alınan', parties: ['agency'], sign: -1, kind: 'iade' },
  'supplier-payment': { dir: 'out', label: 'Tedarikçiye ödeme', parties: ['supplier'], sign: 1, kind: 'odeme' },
  'agency-payment': { dir: 'out', label: 'Acente payı ödemesi', parties: ['agency'], sign: 1, kind: 'odeme' },
  'customer-refund': { dir: 'out', label: 'Müşteriye iade', parties: ['customer', 'agency'], sign: 1, kind: 'iade' },
  rest: { dir: 'none', label: 'REST doğrulama', parties: ['supplier'], sign: 0, kind: 'rest' },
  'advance-apply': { dir: 'none', label: 'Avans mahsubu', parties: ['customer', 'agency', 'supplier'], sign: 0, kind: 'avans-mahsup' },
};

export function svcLabel(store, s) {
  const t = SERVICE_TYPES[s.type] || s.type;
  if (s.type === 'hotel') return `${t}: ${s.hotelName || '—'}`;
  if (s.type === 'transfer') return `${t}: ${s.from || '?'} → ${s.to || '?'}`;
  if (s.type === 'tour') { const tour = store && store.get('tours', s.tourId); return `${t}: ${(tour && tour.name) || s.tourName || '—'}`; }
  return `${t}: ${s.description || '—'}`;
}
export function serviceDate(s) {
  if (s.type === 'hotel') return s.checkIn || null;
  return s.date || null;
}

// ---------- B2B tutarları ----------
// S: acenteye satış (aktif hizmetler), C: müşteriden alınacak, A: acenteden alınacak, share: acente payı
export function b2bAmounts(res, { planned = false } = {}) {
  const set = planned ? PLANNED : ACTIVE;
  const act = (res.services || []).filter((s) => set.has(s.status) || (planned && res.draft && s.status !== 'cancelled'));
  const S = sum(act, (s) => s.sale);
  const mode = res.payer || 'agency';
  const anyActive = act.length > 0;
  let C = 0, A = 0;
  if (anyActive) {
    if (mode === 'agency') { A = S; C = 0; }
    else if (mode === 'customer') { C = num(res.customerAmount) ?? S; A = Math.max(0, round2(S - C)); }
    else {
      C = num(res.customerAmount) ?? 0;
      const a = num(res.agencyAmount);
      A = a == null ? Math.max(0, round2(S - C)) : a;
    }
  }
  const share = anyActive ? Math.max(0, round2(A + C - S)) : 0;
  const shortfall = anyActive ? Math.max(0, round2(S - A - C)) : 0;
  return { S, C: round2(C), A: round2(A), share, shortfall, mode, anyActive };
}

// ---------- Tüm cari satırları (defter + ödemelerden türetilen) ----------
const lineCache = new WeakMap();
export function allLines(store) {
  const c = lineCache.get(store);
  if (c && c.v === store.version) return c.lines;
  const lines = [];
  for (const e of store.all('ledger')) lines.push({ ...e, source: 'posting' });
  for (const p of store.all('payments')) for (const l of paymentLines(store, p)) lines.push(l);
  lines.sort((a, b) => (a.date === b.date ? (a.ts < b.ts ? -1 : 1) : a.date < b.date ? -1 : 1));
  lineCache.set(store, { v: store.version, lines });
  return lines;
}

const sideSign = (party) => (party && party.type === 'supplier' ? 1 : -1);

export function paymentLines(store, p) {
  const def = PAYMENT_KINDS[p.kind];
  if (!def) return [];
  const flip = p.reversalOf ? -1 : 1;
  const base = { date: p.date, ts: p.ts || p.createdAt, paymentId: p.id, paymentNo: p.no, source: 'payment', reversal: !!p.reversalOf };
  const out = [];
  const fx = (cur) => { const r = rateFor(store, cur, p.date); return r ? { rate: r.rate, rateDate: r.rateDate, source: r.source } : null; };
  const push = (l) => {
    const f = l.currency === p.currency && p.tcmb ? p.tcmb : fx(l.currency);
    out.push({ ...base, ...l, amount: round2(l.amount * flip), fx: f, try: f ? round2(l.amount * flip * f.rate) : null, id: `${p.id}:${out.length}` });
  };
  const tag = p.reversalOf ? ' (ters kayıt)' : '';
  if (p.kind === 'rest') {
    const payer = p.payerParty;
    if (payer && p.customerApplied) push({ account: payer, currency: p.customerApplied.currency, amount: -p.customerApplied.amount, kind: 'rest', label: 'REST – tedarikçiye ödendi (doğrulandı)' + tag, resId: p.resId, serviceId: p.serviceId });
    if (p.supplierApplied) push({ account: p.party, currency: p.supplierApplied.currency, amount: p.supplierApplied.amount, kind: 'rest-mahsup', label: 'REST mahsubu (müşteri adına tahsil edildi)' + tag, resId: p.resId, serviceId: p.serviceId });
    return out;
  }
  if (p.kind === 'advance-apply') {
    const sg = sideSign(p.party);
    let consumed = 0;
    for (const a of p.allocations || []) {
      push({ account: p.party, currency: a.currency, amount: sg * a.amount, kind: 'avans-mahsup', label: 'Avans mahsubu' + tag, resId: a.resId, serviceId: a.serviceId || null });
      consumed += a.amount * (a.rate || 1);
    }
    if (consumed > EPS) push({ account: p.party, currency: p.currency, amount: -sg * round2(consumed), kind: 'avans-mahsup', label: 'Avanstan düşüldü' + tag, resId: null });
    return out;
  }
  const sg = def.sign;
  let consumed = 0;
  for (const a of p.allocations || []) {
    push({ account: p.party, currency: a.currency, amount: sg * a.amount, kind: def.kind, label: def.label + tag, resId: a.resId, serviceId: a.serviceId || null });
    consumed += a.amount * (a.rate || 1);
  }
  const rest = round2(p.amount - consumed);
  const restKind = ['collection', 'supplier-payment', 'agency-payment'].includes(p.kind) ? 'avans' : def.kind;
  const restLabel = restKind === 'avans' ? (def.dir === 'in' ? 'Avans / dağıtılmamış tahsilat' : 'Avans / dağıtılmamış ödeme') : def.label;
  if (rest > EPS) push({ account: p.party, currency: p.currency, amount: sg * rest, kind: restKind, label: restLabel + tag, resId: null });
  return out;
}
export function consumedOf(p) { return round2((p.allocations || []).reduce((a, x) => a + x.amount * (x.rate || 1), 0)); }

export function linesFor(store, type, id) {
  return allLines(store).filter((l) => l.account && l.account.type === type && l.account.id === id);
}
export function balancesOf(lines) {
  const b = {};
  for (const l of lines) {
    const x = (b[l.currency] ||= { debit: 0, credit: 0, balance: 0 });
    if (l.amount > 0) x.debit = round2(x.debit + l.amount); else x.credit = round2(x.credit - l.amount);
    x.balance = round2(x.balance + l.amount);
  }
  return b;
}
export function resLinesAll(store, resId) { return allLines(store).filter((l) => l.resId === resId); }

// Taraftan bu rezervasyon için fiilen alınan (tahsilat + doğrulanmış REST + avans mahsubu − iadeler)
export function collectedFrom(store, res, party) {
  let amount = 0, lastDate = null;
  for (const l of allLines(store)) {
    if (l.source !== 'payment' || l.resId !== res.id || !l.account || l.account.type !== party.type || l.account.id !== party.id) continue;
    if (l.currency !== res.currency) continue;
    if (['tahsilat', 'rest', 'avans-mahsup', 'iade'].includes(l.kind)) {
      amount = round2(amount - l.amount);
      if (l.amount < 0 && (!lastDate || l.date > lastDate)) lastDate = l.date;
    }
  }
  return { amount, lastDate };
}

function shareDesired(store, res, b) {
  if (!b.anyActive || b.share <= EPS || !res.customerId || b.C <= EPS) return { amount: 0 };
  const col = collectedFrom(store, res, { type: 'customer', id: res.customerId });
  const mode = store.settings().finance.agencyShareMode;
  if (col.amount + EPS >= b.C) return { amount: b.share, date: col.lastDate };
  if (mode === 'proportional' && col.amount > EPS) return { amount: round2((b.share * col.amount) / b.C), date: col.lastDate };
  return { amount: 0 };
}

// ---------- İstenen kayıtlar ----------
export function desiredPostings(store, res) {
  const out = [];
  if (!res || res.draft) return out;
  const cur = res.currency;
  const add = (key, account, currency, amount, kind, label, extra = {}) => out.push({ key, account, currency, amount: round2(amount), kind, label, ...extra });
  for (const s of res.services || []) {
    const active = isActive(s);
    const cancelled = s.status === 'cancelled';
    const lbl = svcLabel(store, s);
    if (s.supplierId && s.cost != null && s.cost !== '' && s.costCurrency) {
      add(`cost|${s.id}|${s.supplierId}|${s.costCurrency}`, { type: 'supplier', id: s.supplierId }, s.costCurrency, active ? -Number(s.cost) : 0, 'alis', `Alış – ${lbl}`, { serviceId: s.id });
    }
    if (s.supplierId && cancelled && s.cancel && Number(s.cancel.penalty) > 0) {
      const pc = s.cancel.penaltyCurrency || s.costCurrency;
      add(`pen|${s.id}|${s.supplierId}|${pc}`, { type: 'supplier', id: s.supplierId }, pc, -Number(s.cancel.penalty), 'iptal-cezasi', `Tedarikçi iptal cezası – ${lbl}`, { serviceId: s.id });
    }
    if (res.channel !== 'B2B' && res.customerId) {
      add(`sale|${s.id}|customer|${res.customerId}|${cur}`, { type: 'customer', id: res.customerId }, cur, active ? Number(s.sale) || 0 : 0, 'satis', `Satış – ${lbl}`, { serviceId: s.id });
    }
    if (cancelled && s.cancel && Number(s.cancel.fee) > 0) {
      let party = { type: 'customer', id: res.customerId };
      if (res.channel === 'B2B' && (s.cancel.feeParty !== 'customer' || !res.customerId)) party = { type: 'agency', id: res.agencyId };
      if (party.id) add(`fee|${s.id}|${party.type}|${party.id}|${cur}`, party, cur, Number(s.cancel.fee), 'iptal-bedeli', `İptal bedeli – ${lbl}`, { serviceId: s.id });
    }
  }
  if (res.channel === 'B2B' && res.agencyId) {
    const b = b2bAmounts(res);
    const ag = { type: 'agency', id: res.agencyId };
    add(`b2b-ag|${res.id}|${res.agencyId}|${cur}`, ag, cur, b.A, 'satis', 'Acenteye satış – acenteden alınacak');
    if (res.customerId) add(`b2b-cu|${res.id}|${res.customerId}|${cur}`, { type: 'customer', id: res.customerId }, cur, b.C, 'satis', 'Müşteriden alınacak tutar');
    const sh = shareDesired(store, res, b);
    add(`share|${res.id}|${res.agencyId}|${cur}`, ag, cur, -sh.amount, 'acente-payi', 'Acente payı (müşteri tahsilatından acenteye ait fark)', { dateHint: sh.date });
  }
  return out;
}

export function postedForRes(store, resId) {
  const m = new Map();
  for (const e of store.all('ledger')) {
    if (e.resId !== resId) continue;
    const g = m.get(e.key) || { amount: 0, n: 0, entries: [] };
    g.amount = round2(g.amount + e.amount);
    g.n++;
    g.entries.push(e);
    m.set(e.key, g);
  }
  return m;
}

// Fark kadar düzeltme kaydı üretir. Deterministik kimlik: aynı anda iki kişi işlese bile tek kayıt kalır.
export function syncLedger(store, res, actor, opts = {}) {
  const desired = desiredPostings(store, res);
  const posted = postedForRes(store, res.id);
  const byKey = new Map(desired.map((d) => [d.key, d]));
  const today = opts.date || todayISO();
  const entries = [];
  for (const key of new Set([...byKey.keys(), ...posted.keys()])) {
    const d = byKey.get(key);
    const p = posted.get(key) || { amount: 0, n: 0, entries: [] };
    const target = d ? d.amount : 0;
    const delta = round2(target - p.amount);
    if (Math.abs(delta) < EPS) continue;
    const proto = d || p.entries[p.entries.length - 1];
    const first = p.n === 0;
    const zeroing = !first && Math.abs(target) < EPS;
    const baseLabel = String(proto.label || '').replace(/^(Düzeltme|İptal düzeltmesi|Ters kayıt) – /, '');
    let label = baseLabel;
    if (!first) label = (zeroing ? (opts.reason === 'cancel' ? 'İptal düzeltmesi' : 'Ters kayıt') : 'Düzeltme') + ' – ' + baseLabel;
    let date = first ? (proto.kind === 'acente-payi' ? (d && d.dateHint) || today : res.saleDate || today) : today;
    if (date > today && proto.kind !== 'acente-payi') date = today;
    const fx = rateFor(store, proto.currency, date);
    entries.push({
      id: 'L' + hashId(key + '#' + p.n), key, ts: nowISO(), date, resId: res.id, resNo: res.no || null, serviceId: proto.serviceId || null,
      account: proto.account, currency: proto.currency, amount: delta, kind: proto.kind, label, correction: !first, reversal: zeroing,
      fx: fx ? { rate: fx.rate, rateDate: fx.rateDate, source: fx.source } : null, try: fx ? round2(delta * fx.rate) : null,
      by: (actor && actor.id) || 'system', note: opts.note || null,
    });
  }
  return entries;
}

// ---------- Rezervasyon finans özeti ----------
export function payerParties(res) {
  if (res.channel === 'B2B') {
    if (res.payer === 'customer') return res.customerId ? [{ type: 'customer', id: res.customerId }] : [];
    if (res.payer === 'split') return [{ type: 'agency', id: res.agencyId }, ...(res.customerId ? [{ type: 'customer', id: res.customerId }] : [])];
    return [{ type: 'agency', id: res.agencyId }];
  }
  return res.customerId ? [{ type: 'customer', id: res.customerId }] : [];
}

export function restOf(store, res) {
  let planned = 0, verified = 0, currency = null;
  const items = [];
  for (const s of res.services || []) {
    if (s.type !== 'tour' || !s.rest || !s.rest.has) continue;
    currency = s.rest.currency || res.currency;
    const pl = s.status === 'cancelled' ? 0 : Number(s.rest.amount) || 0;
    const ver = sum(store.filter('payments', (p) => p.kind === 'rest' && p.resId === res.id && p.serviceId === s.id), (p) => (p.reversalOf ? -1 : 1) * p.amount);
    planned = round2(planned + pl); verified = round2(verified + ver);
    items.push({ serviceId: s.id, supplierId: s.rest.supplierId || s.supplierId, currency, planned: pl, verified: ver, remaining: round2(pl - ver) });
  }
  return { planned, verified, remaining: round2(planned - verified), currency, items };
}

export function resFinance(store, res) {
  const cur = res.currency;
  const planned = (res.services || []).filter((s) => s.status !== 'cancelled');
  const active = (res.services || []).filter(isActive);
  const S = sum(active, (s) => s.sale);
  const plannedSale = sum(planned, (s) => s.sale);
  const fees = sum((res.services || []).filter((s) => s.status === 'cancelled' && s.cancel), (s) => s.cancel.fee);
  // Maliyet ve kâr (iptal edilmemiş hizmetler üzerinden)
  const costs = {};
  let costInCur = 0, costMissing = false;
  const dateForFx = res.saleDate || todayISO();
  for (const s of planned) {
    if (s.cost == null || s.cost === '') { if (s.type !== 'extra') costMissing = true; continue; }
    costs[s.costCurrency] = round2((costs[s.costCurrency] || 0) + Number(s.cost));
    if (s.costCurrency === cur) costInCur += Number(s.cost);
    else { const c = convert(store, Number(s.cost), s.costCurrency, cur, dateForFx); if (c) costInCur += c.amount; else costMissing = true; }
  }
  const saleBase = plannedSale;
  const activeSale = S;
  const profit = round2(saleBase - costInCur);
  const b2b = res.channel === 'B2B' ? b2bAmounts(res, { planned: true }) : null;
  // Ödeyen taraflar: planlanan tutar ve fiilen alınan
  const parties = [];
  if (res.channel === 'B2B') {
    if (res.agencyId && (b2b.A > EPS || res.payer !== 'customer')) parties.push({ party: { type: 'agency', id: res.agencyId }, planned: b2b.A });
    if (res.customerId && (b2b.C > EPS || res.payer !== 'agency')) parties.push({ party: { type: 'customer', id: res.customerId }, planned: b2b.C });
  } else if (res.customerId) parties.push({ party: { type: 'customer', id: res.customerId }, planned: plannedSale });
  let due;
  if (res.channel === 'B2B') due = b2b.anyActive ? round2(b2b.A + b2b.C + fees) : fees;
  else due = round2(plannedSale + fees);
  let collected = 0;
  const partyRows = parties.map(({ party, planned: pl }) => {
    const c = collectedFrom(store, res, party);
    collected = round2(collected + c.amount);
    return { party, planned: pl, collected: c.amount, remaining: round2(pl - c.amount) };
  });
  const remaining = round2(due - collected);
  const anyCancelled = (res.services || []).some((s) => s.status === 'cancelled');
  let payStatus = 'none';
  if (res.draft && collected <= EPS) payStatus = 'none';
  else if (due <= EPS && collected <= EPS) payStatus = 'none';
  else if (collected > due + EPS && (anyCancelled || due <= EPS)) payStatus = 'refund';
  else if (collected <= EPS) payStatus = 'unpaid';
  else if (collected + EPS < due) payStatus = 'partial';
  else payStatus = 'paid';
  // Acente payı durumu
  let shareInfo = null;
  if (res.channel === 'B2B') {
    const posted = postedForRes(store, res.id);
    const k = [...posted.keys()].find((x) => x.startsWith('share|'));
    shareInfo = { expected: b2b.share, posted: k ? -posted.get(k).amount : 0 };
  }
  // Ters bakiyeler: iade bekleyenler
  const custBal = res.customerId ? balanceForRes(store, res, { type: 'customer', id: res.customerId }) : 0;
  const agBal = res.agencyId ? balanceForRes(store, res, { type: 'agency', id: res.agencyId }) : 0;
  // Tedarikçi bakiyeleri (bu rezervasyon): + ise tedarikçiden alacağımız / iade alınacak
  const supplierBalances = [];
  const supMap = new Map();
  for (const l of allLines(store)) {
    if (l.resId !== res.id || !l.account || l.account.type !== 'supplier') continue;
    const k = l.account.id + '|' + l.currency;
    supMap.set(k, round2((supMap.get(k) || 0) + l.amount));
  }
  for (const [k, v] of supMap) { const [supplierId, currency] = k.split('|'); supplierBalances.push({ supplierId, currency, balance: v }); }
  const supplierRefunds = supplierBalances.filter((x) => x.balance > EPS && anyCancelled);
  return {
    currency: cur, sale: saleBase, activeSale, plannedSale, fees, costs, costInCur: round2(costInCur), costMissing, profit, b2b, shareInfo, supplierBalances,
    due, collected, remaining, partyRows, payStatus, rest: restOf(store, res),
    customerBalance: custBal, agencyBalance: agBal, refundToCustomer: custBal < -EPS ? -custBal : 0, supplierRefunds,
  };
}
export function balanceForRes(store, res, party) {
  return sum(allLines(store).filter((l) => l.resId === res.id && l.currency === res.currency && l.account && l.account.type === party.type && l.account.id === party.id), (l) => l.amount);
}

// ---------- Kasa ve banka ----------
export function cashEffect(p) {
  const def = PAYMENT_KINDS[p.kind];
  if (!def || def.dir === 'none' || !p.accountId) return null;
  const s = (def.dir === 'in' ? 1 : -1) * (p.reversalOf ? -1 : 1);
  return { accountId: p.accountId, amount: round2(s * p.amount) };
}
export function accountMoves(store, accountId) {
  const moves = [];
  for (const p of store.all('payments')) {
    const e = cashEffect(p);
    if (e && e.accountId === accountId) moves.push({ date: p.date, ts: p.createdAt, amount: e.amount, label: (PAYMENT_KINDS[p.kind] || {}).label + (p.reversalOf ? ' (ters kayıt)' : ''), ref: p.no, paymentId: p.id, partyName: p.partyName || '' });
  }
  for (const t of store.all('transfers')) {
    const f = t.reversalOf ? -1 : 1;
    if (t.fromAccountId === accountId) moves.push({ date: t.date, ts: t.createdAt, amount: round2(-t.amountFrom * f), label: 'Virman (çıkış)' + (t.reversalOf ? ' – ters kayıt' : ''), ref: t.no || '', transferId: t.id });
    if (t.toAccountId === accountId) moves.push({ date: t.date, ts: t.createdAt, amount: round2(t.amountTo * f), label: 'Virman (giriş)' + (t.reversalOf ? ' – ters kayıt' : ''), ref: t.no || '', transferId: t.id });
  }
  for (const x of store.all('expenses')) {
    if (x.accountId === accountId) moves.push({ date: x.date, ts: x.createdAt, amount: round2((x.reversalOf ? 1 : -1) * x.amount), label: 'Genel gider: ' + x.category + (x.reversalOf ? ' (ters kayıt)' : ''), ref: x.no || '', expenseId: x.id });
  }
  const acc = store.get('accounts', accountId);
  if (acc && Number(acc.opening)) moves.push({ date: acc.openingDate || '2026-01-01', ts: acc.createdAt, amount: Number(acc.opening), label: 'Açılış bakiyesi', ref: '' });
  moves.sort((a, b) => (a.date === b.date ? (a.ts < b.ts ? -1 : 1) : a.date < b.date ? -1 : 1));
  let run = 0;
  for (const m of moves) { run = round2(run + m.amount); m.balance = run; }
  return moves;
}
export function accountBalance(store, accountId) {
  const m = accountMoves(store, accountId);
  return m.length ? m[m.length - 1].balance : 0;
}

// ---------- Kur farkı (hizmet kârından ayrı) ----------
export function fxDiffs(store) {
  const rows = [];
  for (const p of store.all('payments')) {
    if (!['collection', 'customer-refund'].includes(p.kind)) continue;
    for (const a of p.allocations || []) {
      if (a.currency === 'TRY') continue;
      const res = store.get('reservations', a.resId);
      if (!res) continue;
      const sale = store.all('ledger').find((e) => e.resId === res.id && e.kind === 'satis' && !e.correction && e.currency === a.currency && e.fx);
      const saleRate = sale ? sale.fx.rate : (rateFor(store, a.currency, res.saleDate) || {}).rate;
      let collRate = null;
      if (p.currency === a.currency) collRate = p.tcmb ? p.tcmb.rate : (rateFor(store, a.currency, p.date) || {}).rate;
      else if (p.currency === 'TRY') collRate = a.rate;
      if (!saleRate || !collRate) continue;
      const f = (p.reversalOf ? -1 : 1) * (p.kind === 'customer-refund' ? -1 : 1);
      const saleTRY = round2(a.amount * saleRate * f), collTRY = round2(a.amount * collRate * f);
      rows.push({ paymentId: p.id, paymentNo: p.no, date: p.date, resId: res.id, resNo: res.no, currency: a.currency, amount: a.amount * f, saleRate, collRate, saleTRY, collTRY, diff: round2(collTRY - saleTRY) });
    }
  }
  return rows;
}

// ---------- Vade ----------
export function dueItems(store) {
  // Rezervasyon bazında kalan alacaklar + tedarikçiye kalan borçlar
  const today = todayISO();
  const out = [];
  for (const res of store.all('reservations')) {
    if (res.draft) continue;
    const f = resFinance(store, res);
    if (f.remaining > EPS && f.payStatus !== 'none') out.push({ type: 'receivable', res, amount: f.remaining, currency: res.currency, dueDate: res.dueDate || null, overdue: !!(res.dueDate && res.dueDate < today) });
    if (f.refundToCustomer > EPS) out.push({ type: 'refund-out', res, amount: f.refundToCustomer, currency: res.currency, dueDate: null, overdue: false });
  }
  return out;
}
