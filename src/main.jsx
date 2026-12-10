import { render } from 'preact';
import { useReducer, useEffect } from 'preact/hooks';
import { app, useStoreVersion, useHash, navigate, loadSession, saveSession, rememberLink, lastLink, copyText } from './ui/app.js';
import { ModalHost, ToastHost, toast, openModal, ModalFrame, Btn, Notice, KV, closeAllModals } from './ui/kit.jsx';
import { Store, DbBackend, LocalBackend } from './store.js';
import { canScreen } from './engine/perms.js';
import { LoginPage, SetupPage } from './pages/login.jsx';
import { Shell, Forbidden } from './pages/shell.jsx';
import { Page, parseRoute, GATE, DemoInfo, Boot } from './routes.jsx';

globalThis.__FTS_PANEL_URL__ = typeof __PANEL_URL__ !== 'undefined' ? __PANEL_URL__ : '';
const SESSION_MS = 12 * 3600 * 1000;

function sessionUser() {
  const s = loadSession();
  if (!s) return null;
  const u = app.store.get('users', s.userId);
  if (!u || u.active === false) return null;
  if (s.via === 'link' && (u.linkActive === false || u.linkId !== s.linkId)) return null;
  if (s.via === 'admin' && u.role !== 'admin') return null;
  if (Date.now() - (s.at || 0) > SESSION_MS) return null;
  return u;
}

function Root() {
  useStoreVersion();
  const hash = useHash();
  const [, force] = useReducer((x) => x + 1, 0);
  app.rerender = force;
  const store = app.store;
  useEffect(() => { const s = loadSession(); if (s && app.user) saveSession({ ...s, at: Date.now() }); }, [hash]);
  const onLogin = (user, mode, linkId) => {
    saveSession({ userId: user.id, via: mode, linkId: mode === 'link' ? linkId : null, at: Date.now() });
    rememberLink(mode === 'link' ? linkId : null);
    app.user = user;
    closeAllModals();
    navigate('panel');
    force();
  };
  if (store.count('users') === 0) {
    return <SetupPage onDone={(admin, demo) => { onLogin(admin, 'admin'); if (demo) setTimeout(() => openModal((close) => <DemoInfo close={close} demo={demo} />, { size: 'lg' }), 50); }} />;
  }
  const user = sessionUser();
  app.user = user;
  if (hash.startsWith('p-')) {
    const linkId = hash.slice(2);
    const s = loadSession();
    if (user && s && s.via === 'link' && s.linkId === linkId) { setTimeout(() => navigate('panel'), 0); return null; }
    return <LoginPage key={'l' + linkId} mode="link" linkId={linkId} onLogin={onLogin} />;
  }
  if (!user) {
    if (loadSession()) saveSession(null);
    const ll = lastLink();
    if (hash !== 'yonetici' && ll && store.find('users', (x) => x.linkId === ll)) return <LoginPage key={'l' + ll} mode="link" linkId={ll} onLogin={onLogin} />;
    return <LoginPage key="admin" mode="admin" onLogin={onLogin} />;
  }
  if (hash === 'yonetici') { setTimeout(() => navigate('panel'), 0); }
  const [name, id] = parseRoute(hash === 'yonetici' ? 'panel' : hash);
  const gate = GATE[name] || name;
  const allowed = name === 'rez-duzenle' ? (canScreen(user, 'yeni-rezervasyon') || user.perms['res.edit'] || user.role === 'admin') : canScreen(user, gate);
  return (
    <Shell route={name}>
      {allowed ? <Page name={name} id={id} /> : <Forbidden />}
    </Shell>
  );
}

function App() {
  return (<><Root /><ModalHost /><ToastHost /></>);
}

async function start() {
  const el = document.getElementById('app');
  render(<Boot text="Panel açılıyor…" />, el);
  app.inArtifact = !!(window.claude && typeof window.claude.use === 'function');
  let db = null;
  if (app.inArtifact) {
    render(<Boot text="Veritabanına bağlanılıyor…" />, el);
    const use = (n) => Promise.resolve().then(() => window.claude.use(n)).catch(() => null);
    const [dbc, userc, samplec, downloadsc, assetsc] = await Promise.all(['db', 'user', 'sample', 'downloads', 'assets'].map(use));
    app.caps = { db: dbc, user: userc, sample: samplec, downloads: downloadsc, assets: assetsc };
    db = dbc;
    if (userc && typeof userc.isOwner === 'function') app.ownerCheck = Promise.resolve().then(() => userc.isOwner()).catch(() => false);
    if (dbc && userc && typeof userc.can === 'function') {
      app.canWrite = await Promise.race([Promise.resolve().then(() => userc.can('data.write')).catch(() => null), new Promise((r) => setTimeout(() => r(null), 3000))]);
    }
  }
  const store = new Store(db ? new DbBackend(db) : new LocalBackend());
  store.onError((e) => {
    if (e && e.code === 'revoked') toast('Veritabanı erişimi sona erdi; sayfayı yenileyin.', 'bad', 9000);
    else if (e && e.code === 'quota_exceeded') toast('Veritabanı kapasitesi doldu; yeni kayıt oluşturulamıyor. Ayarlar → Yedekleme bölümünden yedek alın. (' + (e.message || '') + ')', 'bad', 10000);
    else if (e && e.code === 'invalid_argument' && app.canWrite === false) toast('Bu sayfada yalnızca görüntüleme yetkiniz var; kayıt yapılamadı.', 'bad', 8000);
    else if (e && e.code) toast(`Kayıt sunucuya yazılamadı (${e.code}). ${e.message || ''}`, 'bad', 8000);
  });
  app.store = store;
  app.mode = store.kind;
  try { await store.init(); }
  catch (e) { render(<div class="loading-screen"><strong>Veriler yüklenemedi</strong><span>{String(e && e.message || e)}</span></div>, el); return; }
  render(<App />, el);
}
start();
