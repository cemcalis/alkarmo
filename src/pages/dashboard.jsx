import { app, navigate } from '../ui/app.js';
import { useState } from 'preact/hooks';
import { Card, Stat, Table, ChannelPill, StatusPill, PayPill, Money, Pill, Btn, CurrencyAmounts, Notice, Empty } from '../ui/kit.jsx';
import { Icon, SVC_ICON } from '../ui/icons.jsx';
import { visibleRes, guestOf, firstDate, resStatus, nameOf, myDueNotifications, svcMain, paxOf } from '../ui/data.js';
import { can, isAdmin } from '../engine/perms.js';
import { resFinance, linesFor, balancesOf, accountBalance } from '../engine/finance.js';
import { rateFor, FX_CURRENCIES } from '../engine/fx.js';
import { todayISO, addDays, fmtDate, fmtRate, weekdayTR, trTimeNow, round2, monthOf, MONTHS_TR, EPS } from '../util.js';

export function opsItems(store, user, date) {
  const out = [];
  for (const r of visibleRes(user)) {
    if (r.draft) continue;
    for (const s of r.services || []) {
      if (s.status === 'cancelled') continue;
      if (s.type === 'transfer' && s.date === date) out.push({ r, s, kind: 'transfer', time: s.pickupTime || '—' });
      if (s.type === 'tour' && s.date === date) out.push({ r, s, kind: 'tour', time: s.pickupTime || '—' });
      if (s.type === 'hotel' && s.checkIn === date) out.push({ r, s, kind: 'checkin', time: 'Giriş' });
      if (s.type === 'hotel' && s.checkOut === date) out.push({ r, s, kind: 'checkout', time: 'Çıkış' });
    }
  }
  return out.sort((a, b) => String(a.time).localeCompare(String(b.time)));
}
export function missingOps(s) {
  const m = [];
  if (!s.supplierId) m.push('tedarikçi');
  if (s.type === 'transfer') { if (!s.driverName) m.push('şoför'); if (!s.vehicle) m.push('araç'); if (!s.pickupTime) m.push('alınış saati'); }
  if (s.type === 'hotel' && !s.confirmationNo) m.push('otel onay no');
  if (s.type === 'tour' && !s.pickupTime) m.push('alınış saati');
  return m;
}

function greeting() {
  const h = Number(trTimeNow().slice(0, 2));
  return h < 11 ? 'Günaydın' : h < 18 ? 'İyi günler' : 'İyi akşamlar';
}

export function Dashboard() {
  const [opsDay, setOpsDay] = useState(0);
  const store = app.store;
  const u = app.user;
  const T = todayISO();
  const res = visibleRes(u);
  const live = res.filter((r) => !r.draft);
  const pendingSvc = live.flatMap((r) => (r.services || []).filter((s) => s.status === 'pending').map((s) => ({ r, s })));
  const soon = [T, addDays(T, 1), addDays(T, 2)];
  const missing = live.flatMap((r) => (r.services || []).filter((s) => s.status !== 'cancelled' && soon.includes(s.type === 'hotel' ? s.checkIn : s.date) && missingOps(s).length).map((s) => ({ r, s })));
  const priceChanged = isAdmin(u) ? live.filter((r) => r.flags && r.flags.priceChanged) : [];
  const costIssues = isAdmin(u) || can(u, 'price.cost') ? live.filter((r) => r.flags && (r.flags.tariffMissing || r.flags.costProposal || r.flags.costMissing)) : [];
  const drafts = res.filter((r) => r.draft);
  const due = myDueNotifications(u);
  const fins = live.map((r) => ({ r, f: resFinance(store, r) }));
  const overdue = fins.filter(({ r, f }) => r.dueDate && r.dueDate < T && f.remaining > EPS && f.payStatus !== 'refund');
  const refunds = fins.filter(({ f }) => f.payStatus === 'refund');
  const today = opsItems(store, u, T);
  const tomorrow = opsItems(store, u, addDays(T, 1));
  const fxRows = FX_CURRENCIES.map((c) => [c, rateFor(store, c, T)]).filter(([, r]) => r);
  const rateDate = fxRows[0] && fxRows[0][1].rateDate;
  const lastErr = store.all('fxEvents').filter((e) => e.type === 'connection-error').sort((a, b) => (a.ts < b.ts ? 1 : -1))[0];

  const attention = [
    ['Onay bekleyen hizmet', pendingSvc.length, 'warn', 'clock', () => { app.listFilter = { status: 'pending' }; navigate('rezervasyonlar'); }],
    ['Eksik operasyon bilgisi (3 gün)', missing.length, 'bad', 'alert', () => navigate('operasyon')],
    isAdmin(u) ? ['Satış fiyatı değiştirildi', priceChanged.length, 'violet', 'tag', () => { app.listFilter = { flag: 'priceChanged' }; navigate('rezervasyonlar'); }] : null,
    costIssues.length || isAdmin(u) ? ['Maliyet / tarife kontrolü', costIssues.length, 'warn', 'compass', () => { app.listFilter = { flag: 'cost' }; navigate('rezervasyonlar'); }] : null,
    ['Taslak rezervasyon', drafts.length, 'muted', 'edit', () => { app.listFilter = { status: 'draft' }; navigate('rezervasyonlar'); }],
    [app.server && app.caps && app.caps.whatsapp ? 'Başarısız WhatsApp' : 'Gönderilecek WhatsApp', due.length, app.server && app.caps && app.caps.whatsapp ? 'bad' : 'accent', 'whatsapp', () => navigate('bildirimler')],
    ['Vadesi geçmiş alacak', overdue.length, 'bad', 'wallet', () => { app.listFilter = { pay: 'overdue' }; navigate('rezervasyonlar'); }],
    ['İade bekleyen', refunds.length, 'violet', 'swap', () => { app.listFilter = { pay: 'refund' }; navigate('rezervasyonlar'); }],
  ].filter(Boolean);

  // Satış personeli: bu ay benim satışlarım
  const ym = monthOf(T);
  const mine = fins.filter(({ r }) => r.createdBy === u.id && (r.saleDate || '').startsWith(ym));
  const mineSales = {}, mineColl = {}, minePend = {};
  for (const { r, f } of mine) {
    mineSales[r.currency] = round2((mineSales[r.currency] || 0) + f.sale);
    mineColl[r.currency] = round2((mineColl[r.currency] || 0) + f.collected);
    minePend[r.currency] = round2((minePend[r.currency] || 0) + Math.max(0, f.remaining));
  }
  // Finans özeti
  let recv = {}, pay = {}, cash = {};
  if (can(u, 'fin.view')) {
    for (const [type, coll] of [['customer', 'customers'], ['agency', 'agencies'], ['supplier', 'suppliers']]) {
      for (const p of store.all(coll)) {
        const b = balancesOf(linesFor(store, type, p.id));
        for (const [c, v] of Object.entries(b)) {
          if (v.balance > EPS) recv[c] = round2((recv[c] || 0) + v.balance);
          if (v.balance < -EPS) pay[c] = round2((pay[c] || 0) - v.balance);
        }
      }
    }
  }
  if (can(u, 'fin.reports')) for (const a of store.all('accounts')) cash[a.currency] = round2((cash[a.currency] || 0) + accountBalance(store, a.id));

  const recent = [...res].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 7);
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(T, i);
    return { date, count: opsItems(store, u, date).length };
  });
  const weekMax = Math.max(1, ...week.map(d => d.count));
  const channelCounts = [['B2B', 'Acente satışları'], ['B2C', 'Doğrudan satışlar'], ['KONS', 'Konsiyerj']].map(([key, label]) => ({ key, label, count: live.filter(r => r.channel === key).length }));
  const pendingCollection = fins.filter(({ f }) => f.remaining > EPS && f.payStatus !== 'refund').length;
  const completed = live.filter(r => resStatus(r) === 'completed').length;
  return (
    <div class="stack dashboard">
      <div class="page-head dashboard-head">
        <div class="page-title">
          <span class="eyebrow">İŞİNİZE GENEL BİR BAKIŞ</span>
          <h1>{greeting()}, {u.fullName.split(' ')[0]}</h1>
          <p class="muted">Operasyonunuzun bugünü, yarını ve tüm detayları bir arada.</p>
        </div>
        <div class="page-actions">
          {can(u, 'res.create') ? <Btn icon="sparkle" variant="secondary" onClick={() => { app.openAi = true; navigate('yeni-rezervasyon'); }}>Metinden rezervasyon</Btn> : null}
          {can(u, 'res.create') ? <Btn icon="plus" onClick={() => navigate('yeni-rezervasyon')}>Yeni rezervasyon</Btn> : null}
        </div>
      </div>
      <div class="overview-stats">
        <Stat label="Toplam rezervasyon" value={res.length} sub="Yetkiniz dahilindeki tüm kayıtlar" icon="list" onClick={() => navigate('rezervasyonlar')} />
        <Stat label="Bugünkü hizmetler" value={today.length} sub={`${fmtDate(T)} · ${weekdayTR(T)}`} icon="calendar" tone="accent" onClick={() => navigate('operasyon')} />
        <Stat label="Tahsilat bekleyen" value={pendingCollection} sub="Açık bakiyesi olan rezervasyonlar" icon="wallet" tone="warn" onClick={() => { app.listFilter = { pay: 'outstanding' }; navigate('rezervasyonlar'); }} />
        <Stat label="Tamamlanan rezervasyon" value={completed} sub="Tüm hizmetleri tamamlanan kayıtlar" icon="checkCircle" tone="ok" onClick={() => { app.listFilter = { status: 'completed' }; navigate('rezervasyonlar'); }} />
      </div>
      <div class="dashboard-overview">
        <Card title="Operasyon takvimi" sub="Önümüzdeki 7 günün planlanan hizmetleri" className="activity-card" actions={<a href="#operasyon" class="btn btn-ghost btn-sm">Takvime git <Icon name="arrowRight" size={15} /></a>}>
          <div class="activity-summary"><strong>{week.reduce((n, day) => n + day.count, 0)}</strong><span>hizmet planlandı</span><span class="activity-legend"><i /> Hizmet sayısı</span></div>
          <div class="activity-chart" role="group" aria-label={week.map(day => `${fmtDate(day.date)}: ${day.count} hizmet`).join(', ')}>
            {week.map((day, i) => <a href="#operasyon" onClick={() => { app.operationDate = day.date; }} class={'activity-day ' + (i === 0 ? 'is-today' : '')} key={day.date} aria-label={`${fmtDate(day.date)}: ${day.count} hizmet`}><span class="activity-count">{day.count}</span><div class="activity-column"><div class="activity-fill" style={{ height: `${day.count / weekMax * 100}%`, '--bar-order': i }} /></div><span class="activity-day-label">{i === 0 ? 'Bugün' : ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'][new Date(day.date + 'T12:00:00Z').getUTCDay()]}</span><small>{day.date.slice(8)}.{day.date.slice(5, 7)}</small></a>)}
          </div>
        </Card>
        <Card title="Satış kanalları" sub="Kesinleşmiş rezervasyonların dağılımı" className="channels-card">
          <div class="channel-total"><strong>{live.length}</strong><span>rezervasyon</span><span class="channel-total-icon"><Icon name="compass" size={30} /></span></div>
          <div class="channel-track" aria-hidden="true">{channelCounts.map(channel => <span class={'channel-segment channel-' + channel.key} key={channel.key} style={{ width: `${channel.count / Math.max(1, live.length) * 100}%` }} />)}</div>
          <div class="channel-rows">{channelCounts.map(channel => <div class="channel-row" key={channel.key}><i class={'channel-' + channel.key} /><span>{channel.label}</span><strong>{channel.count}</strong><small>{Math.round(channel.count / Math.max(1, live.length) * 100)}%</small></div>)}</div>
          <a href={can(u, 'fin.reports') ? '#raporlar' : '#rezervasyonlar'} class="channel-report-link">{can(u, 'fin.reports') ? 'Detaylı raporları görüntüle' : 'Rezervasyonları görüntüle'}<Icon name="arrowRight" size={16} /></a>
        </Card>
      </div>
      {fxRows.length ? (
        <div class="notice notice-info fx-ticker">
          <Icon name="swap" />
          <div class="notice-body">
            <strong>TCMB · {fmtDate(rateDate)} {rateDate && rateDate !== addDays(T, -1) ? '(son yayımlanan)' : ''}</strong>
            <div class="row small">{fxRows.map(([c, r]) => <span key={c}><b>{c}</b> {fmtRate(r.rate)}</span>)}<span class="muted">Kur alma zamanı: bir gün önceki kur</span></div>
          </div>
          <a href="#kurlar" class="btn btn-ghost btn-sm">Kurlar</a>
        </div>
      ) : <Notice tone="warn" title="Kur bulunamadı">Kayıtlı TCMB kuru yok; dövizli işlemler TL karşılığı olmadan kaydedilir. <a href="#kurlar">Kur ekleyin</a>.</Notice>}
      {lastErr && isAdmin(u) && lastErr.ts.slice(0, 10) === new Date().toISOString().slice(0, 10) ? <Notice tone="warn" title="TCMB bağlantı hatası">{lastErr.message}</Notice> : null}

      <div class="section-heading"><div><span class="eyebrow">ÖNCELİKLERİNİZ</span><h2>Takip gerektirenler</h2></div><span class="muted small">Güncel kayıtlarınıza göre</span></div>
      <div class="attention">
        {attention.map(([l, n, tone, ic, go]) => <Stat key={l} label={l} value={n} icon={ic} tone={n ? (tone === 'violet' || tone === 'muted' ? 'accent' : tone) : null} onClick={go} />)}
      </div>

      <div class="dash-grid">
        <div class="stack">
          <Card title="Günlük operasyon" sub={`${fmtDate(addDays(T, opsDay))} ${weekdayTR(addDays(T, opsDay))}`} actions={<div class="day-segment" aria-label="Operasyon günü">{['Bugün', 'Yarın'].map((label, i) => <button type="button" class={opsDay === i ? 'is-on' : ''} aria-pressed={opsDay === i} onClick={() => setOpsDay(i)} key={label}>{label}<span>{i === 0 ? today.length : tomorrow.length}</span></button>)}</div>}>
            <div key={opsDay} class="timeline-enter"><OpsTimeline items={opsDay === 0 ? today : tomorrow} empty={opsDay === 0 ? 'Bugün için hizmet yok.' : 'Yarın için hizmet yok.'} /></div>
            <a class="ops-all-link" href="#operasyon">Tüm operasyonu görüntüle <Icon name="arrowRight" size={16} /></a>
          </Card>
          <Card title="Son rezervasyonlar" pad={false} actions={<a class="btn btn-ghost btn-sm" href="#rezervasyonlar">Tümü</a>}>
            <Table rows={recent} onRow={(r) => navigate('rez-' + r.id)} empty={<Empty title="Henüz rezervasyon yok" />} columns={[
              { key: 'no', label: 'No', render: (r) => <span class="resno">{r.no}</span> },
              { key: 'ch', label: 'Kanal', render: (r) => <ChannelPill channel={r.channel} /> },
              { key: 'g', label: 'Misafir', render: (r) => <span>{guestOf(r)}<span class="muted small block">{r.channel === 'B2B' ? nameOf('agency', r.agencyId) : r.channel === 'KONS' ? nameOf('concierge', r.conciergeId) : ''}</span></span> },
              { key: 'd', label: 'İlk hizmet', render: (r) => fmtDate(firstDate(r)) },
              { key: 's', label: 'Durum', render: (r) => <StatusPill status={resStatus(r)} draft={r.draft} /> },
            ]} />
          </Card>
        </div>
        <div class="stack">
          {mine.length || u.role === 'sales' ? (
            <Card title="Bu ay benim satışlarım" sub={`${MONTHS_TR[Number(ym.slice(5)) - 1]} · ${mine.length} rezervasyon`}>
              <div class="kv kv-1">
                <div class="kv-row"><dt>Satış</dt><dd><CurrencyAmounts map={mineSales} /></dd></div>
                <div class="kv-row"><dt>Tahsil edilen</dt><dd><CurrencyAmounts map={mineColl} /></dd></div>
                <div class="kv-row"><dt>Bekleyen tahsilat</dt><dd><CurrencyAmounts map={minePend} /></dd></div>
              </div>
            </Card>
          ) : null}
          {can(u, 'fin.view') ? (
            <Card title="Alacak ve borç" sub="Para birimleri ayrı; toplanmaz" actions={<a class="btn btn-ghost btn-sm" href="#cari">Cari hesaplar</a>}>
              <div class="kv kv-2">
                <div class="kv-row"><dt>Alacaklarımız</dt><dd><CurrencyAmounts map={recv} /></dd></div>
                <div class="kv-row"><dt>Borçlarımız / avanslar</dt><dd><CurrencyAmounts map={pay} /></dd></div>
              </div>
            </Card>
          ) : null}
          {can(u, 'fin.reports') ? (
            <Card title="Kasa ve banka" actions={<a class="btn btn-ghost btn-sm" href="#kasa-banka">Hareketler</a>}>
              <div class="kv kv-1"><div class="kv-row"><dt>Toplam (para birimi bazında)</dt><dd><CurrencyAmounts map={cash} /></dd></div></div>
            </Card>
          ) : null}
          {overdue.length ? (
            <Card title="Vadesi geçmiş alacaklar" pad={false}>
              <Table rows={overdue.slice(0, 6)} keyOf={(x) => x.r.id} onRow={(x) => navigate('rez-' + x.r.id)} columns={[
                { key: 'n', label: 'Rezervasyon', render: (x) => <span><span class="resno">{x.r.no}</span><span class="muted small block">{guestOf(x.r)}</span></span> },
                { key: 'v', label: 'Vade', render: (x) => <Pill tone="bad">{fmtDate(x.r.dueDate)}</Pill> },
                { key: 'k', label: 'Kalan', align: 'right', render: (x) => <Money v={x.f.remaining} cur={x.r.currency} strong /> },
              ]} />
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function OpsTimeline({ items, empty }) {
  if (!items.length) return <p class="muted">{empty}</p>;
  return (
    <ul class="timeline">
      {items.map(({ r, s, kind, time }) => {
        const miss = missingOps(s);
        const label = kind === 'checkin' ? 'Otel girişi' : kind === 'checkout' ? 'Otel çıkışı' : kind === 'transfer' ? 'Transfer' : 'Tur';
        return (
          <li key={r.id + s.id + kind}>
            <span class="ops-time">{time}</span>
            <span class={'svc-ico ' + s.type}><Icon name={SVC_ICON[s.type]} size={16} /></span>
            <a href={'#rez-' + r.id} style={{ textDecoration: 'none', color: 'inherit', minWidth: 0 }}>
              <strong>{guestOf(r)}</strong> <span class="muted small">· {label} · {paxOf(s)} kişi · <span class="resno">{r.no}</span></span>
              <span class="block small">{svcMain(s)}{s.flightNo ? ` · ${s.flightNo}${s.flightTime ? ' ' + s.flightTime : ''}` : ''}</span>
            </a>
            <span class="row">{miss.length ? <Pill tone="bad" icon="alert" title={'Eksik: ' + miss.join(', ')}>Eksik: {miss.join(', ')}</Pill> : <StatusPill status={s.status} />}</span>
          </li>
        );
      })}
    </ul>
  );
}
