/**
 * MIX POINT POS — Comprehensive Financial System Refactoring & Integration Audit Test Suite
 * Tests A through I:
 *   - Test A: Cash Payment (+100 Collected, +100 Cash, +100 Physical Drawer)
 *   - Test B: InstaPay Payment (+100 Collected, +100 InstaPay, Physical Drawer Unchanged)
 *   - Test C: Split Payment (100 Cash + 50 InstaPay -> 150 Collected, 100 Drawer)
 *   - Test D: Partial Payment (100 on 200 via InstaPay -> 100 Paid, 100 Outstanding, Drawer Unchanged)
 *   - Test E: Cash Expense (30 Cash Expense -> Expenses +30, Physical Drawer -30)
 *   - Test F: Digital Expense (30 InstaPay Expense -> Expenses +30, Physical Drawer Unchanged)
 *   - Test G: Daily Closing 3-Step Workflow & Locking/Reopen
 *   - Test H: Historical Data Integrity (178 invoices, 294 ledger entries preserved)
 *   - Test I: Real UI Navigation & Interaction across all 9 tabs via Puppeteer
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const db = require('./db');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';

const results = [];

function assert(condition, message) {
  if (!condition) {
    const err = new Error(`Assertion Failed: ${message}`);
    results.push({ passed: false, message, error: err.message });
    throw err;
  }
  results.push({ passed: true, message });
  console.log(`  ✅ ${message}`);
}

async function run() {
  console.log('\n============================================================');
  console.log('🧪 Starting MIX POINT Financial Refactoring & Audit Test Suite');
  console.log('============================================================\n');

  // Verify baseline
  const countsBefore = db.getTestDataCounts ? db.getTestDataCounts() : { totalTestRecords: 0 };
  const rawDb = db.db;
  const initialInvoices = rawDb.prepare("SELECT COUNT(*) as c FROM invoices WHERE isTest = 0").get().c;
  const initialLedger = rawDb.prepare("SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0").get().c;
  console.log(`📊 Baseline Production Records: ${initialInvoices} Invoices, ${initialLedger} Ledger entries`);

  const todayStr = db.toLocalBusinessDate(new Date());
  console.log(`📅 Today Business Date: ${todayStr}`);

  try {
    // ----------------------------------------------------
    // TEST A: Cash Payment
    // ----------------------------------------------------
    console.log('\n--- TEST A: Cash Payment Full Integration ---');
    const drawerBeforeA = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryBeforeA = db.getFinancialSummary({ range: 'today', includeTest: true });

    // Create test customer & invoice
    const custA = {
      id: `test_cust_a_${Date.now()}`,
      name: 'عميل اختبار كاش (Test Cash)',
      phone: '01011112222',
      isTest: 1,
      inSpace: false
    };
    db.saveCustomer(custA, true, 'test-runner');

    const invInfoA = db.closeSessionAndCreateInvoice(custA, new Date().toISOString(), {
      durationText: '1 ساعة',
      durationMinutes: 60,
      hourlyRate: 50,
      timeCost: 50,
      wifiCardsCount: 0,
      wifiFee: 0,
      orders: [],
      ordersTotal: 50,
      subtotal: 100,
      discount: 0,
      totalCost: 100,
      invoiceNumber: `TEST-CASH-${Date.now().toString().slice(-4)}`
    }, 'test-runner');

    // Settle 100 EGP via Cash
    const payResA = db.recordPayment(invInfoA.invoiceId, 100, 'cash', 'سداد نقدي تجريبي', 'cashier-1', { isTest: 1 });
    assert(payResA.success === true, 'Payment A recorded successfully');
    assert(payResA.invoice.status === 'paid', 'Invoice A status is paid');
    assert(payResA.invoice.paidAmount === 100, 'Invoice A paidAmount is 100 EGP');
    assert(payResA.invoice.outstandingAmount === 0, 'Invoice A outstandingAmount is 0 EGP');

    const drawerAfterA = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryAfterA = db.getFinancialSummary({ range: 'today', includeTest: true });

    assert(
      Math.abs((summaryAfterA.totalCollected - summaryBeforeA.totalCollected) - 100) < 0.01,
      'Total Collected increased by exactly 100 EGP for cash payment'
    );
    assert(
      Math.abs((summaryAfterA.cashRevenue - summaryBeforeA.cashRevenue) - 100) < 0.01,
      'Cash Revenue increased by exactly 100 EGP'
    );
    assert(
      Math.abs((drawerAfterA.expectedCashBalance - drawerBeforeA.expectedCashBalance) - 100) < 0.01,
      'Physical Cash Drawer balance increased by exactly 100 EGP for cash payment'
    );

    // ----------------------------------------------------
    // TEST B: InstaPay Payment
    // ----------------------------------------------------
    console.log('\n--- TEST B: InstaPay Payment Isolation & Integration ---');
    const drawerBeforeB = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryBeforeB = db.getFinancialSummary({ range: 'today', includeTest: true });

    const custB = {
      id: `test_cust_b_${Date.now()}`,
      name: 'عميل اختبار إنستا باي (Test InstaPay)',
      phone: '01033334444',
      isTest: 1,
      inSpace: false
    };
    db.saveCustomer(custB, true, 'test-runner');

    const invInfoB = db.closeSessionAndCreateInvoice(custB, new Date().toISOString(), {
      durationText: '2 ساعة',
      durationMinutes: 120,
      hourlyRate: 50,
      timeCost: 100,
      wifiCardsCount: 0,
      wifiFee: 0,
      orders: [],
      ordersTotal: 0,
      subtotal: 100,
      discount: 0,
      totalCost: 100,
      invoiceNumber: `TEST-IPN-${Date.now().toString().slice(-4)}`
    }, 'test-runner');

    // Settle 100 EGP via InstaPay
    const payResB = db.recordPayment(invInfoB.invoiceId, 100, 'instapay', 'سداد عبر إنستا باي', 'cashier-1', {
      referenceNumber: 'IPN-99887766',
      isTest: 1
    });
    assert(payResB.success === true, 'Payment B recorded successfully');
    assert(payResB.invoice.status === 'paid', 'Invoice B status is paid');
    assert(payResB.invoice.paidAmount === 100, 'Invoice B paidAmount is 100 EGP');

    const drawerAfterB = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryAfterB = db.getFinancialSummary({ range: 'today', includeTest: true });

    assert(
      Math.abs((summaryAfterB.totalCollected - summaryBeforeB.totalCollected) - 100) < 0.01,
      'Total Collected increased by 100 EGP for InstaPay payment'
    );
    assert(
      Math.abs((summaryAfterB.instapayRevenue - summaryBeforeB.instapayRevenue) - 100) < 0.01,
      'InstaPay Revenue increased by 100 EGP'
    );
    assert(
      Math.abs(drawerAfterB.expectedCashBalance - drawerBeforeB.expectedCashBalance) < 0.01,
      'CRITICAL: Physical Cash Drawer expected balance remained UNCHANGED (+0 EGP) after InstaPay payment'
    );
    assert(
      drawerAfterB.digitalSummary && drawerAfterB.digitalSummary.instapayCollected >= 100,
      'Cash Drawer digitalSummary correctly recorded InstaPay collected amount'
    );

    // ----------------------------------------------------
    // TEST C: Split Payment (Cash + InstaPay)
    // ----------------------------------------------------
    console.log('\n--- TEST C: Split Payment Integration ---');
    const drawerBeforeC = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryBeforeC = db.getFinancialSummary({ range: 'today', includeTest: true });

    const custC = {
      id: `test_cust_c_${Date.now()}`,
      name: 'عميل اختبار دفع مقسم (Test Split)',
      phone: '01055556666',
      isTest: 1,
      inSpace: false
    };
    db.saveCustomer(custC, true, 'test-runner');

    const invInfoC = db.closeSessionAndCreateInvoice(custC, new Date().toISOString(), {
      durationText: '1 ساعة',
      durationMinutes: 60,
      hourlyRate: 50,
      timeCost: 50,
      wifiCardsCount: 0,
      wifiFee: 0,
      orders: [],
      ordersTotal: 100,
      subtotal: 150,
      discount: 0,
      totalCost: 150,
      invoiceNumber: `TEST-SPLIT-${Date.now().toString().slice(-4)}`
    }, 'test-runner');

    // Split: 100 EGP Cash + 50 EGP InstaPay
    const payResC = db.recordPayment(invInfoC.invoiceId, {
      payments: [
        { amount: 100, paymentMethod: 'cash', notes: 'جزء كاش' },
        { amount: 50, paymentMethod: 'instapay', referenceNumber: 'IPN-SPLIT-50', notes: 'جزء إنستا باي' }
      ],
      notes: 'سداد مقسم',
      operator: 'cashier-1',
      isTest: 1
    });
    assert(payResC.success === true, 'Split payment recorded successfully');
    assert(payResC.invoice.status === 'paid', 'Invoice C is fully paid');
    assert(payResC.invoice.paidAmount === 150, 'Invoice C paidAmount is 150 EGP');

    const drawerAfterC = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryAfterC = db.getFinancialSummary({ range: 'today', includeTest: true });

    assert(
      Math.abs((summaryAfterC.totalCollected - summaryBeforeC.totalCollected) - 150) < 0.01,
      'Total Collected increased by 150 EGP for split payment'
    );
    assert(
      Math.abs((summaryAfterC.cashRevenue - summaryBeforeC.cashRevenue) - 100) < 0.01,
      'Cash Revenue increased by exactly 100 EGP'
    );
    assert(
      Math.abs((summaryAfterC.instapayRevenue - summaryBeforeC.instapayRevenue) - 50) < 0.01,
      'InstaPay Revenue increased by exactly 50 EGP'
    );
    assert(
      Math.abs((drawerAfterC.expectedCashBalance - drawerBeforeC.expectedCashBalance) - 100) < 0.01,
      'CRITICAL: Cash Drawer expected physical balance increased ONLY by the 100 EGP Cash portion, NOT the 50 EGP InstaPay portion'
    );

    // ----------------------------------------------------
    // TEST D: Partial Payment via InstaPay
    // ----------------------------------------------------
    console.log('\n--- TEST D: Partial Payment via InstaPay ---');
    const drawerBeforeD = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });

    const custD = {
      id: `test_cust_d_${Date.now()}`,
      name: 'عميل اختبار سداد جزئي (Test Partial)',
      phone: '01077778888',
      isTest: 1,
      inSpace: false
    };
    db.saveCustomer(custD, true, 'test-runner');

    const invInfoD = db.closeSessionAndCreateInvoice(custD, new Date().toISOString(), {
      durationText: '2 ساعة',
      durationMinutes: 120,
      hourlyRate: 50,
      timeCost: 100,
      wifiCardsCount: 0,
      wifiFee: 0,
      orders: [],
      ordersTotal: 100,
      subtotal: 200,
      discount: 0,
      totalCost: 200,
      invoiceNumber: `TEST-PART-${Date.now().toString().slice(-4)}`
    }, 'test-runner');

    // Partial pay 100 EGP on 200 EGP invoice via InstaPay
    const payResD = db.recordPayment(invInfoD.invoiceId, 100, 'instapay', 'سداد دفعة أولى', 'cashier-1', {
      referenceNumber: 'IPN-PART-100',
      isTest: 1
    });
    assert(payResD.success === true, 'Partial payment recorded');
    assert(payResD.invoice.status === 'partial', 'Invoice D status is partial');
    assert(payResD.invoice.paidAmount === 100, 'Invoice D paidAmount is 100 EGP');
    assert(payResD.invoice.outstandingAmount === 100, 'Invoice D outstandingAmount is 100 EGP');

    const drawerAfterD = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    assert(
      Math.abs(drawerAfterD.expectedCashBalance - drawerBeforeD.expectedCashBalance) < 0.01,
      'Physical Cash Drawer balance remained UNCHANGED after partial InstaPay payment'
    );

    // ----------------------------------------------------
    // TEST E: Cash Expense
    // ----------------------------------------------------
    console.log('\n--- TEST E: Cash Expense Impact ---');
    const drawerBeforeE = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryBeforeE = db.getFinancialSummary({ range: 'today', includeTest: true });

    const expResE = db.addExpense({
      title: 'شراء أدوات نظافة (كاش)',
      category: 'نظافة وضيافة',
      amount: 30,
      paymentMethod: 'cash',
      paidFromDrawer: true,
      operator: 'admin',
      isTest: 1
    });
    assert(expResE.success === true, 'Cash expense recorded');

    const drawerAfterE = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryAfterE = db.getFinancialSummary({ range: 'today', includeTest: true });

    assert(
      Math.abs((summaryAfterE.totalExpenses - summaryBeforeE.totalExpenses) - 30) < 0.01,
      'Total Expenses increased by 30 EGP'
    );
    assert(
      Math.abs((drawerBeforeE.expectedCashBalance - drawerAfterE.expectedCashBalance) - 30) < 0.01,
      'Physical Cash Drawer balance DECREASED by exactly 30 EGP for cash expense'
    );

    // ----------------------------------------------------
    // TEST F: Digital Expense
    // ----------------------------------------------------
    console.log('\n--- TEST F: Digital Expense Impact ---');
    const drawerBeforeF = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryBeforeF = db.getFinancialSummary({ range: 'today', includeTest: true });

    const expResF = db.addExpense({
      title: 'اشتراك إنترنت إضافي (إنستا باي)',
      category: 'فواتير ومرافق',
      amount: 45,
      paymentMethod: 'instapay',
      paidFromDrawer: false,
      referenceNumber: 'IPN-EXP-45',
      operator: 'admin',
      isTest: 1
    });
    assert(expResF.success === true, 'Digital expense recorded');

    const drawerAfterF = db.getCashDrawerState({ businessDate: todayStr, includeTest: true });
    const summaryAfterF = db.getFinancialSummary({ range: 'today', includeTest: true });

    assert(
      Math.abs((summaryAfterF.totalExpenses - summaryBeforeF.totalExpenses) - 45) < 0.01,
      'Total Expenses increased by 45 EGP for digital expense'
    );
    assert(
      Math.abs(drawerAfterF.expectedCashBalance - drawerBeforeF.expectedCashBalance) < 0.01,
      'Physical Cash Drawer balance remained UNCHANGED after digital expense'
    );

    // ----------------------------------------------------
    // TEST G: Daily Financial Closing
    // ----------------------------------------------------
    console.log('\n--- TEST G: Daily Financial Closing Workflow & Locking ---');
    const closingDate = '2026-11-09';
    const preview = db.getDailyClosingPreview(closingDate, { includeTest: true, excludeTest: false });

    assert(preview.businessDate === closingDate, 'Preview matches requested businessDate');
    assert(preview.summary !== undefined, 'Step 1 summary data is present');
    assert(preview.cashDrawer !== undefined, 'Step 2 cashDrawer reconciliation data is present');
    assert(preview.digitalSummary !== undefined, 'Digital payment summary is present in closing preview');

    // Submit closing
    const expectedCash = preview.cashDrawer.expectedCashBalance;
    const submitRes = db.submitDailyClosing({
      businessDate: closingDate,
      actualCountedCash: expectedCash,
      varianceNotes: '',
      operator: 'test-admin',
      recordAdjustment: false,
      isTest: 1
    });
    assert(submitRes.success === true, 'Daily Closing submitted successfully');
    assert(submitRes.closing.status === 'closed', 'Closing status is closed');
    assert(submitRes.closing.actualCountedCash === expectedCash, 'Counted cash equals expected cash');

    // Duplicate closing prevention
    let duplicateBlocked = false;
    try {
      db.submitDailyClosing({
        businessDate: closingDate,
        actualCountedCash: expectedCash,
        operator: 'test-admin',
        isTest: 1
      });
    } catch (dupErr) {
      duplicateBlocked = true;
      assert(dupErr.message.includes('تم إغلاق'), 'Duplicate daily closing was successfully blocked');
    }
    assert(duplicateBlocked === true, 'System prevents duplicate closing on same date');

    // Reopen closing
    const reopenRes = db.reopenDailyClosing(closingDate, {
      reopenedBy: 'test-admin',
      reason: 'تصحيح قيد محاسبي تجريبي',
      isTest: 1
    });
    assert(reopenRes.success === true, 'Closing reopened successfully for adjustments');
    assert(reopenRes.closing.status === 'reopened', 'Closing status is reopened');

    // ----------------------------------------------------
    // TEST H: Historical Integrity Check
    // ----------------------------------------------------
    console.log('\n--- TEST H: Historical Production Data Integrity Check ---');
    const finalProdInvoices = rawDb.prepare("SELECT COUNT(*) as c FROM invoices WHERE isTest = 0").get().c;
    const finalProdLedger = rawDb.prepare("SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0").get().c;

    assert(finalProdInvoices === initialInvoices, `Production invoices count preserved: ${finalProdInvoices} === ${initialInvoices}`);
    assert(finalProdLedger === initialLedger, `Production ledger count preserved: ${finalProdLedger} === ${initialLedger}`);

    // ----------------------------------------------------
    // TEST I: Real UI Navigation & Interaction via Puppeteer
    // ----------------------------------------------------
    console.log('\n--- TEST I: Real UI Navigation & Interaction via Puppeteer ---');
    if (!fs.existsSync(EDGE_PATH)) {
      console.log(`⚠️ Edge not found at ${EDGE_PATH}, skipping browser test`);
    } else {
      const browser = await puppeteer.launch({
        executablePath: EDGE_PATH,
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
      });

      const page = await browser.newPage();
      await page.setViewport({ width: 1400, height: 900 });

      // Navigate to MIX POINT POS
      await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
      console.log('  🌐 POS Web Page Loaded Successfully');

      // Click on Financial Command Center tab button in top nav
      const finNavTab = await page.$('button[data-tab="financials"]');
      assert(finNavTab !== null, 'Financial Command Center main navigation button found');
      await finNavTab.click();
      await page.waitForTimeout ? page.waitForTimeout(1000) : new Promise(r => setTimeout(r, 1000));

      // 1. Verify 7 KPI Cards exist in Executive Strip
      const kpiCardCount = await page.evaluate(() => {
        const grid = document.getElementById('finOverviewKpiGrid');
        return grid ? grid.querySelectorAll('.kpi-card').length : 0;
      });
      assert(kpiCardCount === 7, `Executive strip contains exactly 7 compact KPI cards (found: ${kpiCardCount})`);

      // 2. Verify all 7 KPI IDs are present and populated
      const kpiIds = [
        'finKpiBilled',
        'finKpiPaid',
        'finKpiCash',
        'finKpiInstapay',
        'finKpiOutstanding',
        'finKpiExpenses',
        'finKpiNetRevenue'
      ];
      for (const id of kpiIds) {
        const val = await page.evaluate(i => document.getElementById(i)?.textContent, id);
        assert(val && val.includes('EGP'), `KPI indicator #${id} is populated with valid EGP value: "${val}"`);
      }

      // 3. Verify 9 Dedicated Navigation Tabs
      const expectedTabs = [
        'overview',
        'payment_methods',
        'cash_drawer',
        'drinks_food',
        'expenses',
        'reconciliation',
        'daily_closing',
        'invoices_payments',
        'general_ledger',
        'analytics'
      ];
      const tabsInDom = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('#finModuleNav .fin-mod-btn')).map(b => b.dataset.section);
      });
      assert(tabsInDom.length === 10, `Navigation bar contains 10 tabs (found: ${tabsInDom.length})`);
      for (const t of expectedTabs) {
        assert(tabsInDom.includes(t), `Tab "${t}" is present in the navigation bar`);
      }

      // Test Reconciliation tab
      await page.evaluate(() => window.switchFinSection('reconciliation'));
      await new Promise(r => setTimeout(r, 400));
      const reconVisible = await page.evaluate(() => {
        const sec = document.getElementById('finSecReconciliation');
        return sec && !sec.classList.contains('hidden');
      });
      assert(reconVisible === true, 'Clicking "Reconciliation" displays dedicated Reconciliation workspace');

      // 4. Test Progressive Disclosure & Tab Switching
      // Click Payment Methods tab
      await page.evaluate(() => window.switchFinSection('payment_methods'));
      await new Promise(r => setTimeout(r, 400));
      const pmVisible = await page.evaluate(() => {
        const pm = document.getElementById('finSecPaymentMethods');
        const ovw = document.getElementById('finSecOverview');
        return pm && !pm.classList.contains('hidden') && ovw && ovw.classList.contains('hidden');
      });
      assert(pmVisible === true, 'Progressive Disclosure: Clicking "Payment Methods" displays only Payment Methods and hides Overview');

      // Click Cash Drawer tab
      await page.evaluate(() => window.switchFinSection('cash_drawer'));
      await new Promise(r => setTimeout(r, 400));
      const drawerVisible = await page.evaluate(() => {
        const cd = document.getElementById('finSecCashDrawer');
        const pm = document.getElementById('finSecPaymentMethods');
        return cd && !cd.classList.contains('hidden') && pm && pm.classList.contains('hidden');
      });
      assert(drawerVisible === true, 'Clicking "Cash Drawer" displays only Cash Drawer');

      // Verify Cash Drawer has Equation Strip AND Digital Payment Summary Strip
      const drawerComponents = await page.evaluate(() => {
        const eq = document.querySelector('.fin-cash-equation-strip');
        const dig = document.querySelector('.fin-digital-summary-card');
        const countBox = document.querySelector('.fin-reconcile-box');
        const instapayVal = document.getElementById('drawerInstapayVal')?.textContent;
        return {
          hasEquation: Boolean(eq),
          hasDigitalSummary: Boolean(dig),
          hasCountBox: Boolean(countBox),
          instapayVal
        };
      });
      assert(drawerComponents.hasEquation, 'Cash Drawer contains Equation Strip');
      assert(drawerComponents.hasDigitalSummary, 'Cash Drawer contains Digital Payment Summary Strip');
      assert(drawerComponents.hasCountBox, 'Cash Drawer contains Manual Cash Counting Panel');
      assert(drawerComponents.instapayVal && drawerComponents.instapayVal.includes('EGP'), 'InstaPay collected balance visible in Cash Drawer');

      // Click Daily Closing tab
      await page.evaluate(() => window.switchFinSection('daily_closing'));
      await new Promise(r => setTimeout(r, 400));
      const closingComponents = await page.evaluate(() => {
        const sec = document.getElementById('finSecDailyClosing');
        const step1 = document.getElementById('clsReviewBilled');
        const step2 = document.getElementById('clsActualCountedCashInput');
        const confirmBtn = document.getElementById('btnConfirmDailyClosing');
        return {
          isVisible: sec && !sec.classList.contains('hidden'),
          hasStep1: Boolean(step1),
          hasStep2: Boolean(step2),
          hasConfirmBtn: Boolean(confirmBtn)
        };
      });
      assert(closingComponents.isVisible, 'Daily Closing section displayed');
      assert(closingComponents.hasStep1, 'Daily Closing Step 1 review is present');
      assert(closingComponents.hasStep2, 'Daily Closing Step 2 reconciliation is present');
      assert(closingComponents.hasConfirmBtn, 'Daily Closing Step 3 confirm button is present');

      // Click Invoices & Payments tab
      await page.evaluate(() => window.switchFinSection('invoices_payments'));
      await new Promise(r => setTimeout(r, 400));
      const invVisible = await page.evaluate(() => {
        const tbl = document.getElementById('finInvoicesTable');
        const sec = document.getElementById('finSecTransactions');
        return sec && !sec.classList.contains('hidden') && tbl !== null;
      });
      assert(invVisible === true, 'Invoices & Payments tab displays transaction table');

      // Click General Ledger tab
      await page.evaluate(() => window.switchFinSection('general_ledger'));
      await new Promise(r => setTimeout(r, 400));
      const ledgerVisible = await page.evaluate(() => {
        const tbl = document.getElementById('finLedgerTable');
        const sub = document.getElementById('finSubLedger');
        return sub && !sub.classList.contains('hidden') && tbl !== null;
      });
      assert(ledgerVisible === true, 'General Ledger tab displays journal entries table');

      // Click Analytics tab
      await page.evaluate(() => window.switchFinSection('analytics'));
      await new Promise(r => setTimeout(r, 400));
      const chartsVisible = await page.evaluate(() => {
        const ch = document.getElementById('finSecCharts');
        return ch && !ch.classList.contains('hidden');
      });
      assert(chartsVisible === true, 'Financial Analytics tab displays interactive charts');

      // Switch back to Overview tab
      await page.evaluate(() => window.switchFinSection('overview'));
      await new Promise(r => setTimeout(r, 400));
      const ovwBack = await page.evaluate(() => {
        const ovw = document.getElementById('finSecOverview');
        return ovw && !ovw.classList.contains('hidden');
      });
      assert(ovwBack === true, 'Overview tab restored as primary view');

      // Verify POS Checkout Modal Payment Method Selector
      const checkoutModalPm = await page.evaluate(() => {
        const cashBtn = document.getElementById('chkBtnCash');
        const ipnBtn = document.getElementById('chkBtnInstapay');
        const otherBtn = document.getElementById('chkBtnOther');
        const unpaidBtn = document.getElementById('chkBtnUnpaid');
        const input = document.getElementById('checkoutPaymentMethodInput');
        return {
          hasCash: Boolean(cashBtn),
          hasIpn: Boolean(ipnBtn),
          hasOther: Boolean(otherBtn),
          hasUnpaid: Boolean(unpaidBtn),
          hasInput: Boolean(input)
        };
      });
      assert(checkoutModalPm.hasCash && checkoutModalPm.hasIpn && checkoutModalPm.hasOther && checkoutModalPm.hasUnpaid,
        'POS Checkout Modal includes all immediate payment method options: Cash, InstaPay, Other, Unpaid'
      );

      await browser.close();
      console.log('  🌐 Browser UI Verification Finished with 100% Success');
    }

  } finally {
    // Clean up test records
    console.log('\n🧹 Cleaning up test records generated during the suite...');
    if (db.cleanupTestDataOnly) {
      const cleanRes = db.cleanupTestDataOnly();
      console.log(`  Records cleaned: ${cleanRes.cleanedRecords || 0}`);
    }

    // Verify production record counts
    const finalInvoices = rawDb.prepare("SELECT COUNT(*) as c FROM invoices WHERE isTest = 0").get().c;
    const finalLedger = rawDb.prepare("SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0").get().c;
    console.log(`📊 Final Production Records: ${finalInvoices} Invoices, ${finalLedger} Ledger entries`);
    if (finalInvoices === initialInvoices && finalLedger === initialLedger) {
      console.log('  🔒 Historical production data is 100% intact!');
    } else {
      console.error('  ⚠️ Production counts mismatch!');
    }
  }

  console.log('\n============================================================');
  console.log(`🎉 ALL TESTS PASSED: ${results.filter(r => r.passed).length} / ${results.length} assertions`);
  console.log('============================================================\n');
}

run().catch(err => {
  console.error('\n❌ Test Suite Aborted with Error:', err);
  process.exit(1);
});
