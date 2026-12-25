const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'mixpoint.db'), { readOnly: true });
console.log(JSON.stringify(db.prepare(`
  SELECT i.invoiceNumber, i.status, i.billedAmount, i.paidAmount, i.voidedAt, i.voidReason,
         p.amount, p.paymentMethod, p.status pstatus, p.paidAt
  FROM invoice_payments p JOIN invoices i ON i.id = p.invoiceId
  WHERE i.status IN ('voided','void') ORDER BY i.invoiceNumber`).all(), null, 1));
console.log(JSON.stringify(db.prepare(`SELECT l.transactionType, l.amount, l.paymentMethod, l.createdAt, i.invoiceNumber FROM financial_ledger l JOIN invoices i ON i.id=l.invoiceId WHERE i.status='voided' AND l.transactionType IN ('PAYMENT_RECEIVED','REFUND_ISSUED')`).all(), null, 1));
// How many unpaid invoices: audit trail of checkout with a payment method in metadata?
const rows = db.prepare(`SELECT metadataJson FROM audit_logs WHERE action='CHECK_OUT' ORDER BY timestamp DESC LIMIT 200`).all();
console.log('checkout audit rows sampled:', rows.length);

