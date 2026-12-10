import { useState } from 'preact/hooks';
import { Btn, Pill, PageHead, Notice, Card } from '../ui/kit.jsx';
import { Icon } from '../ui/icons.jsx';
import { runAll, SCENARIOS } from '../tests.js';
import { app } from '../ui/app.js';
import { runServerAcceptance } from '../client/admin-server.jsx';

export function Acceptance() {
  const [results, setResults] = useState(null);
  const [running, setRunning] = useState(false);
  const [open, setOpen] = useState({});
  const [where, setWhere] = useState(app.server ? 'server' : 'browser');
  const run = async (w = where) => {
    setWhere(w);
    setRunning(true); setResults([]); setOpen({});
    try {
      if (w === 'server') setResults(await runServerAcceptance());
      else await runAll((r, all) => setResults([...all]));
    } catch (e) { setResults([]); alertFail(e); } finally { setRunning(false); }
  };
  const alertFail = (e) => setOpen({ __err: (e && e.message) || String(e) });
  const passed = results ? results.filter((r) => r.pass).length : 0;
  const steps = results ? results.reduce((a, r) => a + r.steps.length, 0) : 0;
  const okSteps = results ? results.reduce((a, r) => a + r.steps.filter((s) => s.pass).length, 0) : 0;
  const byId = new Map((results || []).map((r) => [r.id, r]));
  return (
    <div class="stack">
      <PageHead title="Kabul testleri" sub="Talep dosyası 11. bölüm: teslimde örnek kayıtlarla görülmek istenen kontroller" actions={<div class="row">{app.server ? <Btn variant="secondary" busy={running && where === 'browser'} disabled={running} onClick={() => run('browser')}>Tarayıcıda çalıştır</Btn> : null}<Btn icon="test" busy={running && where === (app.server ? 'server' : 'browser')} disabled={running} onClick={() => run(app.server ? 'server' : 'browser')}>{running ? 'Testler çalışıyor' : results ? 'Yeniden çalıştır' : app.server ? 'Sunucuda çalıştır' : 'Tüm testleri çalıştır'}</Btn></div>} />
      <Notice>Her senaryo gerçek verilerinize dokunmadan, ayrı ve boş bir sanal depoda, panelin kullandığı aynı iş kurallarıyla çalışır{app.server ? '; sunucuda ayrı bir iş parçacığında koşar' : ''}. Beklenen sonuç dosyadaki ifadedir; gerçek sonuç sistemin ürettiği değerdir.</Notice>
      {open.__err ? <Notice tone="bad" title="Testler çalıştırılamadı">{open.__err}</Notice> : null}
      {results && !running ? (
        <div class={'notice ' + (passed === SCENARIOS.length ? 'notice-ok' : 'notice-bad')}>
          <Icon name={passed === SCENARIOS.length ? 'checkCircle' : 'alert'} />
          <div class="notice-body"><strong>{passed}/{SCENARIOS.length} senaryo geçti · {okSteps}/{steps} adım</strong><div class="small">Toplam süre {results.reduce((a, r) => a + r.ms, 0)} ms</div></div>
        </div>
      ) : null}
      <div class="stack">
        {SCENARIOS.map((sc) => {
          const r = byId.get(sc.id);
          const isOpen = open[sc.id] ?? (r && !r.pass);
          return (
            <div key={sc.id} class="test-card">
              <div class="test-head" onClick={() => r && setOpen({ ...open, [sc.id]: !isOpen })} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && r) setOpen({ ...open, [sc.id]: !isOpen }); }}>
                <span class={'svc-ico ' + (r ? (r.pass ? 'tour' : 'transfer') : '')}><Icon name={r ? (r.pass ? 'check' : 'x') : 'test'} size={16} /></span>
                <h3>{sc.title}</h3>
                {r ? <><span class="muted small">{r.steps.filter((s) => s.pass).length}/{r.steps.length} adım · {r.ms} ms</span><Pill tone={r.pass ? 'ok' : 'bad'}>{r.pass ? 'Geçti' : 'Kaldı'}</Pill></> : running ? <Pill tone="muted">Sırada</Pill> : <Pill tone="muted">Çalıştırılmadı</Pill>}
              </div>
              <p class="doc-quote">{sc.doc}</p>
              {r && isOpen ? (
                <div class="test-steps">
                  <div class="test-step small muted"><span /><span>Kontrol</span><span>Beklenen</span><span>Sistemin sonucu</span></div>
                  {r.steps.map((s, i) => (
                    <div key={i} class="test-step">
                      <span class={s.pass ? 'ok' : 'bad'}><Icon name={s.pass ? 'check' : 'x'} size={16} /></span>
                      <span>{s.label}</span>
                      <span class="muted">{s.expected}</span>
                      <span><strong>{s.actual}</strong></span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
