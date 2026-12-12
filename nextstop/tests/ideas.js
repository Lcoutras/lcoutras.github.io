// Public trip ideas: publish a trip from its Share dialog under its own title, find it on the Trip ideas page,
// open it signed out (days as Day 1, Day 2…, never the dates, notes, journal or bookings), use it as a template,
// and take it down. A private trip link opened on the public page is refused.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js'); const { OUT } = require('./paths');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const place = (id, title, kind) => (be.photos.set('ph' + id, 'data:image/jpeg;base64,' + require('./fixtures/photos.json')[0]), be.docs.set(B + 'places/' + id, { data: { title, kind: kind || 'Sight', photoId: 'ph' + id, city: 'Positano', area: 'Amalfi Coast', country: 'Italy', lat: 40.63, lng: 14.48 + Math.random() / 50, createdAt: Date.now() }, deleted: false, updated_at: now() }));
  place('pA', 'Path of the Gods', 'Outdoors'); place('pB', 'Spiaggia Grande', 'Beach'); place('pC', 'Villa Rufolo'); place('pH', 'Hotel Marincanto', 'Stay');
  be.docs.set(B + 'trips/tA', { data: { name: 'Luke and Mary honeymoon', destination: 'Amalfi Coast', start: '2027-05-01', end: '2027-05-03', nDays: 0,
    notes: 'Ferry confirmation ABC123', items: { i1: { day: '2027-05-01', order: 1, placeId: 'pA', time: '09:00' }, i2: { day: '2027-05-02', order: 1, placeId: 'pB' }, i3: { day: '2027-05-03', order: 1, placeId: 'pC', booked: true, conf: 'XYZ789' } },
    stays: { '2027-05-01': 'pH', '2027-05-02': 'pH' }, journal: { j1: { day: '2027-05-01', text: 'Our secret diary', at: Date.now() } }, journalShared: true, packing: {}, createdAt: Date.now() }, deleted: false, updated_at: now() });
  be.docs.set(B + 'trips/tS', { data: { name: 'Tiny', destination: 'Rome', items: { i1: { day: 'd1', placeId: 'pA' } }, nDays: 1, packing: {}, createdAt: Date.now() }, deleted: false, updated_at: now() });
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  const openShare = async id => { await p.goto(BASE + '#/t/' + id); const el = p.locator('[data-sharetrip]').first(); await el.waitFor({ state: 'attached', timeout: 15000 });
    if (!(await el.isVisible())) await p.locator('.triptop [data-menu]').click(); await el.click(); await p.locator('#shPub h4').waitFor(); };

  /* A trip with fewer than 3 places can't be published */
  await openShare('tS');
  ok(/at least 3 places/.test(await p.locator('#shPub').innerText()) && await p.locator('#pubGo').count() === 0, 'a trip with 1 place says to plan at least 3 first');
  await p.click('.panel [data-n]');

  /* Publish under a public title */
  await openShare('tA');
  ok(await p.locator('#pubTitle').inputValue() === '3 days in Amalfi Coast', 'the title starts as “3 days in Amalfi Coast”, not the private trip name');
  ok(/never shows your dates, trip notes, journal/.test(await p.locator('#shPub').innerText()), 'it says what never shows');
  await p.screenshot({ path: OUT + 'idea1-publish.png' });
  await p.fill('#pubTitle', 'Three slow days on the Amalfi Coast'); await p.click('#pubGo'); await p.locator('#pubUrl').waitFor();
  const url = await p.locator('#pubUrl').inputValue();
  ok(/\/app\/idea\.html\?c=pubcode/.test(url) && be.calls.includes('publish:Three slow days on the Amalfi Coast'), 'published, with its own idea.html link');
  ok(await p.locator('#shUrl').count() === 0 || (await p.locator('#shUrl').inputValue()) !== url, 'the private link is separate from the public one');
  await p.screenshot({ path: OUT + 'idea2-published.png' });
  await p.click('.panel [data-n]');

  /* Signed out: the Trip ideas page and the trip idea */
  const o = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await install(o, be, { signedOut: true });
  const op = await o.newPage(); op.on('pageerror', e => errs.push('signed out: ' + e.message));
  await op.goto(BASE + 'explore.html'); await op.locator('.ideacard').first().waitFor({ timeout: 15000 });
  const cardTxt = await op.locator('.ideacard').first().innerText();
  ok(/Three slow days/.test(cardTxt) && /3 days/.test(cardTxt) && /3 places/.test(cardTxt), 'the Trip ideas page lists it · ' + cardTxt.replace(/\s+/g, ' '));
  await op.locator('.ideacard img:not([hidden])').first().waitFor({ timeout: 10000 }); ok(true, 'the card shows its cover photo');
  await op.screenshot({ path: OUT + 'idea3-gallery.png', fullPage: true });
  await op.fill('#ideaQ', 'kyoto'); await op.click('#ideaForm button'); await op.getByText('No trip ideas for “kyoto” yet').waitFor();
  await op.fill('#ideaQ', 'positano'); await op.click('#ideaForm button'); await op.locator('.ideacard').first().waitFor();
  ok(true, 'search: nothing for Kyoto, found by its town for Positano');
  await op.locator('.ideacard').first().click(); await op.locator('h1', { hasText: 'Three slow days' }).waitFor();
  const txt = await op.locator('body').innerText(), html = await op.content();
  ok(/Day 1/.test(txt) && /Day 3/.test(txt) && /Path of the Gods/.test(txt) && /Hotel Marincanto/.test(txt), 'shows the days, places and hotel');
  const leaks = ['honeymoon', 'Luke', 'ABC123', 'XYZ789', 'secret diary', '2027', 'May 1', 'Sat'].filter(x => html.includes(x));
  ok(!leaks.length, 'no private name, dates, notes, bookings or journal · ' + (leaks.join(', ') || 'none'));
  ok(await op.locator('meta[name="robots"]').count() === 0 && /Three slow days/.test(await op.title()), 'the page can be indexed and has the title');
  await op.screenshot({ path: OUT + 'idea4-page.png', fullPage: true });

  /* A private link opened on the public page is refused */
  const priv = await (async () => { await openShare('tA'); if (await p.locator('#shMake').count()) await p.click('#shMake'); await p.locator('#shUrl').waitFor(); const u = await p.locator('#shUrl').inputValue(); await p.click('.panel [data-n]'); return u; })();
  await op.goto(priv.replace('trip.html', 'idea.html')); await op.getByText('This trip idea isn’t available').waitFor();
  ok(await op.locator('meta[name="robots"]').count() === 1, 'a private link on the public page is refused and marked noindex');

  /* Use it as a template: it comes over with days, no dates */
  await p.goto(url); await p.click('#copyTrip'); await p.locator('#cpy').waitFor(); await p.click('#cpy'); await p.waitForURL(/#\/t\/tcopy/);
  const copied = [...be.docs].find(([k]) => /\/trips\/tcopy/.test(k))[1].data;
  ok(copied.name.startsWith('Three slow days on the Amalfi Coast') && !copied.start && copied.nDays === 3 && Object.values(copied.items).every(i => /^d\d$/.test(i.day)) && !copied.notes,
    'the copy has the public title, 3 days and no dates or notes');

  /* Retitle, then take it down */
  await openShare('tA'); await p.locator('#pubRename').waitFor(); await p.fill('#pubTitle', 'Amalfi in three days'); await p.click('#pubRename');
  await p.waitForFunction(() => /Amalfi in three days/.test(document.querySelector('#shPub').innerText));
  ok(be.calls.includes('publish:Amalfi in three days'), 'the title can be changed');
  p.once('dialog', d => d.accept()); await p.click('#pubOff'); await p.locator('#pubGo').waitFor();
  ok(be.calls.includes('unpublish'), 'taken down');
  await op.goto(url); await op.getByText('This trip idea isn’t available').waitFor();
  await op.goto(BASE + 'explore.html'); await op.getByText('No trip ideas yet').waitFor();
  ok(true, 'its page and its card are gone');

  /* The Trips page points to trip ideas */
  await p.goto(BASE + '#/trips'); await p.locator('#plans a[href="explore.html"]').waitFor();
  ok(true, 'Trips → Planning links to trip ideas');
  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
