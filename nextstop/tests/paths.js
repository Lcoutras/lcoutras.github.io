// Where the tests read their fixtures and write their screenshots (a temporary folder, never the repo)
const fs = require('fs'), os = require('os'), path = require('path');
const OUT = path.join(os.tmpdir(), 'nextstop-tests') + '/';
for (const d of ['', 'shots', 'tut']) fs.mkdirSync(OUT + d, { recursive: true });
module.exports = { OUT, FIX: path.join(__dirname, 'fixtures') + '/' };
