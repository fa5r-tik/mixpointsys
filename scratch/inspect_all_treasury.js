const db = require('../db.js');
const rawDb = db.db;
const today = db.toLocalBusinessDate(new Date());

const cashLedger = rawDb.prepare(`
  SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
  FROM financial_ledger l
  LEFT JOIN customers c ON l.customerId = c.id
  LEFT JOIN invoices i ON l.invoiceId = i.id
  WHERE l.status = 'posted' AND l.paymentMethod = 'cash' AND l.createdAt LIKE ?
  ORDER BY l.createdAt ASC
`).all(today + '%');

const nonCashLedger = rawDb.prepare(`
  SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
  FROM financial_ledger l
  LEFT JOIN customers c ON l.customerId = c.id
  LEFT JOIN invoices i ON l.invoiceId = i.id
  WHERE l.status = 'posted' AND (l.paymentMethod IS NULL OR l.paymentMethod != 'cash') AND l.createdAt LIKE ?
  ORDER BY l.createdAt ASC
`).all(today + '%');

const drawerOps = rawDb.prepare(`
  SELECT * FROM cash_drawer_ops WHERE status = 'active' AND (businessDate = ? OR createdAt LIKE ?)
  ORDER BY createdAt ASC
`).all(today, today + '%');

console.log('Cash Ledger Rows count:', cashLedger.length);
console.log('Non-Cash Ledger Rows count:', nonCashLedger.length);
console.log('Drawer Ops count:', drawerOps.length);

for (const nc of nonCashLedger) {
  if (nc.transactionType === 'PAYMENT_RECEIVED' || nc.transactionType === 'REFUND_ISSUED') {
    console.log('Non-cash transaction:', { id: nc.id, type: nc.transactionType, method: nc.paymentMethod, amount: nc.amount, desc: nc.description });
  }
}
