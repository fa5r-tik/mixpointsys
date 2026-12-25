// Creates an isolated test database cloned from the verified production backup.
// Usage: const { testDir, cleanup } = require('./scripts/setup-test-db.js')();
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

function createIsolatedTestDb(prefix = 'test-run') {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const testDir = path.join(__dirname, '..', 'data', '_test_isolated', `${prefix}-${stamp}`);
  fs.mkdirSync(testDir, { recursive: true });

  // Locate latest verified backup, or vacuum from live if none
  const backupsRoot = path.join(__dirname, '..', 'backups');
  let backupDb = null;
  if (fs.existsSync(backupsRoot)) {
    const list = fs.readdirSync(backupsRoot).filter(f => f.startsWith('pre-change-')).sort().reverse();
    for (const b of list) {
      const p = path.join(backupsRoot, b, 'mixpoint.db');
      if (fs.existsSync(p)) { backupDb = p; break; }
    }
  }

  const targetDb = path.join(testDir, 'mixpoint.db');
  if (backupDb) {
    fs.copyFileSync(backupDb, targetDb);
  } else {
    const live = new DatabaseSync(path.join(__dirname, '..', 'data', 'mixpoint.db'));
    live.exec(`VACUUM INTO '${targetDb.replace(/'/g, "''")}'`);
    live.close();
  }

  // Copy support JSONs
  const dataRoot = path.join(__dirname, '..', 'data');
  for (const f of ['customers.json', 'wifi_codes.json', 'settings.json']) {
    const src = path.join(dataRoot, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(testDir, f));
  }

  return {
    testDir,
    dbPath: targetDb,
    cleanup: () => {
      try { fs.rmSync(testDir, { recursive: true, force: true }); } catch (e) {
        console.warn('[test-cleanup] Could not remove testDir:', e.message);
      }
    }
  };
}

module.exports = { createIsolatedTestDb };

if (require.main === module) {
  const t = createIsolatedTestDb('cli');
  console.log('Created isolated test env:', t.testDir);
  const db = new DatabaseSync(t.dbPath, { readOnly: true });
  console.log('Integrity check:', db.prepare('PRAGMA integrity_check').get());
  console.log('Invoices count:', db.prepare('SELECT COUNT(*) n FROM invoices').get().n);
  db.close();
  t.cleanup();
  console.log('Cleaned up cleanly.');
}

