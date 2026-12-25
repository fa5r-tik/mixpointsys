// READ-ONLY inspection of production DB (opened with readOnly: true)
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'mixpoint.db'), { readOnly: true });
const q = (label, sql) => { try { console.log(label, JSON.stringify(db.prepare(sql).all())); } catch (e) { console.log(label, 'ERR', e.message); } };

q('checkout-time immediate payments:', `SELECT COUNT(*) n, MIN(paidAt) first, MAX(paidAt) last FROM invoice_payments WHERE notes LIKE '%سداد فوري عند تسجيل المغادرة%'`);
q('audit payment ops by day (last 10):', `SELECT substr(timestamp,1,10) d, COUNT(*) n FROM audit_logs WHERE category='PAYMENT' GROUP BY d ORDER BY d DESC LIMIT 10`);
q('checkouts by day (last 10):', `SELECT substr(timestamp,1,10) d, COUNT(*) n FROM audit_logs WHERE action='CHECK_OUT' GROUP BY d ORDER BY d DESC LIMIT 10`);
q('invoice status counts (prod):', `SELECT status, COUNT(*) n, ROUND(SUM(billedAmount),2) billed, ROUND(SUM(paidAmount),2) paid, ROUND(SUM(outstandingAmount),2) outst FROM invoices WHERE isTest=0 GROUP BY status`);
q('invoice paid vs payments mismatch:', `SELECT i.id, i.invoiceNumber, i.paidAmount, ROUND(COALESCE(SUM(p.amount),0),2) payments FROM invoices i LEFT JOIN invoice_payments p ON p.invoiceId=i.id AND p.status='completed' WHERE i.isTest=0 AND i.status!='voided' GROUP BY i.id HAVING ABS(i.paidAmount - COALESCE(SUM(p.amount),0)) > 0.009 LIMIT 20`);
q('outstanding != billed-paid:', `SELECT COUNT(*) n FROM invoices WHERE isTest=0 AND status NOT IN ('voided','void') AND ABS(outstandingAmount - (billedAmount - paidAmount)) > 0.009`);
q('status inconsistent with amounts:', `SELECT status, COUNT(*) n FROM invoices WHERE isTest=0 AND ((status='paid' AND outstandingAmount>0.009) OR (status='unpaid' AND paidAmount>0.009) OR (status='partial' AND (paidAmount<=0.009 OR outstandingAmount<=0.009))) GROUP BY status`);
q('payments w/o ledger:', `SELECT COUNT(*) n FROM invoice_payments p LEFT JOIN financial_ledger l ON l.id=p.ledgerId WHERE l.id IS NULL`);
q('ledger PAYMENT_RECEIVED w/o payment row:', `SELECT COUNT(*) n FROM financial_ledger l LEFT JOIN invoice_payments p ON p.ledgerId=l.id WHERE l.transactionType='PAYMENT_RECEIVED' AND p.id IS NULL`);
q('payments to missing invoice:', `SELECT COUNT(*) n FROM invoice_payments p LEFT JOIN invoices i ON i.id=p.invoiceId WHERE i.id IS NULL`);
q('payments on voided invoices still completed:', `SELECT COUNT(*) n FROM invoice_payments p JOIN invoices i ON i.id=p.invoiceId WHERE i.status IN ('voided','void') AND p.status='completed'`);
q('invoices w/o INVOICE_BILLED ledger:', `SELECT COUNT(*) n FROM invoices i LEFT JOIN financial_ledger l ON l.invoiceId=i.id AND l.transactionType='INVOICE_BILLED' WHERE l.id IS NULL AND i.isTest=0`);
q('duplicate INVOICE_BILLED:', `SELECT invoiceId, COUNT(*) n FROM financial_ledger WHERE transactionType='INVOICE_BILLED' GROUP BY invoiceId HAVING n>1 LIMIT 10`);
q('payment methods in payments:', `SELECT paymentMethod, status, COUNT(*) n, ROUND(SUM(amount),2) amt FROM invoice_payments WHERE isTest=0 GROUP BY paymentMethod, status`);
q('ledger types:', `SELECT transactionType, direction, status, COUNT(*) n, ROUND(SUM(amount),2) amt FROM financial_ledger WHERE isTest=0 GROUP BY 1,2,3`);
q('ledger null businessDate:', `SELECT COUNT(*) n FROM financial_ledger WHERE businessDate IS NULL`);
q('negative customer balances:', `SELECT COUNT(*) n FROM customers WHERE balance < 0`);
q('customers w/ balance>0:', `SELECT COUNT(*) n, ROUND(SUM(balance),2) total FROM customers WHERE balance>0 AND isTest=0`);
q('sessions completed w/o invoice:', `SELECT COUNT(*) n FROM sessions s WHERE s.status='completed' AND (s.invoiceId IS NULL OR s.invoiceId NOT IN (SELECT id FROM invoices))`);
q('multiple active sessions per customer:', `SELECT customerId, COUNT(*) n FROM sessions WHERE status='active' GROUP BY customerId HAVING n>1`);
q('drawer ops:', `SELECT opType, status, COUNT(*) n, ROUND(SUM(amount),2) amt FROM cash_drawer_ops WHERE isTest=0 GROUP BY 1,2`);
q('expenses:', `SELECT paymentMethod, paidFromDrawer, status, COUNT(*) n, ROUND(SUM(amount),2) amt FROM expenses GROUP BY 1,2,3`);
q('test rows present:', `SELECT (SELECT COUNT(*) FROM invoices WHERE isTest=1) inv, (SELECT COUNT(*) FROM financial_ledger WHERE isTest=1) led, (SELECT COUNT(*) FROM customers WHERE isTest=1) cust`);
q('fractional billed (not .00/.50):', `SELECT COUNT(*) n FROM invoices WHERE ABS(billedAmount*100 - ROUND(billedAmount*100)) > 0.0001`);
q('integrity_check:', `PRAGMA integrity_check`);
q('foreign_key_check:', `PRAGMA foreign_key_check`);

