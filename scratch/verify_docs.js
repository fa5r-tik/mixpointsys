// Read-only verification of documentation claims against source code.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const html = read('public/index.html');
const app = read('public/app.js');
const db = read('db.js');
const server = read('server.js');
const docsDir = path.join(root, 'FINANCIAL_SYSTEM_DOCUMENTATION');

// 1. Line counts
for (const f of ['db.js', 'server.js', 'public/app.js', 'public/index.html', 'public/style.css']) {
  console.log(`LINES ${f}: ${read(f).split('\n').length}`);
}

// 2. Transaction types actually written to financial_ledger
const txTypes = new Set();
for (const m of db.matchAll(/VALUES\s*\(\?,\s*'([A-Z_]+)'/g)) txTypes.add(m[1]);
for (const m of db.matchAll(/transactionType\s*(?:=|IN)\s*\(?'([A-Z_]+)'/g)) txTypes.add(m[1]);
console.log('\nTX TYPES referenced in db.js:', [...txTypes].sort().join(', '));

// 3. opTypes in cash_drawer_ops
const opTypes = new Set();
for (const m of db.matchAll(/opType\s*===?\s*'([A-Z_]+)'/g)) opTypes.add(m[1]);
for (const m of db.matchAll(/opType = '([A-Z_]+)'/g)) opTypes.add(m[1]);
console.log('OP TYPES:', [...opTypes].sort().join(', '));

// 4. Invoice statuses
const statuses = new Set();
for (const m of db.matchAll(/status\s*(?:=|!=|===|!==)\s*'([a-z_]+)'/g)) statuses.add(m[1]);
console.log('STATUS literals:', [...statuses].sort().join(', '));

// 5. Index count
const idxCount = (db.match(/CREATE INDEX IF NOT EXISTS/g) || []).length;
console.log('CREATE INDEX statements in db.js:', idxCount);

// 6. CHECK constraints
console.log('CHECK constraints in db.js:', (db.match(/CHECK\s*\(/g) || []).length);

// 7. DOM IDs cited in docs (backticked tokens that look like ids) — verify existence
const allIdsHtml = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
const appIds = new Set([...app.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
const getById = new Set([...app.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]));
const knownIds = new Set([...allIdsHtml, ...appIds]);
console.log(`\nTotal ids in index.html: ${allIdsHtml.size}, ids created in app.js templates: ${appIds.size}`);

for (const f of fs.readdirSync(docsDir).sort()) {
  const txt = fs.readFileSync(path.join(docsDir, f), 'utf8');
  const cited = new Set();
  for (const m of txt.matchAll(/`#?([a-z][A-Za-z0-9]+)`/g)) {
    const t = m[1];
    if (/^(fin|pay|void|drawer|closing|treasury|exp|cashOp|reopen|btn|food|split|checkout)[A-Z]/.test(t)) cited.add(t);
  }
  const missing = [...cited].filter(id => !knownIds.has(id) && !getById.has(id));
  if (missing.length) console.log(`MISSING IDS in ${f}: ${missing.join(', ')}`);
}

// 8. Line-anchor checks: db.js#Lxxx refs — print the line content for each so it can be eyeballed
const dbLines = db.split('\n');
const refs = new Set();
for (const f of fs.readdirSync(docsDir)) {
  const txt = fs.readFileSync(path.join(docsDir, f), 'utf8');
  for (const m of txt.matchAll(/db\.js#L(\d+)/g)) refs.add(Number(m[1]));
}
console.log('\nDB LINE ANCHORS:');
[...refs].sort((a, b) => a - b).forEach(n => console.log(`  L${n}: ${(dbLines[n - 1] || '<EOF>').trim().slice(0, 110)}`));

// 9. Functions referenced in docs that do not exist in code
const fnCited = new Set();
for (const f of fs.readdirSync(docsDir)) {
  const txt = fs.readFileSync(path.join(docsDir, f), 'utf8');
  for (const m of txt.matchAll(/`([a-z][A-Za-z]+)\(\)?`/g)) fnCited.add(m[1]);
  for (const m of txt.matchAll(/\[`?([a-z][A-Za-z]+)`?(?:\(\))?\]\(file:/g)) fnCited.add(m[1]);
}
const allSrc = db + server + app;
const missingFns = [...fnCited].filter(fn => fn.length > 5 && !allSrc.includes(fn));
console.log('\nFUNCTIONS cited but absent from source:', missingFns.join(', ') || 'none');

