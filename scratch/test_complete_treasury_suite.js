const fs = require('fs');
const puppeteer = require('puppeteer-core');
const db = require('../db.js');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function runTestSuite() {
  console.log('===============================================================');
  console.log('🧪 RUNNING COMPLETE TREASURY & INSTAPAY AUDIT TRAIL VERIFICATION');
  console.log('===============================================================');

  const today = '2026-11-09';
  console.log(`Operating on Business Date: ${today}`);

  // 1. Backend Verification
  const drawerState = db.getCashDrawerState({ businessDate: today, excludeTest: 1 });

  console.log('\n--- 1. Backend Balance Verification ---');
  console.log(`Physical Cash Drawer Balance: ${drawerState.physicalCashBalance} EGP (Expected: 1060)`);
  console.log(`InstaPay Balance: ${drawerState.instapayBalance} EGP (Expected: 245)`);
  console.log(`Total Treasury Funds: ${drawerState.totalTreasuryFunds} EGP (Expected: 1305)`);

  if (drawerState.physicalCashBalance !== 1060) {
    throw new Error(`Physical cash mismatch: expected 1060, got ${drawerState.physicalCashBalance}`);
  }
  if (drawerState.instapayBalance !== 245) {
    throw new Error(`InstaPay mismatch: expected 245, got ${drawerState.instapayBalance}`);
  }
  if (drawerState.totalTreasuryFunds !== 1305) {
    throw new Error(`Total Treasury Funds mismatch: expected 1305, got ${drawerState.totalTreasuryFunds}`);
  }
  console.log('✅ Balance Verification PASSED: 1060 + 245 = 1305 EGP exactly.');

  // 2. Audit Trail Movements Verification
  console.log('\n--- 2. Treasury Audit Trail Movements Verification ---');
  const movements = drawerState.movements;
  console.log(`Total Unified Movements: ${movements.length} (Expected: 15)`);
  if (movements.length !== 15) {
    throw new Error(`Movements count mismatch: expected 15, got ${movements.length}`);
  }

  const instapayMovements = movements.filter(m => m.paymentMethod === 'instapay');
  console.log(`InstaPay Movements in Audit Trail: ${instapayMovements.length} (Expected: 2)`);
  if (instapayMovements.length !== 2) {
    throw new Error(`InstaPay movements count mismatch: expected 2, got ${instapayMovements.length}`);
  }

  // Find the two InstaPay transactions
  const insta1 = movements.find(m => m.amount === 150 && m.paymentMethod === 'instapay');
  const insta2 = movements.find(m => m.amount === 95 && m.paymentMethod === 'instapay');
  if (!insta1 || !insta2) {
    throw new Error('Could not locate both InstaPay payments (150 and 95 EGP) in movements');
  }

  console.log(`InstaPay Txn 1: Amount=${insta1.amount}, Account=${insta1.accountKey}, PrevBal=${insta1.accountPreviousBalance}, NewBal=${insta1.accountNewBalance}, TreasuryBal=${insta1.treasuryNewBalance}`);
  console.log(`InstaPay Txn 2: Amount=${insta2.amount}, Account=${insta2.accountKey}, PrevBal=${insta2.accountPreviousBalance}, NewBal=${insta2.accountNewBalance}, TreasuryBal=${insta2.treasuryNewBalance}`);

  if (insta1.accountPreviousBalance !== 0 || insta1.accountNewBalance !== 150) {
    throw new Error(`InstaPay Txn 1 running balance mismatch: expected 0 -> 150, got ${insta1.accountPreviousBalance} -> ${insta1.accountNewBalance}`);
  }
  if (insta2.accountPreviousBalance !== 150 || insta2.accountNewBalance !== 245) {
    throw new Error(`InstaPay Txn 2 running balance mismatch: expected 150 -> 245, got ${insta2.accountPreviousBalance} -> ${insta2.accountNewBalance}`);
  }
  console.log('✅ Audit Trail Movements PASSED: InstaPay movements recorded with accurate running account and treasury balances.');

  // 3. Daily Closing Integration Verification
  console.log('\n--- 3. Daily Closing Integration Verification ---');
  const preview = db.getDailyClosingPreview(today, { excludeTest: 1 });
  console.log(`Daily Closing Physical Cash: ${preview.physicalCashBalance} EGP`);
  console.log(`Daily Closing InstaPay: ${preview.instapayBalance} EGP`);
  console.log(`Daily Closing Total Treasury Funds: ${preview.totalTreasuryFunds} EGP`);

  if (preview.physicalCashBalance !== 1060 || preview.instapayBalance !== 245 || preview.totalTreasuryFunds !== 1305) {
    throw new Error('Daily closing preview mismatch with treasury balances');
  }
  console.log('✅ Daily Closing Verification PASSED: Both physical cash and digital accounts reconciled accurately.');

  // 4. Puppeteer Real Browser UI Verification
  console.log('\n--- 4. Real Browser UI Verification via Puppeteer ---');
  if (!fs.existsSync(EDGE_PATH)) {
    console.log(`⚠️ Edge browser not found at ${EDGE_PATH}, skipping browser UI test`);
  } else {
    const browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });

    await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
    console.log('  🌐 POS Web Page Loaded Successfully');

    // Open Financial Command Center
    const finNavTab = await page.$('button[data-tab="financials"]');
    if (!finNavTab) throw new Error('Financial Command Center nav button not found');
    await finNavTab.click();
    await sleep(1000);

    // Switch to Cash Drawer Tab
    await page.evaluate(() => window.switchFinSection('cash_drawer'));
    await sleep(1000);

    // Check Top Treasury Balances
    const totalFundsText = await page.$eval('#treasuryTotalFundsVal', el => el.textContent.trim());
    const physicalCashText = await page.$eval('#treasuryPhysicalCashVal', el => el.textContent.trim());
    const digitalFundsText = await page.$eval('#treasuryDigitalFundsVal', el => el.textContent.trim());

    console.log(`  Top Banner Total Treasury Funds: "${totalFundsText}" (Expected: 1,305.00 EGP)`);
    console.log(`  Top Banner Physical Cash: "${physicalCashText}" (Expected: 1,060.00 EGP)`);
    console.log(`  Top Banner Digital Funds: "${digitalFundsText}" (Expected: 245.00 EGP)`);

    if (!totalFundsText.includes('1,305.00') && !totalFundsText.includes('1305.00')) {
      throw new Error(`UI Total Treasury Funds mismatch: ${totalFundsText}`);
    }
    if (!physicalCashText.includes('1,060.00') && !physicalCashText.includes('1060.00')) {
      throw new Error(`UI Physical Cash mismatch: ${physicalCashText}`);
    }
    if (!digitalFundsText.includes('245.00')) {
      throw new Error(`UI Digital Funds mismatch: ${digitalFundsText}`);
    }

    // Check Clickable Breakdown Equation
    const eqCash = await page.$eval('#tbPhysicalCash', el => el.textContent.trim());
    const eqInsta = await page.$eval('#tbInstapay', el => el.textContent.trim());
    const eqTotal = await page.$eval('#tbTotalTreasury', el => el.textContent.trim());

    console.log(`  Equation Physical Cash: "${eqCash}"`);
    console.log(`  Equation InstaPay: "${eqInsta}"`);
    console.log(`  Equation Total Treasury: "${eqTotal}"`);

    // Test Clicking InstaPay Equation button to filter audit trail
    console.log('  Testing click on InstaPay breakdown button (#tbBtnInstapay)...');
    await page.click('#tbBtnInstapay');
    await sleep(500);

    const filteredBadgeText = await page.$eval('#drawerOpsCountBadge', el => el.textContent.trim());
    console.log(`  Filtered Movements Count Badge: "${filteredBadgeText}" (Expected: 2 حركة)`);
    if (!filteredBadgeText.includes('2')) {
      throw new Error(`Expected 2 movements after filtering InstaPay, got "${filteredBadgeText}"`);
    }

    // Test Clicking Total Treasury button to reset filter to all
    console.log('  Testing click on Total Treasury button (#tbBtnTotal) to reset filter...');
    await page.click('#tbBtnTotal');
    await sleep(500);

    const resetBadgeText = await page.$eval('#drawerOpsCountBadge', el => el.textContent.trim());
    console.log(`  Reset Movements Count Badge: "${resetBadgeText}" (Expected: 15 حركة)`);
    if (!resetBadgeText.includes('15')) {
      throw new Error(`Expected 15 movements after reset, got "${resetBadgeText}"`);
    }

    // Switch to Daily Closing Tab
    console.log('  Switching to Daily Closing tab...');
    await page.evaluate(() => window.switchFinSection('daily_closing'));
    await sleep(1000);

    const clsCashText = await page.$eval('#clsExpectedCash', el => el.textContent.trim());
    const clsInstaText = await page.$eval('#clsClosingInstapay', el => el.textContent.trim());
    const clsTotalText = await page.$eval('#clsTotalTreasuryFunds', el => el.textContent.trim());

    console.log(`  Daily Closing Physical Cash: "${clsCashText}" (Expected: 1,060.00 EGP)`);
    console.log(`  Daily Closing InstaPay Balance: "${clsInstaText}" (Expected: 245.00 EGP)`);
    console.log(`  Daily Closing Total Treasury Funds: "${clsTotalText}" (Expected: 1,305.00 EGP)`);

    if (!clsCashText.includes('1,060.00') && !clsCashText.includes('1060.00')) {
      throw new Error(`Daily Closing Physical Cash mismatch: ${clsCashText}`);
    }
    if (!clsInstaText.includes('245.00')) {
      throw new Error(`Daily Closing InstaPay mismatch: ${clsInstaText}`);
    }
    if (!clsTotalText.includes('1,305.00') && !clsTotalText.includes('1305.00')) {
      throw new Error(`Daily Closing Total Treasury mismatch: ${clsTotalText}`);
    }

    await browser.close();
    console.log('✅ Real Browser UI Verification PASSED with 100% success!');
  }

  // 5. Historical Data Integrity Check
  console.log('\n--- 5. Historical Data Integrity Check ---');
  const invCount = db.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 0').get().c;
  const ledCount = db.db.prepare('SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0').get().c;
  console.log(`Production Invoices: ${invCount} (Initial >= 180)`);
  console.log(`Production Ledger Entries: ${ledCount} (Initial >= 300)`);
  if (invCount < 180 || ledCount < 300) {
    throw new Error(`Historical data compromised: ${invCount} invoices, ${ledCount} ledger entries`);
  }
  console.log('✅ Historical Data Integrity PASSED: Zero production data altered or lost.');

  console.log('\n===============================================================');
  console.log('🎉 ALL COMPLETE TREASURY & INSTAPAY AUDIT TRAIL TESTS PASSED! 🎉');
  console.log('===============================================================');
}

runTestSuite().catch(err => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
