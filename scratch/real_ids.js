const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const db = fs.readFileSync(path.join(root, 'db.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const lines = html.split('\n');

// Financial section containers and their ids in document order with line numbers
console.log('=== FINANCIAL IDS IN index.html (line: id [tag]) ===');
const start = lines.findIndex(l => l.includes('id="financialsTabContent"'));
let end = lines.length;
for (let i = start; i < lines.length; i++) {
  for (const m of lines[i].matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)) {
    console.log(`${i + 1}: ${m[2]} [${m[1]}]`);
  }
  if (i > start + 2500) break;
}

console.log('\n=== Ledger transactionType literals written in INSERTs (with line) ===');
db.split('\n').forEach((l, i) => {
  const m = l.match(/VALUES\s*\(\?,\s*'([A-Z_]+)'\s*,\s*'([A-Z]+)'/);
  if (m) console.log(`L${i + 1}: ${m[1]} ${m[2]}`);
  const m2 = l.match(/transactionType.*'(VOID|CASH_ADJUSTMENT|INVOICE_VOIDED|DRAWER_ADJUSTMENT)'/);
  if (m2) console.log(`L${i + 1}: ref ${m2[1]} :: ${l.trim().slice(0, 90)}`);
});

console.log('\n=== app.js render functions for KPI strip ===');
app.split('\n').forEach((l, i) => {
  if (/finKpiBilled|function render\w*Fin|renderFin\w*\s*=|function renderFin/.test(l)) console.log(`L${i + 1}: ${l.trim().slice(0, 100)}`);
});

