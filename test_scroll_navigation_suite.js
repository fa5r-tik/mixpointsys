const puppeteer = require('puppeteer-core');
const path = require('path');

const BROWSER_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';

async function runTests() {
  console.log('🚀 Starting Comprehensive Scroll & Navigation Test Suite...');
  
  const browser = await puppeteer.launch({
    executablePath: BROWSER_PATH,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1280,900']
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  let passedTests = 0;
  let totalTests = 0;

  function assert(condition, message) {
    totalTests++;
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passedTests++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
    }
  }

  try {
    // Navigate to POS
    await page.goto(`${BASE_URL}/#pos`, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#rosterTableBody tr', { timeout: 10000 });
    await new Promise(r => setTimeout(r, 1000));

    console.log('\n--- Scenario A: Current Page Action (Scroll preservation during actions) ---');
    // Scroll down to 400
    await page.evaluate(() => window.scrollTo(0, 400));
    await new Promise(r => setTimeout(r, 200));
    let scrollYBefore = await page.evaluate(() => window.scrollY);
    assert(scrollYBefore >= 350, `Initial scroll applied: ${scrollYBefore}px`);

    // Simulate clicking in empty space (used to reset scroll due to ensureInputFocus)
    await page.evaluate(() => {
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }));
    });
    await new Promise(r => setTimeout(r, 200));
    let scrollYAfterClick = await page.evaluate(() => window.scrollY);
    assert(Math.abs(scrollYAfterClick - scrollYBefore) < 20, `Scroll preserved after empty space click: ${scrollYAfterClick}px (was ${scrollYBefore}px)`);

    // Trigger loadCustomerRoster (re-render)
    await page.evaluate(async () => {
      await window.loadCustomerRoster();
    });
    await new Promise(r => setTimeout(r, 500));
    let scrollYAfterRoster = await page.evaluate(() => window.scrollY);
    assert(Math.abs(scrollYAfterRoster - scrollYBefore) < 20, `Scroll preserved after roster re-render: ${scrollYAfterRoster}px (was ${scrollYBefore}px)`);

    console.log('\n--- Scenario B: Navigation (Intentional top policy + return scroll restoration) ---');
    // Save POS scroll at 450
    await page.evaluate(() => {
      window.scrollTo(0, 450);
      window.ScrollManager.saveTabScroll('pos');
    });
    await new Promise(r => setTimeout(r, 200));

    // Switch to Pricing tab
    await page.evaluate(() => window.switchMainTab('pricing'));
    await new Promise(r => setTimeout(r, 500));
    let pricingScrollY = await page.evaluate(() => window.scrollY);
    assert(pricingScrollY === 0, `New tab (pricing) follows intentional scroll-to-top policy: ${pricingScrollY}px`);

    // Scroll down in Pricing tab
    await page.evaluate(() => {
      window.scrollTo(0, 280);
      window.ScrollManager.saveTabScroll('pricing');
    });
    await new Promise(r => setTimeout(r, 200));

    // Switch back to POS tab
    await page.evaluate(() => window.switchMainTab('pos'));
    await new Promise(r => setTimeout(r, 500));
    let posReturnedScrollY = await page.evaluate(() => window.scrollY);
    assert(Math.abs(posReturnedScrollY - 450) < 20, `Returning to POS restored previous scroll: ${posReturnedScrollY}px (expected ~450px)`);

    // Switch back to Pricing tab
    await page.evaluate(() => window.switchMainTab('pricing'));
    await new Promise(r => setTimeout(r, 500));
    let pricingReturnedScrollY = await page.evaluate(() => window.scrollY);
    assert(Math.abs(pricingReturnedScrollY - 280) < 20, `Returning to Pricing restored previous scroll: ${pricingReturnedScrollY}px (expected ~280px)`);

    // Return to POS for next tests
    await page.evaluate(() => window.switchMainTab('pos'));
    await new Promise(r => setTimeout(r, 300));

    console.log('\n--- Scenario C: Dynamic Row Update (Financials / Live Table) ---');
    // Switch to financials tab
    await page.evaluate(() => window.switchMainTab('financials'));
    await new Promise(r => setTimeout(r, 800));
    await page.evaluate(() => window.scrollTo(0, 200));
    await new Promise(r => setTimeout(r, 200));
    let finBeforeY = await page.evaluate(() => window.scrollY);

    // Refresh financials table
    await page.evaluate(async () => {
      await window.loadFinancialLedger();
    });
    await new Promise(r => setTimeout(r, 500));
    let finAfterY = await page.evaluate(() => window.scrollY);
    assert(Math.abs(finAfterY - finBeforeY) < 20, `Financials table refresh preserved viewport position: ${finAfterY}px (was ${finBeforeY}px)`);

    console.log('\n--- Scenario D: Modal Background Scroll Lock & Restoration ---');
    await page.evaluate(() => window.switchMainTab('pos'));
    await new Promise(r => setTimeout(r, 400));
    await page.evaluate(() => window.scrollTo(0, 420));
    await new Promise(r => setTimeout(r, 200));
    let originScrollY = await page.evaluate(() => window.scrollY);

    // Open Add User Modal
    await page.evaluate(() => window.openAddUserModal());
    await new Promise(r => setTimeout(r, 300));

    let isModalOpen = await page.evaluate(() => document.body.classList.contains('modal-open'));
    assert(isModalOpen === true, 'Modal open added body.modal-open scroll lock');

    let recordedOrigin = await page.evaluate(() => window.ScrollManager.modalScrollOrigin);
    assert(Math.abs(recordedOrigin - originScrollY) < 20, `ScrollManager recorded modalScrollOrigin: ${recordedOrigin}px`);

    // Close Modal
    await page.evaluate(() => window.closeAddUserModal());
    await new Promise(r => setTimeout(r, 300));

    let isModalClosed = await page.evaluate(() => !document.body.classList.contains('modal-open'));
    assert(isModalClosed === true, 'Modal close removed body.modal-open');

    let restoredAfterModalY = await page.evaluate(() => window.scrollY);
    assert(Math.abs(restoredAfterModalY - originScrollY) < 20, `Background page scroll restored upon modal close: ${restoredAfterModalY}px (origin was ${originScrollY}px)`);

    console.log('\n--- Scenario E: SSE Live Data Refresh ---');
    await page.evaluate(() => window.scrollTo(0, 360));
    await new Promise(r => setTimeout(r, 200));
    let sseBeforeY = await page.evaluate(() => window.scrollY);

    // Emulate incoming SSE customer update triggering loadCustomerRoster()
    await page.evaluate(async () => {
      await window.loadCustomerRoster();
    });
    await new Promise(r => setTimeout(r, 400));
    let sseAfterY = await page.evaluate(() => window.scrollY);
    assert(Math.abs(sseAfterY - sseBeforeY) < 20, `SSE update preserved viewport without jumping: ${sseAfterY}px (was ${sseBeforeY}px)`);

    console.log('\n--- Scenario F: Browser History (Back / Forward popstate restoration) ---');
    // Ensure we are at POS #pos at scroll 400
    await page.evaluate(() => {
      window.scrollTo(0, 400);
    });
    await new Promise(r => setTimeout(r, 200));
    await page.evaluate(() => {
      window.ScrollManager.saveTabScroll('pos');
    });
    await new Promise(r => setTimeout(r, 200));

    // Navigate to Analytics #analytics
    await page.evaluate(() => {
      window.switchMainTab('analytics');
    });
    await new Promise(r => setTimeout(r, 500));
    await page.evaluate(() => {
      window.scrollTo(0, 220);
    });
    await new Promise(r => setTimeout(r, 200));
    await page.evaluate(() => {
      window.ScrollManager.saveTabScroll('analytics');
    });
    await new Promise(r => setTimeout(r, 200));

    // Browser Back (popstate)
    await page.evaluate(() => window.history.back());
    await new Promise(r => setTimeout(r, 600));

    let popTabPos = await page.evaluate(() => window.location.hash);
    let popScrollY = await page.evaluate(() => window.scrollY);
    assert(popTabPos === '#pos', `Browser Back restored URL hash to #pos (got ${popTabPos})`);
    assert(Math.abs(popScrollY - 400) < 25, `Browser Back restored previous scroll position: ${popScrollY}px (expected ~400px)`);

    // Browser Forward
    await page.evaluate(() => window.history.forward());
    await new Promise(r => setTimeout(r, 600));

    let fwdTab = await page.evaluate(() => window.location.hash);
    let fwdScrollY = await page.evaluate(() => window.scrollY);
    assert(fwdTab === '#analytics', `Browser Forward restored URL hash to #analytics (got ${fwdTab})`);
    assert(Math.abs(fwdScrollY - 220) < 25, `Browser Forward restored previous scroll position: ${fwdScrollY}px (expected ~220px)`);

    console.log(`\n==================================================`);
    console.log(`🏁 TEST SUITE RESULT: ${passedTests} / ${totalTests} PASSED (${Math.round(passedTests/totalTests*100)}%)`);
    console.log(`==================================================\n`);

  } catch (err) {
    console.error('Test Suite encountered an error:', err);
  } finally {
    await browser.close();
  }
}

runTests();
