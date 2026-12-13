// Saving from a link straight into a trip: on the places-found screen you pick a trip under "Add to" (none is chosen for
// you), places already in your ideas go in as they are (no copies), and you land on the trip.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
const seed = (be, trips) => { const B = `books/${be.BOOK}/`, now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips|imports)\//.test(k)) be.docs.delete(k);
  be.docs.set(B + 'places/pR', { data: { title: 'Roscioli', kind: 'Food & drink', city: 'Rome', area: 'Lazio', country: 'Italy', lat: 41.89, lng: 12.47, createdAt: Date.now() }, deleted: false, updated_at: now() });
  for (const [id, t] of Object.entries(trips)) be.docs.set(B + 'trips/' + id, { data: { start: '', end: '', nDays: 0, items: {}, packing: {}, notes: '', maybe: true, createdAt: Date.now(), ...t }, deleted: false, updated_at: now() });
  return B; };
const live = (be, B, kind) => [...be.docs].filter(([k, d]) => k.startsWith(B + kind + '/') && !d.deleted);
(async () => { const b = await chromium.launch(); const errs = [];
  const open = async be => { const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); await install(ctx, be, {}); const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  const find = async p => { await p.goto(BASE + '#/add/link'); await p.locator('#lGo:enabled').waitFor({ timeout: 15000 }); await p.fill('#lUrl', 'https://maps.app.goo.gl/romefood'); await p.click('#lGo'); await p.locator('#saveSel').waitFor({ timeout: 20000 }); };

  /* 1. A Rome trip exists and one place is already saved: nothing is chosen for you; pick the trip and everything is ticked */
  let be = makeBackend(); let B = seed(be, { tR: { name: 'Rome, Italy', destination: 'Rome, Italy' }, tL: { name: 'Lisbon', destination: 'Lisbon' } }); let p = await open(be);
  await find(p);
  ok(await p.inputValue('#toTrip') === '' && await p.locator('#saveSel').innerText() === 'Save 2 places', 'no trip is chosen for you, even one that matches');
  ok((await p.locator('#toTrip option').allInnerTexts()).join('|') === 'Just my ideas|Lisbon (planning)|Rome, Italy (planning)', 'your trips to pick from (no second Rome, Italy plan offered) · ' + (await p.locator('#toTrip option').allInnerTexts()).join('|'));
  await p.selectOption('#toTrip', 'tR');
  ok(await p.locator('[data-pick]:checked').count() === 3, 'places already in your ideas are ticked too');
  ok(await p.locator('#saveSel').innerText() === 'Add 3 places to Rome, Italy', 'the button says where they go · ' + await p.locator('#saveSel').innerText());
  ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'fits a phone');
  await p.click('#saveSel'); await p.waitForURL(/#\/t\/tR/, { timeout: 15000 });
  let items = Object.values(be.docs.get(B + 'trips/tR').data.items || {}), places = live(be, B, 'places');
  ok(items.length === 3 && items.some(it => it.placeId === 'pR'), 'all three are in the trip, the saved Roscioli as it was');
  ok(places.length === 3 && places.filter(([, d]) => d.data.title === 'Roscioli').length === 1, 'no copy of Roscioli was made');
  ok(Object.keys(be.docs.get(B + 'trips/tL').data.items || {}).length === 0, 'the other trip is untouched');

  /* 2. The same link again: what's already in the trip isn't added twice */
  await find(p); ok(await p.inputValue('#toTrip') === '', 'not chosen again by itself'); await p.selectOption('#toTrip', 'tR');
  await p.screenshot({ path: require('./paths').OUT + 'totrip.png' }); await p.click('#saveSel'); await p.locator('#toast', { hasText: 'already in Rome' }).waitFor({ timeout: 10000 });
  items = Object.values(be.docs.get(B + 'trips/tR').data.items || {}); ok(items.length === 3, 'nothing added twice · ' + await p.locator('#toast').innerText());

  /* 3. A new plan can be made from here */
  be = makeBackend(); B = seed(be, { tA: { name: 'Italy in May', destination: 'Italy' }, tB: { name: 'Italy with mum', destination: 'Italy' } }); p = await open(be);
  await find(p);
  ok(await p.inputValue('#toTrip') === '' && await p.locator('#saveSel').innerText() === 'Save 2 places', 'none chosen, the saved place unticked, as before');
  await p.selectOption('#toTrip', '_new');
  ok(await p.locator('#saveSel').innerText() === 'Add 3 places to Rome, Italy', 'a new plan named after the places, with the saved one ticked · ' + await p.locator('#saveSel').innerText());
  await p.click('#saveSel'); await p.waitForURL(/#\/t\//, { timeout: 15000 });
  const nt = live(be, B, 'trips').find(([, d]) => d.data.name === 'Rome, Italy');
  ok(nt && nt[1].data.maybe && Object.keys(nt[1].data.items).length === 3, 'the new plan is in Planning with the three places');

  /* 4. Just my ideas: the old way */
  be = makeBackend(); B = seed(be, { tR: { name: 'Rome, Italy', destination: 'Rome, Italy' } }); p = await open(be);
  await find(p); await p.selectOption('#toTrip', 'tR'); await p.selectOption('#toTrip', '');
  ok(await p.locator('#saveSel').innerText() === 'Save 2 places', 'switching to Just my ideas unticks the place you already have (no copies)');
  await p.click('#saveSel'); await p.waitForURL(/#\/$/, { timeout: 15000 });
  ok(Object.keys(be.docs.get(B + 'trips/tR').data.items || {}).length === 0 && live(be, B, 'places').filter(([, d]) => d.data.title === 'Roscioli').length === 1, 'the trip is left alone, and still one Roscioli');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
