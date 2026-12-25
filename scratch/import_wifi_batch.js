const fs = require('fs');
const path = require('path');
const { db, executeTransaction } = require('../db.js');

const WIFI_FILE = path.join(__dirname, '..', 'data', 'wifi_codes.json');
const RAW_FILE = path.join(__dirname, 'raw_new_wifi_codes.txt');

// 1. Read new codes
const rawText = fs.readFileSync(RAW_FILE, 'utf8');
const newCodes = rawText
  .trim()
  .split(/\r?\n/)
  .map(s => s.trim())
  .filter(Boolean);

console.log(`Loaded ${newCodes.length} codes from raw text file.`);

// 2. Insert into SQLite wifi_vouchers table
const insertStmt = db.prepare(`
  INSERT OR IGNORE INTO wifi_vouchers (code, used, voucherType, isTest, provenance)
  VALUES (?, 0, 'guest', 0, 'batch_import')
`);

let insertedDbCount = 0;
executeTransaction(() => {
  for (const c of newCodes) {
    const res = insertStmt.run(c);
    if (res.changes > 0) insertedDbCount++;
  }
});

console.log(`Inserted ${insertedDbCount} codes into SQLite wifi_vouchers table.`);

// 3. Verify JSON and DB
const verifyJson = JSON.parse(fs.readFileSync(WIFI_FILE, 'utf8'));
const finalCount = verifyJson.length;
const availableCount = verifyJson.filter(c => !c.used).length;
console.log(`Verification: Total = ${finalCount}, Available = ${availableCount}`);
console.log(`First new code in JSON at index 235:`, verifyJson[235]);
console.log(`Last new code in JSON at index ${finalCount - 1}:`, verifyJson[finalCount - 1]);

const dbTotal = db.prepare('SELECT COUNT(*) as c FROM wifi_vouchers').get().c;
const dbAvailable = db.prepare('SELECT COUNT(*) as c FROM wifi_vouchers WHERE used = 0').get().c;
console.log(`SQLite DB Status: Total = ${dbTotal}, Available = ${dbAvailable}`);
