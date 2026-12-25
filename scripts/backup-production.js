// Creates a consistent, verified backup of production data. Does NOT modify the source DB.
// Usage: node scripts/backup-production.js
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SRC = path.join(DATA_DIR, 'mixpoint.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const OUT_DIR = path.join(__dirname, '..', 'backups', `pre-change-${stamp}`);
fs.mkdirSync(OUT_DIR, { recursive: true });
const DEST = path.join(OUT_DIR, 'mixpoint.db');

// VACUUM INTO reads a consistent snapshot (including WAL contents) and writes a standalone file.
const src = new DatabaseSync(SRC);
src.exec(`VACUUM INTO '${DEST.replace(/'/g, "''")}'`);

const tables = src.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all().map(r => r.name);
const dst = new DatabaseSync(DEST, { readOnly: true });
const integrity = dst.prepare('PRAGMA integrity_check').get().integrity_check;
let ok = integrity === 'ok';
const report = { createdAt: new Date().toISOString(), source: SRC, dest: DEST, integrity, tables: {} };
for (const t of tables) {
  const a = src.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n;
  const b = dst.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n;
  report.tables[t] = { source: a, backup: b };
  if (a !== b) ok = false;
}
// Financial checksums
const sums = db => db.prepare(`SELECT
  (SELECT ROUND(COALESCE(SUM(amount),0),2) FROM financial_ledger) ledger,
  (SELECT ROUND(COALESCE(SUM(amount),0),2) FROM invoice_payments) payments,
  (SELECT ROUND(COALESCE(SUM(billedAmount),0),2) FROM invoices) billed,
  (SELECT ROUND(COALESCE(SUM(balance),0),2) FROM customers) balances`).get();
report.checksums = { source: sums(src), backup: sums(dst) };
if (JSON.stringify(report.checksums.source) !== JSON.stringify(report.checksums.backup)) ok = false;
src.close(); dst.close();

for (const f of ['customers.json', 'wifi_codes.json', 'settings.json']) {
  const p = path.join(DATA_DIR, f);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(OUT_DIR, f));
}
report.verified = ok;
fs.writeFileSync(path.join(OUT_DIR, 'backup-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!ok) { console.error('BACKUP VERIFICATION FAILED'); process.exit(1); }
console.log('BACKUP VERIFIED:', OUT_DIR);

