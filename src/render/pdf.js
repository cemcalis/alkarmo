// Kütüphanesiz PDF: her sayfa bir JPEG görüntüsü (Türkçe ve Arapça karakterler tarayıcı yazı motoruyla çizilir)
const A4 = { w: 595.28, h: 841.89 };

function latin1(s) { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; }

export function jpegPagesToPdf(pages) {
  // pages: [{ bytes: Uint8Array (JPEG), width, height }]
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (u) => { chunks.push(u); pos += u.length; };
  const obj = (n, body) => { offsets[n] = pos; push(latin1(`${n} 0 obj\n`)); for (const b of [].concat(body)) push(typeof b === 'string' ? latin1(b) : b); push(latin1('\nendobj\n')); };
  const PCT = String.fromCharCode(37);
  push(latin1(PCT + 'PDF-1.4\n' + PCT + '\xE2\xE3\xCF\xD3\n'));
  const n = pages.length;
  const kids = [];
  for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`);
  pages.forEach((p, i) => {
    const pageN = 3 + i * 3, contN = pageN + 1, imgN = pageN + 2;
    const ratio = p.height / p.width;
    const h = Math.min(A4.h, A4.w * ratio);
    obj(pageN, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${imgN} 0 R >> >> /Contents ${contN} 0 R >>`);
    const content = `q ${A4.w.toFixed(2)} 0 0 ${h.toFixed(2)} 0 ${(A4.h - h).toFixed(2)} cm /Im0 Do Q`;
    obj(contN, [`<< /Length ${content.length} >>\nstream\n`, content, '\nendstream']);
    obj(imgN, [`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`, p.bytes, '\nendstream']);
  });
  const total = 3 + n * 3;
  const xrefPos = pos;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  push(latin1(xref));
  push(latin1(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefPos}\n${PCT}${PCT}EOF`));
  return new Blob(chunks, { type: 'application/pdf' });
}

export async function canvasToJpegBytes(canvas, quality = 0.92) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
  return new Uint8Array(await blob.arrayBuffer());
}

// Uzun tuvali A4 dilimlerine bölüp PDF üretir
export async function canvasToPdf(canvas, pageHeightPx) {
  const W = canvas.width;
  const ph = pageHeightPx || Math.round(W * (A4.h / A4.w));
  const pages = [];
  for (let y = 0; y < canvas.height; y += ph) {
    const h = Math.min(ph, canvas.height - y);
    const c = document.createElement('canvas');
    c.width = W; c.height = ph;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, ph);
    ctx.drawImage(canvas, 0, y, W, h, 0, 0, W, h);
    pages.push({ bytes: await canvasToJpegBytes(c), width: W, height: ph });
  }
  return jpegPagesToPdf(pages);
}
