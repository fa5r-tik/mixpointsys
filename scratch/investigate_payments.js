const db = require('../db');
const rawDb = db.db;

console.log('=== FINANCIAL SUMMARY TODAY ===');
const todayStr = db.toLocalBusinessDate(new Date());
console.log('Today:', todayStr);
const sumToday = db.getFinancialSummary({ range: 'today' });
console.log('Total Revenue:', sumToday.totalRevenue);
console.log('Total Collected:', sumToday.totalCollected);
console.log('Cash Revenue:', sumToday.cashRevenue);
console.log('InstaPay Revenue:', sumToday.instapayRevenue);
console.log('Other Methods Revenue:', sumToday.otherPaymentMethodsRevenue);
console.log('Payment Methods Breakdown in Summary:', sumToday.paymentMethods);

console.log('\n=== CASH DRAWER TODAY ===');
const drawerToday = db.getCashDrawerState({ businessDate: todayStr });
console.log('Opening Cash Balance:', drawerToday.openingCashBalance);
console.log('Cash Payments Received:', drawerToday.cashPaymentsReceived);
console.log('Other Cash In:', drawerToday.otherCashIn);
console.log('Cash Withdrawals:', drawerToday.cashWithdrawals);
console.log('Cash Expenses:', drawerToday.cashExpenses);
console.log('Expected Cash Balance:', drawerToday.expectedCashBalance);
console.log('Digital Summary in Drawer:', drawerToday.digitalSummary);

console.log('\n=== DAILY CLOSING PREVIEW TODAY ===');
const closingToday = db.getDailyClosingPreview(todayStr);
console.log('Closing Summary:', {
  totalBilled: closingToday.summary.totalRevenue,
  totalCollected: closingToday.summary.netCollected,
  cashCollected: closingToday.summary.cashRevenue,
  instapayCollected: closingToday.summary.instapayRevenue,
  otherMethodCollected: closingToday.summary.otherPaymentMethodsRevenue
});
console.log('Closing Cash Drawer:', {
  openingCashBalance: closingToday.cashDrawer.openingCashBalance,
  expectedCashBalance: closingToday.cashDrawer.expectedCashBalance,
  cashPaymentsReceived: closingToday.cashDrawer.cashPaymentsReceived,
  otherCashIn: closingToday.cashDrawer.otherCashIn
});

console.log('\n=== ALL PAYMENT_RECEIVED IN FINANCIAL LEDGER ===');
const rows = rawDb.prepare(`
  SELECT businessDate, createdAt, paymentMethod, amount, description, sourceModule
  FROM financial_ledger
  WHERE transactionType = 'PAYMENT_RECEIVED' AND status = 'posted'
  ORDER BY createdAt DESC
  LIMIT 25
`).all();
console.table(rows);
