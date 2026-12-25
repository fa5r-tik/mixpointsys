const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const viewports = [
  { name: '320px_Mobile', width: 320, height: 640 },
  { name: '375px_Mobile', width: 375, height: 667 },
  { name: '390px_Mobile', width: 390, height: 844 },
  { name: '430px_Mobile', width: 430, height: 932 },
  { name: '768px_Tablet', width: 768, height: 1024 },
  { name: '1024px_Tablet', width: 1024, height: 768 },
  { name: '1280px_Laptop', width: 1280, height: 800 },
  { name: '1366px_Laptop', width: 1366, height: 768 },
  { name: '1440px_Desktop', width: 1440, height: 900 },
  { name: '1920px_Desktop', width: 1920, height: 1080 }
];

const tabs = ['pos', 'pricing', 'analytics', 'history', 'financials', 'audit', 'diagnostics', 'tools'];

const modalIds = [
  'scheduleEditorModal',
  'activatePricingModal',
  'pricingPreviewModal',
  'qrModal',
  'receiptModal',
  'addUserModal',
  'editUserModal',
  'checkInModal',
  'checkOutModal',
  'customerDiscountModal',
  'guestWifiModal',
  'addOrderModal',
  'cancelOrderModal',
  'deleteCustomerModal',
  'recordPaymentModal',
  'voidInvoiceModal',
  'cleanupTestModal'
];

async function audit() {
  console.log('🚀 Starting Comprehensive UI & Layout Audit across all Tabs and Modals...');
  const browser = await puppeteer.launch({
    executablePath: edgePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const defects = [];
  const consoleErrors = [];

  const page = await browser.newPage();
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(`[Console Error] ${msg.text()}`);
    }
  });
  page.on('pageerror', err => {
    consoleErrors.push(`[Page Error] ${err.message}`);
  });

  for (const vp of viewports) {
    console.log(`\n======================================================`);
    console.log(`🔍 Viewport: ${vp.name} (${vp.width}x${vp.height})`);
    console.log(`======================================================`);
    await page.setViewport({ width: vp.width, height: vp.height });
    await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 400));

    // Audit each Tab
    for (const tab of tabs) {
      await page.evaluate((t) => window.switchMainTab(t), tab);
      await new Promise(r => setTimeout(r, 200));

      const tabOverflow = await page.evaluate((t, w) => {
        const docW = document.documentElement.scrollWidth;
        const winW = window.innerWidth;
        const bodyW = document.body.scrollWidth;
        const panel = document.getElementById(t === 'pos' ? 'posTabContent' : `${t}TabContent`);
        const panelW = panel ? panel.scrollWidth : 0;
        const panelClient = panel ? panel.clientWidth : 0;
        return {
          tab: t,
          docW,
          winW,
          bodyW,
          panelW,
          panelClient,
          hasHOverflow: docW > winW || bodyW > winW || (panel && panelW > winW)
        };
      }, tab, vp.width);

      if (tabOverflow.hasHOverflow) {
        const msg = `Tab "${tab}" has horizontal overflow on ${vp.name}: docW=${tabOverflow.docW}, winW=${tabOverflow.winW}, panelW=${tabOverflow.panelW}`;
        console.log(`  ❌ ${msg}`);
        defects.push(msg);
      } else {
        console.log(`  ✅ Tab "${tab}" fits perfectly (width=${tabOverflow.docW})`);
      }
    }

    // Switch back to POS tab
    await page.evaluate(() => window.switchMainTab('pos'));

    // Audit each Modal
    for (const mId of modalIds) {
      const modalResult = await page.evaluate((id, w, h) => {
        const modal = document.getElementById(id);
        if (!modal) return { exists: false, id };

        // Temporarily display modal for measurement
        modal.classList.remove('hidden');
        const card = modal.querySelector('.modal-card') || modal.querySelector('.modal-subview') || modal.firstElementChild;
        if (!card) {
          modal.classList.add('hidden');
          return { exists: true, id, noCard: true };
        }

        const rect = card.getBoundingClientRect();
        const cardW = card.scrollWidth;
        const cardClientW = card.clientWidth;
        const cardH = card.scrollHeight;
        const cardClientH = card.clientHeight;

        const overflowsWidth = rect.width > w || cardClientW > w;
        const overflowsHeight = rect.height > h && window.getComputedStyle(card).overflowY !== 'auto' && window.getComputedStyle(card).overflowY !== 'scroll';

        modal.classList.add('hidden');
        return {
          exists: true,
          id,
          rectW: rect.width,
          rectH: rect.height,
          cardW,
          cardClientW,
          cardH,
          cardClientH,
          overflowsWidth,
          overflowsHeight
        };
      }, mId, vp.width, vp.height);

      if (!modalResult.exists) {
        const msg = `Modal #${mId} does NOT exist in DOM!`;
        console.log(`  ❌ ${msg}`);
        defects.push(msg);
      } else if (modalResult.overflowsWidth) {
        const msg = `Modal #${mId} overflows horizontally on ${vp.name}: cardW=${modalResult.rectW}px vs screenW=${vp.width}px`;
        console.log(`  ❌ ${msg}`);
        defects.push(msg);
      }
    }
  }

  await browser.close();

  console.log('\n======================================================');
  console.log('📊 AUDIT SUMMARY:');
  console.log(`Defects found: ${defects.length}`);
  console.log(`Console errors: ${consoleErrors.length}`);
  if (defects.length > 0) {
    console.log('\nList of Defects:');
    defects.forEach((d, i) => console.log(`  ${i + 1}. ${d}`));
  }
  if (consoleErrors.length > 0) {
    console.log('\nList of Console Errors:');
    consoleErrors.forEach((e, i) => console.log(`  ${i + 1}. ${e}`));
  }
  console.log('======================================================');
}

audit().catch(console.error);
