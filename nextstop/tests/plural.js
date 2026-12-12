const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const P = [['Belém Tower','Sight','Lisbon','Lisbon Region','Portugal'],['Torre de Clérigos tower','Sight','Porto','Norte','Portugal'],['Time Out Market','Food & drink','Lisbon','Lisbon Region','Portugal'],
    ['Fushimi Inari Shrine','Sight','Kyoto','Kyoto Prefecture','Japan'],['Kinkaku-ji temple','Sight','Kyoto','Kyoto Prefecture','Japan'],['Golden Gate Bridge','Sight','San Francisco','California','United States'],
    ['Mercado de San Miguel','Food & drink','Madrid','Community of Madrid','Spain'],['Lagos city','Beach','Lagos','Algarve','Portugal']];
  P.forEach(([t, k, c, a, co], n) => be.docs.set(B + 'places/p' + n, { data: { title: t, kind: k, city: c, area: a, country: co, lat: 38, lng: -9, summary: '', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '#/'); await p.locator('.tile').first().waitFor({ timeout: 15000 });
  const mine = async q => { await p.fill('#qUrl', ''); await p.locator('#qUrl').pressSequentially(q, { delay: 15 }); await p.waitForTimeout(500);
    return (await p.locator('#geoDrop [data-mine] b').allInnerTexts()); };
  const cases = [['sights', 5], ['sight', 5], ['towers', 2], ['temples', 1], ['shrines', 1], ['bridges', 1], ['markets', 1], ['cities', 1], ['towers lisbon', 1], ['kyoto temples', 1]];
  for (const [q, n] of cases) { const r = await mine(q); ok(r.length === n, `“${q}” → ${r.length} (${r.join(', ')})`); }
  await p.goto(BASE + '#/c/Japan'); await p.locator('#q').pressSequentially('temples', { delay: 15 }); await p.waitForTimeout(600);
  ok(await p.locator('.grid .card').count() === 1, 'the search on a country page understands “temples” too');
  ok(!errs.length, 'no page errors ' + errs.join(' | ')); await b.close(); })();
