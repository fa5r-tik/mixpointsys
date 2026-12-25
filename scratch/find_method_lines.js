const fs = require('fs');
const content = fs.readFileSync('db.js', 'utf8');
const lines = content.split('\n');

const methods = [
  'addExpense',
  'cancelExpense',
  'closeSessionAndCreateInvoice',
  'getCashDrawerState',
  'getDailyClosingPreview',
  'getDailyClosingsHistory',
  'getExpenses',
  'getFinancialChartsData',
  'getFinancialDashboardData',
  'getFinancialLedger',
  'getFinancialSummary',
  'getInvoiceById',
  'getInvoices',
  'getPaymentMethodsBreakdown',
  'getPaymentsList',
  'normalizePaymentMethod',
  'recordCashCountAndAdjustment',
  'recordCashMovement',
  'recordInvoicePayment',
  'recordPayment',
  'reopenDailyClosing',
  'resolveFinancialDateFilter',
  'setOpeningCashBalance',
  'submitDailyClosing',
  'voidInvoice'
];

methods.forEach(m => {
  const lineIdx = lines.findIndex(l => l.includes(`${m}(`) || l.includes(`${m} =`));
  console.log(`${m.padEnd(30)}: line ${lineIdx + 1}`);
});

