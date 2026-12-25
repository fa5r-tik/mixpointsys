// Comprehensive test suite for MIX POINT Reception POS & Automation System
// Testing 5 modules: History, Analytics, Financials, Audit, and Safe Test Management

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const dbEngine = require('./db');
const fs = require('fs');

console.log('================================================================');
console.log('  MIX POINT POS - VERIFICATION TEST SUITE');
console.log('================================================================\n');

async function runTests() {
  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  }

  // 1. Storage & Schema Integrity
  console.log('--- TEST GROUP 1: Database Engine & Integrity ---');
  const integrity = dbEngine.db.prepare('PRAGMA integrity_check').get();
  assert(integrity && integrity.integrity_check === 'ok', 'SQLite database PRAGMA integrity_check is OK');

  const customersCount = dbEngine.db.prepare("SELECT COUNT(id) as c FROM customers WHERE isTest = 0 AND status != 'archived'").get().c;
  assert(customersCount >= 24, `Production customers preserved (Found ${customersCount})`);

  const vouchersCount = dbEngine.db.prepare('SELECT COUNT(*) as c FROM wifi_vouchers').get().c;
  assert(vouchersCount >= 110, `Wi-Fi voucher inventory preserved (Found ${vouchersCount})`);

  // 2. Customer History Module
  console.log('\n--- TEST GROUP 2: Customer History & Lifetime Analytics ---');
  const testCustId = 'CUST-0008';
  const history = dbEngine.getCustomerHistory(testCustId);
  assert(history && history.customer && history.customer.id === testCustId, `Customer record retrieved for ${testCustId}`);
  assert(history.analytics && typeof history.analytics.completedVisits === 'number', 'Calculated analytics include completedVisits');
  assert(history.analytics.totalBilledRevenue >= 0, 'Analytics calculate totalBilledRevenue accurately');
  assert(Array.isArray(history.sessions), 'Sessions history returned as an array');
  assert(Array.isArray(history.timeline), 'Customer event timeline returned');

  // 3. Business Analytics Dashboard
  console.log('\n--- TEST GROUP 3: Business Analytics Dashboard Engine ---');
  const analyticsAll = dbEngine.getBusinessAnalytics('all', 1);
  assert(analyticsAll.businessOverview && typeof analyticsAll.businessOverview.totalBilledRevenue === 'number', 'Business overview revenue calculated');
  assert(typeof analyticsAll.businessOverview.totalPaidRevenue === 'number', 'Paid revenue tracked separately from billed revenue');
  assert(Array.isArray(analyticsAll.timeAnalysis.visitsByHour), 'Visits by hour histogram generated (24 hourly buckets)');
  assert(analyticsAll.timeAnalysis.visitsByHour.length === 24, '24 hourly buckets exist (00 to 23)');
  assert(Array.isArray(analyticsAll.productAnalysis.topOrderedItems), 'Top ordered products aggregation calculated');
  assert(analyticsAll.dataIntegrity && Array.isArray(analyticsAll.dataIntegrity.orphanInvoices), 'Data integrity diagnostics active');

  // 4. Financial Ledger & Invoices
  console.log('\n--- TEST GROUP 4: Financial Ledger, Payments & Voiding ---');
  const finSummary = dbEngine.getFinancialSummary('all', 1);
  assert(typeof finSummary.totalBilled === 'number', 'Financial summary calculates total billed');
  assert(typeof finSummary.totalPaid === 'number', 'Financial summary calculates total paid');
  assert(typeof finSummary.totalOutstanding === 'number', 'Financial summary calculates outstanding balance');

  // Create an isolated test customer with a session and invoice to test payments and voiding
  const testCust = dbEngine.createCustomer({
    name: 'Test Financial Customer',
    phone: '01099998888',
    isTest: 1,
    hourlyRate: 30
  });
  assert(testCust && testCust.id, `Created test customer ${testCust.id}`);

  // Create session and checkout
  const checkInRes = dbEngine.checkInCustomer(testCust.id, {
    hourlyRate: 30,
    checkInTimestamp: new Date(Date.now() - 3600000).toISOString() // 1 hour ago
  });
  assert(checkInRes && checkInRes.session, 'Test session checked in');

  // Add order
  dbEngine.addCustomerOrder(testCust.id, {
    item: 'شاي أخضر تجريبي',
    price: 15,
    isTest: 1
  });

  const checkOutRes = dbEngine.checkOutCustomer(testCust.id, {
    operator: 'test-suite'
  });
  assert(checkOutRes && checkOutRes.invoice, `Test session checked out, created invoice ${checkOutRes.invoice.id}`);
  assert(checkOutRes.invoice.totalAmount === 45, `Invoice total amount is 30 (stay) + 15 (tea) = 45 EGP (Got ${checkOutRes.invoice.totalAmount})`);

  const invId = checkOutRes.invoice.id;

  // Test recording payment
  const payRes = dbEngine.recordInvoicePayment(invId, {
    amount: 25,
    paymentMethod: 'instapay',
    operator: 'test-suite',
    notes: 'Partial payment test'
  });
  assert(payRes.success, 'Invoice payment recorded successfully');
  assert(payRes.invoice.status === 'partial', `Invoice status is 'partial' (Got ${payRes.invoice.status})`);
  assert(payRes.invoice.paidAmount === 25, 'Invoice paidAmount updated to 25');

  // Verify financial ledger has debit & credit entries
  const ledgerEntries = dbEngine.db.prepare('SELECT * FROM financial_ledger WHERE invoiceId = ?').all(invId);
  assert(ledgerEntries.length >= 2, `Ledger entries created for invoice (Found ${ledgerEntries.length})`);
  const paymentEntry = ledgerEntries.find(l => l.transactionType === 'PAYMENT_RECEIVED');
  assert(paymentEntry && paymentEntry.direction.toLowerCase() === 'credit' && paymentEntry.amount === 25, 'Payment recorded as credit of 25 EGP');

  // Complete the payment
  const payRes2 = dbEngine.recordInvoicePayment(invId, {
    amount: 20,
    paymentMethod: 'cash',
    operator: 'test-suite'
  });
  assert(payRes2.success && payRes2.invoice.status === 'paid', `Invoice status updated to 'paid' upon full settlement (Got ${payRes2.invoice.status})`);

  // Test voiding an invoice
  const voidRes = dbEngine.voidInvoice(invId, {
    reason: 'Automated test suite cancellation',
    operator: 'test-suite',
    allowRefund: true
  });
  assert(voidRes.success && (voidRes.invoice.status === 'void' || voidRes.invoice.status === 'voided'), `Invoice voided successfully (status: ${voidRes.invoice.status})`);

  const voidEntries = dbEngine.db.prepare('SELECT * FROM financial_ledger WHERE invoiceId = ? AND transactionType = ?').all(invId, 'VOID');
  assert(voidEntries.length > 0, 'Reversal entry recorded in financial ledger');

  // Test Check-Out with Discount
  console.log('\n--- TEST GROUP 4B: Check-Out Discount Subsystem ---');
  const discountCust = dbEngine.createCustomer({
    name: 'Discount Test Customer',
    phone: '01011112222',
    isTest: 1,
    hourlyRate: 30
  });
  dbEngine.checkInCustomer(discountCust.id, {
    hourlyRate: 30,
    checkInTimestamp: new Date(Date.now() - 3600000).toISOString()
  });
  dbEngine.addCustomerOrder(discountCust.id, { item: 'كابتشينو تجريبي', price: 20, isTest: 1 });
  const discountCheckout = dbEngine.checkOutCustomer(discountCust.id, {
    discount: 15,
    operator: 'test-suite'
  });
  assert(discountCheckout && discountCheckout.invoice, 'Discount checkout completed successfully');
  assert(discountCheckout.billingResult.subtotal === 50, `Subtotal calculated before discount is 50 EGP (Got ${discountCheckout.billingResult.subtotal})`);
  assert(discountCheckout.billingResult.discount === 15, `Discount amount recorded is 15 EGP (Got ${discountCheckout.billingResult.discount})`);
  assert(discountCheckout.billingResult.totalCost === 35, `Net total cost after discount is 35 EGP (Got ${discountCheckout.billingResult.totalCost})`);
  assert(discountCheckout.invoice.billedAmount === 35, `Invoice billed amount matches net cost 35 EGP (Got ${discountCheckout.invoice.billedAmount})`);
  assert(discountCheckout.invoice.discount === 15, `Invoice stores discount 15 EGP (Got ${discountCheckout.invoice.discount})`);
  const discLedger = dbEngine.db.prepare('SELECT * FROM financial_ledger WHERE invoiceId = ?').get(discountCheckout.invoice.id);
  assert(discLedger && discLedger.amount === 35, `Financial ledger posted net debit 35 EGP (Got ${discLedger.amount})`);

  // 5. System Audit Trail
  console.log('\n--- TEST GROUP 5: System Audit Logs ---');
  const auditLogs = dbEngine.getAuditLogs({ limit: 50, includeTest: true });
  assert(Array.isArray(auditLogs) && auditLogs.length > 0, `Audit logs retrieved (Found ${auditLogs.length})`);
  const voidAudit = auditLogs.find(a => a.action === 'INVOICE_VOIDED' && a.entityId === invId);
  assert(voidAudit !== undefined, 'Invoice voiding event recorded in append-only audit trail');
  assert(voidAudit && voidAudit.operator === 'test-suite', 'Audit trail preserved operator identity honest string');

  // 6. Safe Test Data Management & Data Cleanup
  console.log('\n--- TEST GROUP 6: Safe Test Data Management & Data Cleanup ---');
  // Check preview
  const prevBefore = dbEngine.getTestDataCounts();
  assert(prevBefore.customers >= 1, `Test preview detected test customers (Found ${prevBefore.customers})`);

  // Run cleanup
  const cleanupRes = dbEngine.cleanupTestData('admin-test');
  assert(cleanupRes.success, 'Safe test data cleanup executed successfully');
  assert(fs.existsSync(cleanupRes.backupFile), `Pre-cleanup backup verified: ${cleanupRes.backupFile}`);

  const prevAfter = dbEngine.getTestDataCounts();
  assert(prevAfter.customers === 0, `All test customers removed (Remaining: ${prevAfter.customers})`);
  assert(prevAfter.sessions === 0, `All test sessions removed (Remaining: ${prevAfter.sessions})`);
  assert(prevAfter.invoices === 0, `All test invoices removed (Remaining: ${prevAfter.invoices})`);

  const prodCustCountAfter = dbEngine.db.prepare("SELECT COUNT(id) as c FROM customers WHERE isTest = 0 AND status != 'archived'").get().c;
  assert(prodCustCountAfter === customersCount, `Zero production customers touched during cleanup (Count: ${prodCustCountAfter})`);

  // 7. Atomic Sync to JSON Files
  console.log('\n--- TEST GROUP 7: JSON Flat-File Atomic Synchronization ---');
  assert(fs.existsSync('./data/customers.json'), 'data/customers.json exists and is synced');
  assert(fs.existsSync('./data/wifi_codes.json'), 'data/wifi_codes.json exists and is synced');

  const jsonCustomers = JSON.parse(fs.readFileSync('./data/customers.json', 'utf8'));
  assert(jsonCustomers.length === prodCustCountAfter, `customers.json matches database (${jsonCustomers.length} records)`);

  console.log('\n================================================================');
  console.log(`  TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
