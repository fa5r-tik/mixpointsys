const puppeteer = require('puppeteer-core');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

(async () => {
  try {
    const browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    
    // Test 1: preview.html
    console.log('--- Testing /preview.html ---');
    await page.goto('http://localhost:3000/preview.html', { waitUntil: 'networkidle0' });
    const title = await page.title();
    console.log('Title:', title);
    
    // Switch to Check-In tab
    await page.click('#tabCheckin');
    await new Promise(r => setTimeout(r, 700));
    const checkinIframe = await page.$eval('#livePreviewIframe', el => el.srcdoc);
    console.log('Check-in iframe contains Check-In:', checkinIframe.includes('تسجيل دخول'));
    if (!checkinIframe.includes('تسجيل دخول')) throw new Error('Check-In ticket did not render');
    
    // Switch to Wi-Fi tab
    await page.click('#tabWifi');
    await new Promise(r => setTimeout(r, 700));
    const wifiIframe = await page.$eval('#livePreviewIframe', el => el.srcdoc);
    console.log('Wi-Fi iframe contains WiFi code:', wifiIframe.includes('كود شبكة الواي فاي'));
    if (!wifiIframe.includes('كود شبكة الواي فاي')) throw new Error('Wi-Fi voucher ticket did not render');

    // Switch back to Check-Out tab
    await page.click('#tabCheckout');
    await new Promise(r => setTimeout(r, 700));
    const checkoutIframe = await page.$eval('#livePreviewIframe', el => el.srcdoc);
    console.log('Check-Out iframe contains MIX POINT:', checkoutIframe.includes('MIX POINT'));
    if (!checkoutIframe.includes('MIX POINT')) throw new Error('Check-Out receipt did not render');

    // Test 2: index.html modal
    console.log('\n--- Testing index.html Thermal Studio Modal ---');
    await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
    await new Promise(r => setTimeout(r, 1000));
    await page.evaluate(() => window.openThermalStudioModal('checkin'));
    await new Promise(r => setTimeout(r, 700));
    const modalIframe = await page.$eval('#thermalStudioIframe', el => el.srcdoc);
    console.log('Modal check-in iframe loaded:', modalIframe.includes('تسجيل دخول'));
    if (!modalIframe.includes('تسجيل دخول')) throw new Error('Modal Check-In ticket did not render');

    // Switch tab inside modal
    await page.evaluate(() => window.switchPrintStudioTab('wifi'));
    await new Promise(r => setTimeout(r, 700));
    const modalWifiIframe = await page.$eval('#thermalStudioIframe', el => el.srcdoc);
    console.log('Modal wifi iframe loaded:', modalWifiIframe.includes('كود شبكة الواي فاي'));
    if (!modalWifiIframe.includes('كود شبكة الواي فاي')) throw new Error('Modal Wi-Fi ticket did not render');

    await browser.close();
    console.log('\n✨ ALL BROWSER INTERACTIONS PASSED WITH FLYING COLORS!');
    process.exit(0);
  } catch (err) {
    console.error('Browser Test Error:', err);
    process.exit(1);
  }
})();
