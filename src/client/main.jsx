// Sunucu sürümü giriş noktası: oturum sunucuda, veriler yetkiye göre süzülmüş olarak gelir, değişiklikler canlı akar.
import { render } from 'preact';
import { useReducer, useEffect } from 'preact/hooks';
import { app, useStoreVersion, useHash, navigate, lastLink } from '../ui/app.js';
import { ModalHost, ToastHost, toast, openModal, closeAllModals } from '../ui/kit.jsx';
import { Store, MemoryBackend } from '../store.js';
import { canScreen } from '../engine/perms.js';
import { Shell, Forbidden } from '../pages/shell.jsx';
import { Page, parseRoute, GATE, DemoInfo, Boot } from '../routes.jsx';
import { api, ApiBackend } from './api.js';
import { ServerLogin, ServerSetup, TwoFactorSetup } from './auth.jsx';
import { initializeTheme } from '../ui/theme.jsx';

app.server = true;
initializeTheme();

function Root() {
  useStoreVersion();
  const hash = useHash();
  const [, force] = useReducer((x) => x + 1, 0);
  app.rerender = force;
  useEffect(() => {
    if (!app.user || (app.caps && app.caps.needs2faSetup)) return;
    let demo = null;
    try { demo = JSON.parse(sessionStorage.getItem('fts-demo') || 'null'); sessionStorage.removeItem('fts-demo'); } catch {}
    if (demo) setTimeout(() => openModal((close) => <DemoInfo close={close} demo={demo} />, { size: 'lg' }), 60);
  }, []);
  if (app.pub && app.pub.setupNeeded) return <ServerSetup />;
  if (!app.user) {
    if (hash.startsWith('p-')) return <ServerLogin key={'l' + hash} mode="link" linkId={hash.slice(2)} />;
    const ll = lastLink();
    if (hash !== 'yonetici' && ll) return <ServerLogin key={'l' + ll} mode="link" linkId={ll} />;
    return <ServerLogin key="admin" mode="admin" />;
  }
  if (app.caps && app.caps.needs2faSetup) return <TwoFactorSetup required />;
  if (hash.startsWith('p-') || hash === 'yonetici') { setTimeout(() => navigate('panel'), 0); return null; }
  const user = app.store.get('users', app.user.id) || app.user;
  app.user = user;
  const [name, id] = parseRoute(hash);
  const gate = GATE[name] || name;
  const allowed = name === 'rez-duzenle' ? (canScreen(user, 'yeni-rezervasyon') || (user.perms && user.perms['res.edit']) || user.role === 'admin') : canScreen(user, gate);
  return <Shell route={name}>{allowed ? <Page name={name} id={id} /> : <Forbidden />}</Shell>;
}

function App() { return (<><Root /><ModalHost /><ToastHost /></>); }

async function start() {
  const el = document.getElementById('app');
  render(<Boot text="Panel açılıyor…" />, el);
  app.inArtifact = false;
  app.caps = {};
  app.onAuthLost = (msg) => {
    closeAllModals();
    toast(msg || 'Oturumunuz sona erdi. Yeniden giriş yapın.', 'warn', 6000);
    setTimeout(() => { location.hash = app.user && app.user.role !== 'admin' && lastLink() ? 'p-' + lastLink() : 'yonetici'; location.reload(); }, 1800);
  };
  app.on2faRequired = () => { if (app.caps) app.caps.needs2faSetup = true; app.rerender && app.rerender(); };
  try { app.pub = await api.get('/api/public'); }
  catch (e) { render(<div class="loading-screen"><strong>Sunucuya ulaşılamadı</strong><span>{e.message}</span></div>, el); return; }
  let me = null;
  if (app.pub.localQuickAccess && !location.hash.startsWith('#p-')) {
    try { me = await api.get('/api/me', { notifyUnauthorized: false }); } catch {}
    if (!me) try { await api.post('/api/local/enter'); } catch {}
  }
  if (!app.pub.setupNeeded) { try { me = await api.get('/api/me', { notifyUnauthorized: false }); } catch (e) { if (e.status !== 401) { render(<div class="loading-screen"><strong>Oturum kontrol edilemedi</strong><span>{e.message}</span></div>, el); return; } } }
  if (me) { app.user = me.user; app.caps = me.caps || {}; }
  let store;
  if (me && !app.caps.needs2faSetup) {
    const backend = new ApiBackend();
    store = new Store(backend);
    backend.store = store;
    app.store = store;
    render(<Boot text="Veriler yükleniyor…" />, el);
    try { await store.init(); }
    catch (e) {
      if (e.status === 401) { app.user = null; store = new Store(new MemoryBackend()); await store.init(); app.store = store; }
      else { render(<div class="loading-screen"><strong>Veriler yüklenemedi</strong><span>{e.message}</span></div>, el); return; }
    }
  } else {
    store = new Store(new MemoryBackend());
    await store.init();
    app.store = store;
  }
  app.mode = 'server';
  render(<App />, el);
}
start();
