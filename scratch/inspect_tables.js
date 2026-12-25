const { db } = require('../db.js');

console.log('--- Expenses schema & sample ---');
console.log(db.prepare('PRAGMA table_info(expenses)').all());
console.log(db.prepare('SELECT * FROM expenses LIMIT 5').all());

console.log('--- Daily closings schema & sample ---');
console.log(db.prepare('PRAGMA table_info(daily_closings)').all());
console.log(db.prepare('SELECT id, businessDate, status, totalBilledRevenue, totalCollectedRevenue, physicalCashBalance, actualCountedCash, cashVariance, closedBy, closedAt FROM daily_closings ORDER BY businessDate DESC LIMIT 5').all());

console.log('--- Cash drawer ops schema & sample ---');
console.log(db.prepare('PRAGMA table_info(cash_drawer_ops)').all());
console.log(db.prepare('SELECT id, opType, amount, businessDate, status, referenceId, operator, createdAt FROM cash_drawer_ops ORDER BY createdAt DESC LIMIT 5').all());

console.log('--- Financial ledger types & directions ---');
console.log(db.prepare(`
  SELECT transactionType, direction, paymentMethod, COUNT(*) as c, SUM(amount) as s
  FROM financial_ledger
  WHERE isTest = 0
  GROUP BY transactionType, direction, paymentMethod
`).all());

