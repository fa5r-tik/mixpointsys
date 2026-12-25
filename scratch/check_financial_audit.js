const { db } = require('../db.js');

console.log('Today ISO:', new Date().toISOString());

const paymentsByDate = db.prepare(`
  SELECT DATE(createdAt) as pDate, paymentMethod, COUNT(*) as count, SUM(amount) as total
  FROM invoice_payments
  WHERE isTest = 0
  GROUP BY pDate, paymentMethod
  ORDER BY pDate DESC
`).all();
console.log('Payments by Date:', paymentsByDate);

const invoicesByDate = db.prepare(`
  SELECT DATE(createdAt) as iDate, status, Cyt0.OUNT(*) as count, SUM(billedAmount) as billed, SUM(paidAmount) as paid
  FROM invoices
  WHERE isTest = 0
  GROUP BY iDate, status
  ORDER BY iDate DESC
`).all();
console.log('Invoices by Date:', invoicesByDate);

const cashOps = db.prepare(`
  SELECT DATE(createdAt) as opDate, opType, COUNT(*) as count, SUM(amount) as total
  FROM cash_drawer_ops
  WHERE isTest = 0
  GROUP BY opDate, opType
  ORDER BY opDate DESC
`).all();
console.log('Cash Ops by Date:', cashOps);

// Check if any payment or cash op is 560 or sum to 560
const matching560 = db.prepare(`
  SELECT 'invoice_payments' as tbl, id, amount, paymentMethod, createdAt FROM invoice_payments WHERE amount = 560
  UNION ALL
  SELECT 'invoices' as tbl, id, billedAmount as amount, paymentMethod, createdAt FROM invoices WHERE billedAmount = 560 OR paidAmount = 560
  UNION ALL
  SELECT 'cash_drawer_ops' as tbl, id, amount, opType, createdAt FROM cash_drawer_ops WHERE amount = 560
  UNION ALL
  SELECT 'financial_ledger' as tbl, id, debit as amount, entryType, createdAt FROM financial_ledger WHERE debit = 560 OR credit = 560
`).all();
console.log('Matching 560:', matching560);

