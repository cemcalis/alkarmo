// WhatsApp gönderimi. Varsayılan: Meta WhatsApp Cloud API (onaylı şablon mesajları).
// Alternatif: kendi WhatsApp sağlayıcınızın HTTP ağ geçidi (düz metin). Kurulu değilse elle gönderim (wa.me) sürer.
import crypto from 'node:crypto';
import { fmtDate, weekdayTR, fmtPhone } from '../src/util.js';
import { svcLabel } from '../src/engine/finance.js';
import { loginLinkFor, serviceDetailLine } from '../src/engine/reminders.js';
import { WA_READY } from './config.js';

// Meta Business Manager'da onaylatılacak şablonlar (metinler README'de). Ad ve dil Ayarlar'dan değiştirilebilir.
export const DEFAULT_TEMPLATES = {
  staff_reminder: { name: 'fts_hizmet_hatirlatma', lang: 'tr', label: 'Personel hizmet hatırlatması',
    body: 'Merhaba {{1}}, yaklaşan hizmet hatırlatması ({{2}}).\nRezervasyon: {{3}}\nMisafir: {{4}}\nHizmet: {{5}}\nAyrıntı: {{6}}\nKayda erişim (giriş gerekir): {{7}}' },
  customer_reminder_tr: { name: 'fts_misafir_hatirlatma', lang: 'tr', label: 'Misafir hatırlatması (Türkçe)',
    body: 'Sayın {{1}}, {{2}} hatırlatmak isteriz. Rezervasyon numaranız: {{3}}. Sorularınız için: {{4}}' },
  customer_reminder_en: { name: 'fts_guest_reminder', lang: 'en', label: 'Guest reminder (English)',
    body: 'Dear {{1}}, this is a friendly reminder about {{2}}. Your booking reference: {{3}}. For questions: {{4}}' },
  system_notice: { name: 'fts_sistem_bildirimi', lang: 'tr', label: 'Sistem bildirimi (personel / yönetici)',
    body: 'CRM bildirimi: {{1}}\n{{2}}\nAyrıntı için giriş yapın: {{3}}' },
  driver_task: { name: 'fts_transfer_gorevi', lang: 'tr', label: 'Şoföre transfer görevi',
    body: 'Transfer görevi {{1}}\nTarih ve alınış: {{2}}\nGüzergâh: {{3}}\nUçuş: {{4}}\nMisafir: {{5}}\nMisafir telefonu: {{6}}\nAraç: {{7}}\nNot: {{8}}' },
};

export function templatesFrom(settings) {
  const over = (settings && settings.whatsapp && settings.whatsapp.templates) || {};
  const out = {};
  for (const [k, t] of Object.entries(DEFAULT_TEMPLATES)) {
    const o = over[k] || {};
    out[k] = { ...t, name: String(o.name || t.name).trim(), lang: String(o.lang || t.lang).trim() };
  }
  return out;
}

// Şablon değişkenlerinde satır sonu ve sekme kullanılamaz (Meta kuralı)
const one = (s, max = 700) => (String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' · ').replace(/ {4,}/g, '   ').trim().slice(0, max) || '—');

function paxText(s) {
  if (s.type === 'transfer') return `${Number(s.pax) || '?'} kişi`;
  const a = Number(s.adults) || 0, c = Number(s.children) || 0;
  return `${a} yetişkin${c ? `, ${c} çocuk` : ''}`;
}

export function buildMessage(store, n) {
  const st = store.settings();
  const T = templatesFrom(st);
  const co = st.company || {};
  const res = n.resId ? store.get('reservations', n.resId) : null;
  const s = res && n.serviceId ? (res.services || []).find((x) => x.id === n.serviceId) : null;
  const user = n.toUserId ? store.get('users', n.toUserId) : null;
  const guest = res ? res.guestName || (store.get('customers', res.customerId) || {}).fullName || '—' : '—';
  if (n.kind === 'system') {
    const body = String(n.message || '').split('\n').slice(1).join(' · ') || n.title;
    return { tpl: T.system_notice, params: [one(n.title, 200), one(body, 600), one(loginLinkFor(store, user), 300)] };
  }
  if (n.kind === 'driver' && res && s) {
    const cust = store.get('customers', res.customerId) || {};
    return { tpl: T.driver_task, params: [
      one(res.no), one(`${fmtDate(s.date)} ${weekdayTR(s.date)} · ${s.pickupTime || 'saat belirtilmedi'}`), one(`${s.from} → ${s.to}`),
      one(s.flightNo ? `${s.flightNo}${s.flightTime ? ` (${s.direction === 'departure' ? 'kalkış' : 'varış'} ${s.flightTime})` : ''}` : 'yok'),
      one(`${guest} · ${paxText(s)}`), one(cust.whatsapp || cust.phone ? fmtPhone(cust.whatsapp || cust.phone) : 'yok'),
      one(`${s.vehicle || '—'}${s.serviceClass ? ` · ${s.serviceClass}` : ''}`), one(s.special || 'yok'),
    ] };
  }
  if (n.kind === 'reminder' && res && s) {
    if (n.audience === 'customer') {
      const cust = store.get('customers', res.customerId) || {};
      const en = cust.language && cust.language !== 'Türkçe';
      const tour = s.type === 'tour' ? store.get('tours', s.tourId) : null;
      const contact = co.phone || co.whatsapp || co.email || co.brand || '';
      if (en) {
        const what = s.type === 'hotel' ? `your stay at ${s.hotelName} (check-in ${fmtDate(s.checkIn)})`
          : s.type === 'transfer' ? `your transfer ${s.from} → ${s.to} on ${fmtDate(s.date)}${s.pickupTime ? `, pick-up ${s.pickupTime}` : ''}`
            : `your tour "${(tour && tour.name) || ''}" on ${fmtDate(s.date)}${s.pickupTime ? `, pick-up ${s.pickupTime} at ${s.pickupPoint || 'your hotel'}` : ''}`;
        return { tpl: T.customer_reminder_en, params: [one(cust.fullName || 'guest'), one(what), one(res.no), one(contact)] };
      }
      const what = s.type === 'hotel' ? `${s.hotelName} konaklamanızı (giriş ${fmtDate(s.checkIn)})`
        : s.type === 'transfer' ? `${fmtDate(s.date)} tarihli ${s.from} → ${s.to} transferinizi${s.pickupTime ? ` (alınış ${s.pickupTime})` : ''}`
          : `${fmtDate(s.date)} tarihli "${(tour && tour.name) || ''}" turunuzu${s.pickupTime ? ` (alınış ${s.pickupTime}, ${s.pickupPoint || 'oteliniz'})` : ''}`;
      return { tpl: T.customer_reminder_tr, params: [one(cust.fullName || 'misafirimiz'), one(what), one(res.no), one(contact)] };
    }
    const when = n.late ? 'son dakika' : `${n.offset} gün kaldı`;
    return { tpl: T.staff_reminder, params: [one((user && user.fullName) || n.toName), one(when), one(res.no), one(`${guest} · ${paxText(s)}`), one(svcLabel(store, s)), one(serviceDetailLine(store, s)), one(loginLinkFor(store, user), 300)] };
  }
  return null;
}

class WaError extends Error { constructor(msg, { transient = false, cancel = false } = {}) { super(msg); this.transient = transient; this.cancel = cancel; } }

export function createWhatsApp(cfg, { fetcher = globalThis.fetch } = {}) {
  const w = cfg.whatsapp;
  const ready = WA_READY(cfg);
  const digits = (p) => String(p || '').replace(/\D/g, '');

  async function post(url, body, headers) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    let r;
    try { r = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal }); }
    catch (e) { throw new WaError('WhatsApp sunucusuna bağlanılamadı: ' + (e.name === 'AbortError' ? 'zaman aşımı' : e.message), { transient: true }); }
    finally { clearTimeout(t); }
    let j = null;
    try { j = await r.json(); } catch {}
    if (!r.ok) {
      const er = (j && j.error) || {};
      const msg = `WhatsApp API hatası ${r.status}${er.code ? ` (${er.code})` : ''}: ${er.message || er.error_user_msg || 'bilinmeyen hata'}`;
      throw new WaError(msg, { transient: r.status === 429 || r.status >= 500 || er.code === 131016 || er.code === 130429 });
    }
    return j || {};
  }

  async function send(to, built, plainText) {
    if (!ready) throw new WaError('WhatsApp gönderimi kurulu değil.');
    const num = digits(to);
    if (num.length < 8) throw new WaError('Alıcı numarası geçersiz (ülke koduyla girilmeli).');
    if (w.provider === 'gateway') {
      const j = await post(w.gatewayUrl, { to: num, text: plainText, template: built ? { name: built.tpl.name, lang: built.tpl.lang, params: built.params } : null }, w.gatewayToken ? { Authorization: 'Bearer ' + w.gatewayToken } : {});
      return { id: String(j.id || j.messageId || j.message_id || 'gw-' + Date.now()) };
    }
    if (!built) throw new WaError('Bu bildirim için WhatsApp şablonu oluşturulamadı.', { cancel: false });
    const body = {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: num, type: 'template',
      template: { name: built.tpl.name, language: { code: built.tpl.lang }, components: [{ type: 'body', parameters: built.params.map((t) => ({ type: 'text', text: t })) }] },
    };
    const j = await post(`${w.baseUrl}/${w.apiVersion}/${w.phoneNumberId}/messages`, body, { Authorization: 'Bearer ' + w.token });
    const id = j.messages && j.messages[0] && j.messages[0].id;
    if (!id) throw new WaError('WhatsApp API mesaj kimliği döndürmedi.', { transient: true });
    return { id };
  }

  // Bağlantı testi: Meta için "hello_world" (her hesapta hazır gelen şablon) veya seçilen şablon
  async function test(to, { template = 'hello_world', lang = 'en_US' } = {}) {
    if (!ready) throw new WaError('WhatsApp gönderimi kurulu değil.');
    const num = digits(to);
    if (w.provider === 'gateway') return send(num, null, 'FTS Travel CRM WhatsApp bağlantı testi.');
    const j = await post(`${w.baseUrl}/${w.apiVersion}/${w.phoneNumberId}/messages`, { messaging_product: 'whatsapp', to: num, type: 'template', template: { name: template, language: { code: lang } } }, { Authorization: 'Bearer ' + w.token });
    return { id: j.messages && j.messages[0] && j.messages[0].id };
  }

  function verifySignature(raw, header) {
    if (!w.appSecret) return true; // imza anahtarı tanımlı değilse doğrulanmaz (README'de önerilir)
    const sig = String(header || '');
    if (!sig.startsWith('sha256=')) return false;
    const exp = crypto.createHmac('sha256', w.appSecret).update(raw).digest('hex');
    const a = Buffer.from(sig.slice(7), 'hex'), b = Buffer.from(exp, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function statusesOf(body) {
    const out = [];
    for (const e of (body && body.entry) || []) for (const ch of e.changes || []) for (const s of (ch.value && ch.value.statuses) || []) {
      out.push({ id: s.id, status: s.status, ts: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : new Date().toISOString(), error: s.errors && s.errors[0] ? `${s.errors[0].code || ''} ${s.errors[0].title || s.errors[0].message || ''}`.trim() : null });
    }
    return out;
  }
  return { ready, provider: ready ? w.provider : 'manual', send, test, verifySignature, statusesOf, WaError };
}
