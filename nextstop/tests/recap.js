// Trip recap test (phone)
const { chromium } = require('playwright'); const fs = require('fs'); const IMG = require('./paths').FIX; const { makeBackend, install } = require('./mock.js');
const OUT = require('./paths').OUT + 'tut/'; const BASE = 'https://lcoutras.github.io/nextstop/app/';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
(async () => { const be = makeBackend(); const BOOK = 'bk1234567890'; const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); const D1 = iso(new Date(Date.now() - 6 * 864e5)), D2 = iso(new Date(Date.now() - 5 * 864e5)), D3 = iso(new Date(Date.now() - 4 * 864e5)); const now = () => new Date().toISOString();
  const P = [['pBelem', 'Belém Tower', 'Sight', 38.6916, -9.2160, '1 hour'], ['pJero', 'Jerónimos Monastery', 'Sight', 38.6979, -9.2068, '1-2 hours'], ['pPast', 'Pastéis de Belém', 'Food & drink', 38.6975, -9.2032, '45 minutes'],
    ['pCast', 'São Jorge Castle', 'Sight', 38.7139, -9.1335, '1-2 hours'], ['pLx', 'LX Factory', 'Shopping', 38.7037, -9.1784, '1-2 hours'], ['pTOM', 'Time Out Market', 'Food & drink', 38.7069, -9.1459, '1 hour'],
    ['pPena', 'Pena Palace', 'Sight', 38.7876, -9.3906, '2-3 hours'], ['pRega', 'Quinta da Regaleira', 'Sight', 38.7963, -9.3961, '2 hours'], ['pHotel', 'Memmo Alfama', 'Stay', 38.7110, -9.1310, '']];
  P.forEach(([id, title, kind, lat, lng, duration], n) => be.docs.set(`books/${BOOK}/places/${id}`, { data: { title, kind, lat, lng, duration, city: /Pena|Rega/.test(title) ? 'Sintra' : 'Lisbon', area: /Pena|Rega/.test(title) ? 'Sintra' : 'Lisbon', country: 'Portugal', summary: title + ' is one of the highlights.', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  const it = (day, order, placeId, extra) => ({ day, order, placeId, time: '', ...extra });
  be.docs.set(`books/${BOOK}/trips/tLis`, { data: { name: 'Lisbon long weekend', destination: 'Lisbon, Portugal', start: D1, end: D3, nDays: 3, packing: {}, notes: '', createdAt: Date.now(),
    stays: { D1: 'pHotel', D2: 'pHotel', D3: 'pHotel' },
    items: { a1: it(D1, 0, 'pBelem'), a2: it(D1, 1, 'pCast'), a3: it(D1, 2, 'pJero'), a4: it(D1, 3, 'pLx'), a5: it(D1, 4, 'pPast'),
      b1: it(D2, 0, 'pPena', { time: '10:00', booked: true, conf: 'PSML-55120' }), b2: it(D2, 1, 'pRega'), c1: it(D3, 0, 'pTOM') },
    journal: { j1: { day: D1, at: Date.now() - 6 * 864e5 + 1, by: '11111111-2222-3333-4444-555555555555', text: 'Started at Belém Tower. Got there right at opening, so it was just us and the seagulls.', photos: ['jSun'], placeId: 'pBelem' },
      j2: { day: D1, at: Date.now() - 6 * 864e5 + 2, by: '11111111-2222-3333-4444-555555555555', text: 'The pastéis really are that good. Still warm, with cinnamon on top. We went back for a second round.', photos: ['jTarts'], placeId: 'pPast' },
      j3: { day: D1, at: Date.now() - 6 * 864e5 + 3, by: '11111111-2222-3333-4444-555555555555', text: 'Took the old yellow tram up the hill to the castle instead of walking. Best €3 of the trip.', photos: ['jTram'], placeId: '' }, j4: { day: D2, at: Date.now() - 5 * 864e5, by: '11111111-2222-3333-4444-555555555555', text: 'Pena Palace in full sun. The colours are even brighter than the photos.', photos: ['jPena'], placeId: 'pPena' } }, costs: { k1: { amount: 240, what: 'Hotel', by: '11111111-2222-3333-4444-555555555555' }, k2: { amount: 86.5, what: 'Dinner' } }, currency: 'EUR' }, deleted: false, updated_at: now() });
  for (const [k, f] of [['jSun', 'sunset'], ['jTarts', 'tarts'], ['jTram', 'tram'], ['jPena', 'pena']]) be.photos.set(k, 'data:image/jpeg;base64,' + fs.readFileSync(IMG + f + '.jpg').toString('base64'));
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.route(/^https:\/\/lcoutras\.github\.io\//, async r => { const u = new URL(r.request().url()); const res = await fetch('http://localhost:8765' + u.pathname);
    r.fulfill({ status: res.status, contentType: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }); });
  await install(ctx, be, {});
  const page = await ctx.newPage(); page.on('pageerror', e => console.log('pageerror', e.message));
  const shot = async (n, keepToast) => { await page.waitForTimeout(800); if (!keepToast) await page.evaluate(() => { const x = document.querySelector('#toast'); if(x){ x.style.transition = 'none'; x.classList.remove('show'); } }); await page.screenshot({ path: OUT + n + '.png' }); console.log('shot', n); };
  const top = async (sel, off = 64) => { await page.locator(sel).first().waitFor(); await page.evaluate(([s, o]) => { const el = document.querySelector(s); window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o); }, [sel, off]); };
  const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
  await page.goto(BASE + '#/t/tLis'); await page.locator('.triptop').waitFor({ timeout: 15000 }); await page.waitForTimeout(600);
  ok(await page.locator('.recapstrip').count() === 1, 'Plan tab points to the recap');
  await page.click('.recapstrip'); await page.waitForURL(/journal$/); await page.locator('.recap').waitFor();
  ok(await page.locator('.recapstrip').count() === 0, 'no pointer on the Journal tab itself');
  const st = (await page.locator('.rcstats').innerText()).replace(/\s+/g, ' '); console.log('   stats:', st);
  ok(/8 places/.test(st) && /2 towns/.test(st) && /4 photos/.test(st) && /326/.test(st) && /km/.test(st), 'stats');
  ok(await page.locator('.rcdays li').count() === 3, 'a line for each day');
  ok(/Started at Belém Tower/.test(await page.locator('.rcdays li').first().innerText()), 'day 1 has words from the journal');
  await page.waitForFunction(() => { const i = document.querySelector('.rcdays img'); return i && i.naturalWidth > 1; }, null, { timeout: 10000 });
  ok(await page.locator('#rcMap .leaflet-interactive').count() >= 8, 'route map has the places');
  ok(/The journal/.test(await page.locator('.jhead').innerText()), 'journal follows under its own heading');
  await page.evaluate(() => window.scrollTo(0, 0)); await shot('rc1-top');
  await page.locator('.rcdays').scrollIntoViewIfNeeded(); await page.evaluate(() => { const el = document.querySelector('.rcdays'); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 90); }); await shot('rc2-days');
  await page.locator('.rcdays li a').nth(1).click(); await page.waitForURL(/day=/); await page.waitForTimeout(500);
  ok(await page.evaluate(d => { const el = document.getElementById('j-' + d); const r = el.getBoundingClientRect(); return r.top < 200 && r.top > -10; }, await page.evaluate(() => location.hash.split('day=')[1])), 'a day opens its journal entries');
  await page.goto(BASE + '#/t/tLis/journal'); await page.locator('#rcShare').click(); await page.locator('#shMake').waitFor();
  ok(be.docs.get(`books/${BOOK}/trips/tLis`).data.journalShared === true, 'Share the recap turns on the journal on the link');
  await page.keyboard.press('Escape');
  // a trip still to come: no recap
  const t = be.docs.get(`books/${BOOK}/trips/tLis`); const fut = n => iso(new Date(Date.now() + n * 864e5));
  be.docs.set(`books/${BOOK}/trips/tFut`, { data: { ...t.data, name: 'Next one', start: fut(10), end: fut(12), stays: {}, items: { x1: { day: fut(10), order: 0, placeId: 'pPena', time: '' } } }, deleted: false, updated_at: new Date(Date.now() + 60000).toISOString() });
  await page.goto(BASE + '#/t/tFut/journal'); await page.locator('.subtabs').waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
  ok(await page.locator('.recap, .recapstrip').count() === 0, 'no recap before the trip ends');
  be.shares.set(BOOK + '/tLis', 'recapcode000000001');
  const o = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA, serviceWorkers: 'block' });
  await o.route(/^https:\/\/lcoutras\.github\.io\//, async r => { const u = new URL(r.request().url()); const res = await fetch('http://localhost:8765' + u.pathname);
    r.fulfill({ status: res.status, contentType: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }); });
  await install(o, be, { signedOut: true }); const op = await o.newPage(); op.on('pageerror', e => console.log('pageerror', e.message));
  await op.goto(BASE + 'trip.html?c=recapcode000000001'); await op.locator('[data-tab="journal"]').waitFor({ timeout: 15000 });
  ok(/Recap/.test(await op.locator('[data-tab="journal"]').innerText()), 'shared link: the tab says Recap & journal');
  await op.click('[data-tab="journal"]'); const rs = (await op.locator('#journalView .rcstats').innerText()).replace(/\s+/g, ' '); console.log('   shared stats:', rs);
  ok(/3 days/.test(rs) && /8 places/.test(rs) && /4 photos/.test(rs) && !/€/.test(rs), 'shared recap: days, places, photos, never spend');
  await op.waitForTimeout(800); await op.screenshot({ path: OUT + 'rc3-shared.png' });
  await b.close(); })();
