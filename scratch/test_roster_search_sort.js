const puppeteer = require('puppeteer-core');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000';

(async () => {
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(BASE_URL, { waitUntil: 'networkidle2' });

    await page.waitForSelector('#rosterTableBody tr', { timeout: 5000 });
    await new Promise(r => setTimeout(r, 800));

    // 1. Check active customers are sorted first
    const sortCheck = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      const statuses = rows.map(r => r.querySelector('.roster-status-badge')?.innerText.includes('في المكان') ? 1 : 0);
      let seenZero = false;
      let sortedCorrectly = true;
      for (const s of statuses) {
        if (s === 0) seenZero = true;
        if (s === 1 && seenZero) { sortedCorrectly = false; break; }
      }
      return { totalRows: rows.length, activeCount: statuses.filter(x => x === 1).length, sortedCorrectly };
    });
    console.log('Active-first sort check:', sortCheck);
    if (!sortCheck.sortedCorrectly) throw new Error('Active customers are not sorted first!');

    // 2. Test search by ID
    await page.type('#rosterSearchInput', 'CUST-0001');
    await new Promise(r => setTimeout(r, 200));
    const idSearch = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      return { count: rows.length, firstId: rows[0]?.querySelector('.roster-id-badge')?.innerText };
    });
    console.log('Search by ID (CUST-0001):', idSearch);
    if (idSearch.count !== 1 || idSearch.firstId !== 'CUST-0001') throw new Error('Search by ID failed!');

    // 3. Clear search
    await page.click('#rosterSearchClearBtn');
    await new Promise(r => setTimeout(r, 200));
    const afterClear = await page.evaluate(() => document.querySelectorAll('#rosterTableBody tr').length);
    console.log('Rows after clear:', afterClear);
    if (afterClear !== sortCheck.totalRows) throw new Error('Clear search failed!');

    // 4. Test search by phone
    await page.type('#rosterSearchInput', '01003252844');
    await new Promise(r => setTimeout(r, 200));
    const phoneSearch = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      return { count: rows.length, firstPhone: rows[0]?.querySelector('.roster-phone')?.innerText };
    });
    console.log('Search by Phone (01003252844):', phoneSearch);
    if (phoneSearch.count < 1) throw new Error('Search by phone failed!');

    console.log('✅ All roster search & active-first sort checks passed!');
  } catch (err) {
    console.error('❌ Test failed:', err);
    process.exit(1);
  } finally {
    if (browser) await browser.close();
  }
})();
