// =============================================================================
// MIX POINT POS — UI CANCEL TREASURY TRANSACTION & MODAL BROWSER TEST
// =============================================================================

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const dbEngine = require('./db.js');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';
const SCREENSHOT_DIR = path.join(__dirname, 'screenshots_test');

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function runBrowserTest() {
  console.log('===============================================================');
  console.log('🌐 RUNNING BROWSER UI TEST: CANCEL TREASURY OPERATION & MODAL');
  console.log('===============================================================');

  if (!fs.existsSync(EDGE_PATH)) {
    console.log(`⚠️ Edge executable not found at ${EDGE_PATH}, skipping browser test`);
    return;
  }

  // 1. Create a test CASH_IN transaction for today
  const todayStr = dbEngine.toLocalBusinessDate(new Date());
  const resIn = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      businessDate: todayStr,
      type: 'CASH_IN',
      amount: 275.0,
      category: 'توريد كاش للتجربة',
      reason: 'توريد اختباري لفحص زر الإلغاء بالواجهة',
      operator: 'admin',
      isTest: false
    })
  });
  const inJson = await resIn.json();
  console.log('✅ Created test CASH_IN:', inJson.operationId);
  const testOpId = inJson.operationId;

  // 2. Launch headless Edge browser
  const browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: 'new',
    defaultViewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
  });

  const page = await browser.newPage();
  page.on('dialog', async dialog => {
    console.log('Dialog detected:', dialog.message());
    await dialog.accept();
  });

  try {
    console.log(`📍 Navigating to ${BASE_URL}...`);
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });

    // 3. Open Financial Command Center
    const finNavTab = await page.waitForSelector('button[data-tab="financials"]', { timeout: 10000 });
    await finNavTab.click();
    console.log('✅ Opened Financial Command Center');

    await new Promise(r => setTimeout(r, 1000));

    // 4. Navigate to Cash Drawer tab
    const tabDrawer = await page.waitForSelector('button[data-section="cash_drawer"]', { timeout: 10000 });
    await tabDrawer.click();
    console.log('✅ Navigated to Cash Drawer Tab');

    await page.waitForFunction(() => {
      const tbody = document.getElementById('cashDrawerOpsTableBody');
      return tbody && tbody.children.length > 0 && !tbody.innerText.includes('جاري التحميل');
    }, { timeout: 8000 });

    // 5. Verify 9 table headers
    const thCount = await page.evaluate(() => {
      const ths = document.querySelectorAll('#treasuryAuditTable thead th');
      return ths.length;
    });
    console.log(`✅ Table Headers Count: ${thCount} (Expected: 9)`);
    if (thCount !== 9) throw new Error(`Expected 9 columns in treasury table, found: ${thCount}`);

    // 6. Find the cancel button for the test transaction
    const cancelBtnSelector = `.btn-cancel-treasury-op[onclick*="${testOpId}"]`;
    await page.waitForSelector(cancelBtnSelector, { timeout: 8000 });
    console.log('✅ Found Cancel Transaction Button for Op:', testOpId);

    // 7. Click Cancel Button to open modal
    await page.$eval(cancelBtnSelector, el => el.click());
    await page.waitForFunction(() => {
      const modal = document.getElementById('cancelTreasuryOpModal');
      return modal && !modal.classList.contains('hidden');
    }, { timeout: 5000 });
    console.log('✅ Cancel Treasury Modal Opened Successfully');

    // 8. Verify modal fields
    const modalData = await page.evaluate(() => {
      return {
        id: document.getElementById('cancelOpIdDisplay')?.textContent,
        type: document.getElementById('cancelOpTypeDisplay')?.textContent,
        amount: document.getElementById('cancelOpAmountDisplay')?.textContent,
        reason: document.getElementById('cancelOpReasonDisplay')?.textContent
      };
    });
    console.log('🔍 Modal Display Data:', modalData);
    if (!modalData.amount.includes('275.00')) throw new Error(`Amount in modal mismatch: ${modalData.amount}`);

    // Capture screenshot of the modal
    const modalShotPath = path.join(SCREENSHOT_DIR, 'cancel_treasury_op_modal.png');
    await page.screenshot({ path: modalShotPath });
    console.log(`📸 Screenshot saved: ${modalShotPath}`);

    // 9. Fill in cancel reason and submit
    await page.type('#cancelOpReasonInput', 'تم تسجيل التوريد بالخطأ - تم التأكيد عبر اختبار الـ UI المباشر');
    await page.type('#cancelOpOperatorInput', 'مشرف الخزنة');

    const submitBtn = await page.$('#btnConfirmCancelOp');
    await submitBtn.click();
    console.log('⏳ Submitted cancellation...');

    // 10. Wait for modal to close and table to refresh
    await page.waitForFunction(() => {
      const modal = document.getElementById('cancelTreasuryOpModal');
      return modal && modal.classList.contains('hidden');
    }, { timeout: 6000 });
    console.log('✅ Modal closed automatically after success');

    // Give SSE / table a moment to re-render
    await new Promise(r => setTimeout(r, 1200));

    // 11. Verify that BOTH the cancelled row and the reversal row are rendered
    const auditStatus = await page.evaluate((opId) => {
      const rows = Array.from(document.querySelectorAll('#cashDrawerOpsTableBody tr'));
      const reversalRow = rows.find(r => r.innerHTML.includes('حركة عكسية') && r.innerHTML.includes(opId));
      const cancelledRow = rows.find(r => r.innerHTML.includes('ملغاة') && r.innerHTML.includes(opId));
      return {
        hasReversalRow: Boolean(reversalRow),
        hasCancelledRow: Boolean(cancelledRow),
        cancelledHasStrikethrough: Boolean(cancelledRow?.querySelector('s')),
        hasCancelButton: Boolean(cancelledRow?.querySelector('.btn-cancel-treasury-op'))
      };
    }, testOpId);

    console.log('🔍 Post-Cancellation Audit Trail Status:', auditStatus);
    if (!auditStatus.hasCancelledRow) {
      throw new Error('Cancelled row was not found in audit trail');
    }
    if (!auditStatus.hasReversalRow) {
      throw new Error('Reversal row was not found in audit trail');
    }
    if (auditStatus.hasCancelButton) {
      throw new Error('Cancel button must be removed from already cancelled transaction');
    }

    // Capture screenshot of the table with the cancelled row
    const successShotPath = path.join(SCREENSHOT_DIR, 'cancel_treasury_op_success.png');
    await page.screenshot({ path: successShotPath });
    console.log(`📸 Screenshot saved: ${successShotPath}`);

    console.log('🎉 BROWSER UI VERIFICATION COMPLETED WITH 100% SUCCESS!');
  } finally {
    await browser.close();

    // Clean up test data
    const db = dbEngine.db;
    db.prepare('DELETE FROM cash_drawer_ops WHERE id = ? OR referenceId = ?').run(testOpId, testOpId);
    db.prepare('DELETE FROM financial_ledger WHERE referenceNumber = ?').run(testOpId);
    db.prepare('DELETE FROM audit_logs WHERE entityId = ?').run(testOpId);
    db.prepare('DELETE FROM cash_drawer_ops WHERE isTest = 1').run();
    db.prepare('DELETE FROM financial_ledger WHERE isTest = 1').run();
    db.prepare('DELETE FROM audit_logs WHERE isTest = 1').run();
    console.log('🧹 Cleaned up browser test data');
  }
}

runBrowserTest().catch(err => {
  console.error('Browser test failed:', err);
  process.exit(1);
});
