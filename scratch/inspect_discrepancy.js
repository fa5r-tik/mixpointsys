const { db } = require('../db.js');

const inv = db.prepare(`SELECT * FROM invoices WHERE DATE(createdAt) = '2026-11-10'`).all();
console.log('Today invoices:', inv);

const payments = db.prepare(`SELECT * FROM invoice_payments WHERE DATE(createdAt) = '2026-11-10'`).all();
console.log('Today payments:', payments);

const ledger = db.prepare(`SELECT * FROM financial_ledger WHERE DATE(createdAt) = '2026-11-10'`).all();
console.log('Today ledger:', ledger);

const summary = db.getFinancialSummary ? db.getFinancialSummary({ dateRange: 'today' }) : 'no getFinancialSummary';
console.log('getFinancialSummary(today):', summary);

const dashboard = db.getFinancialDashboardData ? db.getFinancialDashboardData({ dateRange: 'today' }) : 'no getFinancialDashboardData';
console.log('getFinancialDashboardData(today):', JSON.stringify(dashboard, null, 2));

