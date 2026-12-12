// One step: How many days?
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/', OUT = require('./paths').OUT + 'shots/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const P = [['pBelem', 'Belém Tower', 'Sight', 38.6916, -9.2160, '1 hour', 'Lisbon'], ['pJero', 'Jerónimos Monastery', 'Sight', 38.6979, -9.2068, '1-2 hours', 'Lisbon'], ['pPast', 'Pastéis de Belém', 'Food & drink', 38.6975, -9.2032, '45 minutes', 'Lisbon'],
    ['pCast', 'São Jorge Castle', 'Sight', 38.7139, -9.1335, '1-2 hours', 'Lisbon'], ['pAlf', 'Alfama walk', 'Activity', 38.7115, -9.1300, '2 hours', 'Lisbon'], ['pTOM', 'Time Out Market', 'Food & drink', 38.7069, -9.1459, '1 hour', 'Lisbon'],
    ['pPena', 'Pena Palace', 'Sight', 38.7876, -9.3906, '2-3 hours', 'Sintra'], ['pRega', 'Quinta da Regaleira', 'Sight', 38.7963, -9.3961, '2 hours', 'Sintra'], ['pRoca', 'Cabo da Roca', 'Outdoors', 38.7804, -9.4989, '1 hour', 'Sintra'],
    ['pHotel', 'Memmo Alfama', 'Stay', 38.7110, -9.1310, '', 'Lisbon']];
  P.forEach(([id, title, kind, lat, lng, duration, city], n) => be.docs.set(B + 'places/' + id, { data: { title, kind, lat, lng, duration, city, area: city, country: 'Portugal', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  const items = Object.fromEntries(P.map(([id], i) => ['i' + i, { day: '', order: i, placeId: id, time: '' }]));
  be.docs.set(B + 'trips/tL', { data: { name: 'Lisbon & Sintra', destination: 'Lisbon, Portugal', start: '', end: '', nDays: 0, packing: {}, notes: '', createdAt: Date.now(), items }, deleted: false, updated_at: now() });
  const T = () => be.docs.get(B + 'trips/tL').data;
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '#/t/tL'); await p.locator('.daysask').waitFor({ timeout: 15000 }); await p.waitForTimeout(500);
  ok(await p.locator('.dachips .chip.sugg').count() === 1, 'a suggested number is marked: ' + await p.locator('.dachips .chip.sugg').innerText());
  await p.screenshot({ path: OUT + 'days-ask.png' });
  await p.locator('[data-autodays="3"]').tap(); await p.locator('section.day[data-day="d3"]').waitFor({ timeout: 15000 }); await p.waitForTimeout(600);
  const t = T(); const by = k => Object.values(t.items).filter(it => it.day === k).sort((a, b) => a.order - b.order).map(it => it.placeId);
  console.log('   ', ['d1', 'd2', 'd3'].map(k => k + ': ' + by(k).join(',')).join(' | '));
  ok(t.nDays === 3 && ['d1', 'd2', 'd3'].every(k => by(k).length), 'three days, none empty');
  const sintra = ['pPena', 'pRega', 'pRoca'], dayOf = id => Object.values(t.items).find(it => it.placeId === id).day;
  ok(new Set(sintra.map(dayOf)).size === 1 && !['pBelem', 'pCast', 'pTOM'].some(id => dayOf(id) === dayOf('pPena')), 'Sintra gets its own day');
  ok(new Set(['pBelem', 'pJero', 'pPast'].map(dayOf)).size === 1, 'Belém’s three places share a day');
  ok(!Object.values(t.items).some(it => it.placeId === 'pHotel') && ['d1', 'd2', 'd3'].every(k => t.stays[k] === 'pHotel'), 'the one hotel becomes where you sleep each night');
  ok(await p.locator('.daysask').count() === 0, 'the question is gone once there are days');
  ok(await p.locator('[data-shortest]').count() === 0, 'no day offers a shorter order straight after');
  await p.screenshot({ path: OUT + 'days-done.png' });
  await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.locator('.daysask').waitFor();
  const u = T(); ok(u.nDays === 0 && Object.values(u.items).length === 10 && Object.values(u.items).every(it => it.day === '') && !Object.keys(u.stays || {}).length, 'Undo puts the list back, hotel included');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
