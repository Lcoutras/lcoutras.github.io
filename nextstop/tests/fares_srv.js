// Runs fares_unit.ts: the server's flight-price code (Travelpayouts calls, booking links, city codes) against a fake API.
const { spawnSync } = require('child_process');
const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', require('path').join(__dirname, 'fares_unit.ts')], { encoding: 'utf8' });
process.stdout.write(r.stdout || ''); process.stderr.write((r.stderr || '').replace(/^\{"fares".*\n/gm, ''));
process.exitCode = r.status || (/FAIL/.test(r.stdout) ? 1 : 0);
