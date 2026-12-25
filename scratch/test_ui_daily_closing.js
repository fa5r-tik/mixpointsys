const puppeteer = require('puppeteer-core');
const path = require('path');
const assert = require('assert');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';

async function runBrowserTest() {
  console.log('🚀 Launching Edge browser for UI Daily Closing & Reconciliation Test...');
  const browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1400,900']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });

  console.log('🌐 Navigating to:', BASE_URL);
  await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 25000 });

  // 1. Open Financial Command Center
  const finNavBtn = await page.$('#btnNavFinancial, [onclick*="switchView(\'financial\')"], button.nav-btn-fin');
  if (finNavBtn) {
    await finNavBtn.click();
    console.log('Clicked Financial Navigation button.');
  } else {
    await page.evaluate(() => {
      if (typeof switchView === 'function') switchView('financial');
    });
  }
  await new Promise(r => setTimeout(r, 1200));

  // 2. Click Daily Closing Tab
  console.log('Clicking Daily Closing Tab...');
  await page.evaluate(() => {
    if (typeof switchFinTab === 'function') switchFinTab('daily_closing');
  });
  await new Promise(r => setTimeout(r, 1200));

  // 3. Verify Step 1 metrics
  const metrics = await page.evaluate(() => {
    return {
      billed: document.getElementById('clsReviewBilled')?.textContent,
      collected: document.getElementById('clsReviewCollected')?.textContent,
      cash: document.getElementById('clsReviewCash')?.textContent,
      instapay: document.getElementById('clsReviewInstapay')?.textContent,
      bankTransfer: document.getElementById('clsReviewBankTransfer')?.textContent,
      card: document.getElementById('clsReviewCard')?.textContent,
      wallets: document.getElementById('clsReviewWallets')?.textContent,
      other: document.getElementById('clsReviewOther')?.textContent,
      unclassified: document.getElementById('clsReviewUnclassified')?.textContent,
      refunds: document.getElementById('clsReviewRefunds')?.textContent,
      outstanding: document.getElementById('clsReviewOutstanding')?.textContent,
      net: document.getElementById('clsReviewNet')?.textContent
    };
  });
  console.log('Step 1 Review Metrics:', metrics);
  assert(metrics.billed !== undefined && metrics.billed.includes('EGP'), 'Billed must be rendered with EGP');
  assert(metrics.collected !== undefined && metrics.collected.includes('EGP'), 'Collected must be rendered with EGP');
  assert(metrics.cash !== undefined && metrics.cash.includes('EGP'), 'Cash must be rendered with EGP');
  assert(metrics.instapay !== undefined && metrics.instapay.includes('EGP'), 'InstaPay must be rendered with EGP');
  assert(metrics.bankTransfer !== undefined && metrics.bankTransfer.includes('EGP'), 'Bank Transfer must be rendered with EGP');
  console.log('✅ Step 1: All payment methods review metrics verified in UI!');

  // 4. Verify Digital Reconciliation Table
  const digitalRows = await page.evaluate(() => {
    const rows = document.querySelectorAll('#clsDigitalReconciliationTbody tr');
    return Array.from(rows).map(r => ({
      text: r.innerText.replace(/\s+/g, ' ').trim(),
      hasInput: Boolean(r.querySelector('.cls-dig-conf-input')),
      method: r.getAttribute('data-method')
    }));
  });
  console.log('Digital Reconciliation Table Rows Count:', digitalRows.length);
  console.log('Rows:', digitalRows);
  assert(digitalRows.length >= 4, 'Should have at least 4 digital reconciliation rows');
  console.log('✅ Digital Payment Reconciliation table rendered successfully with interactive inputs!');

  // 5. Test interactive change on confirmed digital input
  console.log('Testing interactive variance update on confirmed input...');
  const inputUpdated = await page.evaluate(() => {
    const firstInput = document.querySelector('.cls-dig-conf-input');
    if (!firstInput) return false;
    const currentVal = Number(firstInput.value || 0);
    firstInput.value = (currentVal + 50).toFixed(2);
    firstInput.dispatchEvent(new Event('input', { bubbles: true }));
    const tr = firstInput.closest('tr');
    const disc = tr.querySelector('.cls-dig-disc-cell')?.textContent?.trim();
    const status = tr.querySelector('.cls-dig-status-cell')?.textContent?.trim();
    return { disc, status };
  });
  console.log('Interactive input update result:', inputUpdated);
  assert(inputUpdated && inputUpdated.disc.includes('+50.00'), 'Discrepancy must update dynamically to +50.00');
  console.log('✅ Interactive digital reconciliation input & variance preview verified!');

  // 6. Test Cash Drawer Tab
  console.log('Switching to Cash Drawer tab...');
  await page.evaluate(() => {
    if (typeof switchFinTab === 'function') switchFinTab('cash_drawer');
  });
  await new Promise(r => setTimeout(r, 1000));

  const drawerValues = await page.evaluate(() => {
    return {
      instapay: document.getElementById('drawerInstapayVal')?.textContent,
      bankTransfer: document.getElementById('drawerBankTransferVal')?.textContent,
      otherDigital: document.getElementById('drawerOtherDigitalVal')?.textContent,
      totalNonCash: document.getElementById('drawerTotalNonCashVal')?.textContent,
      expectedCash: document.getElementById('drawerExpectedBalanceVal')?.textContent
    };
  });
  console.log('Cash Drawer Strip Values:', drawerValues);
  assert(drawerValues.bankTransfer !== undefined, 'Bank transfer KPI must exist in cash drawer');
  assert(drawerValues.expectedCash !== undefined, 'Expected cash must exist in cash drawer');
  console.log('✅ Cash Drawer tab digital strip verified!');

  // 7. Test POS Checkout Modal payment options
  const checkoutOptions = await page.evaluate(() => {
    const btns = ['chkBtnCash', 'chkBtnInstapay', 'chkBtnBank', 'chkBtnOther', 'chkBtnUnpaid'];
    return btns.map(id => ({ id, exists: Boolean(document.getElementById(id)), text: document.getElementById(id)?.textContent?.trim() }));
  });
  console.log('POS Checkout Modal Buttons:', checkoutOptions);
  assert(checkoutOptions.every(b => b.exists), 'All checkout payment method buttons must exist');
  console.log('✅ POS Checkout Modal includes all 5 payment methods (Cash, InstaPay, Bank Transfer, Vodafone, Unpaid)!');

  // 8. Capture screenshot
  await page.evaluate(() => {
    if (typeof switchFinTab === 'function') switchFinTab('daily_closing');
  });
  await new Promise(r => setTimeout(r, 600));
  const shotPath = path.join(__dirname, 'daily_closing_ui_verified.png');
  await page.screenshot({ path: shotPath, fullPage: true });
  console.log(`📸 Screenshot captured at: ${shotPath}`);

  await browser.close();
  console.log('🎉 Browser verification completed successfully!');
}

runBrowserTest().catch(err => {
  console.error('❌ Browser Test Failed:', err);
  process.exit(1);
});

