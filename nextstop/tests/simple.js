// A simpler first run: Getting started steps, the kind filters only once you type, three bottom tabs and Account,
// at most four trip tabs (the rest under More), empty days kept short, votes hidden while nobody else is in the book
const { chromium } = require('playwright'); const { makeBackend, install, UID } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const b = await chromium.launch(); const errs = [];
  const mk = async be => { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await install(ctx, be, {}); const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  const fresh = () => { const be = makeBackend(); for (const [k] of [...be.docs]) if (/\/(places|trips|imports)\//.test(k)) be.docs.delete(k); return be; };
  /* someone brand new */
  const be = fresh(), p = await mk(be);
  await p.goto(BASE); await p.locator('.startsteps').waitFor({ timeout: 15000 });
  ok((await p.locator('.startsteps li').count()) === 3 && !(await p.locator('.startsteps li.done').count()), 'three steps, none done');
  ok(await p.locator('.findkinds').isHidden(), 'no kind filters before typing');
  ok(!(await p.locator('.qlinks').count()) && (await p.locator('.qmore').getAttribute('href')) === '#/add/link', 'one link to the other ways to save');
  const nav = (await p.locator('.bottomnav > *').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
  ok(nav.join('|') === '◎ Ideas|＋ Save|✈ Trips|☺ Account' || (nav.length === 4 && !nav.some(x => /Map/.test(x))), 'bottom bar: ' + nav.join(' | '));
  await p.fill('#qUrl', 'Rome'); await p.locator('.findkinds').waitFor();
  ok(true, 'the kind filters show once you type');
  await p.locator('#geoDrop [data-geoweb]').waitFor(); ok(/Find places for “Rome”/.test(await p.locator('#geoDrop [data-geoweb]').innerText()), 'the web search says what it does');
  await p.goto(BASE + '#/add'); ok(await p.locator('.editor a[href="#/share"]').count() === 1, 'Save a place links to the Share button help');
  /* a booked trip with places */
  const be2 = fresh(), B = `books/${be2.BOOK}/`, now = () => new Date().toISOString();
  for (const [id, t] of [['pA', 'Colosseum'], ['pB', 'Roscioli']]) be2.docs.set(B + 'places/' + id, { data: { title: t, kind: 'Sight', city: 'Rome', area: 'Lazio', country: 'Italy', addedBy: UID, createdAt: Date.now() }, deleted: false, updated_at: now() });
  be2.docs.set(B + 'trips/tB', { data: { name: 'Rome in spring', destination: 'Rome, Italy', start: '2027-04-10', end: '2027-04-13', nDays: 4, items: { i1: { placeId: 'pA', day: '2027-04-10', order: 1 } }, createdAt: Date.now() }, deleted: false, updated_at: now() });
  const q = await mk(be2);
  await q.goto(BASE); await q.locator('#qUrl').waitFor({ timeout: 15000 }); await q.waitForTimeout(800);
  ok(!(await q.locator('.startsteps').count()), 'Getting started is gone once all three are done');
  await q.goto(BASE + '#/t/tB'); await q.locator('.subtabs').waitFor();
  const vis = await q.locator('.subtabs > a').allInnerTexts();
  ok(vis.join('|') === 'Plan|On the day|Costs', 'trip tabs: ' + vis.join(' | '));
  ok(await q.locator('.tabmore .popmenu').isHidden(), 'the rest wait under More');
  ok((await q.locator('.day.bare').count()) === 3 && (await q.locator('.day.bare .hint').count()) === 1, 'empty days are short, the drag hint once');
  ok((await q.locator('[data-stay]', { hasText: 'Where are you staying tonight?' }).count()) === 1, 'the hotel question asked once');
  await q.click('.tabmore .more'); await q.locator('.tabmore a', { hasText: 'Map' }).click(); await q.waitForURL(/\/map$/);
  ok(/Map/.test(await q.locator('.tabmore .more.on').innerText()), 'on Map, the button says Map');
  const top = await q.locator('.subtabs').boundingBox(), mb = await q.locator('.tabmore .more').boundingBox();
  ok(mb.y - top.y < 10, 'the four tabs fit on one line on a phone');
  await q.goto(BASE + '#/p/pA'); await q.locator('.editor, h1').first().waitFor();
  ok(!(await q.locator('#talk').count()), 'no votes or comments while only you are in the book');
  /* Who's sharing costs: a name you added survives a redraw before you tap Save */
  await q.goto(BASE + '#/t/tB/costs'); await q.locator('#whoSetup [data-who]').first().waitFor({ timeout: 15000 });
  await q.fill('#whoName', 'Sarah'); await q.click('#whoAdd button'); await q.locator('#whoSetup', { hasText: 'Sarah' }).waitFor();
  await q.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange'))); await q.locator('#whoSetup [data-who]').first().waitFor(); await q.waitForTimeout(400);
  ok(/Sarah/.test(await q.locator('#whoSetup').innerText()), 'the name is still there after a redraw');
  await q.click('#whoSave'); await q.waitForTimeout(600);
  ok(Object.values(be2.docs.get(B + 'trips/tB').data.people || {}).some(x => x.name === 'Sarah'), 'and it is saved');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
