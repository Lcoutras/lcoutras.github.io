// Flight prices on a trip's Costs tab: the cheapest month from your city, the price for the trip's dates, booking links
// with the partner marker, "Tell me if it drops" for a month or for the dates, and hidden when the server has no key.
// The server side (ns-claude/fares.ts) is checked by fares_unit.ts with a fake Travelpayouts.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js'); const { OUT } = require('./paths');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const seed = be => { const B = `books/${be.BOOK}/`, now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const place = (id, title, city) => be.docs.set(B + 'places/' + id, { data: { title, kind: 'Sight', city, country: 'Portugal', lat: 38.7, lng: -9.1, createdAt: Date.now() }, deleted: false, updated_at: now() });
  place('pA', 'Belém Tower', 'Lisbon'); place('pB', 'Pena Palace', 'Sintra'); place('pC', 'Time Out Market', 'Lisbon');
  const budget = { cur: 'USD', people: 2, from: 'Boston', flights: 1400, night: 150, food: 100, around: 30, fun: 40, other: 100, months: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], est: true };
  be.docs.set(B + 'trips/tP', { data: { name: 'Portugal someday', destination: 'Portugal', maybe: true, nDays: 6, items: { i1: { placeId: 'pA' }, i2: { placeId: 'pB' }, i3: { placeId: 'pC' } }, packing: {}, notes: '', budget, createdAt: Date.now() }, deleted: false, updated_at: now() });
  const s = new Date(); s.setDate(s.getDate() + 70); const e = new Date(s); e.setDate(s.getDate() + 6);
  be.docs.set(B + 'trips/tD', { data: { name: 'Lisbon in spring', destination: 'Lisbon', start: iso(s), end: iso(e), nDays: 0, items: { i1: { placeId: 'pA', day: iso(s) } }, packing: {}, notes: '', budget, createdAt: Date.now() }, deleted: false, updated_at: now() });
  return B; };
(async () => { const b = await chromium.launch(); const errs = [];
  const open = async (be, w) => { const ctx = await b.newContext({ viewport: { width: w || 1100, height: 900 } }); await install(ctx, be, {}); const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };

  /* No key on the server: no card, and asking costs nothing */
  const off = makeBackend({ faresOff: true }); seed(off); const po = await open(off);
  await po.goto(BASE + '#/t/tP/costs'); await po.locator('#gocard').waitFor({ timeout: 15000 }); await po.waitForTimeout(600);
  ok(await po.locator('#farecard').count() === 0 && off.calls.includes('fares:ping'), 'without the key there’s no flight card (one free check)');

  const be = makeBackend(); const B = seed(be); const p = await open(be, 390);
  await p.goto(BASE + '#/t/tP/costs'); await p.locator('#farecard').waitFor({ timeout: 15000 });
  ok(await p.inputValue('#fareFrom') === 'Boston', 'the From box starts with the city the cost estimate used');
  await p.screenshot({ path: OUT + 'fare1-ask.png' });
  await p.fill('#fareFrom', 'Nowhere'); await p.click('#fareAsk button[type=submit]'); await p.locator('#fareErr:not([hidden])').waitFor();
  ok(/Couldn’t find an airport for “Nowhere”/.test(await p.locator('#fareErr').innerText()), 'an unknown city says so, in the card');
  await p.fill('#fareFrom', 'Tampa'); await p.click('#fareAsk button[type=submit]'); await p.locator('#fareErr a').waitFor();
  { const t = await p.locator('#fareErr').innerText(), h = await p.locator('#fareErr a').getAttribute('href');
    ok(/no saved fares from Tampa to Lisbon/.test(t) && /flights are there/.test(t) && !/bigger airport/.test(t) && /aviasales\.com\/search\/TPA.*marker=/.test(h), 'a quiet route says the fares aren’t saved (not that there are no flights) and offers a live search · ' + t); }
  await p.fill('#fareFrom', 'Boston'); await p.click('#fareAsk button[type=submit]'); await p.locator('.farebars').waitFor();
  const F = be.calls.fares;
  ok(F.to[0] === 'Portugal' && F.to.includes('Lisbon') && F.nights === 5 && F.cur === 'USD' && !F.depart, 'asks for the destination, then its main towns, 5 nights, no dates · ' + F.to.join(', '));
  const txt = await p.locator('#farecard').innerText();
  ok(/Boston \(BOS\) → Lisbon \(LIS\)/.test(txt) && /Cheapest month: April( \d{4})?, from \$455/.test(txt), 'shows the route and the cheapest month · ' + (txt.match(/Cheapest month[^\n]*/) || [''])[0]);
  ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'on a phone the months scroll inside the card, not the page');
  ok(await p.locator('.farebars li').count() === 12 && await p.locator('.farebars .lo').count() === 1, '12 months, the cheapest marked');
  const saved = be.docs.get(B + 'trips/tP').data.fares;
  ok(saved && saved.months.length === 12 && saved.from.code === 'BOS', 'the prices are kept on the trip for everyone in the book');
  const href = await p.locator('.farelo a').getAttribute('href'), rel = await p.locator('.farelo a').getAttribute('rel');
  ok(/aviasales\.com/.test(href) && /marker=/.test(href) && /sponsored/.test(rel) && /commission/.test(txt), 'booking link carries the marker, marked sponsored, with a note about commission');
  await p.screenshot({ path: OUT + 'fare2-months.png', fullPage: true });

  /* Pick a month and watch it */
  await p.locator('[data-faremonth$="-08"]').click(); await p.locator('#fareWatch', { hasText: 'August' }).waitFor();
  await p.click('#fareWatch'); await p.locator('.farewatch.on').waitFor();
  const W = be.fareWatch.get(be.BOOK + '/tP');
  ok(W && /-08$/.test(W.month) && W.first === 720 && W.o === 'BOS' && W.d === 'LIS' && W.nights === 5, 'watching August at $720 from Boston');
  ok(/Watching August/.test(await p.locator('#farecard').innerText()), 'the card says what it’s watching');
  await p.screenshot({ path: OUT + 'fare3-watch.png', fullPage: true });
  await p.click('#fareUnwatch'); await p.locator('#fareWatch').waitFor();
  ok(!be.fareWatch.has(be.BOOK + '/tP'), 'Stop ends the watch');

  /* A dated trip: the price for its dates */
  await p.goto(BASE + '#/t/tD/costs'); await p.locator('#farecard').waitFor();
  await p.click('#fareAsk button[type=submit]'); await p.locator('.faredates').waitFor();
  ok(be.calls.fares.depart && be.calls.fares.ret && be.calls.fares.nights === 6, 'asks for the trip’s dates');
  const dt = await p.locator('.faredates').innerText();
  ok(/For your dates/.test(dt) && /\$512/.test(dt) && /nonstop/.test(dt), 'shows the price for the dates · ' + dt.replace(/\s+/g, ' '));
  await p.locator('#fareWatch', { hasText: 'Tell me if it drops' }).click(); await p.locator('.farewatch.on').waitFor();
  const W2 = be.fareWatch.get(be.BOOK + '/tD'); ok(W2 && W2.depart && W2.ret && W2.first === 512 && !W2.month, 'watching the dates at $512');
  await p.screenshot({ path: OUT + 'fare4-dates.png', fullPage: true });

  /* A viewer sees the prices but can't look them up */
  const v = makeBackend({ role: 'viewer' }); for (const [k, x] of be.docs) v.docs.set(k, x); const pv = await open(v);
  await pv.goto(BASE + '#/t/tP/costs'); await pv.locator('.farebars').waitFor({ timeout: 15000 });
  ok(await pv.locator('#fareAsk').count() === 0, 'a viewer sees the prices, with no box to look them up');
  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
