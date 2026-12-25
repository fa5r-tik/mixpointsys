const db = require('../db.js');

const tables = db.db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();

console.log('=== SQLITE TABLES AND DDL ===');
for (const t of tables) {
    console.log(`\n### TABLE: ${t.name}`);
    console.log(t.sql);
    
    const cols = db.db.prepare(`PRAGMA table_info("${t.name}")`).all();
    console.log('Columns:');
    cols.forEach(c => console.log(`  - ${c.name} (${c.type}) ${c.notnull ? 'NOT NULL' : 'NULL'} DEFAULT: ${c.dflt_value} PK: ${c.pk}`));
    
    const fks = db.db.prepare(`PRAGMA foreign_key_list("${t.name}")`).all();
    if (fks.length > 0) {
        console.log('Foreign Keys:');
        fks.forEach(fk => console.log(`  - ${fk.from} -> ${fk.table}(${fk.to}) onUpdate:${fk.on_update} onDelete:${fk.on_delete}`));
    }
}

const indexes = db.db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY tbl_name, name").all();
console.log('\n=== INDEXES ===');
indexes.forEach(idx => console.log(`- ${idx.name} ON ${idx.tbl_name}: ${idx.sql}`));

