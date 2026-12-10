import { useState, useMemo, useRef, useEffect } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Segmented, DateInput, TimeInput, Pill, Money, Card, Notice, toast, openModal, ModalFrame, cx, PageHead, IconBtn, Empty } from '../ui/kit.jsx';
import { Icon, SVC_ICON } from '../ui/icons.jsx';
import { nameOf, svcMain } from '../ui/data.js';
import { can, isAdmin, canSeeCost, canSeeProfit } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { validateReservation, serviceTitle } from '../engine/validate.js';
import { b2bAmounts, resFinance } from '../engine/finance.js';
import { suppliersForTour, findTariff, CH_LABEL } from '../engine/pricing.js';
import { localParse, buildPrompt, sanitizeAiDraft, draftToForm } from '../engine/ai.js';
import { clone, uid, todayISO, addDays, fmtDate, fmtMonth, fmtMoney, round2, num, sum, EPS, CURRENCIES, CITIES, COUNTRIES, LANGUAGES, TOUR_LANGS, BOARDS, VEHICLES, TRANSFER_CLASSES, SERVICE_TYPES, CHANNELS, PAYER, matches, phoneKey, normPhone } from '../util.js';
import { AgencyModal, CustomerPickerList } from './parties.jsx';
import { api } from '../client/api.js';

const AIRPORTS = ['Antalya Havalimanı (AYT)', 'Dalaman Havalimanı', 'Milas-Bodrum Havalimanı (BJV)', 'Gazipaşa-Alanya Havalimanı (GZP)', 'İstanbul Havalimanı (IST)', 'Sabiha Gökçen Havalimanı (SAW)', 'İzmir Adnan Menderes Havalimanı (ADB)', 'Kapadokya Havalimanı (NAV)', 'Kayseri Havalimanı (ASR)', 'Ankara Esenboğa Havalimanı (ESB)'];

export async function uploadAttachment(file) {
  if (app.server) {
    const max = (app.caps.maxUploadMb || 15) * 1048576;
    if (file.size > max) throw new Error(`Dosya en fazla ${app.caps.maxUploadMb || 15} MB olabilir.`);
    return api.upload('/api/files', file);
  }
  const a = app.caps.assets;
  if (a) {
    const r = await a.upload(file);
    return { id: uid(8), name: file.name, size: file.size, type: file.type, assetId: r.id, url: r.url };
  }
  if (file.size > 180 * 1024) throw new Error('Bu görünümde dosya eki en fazla 180 KB olabilir.');
  const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
  const id = uid(10);
  await app.store.put('files', { id, name: file.name, size: file.size, type: file.type, dataUrl, ts: new Date().toISOString(), by: app.user.id });
  return { id: uid(8), name: file.name, size: file.size, type: file.type, fileId: id };
}
export function attachmentUrl(a) {
  if (app.server) return a && a.fileId ? '/api/files/' + encodeURIComponent(a.fileId) : null;
  if (a.url) return a.url;
  if (a.assetId) return '/_blob/' + a.assetId;
  const f = a.fileId && app.store.get('files', a.fileId);
  return f ? f.dataUrl : null;
}

function custProxy(store, newCust) {
  const p = Object.create(store);
  p.get = (c, id) => (c === 'customers' && id === '__new' ? { id: '__new', ...newCust } : store.get(c, id));
  return p;
}

// ---------- AI paneli ----------
function AiPanel({ onApply, onClose }) {
  const store = app.store;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const aiReady = app.server ? !!app.caps.ai : !!app.caps.sample;
  const [engine, setEngine] = useState(aiReady ? 'claude' : 'local');
  const [err, setErr] = useState('');
  const ctl = useRef(null);
  const parse = async () => {
    setErr(''); setResult(null);
    if (!text.trim()) { setErr('Önce rezervasyon metnini yazın veya yapıştırın.'); return; }
    setBusy(true);
    let draft = null, used = engine;
    try {
      if (engine === 'claude' && app.server && app.caps.ai) {
        try { draft = (await api.post('/api/ai/parse', { text })).draft; }
        catch (e) { used = 'local'; setErr((e && e.message) || 'AI yanıt veremedi; kural tabanlı çözümleyici kullanıldı.'); draft = localParse(text); }
      } else if (engine === 'claude' && app.caps.sample) {
        ctl.current = new AbortController();
        try {
          const obj = await app.caps.sample.json(buildPrompt(text, store), { modelTier: 'quick', signal: ctl.current.signal });
          draft = sanitizeAiDraft(obj);
        } catch (e) {
          if (e && e.code === 'cancelled') { setBusy(false); return; }
          used = 'local';
          setErr(e && e.code === 'not_granted' ? 'Claude kullanımına izin verilmedi; kural tabanlı çözümleyici kullanıldı.' : 'Claude yanıt veremedi (' + ((e && e.code) || 'hata') + '); kural tabanlı çözümleyici kullanıldı.');
          draft = localParse(text);
        }
      } else draft = localParse(text);
      const { form, filled, notes } = draftToForm(store, draft, { newServiceId: () => uid(8) });
      // Eksik alanlar: uygulamanın kendi doğrulaması (AI'ın tahminine dayanmaz)
      const probe = { ...ops.newReservation(app.user), ...form, customerId: form.customerMatchId || (form.customerDraft.fullName ? '__new' : null), currency: form.currency };
      const ps = custProxy(store, { fullName: form.customerDraft.fullName, phone: form.customerDraft.phone });
      const v = validateReservation(ps, probe, {});
      setResult({ form, filled, notes, v, used });
    } finally { setBusy(false); }
  };
  return (
    <div class="ai-panel">
      <div class="row-between">
        <h3><Icon name="sparkle" />AI destekli hızlı giriş</h3>
        <div class="row">
          {aiReady ? <Segmented value={engine} onChange={setEngine} name="Çözümleyici" options={[['claude', 'Claude'], ['local', 'Kural tabanlı']]} /> : <span class="muted small">Kural tabanlı çözümleyici</span>}
          <IconBtn icon="x" title="Paneli kapat" onClick={onClose} />
        </div>
      </div>
      <p class="small muted">Rezervasyon detayını serbest metin olarak yazın veya yapıştırın. Sistem yalnızca taslak hazırlar; metinde olmayan bilgiyi tahmin etmez. Siz kontrol edip kaydetmeden rezervasyon, voucher, tahsilat veya cari hareket oluşmaz.</p>
      <Textarea value={text} onInput={setText} rows={6} placeholder={'Dalaman havalimanı → Jiva Beach Resort\nİsim: Sarah Ashraf\nTarih: 18.10.2026\nVarış saati: 11:20\nUçak kodu: VF3422\nVİP TRANSFER'} />
      <div class="row">
        <Btn icon="sparkle" busy={busy} onClick={parse}>Metni çözümle</Btn>
        {busy && ctl.current ? <Btn variant="ghost" onClick={() => ctl.current.abort()}>Durdur</Btn> : null}
        <button class="link-btn small" onClick={() => setText('Dalaman havalimanı → Jiva Beach Resort\nİsim: Sarah Ashraf\nTarih: 18.10.2026\nVarış saati: 11:20\nUçak kodu: VF3422\nVİP TRANSFER')}>Dokümandaki örneği doldur</button>
      </div>
      {err ? <Notice tone="warn">{err}</Notice> : null}
      {result ? (
        <div class="stack-sm">
          <div class="ai-grid">
            <div class="ai-col">
              <h4>Doldurulan alanlar ({result.filled.length})</h4>
              {result.filled.length ? result.filled.map((f, i) => <span key={i} class="chip"><span class="muted">{f.label}</span><b>{f.value}</b></span>) : <p class="muted small">Alan bulunamadı.</p>}
            </div>
            <div class="ai-col">
              <h4>Eksik zorunlu alanlar ({result.v.errors.length})</h4>
              <ul class="issue-list">{result.v.errors.map((e, i) => <li key={i} class="issue-err"><Icon name="alert" size={15} />{e.msg}</li>)}</ul>
            </div>
            <div class="ai-col">
              <h4>Kontrol uyarıları</h4>
              <ul class="issue-list">
                {[...result.notes, ...result.v.warnings.map((w) => w.msg)].map((m, i) => <li key={i} class="issue-warn"><Icon name="info" size={15} />{m}</li>)}
                {!result.notes.length && !result.v.warnings.length ? <li class="issue-ok"><Icon name="check" size={15} />Uyarı yok</li> : null}
              </ul>
            </div>
          </div>
          <div class="row">
            <Btn icon="arrowRight" onClick={() => onApply(result)}>Taslağı forma aktar</Btn>
            <span class="muted small">Çözümleyici: {result.used === 'claude' ? 'Claude' : 'kural tabanlı'} · aktarınca hiçbir kayıt oluşmaz</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------- Hizmet editörleri ----------
function SupplierSelect({ type, value, onChange, ids, allowAll = true }) {
  const store = app.store;
  let list = store.filter('suppliers', (s) => s.active !== false && (s.types || []).includes(type));
  if (ids) {
    const set = new Set(ids);
    list = [...list.filter((s) => set.has(s.id)), ...(allowAll ? list.filter((s) => !set.has(s.id)) : [])];
  }
  const cur = value && store.get('suppliers', value);
  if (cur && !list.some((s) => s.id === value)) list = [cur, ...list];
  return <Select value={value} onChange={onChange} placeholder="Tedarikçi seçin" options={list.map((s) => [s.id, s.title + (ids && !ids.includes(s.id) ? ' (bu ay tarife yok)' : '') + (s.active === false ? ' (pasif)' : '')])} />;
}
function ChildAges({ n, ages, onChange }) {
  const arr = Array.from({ length: Number(n) || 0 }, (_, i) => (ages || [])[i] ?? '');
  if (!arr.length) return null;
  return (
    <Field label="Çocuk yaşları" required>
      <div class="row">{arr.map((a, i) => <div key={i} style={{ width: '70px' }}><NumInput value={a === '' ? null : a} onChange={(v) => { const x = [...arr]; x[i] = v == null ? '' : v; onChange(x); }} placeholder="yaş" /></div>)}</div>
    </Field>
  );
}
function CostFields({ s, set, label = 'Alış maliyeti' }) {
  return (
    <>
      <Field label={label} hint="Müşteri belgelerinde görünmez"><NumInput value={s.cost} onChange={(v) => set({ cost: v })} /></Field>
      <Field label="Maliyet para birimi"><Select value={s.costCurrency} onChange={(v) => set({ costCurrency: v })} options={CURRENCIES} /></Field>
    </>
  );
}

function HotelFields({ s, set, res }) {
  const u = app.user;
  return (
    <div class="form-grid">
      <Field label="Otel adı" required><Input value={s.hotelName} onInput={(v) => set({ hotelName: v })} list="hotel-list" /></Field>
      <Field label="Şehir" required><Select value={s.city} onChange={(v) => set({ city: v })} options={CITIES} placeholder="Seçin" /></Field>
      <Field label="Tedarikçi" required><SupplierSelect type="hotel" value={s.supplierId} onChange={(v) => { const sup = app.store.get('suppliers', v); set({ supplierId: v, ...(sup && !s.hotelName ? { hotelName: sup.title, city: sup.city || s.city } : {}) }); }} /></Field>
      <Field label="Giriş" required><DateInput value={s.checkIn} onChange={(v) => set({ checkIn: v, checkOut: s.checkOut && s.checkOut > v ? s.checkOut : v ? addDays(v, 3) : s.checkOut })} /></Field>
      <Field label="Çıkış" required><DateInput value={s.checkOut} min={s.checkIn ? addDays(s.checkIn, 1) : undefined} onChange={(v) => set({ checkOut: v })} /></Field>
      <Field label="Oda sayısı" required><NumInput value={s.rooms} onChange={(v) => set({ rooms: v })} min={1} /></Field>
      <Field label="Oda tipi" required><Input value={s.roomType} onInput={(v) => set({ roomType: v })} placeholder="Standart, Deluxe, Aile…" /></Field>
      <Field label="Pansiyon" required><Select value={s.board} onChange={(v) => set({ board: v })} options={Object.entries(BOARDS)} placeholder="Seçin" /></Field>
      <Field label="Yetişkin" required><NumInput value={s.adults} onChange={(v) => set({ adults: v })} min={0} /></Field>
      <Field label="Çocuk"><NumInput value={s.children} onChange={(v) => set({ children: v || 0, childAges: (s.childAges || []).slice(0, v || 0) })} min={0} /></Field>
      <div class="wide"><ChildAges n={s.children} ages={s.childAges} onChange={(x) => set({ childAges: x })} /></div>
      <Field label="Misafir adları" required hint="Her satıra bir kişi" className="wide"><Textarea rows={2} value={(s.guests || []).join('\n')} onInput={(v) => set({ guests: v.split('\n').map((x) => x.trim()).filter(Boolean) })} /></Field>
      <Field label="Otel onay numarası"><Input value={s.confirmationNo} onInput={(v) => set({ confirmationNo: v })} /></Field>
      <Field label="Transfer"><Segmented value={s.transfer || 'no'} onChange={(v) => set({ transfer: v })} name="Transfer" options={[['yes', 'Transfer var'], ['no', 'Transfer yok']]} /></Field>
      <Field label={`Satış tutarı (${res.currency})`} required hint={res.channel === 'B2B' ? 'Acenteye satış fiyatı' : 'Müşteriye satış'}><NumInput value={s.sale} onChange={(v) => set({ sale: v })} /></Field>
      {canSeeCost(u, 'hotel') ? <CostFields s={s} set={set} /> : <Field label="Alış maliyeti"><span class="muted small">Yetkili kişi girer</span></Field>}
      <Field label="Müşteriye görünen not" className="wide"><Input value={s.customerNote} onInput={(v) => set({ customerNote: v })} /></Field>
    </div>
  );
}

function TransferFields({ s, set, res }) {
  const u = app.user;
  return (
    <div class="form-grid">
      <Field label="Yön"><Select value={s.direction} onChange={(v) => set({ direction: v || 'other' })} options={[['arrival', 'Geliş (havalimanı → otel)'], ['departure', 'Dönüş (otel → havalimanı)'], ['other', 'Ara transfer']]} /></Field>
      <Field label="Alınış noktası" required><Input value={s.from} onInput={(v) => set({ from: v })} list="place-list" /></Field>
      <Field label="Bırakılış noktası" required><Input value={s.to} onInput={(v) => set({ to: v })} list="place-list" /></Field>
      <Field label="Tarih" required><DateInput value={s.date} onChange={(v) => set({ date: v })} /></Field>
      <Field label="Araç alınış saati" required hint="Uçuş saatinden ayrıdır"><TimeInput value={s.pickupTime} onChange={(v) => set({ pickupTime: v })} /></Field>
      <Field label="Uçuş numarası"><Input value={s.flightNo} onInput={(v) => set({ flightNo: v.toUpperCase().replace(/\s+/g, '') })} placeholder="TK2412" /></Field>
      <Field label={s.direction === 'departure' ? 'Uçuş kalkış saati' : 'Uçuş varış saati'}><TimeInput value={s.flightTime} onChange={(v) => set({ flightTime: v })} /></Field>
      <Field label="Kişi sayısı" required><NumInput value={s.pax} onChange={(v) => set({ pax: v })} min={1} /></Field>
      <Field label="Araç tipi" required><Select value={s.vehicle} onChange={(v) => set({ vehicle: v })} options={VEHICLES} placeholder="Seçin" /></Field>
      <Field label="Hizmet tipi"><Select value={s.serviceClass} onChange={(v) => set({ serviceClass: v })} options={TRANSFER_CLASSES} placeholder="Seçin" /></Field>
      <Field label="Tedarikçi" required><SupplierSelect type="transfer" value={s.supplierId} onChange={(v) => set({ supplierId: v })} /></Field>
      <Field label="Şoför"><Input value={s.driverName} onInput={(v) => set({ driverName: v })} placeholder="Varsa" /></Field>
      <Field label="Şoför telefonu"><Input value={s.driverPhone} onInput={(v) => set({ driverPhone: v })} inputMode="tel" placeholder="+90…" /></Field>
      <Field label={`Satış tutarı (${res.currency})`} required><NumInput value={s.sale} onChange={(v) => set({ sale: v })} /></Field>
      {canSeeCost(u, 'transfer') ? <CostFields s={s} set={set} /> : <Field label="Alış maliyeti"><span class="muted small">Yetkili kişi girer</span></Field>}
      <Field label="Özel istekler" className="wide"><Input value={s.special} onInput={(v) => set({ special: v })} placeholder="Bebek koltuğu, tabela, ek bagaj…" /></Field>
    </div>
  );
}

function TourFields({ s, set, res, orig }) {
  const store = app.store;
  const u = app.user;
  const tours = store.filter('tours', (t) => t.active !== false || t.id === s.tourId);
  const tour = store.get('tours', s.tourId);
  const supIds = s.tourId ? suppliersForTour(store, s.tourId, s.date) : [];
  const std = s.priceStd;
  const canOverride = can(u, 'price.override');
  const seeCost = canSeeCost(u, 'tour');
  return (
    <div class="stack">
      <div class="form-grid">
        <Field label="Tur" required><Select value={s.tourId} onChange={(v) => { const t = store.get('tours', v); set({ tourId: v, pickupPoint: s.pickupPoint || (t && t.defaultPickup) || '', included: (t && t.included) || '', language: s.language || (t && t.languages && t.languages[0]) || '' }); }} placeholder="Tur seçin" options={tours.map((t) => [t.id, t.name + (t.city ? ` · ${t.city}` : '')])} /></Field>
        <Field label="Tur tarihi" required hint="Tarife turun yapılacağı aya göre seçilir"><DateInput value={s.date} onChange={(v) => set({ date: v })} /></Field>
        <Field label="Tedarikçi" required><SupplierSelect type="tour" value={s.supplierId} onChange={(v) => set({ supplierId: v })} ids={supIds} /></Field>
        <Field label="Yetişkin" required><NumInput value={s.adults} onChange={(v) => set({ adults: v })} min={0} /></Field>
        <Field label="Çocuk"><NumInput value={s.children} onChange={(v) => set({ children: v || 0, childAges: (s.childAges || []).slice(0, v || 0) })} min={0} /></Field>
        <div class="wide"><ChildAges n={s.children} ages={s.childAges} onChange={(x) => set({ childAges: x })} /></div>
        <Field label="Alınış noktası" required><Input value={s.pickupPoint} onInput={(v) => set({ pickupPoint: v })} /></Field>
        <Field label="Alınış saati" required><TimeInput value={s.pickupTime} onChange={(v) => set({ pickupTime: v })} /></Field>
        <Field label="Dil" required><Select value={s.language} onChange={(v) => set({ language: v })} options={(tour && tour.languages && tour.languages.length ? tour.languages : TOUR_LANGS)} placeholder="Seçin" /></Field>
        <Field label="Dahil olan hizmetler" className="wide"><Input value={s.included} onInput={(v) => set({ included: v })} /></Field>
      </div>
      <div class="price-box">
        {!s.tourId || !s.supplierId || !s.date ? <span class="muted small">Tur, tarih ve tedarikçi seçildiğinde {CH_LABEL[res.channel === 'KONS' ? 'kons' : res.channel === 'B2B' ? 'b2b' : 'b2c']} standart satış fiyatı otomatik gelir.</span>
          : s.tariffMissing ? <Notice tone="bad" title="Eksik fiyat">Bu tedarikçi için {fmtMonth(s.date.slice(0, 7))} tarifesi yok. Sıfır maliyet kabul edilmez; yönetici tarife girmeden veya maliyeti onaylamadan kayıt kesinleştirilemez.</Notice>
            : std ? (
              <>
                <div class="price-line"><span>{CH_LABEL[std.channel]} standart satış · {fmtMonth(std.month)} · {std.unit === 'group' ? 'grup başı' : 'kişi başı'}</span><strong><Money v={std.total} cur={res.currency} /></strong></div>
                {std.fx ? <div class="price-line small muted"><span>Tarife {std.fx.from}; {fmtDate(std.fx.rateDate)} TCMB çapraz kuruyla çevrildi</span><span>{fmtMoney(std.fx.original, std.fx.from)}</span></div> : null}
                {std.counts && (std.counts.free || std.counts.children) ? <div class="small muted">Yaş kuralı: {std.counts.free} ücretsiz (≤{std.counts.freeMax}), {std.counts.children} çocuk (≤{std.counts.childMax}), {std.counts.adults} yetişkin</div> : null}
                <div class="row-between">
                  <Field label={`Uygulanan satış (${res.currency})`} hint={canOverride ? 'Değiştirirseniz yöneticiye "Satış fiyatı değiştirildi" uyarısı düşer' : 'Fiyat değiştirme yetkiniz yok'}>
                    <NumInput value={s.sale} disabled={!canOverride} onChange={(v) => set({ sale: v, saleManual: true })} />
                  </Field>
                  {s.overridden ? <span class="row"><Pill tone="violet" icon="tag">Standarttan farklı: {fmtMoney(round2((s.sale || 0) - std.total), res.currency)}</Pill><Btn size="sm" variant="ghost" onClick={() => set({ saleManual: false })}>Standarda dön</Btn></span> : <Pill tone="ok" icon="check">Standart fiyat</Pill>}
                </div>
                {seeCost ? (
                  <div class="price-line small"><span>Alış maliyeti (yalnızca yetkili görür)</span><span><Money v={s.cost} cur={s.costCurrency} />{s.costSource === 'admin' ? ' · yönetici' : ''}</span></div>
                ) : <div class="small muted">Alış fiyatı arka planda tarifeden alınır; satış personeline gösterilmez.</div>}
                {s.costProposal && seeCost ? (
                  <Notice tone="warn" title="Maliyet yeniden hesaplandı">Yeni koşullara göre maliyet {fmtMoney(s.costProposal.cost, s.costProposal.currency)} (kayıtlı: {fmtMoney(s.cost, s.costCurrency)}). Mevcut maliyet sessizce değişmez.
                    <div style={{ marginTop: '6px' }}><Check checked={!!s._acceptCost} onChange={(v) => set({ _acceptCost: v })} label="Kaydederken yeni maliyeti uygula" /></div>
                  </Notice>
                ) : s.costProposal ? <Notice tone="warn">Tarih, tedarikçi veya kişi sayısı değişti; yeni maliyet yönetici kontrolüne düşecek.</Notice> : null}
              </>
            ) : null}
      </div>
      <div class="stack-sm">
        <Check checked={!!(s.rest && s.rest.has)} onChange={(v) => set({ rest: { ...(s.rest || {}), has: v, currency: (s.rest && s.rest.currency) || res.currency, supplierId: (s.rest && s.rest.supplierId) || s.supplierId } })} label="REST var" hint="Müşterinin FTS yerine doğrudan tur tedarikçisine ödeyeceği tutar. Voucher'a yazılması ödeme alındığı anlamına gelmez." />
        {s.rest && s.rest.has ? (
          <div class="form-grid">
            <Field label="REST tutarı" required><NumInput value={s.rest.amount} onChange={(v) => set({ rest: { ...s.rest, amount: v } })} /></Field>
            <Field label="REST para birimi" required><Select value={s.rest.currency} onChange={(v) => set({ rest: { ...s.rest, currency: v } })} options={CURRENCIES} /></Field>
            <Field label="Ödemeyi alacak tedarikçi"><SupplierSelect type="tour" value={s.rest.supplierId || s.supplierId} onChange={(v) => set({ rest: { ...s.rest, supplierId: v } })} /></Field>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ExtraFields({ s, set, res }) {
  const u = app.user;
  return (
    <div class="form-grid">
      <Field label="Açıklama" required className="wide"><Input value={s.description} onInput={(v) => set({ description: v })} placeholder="Ör. doğum günü pastası, ek bagaj" /></Field>
      <Field label="Miktar"><NumInput value={s.qty} onChange={(v) => set({ qty: v || 1 })} min={1} /></Field>
      <Field label={`Birim fiyat (${res.currency})`} required><NumInput value={s.unitPrice} onChange={(v) => set({ unitPrice: v, sale: round2((Number(s.qty) || 1) * (v || 0)) })} /></Field>
      <Field label="Tedarikçi (varsa)"><Select value={s.supplierId} onChange={(v) => set({ supplierId: v })} placeholder="Yok" options={app.store.filter('suppliers', (x) => x.active !== false).map((x) => [x.id, x.title])} /></Field>
      {canSeeCost(u, 'extra') ? <CostFields s={s} set={set} /> : null}
    </div>
  );
}

function ServiceCard({ s, i, res, orig, onChange, onRemove, onAddReturn, removable }) {
  const set = (patch) => onChange(i, patch);
  const cancelled = s.status === 'cancelled';
  return (
    <div class={cx('svc', cancelled && 'is-cancelled')}>
      <div class="svc-head">
        <span class={'svc-ico ' + s.type}><Icon name={SVC_ICON[s.type]} size={16} /></span>
        <span class="svc-title">{serviceTitle(app.store, s, i)}</span>
        {cancelled ? <Pill tone="bad">İptal edildi</Pill> : (
          <Select value={s.status} onChange={(v) => set({ status: v })} className="sel-sm" options={[['pending', 'Onay bekliyor'], ['confirmed', 'Onaylı'], ['completed', 'Tamamlandı']]} />
        )}
        {s.type === 'transfer' && s.direction === 'arrival' && onAddReturn ? <Btn size="sm" variant="ghost" icon="swap" onClick={() => onAddReturn(s)}>Dönüş ekle</Btn> : null}
        {removable ? <IconBtn icon="x" title="Hizmeti kaldır" onClick={() => onRemove(i)} /> : null}
      </div>
      {cancelled ? <div class="svc-body"><p class="muted small">Bu hizmet iptal edildi; diğer hizmetler etkilenmedi. İptal bilgileri rezervasyon detayında.</p></div> : (
        <div class="svc-body">
          {s.type === 'hotel' ? <HotelFields s={s} set={set} res={res} /> : null}
          {s.type === 'transfer' ? <TransferFields s={s} set={set} res={res} /> : null}
          {s.type === 'tour' ? <TourFields s={s} set={set} res={res} orig={orig} /> : null}
          {s.type === 'extra' ? <ExtraFields s={s} set={set} res={res} /> : null}
        </div>
      )}
    </div>
  );
}

function CustomerBlock({ r, setR, mode, setMode, nc, setNc }) {
  const store = app.store;
  const u = app.user;
  const cust = r.customerId && store.get('customers', r.customerId);
  const dups = mode === 'new' ? ops.findDuplicateCustomers(store, { phone: nc.phone, email: nc.email }) : [];
  const label = r.channel === 'B2B' ? 'Misafir (hizmeti alan kişi)' : 'Müşteri';
  return (
    <div class="stack-sm">
      <div class="row-between">
        <Segmented value={mode} onChange={setMode} name="Müşteri" options={[['existing', 'Kayıtlı ' + (r.channel === 'B2B' ? 'misafir' : 'müşteri')], ['new', 'Yeni kayıt', { disabled: !can(u, 'customers.manage') }]]} />
      </div>
      {mode === 'existing' ? (
        <>
          {cust ? (
            <div class="price-box">
              <div class="row-between"><strong>{cust.fullName}</strong><Btn size="sm" variant="ghost" onClick={() => setR({ ...r, customerId: null })}>Değiştir</Btn></div>
              <span class="small muted">{[cust.phone, cust.email, cust.country, cust.language].filter(Boolean).join(' · ') || 'İletişim bilgisi yok'}</span>
            </div>
          ) : <CustomerPickerList onPick={(c) => setR({ ...r, customerId: c.id, guestName: r.guestName || c.fullName })} />}
        </>
      ) : (
        <div class="form-grid">
          <Field label="Ad soyad" required><Input value={nc.fullName} onInput={(v) => setNc({ ...nc, fullName: v })} /></Field>
          <Field label="Telefon / WhatsApp" required hint="Ülke koduyla"><Input value={nc.phone} onInput={(v) => setNc({ ...nc, phone: v })} inputMode="tel" placeholder="+44 7700 900111" /></Field>
          <Field label="E-posta"><Input value={nc.email} onInput={(v) => setNc({ ...nc, email: v })} inputMode="email" /></Field>
          <Field label="Kişi sayısı (pax)"><NumInput value={nc.pax} onChange={(v) => setNc({ ...nc, pax: v })} /></Field>
          <Field label="Ülke"><Select value={nc.country} onChange={(v) => setNc({ ...nc, country: v })} options={COUNTRIES} placeholder="Seçin" /></Field>
          <Field label="Tercih edilen dil"><Select value={nc.language} onChange={(v) => setNc({ ...nc, language: v })} options={LANGUAGES} placeholder="Seçin" /></Field>
          {dups.length ? <div class="wide"><Notice tone="warn" title="Olası mükerrer kayıt">Bu telefon veya e-posta ile kayıtlı: {dups.map((d) => <button key={d.id} class="link-btn" onClick={() => { setR({ ...r, customerId: d.id, guestName: r.guestName || d.fullName }); setMode('existing'); }}>{d.fullName} (bu kaydı kullan)</button>)}</Notice></div> : null}
        </div>
      )}
      <Field label="Voucher'da görünecek misafir adı" hint="Boş bırakılırsa müşteri adı kullanılır"><Input value={r.guestName} onInput={(v) => setR({ ...r, guestName: v })} /></Field>
    </div>
  );
}

export function ReservationForm({ id }) {
  const store = app.store;
  const u = app.user;
  const original = id ? store.get('reservations', id) : null;
  const [r, setR] = useState(() => (original ? { ...clone(original), baseRev: original.rev || 0 } : ops.newReservation(u)));
  const [mode, setMode] = useState('existing');
  const [nc, setNc] = useState({ fullName: '', phone: '', email: '', country: null, language: null, pax: null });
  const [aiOpen, setAiOpen] = useState(!original && (!!app.openAi || true));
  const [busy, setBusy] = useState(false);
  const [serverErr, setServerErr] = useState(null);
  useEffect(() => { app.openAi = false; }, []);
  if (id && !original) return <Empty icon="alert" title="Rezervasyon bulunamadı" />;
  const origSvc = new Map(((original && original.services) || []).map((s) => [s.id, s]));
  const reprice = (res) => ({ ...res, services: res.services.map((s) => (s.type === 'tour' && s.status !== 'cancelled' ? ops.priceTour(store, res, s, origSvc.get(s.id)) : s)) });
  const update = (patch) => setR((prev) => { const next = { ...prev, ...patch }; return ('channel' in patch || 'currency' in patch) ? reprice(next) : next; });
  const changeSvc = (i, patch) => setR((prev) => {
    const services = [...prev.services];
    let s = { ...services[i], ...patch };
    if (s.type === 'tour') s = ops.priceTour(store, prev, s, origSvc.get(s.id));
    services[i] = s;
    // Otel transfer var/yok: transfer eklenince otomatik öner
    return { ...prev, services };
  });
  const addSvc = (type) => setR((prev) => {
    const s = ops.newService(type, prev);
    if (type === 'transfer' && prev.services.some((x) => x.type === 'hotel')) {
      const h = prev.services.find((x) => x.type === 'hotel');
      s.date = h.checkIn || ''; s.to = h.hotelName || ''; s.pax = (Number(h.adults) || 0) + (Number(h.children) || 0) || 2;
    }
    const services = [...prev.services, s].map((x) => (type === 'transfer' && x.type === 'hotel' && x.transfer !== 'yes' ? { ...x, transfer: 'yes' } : x));
    return { ...prev, services };
  });
  const addReturn = (arr) => setR((prev) => {
    const h = prev.services.find((x) => x.type === 'hotel');
    const s = { ...ops.newService('transfer', prev), direction: 'departure', from: arr.to, to: arr.from, date: (h && h.checkOut) || '', pax: arr.pax, vehicle: arr.vehicle, serviceClass: arr.serviceClass, supplierId: arr.supplierId, costCurrency: arr.costCurrency };
    return { ...prev, services: [...prev.services, s] };
  });
  const removeSvc = (i) => setR((prev) => ({ ...prev, services: prev.services.filter((_, k) => k !== i) }));

  const applyAi = (result) => {
    const f = result.form;
    setR((prev) => {
      let next = { ...prev, channel: f.channel || prev.channel, agencyId: f.agencyId || prev.agencyId, conciergeId: f.conciergeId || prev.conciergeId, currency: f.currency || prev.currency, notesInternal: [prev.notesInternal, f.notesInternal].filter(Boolean).join('\n') };
      if (f.customerMatchId) { next.customerId = f.customerMatchId; }
      next.guestName = prev.guestName || f.customerDraft.fullName || '';
      next.services = [...prev.services, ...f.services.map((s) => ({ ...ops.newService(s.type, next), ...s, costCurrency: s.costCurrency || next.currency }))];
      return reprice(next);
    });
    if (!f.customerMatchId && f.customerDraft.fullName) { setMode('new'); setNc((p) => ({ ...p, fullName: f.customerDraft.fullName || '', phone: f.customerDraft.phone || '', email: f.customerDraft.email || '', country: f.customerDraft.country || null })); }
    setAiOpen(false);
    toast('Taslak forma aktarıldı. Eksik alanları tamamlayıp kaydedin; kaydetmeden kayıt oluşmaz.');
  };

  const probe = { ...r, customerId: mode === 'new' ? (nc.fullName ? '__new' : null) : r.customerId };
  const vstore = mode === 'new' ? custProxy(store, { fullName: nc.fullName, phone: nc.phone }) : store;
  const v = validateReservation(vstore, probe, { original });
  const live = r.services.filter((s) => s.status !== 'cancelled');
  const total = sum(live, (s) => s.sale);
  const b = r.channel === 'B2B' ? b2bAmounts({ ...r, draft: true }, { planned: true }) : null;
  const showCost = canSeeCost(u, 'hotel') || canSeeCost(u, 'tour');
  const fin = showCost ? resFinance(store, { ...r, id: r.id || '__probe', draft: true }) : null;
  const impact = original && !original.draft ? ops.previewImpact(store, { ...r, customerId: probe.customerId }) : [];
  const isDraftable = !original || original.draft;

  const createCustomer = async () => {
    try { return await ops.saveCustomer(store, u, { ...nc, whatsapp: nc.phone }); }
    catch (e) {
      if (e.details && e.details.duplicates) {
        return await new Promise((resolve) => openModal((close) => (
          <ModalFrame title="Kayıtlı müşteri bulundu" sub="Telefon veya e-posta eşleşti; aynı adlı farklı kişiler olabileceği için yalnızca ad ile eşleştirilmez." onClose={() => { close(); resolve(null); }} footer={<>
            <Btn variant="ghost" onClick={() => { close(); resolve(null); }}>Vazgeç</Btn>
            <Btn variant="secondary" onClick={async () => { close(); resolve(await ops.saveCustomer(store, u, { ...nc, whatsapp: nc.phone }, { allowDuplicate: true })); }}>Yine de yeni kayıt oluştur</Btn>
          </>}>
            <div class="stack-sm">{e.details.duplicates.map((d) => <div key={d.id} class="row-between price-box"><span><strong>{d.fullName}</strong><span class="small muted block">{[d.phone, d.email, d.country].filter(Boolean).join(' · ')}</span></span><Btn size="sm" onClick={() => { close(); resolve(d); }}>Bu kaydı kullan</Btn></div>)}</div>
          </ModalFrame>
        ), { size: 'sm' }));
      }
      throw e;
    }
  };
  const save = async (finalize) => {
    setServerErr(null); setBusy(true);
    try {
      let res = { ...r };
      if (mode === 'new') {
        if (!nc.fullName.trim()) throw new Error('Yeni müşteri için ad soyad girin.');
        const c = await createCustomer();
        if (!c) { setBusy(false); return; }
        res.customerId = c.id; res.guestName = res.guestName || c.fullName;
        setR((p) => ({ ...p, customerId: c.id })); setMode('existing');
      }
      const acceptCost = {};
      res.services = res.services.map((s) => { if (s._acceptCost) acceptCost[s.id] = true; const { _acceptCost, ...rest } = s; return rest; });
      const out = await ops.saveReservation(store, u, res, { finalize, acceptCost });
      toast(out.res.draft ? `${out.res.no} taslak olarak kaydedildi.` : `${out.res.no} kaydedildi.`);
      navigate('rez-' + out.res.id);
    } catch (e) {
      setServerErr(e.message || String(e));
      toast(e.message || String(e), 'bad', 7000);
    } finally { setBusy(false); }
  };
  const agencies = store.filter('agencies', (a) => a.active !== false || a.id === r.agencyId);
  const konsList = store.filter('concierges', (k) => k.active !== false || k.id === r.conciergeId);
  const errs = v.errors, warns = v.warnings;
  const SideActions = ({ block }) => (
    <div class={block ? 'stack-sm' : 'row'}>
      {isDraftable ? <Btn variant="secondary" busy={busy} onClick={() => save(false)} className={block ? 'btn-block' : ''}>Taslak olarak kaydet</Btn> : null}
      <Btn busy={busy} onClick={() => save(true)} className={block ? 'btn-block' : ''} icon="check">{isDraftable ? 'Kaydet ve kesinleştir' : 'Değişiklikleri kaydet'}</Btn>
    </div>
  );
  return (
    <div class="stack">
      <PageHead back={original ? 'rez-' + original.id : 'rezervasyonlar'} title={original ? `${original.no} düzenle` : 'Yeni rezervasyon'} sub={original ? (original.draft ? 'Taslak' : 'Kesinleşmiş kayıt: değişiklikler işlem geçmişine yazılır, mali etkiler aşağıda görünür') : 'Otel, transfer ve tur hizmetleri tek rezervasyon numarası altında'}
        actions={!aiOpen && !original ? <Btn variant="secondary" icon="sparkle" onClick={() => setAiOpen(true)}>AI ile hızlı giriş</Btn> : null} />
      <datalist id="place-list">{[...AIRPORTS, ...store.filter('suppliers', (x) => (x.types || []).includes('hotel')).map((x) => x.title)].map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="hotel-list">{store.filter('suppliers', (x) => (x.types || []).includes('hotel')).map((x) => <option key={x.id} value={x.title} />)}</datalist>
      {aiOpen && !original ? <AiPanel onApply={applyAi} onClose={() => setAiOpen(false)} /> : null}
      <div class="form-layout">
        <div class="stack">
          <Card>
            <div class="section-title"><span class="num">1</span>Satış kanalı</div>
            <div class="stack-sm">
              <Segmented value={r.channel} onChange={(v) => update({ channel: v })} name="Satış kanalı" options={[['B2B', 'B2B · acente'], ['B2C', 'B2C · direkt müşteri'], ['KONS', 'Konsiyerj · yalnız tur']]} />
              {r.channel === 'B2B' ? (
                <div class="form-grid">
                  <Field label="Acente" required hint="Yalnızca yöneticinin tanımladığı aktif acenteler">
                    <Select value={r.agencyId} onChange={(v) => update({ agencyId: v })} placeholder="Acente seçin" options={agencies.map((a) => [a.id, `${a.title} (${a.code})${a.active === false ? ' – pasif' : ''}`, { disabled: a.active === false }]).map(([v2, l, ex]) => ({ value: v2, label: l, disabled: ex.disabled }))} />
                  </Field>
                  <div class="field"><label>&nbsp;</label>{isAdmin(u) ? <Btn variant="ghost" icon="plus" onClick={() => openModal((close) => <AgencyModal close={close} onSaved={(a) => update({ agencyId: a.id })} />, { size: 'lg' })}>Yeni acente tanımla</Btn> : <span class="small muted">Listede olmayan acente için yöneticiye başvurun.</span>}</div>
                </div>
              ) : null}
              {r.channel === 'KONS' ? (
                <Field label="Konsiyerj" required hint="Tur satış fiyatını ve talep kaynağını belirler; tek başına komisyon veya borç oluşturmaz">
                  <Select value={r.conciergeId} onChange={(v) => update({ conciergeId: v })} placeholder="Konsiyerj seçin" options={konsList.map((k) => ({ value: k.id, label: `${k.fullName}${k.hotel ? ' · ' + k.hotel : ''}${k.active === false ? ' – pasif' : ''}`, disabled: k.active === false }))} />
                </Field>
              ) : null}
            </div>
          </Card>
          <Card>
            <div class="section-title"><span class="num">2</span>{r.channel === 'B2B' ? 'Misafir' : 'Müşteri'}</div>
            <CustomerBlock r={r} setR={setR} mode={mode} setMode={setMode} nc={nc} setNc={setNc} />
          </Card>
          <Card>
            <div class="row-between"><div class="section-title"><span class="num">3</span>Hizmetler</div>
              <div class="row">
                {r.channel !== 'KONS' ? <Btn size="sm" variant="secondary" icon="bed" onClick={() => addSvc('hotel')}>Otel</Btn> : null}
                {r.channel !== 'KONS' ? <Btn size="sm" variant="secondary" icon="car" onClick={() => addSvc('transfer')}>Transfer</Btn> : null}
                <Btn size="sm" variant="secondary" icon="compass" onClick={() => addSvc('tour')}>Tur</Btn>
                {r.channel !== 'KONS' ? <Btn size="sm" variant="ghost" icon="extra" onClick={() => addSvc('extra')}>Ek hizmet</Btn> : null}
              </div>
            </div>
            <div class="stack">
              {r.services.length ? r.services.map((s, i) => (
                <ServiceCard key={s.id} s={s} i={i} res={r} orig={origSvc.get(s.id)} onChange={changeSvc} onRemove={removeSvc} onAddReturn={addReturn}
                  removable={!origSvc.has(s.id) || (original && original.draft)} />
              )) : <Empty icon="plus" title="Henüz hizmet eklenmedi" text="Yukarıdan otel, transfer veya tur ekleyin." />}
            </div>
          </Card>
          <Card>
            <div class="section-title"><span class="num">4</span>Ödeme ve tutarlar</div>
            <div class="stack">
              <div class="form-grid">
                <Field label="Satış para birimi" required><Select value={r.currency} onChange={(v) => update({ currency: v })} options={CURRENCIES} /></Field>
                <Field label="Satış tarihi" required><DateInput value={r.saleDate} max={todayISO()} onChange={(v) => update({ saleDate: v })} /></Field>
                <Field label="Vade"><DateInput value={r.dueDate} onChange={(v) => update({ dueDate: v })} /></Field>
              </div>
              {r.channel === 'B2B' ? (
                <>
                  <Field label="Ödeme kimden alınacak" required hint="Talebin acenteden gelmesi ödemenin acenteden alınacağı anlamına gelmez">
                    <Segmented value={r.payer} onChange={(v) => update({ payer: v })} name="Ödeyen" options={[['agency', 'Acente'], ['customer', 'Müşteri'], ['split', 'Kısmen acente, kısmen müşteri']]} />
                  </Field>
                  <div class="form-grid">
                    {r.payer !== 'agency' ? <Field label={`Müşteriden alınacak (${r.currency})`} required hint="Misafirin FTS'ye ödemesi planlanan tutar"><NumInput value={r.customerAmount} onChange={(v) => update({ customerAmount: v })} /></Field> : null}
                    {r.payer === 'split' ? <Field label={`Acenteden alınacak (${r.currency})`} hint={`Boşsa: acente satışı − müşteri tutarı`}><NumInput value={r.agencyAmount} onChange={(v) => update({ agencyAmount: v })} /></Field> : null}
                    <Field label="Invoice muhatabı"><Select value={r.invoiceParty || 'agency'} onChange={(v) => update({ invoiceParty: v })} options={[['agency', 'Acente'], ['customer', 'Müşteri']]} /></Field>
                  </div>
                  <div class="price-box">
                    <div class="price-line"><span>Acenteye satış fiyatımız (hizmet toplamı)</span><strong><Money v={b.S} cur={r.currency} /></strong></div>
                    {r.payer !== 'agency' ? <div class="price-line"><span>Müşteriden alınacak</span><Money v={b.C} cur={r.currency} /></div> : null}
                    {b.A > EPS ? <div class="price-line"><span>Acenteden alacağımız</span><Money v={b.A} cur={r.currency} /></div> : null}
                    {b.share > EPS ? <div class="price-line"><span>Acente payı (müşteri tam ödeyince acenteye borç olarak bir kez işlenir)</span><Money v={b.share} cur={r.currency} /></div> : null}
                    {b.shortfall > EPS ? <div class="price-line" style={{ color: 'var(--bad)' }}><span>Karşılanmayan tutar</span><Money v={b.shortfall} cur={r.currency} /></div> : null}
                  </div>
                </>
              ) : (
                <div class="price-box"><div class="price-line"><span>Müşteriden alınacak (hizmet toplamı)</span><strong><Money v={total} cur={r.currency} /></strong></div></div>
              )}
              <div class="form-grid">
                <Field label="İptal koşulları" className="wide"><Textarea rows={2} value={r.cancelPolicy} onInput={(v) => update({ cancelPolicy: v })} placeholder="Ör. girişten 7 gün öncesine kadar ücretsiz iptal" /></Field>
                <Field label="İç notlar" hint="Müşteri belgelerinde görünmez" className="wide"><Textarea rows={2} value={r.notesInternal} onInput={(v) => update({ notesInternal: v })} /></Field>
                <Field label="Müşteriye gösterilecek notlar" hint="Voucher'da yer alır" className="wide"><Textarea rows={2} value={r.notesCustomer} onInput={(v) => update({ notesCustomer: v })} /></Field>
              </div>
              <Check checked={r.remindCustomer} onChange={(v) => update({ remindCustomer: v })} label="Müşterinin telefonuna da WhatsApp hatırlatması gönderilsin" hint="Varsayılan olarak yalnızca sorumlu personele gider; tüm müşterilere otomatik gönderim yapılmaz." />
              <Attachments r={r} setR={setR} />
            </div>
          </Card>
        </div>
        <aside class="form-side">
          <Card title="Özet">
            <div class="stack-sm">
              <div class="price-line"><span>Hizmet</span><strong>{live.length}</strong></div>
              <div class="price-line"><span>Toplam satış</span><strong><Money v={total} cur={r.currency} /></strong></div>
              {fin && canSeeProfit(u) ? <div class="price-line"><span>Maliyet ({r.currency} karşılığı)</span><Money v={fin.costInCur} cur={r.currency} /></div> : null}
              {fin && canSeeProfit(u) ? <div class="price-line"><span>Hizmet kârı</span><Money v={fin.profit} cur={r.currency} strong /></div> : null}
            </div>
          </Card>
          <Card title={errs.length ? `Eksik alanlar (${errs.length})` : 'Kontrol'} sub={errs.length ? 'Taslak kaydedilebilir; kesinleştirmek için tamamlayın' : 'Kesinleştirmeye hazır'}>
            <ul class="issue-list">
              {errs.map((e, i) => <li key={'e' + i} class="issue-err"><Icon name="alert" size={15} />{e.msg}</li>)}
              {warns.map((w, i) => <li key={'w' + i} class="issue-warn"><Icon name="info" size={15} />{w.msg}</li>)}
              {!errs.length && !warns.length ? <li class="issue-ok"><Icon name="checkCircle" size={15} />Zorunlu alanlar tamam</li> : null}
            </ul>
          </Card>
          {impact.length ? (
            <Card title="Değişikliğin mali etkisi" sub="Kaydedince cari hesaplara düzeltme kaydı olarak işlenir">
              <ul class="issue-list">{impact.map((x) => <li key={x.key}><Icon name="swap" size={15} /><span>{x.label} · {nameOf(x.account.type, x.account.id)}: <Money v={x.delta} cur={x.currency} signed /></span></li>)}</ul>
            </Card>
          ) : null}
          {serverErr ? <Notice tone="bad">{serverErr}</Notice> : null}
          <div class="hide-xs"><SideActions block /></div>
        </aside>
      </div>
      <div class="mobile-bar"><SideActions /></div>
    </div>
  );
}

function Attachments({ r, setR }) {
  const [busy, setBusy] = useState(false);
  const onFile = async (e) => {
    const files = [...(e.currentTarget.files || [])];
    e.currentTarget.value = '';
    setBusy(true);
    try {
      const added = [];
      for (const f of files) added.push(await uploadAttachment(f));
      setR((p) => ({ ...p, attachments: [...(p.attachments || []), ...added] }));
    } catch (ex) { toast(ex.message || String(ex), 'bad'); } finally { setBusy(false); }
  };
  return (
    <div class="field">
      <label>Ek dosyalar</label>
      <div class="row">
        {(r.attachments || []).map((a) => <span key={a.id} class="chip"><Icon name="file" size={14} />{attachmentUrl(a) ? <a href={attachmentUrl(a)} target="_blank" rel="noopener">{a.name}</a> : a.name}<button class="link-btn" onClick={() => setR((p) => ({ ...p, attachments: p.attachments.filter((x) => x.id !== a.id) }))} aria-label="Eki kaldır">×</button></span>)}
        <label class="btn btn-secondary btn-sm" style={{ position: 'relative' }}>{busy ? 'Yükleniyor…' : 'Dosya ekle'}<input type="file" multiple onChange={onFile} style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }} /></label>
      </div>
    </div>
  );
}
