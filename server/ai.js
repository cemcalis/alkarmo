// AI destekli hızlı giriş: serbest metin Anthropic Claude API ile taslağa çevrilir. API anahtarı yalnızca sunucuda.
// AI yalnızca taslak üretir; kayıt, voucher, tahsilat veya cari hareket oluşturmaz (talep dosyası 3. bölüm).
import { buildPrompt, sanitizeAiDraft } from '../src/engine/ai.js';
import { HttpError, createLimiter } from './http.js';
import { log } from './log.js';

function extractJson(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch {}
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch {} }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}

export function createAi(cfg, { fetcher = globalThis.fetch } = {}) {
  const ready = !!cfg.ai.apiKey;
  const limiter = createLimiter({ windowMs: 3600000, max: cfg.ai.perUserPerHour });
  async function parse(user, text, store) {
    if (!ready) throw new HttpError(400, 'AI bağlantısı kurulu değil (ANTHROPIC_API_KEY tanımlı değil). Kural tabanlı çözümleyiciyi kullanın.');
    if (!limiter(user.id)) throw new HttpError(429, 'Saatlik AI kullanım sınırına ulaşıldı. Kural tabanlı çözümleyiciyi kullanın veya biraz sonra tekrar deneyin.');
    const body = String(text || '').slice(0, 8000);
    if (!body.trim()) throw new HttpError(400, 'Önce rezervasyon metnini yazın veya yapıştırın.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    let r;
    try {
      r = await fetcher(`${cfg.ai.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.ai.apiKey, 'anthropic-version': '2023-06-01' },
        // Not: yeni modellerde temperature/top_k gönderilmez (yalnızca varsayılan değerler kabul edilir)
        body: JSON.stringify({ model: cfg.ai.model, max_tokens: 4096, messages: [{ role: 'user', content: buildPrompt(body, store) }] }),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new HttpError(502, 'AI hizmetine bağlanılamadı (' + (e.name === 'AbortError' ? 'zaman aşımı' : e.message) + '). Kural tabanlı çözümleyici kullanıldı.');
    } finally { clearTimeout(timer); }
    if (!r.ok) {
      let detail = '';
      try { const j = await r.json(); detail = (j.error && j.error.message) || ''; } catch {}
      log.warn('AI isteği başarısız', { status: r.status, detail });
      throw new HttpError(502, `AI hizmeti yanıt vermedi (HTTP ${r.status}). Kural tabanlı çözümleyici kullanıldı.`);
    }
    const j = await r.json();
    if (j.stop_reason === 'refusal') throw new HttpError(422, 'AI bu metni işlemedi. Kural tabanlı çözümleyici kullanıldı.');
    // İçerik blokları türüne göre seçilir (düşünme bloğu metinden önce gelebilir)
    const out = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const obj = extractJson(out);
    if (!obj) throw new HttpError(502, 'AI yanıtı okunamadı. Kural tabanlı çözümleyici kullanıldı.');
    return sanitizeAiDraft(obj);
  }
  return { ready, parse, model: cfg.ai.model };
}
