// Country › Region › City › Sites, and searching your own places from the box and on every level
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/'; const SHOT = process.env.SHOT;
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const P = [['Colosseum','Sight','Rome','Lazio','Italy'],['Pantheon','Sight','Rome','Lazio','Italy'],['Roscioli','Food & drink','Rome','Lazio','Italy'],['Villa d\'Este','Sight','Tivoli','Lazio','Italy'],
    ['Pizzeria da Michele','Food & drink','Naples','Campania','Italy'],['Path of the Gods','Outdoors','Amalfi','Campania','Italy'],['St. Peter\'s Basilica','Sight','Vatican City','Vatican City','Vatican City'],
    ['Sagrada Família','Sight','Barcelona','Catalonia','Spain'],['Prado Museum','Arts & museums','Madrid','Community of Madrid','Spain']];
  P.forEach(([t, k, c, a, co], n) => be.docs.set(B + 'places/p' + n, { data: { title: t, kind: k, city: c, area: a, country: co, lat: 41, lng: 12, summary: '', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOT ? 2 : 1 });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  const shot = async n => { if(SHOT) await p.screenshot({ path: SHOT + '/' + n + '.png' }); };
  await p.goto(BASE + '#/'); await p.locator('.tile').first().waitFor({ timeout: 15000 });
  ok((await p.locator('.tiles.big .tile b').allInnerTexts()).map(x => x.replace(/^\W+/u, '').trim()).join('|') === 'Italy|Spain|Vatican City', 'home: one tile per country');
  await p.locator('.tile', { hasText: 'Italy' }).click(); await p.locator('h1', { hasText: 'Italy' }).waitFor();
  ok((await p.locator('.tiles .tile b').allInnerTexts()).join('|') === 'Campania|Lazio', 'country: its regions'); await shot('l1-country');
  ok(await p.locator('#q').count() === 1, 'a search box on the country page');
  await p.locator('.tile', { hasText: 'Lazio' }).click(); await p.locator('h1', { hasText: 'Lazio' }).waitFor();
  ok((await p.locator('.tiles .tile b').allInnerTexts()).join('|') === 'Rome|Tivoli', 'region: its cities'); await shot('l2-region');
  await p.locator('.tile', { hasText: 'Rome' }).click(); await p.locator('h1', { hasText: 'Rome' }).waitFor();
  ok(await p.locator('.grid .card').count() === 3, 'city: its 3 sites');
  ok((await p.locator('.crumbs').innerText()).replace(/\s+/g, ' ').includes('Italy › Lazio › Rome'), 'crumbs: All countries › Italy › Lazio › Rome'); await shot('l3-city');
  // search inside a country
  await p.goto(BASE + '#/c/Italy'); await p.locator('#q').waitFor();
  await p.locator('#q').pressSequentially('michele', { delay: 20 }); await p.waitForFunction(() => document.querySelectorAll('.grid .card').length === 1);
  await shot('l4-search-country'); ok(/Naples/.test(await p.locator('.rhead').first().innerText({timeout:3000})), 'searching in Italy shows the site under Naples, no clicking through'); await shot('l4-search-country');
  await p.fill('#q', ''); await p.waitForFunction(() => document.querySelectorAll('.tiles .tile').length === 2);
  // the quick box at home: your regions/cities first
  await p.goto(BASE + '#/'); await p.locator('#qUrl').pressSequentially('rome', { delay: 20 });
  await p.locator('#geoDrop [data-area]').first().waitFor();
  const area = await p.locator('#geoDrop [data-area]').first().innerText();
  ok(/Rome/.test(area) && /3 places/.test(area), 'typing “rome” offers your city Rome (3 places): ' + area.replace(/\s+/g, ' '));
  ok(await p.locator('#geoDrop [data-mine]').count() === 3, 'and your 3 Rome sites'); await shot('l5-box');
  await p.locator('#geoDrop [data-area]').first().click(); await p.locator('h1', { hasText: 'Rome' }).waitFor();
  ok(/#\/c\/Italy\/Lazio\/Rome$/.test(p.url()), 'one tap goes straight to Rome');
  await p.goto(BASE + '#/'); await p.fill('#qUrl', 'lazio'); await p.locator('#geoDrop [data-area]').first().waitFor();
  ok(/Lazio/.test(await p.locator('#geoDrop [data-area]').first().innerText()), '“lazio” offers the region');
  await p.goto(BASE + '#/'); await p.fill('#qUrl', 'vatican'); await p.locator('#geoDrop [data-area]').first().waitFor();
  ok(await p.locator('#geoDrop [data-area]').count() === 1, 'Vatican City shows once, not as country, region and city');
  // See all → results grouped by city
  await p.goto(BASE + '#/'); await p.fill('#qUrl', ''); await p.locator('#qUrl').pressSequentially('sight', { delay: 20 }); await p.locator('#geoDrop [data-mine]').first().waitFor();
  ok(await p.locator('#geoDrop [data-mine]').count() === 5, '“sight” lists your 5 sights'); await shot('l6-sights');
  // Vatican: country with one region and one city goes straight to the sites
  await p.goto(BASE + '#/c/Vatican%20City'); await p.locator('.grid .card').first().waitFor();
  ok(await p.locator('.grid .card').count() === 1 && !(await p.locator('.crumbs').innerText()).includes('Vatican City · Vatican City'), 'Vatican City: straight to its site, no doubled names');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close();
})();
