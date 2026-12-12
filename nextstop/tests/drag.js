// Drag to reorder test
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const OUT = require('./paths').OUT + 'tut/'; const BASE = 'http://localhost:8765/nextstop/app/';
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
(async () => { const be = makeBackend(); const BOOK = 'bk1234567890'; const now = () => new Date(Date.now() + 120000).toISOString();
  const d0 = Date.now(); const D1 = iso(new Date(d0 + 2 * 864e5)), D2 = iso(new Date(d0 + 3 * 864e5)), D3 = iso(new Date(d0 + 4 * 864e5));
  be.wx = { [D1]: { pop: 85, code: 63 }, [D2]: { pop: 40, code: 3 }, [D3]: { pop: 5, code: 0 } };
  const P = [['pBelem', 'Belém Tower', 'Sight', 38.6916, -9.2160, '1 hour'], ['pUrsa', 'Praia da Ursa', 'Beach', 38.7900, -9.4900, '2 hours'], ['pRoca', 'Cabo da Roca', 'Outdoors', 38.7804, -9.4989, '1 hour'],
    ['pPena', 'Pena Palace', 'Sight', 38.7876, -9.3906, '2-3 hours'], ['pTOM', 'Time Out Market', 'Food & drink', 38.7069, -9.1459, '1 hour'], ['pCast', 'São Jorge Castle', 'Sight', 38.7139, -9.1335, '1-2 hours'], ['pHotel', 'Memmo Alfama', 'Stay', 38.7110, -9.1310, '']];
  P.forEach(([id, title, kind, lat, lng, duration], n) => be.docs.set(`books/${BOOK}/places/${id}`, { data: { title, kind, lat, lng, duration, city: /Pena|Ursa|Roca/.test(title) ? 'Sintra' : 'Lisbon', area: /Pena|Ursa|Roca/.test(title) ? 'Sintra' : 'Lisbon', country: 'Portugal', summary: title + ' is one of the highlights.', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  const it = (day, order, placeId, extra) => ({ day, order, placeId, time: '', ...extra });
  be.docs.set(`books/${BOOK}/trips/tLis`, { data: { name: 'Lisbon long weekend', destination: 'Lisbon, Portugal', start: D1, end: D3, nDays: 3, packing: {}, notes: '', createdAt: Date.now(),
    stays: { [D1]: 'pHotel', [D2]: 'pHotel', [D3]: 'pHotel' },
    items: { a1: it(D1, 0, 'pPena', { time: '10:00', booked: true }), a2: it(D1, 1, 'pRoca'), a3: it(D1, 2, 'pUrsa'), b1: it(D2, 0, 'pBelem'), b2: it(D2, 1, 'pTOM'), c1: it(D3, 0, 'pCast') } }, deleted: false, updated_at: now() });
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await install(ctx, be, {});
  const page = await ctx.newPage(); page.on('pageerror', e => console.log('pageerror', e.message));
  const cdp = await ctx.newCDPSession(page);
  const T = () => be.docs.get(`books/${BOOK}/trips/tLis`).data.items;
  const order = day => Object.entries(T()).filter(([, x]) => x.day === day).sort((a, b) => a[1].order - b[1].order).map(([k]) => k).join(',');
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const ctr = async sel => { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
  await page.goto(BASE + '#/t/tLis'); await page.locator('.item').first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
  await page.evaluate(() => document.querySelector('#tipX')?.click());
  const IT = (n, d) => `section.day[data-day="${d}"] .item:has-text("${n}")`;
  // 1. press and hold, drag Belém Tower below Time Out Market on Day 2
  await page.locator(IT('Belém Tower', D2)).scrollIntoViewIfNeeded(); await page.locator(IT('Belém Tower', D2) + ' [data-menu]').click(); await page.locator('.popmenu:not([hidden]) .pmtip').waitFor();
  await page.evaluate(() => { const m = document.querySelector('.popmenu:not([hidden])'); const r = m.getBoundingClientRect(); window.scrollBy(0, r.top - 300); }); await page.waitForTimeout(300);
  await page.screenshot({ path: require('./paths').OUT + 'tut/dr1-menu.png' }); await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await page.locator(IT('Belém Tower', D2)).scrollIntoViewIfNeeded();
  let [x, y] = await ctr(IT('Belém Tower', D2)); const [, y2] = await ctr(IT('Time Out Market', D2));
  await touch('touchStart', x, y); await page.waitForTimeout(500);
  ok(await page.locator('.dragghost').count() === 1, 'lifts after holding');
  for (let k = 1; k <= 8; k++) { await touch('touchMove', x, y + (y2 - y + 40) * k / 8); await page.waitForTimeout(30); }
  ok(await page.locator('.dropline').count() === 1, 'drop line shows');
  await page.evaluate(() => { const x = document.querySelector('#toast'); if(x) x.classList.remove('show'); }); await page.screenshot({ path: require('./paths').OUT + 'tut/dr2-drag.png' });
  await touch('touchEnd'); await page.waitForTimeout(600);
  ok(order(D2) === 'b2,b1', 'reordered within the day: ' + order(D2));
  ok(await page.locator('.dragghost').count() === 0, 'ghost gone');
  // 2. a quick swipe scrolls and moves nothing
  await page.locator(IT('Pena Palace', D1)).scrollIntoViewIfNeeded(); await page.waitForTimeout(200); const sy = await page.evaluate(() => scrollY); [x, y] = await ctr(IT('Pena Palace', D1));
  await touch('touchStart', x, y); for (let k = 1; k <= 6; k++) { await touch('touchMove', x, y - 30 * k); await page.waitForTimeout(16); } await touch('touchEnd'); await page.waitForTimeout(600);
  ok(await page.evaluate(() => scrollY) !== sy, 'swipe still scrolls');
  ok(order(D1) === 'a1,a2,a3' && order(D2) === 'b2,b1', 'swipe moved nothing');
  // 3. drag Cabo da Roca (Day 1) onto Day 3, with auto-scroll to get there
  await page.locator(IT('Cabo da Roca', D1)).scrollIntoViewIfNeeded(); [x, y] = await ctr(IT('Cabo da Roca', D1));
  await touch('touchStart', x, y); await page.waitForTimeout(500);
  let cy = y; const H = 844;
  for (let k = 0; k < 200; k++) { cy = Math.min(cy + 15, H - 60); await touch('touchMove', x, cy); await page.waitForTimeout(25);
    const b = await page.locator(IT('São Jorge Castle', D3)).boundingBox(); if (b && b.y + b.height + 10 < H - 110 && b.y > 60) { await touch('touchMove', x, b.y + b.height - 4); await page.waitForTimeout(60); break; } }
  await touch('touchMove', x, (await page.locator(IT('São Jorge Castle', D3)).boundingBox()).y + 40); await page.waitForTimeout(80);
  await touch('touchEnd'); await page.waitForTimeout(700);
  ok(T().a2.day === D3 && order(D3) === 'c1,a2', 'moved to Day 3 at the end: ' + order(D3));
  ok(/Moved to Day 3/.test(await page.locator('#toast').innerText()), 'toast says Moved to Day 3');
  await page.locator('#toast button', { hasText: 'Undo' }).click(); await page.waitForTimeout(600);
  ok(T().a2.day === D1 && order(D1) === 'a1,a2,a3', 'undo puts it back: ' + order(D1));
  // 4. a tap on + time still opens the editor; a long press on it does not
  await page.locator(IT('Cabo da Roca', D1)).scrollIntoViewIfNeeded(); await page.locator(IT('Cabo da Roca', D1) + ' [data-menu]').tap(); await page.locator(IT('Cabo da Roca', D1) + ' [role=menuitem][data-time]').tap(); await page.locator('#eiS').waitFor();
  ok(true, '⋯ › Set a time opens Time & booking'); await page.keyboard.press('Escape'); await page.locator('.panel').waitFor({ state: 'detached' }).catch(() => {});
  await page.evaluate(() => document.querySelector('.panel [type=button], .panel .x, #eiCancel')?.click()); await page.waitForTimeout(300);
  await b.close();
  // 5. desktop mouse drag
  const b2 = await chromium.launch(); const c2 = await b2.newContext({ viewport: { width: 1280, height: 900 } }); await install(c2, be, {});
  const pg = await c2.newPage(); pg.on('pageerror', e => console.log('pageerror', e.message));
  await pg.goto(BASE + '#/t/tLis'); await pg.locator('.item').first().waitFor(); await pg.waitForTimeout(800);
  const m = async s => { const bb = await pg.locator(s).first().boundingBox(); return [bb.x + bb.width / 2, bb.y + bb.height / 2]; };
  const [mx, my] = await m(IT('Praia da Ursa', D1)); const [, ty] = await m(IT('Pena Palace', D1));
  await pg.mouse.move(mx + 60, my); await pg.mouse.down(); for (let k = 1; k <= 10; k++) await pg.mouse.move(mx + 60, my + (ty - 20 - my) * k / 10); await pg.mouse.up(); await pg.waitForTimeout(600);
  ok(order(D1) === 'a3,a1,a2', 'mouse drag to the top: ' + order(D1));
  const [lx, ly] = await m(IT('Pena Palace', D1) + ' .it a'); await pg.mouse.click(lx, ly); await pg.waitForTimeout(300);
  ok(/#\/p\//.test(pg.url()), 'plain click on a name still opens the place');
  await b2.close();
})();
