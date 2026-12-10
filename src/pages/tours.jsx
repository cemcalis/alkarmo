import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Btn, Field, Input, NumInput, Select, Textarea, Check, Table, Card, Pill, Money, Tabs, Empty, PageHead, ModalFrame, openModal, toast, useBusy, Notice, KV, Segmented } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { nameOf } from '../ui/data.js';
import { can, isAdmin } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { seasonMonths, emptyMonth, previewChange, PRICE_PATHS, pathLabel } from '../engine/pricing.js';
import { fmtMonth, fmtDate, fmtDateTime, fmtMoney, monthOf, todayISO, CURRENCIES, CITIES, TOUR_LANGS, round2 } from '../util.js';

const seeBuy = () => can(app.user, 'price.tourCost');

function TourModal({ close, tour }) {
  const [f, setF] = useState(() => tour ? { ...tour, languages: [...(tour.languages || [])] } : { code: '', name: '', city: 'Antalya', duration: '', included: '', defaultPickup: 'Otel lobisi', languages: ['İngilizce'], active: true });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const save = () => run(async () => { const t = await ops.saveTour(app.store, app.user, f); toast(`${t.name} kaydedildi.`); close(); });
  return (
    <ModalFrame title={tour ? 'Tur bilgileri' : 'Yeni tur'} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Kod"><Input value={f.code} onInput={set('code')} /></Field>
        <Field label="Tur adı" required className="wide"><Input value={f.name} onInput={set('name')} /></Field>
        <Field label="Şehir"><Select value={f.city} onChange={set('city')} options={CITIES} /></Field>
        <Field label="Süre"><Input value={f.duration} onInput={set('duration')} placeholder="Ör. 8 saat" /></Field>
        <Field label="Varsayılan alınış"><Input value={f.defaultPickup} onInput={set('defaultPickup')} /></Field>
        <Field label="Dahil olanlar" className="wide"><Input value={f.included} onInput={set('included')} /></Field>
        <div class="field wide"><label>Rehber dilleri</label><div class="row">{TOUR_LANGS.map((l) => <Check key={l} checked={f.languages.includes(l)} onChange={(v) => setF({ ...f, languages: v ? [...f.languages, l] : f.languages.filter((x) => x !== l) })} label={l} />)}</div></div>
        <Field label="Durum"><Select value={f.active === false ? 'no' : 'yes'} onChange={(v) => setF({ ...f, active: v !== 'no' })} options={[['yes', 'Satışta'], ['no', 'Pasif']]} /></Field>
      </div>
    </ModalFrame>
  );
}

function SeasonsModal({ close }) {
  const store = app.store;
  const [f, setF] = useState({ name: '', start: '', end: '' });
  const [busy, run] = useBusy();
  const add = () => run(async () => { await ops.saveSeason(store, app.user, f); setF({ name: '', start: '', end: '' }); toast('Sezon eklendi.'); });
  return (
    <ModalFrame title="Sezonlar" sub="Tarife sezon ve aya göre girilir; seçim turun gerçekleşeceği aya göre yapılır." onClose={close}>
      <Table rows={store.all('seasons').sort((a, b) => (a.start < b.start ? -1 : 1))} dense columns={[
        { key: 'n', label: 'Sezon', render: (s) => <strong>{s.name}</strong> },
        { key: 'r', label: 'Aylar', render: (s) => `${fmtMonth(s.start)} – ${fmtMonth(s.end)}` },
        { key: 'c', label: 'Ay sayısı', render: (s) => seasonMonths(s).length },
      ]} />
      <div class="form-grid">
        <Field label="Sezon adı"><Input value={f.name} onInput={(v) => setF({ ...f, name: v })} placeholder="Ör. 2027 Yaz" /></Field>
        <Field label="Başlangıç ayı"><Input type="month" value={f.start} onInput={(v) => setF({ ...f, start: v })} /></Field>
        <Field label="Bitiş ayı"><Input type="month" value={f.end} onInput={(v) => setF({ ...f, end: v })} /></Field>
        <div class="field"><label>&nbsp;</label><Btn icon="plus" busy={busy} onClick={add}>Sezon ekle</Btn></div>
      </div>
    </ModalFrame>
  );
}

function PriceInputs({ unit, p, set }) {
  const k = unit === 'group' ? ['group'] : ['adult', 'child'];
  const L = { adult: 'yetişkin', child: 'çocuk', group: 'grup' };
  return (
    <div class="form-grid">
      {k.map((x) => <Field key={'b' + x} label={`Alış ${L[x]}`}><NumInput value={p.buy[x]} onChange={(v) => set('buy', x, v)} /></Field>)}
      {['b2b', 'b2c', 'kons'].flatMap((ch) => k.map((x) => <Field key={ch + x} label={`${{ b2b: 'B2B', b2c: 'B2C', kons: 'Konsiyerj' }[ch]} ${L[x]}`}><NumInput value={p.sale[ch][x]} onChange={(v) => set(ch, x, v)} /></Field>))}
    </div>
  );
}

function TariffModal({ close, tourId, tariff }) {
  const store = app.store;
  const seasons = store.all('seasons').sort((a, b) => (a.start < b.start ? -1 : 1));
  const [f, setF] = useState(() => tariff ? { ...tariff } : { tourId, supplierId: null, seasonId: (seasons.find((s) => s.end >= monthOf(todayISO())) || seasons[0] || {}).id, currency: 'EUR', unit: 'person', groupSize: 6, ageRules: { freeMax: 2, childMax: 11 } });
  const [p, setP] = useState(emptyMonth());
  const [busy, run] = useBusy();
  const sups = store.filter('suppliers', (s) => (s.types || []).includes('tour') && s.active !== false);
  const season = store.get('seasons', f.seasonId);
  const setPrice = (grp, k, v) => setP((x) => { const y = JSON.parse(JSON.stringify(x)); if (grp === 'buy') y.buy[k] = v; else y.sale[grp][k] = v; return y; });
  const save = () => run(async () => {
    const months = tariff ? tariff.months : Object.fromEntries(seasonMonths(season).map((m) => [m, JSON.parse(JSON.stringify(p))]));
    const t = await ops.saveTariff(store, app.user, { ...f, months });
    toast(tariff ? 'Tarife bilgileri güncellendi.' : `Fiyatlar ${season.name} sezonunun ${seasonMonths(season).length} ayına uygulandı.`);
    close();
    if (!tariff) navigate('tarife-' + t.id);
  });
  return (
    <ModalFrame title={tariff ? 'Tarife bilgileri' : 'Yeni tarife'} sub={tariff ? 'Fiyat değişikliği için "Bir aydan itibaren değiştir" kullanın' : 'Sezon başında bir kez girilen fiyat, sezonun tüm aylarına uygulanır'} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      <div class="form-grid">
        <Field label="Tur"><Input value={nameOf('tour', f.tourId)} readOnly /></Field>
        <Field label="Tedarikçi" required><Select value={f.supplierId} onChange={(v) => setF({ ...f, supplierId: v })} placeholder="Seçin" disabled={!!tariff} options={sups.map((s) => [s.id, s.title])} /></Field>
        <Field label="Sezon" required><Select value={f.seasonId} onChange={(v) => setF({ ...f, seasonId: v })} disabled={!!tariff} options={seasons.map((s) => [s.id, `${s.name} (${fmtMonth(s.start)} – ${fmtMonth(s.end)})`])} /></Field>
        <Field label="Para birimi" required><Select value={f.currency} onChange={(v) => setF({ ...f, currency: v })} options={CURRENCIES} /></Field>
        <Field label="Fiyat birimi" hint="Kişi başı ve grup başı fiyatlar karışmaz"><Segmented value={f.unit} onChange={(v) => setF({ ...f, unit: v })} name="Birim" options={[['person', 'Kişi başı'], ['group', 'Grup başı']]} /></Field>
        {f.unit === 'group' ? <Field label="Grup kapasitesi (kişi)"><NumInput value={f.groupSize} onChange={(v) => setF({ ...f, groupSize: v })} /></Field> : null}
        <Field label="Ücretsiz çocuk yaşı (≤)" hint="Tedarikçi ve tura göre"><NumInput value={f.ageRules.freeMax} onChange={(v) => setF({ ...f, ageRules: { ...f.ageRules, freeMax: v } })} /></Field>
        <Field label="Çocuk fiyatı üst yaşı (≤)"><NumInput value={f.ageRules.childMax} onChange={(v) => setF({ ...f, ageRules: { ...f.ageRules, childMax: v } })} /></Field>
      </div>
      {!tariff ? <PriceInputs unit={f.unit} p={p} set={setPrice} /> : null}
    </ModalFrame>
  );
}

function ChangeModal({ close, tariff }) {
  const store = app.store;
  const season = store.get('seasons', tariff.seasonId);
  const months = seasonMonths(season);
  const cur = monthOf(todayISO());
  const [from, setFrom] = useState(months.find((m) => m >= cur) || months[0]);
  const [patch, setPatch] = useState({});
  const [reason, setReason] = useState('');
  const [busy, run] = useBusy();
  const paths = PRICE_PATHS.filter(([p]) => (tariff.unit === 'group' ? p.endsWith('group') : !p.endsWith('group')));
  const pv = previewChange(tariff, season, from, patch);
  const changes = pv.filter((x) => x.changes.length);
  const save = () => run(async () => { const r = await ops.applyTariffChange(store, app.user, tariff.id, from, patch, reason); toast(`${r.changes.length} fiyat güncellendi. Geçmiş aylar ve kayıtlı rezervasyon maliyetleri değişmedi.`); close(); });
  return (
    <ModalFrame title="Bir aydan itibaren fiyat değiştir" sub="Yeni fiyat seçilen aya ve o sezondaki sonraki aylara uygulanır; geçmiş aylar değişmez." onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} disabled={!changes.length || !reason.trim()} onClick={save}>Değişikliği uygula</Btn></>}>
      <div class="form-grid">
        <Field label="Başlangıç ayı"><Select value={from} onChange={setFrom} options={months.map((m) => [m, fmtMonth(m)])} /></Field>
        <Field label="Gerekçe" required className="wide"><Input value={reason} onInput={setReason} placeholder="Ör. tedarikçi yeni fiyat listesi" /></Field>
      </div>
      <div class="form-grid">
        {paths.filter(([p]) => seeBuy() || !p.startsWith('buy')).map(([p, l]) => <Field key={p} label={`Yeni ${l} (${tariff.currency})`} hint="Boş bırakılan değişmez"><NumInput value={patch[p]} onChange={(v) => setPatch({ ...patch, [p]: v })} /></Field>)}
      </div>
      <Card title="Kaydetmeden önce etkilenecek aylar">
        <div>{pv.map((x) => <span key={x.ym} class={'month-chip ' + (x.changes.length ? 'on' : 'off')}>{fmtMonth(x.ym)}{x.changes.length ? ' · değişecek' : x.affected ? ' · aynı' : ' · değişmez'}</span>)}</div>
        {changes.length ? (
          <Table rows={changes} keyOf={(x) => x.ym} dense columns={[
            { key: 'm', label: 'Ay', render: (x) => fmtMonth(x.ym) },
            { key: 'c', label: 'Değişiklik', render: (x) => x.changes.map((c) => `${pathLabel(c.path)}: ${c.old ?? '—'} → ${c.new}`).join(' · ') },
          ]} />
        ) : <p class="muted small">Yeni fiyat girildiğinde ay bazında önizleme burada görünür.</p>}
      </Card>
    </ModalFrame>
  );
}

export function Tours() {
  const store = app.store;
  const u = app.user;
  const tours = store.all('tours').sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name, 'tr') : a.active === false ? 1 : -1));
  const ym = monthOf(todayISO());
  return (
    <div class="stack">
      <PageHead title="Turlar ve tarifeler" sub="Tedarikçiye göre farklı alış fiyatları; B2B, B2C ve Konsiyerj standart satış fiyatları" actions={isAdmin(u) ? <><Btn variant="secondary" icon="calendar" onClick={() => openModal((close) => <SeasonsModal close={close} />, { size: 'lg' })}>Sezonlar</Btn><Btn icon="plus" onClick={() => openModal((close) => <TourModal close={close} />, { size: 'lg' })}>Yeni tur</Btn></> : null} />
      {!seeBuy() ? <Notice>Tur alış fiyatları yalnızca yetkili kullanıcılara gösterilir. Satış fiyatı rezervasyonda tur, tedarikçi, ay ve kanala göre otomatik gelir.</Notice> : null}
      <Table rows={tours} onRow={(t) => navigate('tur-' + t.id)} empty={<Empty icon="compass" title="Tur yok" />} columns={[
        { key: 'n', label: 'Tur', render: (t) => <span><strong>{t.name}</strong><span class="muted small block">{t.code} · {t.city} · {t.duration}</span></span> },
        { key: 'l', label: 'Diller', render: (t) => <span class="small">{(t.languages || []).join(', ')}</span> },
        { key: 's', label: 'Tedarikçi', render: (t) => <span class="small">{[...new Set(store.filter('tariffs', (x) => x.tourId === t.id).map((x) => nameOf('supplier', x.supplierId)))].join(', ') || <Pill tone="warn">tarife yok</Pill>}</span> },
        { key: 'p', label: `${fmtMonth(ym)} B2C`, align: 'right', render: (t) => { const x = store.find('tariffs', (y) => y.tourId === t.id && y.months && y.months[ym]); if (!x) return <span class="muted small">bu ay yok</span>; const m = x.months[ym]; return x.unit === 'group' ? `${fmtMoney(m.sale.b2c.group, x.currency)} / grup` : `${fmtMoney(m.sale.b2c.adult, x.currency)}`; } },
        { key: 'a', label: 'Durum', render: (t) => (t.active === false ? <Pill tone="muted">Pasif</Pill> : <Pill tone="ok">Satışta</Pill>) },
      ]} />
    </div>
  );
}

export function TourDetail({ id }) {
  const store = app.store;
  const u = app.user;
  const t = store.get('tours', id);
  if (!t) return <Empty icon="alert" title="Tur bulunamadı" />;
  const tariffs = store.filter('tariffs', (x) => x.tourId === id).sort((a, b) => ((store.get('seasons', a.seasonId) || {}).start < (store.get('seasons', b.seasonId) || {}).start ? -1 : 1));
  const ym = monthOf(todayISO());
  return (
    <div class="stack">
      <PageHead back="turlar" title={t.name} sub={`${t.code || ''} · ${t.city || ''}`} actions={isAdmin(u) ? <><Btn variant="secondary" icon="edit" onClick={() => openModal((close) => <TourModal close={close} tour={t} />, { size: 'lg' })}>Düzenle</Btn><Btn icon="plus" onClick={() => openModal((close) => <TariffModal close={close} tourId={id} />, { size: 'lg' })}>Tarife ekle</Btn></> : null} />
      <Card><KV cols={3} items={[['Süre', t.duration], ['Dahil olanlar', t.included], ['Varsayılan alınış', t.defaultPickup], ['Diller', (t.languages || []).join(', ')], ['Durum', t.active === false ? 'Pasif' : 'Satışta']]} /></Card>
      <Table rows={tariffs} onRow={(x) => navigate('tarife-' + x.id)} empty={<Empty icon="tag" title="Tarife yok" text="Tarifesi olmayan ay için rezervasyon kesinleştirilemez (sıfır maliyet kabul edilmez)." />} columns={[
        { key: 's', label: 'Tedarikçi', render: (x) => <strong>{nameOf('supplier', x.supplierId)}</strong> },
        { key: 'se', label: 'Sezon', render: (x) => { const s = store.get('seasons', x.seasonId); return s ? `${s.name} (${fmtMonth(s.start)} – ${fmtMonth(s.end)})` : '—'; } },
        { key: 'u', label: 'Birim', render: (x) => (x.unit === 'group' ? `Grup (${x.groupSize} kişi)` : 'Kişi başı') },
        { key: 'a', label: 'Yaş kuralı', render: (x) => <span class="small">0–{x.ageRules.freeMax} ücretsiz · –{x.ageRules.childMax} çocuk</span> },
        seeBuy() ? { key: 'b', label: 'Alış (bu ay / ilk ay)', align: 'right', render: (x) => { const m = x.months[ym] || x.months[Object.keys(x.months).sort()[0]]; return m ? fmtMoney(x.unit === 'group' ? m.buy.group : m.buy.adult, x.currency) : '—'; } } : null,
        { key: 'h', label: 'Değişiklik', render: (x) => <span class="small">{(x.history || []).length - 1 > 0 ? `${(x.history || []).length - 1} değişiklik` : 'İlk tanım'}</span> },
      ].filter(Boolean)} />
    </div>
  );
}

export function TariffPage({ id }) {
  const store = app.store;
  const u = app.user;
  const t = store.get('tariffs', id);
  if (!t) return <Empty icon="alert" title="Tarife bulunamadı" />;
  const season = store.get('seasons', t.seasonId);
  const months = seasonMonths(season);
  const g = t.unit === 'group';
  const k = g ? ['group'] : ['adult', 'child'];
  const L = { adult: 'Yet.', child: 'Çoc.', group: 'Grup' };
  const cols = [{ key: 'm', label: 'Ay', render: (m) => <strong>{fmtMonth(m)}</strong> }];
  if (seeBuy()) for (const x of k) cols.push({ key: 'b' + x, label: `Alış ${L[x]}`, align: 'right', render: (m) => fmtMoney((t.months[m] || emptyMonth()).buy[x], t.currency) });
  for (const ch of ['b2b', 'b2c', 'kons']) for (const x of k) cols.push({ key: ch + x, label: `${{ b2b: 'B2B', b2c: 'B2C', kons: 'Kons.' }[ch]} ${L[x]}`, align: 'right', render: (m) => fmtMoney(((t.months[m] || emptyMonth()).sale[ch] || {})[x], t.currency) });
  if (seeBuy()) cols.push({ key: 'fark', label: 'B2C – alış', align: 'right', render: (m) => { const mm = t.months[m]; if (!mm) return '—'; const d = round2((mm.sale.b2c[k[0]] || 0) - (mm.buy[k[0]] || 0)); return <span class="small">{fmtMoney(d, t.currency)}</span>; } });
  const resCount = store.filter('reservations', (r) => (r.services || []).some((s) => s.tariffId === id)).length;
  return (
    <div class="stack">
      <PageHead back={'tur-' + t.tourId} title={`${nameOf('tour', t.tourId)} · ${nameOf('supplier', t.supplierId)}`} sub={`${season ? season.name : ''} · ${t.currency} · ${g ? `grup başı (${t.groupSize} kişi)` : 'kişi başı'} · ${resCount} rezervasyonda kullanıldı`} actions={isAdmin(u) ? <><Btn variant="secondary" icon="edit" onClick={() => openModal((close) => <TariffModal close={close} tourId={t.tourId} tariff={t} />, { size: 'lg' })}>Bilgiler</Btn><Btn icon="calendar" onClick={() => openModal((close) => <ChangeModal close={close} tariff={t} />, { size: 'lg', sticky: true })}>Bir aydan itibaren değiştir</Btn></> : null} />
      <Notice>Tarife seçimi rezervasyonun girildiği güne değil, turun gerçekleşeceği aya göre yapılır. Fiyat güncellemesi kayıtlı rezervasyonların maliyetini değiştirmez; tarih, tedarikçi veya kişi sayısı değişen kayıtlarda yeni maliyet yetkiliye ayrıca gösterilir.</Notice>
      <Card title="Aylık fiyatlar" pad={false}><Table className="keep" rows={months} keyOf={(m) => m} dense columns={cols} /></Card>
      <Card title="Değişiklik geçmişi">
        <ul class="issue-list">
          {[...(t.history || [])].reverse().map((h, i) => (
            <li key={i} style={{ display: 'block' }}>
              <div><strong>{fmtDateTime(h.ts)}</strong> · {nameOf('user', h.by, 'Sistem')}{h.fromMonth ? ` · ${fmtMonth(h.fromMonth)} itibarıyla` : ''} · {h.reason}</div>
              {(h.changes || []).length ? <div class="small muted">{[...new Set(h.changes.map((c) => c.path))].filter((p) => seeBuy() || !p.startsWith('buy')).map((p) => { const c = h.changes.find((x) => x.path === p); return `${pathLabel(p)} ${c.old ?? '—'} → ${c.new}`; }).join(' · ')} · {new Set(h.changes.map((c) => c.ym)).size} ay</div> : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
