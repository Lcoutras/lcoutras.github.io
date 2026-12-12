// Group planning: votes (want to go / not for me) and comments on a place, the badges on cards,
// most-wanted first in a trip's ideas, and read-only for viewers.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
const MARY = 'u-mary-0000';
(async () => { const be = makeBackend(); const B = `books/${be.BOOK}/`; const now = () => new Date().toISOString();
  for (const [k] of [...be.docs]) if (/\/(places|trips)\//.test(k)) be.docs.delete(k);
  const place = (id, title, extra) => be.docs.set(B + 'places/' + id, { data: { title, kind: 'Sight', city: 'Lisbon', area: 'Lisbon Region', country: 'Portugal', lat: 38.7, lng: -9.1, createdAt: Date.now(), ...extra }, deleted: false, updated_at: now() });
  place('pA', 'Belém Tower'); place('pB', 'Jerónimos Monastery', { votes: { [MARY]: 1 }, comments: { m1: { by: MARY, text: 'Go early, the line gets long', at: Date.now() - 864e5 } } });
  place('pC', 'Time Out Market', { votes: { [MARY]: -1 } });
  be.docs.set(B + 'trips/tL', { data: { name: 'Lisbon', destination: 'Lisbon', maybe: true, items: {}, packing: {}, notes: '', nDays: 0, createdAt: Date.now() }, deleted: false, updated_at: now() });
  const D = id => be.docs.get(B + 'places/' + id).data;
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  await install(ctx, be, {}); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));

  /* Cards show the votes and comments */
  await p.goto(BASE + '#/all'); await p.locator('.grid .card').first().waitFor({ timeout: 15000 });
  const card = await p.locator('.card', { hasText: 'Jerónimos' }).innerText();
  ok(/👍 1/.test(card) && /💬 1/.test(card), 'the card shows 👍 1 and 💬 1 · ' + card.replace(/\s+/g, ' ').slice(-40));

  /* The place page: Mary's vote and comment, then mine */
  await p.goto(BASE + '#/p/pB'); await p.locator('#talk').waitFor();
  let talk = await p.locator('#talk').innerText();
  ok(/Mary wants to go/.test(talk) && /Go early/.test(talk), 'shows who wants to go and their comment · ' + talk.replace(/\s+/g, ' ').slice(0, 120));
  await p.locator('[data-vote="1"]').click(); await p.waitForFunction(() => /You and Mary want to go/.test(document.querySelector('#talk').innerText));
  ok(D('pB').votes[MARY] === 1 && D('pB').votes[be.UID || '11111111-2222-3333-4444-555555555555'] === 1, 'my vote is saved next to Mary’s, not over it');
  await p.locator('[data-vote="-1"]').click(); await p.waitForFunction(() => /would skip it/.test(document.querySelector('#talk').innerText));
  ok(Object.values(D('pB').votes).sort().join(',') === '-1,1', 'switching to 👎 replaces my vote only');
  await p.locator('[data-vote="-1"]').click(); await p.waitForFunction(() => !/You would skip/.test(document.querySelector('#talk').innerText));
  ok(Object.keys(D('pB').votes).length === 1, 'tapping my vote again takes it back');
  await p.fill('#cText', 'Book the combined ticket'); await p.click('#cForm button[type=submit]');
  await p.waitForFunction(() => /Book the combined ticket/.test(document.querySelector('#talk').innerText));
  ok(Object.keys(D('pB').comments).length === 2, 'my comment is added beside Mary’s');
  ok(await p.locator('[data-uncomment]').count() === 1, 'only my own comment has Delete');
  await p.locator('[data-uncomment]').click(); await p.waitForFunction(() => !/Book the combined ticket/.test(document.querySelector('#talk').innerText));
  ok(Object.keys(D('pB').comments).length === 1 && /Go early/.test(Object.values(D('pB').comments)[0].text), 'deleting mine leaves Mary’s');

  /* The trip's ideas: most wanted first, least wanted last */
  await p.goto(BASE + '#/t/tL'); await p.locator('#ideaList .idea').first().waitFor({ timeout: 15000 });
  const order = await p.$$eval('#ideaList .idea b', l => l.map(x => x.textContent));
  ok(order[0] === 'Jerónimos Monastery' && order[order.length - 1] === 'Time Out Market', 'trip ideas put the most wanted first · ' + order.join(' / '));
  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));

  /* A viewer sees the votes and comments but can't change them */
  const be2 = makeBackend({ role: 'viewer' }); for (const [k, v] of be.docs) be2.docs.set(k, v);
  const ctx2 = await b.newContext({ viewport: { width: 1200, height: 900 } }); await install(ctx2, be2, {}); const q = await ctx2.newPage();
  await q.goto(BASE + '#/p/pB'); await q.locator('#talk').waitFor({ timeout: 15000 });
  ok(await q.locator('[data-vote], #cForm').count() === 0 && /Go early/.test(await q.locator('#talk').innerText()), 'a viewer sees the comments, with no vote buttons or comment box');
  await b.close(); })();
