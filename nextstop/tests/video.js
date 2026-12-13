// "Add the video" in the Save a place box: the phone samples the video, keeps the frames where the picture changes, lays them
// out four to a sheet with their times, and sends the sheets to Claude with a prompt that says what they are. The video itself
// is never uploaded. Also: a file that isn't a video, a video the phone can't play, removing it, and the try-again screen.
const { chromium } = require('playwright'); const { makeBackend, install } = require('./mock.js'); const { OUT, FIX } = require('./paths');
const fs = require('fs');
const BASE = 'http://localhost:8765/nextstop/app/';
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if(!c) process.exitCode = 1; };
(async () => { const b = await chromium.launch(); const errs = [];
  const be = makeBackend(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); await install(ctx, be, {});
  const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto(BASE + '#/add/link'); await p.locator('#lUrl').waitFor({ timeout: 15000 });
  await p.locator('#lGo:enabled').waitFor({ timeout: 15000 });
  ok(await p.locator('#lMedia [data-vid]').count() === 1, 'the link form has an “Add the video” button');

  await p.setInputFiles('#lMedia [data-vid]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  ok(/isn’t a video/.test(await p.locator('#lMedia [data-vidmsg]').innerText()), 'a file that isn’t a video says so');
  await p.setInputFiles('#lMedia [data-vid]', { name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(4000, 7) });
  await p.locator('#lMedia [data-vidmsg]', { hasText: 'couldn’t play' }).waitFor({ timeout: 30000 });
  ok(await p.locator('#lGo').isEnabled() && await p.locator('.vidfig').count() === 0, 'a video the phone can’t play: a clear message, and the button still works');

  await p.setInputFiles('#lMedia [data-vid]', FIX + 'reel.webm');
  await p.locator('.vidfig').waitFor({ timeout: 60000 });
  const msg = await p.locator('#lMedia [data-vidmsg]').innerText();
  const n = +((msg.match(/^(\d+) moment/) || [])[1] || 0);
  ok(n >= 3 && n <= 8 && /0:09 video/.test(msg) && /type them in the caption/.test(msg), 'the three scenes are kept (and not every second) · ' + msg);
  await p.screenshot({ path: OUT + 'video1-ready.png' });
  await p.click('[data-vx]'); ok(await p.locator('.vidfig').count() === 0 && !(await p.locator('#lMedia [data-vidmsg]').innerText()), 'the video can be removed');
  await p.setInputFiles('#lMedia [data-vid]', FIX + 'reel.webm'); await p.locator('.vidfig').waitFor({ timeout: 60000 });

  await p.fill('#lUrl', 'https://www.facebook.com/reel/99999'); await p.click('#lGo');
  await p.getByText('places found').waitFor({ timeout: 20000 });
  const V = be.calls.video;
  ok(V && V.images.length === Math.ceil(n / 4) && V.images.every(i => i.type === 'image/jpeg'), `the frames went as ${V && V.images.length} sheet(s), not the video`);
  const big = V && Math.max(...V.images.map(i => i.size)); ok(big > 20000 && big < 1500000, 'each sheet is a reasonably sized JPEG · ' + big);
  ok(/in the order they appear/.test(V.prompt) && /marked with its number and time/.test(V.prompt) && !/screenshot\(s\) of the post/.test(V.prompt), 'the prompt says they are frames from the video');
  ok(await p.getByText('Giolitti').count() > 0 && await p.getByText('Roscioli').count() > 0, 'the places read from the frames are offered');
  fs.writeFileSync(OUT + 'video-sheet1.jpg', Buffer.from(V.images[0].data, 'base64'));
  const dim = await p.evaluate(async d => { const i = new Image(); i.src = 'data:image/jpeg;base64,' + d; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, V.images[0].data);
  ok(dim[0] * dim[1] > 6e5 && dim[0] * dim[1] < 1.4e6, 'a sheet is about a megapixel, what Claude reads in full · ' + dim.join('×'));

  /* The try-again screen has the same button */
  await p.click('#drop'); await p.waitForURL(/#\/$/);
  await p.goto(BASE + '#/add/link'); await p.fill('#lUrl', 'https://www.tiktok.com/@x/video/unreadable'); await p.click('#lGo');
  await p.getByText('Couldn’t find the places').waitFor({ timeout: 10000 });
  ok(/add the video/.test(await p.locator('.readbox').innerText()), 'the try-again screen suggests the video');
  be.calls.video = null; await p.setInputFiles('#rMedia [data-vid]', FIX + 'reel.webm'); await p.locator('#rMedia .vidfig').waitFor({ timeout: 60000 });
  await p.click('#rGo'); await p.getByText('places found').waitFor({ timeout: 20000 });
  ok(be.calls.video && be.calls.video.images.length >= 1, 'trying again with the video sends its frames');
  ok(await p.evaluate(() => document.documentElement.scrollWidth) <= 390, 'fits a phone');
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
