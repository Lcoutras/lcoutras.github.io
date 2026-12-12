// Opening hours: a stop planned on a day its saved hours say it's closed gets a warning on the Plan tab;
// vague or seasonal hours never do. Also checks the hours reader on real wording from saved places.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const mon = new Date(); mon.setDate(mon.getDate() + 30); mon.setDate(mon.getDate() + (8 - mon.getDay()) % 7);   /* a Monday a month or so ahead */ const tue = new Date(mon); tue.setDate(mon.getDate() + 1);
  const place = (id, title, hours) => be.docs.set(B + 'places/' + id, { data: { title, kind: 'Sight', city: 'Lisbon', country: 'Portugal', lat: 38.7, lng: -9.2, hours, createdAt: Date.now() }, deleted: false, updated_at: now() });
  place('pJ', 'Jerónimos Monastery', 'Tue–Sun 10:00–18:00 (May–Sep), 10:00–17:00 (Oct–Apr); closed Mon, 1 Jan, 25 Dec');
  place('pB', 'Belém Tower', 'Tue–Sun 9:30–18:00');
  place('pM', 'Time Out Market', 'Daily 10am–midnight');
  place('pV', 'Village walk', 'Check locally; varies by season');
  be.docs.get(B + 'places/pJ').data.checkedAt = Date.now() - 400 * 864e5; be.docs.get(B + 'places/pJ').data.basedOn = ['https://example.org/jeronimos'];
  be.docs.get(B + 'places/pB').data.checkedAt = Date.now() - 3 * 864e5;
  be.docs.set(B + 'trips/tL', { data: { name: 'Lisbon', destination: 'Lisbon', start: iso(mon), end: iso(tue), nDays: 2, packing: {}, notes: '', createdAt: Date.now(),
    items: { i1: { placeId: 'pJ', day: iso(mon), order: 0 }, i2: { placeId: 'pM', day: iso(mon), order: 1 }, i3: { placeId: 'pV', day: iso(mon), order: 2 }, i4: { placeId: 'pB', day: iso(tue), order: 0 } } }, deleted: false, updated_at: now() });
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '#/t/tL'); await p.locator('.days .item').first().waitFor({ timeout: 15000 });
  const warns = await p.$$eval('.plan-gap .closed', l => l.map(x => x.textContent));
  ok(warns.length === 1 && /closed on Mondays/.test(warns[0]) && /closed Mon/.test(warns[0]), 'only Jerónimos on the Monday is flagged, quoting its hours · ' + warns.join(' | '));
  const next = await p.evaluate(() => { const li = [...document.querySelectorAll('.days li')]; const i = li.findIndex(x => x.classList.contains('plan-gap') && x.querySelector('.closed')); return li[i + 1] && li[i + 1].textContent; });
  ok(/Jerónimos/.test(next || ''), 'the warning sits right above the stop it is about');
  /* the hours reader itself, taken from app.js (the app keeps it private) */
  const src = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
  const closedDays = new Function(src.match(/const WDAYS[\s\S]*?\nfunction closedDays[\s\S]*?\n}\n/)[0] + '; return closedDays;')();
  const reads = (() => Object.fromEntries([
    ['Tue–Sat 10am–5pm, Sun noon–5pm, closed Mon and some holidays', 'Mon'], ['Wed–Mon 9:30am–4:30pm, closed Tue', 'Tue'], ['Closed Mondays and Tuesdays', 'Mon,Tue'],
    ['Thurs–Sun 6pm–late', 'Mon,Tue,Wed'], ['Daily 10am–4pm', ''], ['Open till sunset', ''], ['Monastery open 9–5', ''],
    ['Mid-Mar to mid-Oct 9:00–19:00; mid-Oct to mid-Mar 9:00–17:00', ''], ['Market roughly Mon–Sat mornings', ''], ['Park 8 a.m. to sunset daily; Nature Center Tue–Sun', ''],
  ].map(([h, want]) => { const got = [...closedDays(h)].sort().map(i => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i]).join(','); return [h, got === want ? 'ok' : 'got ' + got]; })))();
  const wrong = Object.entries(reads).filter(([, v]) => v !== 'ok');
  ok(!wrong.length, 'hours wording is read right, and "sunset", "Monastery", seasons and "roughly" never count as closed days ' + wrong.map(([h, v]) => h + ' → ' + v).join(' | '));
  /* "last checked": fresh, and over six months old */
  await p.goto(BASE + '#/p/pB'); await p.locator('h1').waitFor();
  const hb = await p.locator('dd', { hasText: 'Tue–Sun' }).innerText();
  ok(/checked/.test(hb) && !(await p.locator('.checked.stale').count()), 'fresh hours say when they were checked · ' + hb);
  await p.goto(BASE + '#/p/pJ'); await p.locator('h1').waitFor();
  const srcBox = await p.locator('.sources').innerText();
  ok(await p.locator('.checked.stale').count() === 1 && /Last checked on the web .*a while ago/s.test(srcBox), 'year-old details are marked as possibly out of date · ' + srcBox.replace(/\s+/g, ' ').slice(0, 120));
  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
