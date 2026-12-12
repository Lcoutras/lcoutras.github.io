// When can I go?
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/', OUT = require('./paths').OUT + 'shots/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const P = [['pBelem', 'Belém Tower', 'Sight', 'Lisbon', '$'], ['pJero', 'Jerónimos Monastery', 'Sight', 'Lisbon', '$$'], ['pPena', 'Pena Palace', 'Sight', 'Sintra', '$$'], ['pTOM', 'Time Out Market', 'Food & drink', 'Lisbon', '$$']];
  P.forEach(([id, title, kind, city, cost], n) => be.docs.set(B + 'places/' + id, { data: { title, kind, city, area: city, country: 'Portugal', cost, duration: '2 hours', createdAt: Date.now() - n }, deleted: false, updated_at: now() }));
  be.docs.set(B + 'trips/tL', { data: { name: 'Lisbon', destination: 'Lisbon', start: '', end: '', nDays: 4, maybe: true, packing: {}, notes: '', createdAt: Date.now(), items: Object.fromEntries(P.map(([id], i) => ['i' + i, { day: '', order: i, placeId: id }])) }, deleted: false, updated_at: now() });
  be.docs.set(B + 'trips/tR', { data: { name: 'Rome in spring', destination: 'Rome, Italy', start: plus(40), end: plus(44), nDays: 5, packing: {}, notes: '', createdAt: Date.now() - 5, items: {},
    budget: { cur: 'USD', people: 1, flights: 900, night: 140, food: 80, around: 20, fun: 40, other: 0 } }, deleted: false, updated_at: now() });
  const T = id => be.docs.get(B + 'trips/' + id).data, M = () => (be.docs.get('users/11111111-2222-3333-4444-555555555555/money/' + be.BOOK) || {}).data;
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.grantPermissions(['notifications'], { origin: 'http://localhost:8765' }); await install(ctx, be, {});
  await ctx.addInitScript(() => { const make = () => ({ endpoint: 'https://push.test/phone1', options: { applicationServerKey: null }, toJSON(){ return { endpoint: this.endpoint, keys: { p256dh: 'BPhone', auth: 'auth1' } }; }, unsubscribe: async () => true });
    localStorage.setItem('fakeSub', '1'); localStorage.setItem('ns:pushOn:11111111-2222-3333-4444-555555555555', '"1"'); Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    PushManager.prototype.getSubscription = async () => make(); PushManager.prototype.subscribe = async () => make(); });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '#/t/tL'); await p.locator('.subtabs a', { hasText: 'Costs' }).waitFor({ timeout: 15000 });
  ok(true, 'a plan with no costs has a Costs tab');
  await p.locator('.subtabs a', { hasText: 'Costs' }).click(); await p.locator('#gocard').waitFor();
  ok(await p.locator('#whoSetup').count() === 0 && await p.locator('#startCosts').count() === 1, 'a plan starts with When can I go?, not the who’s-sharing setup');
  await p.locator('#goAI').waitFor(); await p.locator('#goFrom').fill('Boston'); await p.locator('#goPpl').fill('2');
  await p.screenshot({ path: OUT + 'money-1.png' });
  await p.locator('#goAI').click(); await p.locator('#goAmt').waitFor({ timeout: 15000 });
  const bud = T('tL').budget; ok(bud && bud.flights === 1400 && bud.people === 2 && bud.est && Array.isArray(bud.months) && Math.abs(bud.months.reduce((a, f) => a + f, 0) / 12 - 1) < 0.02, 'the estimate is saved on the plan, months around 1');
  ok(/Boston/.test(be.calls.estimate) && /4 days, 3 nights/.test(be.calls.estimate) && /Pena Palace/.test(be.calls.estimate), 'Claude gets the home city, the length and the places');
  const total = await p.locator('.gocost b').first().innerText(); ok(/About \$/.test(total), 'shows the total: ' + total + ' · ' + await p.locator('.gocost small').first().innerText());
  await p.screenshot({ path: OUT + 'money-2.png' });
  await p.locator('#goAmt').fill('100'); await p.locator('#goHave').fill('300'); await p.locator('#goSave button[type=submit]').click();
  await p.locator('.goans').waitFor(); const ans = await p.locator('.goans').innerText(); ok(/You can go from/.test(ans), 'the answer is a date: ' + ans);
  const m = M(); ok(m && m.trips.tL.amt === 100 && m.trips.tL.log.base.amt === 300 && m.trips.tL.first, 'savings go to your private doc, with the first date');
  ok(!JSON.stringify(T('tL')).includes('"amt"'), 'nothing about your savings on the shared plan');
  const lines = await p.locator('#gocard p.small').allInnerTexts(); console.log('    ', lines.join(' | ')); ok(lines.some(l => /Or wait until/.test(l)), 'offers a cheaper month');
  await p.screenshot({ path: OUT + 'money-3.png' });
  /* the date must be the first one where saved ≥ that month's share */
  { const Bd = T('tL').budget, need = m => ((Bd.flights + Bd.night * 3) * Bd.months[m] + (Bd.food + Bd.around + Bd.fun) * 4 + Bd.other) / 2; let first = null;
    for(let i = 0; i < 1500 && !first; i++){ const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i); const have = 300 + 100 * (Math.floor(i / 7) + 1); if(have >= need(d.getMonth()) - 0.5) first = iso(d); }
    ok(first === M().trips.tL.first, `the date is the first day you have that month’s share: ${first} vs ${M().trips.tL.first}`); }
  const before = ans;
  await p.locator('#goAdd').click(); await p.locator('#gaAmt').fill('600'); await p.locator('.panel button[type=submit]').click();
  await p.waitForTimeout(500); const tt = await p.locator('#toast').innerText(); ok(/Added \$600 · you can go from/.test(tt), 'adding savings says the new date: ' + tt);
  const after = await p.locator('.goans').innerText(); ok(after !== before, 'the date moves earlier: ' + after);
  ok(await p.locator('#gocard', { hasText: 'Ahead of plan' }).count() === 1, 'says you’re ahead of plan');
  await p.screenshot({ path: OUT + 'money-4.png' });
  await p.locator('#toast button', { hasText: 'Undo' }).click(); await p.waitForTimeout(400);
  ok(Object.keys(M().trips.tL.log).length === 1 && (await p.locator('.goans').innerText()) === before, 'Undo takes it back off');
  /* a bill due later */
  await p.locator('#startCosts').click(); await p.locator('#whoSave').waitFor(); await p.locator('#whoSave').click(); await p.locator('#addCost').waitFor();
  await p.locator('#addCost').click(); await p.locator('#cWhat').fill('Hotel balance'); await p.locator('#cAmt').fill('2000'); await p.locator('#cCat').selectOption('Stay');
  await p.locator('#cUnpaid').check(); await p.locator('#cDue').fill(plus(15)); await p.locator('.panel button[type=submit]').click(); await p.locator('.duebox').waitFor();
  ok(/Still to pay · \$2,000/.test(await p.locator('.duebox h3').innerText()), 'it’s under Still to pay');
  ok(/\$0/.test(await p.locator('.ctotal b').innerText()), 'not counted as spent yet');
  ok(await p.locator('#gocard', { hasText: 'Hotel balance is due' }).count() === 1, 'warns you won’t have it by the due date: ' + (await p.locator('#gocard p.small', { hasText: 'due' }).allInnerTexts()).join(''));
  ok(/booked/.test(await p.locator('.gobreak li', { hasText: 'Stay' }).textContent()), 'the booking replaces the stay guess');
  await p.screenshot({ path: OUT + 'money-5.png', fullPage: true });
  await p.locator('[data-cpaid]').click(); await p.waitForTimeout(500);
  ok(await p.locator('.duebox').count() === 0 && /\$2,000/.test(await p.locator('.ctotal b').innerText()) && T('tL').costs && Object.values(T('tL').costs)[0].unpaid === false, 'Paid moves it to spent');
  /* Planning card, and Make it a trip with the date */
  ok(T('tL').maybe === false, 'the hotel booking moved the plan to Booked');
  { const d = be.docs.get(B + 'trips/tL'); d.data.maybe = true; d.data.keepPlanning = true; d.updated_at = now(); }   /* back to Planning for the rest */
  await p.goto(BASE + '#/trips'); await p.locator('.plancard').first().waitFor(); await p.waitForTimeout(300);
  const card = await p.locator('.plancard .gomini').innerText(); ok(/About \$.* each · go from/.test(card), 'the plan card says the cost and when: ' + card);
  await p.goto(BASE + '#/t/tL/costs'); await p.locator('[data-official][data-go]').waitFor(); const go = await p.locator('[data-official][data-go]').getAttribute('data-go');
  await p.locator('[data-official][data-go]').click(); await p.locator('#tStart').waitFor();
  const s0 = await p.locator('#tStart').inputValue(), e0 = await p.locator('#tEnd').inputValue();
  ok(s0 === go && e0 === iso(new Date(new Date(go + 'T12:00').getTime() + 3 * 864e5)), `Make it a trip fills in the dates: ${s0} – ${e0}`);
  /* a dated trip: will you have it in time? */
  be.docs.set('users/11111111-2222-3333-4444-555555555555/money/' + be.BOOK, { data: { ...M(), trips: { ...M().trips, tR: { every: 'week', amt: 100, next: plus0(), log: { base: { amt: 500, day: plus0(), base: true } }, remind: true } } }, deleted: false, updated_at: now() });
  function plus0(){ return plus(0); }
  await p.goto(BASE + '#/t/tR/costs'); await p.waitForTimeout(4600); await p.locator('.goans').waitFor({ timeout: 8000 });
  const ra = await p.locator('.goans').innerText(), rs = await p.locator('#gocard > p.muted').first().innerText().catch(() => '');
  ok(/short by/.test(ra) && /Put aside \$\d[\d,]* a week to be ready in time/.test(rs), 'a dated trip says what to put aside each week: ' + ra + ' · ' + rs);
  ok(await p.locator('#goRemind').isChecked(), 'Remind me on payday shows when alerts are on');
  for(let i = 0; i < 50 && !be.push.alerts.some(a => /^💰 Payday/.test(a.title)); i++) await p.waitForTimeout(100);
  const al = be.push.alerts.filter(a => /Payday|due/.test(a.title));
  ok(al.length >= 2 && al.some(a => /Payday: \$100 towards Rome/.test(a.title) && a.url === '#/t/tR/costs' && new Date(a.at).getHours() === 9), 'payday reminders go to the alerts: ' + al.map(a => a.at.slice(0, 10) + ' ' + a.title).join(' / '));
  await p.screenshot({ path: OUT + 'money-6.png' });
  /* compare */
  await p.goto(BASE + '#/compare/tL,tR'); await p.locator('table.cmp').waitFor(); ok(/About \$/.test(await p.locator('tr', { hasText: '💰 Cost' }).innerText()), 'Compare has a cost row');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close(); })();
