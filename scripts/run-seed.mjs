import { Store, MemoryBackend } from '../src/store.js';
import * as ops from '../src/engine/ops.js';
import { loadDemo } from '../src/seed.js';
import { resFinance, linesFor, balancesOf, accountBalance, fxDiffs } from '../src/engine/finance.js';
import { fmtMoney, PAY_STATUS } from '../src/util.js';
const store = new Store(new MemoryBackend()); await store.init();
const admin = await ops.setupAdmin(store, { username: 'yonetici', password: 'Yonetici2026', fullName: 'Cem', whatsapp: '+90 530 000 00 01' });
const t0 = Date.now();
await loadDemo(store, admin, { onStep: (s) => process.stdout.write(s + ' · ') });
console.log('\n', Date.now() - t0, 'ms');
const cols = ['users','agencies','customers','suppliers','tours','tariffs','reservations','documents','ledger','payments','notifications','audit','fxRates'];
console.log(cols.map(c => `${c}:${store.count(c)}`).join('  '));
for (const r of store.all('reservations').sort((a,b)=>a.no<b.no?-1:1)) {
  const f = resFinance(store, r);
  console.log(r.no, r.channel, r.draft?'TASLAK':'', r.currency, 'satış', f.sale, 'kâr', f.profit, 'tahsil', f.collected, '/', f.due, PAY_STATUS[f.payStatus], 'flags', JSON.stringify(r.flags), r.services.map(s=>s.type+':'+s.status+(s.overridden?'(fiyat değişti)':'')).join(','));
}
for (const a of store.all('agencies')) console.log('Acente', a.title, JSON.stringify(balancesOf(linesFor(store,'agency',a.id))));
for (const s of store.all('suppliers')) { const b = balancesOf(linesFor(store,'supplier',s.id)); if (Object.keys(b).length) console.log('Tedarikçi', s.title, JSON.stringify(b)); }
for (const a of store.all('accounts')) console.log('Hesap', a.name, accountBalance(store, a.id));
console.log('Kur farkı', fxDiffs(store).map(x=>x.resNo+':'+x.diff).join(', '));
const due = store.filter('notifications', n => n.status==='planned' && n.dueAt <= new Date().toISOString());
console.log('Gönderilecek bildirim', due.length, '· planlı toplam', store.filter('notifications', n=>n.status==='planned').length, '· sistem', store.filter('notifications', n=>n.kind==='system').map(n=>n.title).join(' | '));
console.log('Belgeler', store.all('documents').map(d=>d.no+':'+d.kind+(d.vtype?'/'+d.vtype:'')+':'+d.status).join(', '));
