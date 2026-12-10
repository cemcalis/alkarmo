// Voucher ve invoice çizimi (A4, 150 dpi). PNG (fotoğraf) ve PDF aynı çizimden üretilir.
import { fmtDate } from '../util.js';

export const PAGE_W = 1240, PAGE_H = 1754;
const M = 88;
const C = { ink: '#15203B', muted: '#5A6478', line: '#D5DCE8', accent: '#1E3A8A', accentSoft: '#E7ECF8', turq: '#0F766E', red: '#B42318', band: '#F4F6FA', white: '#FFFFFF' };
const fam = (rtl) => `${rtl ? '"Noto Sans Arabic", ' : ''}Archivo, "Segoe UI", Roboto, Arial, sans-serif`;
const F = (w, s, rtl) => `${w} ${s}px ${fam(rtl)}`;
const money = (n) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0);

export async function ensureFonts(rtl) {
  if (typeof document === 'undefined' || !document.fonts) return;
  const loads = ['400', '600', '700'].map((w) => document.fonts.load(`${w} 24px Archivo`));
  if (rtl) loads.push(document.fonts.load('400 24px "Noto Sans Arabic"'), document.fonts.load('700 24px "Noto Sans Arabic"'));
  await Promise.race([Promise.all(loads).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}
function loadImage(src) {
  return new Promise((res) => { if (!src) return res(null); const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}
function wrap(ctx, text, maxW) {
  const out = [];
  for (const para of String(text == null ? '' : text).split('\n')) {
    const words = para.split(/\s+/).filter((w) => w.length);
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width <= maxW) { line = t; continue; }
      if (line) out.push(line);
      if (ctx.measureText(w).width > maxW) {
        let part = '';
        for (const ch of w) { if (ctx.measureText(part + ch).width > maxW) { out.push(part); part = ch; } else part += ch; }
        line = part;
      } else line = w;
    }
    out.push(line);
  }
  return out;
}

class Layout {
  constructor(ctx, rtl) { this.ctx = ctx; this.rtl = rtl; this.y = M; }
  X(x) { return this.rtl ? PAGE_W - x : x; }
  align(a) { if (!this.rtl) return a; return a === 'left' ? 'right' : a === 'right' ? 'left' : a; }
  text(str, x, y, { font, color = C.ink, align = 'left' } = {}) {
    const c = this.ctx; c.font = font; c.fillStyle = color; c.textAlign = this.align(align); c.direction = this.rtl ? 'rtl' : 'ltr'; c.textBaseline = 'alphabetic';
    c.fillText(str, this.X(x), y);
  }
  ensure(h) {
    const inPage = this.y % PAGE_H;
    if (inPage + h > PAGE_H - 150) this.y = (Math.floor(this.y / PAGE_H) + 1) * PAGE_H + M;
  }
  line(y, x1 = M, x2 = PAGE_W - M, color = C.line, w = 2) { const c = this.ctx; c.strokeStyle = color; c.lineWidth = w; c.beginPath(); c.moveTo(x1, y); c.lineTo(x2, y); c.stroke(); }
  rect(x, y, w, h, fill, r = 14) {
    const c = this.ctx; const X = this.rtl ? PAGE_W - x - w : x;
    c.fillStyle = fill; c.beginPath();
    if (c.roundRect) c.roundRect(X, y, w, h, r); else c.rect(X, y, w, h);
    c.fill();
  }
}

function monogram(brand) { return String(brand || 'FTS').split(/\s+/)[0].slice(0, 4).toUpperCase(); }

async function header(L, model, metaRows) {
  const { ctx } = L; const rtl = model.rtl; const co = model.company || {};
  const logo = await loadImage(co.logo);
  if (logo) {
    const s = Math.min(300 / logo.width, 110 / logo.height);
    const w = logo.width * s, h = logo.height * s;
    ctx.drawImage(logo, rtl ? PAGE_W - M - w : M, L.y, w, h);
  } else {
    L.rect(M, L.y, 96, 96, C.accent, 18);
    ctx.font = F(700, 34, false); ctx.fillStyle = C.white; ctx.textAlign = 'center'; ctx.direction = 'ltr';
    ctx.fillText(monogram(co.brand), rtl ? PAGE_W - M - 48 : M + 48, L.y + 61);
    L.text(co.brand || '', M + 120, L.y + 46, { font: F(700, 38, false) });
    if (co.legalName && co.legalName !== co.brand) L.text(co.legalName, M + 120, L.y + 84, { font: F(400, 22, rtl), color: C.muted });
  }
  L.text(model.title, PAGE_W - M, L.y + 40, { font: F(700, 38, rtl), color: C.accent, align: 'right' });
  let yy = L.y + 80;
  for (const [k, v] of metaRows) { L.text(`${k}: ${v}`, PAGE_W - M, yy, { font: F(500, 22, rtl), color: C.ink, align: 'right' }); yy += 32; }
  L.y = Math.max(L.y + 130, yy + 10);
  L.line(L.y, M, PAGE_W - M, C.ink, 3);
  L.y += 36;
}

function rowsBlock(L, block, model) {
  const { ctx } = L; const rtl = model.rtl;
  const labelW = 330, vx = M + labelW, vmax = PAGE_W - M - vx;
  L.ensure(80);
  L.text(block.heading, M, L.y + 30, { font: F(700, 28, rtl), color: C.accent });
  L.y += 52;
  for (const [label, value] of block.rows) {
    ctx.font = F(500, 24, rtl);
    const lines = wrap(ctx, value, vmax - 10);
    const h = Math.max(1, lines.length) * 34 + 12;
    L.ensure(h);
    const emph = block.emphasis && label === block.emphasis;
    if (emph) { L.rect(vx - 14, L.y - 4, Math.min(vmax + 14, ctx.measureText(lines[0] || '').width + 40), 42, C.accentSoft, 10); }
    L.text(label, M, L.y + 27, { font: F(400, 21, rtl), color: C.muted });
    lines.forEach((ln, i) => L.text(ln, vx + (emph ? 6 : 0), L.y + 27 + i * 34, { font: F(emph ? 700 : 500, 24, rtl), color: emph ? C.accent : C.ink }));
    L.y += h;
    L.line(L.y - 6, M, PAGE_W - M, C.band, 2);
  }
  L.y += 22;
}

function footer(L, model) {
  const co = model.company || {}; const rtl = model.rtl; const t = model.labels;
  const lastPageTop = Math.floor((L.y - 1) / PAGE_H) * PAGE_H;
  let fy = Math.max(L.y + 30, lastPageTop + PAGE_H - 190);
  if (fy + 150 > lastPageTop + PAGE_H) { fy = lastPageTop + PAGE_H + M; }
  L.line(fy, M, PAGE_W - M, C.line, 2);
  const contact = [co.address, co.phone && `Tel ${co.phone}`, co.whatsapp && `WhatsApp ${co.whatsapp}`, co.email, co.website].filter(Boolean).join('   ');
  L.text(`${t.contact}: ${co.brand || ''}`, M, fy + 40, { font: F(700, 21, rtl) });
  L.ctx.font = F(400, 20, false);
  wrap(L.ctx, contact, PAGE_W - 2 * M).slice(0, 2).forEach((ln, i) => L.text(ln, M, fy + 72 + i * 28, { font: F(400, 20, false), color: C.muted }));
  if (co.note && model.kind === 'voucher') L.text(co.note, M, fy + 132, { font: F(400, 19, rtl), color: C.muted });
  L.text(t.footer, PAGE_W - M, fy + 132, { font: F(400, 17, rtl), color: C.muted, align: 'right' });
  L.y = fy + 150;
}

function stamp(ctx, text, color, yCenter, big = true) {
  ctx.save();
  ctx.translate(PAGE_W / 2, yCenter);
  ctx.rotate(-0.2);
  ctx.globalAlpha = 0.82;
  ctx.font = `800 ${big ? 92 : 70}px Archivo, "Noto Sans Arabic", Arial, sans-serif`;
  const w = ctx.measureText(text).width + 80;
  ctx.strokeStyle = color; ctx.lineWidth = 8;
  ctx.strokeRect(-w / 2, -70, w, 120);
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, -8);
  ctx.restore();
}
function watermark(ctx, text, h) {
  ctx.save();
  ctx.globalAlpha = 0.08; ctx.fillStyle = C.ink; ctx.font = '800 120px Archivo, "Noto Sans Arabic", Arial, sans-serif'; ctx.textAlign = 'center';
  for (let y = 600; y < h; y += PAGE_H) { ctx.save(); ctx.translate(PAGE_W / 2, y); ctx.rotate(-0.5); ctx.fillText(text, 0, 0); ctx.restore(); }
  ctx.restore();
}

async function draw(ctx, model, opts) {
  const L = new Layout(ctx, !!model.rtl);
  const t = model.labels;
  ctx.fillStyle = C.white; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (model.kind === 'voucher') {
    await header(L, model, [[t.voucherNo, `${model.no || '—'} · ${t.version} ${model.version || 1}`], [t.resRef, model.resNo || '—'], [t.issueDate, fmtDate(model.issueDate)]]);
    // Misafirler
    ctx.font = F(700, 30, model.rtl);
    const g = wrap(ctx, (model.guests || []).join(', ') || '—', PAGE_W - 2 * M - 60);
    const gh = 70 + g.length * 40;
    L.rect(M, L.y, PAGE_W - 2 * M, gh, C.band, 16);
    L.text(t.guests, M + 30, L.y + 40, { font: F(500, 21, model.rtl), color: C.muted });
    g.forEach((ln, i) => L.text(ln, M + 30, L.y + 82 + i * 40, { font: F(700, 30, model.rtl) }));
    L.y += gh + 34;
    for (const b of model.blocks || []) rowsBlock(L, b, model);
    if (model.price) {
      L.ensure(90);
      L.rect(PAGE_W - M - 470, L.y, 470, 80, C.accentSoft, 14);
      L.text(model.price.label, PAGE_W - M - 445, L.y + 50, { font: F(500, 22, model.rtl), color: C.muted });
      L.text(`${money(model.price.amount)} ${model.price.currency === 'TRY' ? 'TL' : model.price.currency}`, PAGE_W - M - 25, L.y + 52, { font: F(700, 32, false), color: C.accent, align: 'right' });
      L.y += 110;
    }
    if (model.notes) {
      L.ensure(90);
      L.text(t.notes, M, L.y + 26, { font: F(700, 24, model.rtl), color: C.accent });
      L.y += 44;
      ctx.font = F(400, 22, model.rtl);
      for (const ln of wrap(ctx, model.notes, PAGE_W - 2 * M)) { L.ensure(34); L.text(ln, M, L.y + 24, { font: F(400, 22, model.rtl) }); L.y += 32; }
      L.y += 10;
    }
  } else {
    await header(L, model, [[t.invNo, model.no || '—'], [t.invDate, fmtDate(model.date)], [t.resRef, model.resNo || '—'], [t.currencyLbl, model.currency === 'TRY' ? 'TL' : model.currency]]);
    const p = model.party || {};
    const lines = [p.name, p.address, p.taxOffice || p.taxNo ? `${t.taxOffice}: ${p.taxOffice || '—'} · ${t.taxNo}: ${p.taxNo || '—'}` : null].filter(Boolean);
    const ph = 70 + lines.length * 34;
    L.rect(M, L.y, 620, ph, C.band, 16);
    L.text(t.billTo, M + 28, L.y + 40, { font: F(500, 21, model.rtl), color: C.muted });
    lines.forEach((ln, i) => L.text(ln, M + 28, L.y + 78 + i * 34, { font: F(i === 0 ? 700 : 400, i === 0 ? 26 : 22, model.rtl) }));
    L.y += ph + 40;
    const cx = { desc: M, qty: 760, unit: 960, amt: PAGE_W - M };
    L.rect(M, L.y, PAGE_W - 2 * M, 54, C.accent, 10);
    const hd = { font: F(700, 21, model.rtl), color: C.white };
    L.text(t.description, cx.desc + 20, L.y + 35, hd);
    L.text(t.qty, cx.qty, L.y + 35, { ...hd, align: 'right' });
    L.text(t.unitPrice, cx.unit + 80, L.y + 35, { ...hd, align: 'right' });
    L.text(t.amount, cx.amt - 20, L.y + 35, { ...hd, align: 'right' });
    L.y += 70;
    for (const ln of model.lines || []) {
      ctx.font = F(500, 22, model.rtl);
      const dl = wrap(ctx, ln.description, 600);
      const h = dl.length * 32 + 18;
      L.ensure(h);
      dl.forEach((x, i) => L.text(x, cx.desc + 20, L.y + 26 + i * 32, { font: F(500, 22, model.rtl) }));
      L.text(String(ln.qty), cx.qty, L.y + 26, { font: F(500, 22, false), align: 'right' });
      L.text(money(ln.unitPrice), cx.unit + 80, L.y + 26, { font: F(500, 22, false), align: 'right' });
      L.text(money(ln.amount), cx.amt - 20, L.y + 26, { font: F(600, 22, false), align: 'right' });
      L.y += h;
      L.line(L.y - 4, M, PAGE_W - M, C.line, 1.5);
    }
    L.y += 20;
    const cur = model.currency === 'TRY' ? 'TL' : model.currency;
    const tot = [[t.subtotal, model.subtotal]];
    if (model.discount) tot.push([t.discount, -model.discount]);
    if (model.vat) tot.push([`${t.vat} %${model.vatRate}`, model.vat]);
    for (const [k, v] of tot) { L.ensure(40); L.text(k, 860, L.y + 26, { font: F(500, 22, model.rtl), color: C.muted, align: 'right' }); L.text(`${money(v)} ${cur}`, PAGE_W - M - 20, L.y + 26, { font: F(500, 22, false), align: 'right' }); L.y += 38; }
    L.ensure(70);
    L.rect(PAGE_W - M - 520, L.y, 520, 66, C.accentSoft, 12);
    L.text(t.total, 860, L.y + 44, { font: F(700, 26, model.rtl), color: C.accent, align: 'right' });
    L.text(`${money(model.total)} ${cur}`, PAGE_W - M - 20, L.y + 45, { font: F(700, 30, false), color: C.accent, align: 'right' });
    L.y += 100;
    if (model.notes) {
      ctx.font = F(400, 22, model.rtl);
      L.text(t.notes, M, L.y + 24, { font: F(700, 22, model.rtl), color: C.accent }); L.y += 40;
      for (const x of wrap(ctx, model.notes, PAGE_W - 2 * M)) { L.ensure(32); L.text(x, M, L.y + 22, { font: F(400, 22, model.rtl) }); L.y += 30; }
    }
  }
  footer(L, model);
  return L.y;
}

export async function renderDocCanvas(model, { superseded = false } = {}) {
  await ensureFonts(model.rtl);
  const probe = document.createElement('canvas');
  probe.width = PAGE_W; probe.height = PAGE_H * 4;
  const end = await draw(probe.getContext('2d'), model);
  const pages = Math.max(1, Math.ceil(end / PAGE_H));
  const c = document.createElement('canvas');
  c.width = PAGE_W; c.height = pages * PAGE_H;
  const ctx = c.getContext('2d');
  await draw(ctx, model);
  if (superseded) watermark(ctx, model.labels.superseded, c.height);
  if (model.cancelled) stamp(ctx, model.labels.cancelled, C.red, 520);
  return c;
}
