const db = require('../db.js');

const tables = db.db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();

for (const t of tables) {
  const cols = db.db.prepare(`PRAGMA table_info("${t.name}")`).all();
  const fks = db.db.prepare(`PRAGMA foreign_key_list("${t.name}")`).all();
  console.log(`\n========================================`);
  console.log(`TABLE: ${t.name}`);
  console.log(`========================================`);
  console.log(t.sql);
  console.log(`Columns (${cols.length}):`);
  cols.forEach(c => {
    console.log(`  - ${c.name}: ${c.type} | notnull:${c.notnull} | default:${c.dflt_value} | pk:${c.pk}`);
  });
  if (fks.length) {
    console.log(`Foreign Keys:`);
    fks.forEach(fk => console.log(`  - ${fk.from} -> ${fk.table}(${fk.to})`));
  }
}

