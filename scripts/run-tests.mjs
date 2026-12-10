import { runAll } from '../src/tests.js';
const t0 = Date.now();
const res = await runAll((r) => {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.title}  (${r.ms} ms)`);
  for (const s of r.steps) if (!s.pass || process.argv.includes('-v')) console.log(`   ${s.pass ? '✓' : '✗'} ${s.label}\n      beklenen: ${s.expected}\n      gerçek:   ${s.actual}`);
});
console.log(`\n${res.filter(r=>r.pass).length}/${res.length} senaryo geçti, ${res.reduce((a,r)=>a+r.steps.length,0)} adım, ${Date.now()-t0} ms`);
