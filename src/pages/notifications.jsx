import { useState } from 'preact/hooks';
import { app } from '../ui/app.js';
import { Btn, Pill, Tabs, Empty, PageHead, Notice, toast, useBusy } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { isAdmin } from '../engine/perms.js';
import * as ops from '../engine/ops.js';
import { fmtDateTime, fmtPhone, waLink, nowISO, relDayLabel, isoToTR } from '../util.js';

export function NotificationRow({ n, compact }) {
  const u = app.user;
  const [busy, run] = useBusy();
  const [asked, setAsked] = useState(false);
  const now = nowISO();
  const due = n.status === 'planned' && n.dueAt <= now;
  const mine = isAdmin(u) || n.toUserId === u.id;
  const auto = app.server && app.caps.whatsapp;
  const tone = n.status === 'sent' ? 'ok' : n.status === 'failed' ? 'bad' : n.status === 'cancelled' ? 'muted' : n.status === 'sending' ? 'accent' : due ? 'accent' : 'muted';
  const label = n.status === 'sent' ? 'Gönderildi' : n.status === 'failed' ? 'Gönderilemedi' : n.status === 'cancelled' ? 'Gönderilmeyecek' : n.status === 'sending' ? 'Gönderiliyor' : due ? (auto ? 'Sırada' : 'Gönderilecek') : 'Planlandı';
  const WA = { accepted: 'WhatsApp\'a iletildi', sent: 'WhatsApp\'a iletildi', delivered: 'Teslim edildi', read: 'Okundu', failed: 'Teslim edilemedi' };
  const retry = () => run(async () => { await ops.retryNotification(app.store, u, n.id); toast('Yeniden gönderim sıraya alındı.'); });
  const t = isoToTR(n.dueAt);
  const mark = (result) => run(async () => { await ops.markNotification(app.store, u, n.id, result); toast(result === 'sent' ? 'Gönderildi olarak işaretlendi; tekrar gönderilmeyecek.' : result === 'failed' ? 'Başarısız olarak işaretlendi; tekrar deneyebilirsiniz.' : 'Kaydedildi.'); setAsked(false); });
  return (
    <div class="svc">
      <div class="svc-head">
        <span class={'svc-ico ' + (n.kind === 'system' ? 'extra' : 'tour')}><Icon name={n.kind === 'system' ? 'info' : 'whatsapp'} size={16} /></span>
        <span class="svc-title">{n.title}<span class="muted small block">{n.kind === 'system' ? 'Sistem bildirimi' : n.audience === 'customer' ? 'Müşteriye hatırlatma' : 'Personel hatırlatması'} · {n.resNo || ''}</span></span>
        {n.wa && n.wa.status ? <Pill tone={n.wa.status === 'read' || n.wa.status === 'delivered' ? 'ok' : n.wa.status === 'failed' ? 'bad' : 'muted'} icon="whatsapp">{WA[n.wa.status] || n.wa.status}</Pill> : null}
        <Pill tone={tone}>{label}</Pill>
      </div>
      <div class="svc-body">
        <div class="row-between small">
          <span><Icon name="user" size={14} /> {n.toName} · {n.toPhone ? fmtPhone(n.toPhone) : <Pill tone="bad">numara yok</Pill>}</span>
          <span class="muted">{n.status === 'sent' ? `Gönderim ${fmtDateTime(n.sentAt)}` : n.status === 'cancelled' ? n.cancelledReason : `Plan: ${relDayLabel(t.date)} ${t.time} (TR)`}</span>
        </div>
        {!compact ? <div class="wa-msg">{n.message}</div> : null}
        {auto && n.status === 'failed' && (mine || n.audience === 'customer' || n.audience === 'driver') ? (
          <div class="row">
            <Btn size="sm" icon="refresh" busy={busy} onClick={retry}>Tekrar gönder</Btn>
            {n.toPhone ? <Btn size="sm" variant="ghost" icon="whatsapp" href={waLink(n.toPhone, n.message)}>Elle gönder</Btn> : null}
            {n.wa && n.wa.error ? <span class="small muted">{n.wa.error}</span> : null}
          </div>
        ) : null}
        {auto && due && n.status === 'planned' ? <p class="small muted">Otomatik gönderim sırasında; bir dakika içinde gönderilir.</p> : null}
        {!auto && mine && (due || n.status === 'failed') && n.toPhone ? (
          <div class="row">
            <Btn variant="wa" icon="whatsapp" href={waLink(n.toPhone, n.message)} onClick={() => { setAsked(true); ops.markNotification(app.store, u, n.id, 'opened').catch(() => {}); }}>{n.status === 'failed' ? 'Tekrar dene' : "WhatsApp'ta aç"}</Btn>
            {asked || n.openedAt ? <><Btn size="sm" variant="ok" busy={busy} onClick={() => mark('sent')}>Gönderildi</Btn><Btn size="sm" variant="secondary" busy={busy} onClick={() => mark('failed')}>Gönderilemedi</Btn></> : null}
          </div>
        ) : null}
        {n.kind === 'system' && !n.read && n.toUserId === u.id ? <div><Btn size="sm" variant="ghost" onClick={() => mark('read')}>Okundu</Btn></div> : null}
        {(n.attempts || []).length || (n.log || []).length > 1 ? (
          <details><summary class="small muted">Gönderim kaydı</summary>
            <ul class="issue-list small">
              {(n.log || []).map((l, i) => <li key={'l' + i}><Icon name="history" size={13} />{fmtDateTime(l.ts)} · {l.text}</li>)}
              {(n.attempts || []).map((a, i) => <li key={'a' + i}><Icon name={a.result === 'sent' ? 'check' : a.result === 'failed' ? 'x' : 'whatsapp'} size={13} />{fmtDateTime(a.ts)} · {a.result === 'opened' ? "WhatsApp'ta açıldı" : a.result === 'sent' ? 'Gönderildi' : a.result === 'failed' ? 'Gönderilemedi' : a.result}{a.note ? ' · ' + a.note : ''}</li>)}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

export function Notifications() {
  const store = app.store;
  const u = app.user;
  const now = nowISO();
  const all = store.filter('notifications', (n) => isAdmin(u) || n.toUserId === u.id || (app.server && (n.audience === 'customer' || n.audience === 'driver')));
  const groups = {
    due: all.filter((n) => (n.status === 'planned' && n.dueAt <= now) || n.status === 'sending'),
    planned: all.filter((n) => n.status === 'planned' && n.dueAt > now),
    sent: all.filter((n) => n.status === 'sent'),
    failed: all.filter((n) => n.status === 'failed'),
    cancelled: all.filter((n) => n.status === 'cancelled'),
    system: all.filter((n) => n.kind === 'system'),
  };
  const [tab, setTab] = useState(groups.due.length ? 'due' : groups.failed.length ? 'failed' : 'planned');
  const list = [...groups[tab]].sort((a, b) => (tab === 'sent' || tab === 'cancelled' || tab === 'system' ? (a.dueAt < b.dueAt ? 1 : -1) : a.dueAt < b.dueAt ? -1 : 1));
  return (
    <div class="stack">
      <PageHead title="Bildirimler" sub="WhatsApp hatırlatmaları, değişiklik uyarıları ve sistem geri bildirimleri" />
      {app.server && app.caps.whatsapp
        ? <Notice title="Otomatik WhatsApp gönderimi açık">Hatırlatmalar hizmetten 2 ve 1 gün önce, ayarlanan saatte sorumlu personelin WhatsApp numarasına otomatik gider; sistem bildirimleri anında gönderilir. Teslim ve okunma durumu burada görünür. Başarısız gönderim gönderilmiş sayılmaz; "Tekrar gönder" ile yeniden denenir, aynı bildirim iki kez gönderilmez.</Notice>
        : <Notice title="Gönderim nasıl çalışıyor?">Hatırlatmalar hizmetten 2 ve 1 gün önce sorumlu personelin hesabındaki WhatsApp numarasına planlanır. {app.server ? 'Otomatik gönderim için sunucuda WhatsApp Business API bilgileri tanımlanmalı (Ayarlar → WhatsApp). O zamana kadar' : 'Bu panelde'} mesaj tek dokunuşla WhatsApp'ta açılır ve sonucu işaretlenir; başarısız gönderim panelde kalır ve tekrar denenir, başarılı sayılmaz.</Notice>}
      <Tabs value={tab} onChange={setTab} tabs={[['due', 'Gönderilecek', groups.due.length], ['planned', 'Planlanan', groups.planned.length], ['failed', 'Başarısız', groups.failed.length], ['sent', 'Gönderilen', groups.sent.length], ['cancelled', 'Gönderilmeyecek', groups.cancelled.length], ['system', 'Sistem bildirimleri', groups.system.length]]} />
      {list.length ? <div class="stack">{list.slice(0, 120).map((n) => <NotificationRow key={n.id} n={n} />)}</div> : <Empty icon="bell" title="Bu bölümde bildirim yok" />}
    </div>
  );
}
