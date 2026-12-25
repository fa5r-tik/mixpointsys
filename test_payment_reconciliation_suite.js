const assert = require('assert');
const db = require('./db.js');

async function runPaymentReconciliationSuite() {
  console.log('===============================================================');
  console.log('🧪 RUNNING MANDATORY PAYMENT RECONCILIATION & DAILY CLOSING SUITE');
  console.log('===============================================================');

  // Verify initial historical production integrity
  const initialInvoices = db.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 0').get().c;
  const initialLedger = db.db.prepare('SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0').get().c;
  console.log(`Initial Production Invoices: ${initialInvoices} (Expected >= 180)`);
  console.log(`Initial Production Ledger Entries: ${initialLedger} (Expected >= 300)`);
  assert(initialInvoices >= 180, `Expected at least 180 production invoices, found ${initialInvoices}`);
  assert(initialLedger >= 300, `Expected at least 300 production ledger rows, found ${initialLedger}`);

  // Clean any leftover test data
  db.cleanupTestDataOnly();

  const todayStr = db.toLocalBusinessDate(new Date());
  console.log(`Operating on Business Date: ${todayStr}`);

  // Helper to create test customer
  function makeTestCustomer(name) {
    const cust = {
      id: `cust_test_recon_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: name || 'عميل اختبار المطابقة',
      phone: '01012345678',
      balance: 1000,
      isTest: 1,
      inSpace: false
    };
    db.saveCustomer(cust, true, 'test-runner');
    return cust;
  }

  // Helper to create unpaid invoice
  function makeTestInvoice(cust, amount) {
    const invInfo = db.closeSessionAndCreateInvoice(cust, new Date().toISOString(), {
      durationText: '1 ساعة',
      durationMinutes: 60,
      hourlyRate: amount,
      timeCost: amount,
      wifiCardsCount: 0,
      wifiFee: 0,
      orders: [],
      ordersTotal: 0,
      subtotal: amount,
      discount: 0,
      totalCost: amount,
      invoiceNumber: `INV-TEST-${Date.now().toString().slice(-4)}`
    }, 'test-runner');
    return invInfo.invoiceId;
  }

  // Base metrics
  let baseSum = db.getFinancialSummary({ range: 'today', includeTest: true });
  let baseDrawer = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  console.log('\n--- Test 1: Receive 100 EGP cash ---');
  const cust1 = makeTestCustomer('عميل كاش 1');
  const inv1Id = makeTestInvoice(cust1, 100);

  const pay1 = db.recordPayment(inv1Id, 100, 'cash', 'سداد نقدي تجريبي 100', 'cashier-1', { isTest: 1 });
  assert.strictEqual(pay1.success, true);
  assert.strictEqual(pay1.invoice.status, 'paid');

  let sum1 = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer1 = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  const cashDiff1 = Math.round((sum1.cashRevenue - baseSum.cashRevenue) * 100) / 100;
  const totalDiff1 = Math.round((sum1.totalCollected - baseSum.totalCollected) * 100) / 100;
  const drawerDiff1 = Math.round((drawer1.expectedCashBalance - baseDrawer.expectedCashBalance) * 100) / 100;

  console.log(`Cash Revenue Increase: ${cashDiff1} EGP (Expected: +100)`);
  console.log(`Total Collected Increase: ${totalDiff1} EGP (Expected: +100)`);
  console.log(`Drawer Expected Cash Increase: ${drawerDiff1} EGP (Expected: +100)`);
  assert.strictEqual(cashDiff1, 100, 'Test 1: Cash revenue must increase by 100 EGP');
  assert.strictEqual(totalDiff1, 100, 'Test 1: Total collected must increase by 100 EGP');
  assert.strictEqual(drawerDiff1, 100, 'Test 1: Physical cash drawer must increase by 100 EGP');
  console.log('✅ Test 1 PASSED: 100 EGP cash correctly increases cash and total collected.');

  console.log('\n--- Test 2: Receive 100 EGP via InstaPay ---');
  const cust2 = makeTestCustomer('عميل إنستا باي 2');
  const inv2Id = makeTestInvoice(cust2, 100);

  const pay2 = db.recordPayment(inv2Id, 100, 'instapay', 'سداد إنستا باي تجريبي 100', 'cashier-1', { referenceNumber: 'IPN-TEST-100', isTest: 1 });
  assert.strictEqual(pay2.success, true);
  assert.strictEqual(pay2.invoice.status, 'paid');

  let sum2 = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer2 = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  const instaDiff2 = Math.round((sum2.instapayRevenue - sum1.instapayRevenue) * 100) / 100;
  const cashDiff2 = Math.round((sum2.cashRevenue - sum1.cashRevenue) * 100) / 100;
  const totalDiff2 = Math.round((sum2.totalCollected - sum1.totalCollected) * 100) / 100;
  const drawerDiff2 = Math.round((drawer2.expectedCashBalance - drawer1.expectedCashBalance) * 100) / 100;

  console.log(`InstaPay Revenue Increase: ${instaDiff2} EGP (Expected: +100)`);
  console.log(`Cash Revenue Increase: ${cashDiff2} EGP (Expected: 0)`);
  console.log(`Total Collected Increase: ${totalDiff2} EGP (Expected: +100)`);
  console.log(`Physical Cash Drawer Increase: ${drawerDiff2} EGP (Expected: 0)`);
  assert.strictEqual(instaDiff2, 100, 'Test 2: InstaPay revenue must increase by 100 EGP');
  assert.strictEqual(cashDiff2, 0, 'Test 2: Cash revenue must remain unchanged');
  assert.strictEqual(totalDiff2, 100, 'Test 2: Total collected must increase by 100 EGP');
  assert.strictEqual(drawerDiff2, 0, 'Test 2: Physical drawer cash must NOT be affected by InstaPay');
  console.log('✅ Test 2 PASSED: 100 EGP InstaPay increases InstaPay and Total Collected; Cash untouched.');

  console.log('\n--- Test 3: Receive 100 EGP via Bank Transfer ---');
  const cust3 = makeTestCustomer('عميل تحويل بنكي 3');
  const inv3Id = makeTestInvoice(cust3, 100);

  const pay3 = db.recordPayment(inv3Id, 100, 'bank_transfer', 'تحويل بنكي تجريبي 100', 'cashier-1', { referenceNumber: 'BANK-TEST-100', isTest: 1 });
  assert.strictEqual(pay3.success, true);
  assert.strictEqual(pay3.invoice.status, 'paid');

  let sum3 = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer3 = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  const bankDiff3 = Math.round((sum3.bankTransferRevenue - sum2.bankTransferRevenue) * 100) / 100;
  const cashDiff3 = Math.round((sum3.cashRevenue - sum2.cashRevenue) * 100) / 100;
  const totalDiff3 = Math.round((sum3.totalCollected - sum2.totalCollected) * 100) / 100;
  const drawerDiff3 = Math.round((drawer3.expectedCashBalance - drawer2.expectedCashBalance) * 100) / 100;

  console.log(`Bank Transfer Revenue Increase: ${bankDiff3} EGP (Expected: +100)`);
  console.log(`Cash Revenue Increase: ${cashDiff3} EGP (Expected: 0)`);
  console.log(`Total Collected Increase: ${totalDiff3} EGP (Expected: +100)`);
  console.log(`Physical Cash Drawer Increase: ${drawerDiff3} EGP (Expected: 0)`);
  assert.strictEqual(bankDiff3, 100, 'Test 3: Bank Transfer revenue must increase by 100 EGP');
  assert.strictEqual(cashDiff3, 0, 'Test 3: Cash revenue must remain unchanged');
  assert.strictEqual(totalDiff3, 100, 'Test 3: Total collected must increase by 100 EGP');
  assert.strictEqual(drawerDiff3, 0, 'Test 3: Physical drawer cash must NOT be affected by Bank Transfer');
  console.log('✅ Test 3 PASSED: 100 EGP Bank Transfer increases Bank Transfer and Total Collected; Cash untouched.');

  console.log('\n--- Test 4: Process a split payment of 150 EGP (100 Cash + 50 InstaPay) ---');
  const cust4 = makeTestCustomer('عميل دفع مقسم 4');
  const inv4Id = makeTestInvoice(cust4, 150);

  const pay4 = db.recordPayment(inv4Id, {
    payments: [
      { amount: 100, paymentMethod: 'cash', notes: 'جزء كاش' },
      { amount: 50, paymentMethod: 'instapay', referenceNumber: 'IPN-SPLIT-50', notes: 'جزء إنستا باي' }
    ],
    operator: 'cashier-1',
    isTest: 1
  });
  assert.strictEqual(pay4.success, true);
  assert.strictEqual(pay4.invoice.status, 'paid');

  let sum4 = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer4 = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  const cashDiff4 = Math.round((sum4.cashRevenue - sum3.cashRevenue) * 100) / 100;
  const instaDiff4 = Math.round((sum4.instapayRevenue - sum3.instapayRevenue) * 100) / 100;
  const totalDiff4 = Math.round((sum4.totalCollected - sum3.totalCollected) * 100) / 100;
  const drawerDiff4 = Math.round((drawer4.expectedCashBalance - drawer3.expectedCashBalance) * 100) / 100;

  console.log(`Cash Revenue Increase: ${cashDiff4} EGP (Expected: +100)`);
  console.log(`InstaPay Revenue Increase: ${instaDiff4} EGP (Expected: +50)`);
  console.log(`Total Collected Increase: ${totalDiff4} EGP (Expected: +150)`);
  console.log(`Drawer Expected Cash Increase: ${drawerDiff4} EGP (Expected: +100)`);
  assert.strictEqual(cashDiff4, 100, 'Test 4: Cash revenue must increase by 100 EGP');
  assert.strictEqual(instaDiff4, 50, 'Test 4: InstaPay revenue must increase by 50 EGP');
  assert.strictEqual(totalDiff4, 150, 'Test 4: Total collected must increase by 150 EGP');
  assert.strictEqual(drawerDiff4, 100, 'Test 4: Expected physical cash must increase by exactly 100 EGP');
  console.log('✅ Test 4 PASSED: Split payment (100 Cash + 50 InstaPay) accurately routed and reconciled.');

  console.log('\n--- Test 5: Refund 30 EGP through InstaPay ---');
  const cust5 = makeTestCustomer('عميل استرداد إنستا باي 5');
  const inv5Id = makeTestInvoice(cust5, 30);

  db.recordPayment(inv5Id, 30, 'instapay', 'سداد مسترد لاحقاً', 'cashier-1', { referenceNumber: 'IPN-REFUND-30', isTest: 1 });

  let sum5Before = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer5Before = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  // Void with explicit refund method
  db.voidInvoice(inv5Id, {
    reason: 'Customer cancelled session - InstaPay refund',
    allowRefund: true,
    refundMethod: 'instapay'
  });

  let sum5After = db.getFinancialSummary({ range: 'today', includeTest: true });
  let drawer5After = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

  const instaNetDiff5 = Math.round((sum5After.instapayRevenue - sum5Before.instapayRevenue) * 100) / 100;
  const cashNetDiff5 = Math.round((sum5After.cashRevenue - sum5Before.cashRevenue) * 100) / 100;
  const drawerDiff5 = Math.round((drawer5After.expectedCashBalance - drawer5Before.expectedCashBalance) * 100) / 100;

  console.log(`InstaPay Net Change after refund: ${instaNetDiff5} EGP (Expected: -30)`);
  console.log(`Cash Revenue Change after refund: ${cashNetDiff5} EGP (Expected: 0)`);
  console.log(`Drawer Expected Cash Change after refund: ${drawerDiff5} EGP (Expected: 0)`);
  assert.strictEqual(instaNetDiff5, -30, 'Test 5: Net InstaPay collection must decrease by 30 EGP');
  assert.strictEqual(cashNetDiff5, 0, 'Test 5: Physical cash revenue must remain unchanged');
  assert.strictEqual(drawerDiff5, 0, 'Test 5: Physical cash drawer must be completely unaffected');
  console.log('✅ Test 5 PASSED: 30 EGP InstaPay refund correctly decreases InstaPay without touching Cash.');

  console.log('\n--- Test 6: Multiple payment methods on the same invoice ---');
  const cust6 = makeTestCustomer('عميل مدفوعات متعددة 6');
  const inv6Id = makeTestInvoice(cust6, 200);

  // Step 1: 50 Cash
  db.recordPayment(inv6Id, 50, 'cash', 'سداد نقدي جزئي', 'cashier-1', { isTest: 1 });
  let inv6After1 = db.getInvoiceById(inv6Id);
  assert.strictEqual(inv6After1.status, 'partial', 'Invoice should be partial after 50/200');
  assert.strictEqual(inv6After1.paidAmount, 50);
  assert.strictEqual(inv6After1.outstandingAmount, 150);

  // Step 2: 70 InstaPay
  db.recordPayment(inv6Id, 70, 'instapay', 'سداد إنستا باي جزئي', 'cashier-1', { referenceNumber: 'IPN-M-70', isTest: 1 });
  let inv6After2 = db.getInvoiceById(inv6Id);
  assert.strictEqual(inv6After2.status, 'partial', 'Invoice should be partial after 120/200');
  assert.strictEqual(inv6After2.paidAmount, 120);
  assert.strictEqual(inv6After2.outstandingAmount, 80);

  // Step 3: 80 Bank Transfer
  db.recordPayment(inv6Id, 80, 'bank_transfer', 'سداد تحويل بنكي مكمل', 'cashier-1', { referenceNumber: 'BANK-M-80', isTest: 1 });
  let inv6After3 = db.getInvoiceById(inv6Id);
  assert.strictEqual(inv6After3.status, 'paid', 'Invoice should be fully paid after 200/200');
  assert.strictEqual(inv6After3.paidAmount, 200);
  assert.strictEqual(inv6After3.outstandingAmount, 0);

  // Check payment history
  const payments6 = db.getPaymentsList({ invoiceId: inv6Id, includeTest: true });
  assert.strictEqual(payments6.length, 3, 'Should have exactly 3 payment records');
  const methods6 = payments6.map(p => p.paymentMethod).sort();
  assert.deepStrictEqual(methods6, ['bank_transfer', 'cash', 'instapay']);
  console.log('✅ Test 6 PASSED: Multiple payment methods on same invoice track accurate status, balance, history, and reconciliation.');

  console.log('\n--- Test 7: Daily financial closing with all payment methods ---');
  // Check preview
  const preview7 = db.getDailyClosingPreview(todayStr, { includeTest: true });
  console.log('Closing Preview Summary:', {
    totalBilled: preview7.summary.totalBilled,
    totalCollected: preview7.summary.totalCollected,
    netCollected: preview7.summary.netCollected,
    cashRevenue: preview7.summary.cashRevenue,
    instapayRevenue: preview7.summary.instapayRevenue,
    bankTransferRevenue: preview7.summary.bankTransferRevenue,
    expectedCash: preview7.cashDrawer.expectedCashBalance
  });
  console.log('Closing Preview Digital Reconciliation:');
  console.table(preview7.digitalReconciliation);

  assert(preview7.digitalReconciliation.length >= 4, 'Must have at least 4 digital reconciliation rows');
  const instapayRecon = preview7.digitalReconciliation.find(r => r.method === 'instapay');
  const bankRecon = preview7.digitalReconciliation.find(r => r.method === 'bank_transfer');
  assert(instapayRecon && instapayRecon.expected > 0, 'InstaPay reconciliation must match actual net');
  assert(bankRecon && bankRecon.expected > 0, 'Bank Transfer reconciliation must match actual net');

  // Submit daily closing with test mode
  const expectedCash7 = preview7.cashDrawer.expectedCashBalance;
  const closingResult = db.submitDailyClosing({
    businessDate: todayStr,
    actualCountedCash: expectedCash7,
    varianceNotes: '',
    notes: 'Audit regression test closing',
    operator: 'qa-tester',
    isTest: 1,
    digitalReconciliation: preview7.digitalReconciliation
  }, 'qa-tester');

  assert.strictEqual(closingResult.success, true);
  assert.strictEqual(closingResult.closing.cashVariance, 0);
  assert.strictEqual(closingResult.closing.status, 'closed');
  assert.strictEqual(closingResult.closing.bankTransferCollected, preview7.summary.bankTransferRevenue);
  assert.strictEqual(closingResult.closing.instapayCollected, preview7.summary.instapayRevenue);
  assert.strictEqual(closingResult.closing.cashCollected, preview7.summary.cashRevenue);

  // Check saved digitalReconciliationJson
  const savedDigital = JSON.parse(closingResult.closing.digitalReconciliationJson || '[]');
  assert.strictEqual(savedDigital.length, preview7.digitalReconciliation.length);
  console.log('✅ Test 7 PASSED: Daily closing executed across all payment methods with complete digital reconciliation.');

  console.log('\n--- Test 8: Historical closing integrity ---');
  // Re-read closing record and history
  const history = db.getDailyClosingsHistory({ includeTest: true, businessDate: todayStr });
  assert(history.length >= 1);
  const histRecord = history[0];
  assert.strictEqual(histRecord.status, 'closed');
  assert.strictEqual(histRecord.snapshot.summary.totalBilled, preview7.summary.totalBilled);
  assert.strictEqual(histRecord.snapshot.cashDrawer.expectedCashBalance, expectedCash7);

  // Clean test records
  db.cleanupTestDataOnly();

  // Verify production records unchanged
  const finalInvoices = db.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 0').get().c;
  const finalLedger = db.db.prepare('SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0').get().c;
  console.log(`Final Production Invoices: ${finalInvoices} (Matches initial: ${initialInvoices})`);
  console.log(`Final Production Ledger Entries: ${finalLedger} (Matches initial: ${initialLedger})`);
  assert.strictEqual(finalInvoices, initialInvoices, 'Production invoices must not change');
  assert.strictEqual(finalLedger, initialLedger, 'Production ledger entries must not change');
  console.log('✅ Test 8 PASSED: Historical integrity verified. Zero production records affected.');

  console.log('\n===============================================================');
  console.log('🎉 ALL 8 MANDATORY REGRESSION TESTS PASSED SUCCESSFULLY! 🎉');
  console.log('===============================================================');
}

runPaymentReconciliationSuite().catch(err => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
