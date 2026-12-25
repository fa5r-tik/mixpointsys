const puppeteer = require('puppeteer-core');

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

async function testLoaders() {
  console.log('🚀 Testing All Tab Data Loaders with Accurate Element IDs...');
  const browser = await puppeteer.launch({
    executablePath: edgePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(`[Console Error] ${msg.text()}`);
  });
  page.on('pageerror', err => consoleErrors.push(`[Page Error] ${err.message}`));

  await page.setViewport({ width: 1440, height: 900 });
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 600));

  // 1. POS Tab
  const rosterCount = await page.evaluate(() => {
    return document.querySelectorAll('#rosterTableBody tr').length;
  });
  console.log(`✅ POS Tab: ${rosterCount} customer rows in roster table`);

  // 2. Pricing Tab
  await page.evaluate(() => window.switchMainTab('pricing'));
  await new Promise(r => setTimeout(r, 600));
  const pricingData = await page.evaluate(() => {
    const rows = document.querySelectorAll('#pricingSchedulesTableBody tr');
    const title = document.getElementById('activeScheduleTitle');
    const strip = document.getElementById('activeTiersStrip');
    return {
      scheduleRows: rows.length,
      activeScheduleTitle: title ? title.textContent : null,
      activeTiersBadgesCount: strip ? strip.children.length : 0
    };
  });
  console.log('✅ Pricing Tab Data:', pricingData);

  // 3. Analytics Tab
  await page.evaluate(() => window.switchMainTab('analytics'));
  await new Promise(r => setTimeout(r, 800));
  const analyticsData = await page.evaluate(() => {
    const kpiBilled = document.getElementById('kpiTotalBilled');
    const kpiPaid = document.getElementById('kpiTotalPaid');
    const kpiVisits = document.getElementById('kpiCompletedVisits');
    const dailyRows = document.querySelectorAll('#analyticsDailyTableBody tr');
    const prodRows = document.querySelectorAll('#analyticsProductsTableBody tr');
    const custRows = document.querySelectorAll('#analyticsCustomersTableBody tr');
    return {
      billed: kpiBilled ? kpiBilled.textContent : null,
      paid: kpiPaid ? kpiPaid.textContent : null,
      visits: kpiVisits ? kpiVisits.textContent : null,
      dailyRows: dailyRows.length,
      prodRows: prodRows.length,
      custRows: custRows.length
    };
  });
  console.log('✅ Analytics Tab Data:', analyticsData);

  // 4. Financials Tab
  await page.evaluate(() => window.switchMainTab('financials'));
  await new Promise(r => setTimeout(r, 600));
  const finData = await page.evaluate(() => {
    const billed = document.getElementById('finKpiBilled');
    const paid = document.getElementById('finKpiPaid');
    const outstanding = document.getElementById('finKpiOutstanding');
    const invoiceRows = document.querySelectorAll('#finInvoicesTableBody tr');
    return {
      billed: billed ? billed.textContent : null,
      paid: paid ? paid.textContent : null,
      outstanding: outstanding ? outstanding.textContent : null,
      invoiceRows: invoiceRows.length
    };
  });
  console.log('✅ Financials Tab Data:', finData);

  // 5. Audit Tab
  await page.evaluate(() => window.switchMainTab('audit'));
  await new Promise(r => setTimeout(r, 600));
  const auditData = await page.evaluate(() => {
    const rows = document.querySelectorAll('#auditTableBody tr');
    return { auditRows: rows.length };
  });
  console.log('✅ Audit Tab Data:', auditData);

  // 6. Diagnostics Tab
  await page.evaluate(() => window.switchMainTab('diagnostics'));
  await new Promise(r => setTimeout(r, 600));
  const diagData = await page.evaluate(() => {
    const backend = document.getElementById('healthBackendStatus');
    const db = document.getElementById('healthDbStatus');
    const scanner = document.getElementById('healthScannerStatus');
    return {
      backend: backend ? backend.textContent : null,
      db: db ? db.textContent : null,
      scanner: scanner ? scanner.textContent : null
    };
  });
  console.log('✅ Diagnostics Tab Data:', diagData);

  // 7. Customer History Tab
  await page.evaluate(() => window.switchMainTab('history'));
  await new Promise(r => setTimeout(r, 400));
  const historyData = await page.evaluate(async () => {
    const select = document.getElementById('custHistorySelect');
    if (select && select.options.length > 1) {
      select.selectedIndex = 1;
      const custId = select.value;
      window.onSelectCustomerHistory(custId);
      await new Promise(res => setTimeout(res, 500));
      const hero = document.getElementById('custHistoryHero');
      const sessions = document.querySelectorAll('#custHistorySessionsTbody tr');
      return {
        customerSelected: select.options[1].text,
        heroVisible: hero && !hero.classList.contains('hidden'),
        sessionRows: sessions.length
      };
    }
    return { selectOptions: select ? select.options.length : 0 };
  });
  console.log('✅ History Tab Data:', historyData);

  await browser.close();

  console.log('\n====================================================');
  console.log(`Data Loaders Test completed with ${consoleErrors.length} console errors:`);
  consoleErrors.forEach((e, i) => console.log(`  ${i + 1}. ${e}`));
  console.log('====================================================');
}

testLoaders().catch(console.error);
