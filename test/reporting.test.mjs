import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate } from '../src/engine/reporting.js';
const row = { r: { id: 'r1' }, currency: 'USD', sale: 100, costInCur: 60, saleTRY: 4200, costTRY: 2520, pax: 1, rooms: 0, roomNights: 0 };
test('tam kur ve maliyetle kâr doğru hesaplanır', () => {
  assert.equal(aggregate([row], () => 'all')[0].profitTRY, 1680);
});
test('maliyet veya maliyet kuru yoksa satışın tamamı kâr sayılmaz', () => {
  const group = aggregate([{ ...row, costInCur: null, costTRY: null }], () => 'all')[0];
  assert.equal(group.profitTRY, null);
  assert.equal(group.costTRY, null);
  assert.equal(group.saleTRY, 4200);
});
test('karma grupta tek eksik satış kuru toplamı ve kârı eksik gösterir', () => {
  const group = aggregate([row, { ...row, r: { id: 'r2' }, saleTRY: null }], () => 'all')[0];
  assert.equal(group.saleTRY, null);
  assert.equal(group.profitTRY, null);
  assert.equal(group.resCount, 2);
});
