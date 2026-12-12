// Travel documents test (phone)
const { chromium } = require('playwright'); const fs = require('fs'); const { makeBackend, install } = require('./mock.js');
const SP = require('./paths').OUT; const OUT = SP + 'tut/'; const BASE = 'https://lcoutras.github.io/nextstop/app/';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const day = n => iso(new Date(Date.now() + n * 864e5));
const now = () => new Date().toISOString();
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
fs.writeFileSync(SP + 'Boarding_pass-LIS.pdf', PDF);
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
async function setup(b, be){
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA, serviceWorkers: 'block' });
  await ctx.route(/^https:\/\/lcoutras\.github\.io\//, async r => { const u = new URL(r.request().url()); const res = await fetch('http://localhost:8765' + u.pathname);
    r.fulfill({ status: res.status, contentType: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }); });
  await install(ctx, be, {});
  const page = await ctx.newPage(); page.on('pageerror', e => console.log('pageerror', e.message)); page.on('dialog', d => d.accept());
  return { ctx, page };
}
const trip = (BOOK, extra) => ({ data: { name: 'Lisbon long weekend', destination: 'Lisbon, Portugal', start: day(0), end: day(2), nDays: 3, packing: {}, notes: '', createdAt: Date.now(),
  items: { a1: { day: day(0), order: 0, placeId: 'pBelem', time: '' } }, ...extra }, deleted: false, updated_at: now() });
const place = { data: { title: 'Belém Tower', kind: 'Sight', lat: 38.69, lng: -9.21, city: 'Lisbon', country: 'Portugal', createdAt: Date.now() }, deleted: false, updated_at: now() };

(async () => {
  const b = await chromium.launch();
  { // a contributor adds, opens, sees on the day, deletes
    const be = makeBackend(); const BOOK = be.BOOK;
    be.docs.set(`books/${BOOK}/places/pBelem`, place); be.docs.set(`books/${BOOK}/trips/tLis`, trip(BOOK));
    const { ctx, page } = await setup(b, be);
    await page.goto(BASE + '#/t/tLis'); await page.locator('.triptop').waitFor({ timeout: 15000 });
    await page.click('.triptop [data-menu]'); await page.click('[data-docs]');
    await page.locator('#dcList').waitFor(); ok(/Keep passports/.test(await page.locator('#dcList').innerText()), 'empty panel explains what it is for');
    await page.setInputFiles('#dcFile', SP + 'Boarding_pass-LIS.pdf');
    ok(await page.inputValue('#dcName') === 'Boarding pass LIS', 'name comes from the file');
    ok(await page.inputValue('#dcDay') === day(0), 'day defaults to today during the trip');
    await page.fill('#dcName', 'Boarding pass'); await page.click('#dcGo');
    await page.locator('.doclist li').first().waitFor();
    const meta = () => be.docs.get(`books/${BOOK}/trips/tLis`).data.files || {};
    const m1 = Object.values(meta())[0];
    ok(be.files.size === 1 && m1 && m1.type === 'pdf' && m1.day === day(0) && m1.name === 'Boarding pass', 'PDF stored and listed in the trip');
    ok([...be.files.values()][0].data.startsWith('data:application/pdf;base64,'), 'stored as a PDF');
    await page.setInputFiles('#dcFile', require('./paths').FIX + 'sunset.jpg'); await page.fill('#dcName', 'Passport'); await page.selectOption('#dcDay', ''); await page.click('#dcGo');
    await page.waitForFunction(() => document.querySelectorAll('.doclist li').length === 2);
    const m2 = Object.values(meta()).find(f => f.name === 'Passport');
    ok(be.files.size === 2 && m2.type === 'image' && m2.day === '', 'photo stored with no day');
    await page.waitForTimeout(500); await page.screenshot({ path: OUT + 'dc1-panel.png' });
    await page.locator('.docopen').first().click(); await page.locator('.docview iframe.docpdf').waitFor();
    ok(await page.locator('.docview a[download]').getAttribute('download') === 'Boarding pass.pdf', 'PDF opens, with Save as Boarding pass.pdf');
    await page.locator('.docview [data-n]').click();
    await page.locator('.docopen').nth(1).click(); await page.locator('.docview img').waitFor();
    ok(await page.locator('.docview img').evaluate(i => i.complete && i.naturalWidth > 1), 'photo opens');
    await page.waitForTimeout(400); await page.screenshot({ path: OUT + 'dc2-photo.png' }); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    // On the day
    await page.goto(BASE + '#/t/tLis/go'); await page.locator('.docsday').waitFor({ timeout: 10000 });
    const dd = await page.locator('.docsday').innerText();
    ok(/For today/.test(dd) && /Boarding pass/.test(dd) && !/Passport/.test(dd), 'On the day shows only today’s documents');
    await page.waitForTimeout(400); await page.screenshot({ path: OUT + 'dc3-today.png' });
    // offline after a reload: still opens (kept on this phone)
    await page.reload(); await page.locator('.docsday').waitFor({ timeout: 10000 });
    be.offline = true; const gets = be.calls.filter(c => /^file_get/.test(c)).length;
    await page.locator('.docsday [data-doc]').click(); await page.locator('.docview iframe.docpdf').waitFor({ timeout: 5000 });
    ok(be.calls.filter(c => /^file_get/.test(c)).length === gets, 'opens with no signal from this phone’s copy');
    await page.keyboard.press('Escape');
    // deleting offline says it needs a connection and keeps it
    await page.click('.triptop [data-menu]'); await page.click('[data-docs]'); await page.locator('.doclist').waitFor();
    await page.locator('[data-del]').nth(1).click(); await page.waitForTimeout(800);
    ok(be.files.size === 2 && Object.keys(meta()).length === 2, 'offline delete changes nothing');
    be.offline = false; await page.locator('[data-del]').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('.doclist li').length === 1);
    ok(be.files.size === 1 && Object.keys(meta()).length === 1, 'delete removes file and listing');
    await page.keyboard.press('Escape');
    // the share link never has them
    be.shares.set(BOOK + '/tLis', 'filescode000000001');
    const o = await b.newContext({ viewport: { width: 390, height: 844 } });
    await o.route(/^https:\/\/lcoutras\.github\.io\//, async r => { const u = new URL(r.request().url()); const res = await fetch('http://localhost:8765' + u.pathname);
      r.fulfill({ status: res.status, contentType: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) }); });
    await install(o, be, { signedOut: true }); const op = await o.newPage();
    await op.goto(BASE + 'trip.html?c=filescode000000001'); await op.waitForTimeout(2500);
    ok(/Lisbon/.test(await op.content()) && !/Boarding pass/.test(await op.content()), 'trip link: no documents');
    await o.close();
    // deleting the trip deletes its files
    await page.goto(BASE + '#/t/tLis/edit'); await page.locator('#tDel').click(); await page.locator('.modal [data-y]').click(); await page.waitForURL(/#\/trips/);
    await page.waitForTimeout(500); ok(be.files.size > 0, 'documents wait while Undo is offered');
    await page.waitForTimeout(7500); ok(be.files.size === 0, 'deleting the trip deletes its documents once Undo has passed');
    await ctx.close();
  }
  { // a viewer; a trip two days away fetches its documents ahead
    const be = makeBackend({ role: 'viewer' }); const BOOK = be.BOOK;
    be.docs.set(`books/${BOOK}/places/pBelem`, place);
    be.docs.set(`books/${BOOK}/trips/tLis`, trip(BOOK, { start: day(2), end: day(4), items: { a1: { day: day(2), order: 0, placeId: 'pBelem', time: '' } }, files: { fabc1234: { name: 'Insurance', type: 'pdf', size: 1000, day: '', at: 1 } } }));
    be.files.set('fabc1234', { trip: 'tLis', data: 'data:application/pdf;base64,' + Buffer.from(PDF).toString('base64') });
    const { ctx, page } = await setup(b, be);
    await page.goto(BASE + '#/t/tLis'); await page.locator('.triptop').waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
    ok(be.calls.includes('file_get:fabc1234'), 'fetched ahead, two days before the trip');
    await page.click('.triptop [data-menu]'); ok(/Travel documents \(1\)/.test(await page.locator('[data-docs]').innerText()), 'viewer sees the count');
    await page.click('[data-docs]'); await page.locator('.doclist').waitFor();
    ok(await page.locator('#dcAdd, [data-del]').count() === 0, 'viewer can’t add or delete');
    await page.locator('.docopen').click(); await page.locator('.docview iframe').waitFor(); ok(true, 'viewer can open');
    await ctx.close();
  }
  { // a contributor's trip a month away: nothing fetched ahead, and no documents means no menu count
    const be = makeBackend(); const BOOK = be.BOOK;
    be.docs.set(`books/${BOOK}/places/pBelem`, place);
    be.docs.set(`books/${BOOK}/trips/tLis`, trip(BOOK, { start: day(30), end: day(32), items: {}, files: { fabc1234: { name: 'Insurance', type: 'pdf', size: 1000, day: '', at: 1 } } }));
    be.files.set('fabc1234', { trip: 'tLis', data: 'data:application/pdf;base64,AAAA' });
    const { ctx, page } = await setup(b, be);
    await page.goto(BASE + '#/t/tLis'); await page.locator('.triptop').waitFor({ timeout: 15000 }); await page.waitForTimeout(800);
    ok(!be.calls.some(c => /^file_get/.test(c)), 'a month away: nothing fetched yet');
    await ctx.close();
  }
  await b.close();
})();
