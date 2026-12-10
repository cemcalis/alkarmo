// Kabul senaryoları iş parçacığı: kendi saati ve boş bellek deposuyla çalışır.
import { parentPort } from 'node:worker_threads';
import { runAll } from '../src/tests.js';
try {
  const results = await runAll(() => {});
  parentPort.postMessage({ results: results.map((r) => ({ id: r.id, title: r.title, doc: r.doc, pass: r.pass, ms: r.ms, steps: r.steps })) });
} catch (e) {
  parentPort.postMessage({ error: e && e.message ? e.message : String(e) });
}
