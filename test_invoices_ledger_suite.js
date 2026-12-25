// Comprehensive Automated Test Suite for MIX POINT Invoices, Payments & General Ledger
// Verifies full payment, partial payment, balance derivation, cancellation, ledger balancing, and browser UI

process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer-core');
const db = require('./db.js');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function apiRequest(method, endpoint, data = null) {
  return new Promise((resolve, reject) => {
    const postData = data ? JSON.stringify(data) : null;
    const options = {
      hostname: 'localhost',
      port: 3000,
      path: endpoint,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'x-test-mode': 'true',
        ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {})
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runSuite() {
  console.log('================================================================');
  console.log('🧪 MIX POINT Invoices, Payments & General Ledger Audit Suite');
  console.log('================================================================\n');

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

  const testCustId = 'CUST-TEST-FIN';
  const testSessionId1 = 'SESS-TEST-FIN-01';
  const testSessionId2 = 'SESS-TEST-FIN-02';
  const testSessionId3 = 'SESS-TEST-FIN-03';

  function cleanTestFixtures() {
    try {
      db.db.prepare('DELETE FROM audit_logs WHERE entityId = ? OR description LIKE ?').run(testCustId, `%${testCustId}%`);
      db.db.prepare('DELETE FROM financial_ledger WHERE customerId = ?').run(testCustId);
      db.db.prepare('DELETE FROM invoices WHERE customerId = ?').run(testCustId);
      db.db.prepare('DELETE FROM sessions WHERE customerId = ?').run(testCustId);
      db.db.prepare('DELETE FROM customers WHERE id = ?').run(testCustId);
    } catch (e) {
      console.error('Fixture cleanup notice:', e.message);
    }
  }

  try {
    // 0. Setup test customer & isolated test invoices
    console.log('--- Phase 0: Test Fixtures Setup ---');
    cleanTestFixtures();

    const now = new Date().toISOString();
    db.db.prepare(`
      INSERT INTO customers (id, name, phone, email, status, balance, qrCode, hourlyRate, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, '', 'checked_out', 200.0, 'MIXPOINT:CUST-TEST-FIN', 30.0, ?, ?, 1)
    `).run(testCustId, 'عميل اختبار فحص الفواتير', '01009988776', now, now);

    // Invoice 1: Fractional unpaid invoice (150.40 EGP)
    const inv1Id = 'INV-TEST-01';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 1, ?, ?)
    `).run(inv1Id, 'REC-TEST-9001', testSessionId1, testCustId, 100.40, 50.00, 150.40, 0, 150.40, now, now);

    // Invoice 2: Unpaid invoice for cancellation test (85.00 EGP)
    const inv2Id = 'INV-TEST-02';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 1, ?, ?)
    `).run(inv2Id, 'REC-TEST-9002', testSessionId2, testCustId, 60.00, 25.00, 85.00, 0, 85.00, now, now);

    // Invoice 3: Paid invoice for refund/void test (120.00 EGP)
    const inv3Id = 'INV-TEST-03';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', 1, ?, ?)
    `).run(inv3Id, 'REC-TEST-9003', testSessionId3, testCustId, 80.00, 40.00, 120.00, 120.00, 0, now, now);
    db.db.prepare(`
      INSERT INTO financial_ledger (id, transactionType, direction, amount, customerId, invoiceId, description, status, createdAt, isTest)
      VALUES ('LED-TEST-03', 'PAYMENT_RECEIVED', 'credit', 120.00, ?, ?, 'دفعة فحص سابقة', 'posted', ?, 1)
    `).run(testCustId, inv3Id, now);

    console.log('  Fixture setup complete.\n');

    // 1. Payment Validation Tests
    console.log('--- Phase 1: Payment Validation & Execution ---');
    
    // Case 1.1: Reject empty amount
    const resEmpty = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, { amount: null });
    assert(resEmpty.status === 400 && resEmpty.body.success === false, 'Case 1.1: Correctly rejected empty payment amount');

    // Case 1.2: Reject negative amount
    const resNeg = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, { amount: -50 });
    assert(resNeg.status === 400 && resNeg.body.success === false, 'Case 1.2: Correctly rejected negative payment amount (-50)');

    // Case 1.3: Reject zero-value payment
    const resZero = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, { amount: 0 });
    assert(resZero.status === 400 && resZero.body.success === false, 'Case 1.3: Correctly rejected zero-value payment (0.00)');

    // Case 1.4: Reject overpayment exceeding remaining balance (150.40 < 200.00)
    const resOver = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, { amount: 200.00 });
    assert(resOver.status === 400 && resOver.body.success === false, 'Case 1.4: Correctly rejected payment exceeding remaining balance (200 > 150.40)');

    // Case 1.5: Record fractional partial payment (50.40 EGP)
    const resPartial = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, {
      amount: 50.40,
      paymentMethod: 'cash',
      operator: 'reception-test',
      notes: 'Partial payment test'
    });
    assert(resPartial.status === 200 && resPartial.body.success === true, 'Case 1.5: Fractional partial payment (50.40 EGP) succeeded');
    const partialData = resPartial.body.data || {};
    assert(partialData.remainingAmount === 100, `Case 1.5b: Remaining amount correctly updated to 100.00 EGP (got ${partialData.remainingAmount})`);
    assert(partialData.status === 'partial', `Case 1.5c: Invoice status correctly transitioned to "partial" (got ${partialData.status})`);

    // Case 1.6: Pay remaining balance in full (100.00 EGP)
    const resFull = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, {
      amount: 100.00,
      paymentMethod: 'instapay',
      operator: 'reception-test'
    });
    assert(resFull.status === 200 && resFull.body.success === true, 'Case 1.6: Full payment of remaining balance succeeded');
    const fullData = resFull.body.data || {};
    assert(fullData.remainingAmount === 0, `Case 1.6b: Remaining amount is exactly 0.00 EGP (got ${fullData.remainingAmount})`);
    assert(fullData.status === 'paid', `Case 1.6c: Invoice status correctly transitioned to "paid" (got ${fullData.status})`);

    // Case 1.7: Reject payment on already fully paid invoice
    const resAlreadyPaid = await apiRequest('POST', `/api/financial/invoices/${inv1Id}/pay`, { amount: 10.00 });
    assert(resAlreadyPaid.status === 400 && resAlreadyPaid.body.success === false, 'Case 1.7: Correctly blocked payment on already paid invoice');

    // Case 1.8: Concurrent payment mutex protection
    console.log('\n--- Phase 2: Concurrency & Atomicity Tests ---');
    const invConcId = 'INV-TEST-CONC';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, 'REC-TEST-CONC', 'SESS-TEST-CONC', ?, 50.0, 0, 50.0, 0, 50.0, 'unpaid', 1, ?, ?)
    `).run(invConcId, testCustId, now, now);

    // Send two payments concurrently
    const [conc1, conc2] = await Promise.all([
      apiRequest('POST', `/api/financial/invoices/${invConcId}/pay`, { amount: 50.00, paymentMethod: 'cash' }),
      apiRequest('POST', `/api/financial/invoices/${invConcId}/pay`, { amount: 50.00, paymentMethod: 'cash' })
    ]);
    const onePassedOneFailed = (conc1.body.success && !conc2.body.success) || (!conc1.body.success && conc2.body.success);
    assert(onePassedOneFailed, 'Case 2.1: Concurrent duplicate payment prevented (one succeeded, one rejected)');
    const dbConcInv = db.getInvoiceById(invConcId);
    assert(dbConcInv.paidAmount === 50.00, `Case 2.2: Concurrency safe - exactly 50.00 recorded, no overpayment (got ${dbConcInv.paidAmount})`);

    // 3. Invoice Cancellation & Voiding Tests
    console.log('\n--- Phase 3: Invoice Cancellation & Voiding Tests ---');
    
    // Case 3.1: Cancel eligible unpaid invoice (INV-TEST-02)
    const resVoidUnpaid = await apiRequest('POST', `/api/financial/invoices/${inv2Id}/void`, {
      reason: 'تجربة فحص الإلغاء للفاتورة غير المسددة',
      operator: 'reception-test'
    });
    assert(resVoidUnpaid.status === 200 && resVoidUnpaid.body.success === true, 'Case 3.1: Cancelled unpaid invoice successfully');
    const dbInv2 = db.getInvoiceById(inv2Id);
    assert(dbInv2.status === 'voided', 'Case 3.1b: Database status is "voided"');

    // Case 3.2: Re-cancelling already voided invoice is rejected
    const resReVoid = await apiRequest('POST', `/api/financial/invoices/${inv2Id}/void`, { reason: 'إلغاء مكرر' });
    assert(resReVoid.status === 400 && resReVoid.body.success === false, 'Case 3.2: Prevented re-cancelling already voided invoice');

    // Case 3.3: Prevent paying a cancelled invoice
    const resPayVoided = await apiRequest('POST', `/api/financial/invoices/${inv2Id}/pay`, { amount: 20.00 });
    assert(resPayVoided.status === 400 && resPayVoided.body.success === false, 'Case 3.3: Prevented payment on cancelled invoice');

    // Case 3.4: Void paid invoice without refund authorization -> blocked!
    const resVoidPaidBlocked = await apiRequest('POST', `/api/financial/invoices/${inv3Id}/void`, {
      reason: 'محاولة إلغاء فاتورة مسددة بدون استرداد',
      allowRefund: false
    });
    assert(resVoidPaidBlocked.status === 400 && resVoidPaidBlocked.body.success === false, 'Case 3.4: Blocked silent cancellation of paid invoice without refund authorization');

    // Case 3.5: Void paid invoice with explicit allowRefund: true -> succeeds with ledger balancing
    const resVoidPaidAllowed = await apiRequest('POST', `/api/financial/invoices/${inv3Id}/void`, {
      reason: 'إلغاء فاتورة مسددة مع استرداد المبلغ للخزينة',
      allowRefund: true,
      operator: 'reception-test'
    });
    if (resVoidPaidAllowed.status !== 200) {
      console.log('   [Case 3.5 Debug]', resVoidPaidAllowed.status, JSON.stringify(resVoidPaidAllowed.body));
    }
    assert(resVoidPaidAllowed.status === 200 && resVoidPaidAllowed.body.success === true, 'Case 3.5: Voided paid invoice with explicit refund authorization');
    
    // Check ledger entries for invoice 3
    const ledgerInv3 = db.db.prepare('SELECT * FROM financial_ledger WHERE invoiceId = ?').all(inv3Id);
    const hasRefundDebit = ledgerInv3.some(e => e.transactionType === 'REFUND_ISSUED' && e.direction === 'DEBIT');
    const hasVoidCredit = ledgerInv3.some(e => e.transactionType === 'VOID' && e.direction === 'CREDIT');
    assert(hasRefundDebit && hasVoidCredit, 'Case 3.5b: Ledger balanced with REFUND_ISSUED (debit) and VOID (credit)');

    // 4. Ledger & Balance Integrity
    console.log('\n--- Phase 4: Customer Balance & Ledger Reconciliation ---');
    const invBalanceId = 'INV-TEST-BAL';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, 'REC-TEST-BAL', 'SESS-TEST-BAL', ?, 50.0, 0, 50.0, 0, 50.0, 'unpaid', 1, ?, ?)
    `).run(invBalanceId, testCustId, now, now);

    // Customer balance before payment is 200
    const custBefore = db.getCustomerById(testCustId);
    assert(custBefore.balance === 200, `Case 4.1a: Initial customer balance is 200 EGP (got ${custBefore.balance})`);

    // Pay 50 EGP from balance
    const resPayBal = await apiRequest('POST', `/api/financial/invoices/${invBalanceId}/pay`, {
      amount: 50.00,
      paymentMethod: 'balance',
      operator: 'reception-test'
    });
    assert(resPayBal.status === 200 && resPayBal.body.success === true, 'Case 4.1b: Paid invoice using customer account balance');
    const custAfterPay = db.getCustomerById(testCustId);
    assert(custAfterPay.balance === 150, `Case 4.1c: Customer balance deducted to 150 EGP (got ${custAfterPay.balance})`);

    // Void the invoice with allowRefund: true
    const resVoidBal = await apiRequest('POST', `/api/financial/invoices/${invBalanceId}/void`, {
      reason: 'إلغاء فاتورة مسددة من الرصيد لاسترجاعه',
      allowRefund: true,
      operator: 'reception-test'
    });
    assert(resVoidBal.status === 200 && resVoidBal.body.success === true, 'Case 4.1d: Voided balance-paid invoice');
    const custAfterVoid = db.getCustomerById(testCustId);
    assert(custAfterVoid.balance === 200, `Case 4.1e: Customer balance fully restored back to 200 EGP (got ${custAfterVoid.balance})`);

    // 5. Browser UI Integration via Puppeteer
    console.log('\n--- Phase 5: Browser UI & Modals Verification ---');
    
    const invUiId = 'INV-TEST-UI-99';
    db.db.prepare(`
      INSERT INTO invoices (id, invoiceNumber, sessionId, customerId, timeCost, ordersTotal, billedAmount, paidAmount, outstandingAmount, status, isTest, createdAt, updatedAt)
      VALUES (?, 'REC-TEST-UI99', 'SESS-TEST-UI', ?, 150.40, 0, 150.40, 0, 150.40, 'unpaid', 1, ?, ?)
    `).run(invUiId, testCustId, now, now);

    const browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });

    page.on('dialog', async dialog => {
      await dialog.accept();
    });

    await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });

    // Switch to Financials Tab
    await page.evaluate(() => {
      const tabBtn = Array.from(document.querySelectorAll('.tab-btn')).find(b => b.textContent.includes('الماليات') || b.textContent.includes('الأستاذ العام'));
      if (tabBtn) tabBtn.click();
      // Uncheck finExcludeTest so test records can be inspected in UI test
      const excl = document.getElementById('finExcludeTest');
      if (excl) {
        excl.checked = false;
        window.loadFinancialLedger();
      }
    });
    await new Promise(r => setTimeout(r, 800));

    // Verify 9 columns in invoices table
    const colCount = await page.evaluate(() => {
      return document.querySelectorAll('#finInvoicesTable thead th').length;
    });
    assert(colCount === 9, `Case 5.1: Invoices table has exactly 9 optimized columns (got ${colCount})`);

    // Verify search bar exists and works
    const searchExists = await page.evaluate(() => !!document.getElementById('finSearchInput'));
    assert(searchExists, 'Case 5.2: Financial search bar is present in UI');

    // Test search filter for our UI invoice
    await page.type('#finSearchInput', 'REC-TEST-UI99');
    await new Promise(r => setTimeout(r, 700));

    const foundInvoices = await page.evaluate(() => {
      const rows = document.querySelectorAll('#finInvoicesTableBody tr');
      return Array.from(rows).map(r => r.innerText);
    });
    const foundUiInvoice = foundInvoices.some(txt => txt.includes('REC-TEST-UI99'));
    assert(foundUiInvoice, 'Case 5.3: Filtered table correctly displays searched invoice (REC-TEST-UI99)');

    // Test opening payment modal
    await page.evaluate((id) => {
      window.openRecordPaymentModal(id);
    }, invUiId);
    await new Promise(r => setTimeout(r, 600));

    const payModalVisible = await page.evaluate(() => {
      const m = document.getElementById('recordPaymentModal');
      return m && !m.classList.contains('hidden');
    });
    assert(payModalVisible, 'Case 5.4: Payment modal opened successfully');

    // Check prefilled amount and step attribute
    const payInputProps = await page.evaluate(() => {
      const input = document.getElementById('payAmountInput');
      return {
        value: input.value,
        step: input.step,
        min: input.min
      };
    });
    assert(payInputProps.value === '150.40', `Case 5.5: Amount input prefilled with exact remaining balance (got ${payInputProps.value})`);
    assert(payInputProps.step === 'any', `Case 5.6: Input has step="any" preventing fractional rejection (got ${payInputProps.step})`);

    // Test quick-fill 50% chip
    await page.evaluate(() => window.setPayAmountFraction(0.5));
    const halfVal = await page.evaluate(() => document.getElementById('payAmountInput').value);
    assert(Number(halfVal) === 75.20, `Case 5.7: Quick-fill 50% chip set amount to 75.20 EGP (got ${halfVal})`);

    // Test quick-fill full chip
    await page.evaluate(() => window.setPayAmountFull());
    const fullVal = await page.evaluate(() => document.getElementById('payAmountInput').value);
    assert(Number(fullVal) === 150.40, `Case 5.8: Quick-fill full chip restored 150.40 EGP (got ${fullVal})`);

    // Submit payment from UI
    await page.evaluate(() => {
      document.getElementById('recordPaymentForm').dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await new Promise(r => setTimeout(r, 1000));

    // Verify modal closed
    const payModalClosed = await page.evaluate(() => {
      const m = document.getElementById('recordPaymentModal');
      return m && m.classList.contains('hidden');
    });
    assert(payModalClosed, 'Case 5.9: Payment modal closed automatically after successful submission');

    // Verify invoice row now shows paid badge
    const updatedStatusText = await page.evaluate(() => {
      const rows = document.querySelectorAll('#finInvoicesTableBody tr');
      return Array.from(rows).find(r => r.innerText.includes('REC-TEST-UI99'))?.innerText || '';
    });
    assert(updatedStatusText.includes('مسددة بالكامل'), 'Case 5.10: Table row updated with "مسددة بالكامل" status badge');

    // Test Void Modal on Invoice 1 (which was paid)
    await page.evaluate((id) => {
      window.openVoidInvoiceModal(id);
    }, inv1Id);
    await new Promise(r => setTimeout(r, 600));

    const voidModalVisible = await page.evaluate(() => {
      const m = document.getElementById('voidInvoiceModal');
      return m && !m.classList.contains('hidden');
    });
    assert(voidModalVisible, 'Case 5.11: Void modal opened successfully');

    // Verify refund warning section is shown because invoice has paid money
    const refundSectionVisible = await page.evaluate(() => {
      const sec = document.getElementById('voidRefundSection');
      return sec && !sec.classList.contains('hidden');
    });
    assert(refundSectionVisible, 'Case 5.12: Void modal shows dynamic refund authorization section for paid invoice');

    await browser.close();

    // 6. Cleanup test records
    console.log('\n--- Phase 6: Clean Up Test Records ---');
    cleanTestFixtures();
    console.log('  Cleaned up all test records safely.');

  } catch (err) {
    console.error('Test suite error:', err);
    failed++;
  }

  console.log('\n================================================================');
  console.log(`🏁 Audit & Verification Complete: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  process.exit(failed > 0 ? 1 : 0);
}

runSuite();
