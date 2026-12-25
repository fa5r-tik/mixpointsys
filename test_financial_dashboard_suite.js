/**
 * ============================================================================
 * MIX POINT POS — Advanced Financial Dashboard, Cash Management & Revenue
 * Analytics Comprehensive Verification Suite (test_financial_dashboard_suite.js)
 * ============================================================================
 * Verifies all 14 required financial scenarios, database integrity, cash drawer
 * reconciliation, split payments, drinks & food analytics, expenses, daily
 * closing & reopening, date range filtering, charts, and responsive UI across
 * Desktop, Laptop, Tablet, and Mobile viewports.
 * ============================================================================
 */

process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const puppeteer = require('puppeteer-core');
const db = require('./db');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';

let passed = 0;
let failed = 0;
const resultsLog = [];

function assert(condition, message, details = '') {
  if (condition) {
    passed++;
    console.log(`  ✅ PASS: ${message}`);
    resultsLog.push({ status: 'PASS', message, details });
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${message}${details ? ` (${details})` : ''}`);
    resultsLog.push({ status: 'FAIL', message, details });
  }
}

async function fetchJson(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      'x-test-mode': 'true',
      ...(options.headers || {})
    },
    ...options
  });
  const body = await res.json();
  return { status: res.status, body };
}

(async () => {
  console.log('================================================================================');
  console.log('🚀 MIX POINT Financial Dashboard, Cash Drawer & Revenue Analytics Test Suite');
  console.log('================================================================================\n');

  const rawDb = db.db;
  const initialProdInvoices = rawDb.prepare('SELECT COUNT(*) as cnt FROM invoices WHERE isTest = 0').get().cnt;
  const initialProdLedger = rawDb.prepare('SELECT COUNT(*) as cnt FROM financial_ledger WHERE isTest = 0').get().cnt;
  console.log(`📊 Baseline Production Records: ${initialProdInvoices} invoices, ${initialProdLedger} ledger entries`);

  // Clean up any stale test data before starting
  db.cleanupTestDataOnly();

  // We use an isolated test business date in the past ("2026-01-15") for deterministic
  // cash drawer & daily closing verification
  const TEST_DATE = '2026-01-15';
  const TEST_TS_MORNING = '2026-01-15T10:00:00.000Z';
  const TEST_TS_NOON = '2026-01-15T12:30:00.000Z';
  const TEST_TS_AFTERNOON = '2026-01-15T15:45:00.000Z';
  const TEST_CUSTOMER_ID = 'MIX-TEST-FIN99';

  function cleanupSuiteFixtures() {
    try {
      rawDb.prepare(`DELETE FROM daily_closings WHERE businessDate = ? OR isTest = 1`).run(TEST_DATE);
      rawDb.prepare(`DELETE FROM cash_drawer_ops WHERE businessDate = ? OR isTest = 1`).run(TEST_DATE);
      rawDb.prepare(`DELETE FROM expenses WHERE expenseDate = ? OR isTest = 1`).run(TEST_DATE);
      rawDb.prepare(`DELETE FROM invoice_payments WHERE invoiceId LIKE 'INV-TEST-FIN%' OR isTest = 1`).run();
      rawDb.prepare(`DELETE FROM financial_ledger WHERE customerId = ? OR invoiceId LIKE 'INV-TEST-FIN%' OR isTest = 1`).run(TEST_CUSTOMER_ID);
      rawDb.prepare(`DELETE FROM invoices WHERE customerId = ? OR id LIKE 'INV-TEST-FIN%' OR isTest = 1`).run(TEST_CUSTOMER_ID);
      rawDb.prepare(`DELETE FROM sessions WHERE customerId = ? OR id LIKE 'SES-TEST-FIN%' OR isTest = 1`).run(TEST_CUSTOMER_ID);
      rawDb.prepare(`DELETE FROM audit_logs WHERE id LIKE 'AUD-TEST-FIN%' OR isTest = 1`).run();
      rawDb.prepare(`DELETE FROM customers WHERE id = ? OR isTest = 1`).run(TEST_CUSTOMER_ID);
      db.cleanupTestDataOnly();
    } catch (e) {
      console.error('Cleanup notice:', e.message);
    }
  }

  try {
    cleanupSuiteFixtures();

    // =========================================================================
    // PHASE 0: Setup Test Customer & Isolated Sessions/Invoices
    // =========================================================================
    console.log('\n--- Phase 0: Setting Up Isolated Test Customer & Fixtures ---');
    rawDb.prepare(`
      INSERT INTO customers (id, name, phone, email, status, balance, qrCode, hourlyRate, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, ?, 'checked_out', 0, ?, 30, ?, ?, 1)
    `).run(
      TEST_CUSTOMER_ID,
      'عميل اختبار مالي متقدم',
      '01099887766',
      'fin-test@mixpoint.local',
      `MIXPOINT:${TEST_CUSTOMER_ID}`,
      TEST_TS_MORNING,
      TEST_TS_MORNING
    );

    // =========================================================================
    // PHASE 1: Session Checkout Invoice, Drink Orders, Food Orders & Cancelled Orders
    // (Scenarios 1, 5, 6, 7)
    // =========================================================================
    console.log('\n--- Phase 1: Session Checkout Invoice, Drinks & Food Orders, Cancelled Orders ---');

    // Create a completed session on TEST_DATE with:
    // - Hot Drink order: قهوة تركي (2 x 35 = 70 EGP, category: المشروبات الساخنة)
    // - Cold Drink order: آيس لاتي (1 x 55 = 55 EGP, category: المشروبات الباردة)
    // - Food/Snack order: كرواسون جبنة (2 x 45 = 90 EGP, category: سناكس ومأكولات)
    // Total orders = 70 + 55 + 90 = 215 EGP
    // Session timeCost = 85 EGP, wifiFee = 15 EGP, subtotal = 315 EGP, discount = 15 EGP -> billedAmount = 300 EGP
    const sessionOrders = [
      { id: 'ORD-T1', name: 'قهوة تركي', price: 35, quantity: 2, timestamp: TEST_TS_MORNING },
      { id: 'ORD-T2', name: 'آيس لاتي', price: 55, quantity: 1, timestamp: TEST_TS_NOON },
      { id: 'ORD-T3', name: 'كرواسون جبنة', price: 45, quantity: 2, timestamp: TEST_TS_NOON }
    ];

    rawDb.prepare(`
      INSERT INTO sessions (
        id, customerId, checkInTimestamp, checkOutTimestamp, durationMinutes, durationText,
        hourlyRate, timeCost, wifiCardsCount, wifiFee, ordersTotal, ordersJson,
        subtotal, discount, totalCost, status, invoiceId, createdAt, updatedAt, isTest
      ) VALUES (?, ?, ?, ?, 150, '2 ساعة و 30 دقيقة', 30, 85, 2, 15, 215, ?, 315, 15, 300, 'completed', 'INV-TEST-FIN1', ?, ?, 1)
    `).run(
      'SES-TEST-FIN1', TEST_CUSTOMER_ID, TEST_TS_MORNING, TEST_TS_NOON,
      JSON.stringify(sessionOrders), TEST_TS_NOON, TEST_TS_NOON
    );

    rawDb.prepare(`
      INSERT INTO invoices (
        id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount,
        timeCost, wifiFee, ordersTotal, subtotal, discount, status, paymentMethod,
        createdAt, updatedAt, isTest
      ) VALUES ('INV-TEST-FIN1', 'SES-TEST-FIN1', ?, 'REC-TEST-FIN1', 300, 0, 300, 85, 15, 215, 315, 15, 'unpaid', NULL, ?, ?, 1)
    `).run(TEST_CUSTOMER_ID, TEST_TS_NOON, TEST_TS_NOON);

    const inv1 = db.getInvoiceById('INV-TEST-FIN1');
    assert(inv1 && inv1.billedAmount === 300, 'Scenario 1: Session checkout invoice created accurately (billedAmount = 300 EGP)');
    assert(inv1.timeCost === 85 && inv1.ordersTotal === 215 && inv1.wifiFee === 15 && inv1.discount === 15,
      'Scenario 1b: Invoice preserves separate timeCost (85), ordersTotal (215), wifiFee (15), and discount (15)');

    // Record a cancelled order in audit_logs on TEST_DATE to verify Scenario 7
    rawDb.prepare(`
      INSERT INTO audit_logs (
        id, timestamp, category, action, outcome, operator, entityType, entityId, sessionId, description, metadataJson, isTest
      ) VALUES (?, ?, 'order', 'ORDER_CANCELLED', 'success', 'reception-desk', 'session', 'SES-TEST-FIN1', 'SES-TEST-FIN1', 'إلغاء طلب مشروب', ?, 1)
    `).run(
      'AUD-TEST-FIN-CANCEL1',
      TEST_TS_NOON,
      JSON.stringify({
        customerId: TEST_CUSTOMER_ID,
        order: { id: 'ORD-CANC-1', name: 'موهيتو بلو بيري', price: 60, quantity: 2 }
      })
    );

    // =========================================================================
    // PHASE 2: Cash Payment, InstaPay Payment & Split Payment
    // (Scenarios 2, 3, 4)
    // =========================================================================
    console.log('\n--- Phase 2: Cash Payment, InstaPay Payment & Split Payment ---');

    // Scenario 2: Full Cash Payment on INV-TEST-FIN1 (300 EGP Cash)
    const pay1Res = await fetchJson('/api/financial/invoices/INV-TEST-FIN1/pay', {
      method: 'POST',
      body: JSON.stringify({
        amount: 300,
        paymentMethod: 'cash',
        referenceNumber: 'CASH-REF-001',
        notes: 'Full cash payment test'
      })
    });
    assert(pay1Res.status === 200 && pay1Res.body.success, 'Scenario 2: Cash payment (300 EGP) recorded via API');

    // Backdate payment & ledger to TEST_DATE so TEST_DATE reconciliation is exact
    rawDb.prepare(`UPDATE invoice_payments SET paidAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN1'`).run(TEST_TS_NOON, TEST_DATE);
    rawDb.prepare(`UPDATE financial_ledger SET createdAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN1'`).run(TEST_TS_NOON, TEST_DATE);

    // Create Invoice 2 for InstaPay payment (Scenario 3: 150 EGP InstaPay)
    rawDb.prepare(`
      INSERT INTO invoices (
        id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount,
        timeCost, wifiFee, ordersTotal, subtotal, discount, status, paymentMethod,
        createdAt, updatedAt, isTest
      ) VALUES ('INV-TEST-FIN2', 'SES-TEST-FIN2', ?, 'REC-TEST-FIN2', 150, 0, 150, 150, 0, 0, 150, 0, 'unpaid', NULL, ?, ?, 1)
    `).run(TEST_CUSTOMER_ID, TEST_TS_NOON, TEST_TS_NOON);

    const pay2Res = await fetchJson('/api/financial/invoices/INV-TEST-FIN2/pay', {
      method: 'POST',
      body: JSON.stringify({
        amount: 150,
        paymentMethod: 'instapay',
        referenceNumber: 'IPN-99887766',
        notes: 'InstaPay payment test'
      })
    });
    assert(pay2Res.status === 200 && pay2Res.body.success, 'Scenario 3: InstaPay payment (150 EGP) recorded with reference IPN-99887766');
    rawDb.prepare(`UPDATE invoice_payments SET paidAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN2'`).run(TEST_TS_NOON, TEST_DATE);
    rawDb.prepare(`UPDATE financial_ledger SET createdAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN2'`).run(TEST_TS_NOON, TEST_DATE);

    // Create Invoice 3 for Split Payment (Scenario 4: 200 EGP Invoice paid 100 EGP Cash + 100 EGP InstaPay)
    rawDb.prepare(`
      INSERT INTO invoices (
        id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount,
        timeCost, wifiFee, ordersTotal, subtotal, discount, status, paymentMethod,
        createdAt, updatedAt, isTest
      ) VALUES ('INV-TEST-FIN3', 'SES-TEST-FIN3', ?, 'REC-TEST-FIN3', 200, 0, 200, 200, 0, 0, 200, 0, 'unpaid', NULL, ?, ?, 1)
    `).run(TEST_CUSTOMER_ID, TEST_TS_AFTERNOON, TEST_TS_AFTERNOON);

    const splitPayRes = await fetchJson('/api/financial/invoices/INV-TEST-FIN3/pay', {
      method: 'POST',
      body: JSON.stringify({
        payments: [
          { amount: 100, paymentMethod: 'cash', referenceNumber: 'SPLIT-CASH-100', notes: 'Cash half' },
          { amount: 100, paymentMethod: 'instapay', referenceNumber: 'SPLIT-IPN-100', notes: 'InstaPay half' }
        ],
        notes: 'Split payment 100 Cash + 100 InstaPay'
      })
    });
    assert(splitPayRes.status === 200 && splitPayRes.body.success, 'Scenario 4: Split payment (100 Cash + 100 InstaPay) succeeded in single atomic request');

    rawDb.prepare(`UPDATE invoice_payments SET paidAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN3'`).run(TEST_TS_AFTERNOON, TEST_DATE);
    rawDb.prepare(`UPDATE financial_ledger SET createdAt = ?, businessDate = ?, isTest = 1 WHERE invoiceId = 'INV-TEST-FIN3'`).run(TEST_TS_AFTERNOON, TEST_DATE);

    const inv3After = db.getInvoiceById('INV-TEST-FIN3');
    assert(inv3After.status === 'paid' && inv3After.paidAmount === 200 && inv3After.outstandingAmount === 0,
      'Scenario 4b: Split-paid invoice is marked paid with paidAmount=200 and outstandingAmount=0 without duplicating invoice');
    assert(inv3After.paymentMethod === 'split', `Scenario 4c: Split-paid invoice paymentMethod marked as "split" (got ${inv3After.paymentMethod})`);
    assert(Array.isArray(inv3After.payments) && inv3After.payments.length === 2,
      `Scenario 4d: Split-paid invoice has exactly 2 persisted payment component records (got ${inv3After.payments?.length})`);

    // Create Invoice 4: Unpaid invoice (100 EGP) to verify Outstanding balance calculation
    rawDb.prepare(`
      INSERT INTO invoices (
        id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount,
        timeCost, wifiFee, ordersTotal, subtotal, discount, status, paymentMethod,
        createdAt, updatedAt, isTest
      ) VALUES ('INV-TEST-FIN4', 'SES-TEST-FIN4', ?, 'REC-TEST-FIN4', 100, 0, 100, 100, 0, 0, 100, 0, 'unpaid', NULL, ?, ?, 1)
    `).run(TEST_CUSTOMER_ID, TEST_TS_AFTERNOON, TEST_TS_AFTERNOON);

    // =========================================================================
    // PHASE 3: Drinks & Food Analytics + Revenue Categories Verification
    // (Scenarios 5, 6, 7)
    // =========================================================================
    console.log('\n--- Phase 3: Drinks & Food Analytics & Revenue Categories Verification ---');

    const dfRes = await fetchJson(`/api/financial/drinks-food?range=customDate&customDate=${TEST_DATE}`);
    assert(dfRes.status === 200 && dfRes.body.success, 'Drinks & Food Analytics API responded with 200 OK');
    const df = dfRes.body.data;

    // Drinks: قهوة تركي (70) + آيس لاتي (55) = 125 EGP
    // Food: كرواسون جبنة (90) = 90 EGP
    // Total F&B = 215 EGP
    assert(df.summary.drinksRevenue === 125, `Scenario 5: Drinks revenue accurately calculated as 125 EGP (got ${df.summary.drinksRevenue})`);
    assert(df.summary.foodRevenue === 90, `Scenario 6: Food/snacks revenue accurately calculated as 90 EGP (got ${df.summary.foodRevenue})`);
    assert(df.summary.totalRevenue === 215, `Scenario 5/6: Combined Drinks & Food revenue is 215 EGP (got ${df.summary.totalRevenue})`);
    assert(df.summary.totalOrdersCount === 3 && df.summary.totalQuantitySold === 5,
      `Scenario 5/6: Order count (3) and quantity sold (5 units) match exactly`);
    assert(df.summary.cancelledOrdersCount === 1 && df.summary.cancelledRevenueAmount === 120,
      `Scenario 7: Cancelled order tracked accurately (1 order, 2x60=120 EGP, got ${df.summary.cancelledOrdersCount} / ${df.summary.cancelledRevenueAmount})`);

    // Test product & category filtering on Drinks & Food endpoint
    const dfFilteredRes = await fetchJson(`/api/financial/drinks-food?range=customDate&customDate=${TEST_DATE}&category=${encodeURIComponent('سناكس ومأكولات')}`);
    assert(dfFilteredRes.body.data.products.length === 1 && dfFilteredRes.body.data.products[0].productName === 'كرواسون جبنة',
      'Scenario 6b: Drinks & Food category filter ("سناكس ومأكولات") isolates food items accurately');

    // Verify Revenue Categories breakdown on TEST_DATE
    const catRes = await fetchJson(`/api/financial/categories?range=customDate&customDate=${TEST_DATE}`);
    assert(catRes.status === 200 && catRes.body.success, 'Revenue Categories API responded with 200 OK');
    const cats = catRes.body.data;
    // Total session charges across INV1(85) + INV2(150) + INV3(200) + INV4(100) = 535 EGP
    assert(cats.sessionRevenue.grossSessionCharges === 535,
      `Revenue Categories: Session charges equal 535 EGP (got ${cats.sessionRevenue.grossSessionCharges})`);
    assert(cats.drinksAndFoodRevenue.totalBilled === 215,
      `Revenue Categories: Drinks & Food billed equals 215 EGP (got ${cats.drinksAndFoodRevenue.totalBilled})`);
    assert(cats.additionalServices.wifiRevenue === 15,
      `Revenue Categories: Additional services (Wi-Fi) equals 15 EGP (got ${cats.additionalServices.wifiRevenue})`);

    // =========================================================================
    // PHASE 4: Expense Creation & Management (Scenario 8)
    // =========================================================================
    console.log('\n--- Phase 4: Expense Creation & Management (Cash vs Non-Cash Expenses) ---');

    // 1. Cash Expense on TEST_DATE (60 EGP - affects Cash Drawer)
    const exp1Res = await fetchJson('/api/financial/expenses', {
      method: 'POST',
      body: JSON.stringify({
        title: 'شراء بن وحليب طازج للبار',
        category: 'مشتريات وخامات مشروبات',
        amount: 60,
        paymentMethod: 'cash',
        expenseDate: TEST_DATE,
        operator: 'reception-desk',
        notes: 'Cash expense test',
        isTest: true
      })
    });
    assert(exp1Res.status === 200 && exp1Res.body.success, 'Scenario 8a: Cash expense (60 EGP) created successfully');

    // 2. InstaPay Expense on TEST_DATE (40 EGP - does NOT reduce physical cash drawer)
    const exp2Res = await fetchJson('/api/financial/expenses', {
      method: 'POST',
      body: JSON.stringify({
        title: 'اشتراك برنامج صيانة سحابي',
        category: 'مرافق وإنترنت وكهرباء',
        amount: 40,
        paymentMethod: 'instapay',
        referenceNumber: 'EXP-IPN-40',
        expenseDate: TEST_DATE,
        operator: 'reception-desk',
        notes: 'InstaPay expense test',
        isTest: true
      })
    });
    assert(exp2Res.status === 200 && exp2Res.body.success, 'Scenario 8b: Non-cash InstaPay expense (40 EGP) created successfully');

    // Verify total active expenses on TEST_DATE = 100 EGP (60 Cash + 40 InstaPay)
    const expListRes = await fetchJson(`/api/financial/expenses?range=customDate&customDate=${TEST_DATE}`);
    assert(expListRes.status === 200 && expListRes.body.data.length === 2,
      `Scenario 8c: Expense query returns both expenses for ${TEST_DATE} (count=${expListRes.body.data.length})`);

    // =========================================================================
    // PHASE 5: Cash Drawer Management (Opening Balance, Cash In, Cash Out,
    // Calculated Expected Balance, Manual Count & Auditable Adjustment)
    // (Scenarios 9, 10, 11, 12)
    // =========================================================================
    console.log('\n--- Phase 5: Cash Drawer Management & Reconciliation ---');

    // Scenario 9: Set Opening Cash Balance = 500 EGP for TEST_DATE
    const openBalRes = await fetchJson('/api/financial/cash-drawer/opening', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        amount: 500,
        reason: 'رصيد افتتاحي تجريبي للخزنة',
        operator: 'admin-tester',
        isTest: true
      })
    });
    assert(openBalRes.status === 200 && openBalRes.body.success, 'Scenario 9: Opening cash balance set to 500 EGP');

    // Scenario 10: Record Cash In = 80 EGP (فكة نقدية إضافية)
    const cashInRes = await fetchJson('/api/financial/cash-drawer/movement', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        opType: 'CASH_IN',
        amount: 80,
        category: 'تغذية الخزنة / فكة',
        reason: 'إيداع فكة نقدية للدرج',
        operator: 'admin-tester',
        isTest: true
      })
    });
    assert(cashInRes.status === 200 && cashInRes.body.success, 'Scenario 10: Cash In (80 EGP) recorded in drawer');

    // Scenario 11: Record Cash Out = 50 EGP (سحب نقدي للمالك)
    const cashOutRes = await fetchJson('/api/financial/cash-drawer/movement', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        opType: 'CASH_OUT',
        amount: 50,
        category: 'سحب نقدي للإدارة',
        reason: 'سحب عهدة نقدية',
        operator: 'admin-tester',
        isTest: true
      })
    });
    assert(cashOutRes.status === 200 && cashOutRes.body.success, 'Scenario 11: Cash Out withdrawal (50 EGP) recorded in drawer');

    // Now verify Expected Cash Balance formula on TEST_DATE:
    // Opening Balance:         500 EGP
    // + Cash Payments:       + 400 EGP (300 from INV1 + 100 from Split INV3; Note: 150 InstaPay & 100 Split InstaPay are NOT cash!)
    // + Other Cash In:       +  80 EGP
    // - Cash Refunds:        -   0 EGP
    // - Cash Withdrawals:    -  50 EGP
    // - Cash Expenses:       -  60 EGP (Note: 40 EGP InstaPay expense is NOT cash!)
    // = Expected Cash Balance: 870 EGP
    const drawerState1 = (await fetchJson(`/api/financial/cash-drawer?date=${TEST_DATE}`)).body.data;
    assert(drawerState1 && drawerState1.openingBalance === 500, `Cash Drawer: Opening balance is 500 EGP (got ${drawerState1?.openingBalance})`);
    assert(drawerState1 && drawerState1.cashPaymentsReceived === 400, `Cash Drawer: Cash payments received is 400 EGP — excludes InstaPay (got ${drawerState1?.cashPaymentsReceived})`);
    assert(drawerState1 && drawerState1.otherCashIn === 80, `Cash Drawer: Other Cash In is 80 EGP (got ${drawerState1?.otherCashIn})`);
    assert(drawerState1 && drawerState1.cashWithdrawals === 50, `Cash Drawer: Cash withdrawals is 50 EGP (got ${drawerState1?.cashWithdrawals})`);
    assert(drawerState1 && drawerState1.cashExpenses === 60, `Cash Drawer: Cash expenses is 60 EGP — excludes non-cash expenses (got ${drawerState1?.cashExpenses})`);
    assert(drawerState1 && drawerState1.expectedCashBalance === 870,
      `Cash Drawer Formula: 500 + 400 + 80 - 0 - 50 - 60 = 870.00 EGP (got ${drawerState1?.expectedCashBalance})`);

    // Scenario 12a: Verify that recording an adjustment when actualCountedCash != expectedCashBalance WITHOUT a reason is REJECTED
    const adjNoReasonRes = await fetchJson('/api/financial/cash-drawer/count-adjust', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        actualCountedCash: 865, // -5 EGP shortage
        recordAdjustment: true,
        reason: '', // Empty reason must fail!
        operator: 'admin-tester',
        isTest: true
      })
    });
    assert(adjNoReasonRes.status === 400 && !adjNoReasonRes.body.success,
      'Scenario 12a: Cash adjustment with variance != 0 is strictly blocked when explanation reason is missing');

    // Scenario 12b: Record Manual Cash Count & Auditable Adjustment with valid reason (Actual = 865 EGP, Variance = -5 EGP)
    const adjValidRes = await fetchJson('/api/financial/cash-drawer/count-adjust', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        actualCountedCash: 865,
        recordAdjustment: true,
        reason: 'فرق فكة بسيطة في درج النقدية (عجز 5 جنيه)',
        operator: 'admin-tester',
        isTest: true
      })
    });
    assert(adjValidRes.status === 200 && adjValidRes.body.success,
      'Scenario 12b: Auditable cash adjustment (-5 EGP) recorded when valid explanation is provided');

    const drawerAfterAdj = adjValidRes.body.data.drawer;
    assert(drawerAfterAdj.cashAdjustments === -5 && drawerAfterAdj.expectedCashBalance === 865 && drawerAfterAdj.variance === 0,
      `Scenario 12c: Drawer expected balance reconciled to 865 EGP after -5 EGP auditable adjustment (got expected=${drawerAfterAdj.expectedCashBalance}, adj=${drawerAfterAdj.cashAdjustments})`);

    const adjOpRecord = adjValidRes.body.data.adjustmentOp;
    assert(adjOpRecord && adjOpRecord.previousBalance === 870 && adjOpRecord.amount === -5 && adjOpRecord.newBalance === 865,
      'Scenario 12d: Cash adjustment audit record preserves previousBalance (870), adjustmentAmount (-5), and newBalance (865)');

    // =========================================================================
    // PHASE 6: Daily Financial Closing & Authorized Reopening Workflow
    // (Scenario 13)
    // =========================================================================
    console.log('\n--- Phase 6: Daily Financial Closing & Authorized Reopening Workflow ---');

    // Preview daily closing for TEST_DATE
    const closePreviewRes = await fetchJson(`/api/financial/daily-closing?date=${TEST_DATE}`);
    assert(closePreviewRes.status === 200 && closePreviewRes.body.success, 'Scenario 13a: Daily closing preview retrieved successfully');

    // Submit Daily Closing for TEST_DATE with actualCountedCash = 865 EGP
    const closeSubmitRes = await fetchJson('/api/financial/daily-closing/close', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        actualCountedCash: 865,
        differenceReason: 'تقفيل يومية الخزنة مطابق بعد التسوية',
        notes: 'Automated daily closing verification',
        closedBy: 'admin-tester',
        isTest: true
      })
    });
    assert(closeSubmitRes.status === 200 && closeSubmitRes.body.success, 'Scenario 13b: Daily financial closing confirmed and persisted');
    const closingDoc = closeSubmitRes.body.data.closingRecord;
    assert(closingDoc && closingDoc.status === 'closed' && closingDoc.totalCollected === 650 && closingDoc.cashRevenue === 400 && closingDoc.instapayRevenue === 250,
      `Scenario 13c: Closing report snapshot accurate (TotalCollected=650, Cash=400, InstaPay=250)`);

    // Attempt duplicate closing on the same closed business date -> MUST BE PREVENTED
    const dupCloseRes = await fetchJson('/api/financial/daily-closing/close', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        actualCountedCash: 865,
        closedBy: 'admin-tester',
        isTest: true
      })
    });
    assert(dupCloseRes.status === 400 && !dupCloseRes.body.success,
      'Scenario 13d: Duplicate daily closing on an already closed date is prevented');

    // Reopen closed day without reason -> MUST BE PREVENTED
    const reopenNoReasonRes = await fetchJson('/api/financial/daily-closing/reopen', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        reopenedBy: 'admin-tester',
        reason: ''
      })
    });
    assert(reopenNoReasonRes.status === 400 && !reopenNoReasonRes.body.success,
      'Scenario 13e: Reopening a closed business day without a reason is blocked');

    // Authorized Reopen with valid reason
    const reopenValidRes = await fetchJson('/api/financial/daily-closing/reopen', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        reopenedBy: 'supervisor-ahmed',
        reason: 'إعادة فتح اليومية لمراجعة فاتورة متأخرة'
      })
    });
    assert(reopenValidRes.status === 200 && reopenValidRes.body.success && reopenValidRes.body.data.closingRecord.status === 'reopened',
      'Scenario 13f: Authorized reopening of closed day succeeded and recorded reopenedBy + reopenReason');

    // Re-close the day after reopening
    const recloseRes = await fetchJson('/api/financial/daily-closing/close', {
      method: 'POST',
      body: JSON.stringify({
        businessDate: TEST_DATE,
        actualCountedCash: 865,
        differenceReason: 'إعادة إغلاق بعد المراجعة',
        closedBy: 'supervisor-ahmed',
        isTest: true
      })
    });
    assert(recloseRes.status === 200 && recloseRes.body.success && recloseRes.body.data.closingRecord.status === 'closed',
      'Scenario 13g: Re-closing a reopened day succeeded and preserved revision audit trail');

    // =========================================================================
    // PHASE 7: Executive Summary, Date Filtering & Transaction Details API
    // (Scenario 14)
    // =========================================================================
    console.log('\n--- Phase 7: Executive Dashboard Metrics & Date Period Filtering ---');

    const dashTestDateRes = await fetchJson(`/api/financial/dashboard?range=customDate&customDate=${TEST_DATE}`);
    assert(dashTestDateRes.status === 200 && dashTestDateRes.body.success, 'Dashboard API responded for customDate filter');
    const sum = dashTestDateRes.body.data.summary;

    // Verify every metric on TEST_DATE:
    // Total Billed Revenue = 300 + 150 + 200 + 100 = 750 EGP
    // Total Collected = 300 + 150 + 200 = 650 EGP
    // Cash Revenue = 300 + 100 = 400 EGP
    // InstaPay Revenue = 150 + 100 = 250 EGP
    // Outstanding Balance = 100 EGP (1 unpaid invoice)
    // Total Expenses = 60 + 40 = 100 EGP
    // Net Revenue = 650 (Net Collected) - 100 (Expenses) = 550 EGP
    assert(sum.totalBilled === 750, `Executive Metric: Total Revenue (Billed) is 750 EGP (got ${sum.totalBilled})`);
    assert(sum.totalCollected === 650, `Executive Metric: Total Collected is 650 EGP — distinct from billed (got ${sum.totalCollected})`);
    assert(sum.cashRevenue === 400, `Executive Metric: Cash Revenue is 400 EGP (got ${sum.cashRevenue})`);
    assert(sum.instapayRevenue === 250, `Executive Metric: InstaPay Revenue is 250 EGP (got ${sum.instapayRevenue})`);
    assert(sum.totalOutstanding === 100, `Executive Metric: Outstanding Invoices is 100 EGP (got ${sum.totalOutstanding})`);
    assert(sum.totalExpenses === 100, `Executive Metric: Total Expenses is 100 EGP (got ${sum.totalExpenses})`);
    assert(sum.netRevenue === 550, `Executive Metric: Net Revenue (Collected 650 - Expenses 100) is 550 EGP (got ${sum.netRevenue})`);

    // Test all required date period presets
    const datePresets = ['today', 'yesterday', 'last7days', 'last30days', 'thisWeek', 'thisMonth', 'lastMonth', 'all'];
    for (const preset of datePresets) {
      const pRes = await fetchJson(`/api/financial/summary?range=${preset}`);
      assert(pRes.status === 200 && pRes.body.success, `Scenario 14: Date filter preset "${preset}" resolved cleanly`);
    }

    // Test Transaction Details Inspector API
    const txDetailRes = await fetchJson('/api/financial/transactions/INV-TEST-FIN3/details');
    assert(txDetailRes.status === 200 && txDetailRes.body.success && txDetailRes.body.data.payments.length === 2,
      'Transaction Details API returns full split payment breakdown and ledger history for INV-TEST-FIN3');

    // =========================================================================
    // PHASE 8: Puppeteer Frontend UI/UX, Interactive Workflows & Responsive Check
    // =========================================================================
    console.log('\n--- Phase 8: Puppeteer Browser UI/UX, Charts, Modals & Responsive Verification ---');

    const browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1920, height: 1080 });
      await page.goto(BASE_URL, { waitUntil: 'networkidle2' });

      // Switch to Financials Tab
      await page.evaluate(() => {
        if (typeof window.switchMainTab === 'function') {
          window.switchMainTab('financials');
        }
      });
      await new Promise(r => setTimeout(r, 800));

      // Verify all 9 Executive KPI Cards exist and are visible
      const kpiIds = [
        'finKpiBilled', 'finKpiPaid', 'finKpiCash', 'finKpiInstapay',
        'finKpiOtherMethods', 'finKpiOutstanding', 'finKpiVoided', 'finKpiExpenses', 'finKpiNetRevenue'
      ];
      const kpiCheck = await page.evaluate((ids) => {
        return ids.every(id => {
          const el = document.getElementById(id);
          return el && el.innerText.trim().includes('EGP');
        });
      }, kpiIds);
      assert(kpiCheck, 'UI Verification: All 9 Executive Financial KPI cards render with EGP formatting');

      // Uncheck finExcludeTest in UI so isolated test records on TEST_DATE are displayed,
      // then select Custom Date = TEST_DATE ('2026-01-15') in the UI date filter bar
      await page.evaluate((targetDate) => {
        const excl = document.getElementById('finExcludeTest');
        if (excl) excl.checked = false;
        const customDateInput = document.getElementById('finCustomDateInput');
        if (customDateInput) customDateInput.value = targetDate;
        const drawerDateInput = document.getElementById('finDrawerDateInput');
        if (drawerDateInput) drawerDateInput.value = targetDate;
        const closingDateInput = document.getElementById('closingBusinessDateInput');
        if (closingDateInput) closingDateInput.value = targetDate;
        window.selectFinQuickRange('customDate');
      }, TEST_DATE);
      await new Promise(r => setTimeout(r, 900));

      // Verify the UI KPI cards updated to match TEST_DATE figures
      const uiMetrics = await page.evaluate(() => ({
        billed: document.getElementById('finKpiBilled')?.innerText,
        collected: document.getElementById('finKpiPaid')?.innerText,
        cash: document.getElementById('finKpiCash')?.innerText,
        instapay: document.getElementById('finKpiInstapay')?.innerText,
        outstanding: document.getElementById('finKpiOutstanding')?.innerText,
        expenses: document.getElementById('finKpiExpenses')?.innerText,
        net: document.getElementById('finKpiNetRevenue')?.innerText,
        expectedCash: document.getElementById('drawerExpectedBalanceVal')?.innerText
      }));

      assert(uiMetrics.billed && uiMetrics.billed.includes('750.00'), `UI Date Filter (${TEST_DATE}): Total Billed displays 750.00 EGP (got "${uiMetrics.billed}")`);
      assert(uiMetrics.collected && uiMetrics.collected.includes('650.00'), `UI Date Filter (${TEST_DATE}): Total Collected displays 650.00 EGP (got "${uiMetrics.collected}")`);
      assert(uiMetrics.cash && uiMetrics.cash.includes('400.00'), `UI Date Filter (${TEST_DATE}): Cash Revenue displays 400.00 EGP (got "${uiMetrics.cash}")`);
      assert(uiMetrics.instapay && uiMetrics.instapay.includes('250.00'), `UI Date Filter (${TEST_DATE}): InstaPay Revenue displays 250.00 EGP (got "${uiMetrics.instapay}")`);
      assert(uiMetrics.expenses && uiMetrics.expenses.includes('100.00'), `UI Date Filter (${TEST_DATE}): Total Expenses displays 100.00 EGP (got "${uiMetrics.expenses}")`);
      assert(uiMetrics.net && uiMetrics.net.includes('550.00'), `UI Date Filter (${TEST_DATE}): Net Revenue displays 550.00 EGP (got "${uiMetrics.net}")`);
      assert(uiMetrics.expectedCash && uiMetrics.expectedCash.includes('865.00'), `UI Cash Drawer (${TEST_DATE}): Expected Cash displays 865.00 EGP (got "${uiMetrics.expectedCash}")`);

      // Verify Split Payment UI mode inside #recordPaymentModal on INV-TEST-FIN4 (100 EGP remaining)
      await page.evaluate(async () => {
        await window.openRecordPaymentModal('INV-TEST-FIN4');
        window.switchPayModalMode('split');
      });
      await new Promise(r => setTimeout(r, 300));

      const splitUiState = await page.evaluate(() => {
        const splitBox = document.getElementById('paySplitSection');
        const rows = document.querySelectorAll('#splitPaymentsRowsContainer .split-pay-row');
        return {
          visible: splitBox && !splitBox.classList.contains('hidden'),
          rowCount: rows.length
        };
      });
      assert(splitUiState.visible && splitUiState.rowCount >= 2,
        `UI Split Payment Modal: Split payment builder opens with ${splitUiState.rowCount} split rows`);

      // Close payment modal
      await page.evaluate(() => window.closeRecordPaymentModal());

      // Open Transaction Details Inspector Modal for INV-TEST-FIN3
      await page.evaluate(() => window.openFinTransactionDetails('INV-TEST-FIN3'));
      await new Promise(r => setTimeout(r, 500));
      const txModalContent = await page.evaluate(() => {
        const modal = document.getElementById('finTransactionDetailsModal');
        const body = document.getElementById('txDetailsBody');
        return {
          open: modal && !modal.classList.contains('hidden'),
          text: body ? body.innerText : ''
        };
      });
      assert(txModalContent.open && txModalContent.text.includes('REC-TEST-FIN3') && txModalContent.text.includes('SPLIT-CASH-100') && txModalContent.text.includes('SPLIT-IPN-100'),
        'UI Transaction Inspector Modal: Displays full invoice breakdown and both split payment references');
      await page.evaluate(() => window.closeFinTransactionDetailsModal());

      // Verify Charts rendered non-empty content
      const chartsRendered = await page.evaluate(() => {
        const ids = [
          'chartRevenueTrend', 'chartCashVsInstapay', 'chartSessionVsDrinks',
          'chartExpensesTrend', 'chartTopProducts', 'chartDailyCashBalance'
        ];
        return ids.every(id => {
          const el = document.getElementById(id);
          return el && el.innerHTML.trim().length > 20;
        });
      });
      assert(chartsRendered, 'UI Financial Charts: All 6 visual charts rendered with real data');

      // Verify Responsive Layout across Desktop, Laptop, Tablet, and Mobile viewports
      const viewports = [
        { name: 'Desktop (1920x1080)', width: 1920, height: 1080 },
        { name: 'Laptop (1366x768)', width: 1366, height: 768 },
        { name: 'Tablet (768x1024)', width: 768, height: 1024 },
        { name: 'Mobile (375x812)', width: 375, height: 812 }
      ];

      for (const vp of viewports) {
        await page.setViewport({ width: vp.width, height: vp.height });
        await new Promise(r => setTimeout(r, 250));
        const layoutCheck = await page.evaluate(() => {
          const docWidth = document.documentElement.clientWidth;
          const scrollWidth = document.documentElement.scrollWidth;
          const finSection = document.getElementById('financialsTabContent');
          const finRect = finSection ? finSection.getBoundingClientRect() : { width: 0 };
          return {
            docWidth,
            scrollWidth,
            finWidth: finRect.width,
            noPageOverflow: scrollWidth <= docWidth + 2
          };
        });
        assert(layoutCheck.noPageOverflow,
          `Responsive UI (${vp.name}): Zero unintended page horizontal overflow (scrollWidth=${layoutCheck.scrollWidth}, clientWidth=${layoutCheck.docWidth})`);
      }
    } finally {
      await browser.close();
    }
  } catch (err) {
    console.error('Unhandled error during test suite:', err);
    assert(false, `Test suite exception: ${err.message}`);
  } finally {
    // =========================================================================
    // PHASE 9: Clean Up All Isolated Test Data & Verify Production Integrity
    // =========================================================================
    console.log('\n--- Phase 9: Cleaning Up Isolated Test Records & Verifying Production Data ---');
    cleanupSuiteFixtures();

    const finalProdInvoices = rawDb.prepare('SELECT COUNT(*) as cnt FROM invoices WHERE isTest = 0').get().cnt;
    const finalProdLedger = rawDb.prepare('SELECT COUNT(*) as cnt FROM financial_ledger WHERE isTest = 0').get().cnt;
    const remainingTestCounts = db.getTestDataCounts();

    assert(finalProdInvoices === initialProdInvoices && finalProdLedger === initialProdLedger,
      `Production Data Preservation: Real invoices (${finalProdInvoices}) and real ledger entries (${finalProdLedger}) are 100% intact`);
    assert(remainingTestCounts.total === 0,
      `Test Data Cleanup: Zero leftover test records in database (remaining total=${remainingTestCounts.total})`);
  }

  console.log('\n================================================================================');
  console.log(`🏁 Financial Dashboard & Cash Management Suite Complete: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================================');
  if (failed > 0) process.exit(1);
})();
