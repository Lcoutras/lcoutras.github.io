const { chromium } = require('playwright');
const { makeBackend, install } = require('./mock.js');
const OUT = require('./paths').OUT + 'shots/';
const BASE = 'http://localhost:8765/nextstop/app/';
const act = async (pg, sel) => { const el = pg.locator(sel).first(); await el.waitFor({ state: 'attached', timeout: 15000 });
  if (!(await el.isVisible())) await pg.locator('.triptop [data-menu]').click(); await el.click(); };
/* a trip tab: Packing, Map and Journal sit under More once a trip has more than four */
const tabGo = async (pg, name) => { const a = pg.locator('.subtabs a', { hasText: name }).first(); await a.waitFor({ state: 'attached', timeout: 15000 });
  if (!(await a.isVisible())) await pg.locator('.subtabs .tabmore .more').click(); await a.click(); };
(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const be = makeBackend();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await install(ctx, be);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept(d.type() === 'prompt' ? '9:15' : undefined));
  const step = async (name, fn) => { try { await fn(); console.log('ok   ', name); } catch (e) { console.log('FAIL ', name, '-', e.message.split('\n')[0]); await page.screenshot({ path: OUT + 'fail-' + name.replace(/\W+/g, '_') + '.png' }); } };

  await step('empty ideas', async () => { await page.goto(BASE); await page.getByText('Getting started').waitFor(); await page.screenshot({ path: OUT + '1-empty.png' }); });
  await step('link with many places', async () => {
    await page.fill('#qUrl', 'https://www.tiktok.com/@someone/video/7312345678901234567');
    await page.click('#quick button[type=submit]');
    await page.waitForURL(/#\/i\//);
    await page.getByText('10 places found').waitFor({ timeout: 10000 });
    for (const t of ['Portugal', 'Italy', 'Iceland']) await page.locator('.chead', { hasText: t }).waitFor();
    for (const t of ['Algarve', 'Lisbon area', 'Amalfi Coast', 'Tuscany']) await page.locator('.rhead', { hasText: t }).waitFor();
    await page.screenshot({ path: OUT + '2-review.png', fullPage: true });
    await page.locator('.chead', { hasText: 'Iceland' }).locator('input').uncheck();
    if (await page.locator('#saveSel').textContent() !== 'Save 8 places') throw new Error('count: ' + await page.locator('#saveSel').textContent());
    await page.locator('.rhead', { hasText: 'Tuscany' }).locator('input').uncheck();
    if (!await page.locator('.chead', { hasText: 'Italy' }).locator('input').evaluate(e => e.indeterminate)) throw new Error('italy not partial');
    await page.click('#saveSel'); await page.waitForURL(/#\/$/);
    await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2, null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.tile img').length === 2, null, { timeout: 15000 });
    for (let i = 0; i < 40 && ![...be.docs.values()].some(d => d.data && (d.data.hours === '9:00–18:00' || d.data.bestTime === 'Spring')); i++) await page.waitForTimeout(250);
    if (!/\n0: /.test(be.calls.detailPrompt || '')) throw new Error('no details pass after saving');
    if ([...be.docs.values()].some(d => d.data && Array.isArray(d.data.tips) && d.data.tips.includes('Go early (details)'))) throw new Error('details replaced existing tips');
    if (![...be.docs.values()].some(d => d.data && (d.data.hours === '9:00–18:00' || d.data.bestTime === 'Spring'))) throw new Error('details not written');
    if ([...be.docs.values()].some(d => d.data && d.data.detailing)) throw new Error('detailing flag left on');
    { const n = new Map(); for (const d of be.docs.values()) if (d.data && d.data.title && !d.deleted) for (const u of new Set([d.data.website, ...(d.data.basedOn || [])].filter(Boolean))) n.set(u, (n.get(u) || 0) + 1);
      const shared = [...n].filter(([, c]) => c > 1).map(([u]) => u);
      if ((be.calls.photoReqs || []).some(r => r.some(u => shared.includes(u)))) throw new Error('photo taken from a page several places share: ' + shared.join(' ')); }
  });
  await step('unreadable link, then caption', async () => {
    await page.goto(BASE + '#/add'); await page.fill('#lUrl', 'https://www.tiktok.com/@x/video/unreadable'); await page.click('#lGo');
    await page.getByText('Couldn’t find the places').waitFor({ timeout: 10000 });
    await page.fill('#rCap', 'Lagos beaches and Sky Lagoon'); await page.click('#rGo');
    await page.getByText('10 places found').waitFor({ timeout: 10000 });
    if (await page.getByText('Already in your ideas').count() !== 7) throw new Error('dups not marked');
    if (await page.locator('#saveSel').textContent() !== 'Save 3 places') throw new Error('dups ticked: ' + await page.locator('#saveSel').textContent());
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('facebook reel is tried directly', async () => {
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'https://www.facebook.com/reel/1641983240776960'); await page.click('#quick button[type=submit]');
    await page.waitForURL(/#\/i\//); await page.getByText('places found').waitFor({ timeout: 10000 });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('type a place in', async () => {
    await page.goto(BASE + '#/add'); await page.click('[data-mode=form]');
    await page.fill('#f_title', 'Feira da Ladra flea market'); await page.selectOption('#f_kind', 'Shopping');
    await page.fill('#f_city', 'Lisbon'); await page.fill('#f_country', 'Portugal'); await page.fill('#f_duration', '2 hours');
    await page.click('#fSave'); await page.waitForURL(/#\/p\//); await page.locator('h1', { hasText: 'Feira' }).waitFor();
  });
  await step('find photos button', async () => {
    await page.goto(BASE + '#/'); await page.locator('#findPh').waitFor();
    await page.click('#findPh'); await page.waitForTimeout(1500);
    await page.goto(BASE + '#/all'); await page.locator('.card', { hasText: 'Benagil' }).click(); await page.getByText('Wikimedia Commons').waitFor();
  });
  await step('browse country, region, city', async () => {
    await page.goto(BASE + '#/'); await page.locator('.tile', { hasText: 'Portugal' }).click();
    await page.waitForURL(/#\/c\/Portugal$/); for (const t of ['Algarve', 'Lisbon area', 'Douro Valley']) await page.locator('.tile', { hasText: t }).waitFor();
    await page.screenshot({ path: OUT + '3a-country.png' });
    await page.locator('.tile', { hasText: 'Lisbon area' }).click(); await page.locator('.tile', { hasText: 'Sintra' }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.tiles .tile').length === 2, null, { timeout: 5000 });
    await page.screenshot({ path: OUT + '3b-region.png', fullPage: true });
    await page.locator('.tile', { hasText: /^Lisbon/ }).click(); await page.locator('.crumbs [aria-current]', { hasText: /^Lisbon$/ }).waitFor();
    if (await page.locator('.card').count() !== 2) throw new Error('lisbon city cards: ' + await page.locator('.card').count() + ' ' + page.url());
    await page.locator('.crumbs a', { hasText: 'Portugal' }).click(); await page.waitForURL(/#\/c\/Portugal$/);
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'Positano'); await page.locator('#geoDrop [data-mine]', { hasText: 'Positano' }).first().waitFor(); await page.fill('#qUrl', '');
  });
  await step('kind filters and "food lisbon"', async () => {
    await page.goto(BASE + '#/c/Portugal/Lisbon%20area/Lisbon'); await page.locator('.chips.kinds').waitFor();
    await page.screenshot({ path: OUT + 'k1-chips.png' });
    await page.locator('[data-kind="Food & drink"]').click(); await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    if (!(await page.locator('.card', { hasText: 'Time Out Market' }).count())) throw new Error('food chip shows wrong card');
    await page.goto(BASE + '#/'); const kinds = await page.locator('.card .kindtag').allTextContents();
    await page.locator('.tile', { hasText: 'Portugal' }).waitFor();
    await page.locator('[data-kind="Food & drink"][aria-pressed="true"]').waitFor();          // the choice stays on at every level
    await page.locator('[data-kind=""]').click(); await page.locator('[data-kind=""][aria-pressed="true"]').waitFor();
    await page.fill('#qUrl', 'food lisbon'); await page.locator('#geoDrop [data-mine]').first().waitFor(); await page.waitForTimeout(400);
    const ids = await page.locator('#geoDrop [data-mine]').evaluateAll(b => b.map(x => x.dataset.mine));
    const ks = ids.map(id => { const d = [...be.docs].find(([k]) => k.endsWith('/places/' + id)); return d && d[1].data; });
    if (!ks.length || ks.some(d => !d || d.kind !== 'Food & drink' || !/Lisbon/.test([d.city, d.area].join(' ')))) throw new Error('food lisbon: ' + JSON.stringify(ks.map(d => d && [d.title, d.kind, d.city])));
    await page.screenshot({ path: OUT + 'k2-foodlisbon.png' });
    await page.fill('#qUrl', 'museums'); await page.waitForTimeout(500); if (await page.locator('#geoDrop [data-mine]').count()) throw new Error('museums matched saved places');
    await page.fill('#qUrl', ''); await page.waitForTimeout(300);
  });
  await step('map of saved places', async () => {
    await page.goto(BASE + '#/map'); await page.locator('#map .leaflet-container, #map.leaflet-container, .leafmap.leaflet-container').first().waitFor();
    const want = parseInt(await page.locator('.lvhead .muted').textContent());
    await page.waitForFunction(n => document.querySelectorAll('.leaflet-marker-icon').length >= n, want, { timeout: 15000 }).catch(async err => { console.log('   map: want', want, 'got', await page.locator('.leaflet-marker-icon').count(), await page.locator('#mapNote').textContent()); throw err; });
    await page.screenshot({ path: OUT + 'm-map.png' });
    await page.locator('[data-kind="Outdoors"]').click(); await page.waitForTimeout(500);
    const n = await page.locator('.leaflet-marker-icon').count(); if (n < 1 || n > 6) throw new Error('outdoors pins: ' + n);
    await page.locator('[data-kind=""]').click(); await page.waitForTimeout(300);
    await page.goto(BASE + '#/c/Portugal'); await page.locator('.hereacts a', { hasText: 'Map' }).click(); await page.waitForURL(/#\/map\/Portugal$/);
    const pw = parseInt(await page.locator('.lvhead .muted').textContent()); await page.waitForFunction(n => document.querySelectorAll('.leaflet-marker-icon').length === n, pw, { timeout: 10000 });
  });
  await step('plan a trip here', async () => {
    await page.goto(BASE + '#/c/Portugal'); const pn = parseInt(await page.locator('.lvhead .muted').textContent()); await page.click('#planHere'); await page.locator('#ptDays').fill('3'); await page.screenshot({ path: OUT + 'm-plan.png' });
    await page.click('.panel [type=submit]'); await page.waitForURL(/#\/t\//);
    await page.locator('.panel [data-y]').waitFor({ timeout: 20000 });
    if (!/\d+\.\d{4},-?\d+\.\d{4}/.test(be.calls.planPrompt || '')) throw new Error('no coordinates in the plan prompt');
    await page.click('.panel [data-y]'); await page.waitForFunction(n => document.querySelectorAll('.day.unsched .item').length === 0 && document.querySelectorAll('.item').length === n, pn);
    await tabGo(page, 'Map'); await page.waitForFunction(n => document.querySelectorAll('.leaflet-marker-icon').length === n, pn, { timeout: 10000 });
    if (!(await page.locator('.leaflet-overlay-pane path').count())) throw new Error('no day route lines');
    await page.screenshot({ path: OUT + 'm-tripmap.png' });
    await page.goto(BASE + '#/plan'); await page.locator('.tripcard', { hasText: 'Portugal' }).first().waitFor();
  });
  await step('US: states, then cities', async () => {
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'https://www.tiktok.com/@x/video/usa-roadtrip'); await page.click('#quick button[type=submit]');
    await page.getByText('6 places found').waitFor({ timeout: 10000 }); await page.locator('.chead', { hasText: 'United States' }).waitFor();
    await page.click('#saveSel'); await page.waitForURL(/#\/$/);
    await page.locator('.tile', { hasText: 'United States' }).click(); await page.locator('.tile', { hasText: 'California' }).waitFor(); await page.getByText('in 2 states').waitFor();
    await page.locator('.tile', { hasText: 'California' }).click();
    for (const c of ['Big Sur', 'Los Angeles', 'Yosemite Valley']) await page.locator('.tile', { hasText: c }).waitFor();
    await page.screenshot({ path: OUT + '3c-state.png', fullPage: true });
    await page.goto(BASE + '#/'); await page.waitForTimeout(500); await page.screenshot({ path: OUT + '3-home.png', fullPage: true });
  });
  await step('type a place: Mount Everest', async () => {
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'Mount Everest'); await page.click('#quick button[type=submit]');
    await page.waitForURL(/#\/i\//); await page.getByText('1 place found').waitFor({ timeout: 10000 }); await page.locator('.chead', { hasText: 'Nepal' }).waitFor();
    await page.screenshot({ path: OUT + '9-everest.png' });
    await page.click('#saveSel'); await page.waitForURL(/#\/$/); await page.locator('.tile', { hasText: 'Nepal' }).waitFor();
  });
  await step('Only find: food in Naples', async () => {
    await page.goto(BASE + '#/'); if (await page.locator('.findkinds[hidden]').count() !== 1) throw new Error('chips should hide when ideas exist'); await page.fill('#qUrl', 'Lisbon'); await page.locator('[data-fkind="Food & drink"]').click(); await page.locator('[data-fkind="Food & drink"][aria-pressed="true"]').waitFor();
    if ((await page.locator('[data-kind="Food & drink"][aria-pressed="true"]').count())) throw new Error('saved-ideas filter should not change');
    await page.fill('#qUrl', 'Naples'); await page.click('#quick button[type=submit]'); await page.getByText('2 places found').waitFor({ timeout: 10000 });
    if (!be.calls.steer) throw new Error('prompt did not carry Food & drink');
    if (await page.getByText('Naples Cathedral').count()) throw new Error('a sight got through');
    await page.screenshot({ path: OUT + 'k3-naples.png' });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
    await page.locator('[data-fkind=""]').click(); await page.locator('[data-fkind=""][aria-pressed="true"]').waitFor();
  });
  await step('type an idea, and a nonsense search', async () => {
    await page.fill('#qUrl', 'best beaches in Bali'); await page.click('#quick button[type=submit]'); await page.getByText('3 places found').waitFor({ timeout: 10000 });
    await page.click('#more'); await page.getByText('5 places found').waitFor({ timeout: 10000 });     // two new, the repeat is dropped
    if (await page.locator('[data-pick]:checked').count() !== 5) throw new Error('new places not ticked');
    await page.click('#drop'); await page.waitForURL(/#\/$/);
    await page.fill('#qUrl', 'asdfgh'); await page.click('#quick button[type=submit]'); await page.getByText('Nothing found').waitFor({ timeout: 10000 });
    await page.fill('#rQ', 'Mount Everest'); await page.click('#rGo'); await page.getByText('Already in your ideas').waitFor({ timeout: 10000 });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('paste a message from a chat', async () => {
    await page.goto(BASE + '#/'); await page.click('.qmore'); await page.click('[data-mode="msg"]'); await page.locator('#mText').waitFor();
    await page.fill('#mText', 'Giulia: ok Naples list!!\nyou HAVE to try da michele for pizza\nand walk spaccanapoli at sunset 🌅\nsorbillo if the line is short');
    await page.screenshot({ path: OUT + 'g1-message.png' });
    await page.click('#mGo'); await page.waitForURL(/#\/i\//); await page.getByText('3 places found').waitFor({ timeout: 10000 });
    if (!/walk spaccanapoli/.test(be.calls.message || '')) throw new Error('message not sent to Claude');
    await page.getByText('your message').first().waitFor(); await page.screenshot({ path: OUT + 'g2-found.png' });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('long text in the box is a message; a link inside words is a link', async () => {
    be.calls.message = '';
    await page.fill('#qUrl', 'Lisbon'); await page.locator('[data-fkind="Food & drink"]').click();
    await page.fill('#qUrl', 'From the group chat: you have to try da michele for pizza, walk spaccanapoli at sunset, and sorbillo if the line is short. Trust me.');
    await page.click('#quick button[type=submit]'); await page.getByText('2 places found').waitFor({ timeout: 10000 });
    if (!/only want Food & drink/.test(be.calls.message)) throw new Error('Only find not applied to the message');
    await page.click('#drop'); await page.waitForURL(/#\/$/); await page.locator('[data-fkind=""]').click();
    await page.fill('#qUrl', 'Check out this video! #roadtrip https://www.tiktok.com/@x/video/usa-roadtrip'); await page.click('#quick button[type=submit]');
    await page.getByText('California & Utah road trip').first().waitFor({ timeout: 10000 });
    if (!(await page.locator('a[href="https://www.tiktok.com/@x/video/usa-roadtrip"]').count())) throw new Error('link not pulled out of the words');
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('Share button: link arrives in the address', async () => {
    await page.goto(BASE + '?title=TikTok&text=' + encodeURIComponent('Look at this! https://www.tiktok.com/@x/video/usa-roadtrip') + '#/');
    await page.locator('.sharedbox').waitFor(); if (/text=/.test(page.url())) throw new Error('share left in the address bar');
    await page.screenshot({ path: OUT + 'g3-shared.png' });
    await page.click('#shGo'); await page.waitForURL(/#\/i\//); await page.getByText('California & Utah road trip').first().waitFor({ timeout: 10000 });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
    if (await page.locator('.sharedbox').count()) throw new Error('shared box should be gone');
    await page.goto(BASE + '?text=' + encodeURIComponent('da michele and spaccanapoli in naples') + '#/'); await page.locator('.sharedbox', { hasText: 'Message' }).waitFor();
    await page.click('#shNo'); await page.waitForFunction(() => !document.querySelector('.sharedbox'));
  });
  await step('Share button help page and manifest', async () => {
    await page.goto(BASE + '#/add'); await page.locator('.editor a[href="#/share"]').click(); await page.getByText('Save to Next Stop').first().waitFor();
    const link = await page.locator('#shLink').textContent(); if (!/\/nextstop\/app\/\?text=$/.test(link)) throw new Error('bad shortcut link ' + link);
    await page.screenshot({ path: OUT + 'g4-help.png', fullPage: true });
    const m = await (await page.request.get(BASE + 'app.webmanifest')).json(); if (!m.share_target || m.share_target.params.url !== 'url') throw new Error('no share_target');
    if (!m.icons.some(i => i.sizes === '192x192')) throw new Error('no 192 icon');
  });
  await step('Google Maps list link', async () => {
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'https://maps.app.goo.gl/RomeFood123'); await page.click('#quick button[type=submit]');
    await page.getByText('3 places found').waitFor({ timeout: 10000 }); await page.getByText('Google Maps ↗').waitFor();
    if (!/If it's a Google Maps link/.test(be.calls.gmaps || '')) throw new Error('prompt lacks the Google Maps rule');
    await page.screenshot({ path: OUT + 'gm1-found.png' });
    await page.click('#drop'); await page.waitForURL(/#\/$/);
  });
  await step('favorite', async () => { await page.goto(BASE + '#/all'); await page.locator('[data-fav]').first().click(); await page.locator('[data-fav][aria-pressed="true"]').first().waitFor(); });
  await step('new trip', async () => {
    await page.goto(BASE + '#/trips'); if (await page.locator('#newT').isVisible()) await page.click('#newT'); await page.fill('#tName', 'Portugal in May'); await page.fill('#tDest', 'Lisbon & the Algarve, Portugal');
    await page.fill('#tStart', '2027-05-10'); await page.fill('#tEnd', '2027-05-13'); await page.click('#tripForm button[type=submit]');
    await page.waitForURL(/#\/t\//); await page.locator('.day').nth(4).waitFor();
  });
  await step('add ideas to trip', async () => {
    for (let i = 0; i < 4; i++) { if(i===0) await page.locator('[data-target="_"]').click(); await page.locator('.idea:not(.inplan) [data-addp]').first().click(); await page.waitForFunction(n => document.querySelectorAll('.item').length >= n, i + 1); }
  });
  await step('add a whole region', async () => {
    const before = await page.locator('.item').count(); await page.evaluate(() => { const d = document.querySelector('#sbRest'); if (d) d.open = true; }); const b = page.locator('[data-addreg]').first(); const n = (await b.getAttribute('data-addreg')).split(',').length;
    await b.click(); await page.waitForFunction(x => document.querySelectorAll('.item').length >= x, before + n);
    if(!(await page.locator('.sbreg').count())) throw new Error('no region headings in the sidebar');
  });
  await step('note on a day', async () => { await page.locator('[data-addnote]').first().click(); await page.locator('form[data-note]:not([hidden]) input').first().fill('Land 9:40, pick up car'); await page.locator('form[data-note]:not([hidden]) button').first().click(); await page.getByText('Land 9:40, pick up car').waitFor();
    const tx = await page.locator('.item.note-item', { hasText: 'Land 9:40' }).first().textContent(); if (!tx.includes('09:40') || !tx.includes('✈️')) throw new Error('note time or icon not read: ' + tx); });
  await step('hotel for three nights', async () => {
    await page.locator('[data-stay]').first().click(); await page.locator('#stPick').waitFor();
    await page.locator('#stPick').selectOption('_new'); await page.fill('#stName', 'Hotel Lisboa Plaza'); await page.fill('#stCity', 'Lisbon');
    await page.locator('#stTo').selectOption({ index: 2 }); await page.screenshot({ path: OUT + 'h1-picker.png' });
    await page.click('.panel [type=submit]'); await page.waitForFunction(() => document.querySelectorAll('.staybar.set').length === 3, null, { timeout: 10000 });
    if (!(await page.getByText('Where are you staying tonight?').count())) throw new Error('the 4th night should still be open');
  });
  await step('sort into days', async () => {
    await page.click('#sortDays'); await page.locator('.panel').waitFor(); await page.screenshot({ path: OUT + '4-sortplan.png' });
    if(!(await page.locator('.panel .dregion').count())) throw new Error('plan shows no regions');
    if(!/Where they sleep each night/.test(be.calls.planPrompt || '')) throw new Error('hotels not in the plan prompt');
    if(!/regions? \(|Plan by region/.test((be.calls.planPrompt || ""))) throw new Error('prompt not region-aware');
    await page.click('.panel [data-y]'); await page.waitForFunction(() => document.querySelectorAll('.day.unsched .item').length === 0);
    await page.locator('.dayhead .dregion').first().waitFor();
    const tags = await page.locator('.dayhead .dregion').allTextContents(); console.log('   day regions:', tags.join(' | '));
    if(tags.some(x => x.includes('&'))) throw new Error('a day mixes regions');
  });
  await step('set a time', async () => { await page.locator('.day:not(.unsched) .item:not(.note-item) [data-time]').first().click(); await page.locator('#eiS').fill('09:15'); await page.click('.panel [type=submit]'); await page.getByText('09:15').first().waitFor(); });
  await step('move item to another day', async () => { await page.locator('.item [data-menu]').first().click(); await page.locator('.popmenu:not([hidden]) [data-moveto]').nth(1).click(); await page.waitForTimeout(500); });
  await step('hotel on trip map and on the day', async () => {
    await tabGo(page, 'Map'); await page.locator('.hotelpin').waitFor({ timeout: 10000 });
    await page.screenshot({ path: OUT + 'h2-map.png' });
    await page.locator('.subtabs a', { hasText: 'On the day' }).click(); await page.locator('.daypick a').nth(1).click(); await page.locator('.tl-stay', { hasText: 'Starts from Hotel Lisboa Plaza' }).waitFor();
    await page.locator('.subtabs a', { hasText: 'Plan' }).click(); await page.locator('.staybar').first().waitFor();
  });
  await step('trip plan screenshot', async () => { await page.screenshot({ path: OUT + '5-trip.png', fullPage: true }); });
  await step('packing', async () => {
    await tabGo(page, 'Packing'); await page.click('#suggest'); await page.getByText('Type F plug adapter').waitFor();
    await page.fill('#pText', 'Camera'); await page.click('#addPack button'); await page.getByText('Camera').waitFor();
    await page.locator('[data-ck]').first().check(); await page.getByText('1 of 6 packed').waitFor();
    await page.screenshot({ path: OUT + '6-pack.png', fullPage: true });
  });
  await step('on the day', async () => {
    await page.locator('.subtabs a', { hasText: 'On the day' }).click(); await page.locator('.stop').waitFor();
    await page.screenshot({ path: OUT + '7-go.png', fullPage: true });
    if (await page.locator('#next:not([disabled])').count()) { await page.click('#next'); await page.getByText('Stop 2 of').waitFor(); }
  });
  await step('day planner', async () => {
    const tl = page.locator('.timeline'); await tl.waitFor();
    const nItems = await page.locator('.tl-item').count(); if (!nItems) throw new Error('no timeline items');
    if (!(await page.locator('.tl-item .tl-time b').first().textContent()).match(/\d\d:\d\d/)) throw new Error('no times on the timeline');
    console.log('   travel rows', await page.locator('.tl-go').count(), 'est', await page.locator('.tl-item.est').count());
    // book the first stop with a time and an end
    await page.locator('.tl-item [data-edit]').first().click(); await page.locator('#eiS').fill('10:00'); await page.locator('#eiE').fill('12:30');
    await page.locator('#eiC').fill('ABC123'); await page.locator('#eiL').fill('https://tickets.example.com/abc'); await page.click('.panel [type=submit]');
    await page.locator('.tl-item .badge.ok', { hasText: 'ABC123' }).first().waitFor();
    await page.locator('.tl-time small', { hasText: '12:30' }).first().waitFor();
    // a second stop that starts before the first ends -> overlap warning
    if (nItems > 1) { await page.locator('.tl-item [data-edit]').nth(1).click(); await page.locator('#eiS').fill('11:00'); await page.click('.panel [type=submit]'); await page.locator('.tl-warn').first().waitFor(); }
    await page.screenshot({ path: OUT + 'd1-timeline.png', fullPage: true });
    // a note with its own times and icon
    await page.locator('.subtabs a', { hasText: 'Plan' }).click(); await page.locator('.day:not(.unsched) [data-addnote]').first().click(); const f = page.locator('.day:not(.unsched) form[data-note]:not([hidden])').first();
    await f.locator('input').fill('Ferry 15:10-16:00 to the island'); await f.locator('button').click(); await page.getByText('Ferry 15:10-16:00 to the island').waitFor();
    const ferry = page.locator('.item.note-item', { hasText: 'Ferry 15:10' }); if (!(await ferry.textContent()).includes('⛴️')) throw new Error('ferry icon not guessed');
    if (!(await ferry.locator('.tm').textContent()).includes('15:10')) throw new Error('ferry time not read');
    await page.screenshot({ path: OUT + 'd2-plan.png' });
    // calendar file
    await page.locator('.subtabs a', { hasText: 'On the day' }).click(); await page.locator('[data-caltrip]').waitFor({ state: 'attached' }); await page.click('.triptop [data-menu]');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-caltrip]')]);
    const ics = require('fs').readFileSync(await dl.path(), 'utf8');
    if (!/^BEGIN:VCALENDAR\r\n/.test(ics) || !ics.includes('END:VCALENDAR')) throw new Error('bad ics');
    if (!/DTSTART:\d{8}T100000/.test(ics) || !ics.includes('ABC123') || !/SUMMARY:⛴️ Ferry/.test(ics)) throw new Error('ics missing events:\n' + ics.slice(0, 1500));
    if (ics.split('\r\n').some(l => Buffer.byteLength(l) > 75)) throw new Error('ics line too long');
    require('fs').writeFileSync(OUT + 'trip.ics', ics); console.log('   ics events', (ics.match(/BEGIN:VEVENT/g) || []).length);
  });
  await step('plan tab shows the day planner checks', async () => {
    await page.locator('.subtabs a', { hasText: 'Plan' }).click(); await page.locator('.day').nth(1).waitFor();
    await page.locator('.plan-gap .warn', { hasText: 'Starts before' }).first().waitFor();
    // the ferry (15:10) moved above the 11:00 stop: out of time order, with a one-tap fix
    const day = page.locator('.day:not(.unsched)').first(); const ferry = day.locator('.item', { hasText: 'Ferry 15:10' });
    await ferry.locator('[data-menu]').click(); await ferry.locator('[data-up]').click(); await page.locator('[data-sorttime]').first().waitFor();
    await page.screenshot({ path: OUT + 'd3-order.png' });
    await page.locator('[data-sorttime]').first().click(); await page.waitForFunction(() => !document.querySelector('[data-sorttime]'));
    const times = await day.locator('.item .tm').allTextContents(); const t2 = times.map(x => x.slice(0, 5)).filter(x => /\d\d:\d\d/.test(x));
    if (t2.join() !== [...t2].sort().join()) throw new Error('not in time order: ' + t2.join());
    // the ✎ in the item's row opens the same editor
    await day.locator('.item [data-menu]').first().click(); await day.locator('.item .popmenu:not([hidden]) [data-time]').first().click(); await page.locator('#eiS').waitFor(); await page.click('.panel [data-n]');
  });
  await step('plan this day with Claude', async () => {
    await page.locator('.subtabs a', { hasText: 'Plan' }).click(); await page.locator('.day').nth(1).waitFor();
    const btn = page.locator('[data-planday]').first(); await btn.waitFor();
    const k = await btn.getAttribute('data-planday'); const dayBox = page.locator(`.day[data-day="${k}"]`);
    const before = await dayBox.locator('.item').count();
    await btn.click(); await page.locator('.panel .timeline').waitFor({ timeout: 15000 });
    if (!/Fixed plans/.test(be.calls.dayPrompt || '') && await dayBox.locator('.note-item').count()) throw new Error('notes not sent as fixed');
    if (!(await page.locator('.panel .tl-item', { hasText: 'Lunch near Belém' }).count())) throw new Error('break not in preview');
    if (await page.locator('.panel [data-edit], .panel [data-goto]').count()) throw new Error('preview has live controls');
    await page.screenshot({ path: OUT + 'd4-planday.png' });
    await page.locator('#pdBreaks').uncheck(); await page.waitForFunction(() => !document.querySelector('.panel .tl-item') || ![...document.querySelectorAll('.panel .tl-item')].some(x => x.textContent.includes('Lunch near')));
    await page.locator('#pdBreaks').check(); await page.click('.panel [data-y]'); await page.locator('.item', { hasText: 'Lunch near Belém' }).first().waitFor();
    const after = await dayBox.locator('.item').count(); console.log('   plan day items', before, '->', after);
    const t = [...be.docs].find(([p]) => /\/trips\//.test(p) && p.includes('/trips/') && Object.values(p.length && be.docs.get(p).data.items || {}).some(i => i && i.text === 'Lunch near Belém'))[1].data;
    const its = Object.values(t.items).filter(i => i && i.day === k);
    if (!its.filter(i => i.placeId && !i.booked).some(i => i.auto && /\d\d:\d\d/.test(i.time))) throw new Error('no Claude times saved');
    const booked = Object.values(t.items).find(i => i && i.conf === 'ABC123'); if (booked && booked.auto) throw new Error('booked stop was re-timed');
    const tm = its.filter(i => i.time).sort((a, b) => a.order - b.order).map(i => i.time); if (tm.join() !== [...tm].sort().join()) throw new Error('day not in time order: ' + tm.join());
  });
  await step('planning section', async () => {
    await page.goto(BASE + '#/plan'); await page.locator('#plWhere').waitFor();
    if ((await page.locator('.tabs [data-tab="trips"]').getAttribute('aria-current')) !== 'page') throw new Error('Trips tab not current');
    if (!(await page.locator('[data-plwhere]').count())) throw new Error('no suggestions from saved places');
    await page.fill('#plWhere', 'Japan someday'); await page.click('#planAdd button[type=submit]');
    await page.waitForURL(/#\/t\/[^/]+$/); await page.locator('.triptop .maybetag').waitFor();
    if ((await page.locator('.tabs [data-tab="trips"]').getAttribute('aria-current')) !== 'page') throw new Error('plan page not under Trips');
    if (await page.locator('[data-caltrip], .triptop .countdown').count()) throw new Error('calendar or countdown on a plan');
    if (await page.locator('.subtabs a', { hasText: 'Packing' }).count()) throw new Error('packing on a plan');
    if (await page.locator('.sidebar.folded').count()) throw new Error('ideas closed on an empty plan');
    const url = page.url();
    // the same place again goes to the plan you have
    await page.goto(BASE + '#/plan'); await page.fill('#plWhere', 'japan someday'); await page.click('#planAdd button[type=submit]'); await page.waitForURL(url);
    await page.goto(BASE + '#/trips'); await page.locator('h1', { hasText: 'Trips' }).waitFor(); if (await page.locator('.tripgrid:not(#plans *) .tripcard', { hasText: 'Japan someday' }).count() || !(await page.locator('#plans .tripcard', { hasText: 'Japan someday' }).count())) throw new Error('plan not under Planning in Trips');
    await page.goto(BASE + '#/plan'); await page.locator('.tripcard', { hasText: 'Japan someday' }).waitFor(); await page.screenshot({ path: OUT + 'pl1-planning.png', fullPage: true });
    // give it dates, still a plan, then make it a trip
    await page.goto(url + '/edit'); await page.fill('#tStart', '2028-04-01'); await page.fill('#tEnd', '2028-04-05'); await page.click('#te button[type=submit]'); await page.waitForURL(url);
    await page.click('[data-official]'); await page.click('.panel [data-y]'); await page.waitForFunction(() => !document.querySelector('.triptop .maybetag'));
    await page.locator('.triptop .countdown').waitFor(); if ((await page.locator('.tabs [data-tab="trips"]').getAttribute('aria-current')) !== 'page') throw new Error('trip not under Trips');
    // no dates: Make it a trip goes to Edit to ask for them
    await page.goto(BASE + '#/plan'); await page.fill('#plWhere', 'Road trip idea'); await page.click('#planAdd button[type=submit]');
    await page.waitForURL(/#\/t\/[^/]+$/); await page.click('[data-official]'); await page.waitForURL(/\/edit\?official=1/);
    if (await page.locator('#tMaybe').isChecked()) throw new Error('still in Planning on the way to a trip');
    await page.click('#te button[type=submit]'); await page.waitForURL(/#\/t\/[^/]+$/); await page.waitForFunction(() => !document.querySelector('.triptop .maybetag'));
    await page.goto(BASE + '#/c/Portugal'); await page.click('#planHere'); if (!(await page.locator('#ptMaybe').isChecked())) throw new Error('plan here not in Planning by default'); await page.click('.panel [data-n]');
  });
  await step('compare trips', async () => {
    await page.goto(BASE + '#/compare/');
    await page.locator('.cmpchips .chip', { hasText: 'Portugal in May' }).click(); await page.locator('.cmpchips .chip', { hasText: 'Japan someday' }).click();
    await page.locator('.cmp').waitFor(); const rows = await page.locator('.cmp tbody th').allTextContents();
    for (const r of ['When', 'Places', 'Pace', 'Getting around', 'To book', 'Spend', 'Timing problems']) if (!rows.includes(r)) throw new Error('missing row ' + r);
    if ((await page.locator('.cmp thead th[scope=col]').count()) !== 2) throw new Error('not two columns');
    await page.click('#cmpAI'); await page.locator('.cmp tr.ai').first().waitFor(); await page.locator('.cmpai').waitFor();
    if (!/Compare these trip options/.test(be.calls.cmpPrompt || '') || !/Portugal in May/.test(be.calls.cmpPrompt)) throw new Error('prompt missing trips');
    await page.screenshot({ path: OUT + 'cmp1.png', fullPage: true });
    await page.reload(); await page.locator('.cmp').waitFor(); if ((await page.locator('.cmp thead th[scope=col]').count()) !== 2) throw new Error('choice not kept in the address');
  });
  await step('list first: a trip with no days', async () => {
    await page.goto(BASE + '#/plan'); await page.fill('#plWhere', 'Portugal wish list'); await page.click('#planAdd button[type=submit]');
    await page.waitForURL(/#\/t\/[^/]+$/); const url = page.url(); await page.locator('.day.wish h3', { hasText: 'Things to do' }).waitFor();
    if (await page.locator('.subtabs a', { hasText: 'On the day' }).count()) throw new Error('On the day offered with no days');
    if (await page.locator('#sortDays, [data-moveto]').count()) throw new Error('day controls on a list');
    if (!/No dates or days yet/.test(await page.locator('.triptop').textContent())) throw new Error('trip head dates');
    await page.locator('#addNear').waitFor(); await page.locator('[data-target="_"]').click();
    for (let i = 0; i < 4; i++) { await page.locator('.idea:not(.inplan) [data-addp]').first().click(); await page.waitForFunction(n => document.querySelectorAll('.day.wish .item').length >= n, i + 1); }
    await page.locator('#splitDays').waitFor(); if (!/roughly \d+ day/.test(await page.locator('.daysask').textContent())) throw new Error('no time estimate');
    await page.screenshot({ path: OUT + 'nd1-list.png', fullPage: true });
    // compare a list with a planned trip
    const lid = url.split('/').pop(), pid = (await page.evaluate(() => 0), null);
    await page.goto(BASE + '#/plan'); await page.locator('a[href^="#/compare/"]').waitFor(); await page.goto(BASE + '#/compare/'); await page.locator('.cmpchips .chip', { hasText: 'Portugal wish list' }).click(); await page.locator('.cmpchips .chip', { hasText: 'Portugal in May' }).click();
    await page.locator('.cmp').waitFor(); const rows = await page.locator('.cmp tbody th').allTextContents(); if (!rows.includes('Time needed')) throw new Error('no Time needed row');
    if (!(await page.getByText('Once it has days').count())) throw new Error('no-days cells not marked');
    await page.click('#cmpAI'); await page.locator('.cmpai').waitFor(); if (!/No days or dates yet/.test(be.calls.cmpPrompt)) throw new Error('prompt does not say no days');
    await page.screenshot({ path: OUT + 'nd2-cmp.png', fullPage: true });
    // split into days, Claude sorts
    await page.goto(url); await page.click('#splitDays'); await page.locator('#spDays').fill('2'); await page.click('.panel [type=submit]');
    await page.locator('.panel [data-y]').waitFor({ timeout: 20000 }); await page.click('.panel [data-y]');
    await page.waitForFunction(() => !document.querySelector('.day.wish') && document.querySelectorAll('.day:not(.unsched) .item').length === 4);
    await page.locator('.subtabs a', { hasText: 'On the day' }).waitFor();
    // and back to a list
    await page.goto(url + '/edit'); await page.fill('#tDays', ''); await page.click('#te button[type=submit]'); await page.locator('.panel [data-y]').click();
    await page.waitForURL(/#\/t\/[^/]+$/); await page.waitForFunction(() => document.querySelectorAll('.day.wish .item').length === 4);
    // Plan a trip here can start with no days, and then nothing is sorted
    await page.goto(BASE + '#/c/Portugal'); await page.click('#planHere'); if (await page.locator('#ptDays').inputValue()) throw new Error('plan here prefilled days on a maybe'); await page.click('.panel [data-n]');
  });
  await page.goto(BASE + '#/trips'); await page.locator('.tripcard', { hasText: 'Portugal in May' }).click(); await page.waitForURL(/#\/t\/[^/]+$/);
  await step('edit trip dates shift plan', async () => {
    const before = await page.evaluate(() => 0);
    await page.goto(page.url().replace(/(#\/t\/[^/]+).*$/, '$1/edit')); await page.fill('#tStart', '2027-06-01'); await page.fill('#tEnd', '2027-06-04'); await page.click('#te button[type=submit]');
    await page.waitForURL(/#\/t\/[^/]+$/); await page.waitForTimeout(300);
    if (await page.locator('.day.unsched .item').count() !== 0) throw new Error('items fell out of their days');
    if (await page.locator('.staybar.set').count() !== 3) throw new Error('hotels did not move with their days: ' + await page.locator('.staybar.set').count());
  });
  let shareUrl = '', tripUrl = '';
  await step('share a trip link', async () => {
    tripUrl = page.url();
    await act(page, '[data-sharetrip]'); await page.locator('#shMake').waitFor();
    await page.screenshot({ path: OUT + 's1-make.png' });
    await page.click('#shMake'); await page.locator('#shUrl').waitFor(); shareUrl = await page.locator('#shUrl').inputValue();
    if (!/\/nextstop\/app\/trip\.html\?c=sharecode/.test(shareUrl)) throw new Error('link: ' + shareUrl);
    await page.screenshot({ path: OUT + 's2-link.png' });
    await page.click('.panel [data-n]');
  });
  await step('shared trip, signed out', async () => {
    const o = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await install(o, be, { signedOut: true });
    const op = await o.newPage(); op.on('pageerror', e => errors.push('shared pageerror: ' + e.message));
    op.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push('shared console: ' + m.text()); });
    await op.goto(shareUrl); await op.locator('h1', { hasText: 'Portugal in May' }).waitFor();
    const txt = await op.locator('body').innerText();
    for (const bad of ['Camera', 'Passport', 'Luke', 'Packing', 'Sign in']) if (txt.includes(bad)) throw new Error('viewer sees: ' + bad);
    for (const good of ['Hotel Lisboa Plaza', 'Land 9:40, pick up car', 'Day 1', 'Copy to my trips']) if (!txt.includes(good)) throw new Error('missing: ' + good);
    const html = await op.content(); for (const bad of ['ABC123', 'tickets.example.com']) if (html.includes(bad)) throw new Error('booking details leak: ' + bad);
    if (!txt.includes('✈️') || !txt.includes('⛴️')) throw new Error('note icons missing on the shared trip');
    if (!(await op.locator('.tm small', { hasText: '16:00' }).count())) throw new Error('end time missing on the shared trip');
    await op.locator('.leaflet-marker-icon').first().waitFor(); await op.waitForFunction(() => document.querySelectorAll('img[data-photo]:not([hidden])').length > 0, null, { timeout: 10000 });
    if (be.calls.includes('ns_photo_get') && false) {}
    await op.waitForTimeout(500); await op.screenshot({ path: OUT + 's3-viewer.png', fullPage: true });
    await op.locator('.sitem summary').first().click(); await op.locator('.pdetail').first().waitFor(); await op.screenshot({ path: OUT + 's4-detail.png' });
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await install(m, be, { signedOut: true });
    const mp = await m.newPage(); mp.on('pageerror', e => errors.push('shared mobile pageerror: ' + e.message));
    await mp.goto(shareUrl); await mp.locator('h1').waitFor(); await mp.waitForFunction(() => document.querySelectorAll('img[data-photo]:not([hidden])').length > 0, null, { timeout: 10000 }); await mp.waitForTimeout(500);
    await mp.screenshot({ path: OUT + 's5-m-viewer.png', fullPage: true });
    await mp.click('#copyTrip'); await mp.waitForURL(/\/app\/(#.*)?$/); await mp.locator('.svscreen, .svbox').first().waitFor();
    if (!(await mp.getByText('the trip you were looking at is copied').count())) throw new Error('sign-in screen does not mention the copy');
    if (!(await mp.evaluate(() => localStorage.getItem('ns:copy')))) throw new Error('copy code not kept');
    await mp.screenshot({ path: OUT + 's6-m-signin.png' });
    await m.close(); await o.close();
  });
  await step('copy to my trips', async () => {
    await page.goto(shareUrl); await page.click('#copyTrip'); await page.locator('#cpy').waitFor();
    await page.screenshot({ path: OUT + 's7-copy.png' });
    await page.click('#cpy'); await page.waitForURL(/#\/t\/tcopy/); await page.locator('h1', { hasText: 'Portugal in May (copy)' }).waitFor();
    if (page.url().includes('copy=')) throw new Error('copy code left in the address');
  });
  await step('turn the link off', async () => {
    await page.goto(tripUrl); await act(page, '[data-sharetrip]'); await page.locator('#shOff').waitFor(); await page.click('#shOff'); await page.locator('#shMake').waitFor(); await page.click('.panel [data-n]');
    const o = await browser.newContext(); await install(o, be, { signedOut: true }); const op = await o.newPage();
    await op.goto(shareUrl); await op.getByText('This trip link isn’t working').waitFor(); await op.screenshot({ path: OUT + 's8-off.png' }); await o.close();
  });
  await step('tours for a trip day', async () => {
    await page.goto(tripUrl); await page.locator('section.day:not([data-day="_"]) [data-target]').first().click(); await page.locator('[data-daytours]').first().waitFor();
    const before = await page.locator('.day:not(.unsched) .item').count();
    await page.locator('[data-daytours]').first().click(); await page.locator('.panel .tour').first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(400); await page.screenshot({ path: OUT + 'v3-day-tours.png' });
    await page.locator('.panel [data-tour="1"]').click(); await page.locator('.panel .tour').nth(1).getByText('✓ Added').waitFor();
    await page.click('.panel [data-n]'); await page.waitForFunction(n => document.querySelectorAll('.day:not(.unsched) .item').length === n + 1, before);
  });
  await step('make a copy of my own trip', async () => {
    await page.goto(tripUrl.replace(/#\/t\/([^/]+).*$/, '#/t/$1/edit')); const was = page.url(); await page.click('#tDup'); await page.waitForFunction(w => location.href !== w && /\/edit$/.test(location.hash), was);
    if (page.url() === tripUrl.replace(/#\/t\/([^/]+).*$/, '#/t/$1/edit')) throw new Error('stayed on the same trip');
    if (!/\(copy\)/.test(await page.locator('#tName').inputValue())) throw new Error('no (copy) in name');
  });
  await step('tours on a place', async () => {
    await page.goto(BASE + '#/c/Portugal/Lisbon area/Sintra'); await page.locator('.card', { hasText: 'Pena Palace' }).first().click(); await page.locator('h1', { hasText: 'Pena Palace' }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#tourBox .tour').length === 2, null, { timeout: 10000 });   /* the Cascais day tour doesn't name Pena Palace, so it isn't shown */
    if (!(await page.getByText('Next Stop may earn a commission').count())) throw new Error('no disclosure');
    if (await page.locator('#tourBox a[href*="viator.com"]:not([rel~="sponsored"])').count()) throw new Error('booking link not marked sponsored');
    await page.waitForFunction(() => [...document.querySelectorAll('#tourBox img')].every(i => i.complete && i.naturalWidth > 0));
    await page.locator('#tourBox').scrollIntoViewIfNeeded(); await page.screenshot({ path: OUT + 'v1-place-tours.png' });
    const n = be.calls.filter(c => String(c).startsWith('tours:')).length;
    await page.locator('#tourBox [data-tour="0"]').click(); await page.locator('#tourBox .tour').first().getByText('✓ Saved').waitFor(); await page.waitForTimeout(600);
    if (!(await page.locator('#tourBox .tour').first().getByText('✓ Saved').count())) throw new Error('Saved mark lost on redraw');
    await page.goto(BASE + '#/'); await page.goBack(); await page.locator('#tourBox .tour').first().waitFor();
    if (be.calls.filter(c => String(c).startsWith('tours:')).length !== n) throw new Error('searched Viator again instead of using the saved results');
  });
  await step('saved tour shows Book on Viator', async () => {
    const [path, d] = [...be.docs].find(([k, v]) => /\/places\//.test(k) && v.data.bookUrl && v.data.title.startsWith('Sintra and Pena'));
    if (!d.data.bookUrl.includes('pid=') || d.data.kind !== 'Activity' || d.data.tourPrice !== 89) throw new Error('tour fields: ' + JSON.stringify(d.data).slice(0, 200));
    await page.goto(BASE + '#/p/' + path.split('/').pop()); await page.locator('.bookbar', { hasText: 'From €89' }).waitFor();
    if (await page.locator('#tourBox').count()) throw new Error('a tour should not list more tours');
    await page.screenshot({ path: OUT + 'v2-tour-place.png' });
  });
  await step('paste a Viator link', async () => {
    await page.goto(BASE + '#/'); await page.fill('#qUrl', 'https://www.viator.com/tours/Lisbon/Sintra-Small-Group/d538-5050P12'); await page.click('#quick button[type=submit]');
    await page.locator('#saveSel').waitFor({ timeout: 10000 }); if (!be.calls.includes('tours:link')) throw new Error('did not ask Viator for the tour');
    const before = [...be.docs.keys()].length; await page.click('#saveSel'); await page.waitForURL(/#\/$/);
    await page.waitForFunction(() => true); await page.waitForTimeout(500);
    const saved = [...be.docs].filter(([k, v]) => /\/places\//.test(k) && v.data.fromImport && v.data.bookUrl);
    if (!saved.length) throw new Error('pasted tour has no booking link');
  });
  await step('place shows trip link + delete', async () => {
    await page.goto(BASE + '#/all'); await page.locator('.card', { hasText: 'Feira' }).click(); await page.locator('h1', { hasText: 'Feira' }).waitFor();
    await page.click('#del'); await page.waitForURL(/#\/$/);
  });
  await step('mobile trip', async () => {
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await install(m, be); const mp = await m.newPage(); mp.on('pageerror', e => errors.push('mobile pageerror: ' + e.message));
    await mp.goto(BASE + '#/'); await mp.locator('.tile').first().waitFor(); await mp.screenshot({ path: OUT + '8-m-ideas.png' });
    await mp.goto(BASE + '#/trips'); await mp.locator('.tripcard').first().click(); await mp.locator('.day').first().waitFor(); await mp.waitForTimeout(400); await mp.screenshot({ path: OUT + '9-m-trip.png', fullPage: true });
    await m.close();
  });
  await step('import bookings', async () => {
    await page.goto(BASE + '#/trips'); if (await page.locator('#newT').isVisible()) await page.click('#newT'); await page.fill('#tName', 'Lisbon weekend'); await page.fill('#tDest', 'Lisbon, Portugal');
    await page.fill('#tStart', '2027-09-10'); await page.fill('#tEnd', '2027-09-12'); await page.click('#tripForm button[type=submit]');
    await page.waitForURL(/#\/t\//); const tid = page.url().match(/#\/t\/([^/?]+)/)[1];
    { const k = [...be.docs.keys()].find(k => k.endsWith('/trips/' + tid)), d = be.docs.get(k), tomId = [...be.docs].find(([, x]) => x.data && x.data.title === 'Time Out Market' && !x.deleted)[0].split('/').pop();
      be.docs.set(k, { ...d, data: { ...d.data, items: { iTOM: { day: '2027-09-11', order: 0, placeId: tomId, time: '' } } }, updated_at: new Date(Date.now() + 60000).toISOString() });
      await page.locator('.item', { hasText: 'Time Out Market' }).waitFor({ timeout: 15000 }); }
    await act(page, '[data-importbk]'); await page.fill('#bkText', 'Your TAP booking ABC123 ... Booking.com confirmation HP-99812 ... Card ending 4242');
    await page.click('#bkGo'); await page.locator('.bkrow').nth(4).waitFor({ timeout: 10000 });
    if (!/Never include card numbers/.test(be.calls.bookPrompt || '')) throw new Error('prompt missing privacy rule');
    if (!await page.locator('#bkFit').isChecked()) throw new Error('stretch dates not offered');
    if (!/Day 1/.test(await page.locator('.bkrow').first().textContent())) throw new Error('flight not on new Day 1');
    await page.locator('#bkFit').uncheck(); if (!/Not in the trip’s dates/.test(await page.locator('.bkrow').first().textContent())) throw new Error('outside dates not shown');
    await page.locator('#bkFit').check();
    if (!/marks the planned stop as booked/.test(await page.locator('.bkrow', { hasText: 'Time Out Market' }).textContent())) throw new Error('planned stop not matched');
    if (!/a saved idea/.test(await page.locator('.bkrow', { hasText: 'Lisboa Plaza Hotel' }).textContent())) throw new Error('hotel in other word order not matched');
    if (!/saved as a new idea/.test(await page.locator('.bkrow', { hasText: 'Clube de Fado' }).textContent())) throw new Error('new place not flagged');
    await page.screenshot({ path: OUT + 'bk1-preview.png' });
    await page.click('#bkAdd'); await page.locator('.bkpanel').waitFor({ state: 'detached' });
    await page.locator('.item', { hasText: 'Flight TP 1350' }).waitFor();
    const t = be.docs.get([...be.docs.keys()].find(k => k.endsWith('/trips/' + tid))).data, its = Object.values(t.items);
    if (t.start !== '2027-09-09' || t.end !== '2027-09-12') throw new Error('dates ' + t.start + ' ' + t.end);
    const fl = its.find(i => /TP 1350/.test(i.text || '')); if (!fl || fl.day !== '2027-09-09' || fl.time !== '18:00' || fl.end !== '20:45' || !fl.booked || fl.conf !== 'ABC123' || fl.icon !== '✈️' || fl.link !== 'https://www.flytap.com/manage') throw new Error('flight ' + JSON.stringify(fl));
    if ([...be.docs.values()].some(d => d.data && d.data.title === 'Lisboa Plaza Hotel' && !d.deleted)) throw new Error('hotel saved twice');
    const hotel = [...be.docs.values()].find(d => d.data && d.data.title === 'Hotel Lisboa Plaza' && !d.deleted); if (!hotel) throw new Error('hotel place');
    const fado = [...be.docs].find(([, d]) => d.data && d.data.title === 'Clube de Fado' && !d.deleted); if (!fado || fado[1].data.kind !== 'Nightlife') throw new Error('new place not saved');
    if (!its.some(i => i.placeId === fado[0].split('/').pop() && i.time === '21:30' && i.end === '23:30' && i.booked && i.link)) throw new Error('fado item');
    const hid = [...be.docs].find(([, d]) => d === hotel)[0].split('/').pop();
    if (t.stays['2027-09-10'] !== hid || t.stays['2027-09-11'] !== hid || t.stays['2027-09-12']) throw new Error('stays ' + JSON.stringify(t.stays));
    if (!its.some(i => i.text === 'Check in: Lisboa Plaza Hotel' && i.day === '2027-09-10' && i.conf === 'HP-99812') || !its.some(i => i.text === 'Check out by 11:00: Lisboa Plaza Hotel' && i.day === '2027-09-12' && !i.time)) throw new Error('check in/out');
    const tom = [...be.docs].filter(([, d]) => d.data && d.data.title === 'Time Out Market' && !d.deleted); if (tom.length !== 1) throw new Error('time out market duplicated: ' + tom.length);
    if (its.filter(i => i.placeId === tom[0][0].split('/').pop()).length !== 1 || !t.items.iTOM.booked) throw new Error('planned stop not booked in place');
    const din = its.find(i => i.placeId === tom[0][0].split('/').pop()); if (!din || din.day !== '2027-09-11' || din.time !== '20:00' || !din.booked || din.link) throw new Error('dinner ' + JSON.stringify(din));
    const tr = its.find(i => /Porto/.test(i.text || '')); const day12 = its.filter(i => i.day === '2027-09-12').sort((a, b) => a.order - b.order);
    if (!/Check out/.test(day12[0].text || '') || day12[1] !== tr) throw new Error('day 12 order ' + day12.map(i => i.text).join(' / '));
    const d11 = its.filter(i => i.day === '2027-09-11').sort((a, b) => a.order - b.order).map(i => i.time); if (d11.join() !== '20:00,21:30') throw new Error('day 11 order ' + d11);
    if (tr.icon !== '🚆') throw new Error('train icon');
    await page.screenshot({ path: OUT + 'bk2-trip.png', fullPage: true });
    /* the same bookings again, from a calendar file: each is already in the trip */
    await act(page, '[data-importbk]');
    await page.setInputFiles('#bkFile', { name: 'trip.ics', mimeType: 'text/calendar', buffer: Buffer.from('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Flight TP 1350\r\nDTSTART:20270909T170000Z\r\nDTEND;TZID=Europe/Lisbon:20270909T204500\r\nLOCATION:London Heathrow\r\nDESCRIPTION:Booking ref ABC123\\, seat 12A\r\n continued\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n') });
    await page.click('#bkGo'); await page.locator('.bkrow').nth(4).waitFor({ timeout: 10000 });
    if (!/Event: Flight TP 1350\nStarts: 2027-09-09 17:00 UTC\nEnds: 2027-09-09 20:45 \(Europe\/Lisbon\)\nWhere: London Heathrow\nDetails: Booking ref ABC123, seat 12Acontinued/.test(be.calls.bookPrompt)) { require('fs').writeFileSync(OUT + 'bkprompt.txt', be.calls.bookPrompt); throw new Error('ics text'); }
    if (await page.locator('.bkdup').count() !== 5) throw new Error('dups: ' + await page.locator('.bkdup').count());
    if (!await page.locator('#bkAdd').isDisabled()) throw new Error('add enabled with all dups');
    if (await page.locator('#bkFit').count()) throw new Error('fit offered again');
    await page.screenshot({ path: OUT + 'bk3-dups.png' });
    await page.click('.bkpanel [data-n]');
    await act(page, '[data-importbk]'); await page.fill('#bkText', 'nothing booked here'); await page.click('#bkGo');
    await page.getByText('No bookings found').waitFor(); await page.click('.bkpanel [data-n]');
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await install(m, be); const mp = await m.newPage(); mp.on('pageerror', e => errors.push('mobile pageerror: ' + e.message));
    await mp.goto(BASE + '#/t/' + tid); await mp.locator('.day').first().waitFor(); await mp.waitForTimeout(300); await mp.screenshot({ path: OUT + 'bk4-m-trip.png' });
    await act(mp, '[data-importbk]'); await mp.screenshot({ path: OUT + 'bk5-m-paste.png' });
    await mp.fill('#bkText', 'more bookings'); await mp.click('#bkGo'); await mp.locator('.bkrow').nth(4).waitFor({ timeout: 10000 }); await mp.screenshot({ path: OUT + 'bk6-m-preview.png' });
    await m.close();
  });
  await step('export to Google Maps', async () => {
    await page.goto(BASE + '#/trips'); await page.locator('.tripcard', { hasText: 'Lisbon weekend' }).click(); await page.waitForURL(/#\/t\//);
    const tid = page.url().match(/#\/t\/([^/?]+)/)[1];
    await page.goto(BASE + '#/t/' + tid + '/map'); await page.click('#toGoogle'); await page.locator('#kmlGo').waitFor({ timeout: 30000 });
    await page.screenshot({ path: OUT + 'k1-panel.png' });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#kmlGo')]);
    if (dl.suggestedFilename() !== 'Lisbon weekend.kml') throw new Error('file name ' + dl.suggestedFilename());
    const kml = require('fs').readFileSync(await dl.path(), 'utf8');
    const ok = await page.evaluate(x => { const d = new DOMParser().parseFromString(x, 'application/xml'); return !d.querySelector('parsererror') && [...d.querySelectorAll('Folder > name')].map(n => n.textContent); }, kml);
    if (!ok) throw new Error('KML does not parse');
    if (!ok.some(n => /^Day 3 · /.test(n)) || !ok.includes('Where you stay')) throw new Error('folders: ' + ok.join(' | '));
    if (/HP-99812|TOM-7|CF-12|clube-de-fado\.example|flytap/.test(kml)) throw new Error('booking details in the file');
    if (!/<name>1\. Time Out Market<\/name>/.test(kml) || !/Booked/.test(kml)) throw new Error('day order / booked missing');
    if (!/<Folder><name>Where you stay<\/name>\n<Placemark><name>Hotel Lisboa Plaza<\/name>[^]*?<coordinates>-?\d+\.\d+,-?\d+\.\d+,0<\/coordinates>/.test(kml)) throw new Error('hotel placemark');
    await page.click('.panel [data-n]');
    await page.goto(BASE + '#/map/Portugal'); await page.click('#toGoogle'); await page.locator('#kmlGo').waitFor({ timeout: 30000 });
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#kmlGo')]);
    const kml2 = require('fs').readFileSync(await dl2.path(), 'utf8');
    if (!/<name>🍽️ Food &amp; drink<\/name>/.test(kml2) || !/<Folder>/.test(kml2)) throw new Error('kinds: ' + kml2.slice(0, 400));
    await page.click('.panel [data-n]');
  });
  await step('shortest route', async () => {
    const B = 'books/bk1234567890/', ts = () => new Date(Date.now() + 120000).toISOString();
    const P = [['rA', 'Stop A', -9.3], ['rB', 'Stop B', -9.2], ['rC', 'Stop C', -9.1], ['rD', 'Stop D', -9.0]];
    for (const [id, title, lng] of P) be.docs.set(B + 'places/' + id, { data: { title, kind: 'Sight', city: 'Lisbon', country: 'Portugal', lat: 38.72, lng, duration: '1 hour', createdAt: Date.now() }, deleted: false, updated_at: ts() });
    be.docs.set(B + 'trips/tRoute', { data: { name: 'Route test', destination: 'Lisbon, Portugal', start: '2027-10-01', end: '2027-10-02', nDays: 2, createdAt: Date.now(), packing: {},
      items: { i1: { day: '2027-10-01', order: 0, placeId: 'rA', time: '' }, i2: { day: '2027-10-01', order: 1, placeId: 'rC', time: '' }, i3: { day: '2027-10-01', order: 2, placeId: 'rB', time: '' }, i4: { day: '2027-10-01', order: 3, placeId: 'rD', time: '' },
        n1: { day: '2027-10-02', order: 0, placeId: 'rD', time: '09:00' }, n2: { day: '2027-10-02', order: 1, placeId: 'rB', time: '' }, n3: { day: '2027-10-02', order: 2, placeId: 'rA', time: '' } } }, deleted: false, updated_at: ts() });
    await page.goto(BASE + '#/t/tRoute'); await page.locator('.item', { hasText: 'Stop C' }).first().waitFor({ timeout: 15000 });
    const hints = page.locator('.routehint'); await hints.first().waitFor();
    if (await hints.count() !== 1) throw new Error('hints: ' + await hints.count());   /* day 2 is already best after its fixed 09:00 start */
    await page.screenshot({ path: OUT + 'r1-hint.png' });
    const order = () => page.locator('.day[data-day="2027-10-01"] .item b').allTextContents();
    await page.click('[data-shortest]'); await page.waitForFunction(() => !document.querySelector('.day[data-day="2027-10-01"] .routehint'));
    const after = await order(); if (after.join() !== 'Stop A,Stop B,Stop C,Stop D' && after.join() !== 'Stop D,Stop C,Stop B,Stop A') throw new Error('order ' + after);
    await page.locator('#toast button', { hasText: 'Undo' }).click(); await page.locator('.routehint').waitFor();
    if ((await order()).join() !== 'Stop A,Stop C,Stop B,Stop D') throw new Error('undo ' + await order());
    await page.goto(BASE + '#/t/tRoute/go/2027-10-01'); await page.locator('.routehint').waitFor();
  });
  await step('trip journal', async () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAHgAAABaEAIAAACs8tn7AAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRP///////wlY99wAAAAHdElNRQfqDAgWExeB2Ew9AAAB70lEQVR42u3dMaoVQRAFUOdRkZgZCN/M9zaomzCewcBIMPjbMhEDwUwEE6sMegsDA5dzVtDBcKmumu7eZp6fX0CImr0f24erlwHn2P69+/rr9v3qZcA5qvd53CQ0IWr2vm/vr14GnKN6bwlNjJqj7zaFpNj+/P385eXbq5cB51g1tIQmxPb76dOPV3P1MuAc1cfcb7ochDApJEr13hKaGDWHhCaHwQpRjL6Jsv18/fHbm6erlwHnqD7GYIUYq22n5CDEattJaEJIaKJUHxKaHEbfRKkx+iZItYQmSI3fRwkioYliU0iU1bZTchBCQhNlte180IRYm0IlByFW205CE0JCE0UNTRSDFaKs20eVHIRwjQFRXGNAlJrDGyvksCkkihMrRJHQRKlx6psgRt9E8WgQUWr2edgUkqLaw5sEqTH6Jki10TdBJDRRqr2CRRCjb6LU7COhibHadhKaEDaFRFltOx80IVZCKzkIYfRNFAlNFL+PEqV6d+qbHG5OIopDskQxWCGK0TdRJDRRXNZIFG07oqy2nQ+aEOvCcyUHIYy+ieJuO6K4fZQoRt9EqdnHNQbEqJHQBKk+jL7JYfRNFC/JEsWJFaJo2xFlte180IRYbTslByGqjb4JYrBClGo3+BNEQhNl1dASmhDeWCHKf5/1HNKSYXTdAAAAAElFTkSuQmCC', 'base64');
    await page.goto(BASE + '#/t/tRoute'); await tabGo(page, 'Journal');
    await page.getByText('Your trip journal').waitFor(); await page.screenshot({ path: OUT + 'j1-empty.png' });
    await page.click('[data-jnew]'); await page.locator('#jText').waitFor();
    if (await page.locator('#jDay').inputValue() !== '2027-10-01') throw new Error('default day ' + await page.locator('#jDay').inputValue());
    await page.click('#jSave'); await page.getByText('Write something or add a photo first').waitFor();
    await page.fill('#jText', 'Sunset from Stop B.\n\nBest pastry of the trip.');
    await page.setInputFiles('#jFiles', [{ name: 'a.png', mimeType: 'image/png', buffer: PNG }, { name: 'b.png', mimeType: 'image/png', buffer: PNG }]);
    if (await page.locator('.jthumb').count() !== 2) throw new Error('thumbs');
    await page.locator('.jthumb .x').nth(1).click(); if (await page.locator('.jthumb').count() !== 1) throw new Error('remove thumb');
    await page.selectOption('#jPlace', 'rB'); await page.screenshot({ path: OUT + 'j2-editor.png' });
    await page.click('#jSave'); await page.locator('.jentry').waitFor(); await page.locator('.jentry .jplace', { hasText: 'Stop B' }).waitFor();
    if ((await page.locator('.jentry .jtext p').count()) !== 2) throw new Error('paragraphs');
    await page.waitForFunction(() => { const i = document.querySelector('.jentry img'); return i && i.naturalWidth > 1; }, null, { timeout: 10000 });
    if (!(await page.locator('.subtabs a', { hasText: 'Journal 1' }).count())) throw new Error('tab count');
    await page.click('[data-jphoto]'); await page.locator('.jview img').waitFor(); await page.keyboard.press('Escape');
    /* from On the day: add another, then "See it" */
    await page.goto(BASE + '#/t/tRoute/go/2027-10-02'); await page.click('.sechead [data-jnew]');
    if (await page.locator('#jDay').inputValue() !== '2027-10-02') throw new Error('day from On the day');
    await page.fill('#jText', 'Rain all morning, so we stayed in.'); await page.click('#jSave');
    await page.locator('#toast button', { hasText: 'See it' }).click(); await page.waitForURL(/journal\?day=2027-10-02/); await page.locator('.jentry', { hasText: 'Rain all morning' }).waitFor();
    if (await page.locator('.jday').count() !== 2) throw new Error('days');
    await page.screenshot({ path: OUT + 'j3-journal.png', fullPage: true });
    /* edit, then share */
    await page.locator('.jentry', { hasText: 'Rain' }).locator('[data-jedit]').click(); await page.fill('#jText', 'Rain all morning, then sun.'); await page.click('#jSave'); await page.getByText('then sun').waitFor();
    await page.goto(BASE + '#/t/tRoute'); await act(page, '[data-sharetrip]'); await page.locator('#shMake').waitFor();
    if (!(await page.getByText('Your journal stays private').count())) throw new Error('share panel journal note');
    await page.click('#shMake'); await page.locator('#shUrl').waitFor(); const url = await page.locator('#shUrl').inputValue(); await page.click('.panel [data-n]');
    const o = await browser.newContext({ viewport: { width: 390, height: 844 } }); await install(o, be, { signedOut: true }); const op = await o.newPage();
    op.on('pageerror', e => errors.push('journal shared pageerror: ' + e.message));
    await op.goto(url); await op.locator('h1', { hasText: 'Route test' }).waitFor();
    if (await op.getByText('Journal').count()) throw new Error('journal shows before it is turned on');
    await page.goto(BASE + '#/t/tRoute/journal'); await page.check('#jShare'); await page.waitForTimeout(400);
    await act(page, '[data-sharetrip]'); await page.locator('#shUrl').waitFor();
    if (!(await page.getByText('the journal and its photos').count())) throw new Error('share panel does not say the journal shows'); await page.click('.panel [data-n]');
    await op.reload(); await op.locator('[data-tab="journal"]').click(); await op.locator('#journalView .jentry').first().waitFor();
    await op.waitForFunction(() => document.querySelectorAll('#journalView img[data-photo]:not([hidden])').length === 1, null, { timeout: 10000 });
    const jt = await op.locator('#journalView').innerText(); if (!jt.includes('then sun') || !jt.includes('Stop B') || /\bYou\b|Luke/.test(jt)) throw new Error('shared journal: ' + jt);
    await op.screenshot({ path: OUT + 'j4-shared.png', fullPage: true });
    await op.locator('[data-tab="plan"]').click(); await op.locator('#planView').waitFor();
    await o.close();
    await page.goto(url); await page.click('#copyTrip'); await page.locator('#cpy').waitFor(); await page.click('#cpy'); await page.waitForURL(/#\/t\/tcopy/);
    await tabGo(page, 'Journal'); await page.getByText('Your trip journal').waitFor();   /* a copy is the plan, not their journal */
    /* delete */
    await page.goto(BASE + '#/t/tRoute/journal');
    await page.locator('.jentry', { hasText: 'then sun' }).locator('[data-jedit]').click(); await page.click('#jDel');
    await page.waitForFunction(() => document.querySelectorAll('.jentry').length === 1);
    const mc = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await install(mc, be, {}); const mp = await mc.newPage();
    await mp.goto(BASE + '#/t/tRoute/journal'); await mp.locator('.jentry').first().waitFor(); await mp.waitForTimeout(800); await mp.screenshot({ path: OUT + 'j5-mobile.png' });
    await mp.click('.jtop [data-jnew]'); await mp.locator('#jText').waitFor(); await mp.screenshot({ path: OUT + 'j6-m-editor.png' }); await mc.close();
  });
  await step('live day', async () => {
    const D = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })(), D2 = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
    const B = 'books/bk1234567890/', ts = () => new Date(Date.now() + 120000).toISOString();
    be.docs.set(B + 'trips/tLive', { data: { name: 'Live test', destination: 'Lisbon, Portugal', start: D, end: D2, nDays: 2, createdAt: Date.now(), packing: {},
      items: { l1: { day: D, order: 0, placeId: 'rA', time: '' }, l2: { day: D, order: 1, placeId: 'rB', time: '11:00', booked: true }, l3: { day: D, order: 2, placeId: 'rC', time: '' } } }, deleted: false, updated_at: ts() });
    const lp = await ctx.newPage(); lp.on('pageerror', e => errors.push('live pageerror: ' + e.message));
    await lp.clock.setFixedTime(new Date(D + 'T09:20:00'));
    await lp.goto(BASE + '#/t/tLive/go'); await lp.locator('.live').waitFor({ timeout: 15000 });
    let txt = await lp.locator('.live').innerText();
    if (!/Now at Stop A/.test(txt) || !/Stop B at 11:00/.test(txt) || !/On time/.test(txt) || !/leave by 10:25/.test(txt)) throw new Error('09:20: ' + txt);
    if ((await lp.locator('.stop h2').innerText()) !== 'Stop A') throw new Error('card at 09:20');
    await lp.screenshot({ path: OUT + 'lv1-now.png' });
    await lp.clock.setFixedTime(new Date(D + 'T10:15:00')); await lp.reload(); await lp.locator('.live').waitFor();
    txt = await lp.locator('.live').innerText(); if (!/Leave in 10 min/.test(txt)) throw new Error('10:15: ' + txt);
    if ((await lp.locator('.stop h2').innerText()) !== 'Stop B') throw new Error('card follows the clock');
    await lp.clock.setFixedTime(new Date(D + 'T10:50:00')); await lp.reload(); await lp.locator('.live.is-late').waitFor();
    txt = await lp.locator('.live').innerText(); if (!/Running 25 min late/.test(txt) || !/leave now/.test(txt)) throw new Error('10:50: ' + txt);
    await lp.screenshot({ path: OUT + 'lv2-late.png' });
    await lp.goto(BASE + '#/t/tLive'); await lp.locator('.livestrip.is-late', { hasText: 'Stop B' }).waitFor();
    await lp.goto(BASE + '#/t/tLive/journal'); await lp.locator('.livestrip').waitFor();
    await lp.goto(BASE + '#/t/tLive/go/' + D2); await lp.waitForTimeout(300); if (await lp.locator('.live').count()) throw new Error('live on another day');
    /* done here moves it on */
    await lp.clock.setFixedTime(new Date(D + 'T09:20:00')); await lp.goto(BASE + '#/t/tLive/go/' + D); await lp.locator('[data-livedone]').click();
    await lp.waitForFunction(() => !document.querySelector('[data-livedone]') && /next/i.test(document.querySelector('.live').innerText));
    if ((await lp.locator('.stop h2').innerText()) !== 'Stop B') throw new Error('card after done');
    /* the end of the day */
    await lp.clock.setFixedTime(new Date(D + 'T19:00:00')); await lp.reload(); await lp.locator('.live').waitFor();
    txt = await lp.locator('.live').innerText(); if (!/That’s the plan for today/i.test(txt)) throw new Error('evening: ' + txt);
    await lp.close();
  });
  await step('leave-time alerts', async () => {
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const D1 = iso(new Date(Date.now() + 864e5)), D2 = iso(new Date(Date.now() + 2 * 864e5));
    const B = 'books/bk1234567890/', ts = () => new Date(Date.now() + 120000).toISOString();
    be.docs.set(B + 'trips/tAlert', { data: { name: 'Alert test', destination: 'Lisbon, Portugal', start: D1, end: D2, nDays: 2, createdAt: Date.now(), packing: {},
      items: { a1: { day: D1, order: 0, placeId: 'rA', time: '' }, a2: { day: D1, order: 1, placeId: 'rB', time: '11:00', booked: true }, a3: { day: D2, order: 0, placeId: 'rC', time: '10:00' }, a4: { day: D2, order: 1, placeId: 'rD', time: '' } } }, deleted: false, updated_at: ts() });
    const ac = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await ac.grantPermissions(['notifications'], { origin: 'http://localhost:8765' }); await install(ac, be, {});
    await ac.addInitScript(() => {   /* the test browser has no push service: stand in for the phone's subscription */
      const make = () => ({ endpoint: 'https://push.test/phone1', options: { applicationServerKey: null }, toJSON(){ return { endpoint: this.endpoint, keys: { p256dh: 'BPhone', auth: 'auth1' } }; }, unsubscribe: async () => { localStorage.removeItem('fakeSub'); return true; } });
      Object.defineProperty(Notification, 'permission', { get: () => localStorage.getItem('fakePerm') || 'default' });
      Notification.requestPermission = async () => { localStorage.setItem('fakePerm', 'granted'); return 'granted'; };
      PushManager.prototype.getSubscription = async () => localStorage.getItem('fakeSub') ? make() : null;
      PushManager.prototype.subscribe = async () => { localStorage.setItem('fakeSub', '1'); return make(); };
    });
    const ap = await ac.newPage(); ap.on('pageerror', e => errors.push('alerts pageerror: ' + e.message));
    await ap.goto(BASE + '#/t/tAlert/go'); await ap.locator('.alertbox #alOn').waitFor({ timeout: 15000 });
    await ap.screenshot({ path: OUT + 'al1-off.png' });
    await ap.click('#alOn'); await ap.locator('.alertbox.on').waitFor();
    await ap.waitForFunction(() => true); for (let i = 0; i < 40 && !(be.push && be.push.alerts.length); i++) await ap.waitForTimeout(100);
    for (let i = 0; i < 60 && !(be.push.alerts.find(x => x.tag === 'tAlert-brief-' + D1) || {}).wx?.text; i++) await ap.waitForTimeout(100);   /* the forecast arrives, then the brief carries it */
    const al = be.push.alerts, mine = al.filter(x => x.tag.startsWith('tAlert-') && !x.tag.includes('-brief-')), briefs = al.filter(x => x.tag.startsWith('tAlert-brief-'));
    if (be.push.subs.length !== 1 || be.push.subs[0].p256dh !== 'BPhone') throw new Error('subscribe ' + JSON.stringify(be.push.subs));
    if (mine.length !== 2) throw new Error('alerts ' + JSON.stringify(mine));
    const b = mine.find(x => x.tag === 'tAlert-a2'), c = mine.find(x => x.tag === 'tAlert-a3');
    const hmOf = x => { const d = new Date(x.at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    if (b.title !== 'Leave in 15 min for Stop B' || hmOf(b) !== '10:10' || !/leave by 10:25/.test(b.body) || !/booked/.test(b.body) || b.url !== '#/t/tAlert/go/' + D1) throw new Error('alert B ' + JSON.stringify(b) + hmOf(b));
    if (c.title !== 'Stop C in 15 min' || hmOf(c) !== '09:45') throw new Error('alert C ' + JSON.stringify(c));
    if (briefs.length !== 2) throw new Error('briefs ' + JSON.stringify(briefs));
    const b1 = briefs.find(x => x.tag === 'tAlert-brief-' + D1), b2 = briefs.find(x => x.tag === 'tAlert-brief-' + D2);
    if (hmOf(b1) !== '08:00' || b1.title !== 'Day 1 in Lisbon: today’s plan' || !b1.body.startsWith('{wx}\n2 stops: Stop A, Stop B 11:00 (booked).') || !/Leave by 10:25 for Stop B\./.test(b1.body) || b1.url !== '#/t/tAlert/go/' + D1) throw new Error('brief 1 ' + JSON.stringify(b1) + hmOf(b1));
    if (!b1.wx || b1.wx.day !== D1 || b1.wx.text !== '🌤️ Mostly clear, 75°/61°' || b1.wx.f !== true || Math.abs(b1.wx.lat - 38.7) > 0.01) throw new Error('brief wx ' + JSON.stringify(b1.wx));
    if (hmOf(b2) !== '08:00' || !/^Last day in Lisbon/.test(b2.title) || !/Last day: check out/.test(b2.body)) throw new Error('brief 2 ' + JSON.stringify(b2));
    const sumTxt = await ap.locator('.alertbox summary').innerText(); if (!/15 min before you leave · morning brief 8:00/.test(sumTxt)) throw new Error('summary ' + sumTxt);
    await ap.click('.alertbox summary'); await ap.locator('.alertbox', { hasText: '2 coming up on this trip.' }).first().waitFor(); await ap.screenshot({ path: OUT + 'al2-on.png' });
    { const n = be.push.schedules; await ap.selectOption('#alBrief', '07:00'); for (let i = 0; i < 40 && be.push.schedules === n; i++) await ap.waitForTimeout(100);
      const x = be.push.alerts.find(a => a.tag === 'tAlert-brief-' + D1); if (!x || hmOf(x) !== '07:00') throw new Error('brief at 7 ' + JSON.stringify(x));
      const m = be.push.schedules; await ap.selectOption('#alBrief', 'off'); for (let i = 0; i < 40 && be.push.schedules === m; i++) await ap.waitForTimeout(100);
      if (be.push.alerts.some(a => a.tag.includes('-brief-'))) throw new Error('brief off'); if (!(await ap.locator('.alertbox', { hasText: 'Turned off.' }).count())) throw new Error('off text');
      const k = be.push.schedules; await ap.selectOption('#alBrief', '08:00'); for (let i = 0; i < 40 && be.push.schedules === k; i++) await ap.waitForTimeout(100); }
    /* a day that starts early gets its brief earlier: 45 minutes before you need to leave */
    { const t0 = be.docs.get(B + 'trips/tAlert'); t0.data = { ...t0.data, items: { ...t0.data.items, a2: { ...t0.data.items.a2, time: '07:30' } } }; t0.updated_at = ts();
      let x; for (let i = 0; i < 100; i++){ x = be.push.alerts.find(a => a.tag === 'tAlert-brief-' + D1); if (x && hmOf(x) !== '08:00') break; await ap.waitForTimeout(100); }
      if (!x || hmOf(x) !== '06:10') throw new Error('early brief ' + JSON.stringify(x) + (x && hmOf(x)));
      const t1 = be.docs.get(B + 'trips/tAlert'); t1.data = { ...t1.data, items: { ...t1.data.items, a2: { ...t1.data.items.a2, time: '11:00' } } }; t1.updated_at = ts();
      for (let i = 0; i < 100 && hmOf(be.push.alerts.find(a => a.tag === 'tAlert-brief-' + D1)) !== '08:00'; i++) await ap.waitForTimeout(100); }
    const n0 = be.push.schedules; await ap.selectOption('#alLead', '30');
    for (let i = 0; i < 40 && be.push.schedules === n0; i++) await ap.waitForTimeout(100);
    if (!be.push.alerts.some(x => x.title === 'Leave in 30 min for Stop B')) throw new Error('lead change');
    /* nothing changed: nothing sent again */
    const n1 = be.push.schedules; await ap.reload(); await ap.locator('.alertbox.on').waitFor(); await ap.waitForTimeout(3500); if (be.push.schedules !== n1) throw new Error('re-sent without a change');
    /* a new booked time is picked up */
    const t = be.docs.get(B + 'trips/tAlert'); t.data = { ...t.data, items: { ...t.data.items, a4: { day: D2, order: 1, placeId: 'rD', time: '15:00' } } }; t.updated_at = ts();
    for (let i = 0; i < 100 && !be.push.alerts.some(x => x.tag === 'tAlert-a4'); i++) await ap.waitForTimeout(100);
    if (!be.push.alerts.some(x => x.tag === 'tAlert-a4')) throw new Error('change not picked up');
    await ap.click('.alertbox summary'); await ap.click('#alTest'); await ap.locator('#toast', { hasText: 'Sent' }).waitFor(); if (be.push.tests !== 1) throw new Error('test');
    await ap.click('#alOff'); await ap.locator('.alertbox #alOn').waitFor(); if (be.push.subs.length || be.push.alerts.length) throw new Error('off');
    await ap.click('#alHide'); await ap.waitForTimeout(300); if (await ap.locator('.alertbox').count()) throw new Error('not now');
    await ac.close();
    /* an iPhone that hasn't added the app to its Home Screen */
    const ic = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
    await install(ic, be, {}); await ic.addInitScript(() => { delete window.PushManager; });
    const ip = await ic.newPage(); await ip.goto(BASE + '#/t/tAlert/go'); await ip.locator('.alertbox', { hasText: 'Add to Home Screen' }).waitFor({ timeout: 15000 });
    await ip.screenshot({ path: OUT + 'al3-iphone.png' }); await ic.close();
  });
  await step('weather', async () => {
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const D1 = iso(new Date(Date.now() + 864e5)), D2 = iso(new Date(Date.now() + 2 * 864e5)), D3 = iso(new Date(Date.now() + 3 * 864e5));
    const B = 'books/bk1234567890/', ts = () => new Date(Date.now() + 120000).toISOString();
    be.wx = { [D1]: { pop: 80, code: 63 }, [D2]: { pop: 50, code: 3 }, [D3]: { pop: 10, code: 0 } };
    be.docs.set(B + 'places/rW', { data: { title: 'Beach W', kind: 'Beach', city: 'Lisbon', country: 'Portugal', lat: 38.70, lng: -9.40, createdAt: Date.now() }, deleted: false, updated_at: ts() });
    be.docs.set(B + 'trips/tWx', { data: { name: 'Weather test', destination: 'Lisbon, Portugal', start: D1, end: D3, nDays: 3, createdAt: Date.now(), packing: {},
      items: { w1: { day: D1, order: 0, placeId: 'rW', time: '' }, w2: { day: D1, order: 1, placeId: 'rA', time: '' }, w3: { day: D2, order: 0, placeId: 'rB', time: '' } } }, deleted: false, updated_at: ts() });
    await page.goto(BASE + '#/t/tWx'); await page.locator('.wx.wet').waitFor({ timeout: 15000 });
    const chips = await page.locator('.dayhead .wx').allInnerTexts(); if (chips.length !== 3 || !/80%/.test(chips[0]) || /💧/.test(chips[2])) throw new Error('chips ' + JSON.stringify(chips));
    const hint = page.locator('.wxhint'); if ((await hint.count()) !== 1) throw new Error('hints ' + await hint.count());
    const ht = await hint.innerText(); if (!/Beach W is outdoors/.test(ht) || !/Day 3 looks drier \(10%\)/.test(ht) || /Stop A/.test(ht)) throw new Error('hint ' + ht);
    await page.screenshot({ path: OUT + 'wx1-plan.png', fullPage: true });
    await page.click('[data-wxmove]'); await page.locator('#toast', { hasText: 'Moved to Day 3' }).waitFor();
    for (let i = 0; i < 40 && be.docs.get(B + 'trips/tWx').data.items.w1.day !== D3; i++) await page.waitForTimeout(100);
    if (be.docs.get(B + 'trips/tWx').data.items.w1.day !== D3) throw new Error('not moved');
    await page.locator('.wxhint').waitFor({ state: 'detached' });
    await page.locator('#toast button', { hasText: 'Undo' }).click(); for (let i = 0; i < 40 && be.docs.get(B + 'trips/tWx').data.items.w1.day !== D1; i++) await page.waitForTimeout(100);
    if (be.docs.get(B + 'trips/tWx').data.items.w1.day !== D1) throw new Error('undo');
    await page.goto(BASE + '#/t/tWx/go/' + D1); await page.locator('.wxline').waitFor();
    const wl = await page.locator('.wxline').innerText(); if (!/Rain/.test(wl) || !/80% chance of rain/.test(wl) || !/rain likely from about 14:00/.test(wl)) throw new Error('line ' + wl);
    if (!/🌧️/.test(await page.locator('.daypick a').first().innerText())) throw new Error('daypick icon');
    const calls = be.wxCalls; await page.reload(); await page.locator('.wxline').waitFor(); await page.waitForTimeout(500); if (be.wxCalls !== calls) throw new Error('not cached');
    await page.screenshot({ path: OUT + 'wx2-go.png' });
  });
  await step('packing for the weather', async () => {
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const P1 = iso(new Date(Date.now() + 5 * 864e5)), P2 = iso(new Date(Date.now() + 6 * 864e5));
    const B = 'books/bk1234567890/', ts = () => new Date(Date.now() + 120000).toISOString();
    be.wx = { ...be.wx, [P1]: { pop: 70, code: 63, max: 22, min: 15 }, [P2]: { pop: 0, code: 0, max: 31, min: 20 } };
    be.docs.set(B + 'places/rP', { data: { title: 'Praia P', kind: 'Beach', city: 'Faro', country: 'Portugal', lat: 37.0, lng: -7.9, createdAt: Date.now() }, deleted: false, updated_at: ts() });
    be.docs.set(B + 'trips/tPk', { data: { name: 'Pack test', destination: 'Faro, Portugal', start: P1, end: P2, nDays: 2, createdAt: Date.now(), items: { p1: { day: P2, order: 0, placeId: 'rP', time: '' } },
      packing: { k1: { text: 'Rain coat', cat: 'Clothes', checked: false, order: 1 } } }, deleted: false, updated_at: ts() });
    await page.goto(BASE + '#/t/tPk'); await page.locator('.subtabs .newdot').waitFor({ timeout: 15000 });
    await tabGo(page, 'Packing'); await page.locator('#phBox').waitFor();
    if (await page.locator('#phBox[open]').count()) throw new Error('suggestions should start folded when the list has items');
    await page.click('#phBox summary'); await page.locator('.packhint li').first().waitFor();
    const rows = async () => (await page.locator('.packhint li').allInnerTexts()).map(x => x.replace(/\s+/g, ' '));
    let r = await rows(); const has = (t, why) => r.some(x => x.startsWith(t) && (!why || why.test(x)));
    if (!has('Umbrella', /Rain likely on Day 1/) || has('Rain jacket') || !has("Swimwear", /Beach: Praia P/) || !has('Sunscreen', /Highs up to 88° · Beach: Praia P/) || !has('Beach towel') || has('Warm jacket')) throw new Error('hints ' + JSON.stringify(r));
    await page.screenshot({ path: OUT + 'pk1-hints.png' });
    const pk = () => Object.values(be.docs.get(B + 'trips/tPk').data.packing).filter(x => x && x.text);
    await page.click('[data-phadd="umbrella"]'); await page.locator('.checks li', { hasText: 'Umbrella' }).waitFor();
    if (!pk().some(x => x.text === 'Umbrella' && x.cat === 'Gear')) throw new Error('umbrella ' + JSON.stringify(pk()));
    if (await page.locator('[data-phadd="umbrella"]').count()) throw new Error('umbrella still suggested');
    await page.click('[data-phno="towel"]'); await page.locator('#toast button', { hasText: 'Undo' }).waitFor(); await page.locator('[data-phno="towel"]').waitFor({ state: 'detached' });
    if (!be.docs.get(B + 'trips/tPk').data.packHide?.towel) throw new Error('hide');
    await page.locator('#toast button', { hasText: 'Undo' }).click(); await page.locator('[data-phno="towel"]').waitFor();
    await page.click('[data-phno="towel"]'); await page.locator('[data-phno="towel"]').waitFor({ state: 'detached' });
    r = await rows(); const left = r.length; await page.click('#phAll'); await page.locator('.packhint li').first().waitFor({ state: 'detached' });
    if (pk().length !== 2 + left) throw new Error('add all ' + pk().length + ' ' + left);
    await page.click('.subtabs a[href="#/t/tPk"]'); await page.waitForTimeout(300); if (await page.locator('.subtabs .newdot').count()) throw new Error('dot stays');
  });
  await step('costs and who owes who', async () => {
    await page.goto(BASE + '#/trips'); await page.locator('.tripcard', { hasText: 'Lisbon weekend' }).click(); await page.waitForURL(/#\/t\//);
    const tid = page.url().match(/#\/t\/([^/?]+)/)[1];
    await page.locator('.subtabs a', { hasText: 'Costs' }).click(); await page.waitForURL(/\/costs$/);
    await page.locator('#whoSetup [data-who]').first().waitFor();
    if (await page.locator('#whoCur').inputValue() !== 'EUR') throw new Error('currency not guessed: ' + await page.locator('#whoCur').inputValue());
    for (const n of ['Sarah', 'Tom']) { await page.fill('#whoName', n); await page.click('#whoAdd button'); }
    await page.click('#whoSave'); await page.locator('#addCost').waitFor();
    await page.click('#addCost'); await page.fill('#cWhat', 'Hotel'); await page.fill('#cAmt', '300'); await page.selectOption('#cCat', 'Stay');
    if (!/100/.test(await page.locator('#cEach').textContent())) throw new Error('each: ' + await page.locator('#cEach').textContent());
    await page.click('.panel button[type=submit]'); await page.locator('.costrow', { hasText: 'Hotel' }).waitFor();
    await page.click('#addCost'); await page.fill('#cWhat', 'Dinner'); await page.fill('#cAmt', '90');
    await page.selectOption('#cBy', { label: 'Sarah' }); await page.locator('[data-sp]', { hasText: 'You' }).click();
    await page.click('.panel button[type=submit]'); await page.locator('.costrow', { hasText: 'Dinner' }).waitFor();
    const owes = (await page.locator('.owes li').allTextContents()).map(x => x.replace(/\s+/g, ' ').trim());
    if (owes.length !== 2 || !/Tom owes You €145/.test(owes[0]) || !/Sarah owes You €55/.test(owes[1])) throw new Error('owes: ' + owes.join(' | '));
    if (!/Costs €390/.test(await page.locator('.subtabs').textContent())) throw new Error('tab total');
    if (!/for Sarah & Tom/.test(await page.locator('.costrow', { hasText: 'Dinner' }).textContent())) throw new Error('split text');
    await page.screenshot({ path: OUT + 'c1-costs.png', fullPage: true });
    await page.locator('[data-settle]').first().click(); await page.click('.panel [data-y]');
    await page.locator('.costrow.settle').waitFor();
    const after = (await page.locator('.owes li').allTextContents()).map(x => x.replace(/\s+/g, ' ').trim());
    if (after.length !== 1 || !/Sarah owes You €55/.test(after[0])) throw new Error('after settle: ' + after.join(' | '));
    if (!/Costs €390/.test(await page.locator('.subtabs').textContent())) throw new Error('payment counted as spending');
    const t = be.docs.get([...be.docs.keys()].find(k => k.endsWith('/trips/' + tid))).data;
    if (t.currency !== 'EUR' || Object.keys(t.people).length !== 3 || Object.keys(t.costs).length !== 3) throw new Error('saved: ' + JSON.stringify({ c: t.currency, p: t.people }));
    /* someone in costs can't be taken off; editing a cost */
    await page.click('#editWho'); if (!await page.locator('.panel [data-who]:disabled').count()) throw new Error('people in costs removable'); await page.click('#whoX');
    await page.locator('.costrow', { hasText: 'Dinner' }).locator('[data-cedit]').click(); await page.fill('#cAmt', '120'); await page.click('.panel button[type=submit]');
    await page.locator('.costrow', { hasText: '€120' }).waitFor();
    await page.screenshot({ path: OUT + 'c2-costs.png', fullPage: true });
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await install(m, be); const mp = await m.newPage(); mp.on('pageerror', e => errors.push('mobile pageerror: ' + e.message));
    await mp.goto(BASE + '#/t/' + tid + '/costs'); await mp.locator('.costrow').first().waitFor(); await mp.screenshot({ path: OUT + 'c3-m-costs.png', fullPage: true });
    await mp.click('#addCost'); await mp.screenshot({ path: OUT + 'c4-m-add.png' });
    await m.close();
  });
  await step('viewer is read only', async () => {
    const be2 = makeBackend({ role: 'viewer' }); for (const [k, v] of be.docs) be2.docs.set(k, v);
    const v = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await install(v, be2); const vp = await v.newPage(); vp.on('pageerror', e => errors.push('viewer pageerror: ' + e.message));
    await vp.goto(BASE + '#/'); await vp.locator('.tile').first().waitFor();
    if (await vp.locator('#quick, [data-fav]').count()) throw new Error('viewer sees write controls');
    await vp.goto(BASE + '#/trips'); await vp.locator('.tripcard').first().click(); await vp.locator('.day').first().waitFor();
    if (await vp.locator('[data-rm], .sidebar, [data-sharetrip]').count()) throw new Error('viewer sees plan controls');
    await v.close();
  });
  await step('no tours without a Viator key', async () => {
    const be3 = makeBackend({ toursOff: true }); for (const [k, v] of be.docs) be3.docs.set(k, v);
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await install(c, be3); const cp = await c.newPage(); cp.on('pageerror', e => errors.push('off pageerror: ' + e.message));
    const pena = [...be.docs].find(([k, v]) => /\/places\//.test(k) && !v.deleted && v.data.title === 'Pena Palace')[0].split('/').pop();
    await cp.goto(BASE + '#/p/' + pena); await cp.locator('h1', { hasText: 'Pena Palace' }).waitFor();
    await cp.waitForTimeout(1500); if (await cp.locator('#tourBox:not([hidden])').count()) throw new Error('tours box shown without a key');
    await cp.goto(BASE + '#/trips'); await cp.locator('.tripcard').first().click(); await cp.locator('.day').first().waitFor();
    if (await cp.locator('[data-daytours]').count()) throw new Error('day tours button shown without a key');
    if (be3.calls.filter(x => String(x).startsWith('tours:')).length !== 1) throw new Error('kept asking after off: ' + be3.calls.filter(x => String(x).startsWith('tours:')).length);
    await c.close();
  });
  console.log('calls:', [...new Set(be.calls)].join(' '));
  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
})();
