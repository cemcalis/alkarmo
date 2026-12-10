// Uygulama durumu: depo, oturum, yetenekler, yönlendirme, dosya kaydetme
import { useState, useEffect, useReducer } from 'preact/hooks';

export const app = { store: null, caps: {}, inArtifact: false, mode: 'local', user: null, session: null, rerender: null, ownerCheck: null };

export function useStoreVersion() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => app.store.subscribe(() => force()), []);
  return app.store.version;
}

export function currentHash() { return decodeURIComponent((location.hash || '').slice(1)); }
export function navigate(name) {
  const h = '#' + name;
  if (location.hash !== h) location.hash = name;
  else window.dispatchEvent(new HashChangeEvent('hashchange'));
  try { window.scrollTo(0, 0); } catch {}
}
export function useHash() {
  const [h, setH] = useState(currentHash());
  useEffect(() => {
    const f = () => setH(currentHash());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return h;
}

const SKEY = 'fts-crm-session-v1';
export function loadSession() {
  try { const s = JSON.parse(localStorage.getItem(SKEY) || 'null'); if (s) return s; } catch {}
  return app._mem || null;
}
export function saveSession(s) {
  app._mem = s;
  try { if (s) localStorage.setItem(SKEY, JSON.stringify(s)); else localStorage.removeItem(SKEY); } catch {}
}
const LKEY = 'fts-crm-lastlink';
export function rememberLink(id) { try { if (id) localStorage.setItem(LKEY, id); else localStorage.removeItem(LKEY); } catch {} }
export function lastLink() { try { return localStorage.getItem(LKEY); } catch { return null; } }

// İndirme: artifact içinde "downloads" yeteneği, yerel modda tarayıcı indirmesi
export async function saveFile(filename, blob, toast) {
  const d = app.caps.downloads;
  if (d) {
    try { await d.save({ filename, data: blob }); return true; }
    catch (e) {
      if (e && e.code === 'declined') return false;
      if (e && e.code === 'rate_limited') { toast && toast('Bir indirme onayı zaten açık; onu tamamlayıp tekrar deneyin.', 'warn'); return false; }
      toast && toast('Dosya kaydedilemedi: ' + ((e && e.message) || e), 'bad');
      return false;
    }
  }
  if (app.inArtifact) { toast && toast('Bu görünümde dosya indirme kullanılamıyor. Paneli claude.ai üzerindeki kendi sayfasında açın.', 'warn'); return false; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
export const canDownload = () => !!app.caps.downloads || !app.inArtifact;

export async function copyText(text, toast) {
  try { await navigator.clipboard.writeText(text); toast && toast('Panoya kopyalandı.'); return true; }
  catch { toast && toast('Kopyalanamadı; metni seçip elle kopyalayın.', 'warn'); return false; }
}
