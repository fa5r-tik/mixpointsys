const puppeteer = require('puppeteer-core');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE_URL = 'http://localhost:3000/#financials';

(async () => {
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1400 });

    await page.goto(BASE_URL, { waitUntil: 'networkidle2' });
    await page.click('button[data-section="reconciliation"]');
    await page.waitForSelector('#finSecReconciliation:not(.hidden)', { timeout: 5000 });
    await new Promise(r => setTimeout(r, 1200));

    // Full reconciliation page
    await page.screenshot({ path: 'scratch/screenshot_fin_reconciliation_full.png', fullPage: false });
    console.log('✅ Full reconciliation screenshot captured');

  } catch (err) {
    console.error('❌ Screenshot error:', err);
  } finally {
    if (browser) await browser.close();
  }
})();
