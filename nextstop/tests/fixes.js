// Fixes from the UI test report: cost estimate errors, trip matching, sidebar search, photo thumbnails.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const PH = require('./fixtures/photos.json');
  const P = [['pF','Forte de Nossa Senhora da Graça','Elvas','Alentejo','Portugal',38.89,-7.17],['pQ','Quinta da Regaleira','Sintra','Lisbon Region','Portugal',38.80,-9.40],
    ['pG','Grutas de Mira de Aire','Mira de Aire','Centro','Portugal',39.53,-8.68],['pT','Mercato di Testaccio','Rome','Lazio','Italy',41.876,12.475],
    ['pC','Colosseum','Rome','Lazio','Italy',41.890,12.492],['pS',"St. Peter's Basilica",'Vatican City','Vatican City','Vatican City',41.902,12.454],
    ['pL','Lake Garda','Sirmione','Lombardy','Italy',45.49,10.61],['pM','Roman Theatre of Málaga','Málaga','Andalusia','Spain',36.72,-4.42],['pK','Nairobi National Park','Nairobi','Nairobi County','Kenya',-1.37,36.86]];
  P.forEach(([id, t, c, a, co, lat, lng], n) => { be.photos.set('ph' + n, 'data:image/jpeg;base64,' + PH[n % PH.length]);
    be.docs.set(B + 'places/' + id, { data: { title: t, kind: 'Sight', city: c, area: a, country: co, lat, lng, summary: '', photoId: 'ph' + n, createdAt: Date.now() - n }, deleted: false, updated_at: now() }); });
  const trip = (id, name, dest) => be.docs.set(B + 'trips/' + id, { data: { name, destination: dest, maybe: true, items: {}, packing: {}, notes: '', nDays: 0, createdAt: Date.now() }, deleted: false, updated_at: now() });
  trip('tP', 'TEST Portugal', 'TEST Portugal'); trip('tR', 'Rome italy', 'Rome italy'); trip('tI', 'Italy', 'Italy');
  const T = id => be.docs.get(B + 'trips/' + id).data;
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));

  /* Add all: only the trip's own places */
  await p.goto(BASE + '#/t/tP'); await p.locator('#addNear').waitFor({ timeout: 15000 });
  const bar = await p.locator('.claudebar').first().innerText();
  ok(/3 more ideas in Portugal/.test(bar) && /Add all 3/.test(bar), 'TEST Portugal: the banner counts the 3 Portugal places · ' + bar.replace(/\s+/g, ' '));
  await p.locator('#addNear').click(); await p.waitForFunction(() => document.querySelectorAll('.days .item').length >= 3);
  const inP = Object.values(T('tP').items).map(i => i.placeId).sort().join(',');
  ok(inP === 'pF,pG,pQ', 'Add all adds exactly Forte, Grutas and Quinta, not Mercato di Testaccio: ' + inP);
  await p.goto(BASE + '#/t/tR'); await p.locator('#addNear').waitFor();
  const barR = await p.locator('.claudebar').first().innerText();
  ok(/3 more ideas in Rome/.test(barR), 'Rome italy means the city of Rome (with the Vatican next door), not all of Italy · ' + barR.replace(/\s+/g, ' '));
  const near = await p.locator('#addNear').getAttribute('data-ids');
  ok(['pT', 'pC', 'pS'].every(x => near.includes(x)) && !/pL|pM/.test(near), 'Rome: Testaccio, Colosseum and St. Peter’s; not Lake Garda or the Roman Theatre of Málaga: ' + near);
  await p.goto(BASE + '#/t/tI'); await p.locator('#addNear').waitFor();
  const nearI = await p.locator('#addNear').getAttribute('data-ids');
  ok(nearI.split(',').sort().join(',') === 'pC,pL,pT', 'a country trip takes the whole country: ' + nearI);

  /* sidebar: search starts empty on each trip, places elsewhere are folded away */
  await p.goto(BASE + '#/t/tR'); await p.locator('#sbToggle').click(); await p.locator('#ideaQ').fill('colos'); await p.waitForTimeout(200);
  ok(await p.locator('#ideaList .idea').count() === 1, 'the sidebar search filters');
  await p.goto(BASE + '#/t/tI'); await p.locator('#ideaQ').waitFor({ state: 'attached' });
  ok(await p.locator('#ideaQ').inputValue() === '', 'another trip starts with an empty search');
  const rest = p.locator('#sbRest');
  ok(await rest.count() === 1 && !(await rest.evaluate(d => d.open)), 'Everything else is folded: ' + (await rest.locator('summary').innerText().catch(() => '')));
  await p.locator('#sbToggle').click().catch(() => {}); await p.locator('#ideaQ').fill('nairobi'); await p.waitForTimeout(200);
  ok(await p.locator('#ideaList .idea').count() === 1 && /Nairobi/.test(await p.locator('#ideaList').innerText()), 'searching finds places elsewhere too');
  await p.locator('#ideaQ').fill('a'); await p.waitForTimeout(200);
  ok(await p.locator('#sbRest').evaluate(d => d.open), 'a search that matches here and elsewhere opens Everything else');

  /* cost estimate: needs a home city, uses an import, and problems stay on screen */
  await p.goto(BASE + '#/t/tP'); await p.locator('.subtabs a', { hasText: 'Costs' }).click(); await p.locator('#goAI').waitFor();
  ok(/place imports/.test(await p.locator('#gocard').innerText()), 'the card says it uses a place import');
  await p.locator('#goFrom').fill(''); await p.locator('#goAI').click();
  ok(await p.locator('#goErr').isVisible() && /flying from/i.test(await p.locator('#goErr').innerText()), 'no home city: says so in the card');
  ok(await p.evaluate(() => document.activeElement.id) === 'goFrom', 'and puts you in the box');
  const real = be.claude; let sent = null;
  be.claude = body => { sent = body; return [429, { code: 'weekly_limit', message: 'You have used this week’s place imports. They reset on Monday.' }]; };
  await p.locator('#goFrom').fill('New York'); await p.locator('#goAI').click(); await p.locator('#goErr:not([hidden])').waitFor();
  ok(sent && sent.web && sent.import_id, 'the estimate goes to Claude with an import');
  await p.waitForTimeout(3500);
  ok(await p.locator('#goErr').isVisible() && /reset on Monday/.test(await p.locator('#goErr').innerText()), 'a refusal stays in the card, not just a passing toast');
  ok(await p.locator('#goAI').isEnabled() && /Estimate the cost/.test(await p.locator('#goAI').innerText()), 'the button is ready to try again');
  be.claude = real;
  await p.locator('#goAI').click(); await p.locator('#goAmt').waitFor({ timeout: 15000 });
  ok(!!T('tP').budget, 'with imports left, the estimate works');

  /* delete from the ⋯ menu, with Undo */
  await p.goto(BASE + '#/t/tI'); await p.locator('.triptop [data-menu]').click(); await p.locator('[data-deltrip]').click();
  await p.locator('.modal [data-y]').waitFor(); ok(/Delete this plan/.test(await p.locator('.modal h3').innerText()), 'Delete is in the ⋯ menu and asks in the app');
  await p.locator('.modal [data-y]').click(); await p.waitForFunction(() => /#\/plan/.test(location.hash));
  ok(be.docs.get(B + 'trips/tI').deleted, 'the plan is deleted');
  await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForFunction(() => location.hash === '#/t/tI');
  ok(!be.docs.get(B + 'trips/tI').deleted && T('tI').name === 'Italy', 'Undo brings it back');
  /* new plans: tidy names, short placeholder */
  await p.goto(BASE + '#/plan'); await p.locator('#plWhere').waitFor();
  ok(await p.locator('#plWhere').getAttribute('placeholder') === 'Where to?', 'the box says Where to?');
  await p.locator('#plWhere').fill('malaga spain'); await p.locator('#planAdd button[type=submit]').click(); await p.waitForFunction(() => /#\/t\//.test(location.hash));
  const nt = [...be.docs].find(([k, d]) => /trips\//.test(k) && !d.deleted && /laga/i.test(d.data.name || ''));
  ok(nt && nt[1].data.name === 'Málaga Spain', 'a typed plan name is tidied: ' + (nt && nt[1].data.name));

  /* photos: cards get the small copy; the place page the full one */
  be.calls.length = 0;
  const p2 = await ctx.newPage(); p2.on('pageerror', e => errs.push(e.message));
  await p2.goto(BASE + '#/all'); await p2.locator('.grid .card img').first().waitFor({ timeout: 15000 }); await p2.waitForTimeout(2500);
  const full0 = be.calls.filter(c => /^photo_full/.test(c)).length, put = be.calls.filter(c => /^thumb_put/.test(c)).length;
  ok(be.calls.some(c => /^photo_thumb/.test(c)), 'cards ask for the small copy');
  ok(be.thumbs.size >= 9, `photos without one get a small copy saved (${be.thumbs.size} of 9)`);
  const sz = [...be.thumbs.values()].map(t => t.length), big = [...be.photos.values()].map(t => t.length);
  ok(/^data:image\/(webp|jpeg)/.test([...be.thumbs.values()][0]), 'small copies are WebP or JPEG');
  const ctx2 = await b.newContext({ viewport: { width: 1200, height: 900 } }); await install(ctx2, be, {});
  const p3 = await ctx2.newPage(); p3.on('pageerror', e => errs.push(e.message)); be.calls.length = 0;
  await p3.goto(BASE + '#/all'); await p3.locator('.grid .card img').first().waitFor({ timeout: 15000 }); await p3.waitForTimeout(2500);
  const shown = await p3.$$eval('.grid .card img', l => l.filter(i => i.src.startsWith('blob:')).map(i => i.src.length));
  const inline = await p3.$$eval('img', l => l.filter(i => (i.getAttribute('src') || '').length > 2000).length);
  ok(inline === 0, `photos are files in memory, not inline data in the page (${inline} inline)`);
  ok(shown.length >= 5 && !be.calls.some(c => /^photo_full/.test(c)), `the next visitor gets only small copies (${shown.length} shown, no full photos fetched)`);
  ok(await p3.$eval('.grid .card img', i => i.decoding) === 'async', 'card photos decode off the main thread');
  await p3.goto(BASE + '#/p/pC'); await p3.waitForTimeout(1500);
  ok(be.calls.includes('photo_full:ph4'), 'the place page shows the full photo');
  console.log('   sizes: full', big.join('/'), 'small', sz.join('/'));
  ok(!errs.length, 'no page errors ' + errs.join(' | ')); await b.close(); })();
