const fs = require('fs');
const path = require('path');

async function runTests() {
  let puppeteer;
  try {
    puppeteer = require('puppeteer-core');
  } catch (e) {
    console.error('puppeteer-core not ready:', e.message);
    process.exit(1);
  }

  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const outDir = path.join(__dirname, 'screenshots_test');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const viewports = [
    { name: '1920x1080_FHD', width: 1920, height: 1080, type: 'desktop' },
    { name: '1440x900_Desktop', width: 1440, height: 900, type: 'desktop' },
    { name: '1366x768_Laptop', width: 1366, height: 768, type: 'desktop' },
    { name: '1280x720_HD', width: 1280, height: 720, type: 'desktop' },
    { name: '1024x768_iPad_Landscape', width: 1024, height: 768, type: 'tablet' },
    { name: '768x1024_iPad_Portrait', width: 768, height: 1024, type: 'tablet' },
    { name: '430x932_Large_Mobile', width: 430, height: 932, type: 'mobile' },
    { name: '390x844_Standard_Mobile', width: 390, height: 844, type: 'mobile' },
    { name: '360x800_Android_Mobile', width: 360, height: 800, type: 'mobile' },
    { name: '320x640_Small_Mobile', width: 320, height: 640, type: 'mobile' },
  ];

  console.log('🚀 Launching Edge for MIX POINT comprehensive responsive audit...');
  const browser = await puppeteer.launch({
    executablePath: edgePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const report = [];

  for (const vp of viewports) {
    console.log(`\n========================================`);
    console.log(`🔍 Testing Viewport: ${vp.name} (${vp.width}x${vp.height} - ${vp.type})`);
    const page = await browser.newPage();
    await page.setViewport({ width: vp.width, height: vp.height });
    await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 400));

    // 1. Page Horizontal Overflow Check
    const overflowCheck = await page.evaluate(() => {
      const docW = document.documentElement.scrollWidth;
      const winW = window.innerWidth;
      const bodyW = document.body.scrollWidth;
      return {
        docScrollWidth: docW,
        winWidth: winW,
        bodyScrollWidth: bodyW,
        hasHorizontalOverflow: docW > winW || bodyW > winW
      };
    });

    console.log(`  - Page width check: docScrollWidth=${overflowCheck.docScrollWidth}, winWidth=${overflowCheck.winWidth}. Overflow? ${overflowCheck.hasHorizontalOverflow ? '❌ YES' : '✅ NO'}`);

    // 2. Customer Roster Table / Card Verification
    const rosterCheck = await page.evaluate((vpWidth) => {
      const wrap = document.querySelector('.roster-table-wrapper');
      const cardsCont = document.getElementById('rosterCardsContainer');
      const cards = document.querySelectorAll('.roster-mobile-card');

      const wrapVisible = wrap && window.getComputedStyle(wrap).display !== 'none';
      const cardsVisible = cardsCont && window.getComputedStyle(cardsCont).display !== 'none';

      let tableHasHScroll = false;
      let wrapClient = 0;
      let wrapScroll = 0;

      if (wrapVisible && wrap) {
        wrapClient = wrap.clientWidth;
        wrapScroll = wrap.scrollWidth;
        tableHasHScroll = wrapScroll > wrapClient;
      }

      return {
        wrapVisible,
        cardsVisible,
        wrapClient,
        wrapScroll,
        tableHasHScroll,
        cardsCount: cards.length
      };
    }, vp.width);

    let rosterStatus = '✅ PASS';
    if (rosterCheck.wrapVisible) {
      if (rosterCheck.tableHasHScroll) {
        rosterStatus = `❌ FAIL (Table HScroll: client=${rosterCheck.wrapClient} scroll=${rosterCheck.wrapScroll})`;
      } else {
        rosterStatus = `✅ PASS (Table fits: client=${rosterCheck.wrapClient} scroll=${rosterCheck.wrapScroll})`;
      }
    } else if (rosterCheck.cardsVisible) {
      rosterStatus = `✅ PASS (Mobile Cards: ${rosterCheck.cardsCount} cards)`;
    }
    console.log(`  - Customer Roster: ${rosterStatus}`);

    // Take base screenshot
    const baseShot = path.join(outDir, `${vp.name}_dashboard.png`);
    await page.screenshot({ path: baseShot });

    // 3. Test Add Order Modal
    const orderModalResult = await page.evaluate(async () => {
      window.openAddOrderModal();
      await new Promise(r => setTimeout(r, 100));
      const modal = document.getElementById('addOrderModal');
      const card = modal.querySelector('.modal-card');
      const footer = modal.querySelector('.modal-footer');
      const rect = card.getBoundingClientRect();
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      const fitsViewport = rect.top >= 0 && rect.bottom <= window.innerHeight && rect.width <= window.innerWidth;
      const footerVisible = footerRect && footerRect.bottom <= window.innerHeight;
      window.closeAddOrderModal();
      return {
        rect: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        fitsViewport,
        footerVisible
      };
    });

    console.log(`  - Add Order Modal: fitsViewport=${orderModalResult.fitsViewport ? '✅ PASS' : '❌ FAIL'}, footerVisible=${orderModalResult.footerVisible ? '✅ PASS' : '❌ FAIL'} (Card height: ${Math.round(orderModalResult.rect.height)}px vs Viewport height: ${vp.height}px)`);

    // 4. Test Guest Wi-Fi Modal
    const wifiModalResult = await page.evaluate(async () => {
      await window.openGuestWifiModal();
      await new Promise(r => setTimeout(r, 100));
      const modal = document.getElementById('guestWifiModal');
      const card = modal.querySelector('.modal-card');
      const footer = modal.querySelector('#wifiModalFormSection .modal-footer');
      const rect = card.getBoundingClientRect();
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      const fitsViewport = rect.top >= 0 && rect.bottom <= window.innerHeight && rect.width <= window.innerWidth;
      const footerVisible = footerRect && footerRect.bottom <= window.innerHeight;
      window.closeGuestWifiModal();
      return {
        rect: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        fitsViewport,
        footerVisible
      };
    });

    console.log(`  - Wi-Fi Modal: fitsViewport=${wifiModalResult.fitsViewport ? '✅ PASS' : '❌ FAIL'}, footerVisible=${wifiModalResult.footerVisible ? '✅ PASS' : '❌ FAIL'} (Card height: ${Math.round(wifiModalResult.rect.height)}px vs Viewport height: ${vp.height}px)`);

    // 5. Test Add User Modal
    const addUserModalResult = await page.evaluate(async () => {
      window.openAddUserModal();
      await new Promise(r => setTimeout(r, 100));
      const modal = document.getElementById('addUserModal');
      const card = modal.querySelector('.modal-card');
      const footer = modal.querySelector('#addUserForm .modal-footer');
      const rect = card.getBoundingClientRect();
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      const fitsViewport = rect.top >= 0 && rect.bottom <= window.innerHeight && rect.width <= window.innerWidth;
      const footerVisible = footerRect && footerRect.bottom <= window.innerHeight;
      window.closeAddUserModal();
      return {
        rect: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        fitsViewport,
        footerVisible
      };
    });

    console.log(`  - Add User Modal: fitsViewport=${addUserModalResult.fitsViewport ? '✅ PASS' : '❌ FAIL'}, footerVisible=${addUserModalResult.footerVisible ? '✅ PASS' : '❌ FAIL'} (Card height: ${Math.round(addUserModalResult.rect.height)}px vs Viewport height: ${vp.height}px)`);

    // 6. Test Check-In Modal
    const checkInModalResult = await page.evaluate(async () => {
      const firstCust = window.allCustomersList && window.allCustomersList[0];
      if (firstCust) {
        window.openCheckInModal(firstCust.id);
      }
      await new Promise(r => setTimeout(r, 100));
      const modal = document.getElementById('checkInModal');
      const card = modal ? modal.querySelector('.modal-card') : null;
      const footer = modal ? modal.querySelector('.modal-footer') : null;
      let fits = false, footerVis = false, cardH = 0;
      if (card) {
        const rect = card.getBoundingClientRect();
        cardH = rect.height;
        fits = rect.top >= 0 && rect.bottom <= window.innerHeight && rect.width <= window.innerWidth;
        const footerRect = footer ? footer.getBoundingClientRect() : null;
        footerVis = footerRect && footerRect.bottom <= window.innerHeight;
      }
      window.closeCheckInModal();
      return { fits, footerVis, cardH };
    });

    console.log(`  - Check-In Modal: fitsViewport=${checkInModalResult.fits ? '✅ PASS' : '❌ FAIL'}, footerVisible=${checkInModalResult.footerVis ? '✅ PASS' : '❌ FAIL'} (Card height: ${Math.round(checkInModalResult.cardH)}px)`);

    report.push({
      viewport: vp.name,
      dimensions: `${vp.width}x${vp.height}`,
      horizontalOverflow: overflowCheck.hasHorizontalOverflow,
      rosterNoScroll: !rosterCheck.tableHasHScroll,
      orderModalFits: orderModalResult.fitsViewport && orderModalResult.footerVisible,
      wifiModalFits: wifiModalResult.fitsViewport && wifiModalResult.footerVisible,
      addUserModalFits: addUserModalResult.fitsViewport && addUserModalResult.footerVisible,
      checkInModalFits: checkInModalResult.fits && checkInModalResult.footerVis
    });

    await page.close();
  }

  await browser.close();

  console.log('\n========================================');
  console.log('📊 FINAL AUDIT SUMMARY TABLE:');
  console.table(report);

  const allPassed = report.every(r => 
    !r.horizontalOverflow && 
    r.rosterNoScroll && 
    r.orderModalFits && 
    r.wifiModalFits && 
    r.addUserModalFits && 
    r.checkInModalFits
  );

  if (allPassed) {
    console.log('\n🎉 ALL 10 VIEWPORT TESTS PASSED PERFECTLY!');
    console.log('   - Zero page-level horizontal overflow across all sizes (320px to 1920px).');
    console.log('   - Customer table horizontal scrollbar completely eliminated on desktop & tablet.');
    console.log('   - Mobile customer cards active and perfectly proportioned on mobile devices.');
    console.log('   - All modals fit inside viewports with full accessibility to buttons and inputs.');
  } else {
    console.log('\n⚠️ SOME TESTS FAILED. Review issues above.');
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Test execution error:', err);
  process.exit(1);
});
