import { round2 } from '../util.js';

export function aggregate(rows, keyFn, tl) {
  const m = new Map();
  for (const x of rows) {
    const k = keyFn(x);
    const g = m.get(k) || { key: k, res: new Set(), svc: 0, pax: 0, rooms: 0, roomNights: 0, sale: {}, cost: {}, profit: {}, saleTRY: 0, costTRY: 0, missingFx: false, missingCost: false };
    g.res.add(x.r.id); g.svc++; g.pax += x.pax; g.rooms += x.rooms; g.roomNights += x.roomNights;
    g.sale[x.currency] = round2((g.sale[x.currency] || 0) + x.sale);
    if (x.costInCur != null) { g.cost[x.currency] = round2((g.cost[x.currency] || 0) + x.costInCur); g.profit[x.currency] = round2((g.profit[x.currency] || 0) + x.sale - x.costInCur); }
    if (x.saleTRY != null) g.saleTRY = round2(g.saleTRY + x.saleTRY); else g.missingFx = true;
    if (x.costTRY != null) g.costTRY = round2(g.costTRY + x.costTRY); else g.missingCost = true;
    m.set(k, g);
  }
  return [...m.values()].map((g) => ({ ...g, resCount: g.res.size, saleTRY: g.missingFx ? null : g.saleTRY, costTRY: g.missingCost ? null : g.costTRY, profitTRY: g.missingFx || g.missingCost ? null : round2(g.saleTRY - g.costTRY) })).sort((a, b) => b.saleTRY - a.saleTRY);
}

