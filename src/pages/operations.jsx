import { useState } from 'preact/hooks';
import { app, navigate } from '../ui/app.js';
import { Card, Table, Pill, StatusPill, Btn, Field, Input, Select, Textarea, DateInput, TimeInput, ModalFrame, openModal, toast, useBusy, Empty, Segmented, PageHead, ChannelPill } from '../ui/kit.jsx';
import { Icon, SVC_ICON } from '../ui/icons.jsx';
import { opsItems, missingOps } from './dashboard.jsx';
import { visibleRes, guestOf, nameOf, svcMain, paxOf, svcWhen } from '../ui/data.js';
import { can } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { driverMessage } from '../engine/reminders.js';
import { todayISO, addDays, fmtDate, weekdayTR, matches, BOARDS, VEHICLES, waLink, fmtPhone } from '../util.js';

export function opsEditModal(r, s) {
  openModal((close) => <OpsEdit r={r} s={s} close={close} />, { size: 'sm' });
}
function OpsEdit({ r, s, close }) {
  const [f, setF] = useState({ driverName: s.driverName || '', driverPhone: s.driverPhone || '', vehicle: s.vehicle || '', pickupTime: s.pickupTime || '', confirmationNo: s.confirmationNo || '', special: s.special || '' });
  const [busy, run] = useBusy();
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const save = () => run(async () => {
    const patch = s.type === 'hotel' ? { confirmationNo: f.confirmationNo } : s.type === 'transfer' ? { driverName: f.driverName, driverPhone: f.driverPhone, vehicle: f.vehicle, pickupTime: f.pickupTime, special: f.special } : { pickupTime: f.pickupTime };
    await ops.saveOpsInfo(app.store, app.user, r.id, s.id, patch);
    toast('Operasyon bilgisi kaydedildi; voucher ve hatırlatmalar güncellendi.');
    close();
  });
  return (
    <ModalFrame title="Operasyon bilgisi" sub={`${r.no} · ${svcMain(s)}`} onClose={close} footer={<><Btn variant="ghost" onClick={close}>Vazgeç</Btn><Btn busy={busy} onClick={save}>Kaydet</Btn></>}>
      {s.type === 'hotel' ? <Field label="Otel onay numarası"><Input value={f.confirmationNo} onInput={set('confirmationNo')} /></Field> : null}
      {s.type === 'transfer' ? (
        <>
          <div class="grid-2">
            <Field label="Şoför adı"><Input value={f.driverName} onInput={set('driverName')} /></Field>
            <Field label="Şoför telefonu" hint="Ülke koduyla"><Input value={f.driverPhone} onInput={set('driverPhone')} inputMode="tel" /></Field>
          </div>
          <div class="grid-2">
            <Field label="Araç tipi"><Select value={f.vehicle} onChange={set('vehicle')} options={VEHICLES} placeholder="Seçin" /></Field>
            <Field label="Araç alınış saati"><TimeInput value={f.pickupTime} onChange={set('pickupTime')} /></Field>
          </div>
          <Field label="Özel istekler"><Textarea value={f.special} onInput={set('special')} rows={2} /></Field>
        </>
      ) : null}
      {s.type === 'tour' ? <Field label="Alınış saati"><TimeInput value={f.pickupTime} onChange={set('pickupTime')} /></Field> : null}
    </ModalFrame>
  );
}

export function DriverWa({ r, s, size = 'sm', label = 'Şoföre' }) {
  const [busy, run] = useBusy();
  if (!s.driverPhone || s.status === 'cancelled') return null;
  if (app.server && app.caps.whatsapp) {
    return <Btn size={size} variant="wa" icon="whatsapp" busy={busy} title={`Şoföre otomatik gönder: ${fmtPhone(s.driverPhone)}`} onClick={() => run(async () => { await ops.sendDriverWhatsApp(app.store, app.user, r.id, s.id); toast('Şoföre WhatsApp mesajı gönderim kuyruğuna alındı; sonucu Bildirimler ekranında görünür.'); })}>{label}</Btn>;
  }
  return <Btn size={size} variant="wa" icon="whatsapp" href={waLink(s.driverPhone, driverMessage(app.store, r, s))} title={`Şoföre gönder: ${fmtPhone(s.driverPhone)}`}>{label}</Btn>;
}

export function Operations() {
  const store = app.store;
  const u = app.user;
  const T = todayISO();
  const [requestedDate] = useState(() => { const date = app.operationDate; app.operationDate = null; return date; });
  const [day, setDay] = useState(requestedDate ? 'custom' : 'today');
  const [custom, setCustom] = useState(requestedDate || addDays(T, 2));
  const [q, setQ] = useState('');
  const date = day === 'today' ? T : day === 'tomorrow' ? addDays(T, 1) : custom;
  const editable = can(u, 'ops.edit') || can(u, 'res.edit');
  let items = opsItems(store, u, date);
  let all = null;
  if (q.trim().length >= 2) {
    all = [];
    for (const r of visibleRes(u)) for (const s of r.services || []) {
      const d = s.type === 'hotel' ? s.checkIn : s.date;
      if (!d || d < addDays(T, -1)) continue;
      const hay = [r.no, guestOf(r), nameOf('agency', r.agencyId, ''), nameOf('concierge', r.conciergeId, ''), nameOf('user', r.responsibleId, ''), s.city, s.hotelName, s.from, s.to, nameOf('tour', s.tourId, ''), fmtDate(d), s.flightNo].join(' ');
      if (matches(hay, q)) all.push({ r, s, d });
    }
    all.sort((a, b) => (a.d < b.d ? -1 : 1));
  }
  const transfers = items.filter((x) => x.kind === 'transfer');
  const ins = items.filter((x) => x.kind === 'checkin');
  const outs = items.filter((x) => x.kind === 'checkout');
  const tours = items.filter((x) => x.kind === 'tour');
  const tourGroups = {};
  for (const x of tours) { const k = x.s.tourId + '|' + (x.s.supplierId || ''); (tourGroups[k] ||= []).push(x); }
  const pending = visibleRes(u).filter((r) => !r.draft).flatMap((r) => (r.services || []).filter((s) => s.status === 'pending' && (s.type === 'hotel' ? s.checkIn : s.date) >= T && (s.type === 'hotel' ? s.checkIn : s.date) <= addDays(T, 30)).map((s) => ({ r, s })));
  const missing = items.filter((x) => missingOps(x.s).length);
  const act = (r, s) => (
    <span class="row">
      {editable ? <Btn size="sm" variant="secondary" icon="edit" onClick={() => opsEditModal(r, s)}>Bilgi</Btn> : null}
      {s.type === 'transfer' ? <DriverWa r={r} s={s} /> : null}
    </span>
  );
  return (
    <div class="stack">
      <PageHead title="Günlük operasyon" sub="Transferler, otel giriş-çıkışları, tur katılımcıları, onay bekleyenler ve eksik bilgiler" />
      <div class="row-between">
        <div class="day-switch">
          <Segmented value={day} onChange={setDay} name="Gün" options={[['today', `Bugün · ${fmtDate(T)}`], ['tomorrow', `Yarın · ${fmtDate(addDays(T, 1))}`], ['custom', 'Tarih seç']]} />
          {day === 'custom' ? <DateInput value={custom} onChange={(v) => v && setCustom(v)} /> : null}
        </div>
        <div class="gsearch" style={{ maxWidth: '380px' }}>
          <Icon name="search" />
          <input class="gsearch-inp" type="search" placeholder="Rez. no, misafir, acente, konsiyerj, personel, şehir, tarih" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Operasyonda ara" />
        </div>
      </div>
      {all ? (
        <Card title={`Arama sonuçları (${all.length})`} sub="Dünden itibaren tüm tarihler" pad={false}>
          <Table rows={all} keyOf={(x) => x.r.id + x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty title="Eşleşen hizmet yok" />} columns={[
            { key: 'd', label: 'Tarih', render: (x) => <span class="nowrap">{fmtDate(x.d)} <span class="muted small">{weekdayTR(x.d)}</span></span> },
            { key: 't', label: 'Hizmet', render: (x) => <span class="row"><Icon name={SVC_ICON[x.s.type]} /> {svcMain(x.s)}</span> },
            { key: 'g', label: 'Misafir', render: (x) => <span>{guestOf(x.r)} <span class="resno muted small">{x.r.no}</span></span> },
            { key: 'c', label: 'Kanal', render: (x) => <ChannelPill channel={x.r.channel} /> },
            { key: 's', label: 'Durum', render: (x) => <StatusPill status={x.s.status} /> },
          ]} />
        </Card>
      ) : (
        <>
          <div class="grid-4">
            <div class="stat"><div class="stat-label"><Icon name="car" size={16} />Transfer</div><div class="stat-value">{transfers.length}</div><div class="stat-sub">{transfers.reduce((a, x) => a + paxOf(x.s), 0)} yolcu</div></div>
            <div class="stat"><div class="stat-label"><Icon name="bed" size={16} />Otel girişi / çıkışı</div><div class="stat-value">{ins.length} / {outs.length}</div><div class="stat-sub">{ins.reduce((a, x) => a + (Number(x.s.rooms) || 1), 0)} oda giriş</div></div>
            <div class="stat"><div class="stat-label"><Icon name="compass" size={16} />Tur katılımcısı</div><div class="stat-value">{tours.reduce((a, x) => a + paxOf(x.s), 0)}</div><div class="stat-sub">{Object.keys(tourGroups).length} tur</div></div>
            <div class={'stat ' + (missing.length ? 'stat-bad' : 'stat-ok')}><div class="stat-label"><Icon name="alert" size={16} />Eksik bilgi</div><div class="stat-value">{missing.length}</div><div class="stat-sub">şoför, araç, tedarikçi, onay no</div></div>
          </div>
          <Card title="Transferler" sub={`${fmtDate(date)} ${weekdayTR(date)} · saat sırasıyla`} pad={false}>
            <Table rows={transfers} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} rowClass={(x) => (missingOps(x.s).length ? 'row-stripe-bad' : x.s.status === 'pending' ? 'row-stripe-warn' : 'row-stripe-ok')} empty={<Empty icon="car" title="Bu gün transfer yok" />} columns={[
              { key: 't', label: 'Alınış', render: (x) => <span class="ops-time">{x.s.pickupTime || '—'}</span> },
              { key: 'r', label: 'Güzergâh', render: (x) => <span><strong>{x.s.from}</strong> → {x.s.to}<span class="muted small block">{x.s.direction === 'arrival' ? 'Geliş' : x.s.direction === 'departure' ? 'Dönüş' : 'Ara transfer'}{x.s.flightNo ? ` · ${x.s.flightNo} ${x.s.flightTime ? (x.s.direction === 'departure' ? 'kalkış ' : 'varış ') + x.s.flightTime : ''}` : ''}</span></span> },
              { key: 'g', label: 'Misafir', render: (x) => <span>{guestOf(x.r)} · {paxOf(x.s)} kişi<span class="resno muted small block">{x.r.no}</span></span> },
              { key: 'v', label: 'Araç / şoför', render: (x) => <span>{x.s.vehicle || <Pill tone="bad">araç yok</Pill>}{x.s.serviceClass === 'VIP' ? <Pill tone="violet">VIP</Pill> : null}<span class="small block">{x.s.driverName ? `${x.s.driverName} ${fmtPhone(x.s.driverPhone)}` : <Pill tone="bad">şoför atanmadı</Pill>}</span></span> },
              { key: 'sp', label: 'Tedarikçi', render: (x) => x.s.supplierId ? nameOf('supplier', x.s.supplierId) : <Pill tone="bad">tedarikçi yok</Pill> },
              { key: 'a', label: '', render: (x) => act(x.r, x.s) },
            ]} />
          </Card>
          <div class="ops-grid">
            <Card title="Otel girişleri" pad={false}>
              <Table rows={ins} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} rowClass={(x) => (!x.s.confirmationNo ? 'row-stripe-warn' : '')} empty={<Empty icon="bed" title="Giriş yok" />} columns={[
                { key: 'h', label: 'Otel', render: (x) => <span><strong>{x.s.hotelName}</strong><span class="muted small block">{x.s.city} · {x.s.rooms || 1} × {x.s.roomType} · {BOARDS[x.s.board] || x.s.board}</span></span> },
                { key: 'g', label: 'Misafir', render: (x) => <span>{(x.s.guests || []).join(', ') || guestOf(x.r)}<span class="small block muted">{x.s.transfer === 'yes' ? 'Transfer var' : 'Transfer yok'} · <span class="resno">{x.r.no}</span></span></span> },
                { key: 'c', label: 'Onay no', render: (x) => x.s.confirmationNo || <Pill tone="warn">bekleniyor</Pill> },
                { key: 'a', label: '', render: (x) => act(x.r, x.s) },
              ]} />
            </Card>
            <Card title="Otel çıkışları" pad={false}>
              <Table rows={outs} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty icon="bed" title="Çıkış yok" />} columns={[
                { key: 'h', label: 'Otel', render: (x) => <strong>{x.s.hotelName}</strong> },
                { key: 'g', label: 'Misafir', render: (x) => <span>{guestOf(x.r)} <span class="resno muted small">{x.r.no}</span></span> },
                { key: 't', label: 'Transfer', render: (x) => (x.s.transfer === 'yes' ? 'Var' : 'Yok') },
              ]} />
            </Card>
          </div>
          <Card title="Tur katılımcıları" sub="Tur ve tedarikçiye göre gruplu">
            {Object.keys(tourGroups).length ? (
              <div class="stack">
                {Object.entries(tourGroups).map(([k, list]) => (
                  <div key={k} class="svc">
                    <div class="svc-head"><span class="svc-ico tour"><Icon name="compass" size={16} /></span><span class="svc-title">{nameOf('tour', list[0].s.tourId)}</span><span class="muted small">{nameOf('supplier', list[0].s.supplierId)}</span><Pill tone="turq">{list.reduce((a, x) => a + paxOf(x.s), 0)} kişi</Pill></div>
                    <Table rows={list} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} dense columns={[
                      { key: 't', label: 'Alınış', render: (x) => <strong>{x.s.pickupTime || '—'}</strong> },
                      { key: 'p', label: 'Nokta', render: (x) => x.s.pickupPoint || '—' },
                      { key: 'g', label: 'Misafir', render: (x) => <span>{guestOf(x.r)} · {Number(x.s.adults) || 0} yet.{Number(x.s.children) ? ` + ${x.s.children} çocuk` : ''}</span> },
                      { key: 'l', label: 'Dil', render: (x) => x.s.language || '—' },
                      { key: 'k', label: 'Kanal', render: (x) => <span class="row"><ChannelPill channel={x.r.channel} />{x.r.channel === 'KONS' ? <span class="small">{nameOf('concierge', x.r.conciergeId)}</span> : null}</span> },
                      { key: 'rest', label: 'REST', render: (x) => (x.s.rest && x.s.rest.has ? <Pill tone="warn">{x.s.rest.amount} {x.s.rest.currency}</Pill> : <span class="muted">yok</span>) },
                    ]} />
                  </div>
                ))}
              </div>
            ) : <p class="muted">Bu gün tur yok.</p>}
          </Card>
          <div class="ops-grid">
            <Card title="Onay bekleyenler" sub="Önümüzdeki 30 gün" pad={false}>
              <Table rows={pending} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty icon="checkCircle" title="Onay bekleyen hizmet yok" />} columns={[
                { key: 'd', label: 'Tarih', render: (x) => fmtDate(x.s.type === 'hotel' ? x.s.checkIn : x.s.date) },
                { key: 's', label: 'Hizmet', render: (x) => <span class="row"><Icon name={SVC_ICON[x.s.type]} />{svcMain(x.s)}</span> },
                { key: 'g', label: 'Misafir', render: (x) => <span>{guestOf(x.r)} <span class="resno muted small">{x.r.no}</span></span> },
              ]} />
            </Card>
            <Card title="Eksik bilgi" sub={`${fmtDate(date)} hizmetleri`} pad={false}>
              <Table rows={missing} keyOf={(x) => x.s.id} onRow={(x) => navigate('rez-' + x.r.id)} empty={<Empty icon="checkCircle" title="Eksik bilgi yok" />} columns={[
                { key: 's', label: 'Hizmet', render: (x) => <span class="row"><Icon name={SVC_ICON[x.s.type]} />{svcMain(x.s)}</span> },
                { key: 'm', label: 'Eksik', render: (x) => <span class="row">{missingOps(x.s).map((m) => <Pill key={m} tone="bad">{m}</Pill>)}</span> },
                { key: 'a', label: '', render: (x) => act(x.r, x.s) },
              ]} />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
