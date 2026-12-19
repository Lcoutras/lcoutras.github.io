// Runs Next Stop's browser tests against a local copy of the site, with a fake backend (mock.js).
//   node nextstop/tests/run.js            every test
//   node nextstop/tests/run.js fixes geo  just these
// Needs Playwright with Chromium (npm i -D playwright && npx playwright install chromium).
const http = require('http'), fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), PORT = 8765;
const ALL = ['fixes', 'e2e', 'ux', 'days', 'money', 'hist', 'off', 'drag', 'recap', 'acct', 'files', 'delacct', 'geo', 'region', 'levels', 'plural', 'talk', 'hours', 'ideas', 'fares', 'fares_srv', 'video', 'totrip', 'simple'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

function serve() {
  return new Promise((ok, no) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let f = path.join(ROOT, p); if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
      if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
      fs.readFile(f, (err, buf) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(buf); });
    });
    srv.on('error', e => e.code === 'EADDRINUSE' ? ok(null) : no(e));   // a server is already running there: use it
    srv.listen(PORT, () => ok(srv));
  });
}
function run(name) {
  return new Promise(ok => {
    const kid = spawn(process.execPath, [path.join(__dirname, name + '.js')], { cwd: __dirname });
    let out = ''; kid.stdout.on('data', d => out += d); kid.stderr.on('data', d => out += d);
    const timer = setTimeout(() => { kid.kill(); out += '\nFAIL timed out'; }, 6 * 60000);
    kid.on('close', code => { clearTimeout(timer);
      const lines = out.split('\n'), bad = lines.filter(l => /^(FAIL|not ok)|pageerror|^\s*at .*\.js:\d+|Error:/.test(l));
      const passed = lines.filter(l => /^ok\b/.test(l)).length;
      if (code && !bad.length) bad.push('exited with code ' + code);
      if (!passed && !bad.length) bad.push('ran no checks');
      ok({ name, passed, bad }); });
  });
}
(async () => {
  const want = process.argv.slice(2), list = want.length ? want : ALL;
  const srv = await serve(); let failed = 0;
  for (const t of list) {
    const r = await run(t);
    console.log(`${r.bad.length ? '✗' : '✓'} ${t.padEnd(8)} ${r.passed} passed${r.bad.length ? ', problems:' : ''}`);
    r.bad.slice(0, 8).forEach(l => console.log('    ' + l.slice(0, 200)));
    if (r.bad.length) failed++;
  }
  if (srv) srv.close();
  console.log(failed ? `\n${failed} of ${list.length} test files had problems` : `\nAll ${list.length} test files passed`);
  process.exit(failed ? 1 : 0);
})();
