const fs = require('fs');
const content = fs.readFileSync('db.js', 'utf8');

const funcsToFind = [
  'getFinancialSummary',
  'getCashDrawerSummary',
  'getCompleteTreasurySummary',
  'calculateDailyClosing',
  'previewDailyClosing',
  'closeDayFinancials',
  'reopenDayFinancials',
  'recordExpense',
  'recordCashDrawerOp',
  'recordManualCashCount',
  'calculateSessionCost',
  'getInvoicesSummary',
  'resolveBusinessDate'
];

funcsToFind.forEach(name => {
  const regex = new RegExp(`(?:function\\s+${name}|const\\s+${name}\\s*=|let\\s+${name}\\s*=|${name}\\s*\\()`, 'g');
  let match;
  while ((match = regex.exec(content)) !== null) {
    const line = content.substring(0, match.index).split('\n').length;
    console.log(`${name}: found at line ${line}`);
    // Print first 5 lines of the function
    const snippet = content.split('\n').slice(line - 1, line + 25).join('\n');
    console.log(snippet.slice(0, 300) + '...\n');
    break;
  }
});

