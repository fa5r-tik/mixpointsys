const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const lines = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8').split('\n');
const modalIds = ['recordPaymentModal', 'voidInvoiceModal', 'cashDrawerOpModal', 'reopenClosingModal', 'finTransactionDetailsModal', 'addExpenseModal'];
let inModal = null;
lines.forEach((l, i) => {
  for (const m of l.matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)) {
    if (modalIds.includes(m[2])) inModal = m[2];
    if (inModal) console.log(`${i + 1}: [${inModal}] ${m[2]} <${m[1]}>`);
  }
  if (inModal && /<\/div>\s*<!--\s*end/i.test(l)) inModal = null;
});
// Test counts
for (const f of ['test_financial_dashboard_suite.js','test_financial_refactor_suite.js','test_payment_reconciliation_suite.js','test_invoices_ledger_suite.js','scratch/test_complete_treasury_suite.js']) {
  try {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    const asserts = (t.match(/\bassert\w*\s*\(|\bcheck\s*\(|\bexpect\s*\(/g) || []).length;
    console.log(`TEST ${f}: ${t.split('\n').length} lines, ~${asserts} assert/check call sites, puppeteer=${/puppeteer/.test(t)}`);
  } catch (e) { console.log(`TEST ${f}: missing`); }
}

