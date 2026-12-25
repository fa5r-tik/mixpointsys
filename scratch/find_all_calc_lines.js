const fs = require('fs');
const content = fs.readFileSync('db.js', 'utf8');
const lines = content.split('\n');

const funcsToFind = [
  'getFinancialSummary',
  'getCashDrawerSummary',
  'getCompleteTreasurySummary',
  'calculateDailyClosing',
  'previewDailyClosing',
  'closeDailyFinances',
  'closeDayFinancials',
  'reopenDailyFinances',
  'recordExpense',
  'recordCashDrawerOp',
  'recordCashCount',
  'calculateSessionCost',
  'getInvoicesSummary',
  'resolveBusinessDate',
  'roundEGP',
  'formatEGP'
];

funcsToFind.forEach(name => {
  lines.forEach((line, idx) => {
    if (line.match(new RegExp(`^\\s*(async\\s+)?${name}\\s*\\(`))) {
      console.log(`FOUND ${name} at line ${idx + 1}: ${line.trim()}`);
    }
  });
});

