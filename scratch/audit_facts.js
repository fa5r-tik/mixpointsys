// Phase 1 audit fact-finder (read-only)
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const ex = f => fs.existsSync(path.join(root, f));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const grep = (file, re, max = 40) => {
  const out = [];
  read(file).split('\n').forEach((l, i) => { if (re.test(l) && out.length < max) out.push(`  ${file}:${i + 1}: ${l.trim().slice(0, 140)}`); });
  return out.join('\n') || '  (none)';
};

console.log('ROOT FILES:', fs.readdirSync(root).filter(f => !f.startsWith('.')).join(', '));
console.log('pricing-engine.js exists:', ex('pricing-engine.js'));
console.log('package.json:', read('package.json'));

console.log('\n[DB PATH / env override]'); console.log(grep('db.js', /mixpoint\.db|DB_PATH|process\.env|DatabaseSync\(/));
console.log('\n[executeTransaction def]'); console.log(grep('db.js', /function executeTransaction|BEGIN|COMMIT|ROLLBACK/));
console.log('\n[JSON sync]'); console.log(grep('db.js', /function syncCustomersJson|syncCustomersJson\(\)|writeFileSync/, 60));
console.log('\n[server JSON writes]'); console.log(grep('server.js', /writeFileSync|function saveCustomers|function getCustomers/));
console.log('\n[auth]'); console.log(grep('server.js', /auth|login|password|session\(|jwt|token|role/i, 30));
console.log('\n[rate limit / helmet / csrf]'); console.log(grep('server.js', /rateLimit|helmet|csrf|cors/i));
console.log('\n[idempotency]'); console.log(grep('server.js', /idempot/i)); console.log(grep('db.js', /idempot/i));
console.log('\n[isTestCheckout]'); console.log(grep('server.js', /isTestCheckout/));
console.log('\n[catch swallow in db.js]'); console.log(grep('db.js', /catch \(e\) \{\s*\}/, 80));
console.log('\n[pricing functions]');
console.log(grep('server.js', /function calculateDurationAndCost|require\(/));
console.log(grep('db.js', /function calculate|calculateProgressive|computeSession|function \w*[Pp]ric\w*\(/));
console.log(grep('public/app.js', /function calculate|calcCost|computeCost|liveCost|hourlyRate \*|Math\.ceil\(.*60/, 40));
console.log('\n[balance updates]'); console.log(grep('db.js', /balance = balance|SET balance|balance -|balance \+/));
console.log('\n[innerHTML count app.js]', (read('public/app.js').match(/innerHTML\s*=/g) || []).length);
console.log('[escapeHtml in app.js]', (read('public/app.js').match(/escapeHtml|escHtml|sanitize/g) || []).length);
console.log('\n[tests]'); console.log(fs.readdirSync(root).filter(f => /^test_/.test(f)).map(f => `  ${f}: ${/localhost:3000/.test(read(f)) ? 'hits live server :3000' : 'no live server'}; ${/mixpoint\.db/.test(read(f)) ? 'touches mixpoint.db' : ''}`).join('\n'));
console.log('\n[data dir]', ex('data') ? fs.readdirSync(path.join(root, 'data')).join(', ') : 'none');
console.log('[backups dir]', ex('backups') ? fs.readdirSync(path.join(root, 'backups')).length + ' files' : 'none');

