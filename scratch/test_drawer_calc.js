const db = require('../db.js');
const rawDb = db.db;
const today = db.toLocalBusinessDate(new Date());

const drawer = db.getCashDrawerState({ businessDate: today });
console.log('=== CURRENT DRAWER OUTPUT ===');
console.log('Opening Cash Balance:', drawer.openingCashBalance);
console.log('Cash Payments Received:', drawer.cashPaymentsReceived);
console.log('Other Cash In:', drawer.otherCashIn);
console.log('Cash Withdrawals:', drawer.cashWithdrawals);
console.log('Cash Expenses:', drawer.cashExpenses);
console.log('Expected Cash Balance:', drawer.expectedCashBalance);
console.log('InstaPay Collected:', drawer.instapayCollected);
console.log('Total Non-Cash Collected:', drawer.totalNonCashCollected);
console.log('Total Movements Count:', drawer.movements.length);
console.log('\nMovements preview:');
console.table(drawer.movements.slice(0, 10).map(m => ({
  time: m.timestamp.slice(11, 19),
  type: m.type,
  dir: m.direction,
  amt: m.amount,
  cat: m.category,
  prev: m.previousBalance,
  next: m.newBalance
})));

