// Offline: the app opens with no connection, shows the saved copy, keeps changes and sends them when back online.
const { chromium } = require('playwright');
const { makeBackend, install } = require('./mock.js');
const OUT = require('./paths').OUT + 'shots/';
const BASE = 'http://localhost:8765/nextstop/app/';
(async () => {
  const be = makeBackend(); const B = 'books/bk1234567890/';
  const now = Date.now(), ts = () => new Date().toISOString();
  be.docs.set(B + 'places/pA', { data: { title: 'Pena Palace', kind: 'Sight', city: 'Sintra', country: 'Portugal', createdAt: now }, deleted: false, updated_at: ts() });
  be.docs.set(B + 'places/pB', { data: { title: 'Time Out Market', kind: 'Food & drink', city: 'Lisbon', country: 'Portugal', createdAt: now }, deleted: false, updated_at: ts() });
  be.docs.set(B + 'trips/tA', { data: { name: 'Lisbon weekend', destination: 'Lisbon, Portugal', start: '2027-09-10', end: '2027-09-11', nDays: 2, createdAt: now,
    items: { i1: { day: '2027-09-10', order: 0, placeId: 'pA', time: '10:00' }, i2: { day: '2027-09-10', order: 1, placeId: '', text: 'Flight TP 1350', icon: '✈️', time: '18:00', booked: true, conf: 'ABC123' } },
    packing: { k1: { text: 'Passport', checked: false } } }, deleted: false, updated_at: ts() });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await install(ctx, be);
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  const step = async (name, fn) => { try { await fn(); console.log('ok   ', name); } catch (e) { console.log('FAIL ', name, '-', e.message.split('\n')[0]); await page.screenshot({ path: OUT + 'off-fail-' + name.replace(/\W+/g, '-') + '.png' }).catch(() => {}); } };

  await step('online first visit', async () => {
    await page.goto(BASE + '#/t/tA'); await page.locator('.item', { hasText: 'Pena Palace' }).waitFor();
    await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForFunction(async () => (await caches.keys()).length && (await (await caches.open((await caches.keys())[0])).keys()).some(r => /app\.js/.test(r.url)), null, { timeout: 10000 });
    await page.goto(BASE + '#/trips'); await page.locator('.tripcard').first().waitFor(); await page.waitForTimeout(2000);   /* the copy is saved 1.5s after changes */
  });
  await step('opens offline', async () => {
    be.offline = true; await ctx.setOffline(true);
    await page.reload(); await page.locator('.tripcard', { hasText: 'Lisbon weekend' }).waitFor({ timeout: 15000 });
    await page.locator('.svnet', { hasText: 'Offline' }).waitFor();
    await page.screenshot({ path: OUT + 'off1-trips.png' });
    await page.locator('.tripcard').first().click(); await page.locator('.item', { hasText: 'Flight TP 1350' }).waitFor(); if (await page.locator('[data-daytours]').count()) throw new Error('tours shown offline');
    if (await page.locator('[data-importbk]').count()) throw new Error('Claude button shown offline');
    await page.screenshot({ path: OUT + 'off2-trip.png' });
  });
  await step('change offline', async () => {
    await page.locator('[data-addnote]').first().click(); await page.locator('.daynote:not([hidden]) input').first().fill('Dinner 20:30'); await page.locator('.daynote:not([hidden]) button').first().click();
    await page.locator('.item', { hasText: 'Dinner' }).waitFor();
    await page.locator('.svnet', { hasText: '1 change' }).waitFor();
    await page.goto(BASE + '#/t/tA/pack'); await page.getByText('Passport').click(); await page.locator('.svnet', { hasText: '2 changes' }).waitFor();
    await page.screenshot({ path: OUT + 'off3-pack.png' });
  });
  await step('survives a reload offline', async () => {
    await page.reload(); await page.goto(BASE + '#/t/tA'); await page.locator('.item', { hasText: 'Dinner' }).waitFor({ timeout: 15000 });
    await page.locator('.svnet', { hasText: '2 changes' }).waitFor();
  });
  await step('back online: changes sent', async () => {
    be.offline = false; await ctx.setOffline(false);
    await page.getByText('Back online').waitFor({ timeout: 15000 });
    await page.locator('.svnet').waitFor({ state: 'detached' });
    const t = be.docs.get(B + 'trips/tA').data;
    if (!Object.values(t.items).some(i => i && /Dinner/.test(i.text || ''))) throw new Error('note not sent');
    if (!Object.values(t.packing).some(x => x && x.checked)) throw new Error('packing not sent');
    await page.locator('[data-importbk]').waitFor({ state: 'attached', timeout: 10000 });
  });
  await step('a change from someone else arrives', async () => {
    be.docs.set(B + 'trips/tA', { ...be.docs.get(B + 'trips/tA'), data: { ...be.docs.get(B + 'trips/tA').data, name: 'Lisbon long weekend' }, updated_at: new Date(Date.now() + 5000).toISOString() });
    await page.locator('h1', { hasText: 'Lisbon long weekend' }).waitFor({ timeout: 15000 });
  });
  await step('expired sign-in offline is not a sign-out', async () => {
    await ctx.addInitScript(() => { const s = JSON.parse(localStorage.getItem('ns:session') || '{}'); s.expires_at = Date.now() - 1000; localStorage.setItem('ns:session', JSON.stringify(s)); });
    be.offline = true; await ctx.setOffline(true);
    await page.reload(); await page.locator('.svnet', { hasText: 'Offline' }).waitFor({ timeout: 15000 });
    if (await page.locator('#svScreen').count()) throw new Error('sign-in screen shown');
    be.offline = false; await ctx.setOffline(false);
  });
  console.log('errors:', errors.length ? errors.join(' | ') : 'none');
  await browser.close();
})();
