const puppeteer = require('puppeteer-core');

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

async function run() {
  console.log('🚀 Launching Edge for Deep UI Interaction Audit...');
  const browser = await puppeteer.launch({
    executablePath: edgePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      errors.push(`[Console Error] ${msg.text()}`);
    }
  });
  page.on('pageerror', err => {
    errors.push(`[Page Error] ${err.message}`);
  });

  await page.setViewport({ width: 1280, height: 800 });
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 600));

  // 1. Verify all tab switches and their content loads
  const tabs = ['pos', 'pricing', 'analytics', 'history', 'financials', 'audit', 'diagnostics', 'tools'];
  for (const tab of tabs) {
    console.log(`Testing tab: ${tab}`);
    await page.evaluate((t) => window.switchMainTab(t), tab);
    await new Promise(r => setTimeout(r, 300));
    
    // Check if tab panel is visible
    const isVisible = await page.evaluate((t) => {
      const panel = document.getElementById(t === 'pos' ? 'posTabContent' : `${t}TabContent`);
      return panel && window.getComputedStyle(panel).display !== 'none';
    }, tab);
    
    if (!isVisible) {
      errors.push(`Tab "${tab}" panel is not visible after switchMainTab!`);
    }
  }

  // 2. Switch back to POS tab and test modals opening and closing
  await page.evaluate(() => window.switchMainTab('pos'));

  const modalFunctions = [
    { name: 'Add User Modal', open: 'openAddUserModal', close: 'closeAddUserModal', id: 'addUserModal' },
    { name: 'Guest Wifi Modal', open: 'openGuestWifiModal', close: 'closeGuestWifiModal', id: 'guestWifiModal' },
    { name: 'Add Order Modal', open: 'openAddOrderModal', close: 'closeAddOrderModal', id: 'addOrderModal' },
    { name: 'Pricing Schedule Modal', open: 'openNewScheduleModal', close: 'closeScheduleEditorModal', id: 'scheduleEditorModal' },
    { name: 'Test Cleanup Modal', open: 'openCleanupConfirmModal', close: 'closeCleanupModal', id: 'cleanupTestModal' }
  ];

  for (const m of modalFunctions) {
    console.log(`Testing modal: ${m.name}`);
    const modalOpened = await page.evaluate(async (fn, mId) => {
      if (typeof window[fn] === 'function') {
        await window[fn]();
        const el = document.getElementById(mId);
        return el && !el.classList.contains('hidden');
      }
      return false;
    }, m.open, m.id);

    if (!modalOpened) {
      errors.push(`Modal "${m.name}" failed to open with window.${m.open}()`);
    } else {
      await page.evaluate(async (fn, mId) => {
        if (typeof window[fn] === 'function') {
          await window[fn]();
        } else {
          document.getElementById(mId).classList.add('hidden');
        }
      }, m.close, m.id);
    }
  }

  // 3. Test Customer Selection from Roster
  console.log('Testing customer selection...');
  const selectCustResult = await page.evaluate(async () => {
    if (window.allCustomersList && window.allCustomersList.length > 0) {
      const firstCust = window.allCustomersList[0];
      window.selectCustomer(firstCust.id);
      await new Promise(r => setTimeout(r, 200));
      const card = document.getElementById('customerCard');
      return {
        success: card && !card.classList.contains('hidden'),
        id: firstCust.id,
        name: firstCust.name
      };
    }
    return { noCustomers: true };
  });

  console.log('Customer selection result:', selectCustResult);

  // 4. Test Financial Tab functions (filter, table render)
  console.log('Testing Financials tab...');
  await page.evaluate(() => window.switchMainTab('financials'));
  await new Promise(r => setTimeout(r, 300));
  const finTableStatus = await page.evaluate(() => {
    const table = document.getElementById('invoicesTable');
    const rows = table ? table.querySelectorAll('tbody tr') : [];
    return { hasTable: !!table, rowCount: rows.length };
  });
  console.log('Financials table status:', finTableStatus);

  // 5. Test History Tab functions
  console.log('Testing History tab...');
  await page.evaluate(() => window.switchMainTab('history'));
  await new Promise(r => setTimeout(r, 300));
  const histStatus = await page.evaluate(async () => {
    const select = document.getElementById('historyCustSelect');
    if (select && select.options.length > 1) {
      select.selectedIndex = 1;
      select.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 300));
      const timeline = document.getElementById('customerTimelineList');
      return { hasTimeline: !!timeline, childCount: timeline ? timeline.children.length : 0 };
    }
    return { hasSelect: !!select, options: select ? select.options.length : 0 };
  });
  console.log('History status:', histStatus);

  // 6. Test Pricing Tab functions
  console.log('Testing Pricing tab...');
  await page.evaluate(() => window.switchMainTab('pricing'));
  await new Promise(r => setTimeout(r, 300));
  const pricingStatus = await page.evaluate(() => {
    const table = document.getElementById('pricingSchedulesTable');
    const rows = table ? table.querySelectorAll('tbody tr') : [];
    const activeVerBadge = document.getElementById('activePricingVersionName');
    return {
      hasTable: !!table,
      rows: rows.length,
      activeVersionText: activeVerBadge ? activeVerBadge.textContent : null
    };
  });
  console.log('Pricing status:', pricingStatus);

  // 7. Test Diagnostics Tab functions
  console.log('Testing Diagnostics tab...');
  await page.evaluate(() => window.switchMainTab('diagnostics'));
  await new Promise(r => setTimeout(r, 300));
  const diagStatus = await page.evaluate(() => {
    const dbStatus = document.getElementById('healthDbStatus');
    const waStatus = document.getElementById('healthWhatsappStatus');
    return {
      dbStatus: dbStatus ? dbStatus.textContent : null,
      waStatus: waStatus ? waStatus.textContent : null
    };
  });
  console.log('Diagnostics status:', diagStatus);

  await browser.close();

  console.log('\n====================================================');
  console.log(`UI Interactions Audit Finished with ${errors.length} errors.`);
  if (errors.length > 0) {
    errors.forEach((e, i) => console.log(`  ${i + 1}. ${e}`));
  }
  console.log('====================================================');
}

run().catch(console.error);
