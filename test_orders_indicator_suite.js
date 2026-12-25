// Automated Verification Suite for Orders Total & Count Indicator in Customer Roster
// MIX POINT Reception POS System

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const path = require('path');
const puppeteer = require('puppeteer-core');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function apiRequest(method, endpoint, data = null) {
  return new Promise((resolve, reject) => {
    const postData = data ? JSON.stringify(data) : null;
    const options = {
      hostname: 'localhost',
      port: 3000,
      path: endpoint,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'x-test-mode': 'true',
        ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {})
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runSuite() {
  console.log('================================================================');
  console.log('🧪 Starting Orders Count & Monetary Total Indicator Verification Suite');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  }

  let testCustId = null;
  let browser = null;

  try {
    // 1. Setup Test Customer
    console.log('--- Step 1: Create and Check-in Isolated Test Customer ---');
    const custRes = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار إجمالي الطلبات',
      phone: '010' + Math.floor(10000000 + Math.random() * 90000000),
      hourlyRate: 25,
      isTest: true
    });
    assert(custRes.status === 200 && custRes.body.success, 'Created test customer');
    testCustId = custRes.body.data.id;

    const checkInRes = await apiRequest('POST', '/api/customers/check-in', {
      id: testCustId,
      hourlyRate: 25
    });
    assert(checkInRes.status === 200 && checkInRes.body.success, `Checked in test customer (${testCustId})`);

    // 2. Add 5 Orders (15 + 20 + 10 + 15 + 15 = 75 EGP)
    console.log('\n--- Step 2: Add 5 Active Orders Totaling 75.00 EGP ---');
    const orderItems = [
      { name: 'شاي فتلة', price: 15 },
      { name: 'قهوة تركي', price: 20 },
      { name: 'مياه معدنية', price: 10 },
      { name: 'بسكويت لوتس', price: 15 },
      { name: 'كركديه مثلج', price: 15 }
    ];

    let order3Id = null;

    for (let i = 0; i < orderItems.length; i++) {
      const item = orderItems[i];
      const addRes = await apiRequest('POST', `/api/customers/${testCustId}/orders`, item);
      assert(addRes.status === 200 && addRes.body.success, `Added Order ${i + 1}: ${item.name} (${item.price} EGP)`);
      if (i === 2) {
        // Track order 3 (10 EGP water) for subsequent cancellation
        const addedCust = addRes.body.data;
        order3Id = addedCust.orders[addedCust.orders.length - 1].id;
      }
    }

    // Verify Backend State
    const verifyCustRes = await apiRequest('GET', `/api/customers/qr/${testCustId}`);
    const custData = verifyCustRes.body.data;
    assert(custData.orders.length === 5, 'Customer has exactly 5 active orders');
    const sum5 = custData.orders.reduce((sum, o) => sum + Number(o.price), 0);
    assert(sum5 === 75, `Combined order price is 75 EGP (Got: ${sum5} EGP)`);

    // 3. Browser UI Verification with 5 Orders
    console.log('\n--- Step 3: Browser UI Verification for 5 Orders (75.00 EGP) ---');
    browser = await puppeteer.launch({
      executablePath: EDGE_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1366, height: 768 });
    await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });

    // Wait for customer roster to load
    await page.waitForSelector('#rosterTableBody tr');

    const tableIndicator5 = await page.evaluate((targetId) => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      const targetRow = rows.find(r => r.textContent.includes(targetId));
      if (!targetRow) return null;
      const btn = targetRow.querySelector('.btn-order-roster');
      const countEl = targetRow.querySelector('.order-roster-count');
      const totalEl = targetRow.querySelector('.order-roster-total');
      return {
        exists: Boolean(btn),
        hasOrdersClass: btn ? btn.classList.contains('has-orders') : false,
        text: btn ? btn.innerText.trim() : null,
        countText: countEl ? countEl.innerText.trim() : null,
        totalText: totalEl ? totalEl.innerText.trim() : null
      };
    }, testCustId);

    assert(tableIndicator5 && tableIndicator5.exists, 'Found order indicator button in customer roster table row');
    assert(tableIndicator5 && tableIndicator5.hasOrdersClass, 'Indicator has .has-orders highlight class');
    assert(tableIndicator5 && tableIndicator5.text.includes('طلبات (5)'), `Indicator displays count of 5 orders (Got: "${tableIndicator5 ? tableIndicator5.text : 'N/A'}")`);
    assert(tableIndicator5 && tableIndicator5.text.includes('75.00 EGP'), `Indicator displays total of 75.00 EGP (Got: "${tableIndicator5 ? tableIndicator5.text : 'N/A'}")`);
    assert(tableIndicator5 && tableIndicator5.countText === '☕ طلبات (5)', `Structured count element is "☕ طلبات (5)"`);
    assert(tableIndicator5 && tableIndicator5.totalText === '75.00 EGP', `Structured total element is "75.00 EGP"`);

    // Verify Mobile Card UI
    await page.setViewport({ width: 390, height: 844 });
    const mobileIndicator5 = await page.evaluate((targetId) => {
      const card = document.querySelector(`.roster-mobile-card[data-cust-id="${targetId}"]`);
      if (!card) return null;
      const btn = card.querySelector('.btn-order-roster');
      return {
        exists: Boolean(btn),
        text: btn ? btn.innerText.trim() : null
      };
    }, testCustId);

    assert(mobileIndicator5 && mobileIndicator5.exists, 'Found order indicator in mobile cards layout');
    assert(mobileIndicator5 && mobileIndicator5.text.includes('طلبات (5)') && mobileIndicator5.text.includes('75.00 EGP'),
      `Mobile indicator displays count (5) and total (75.00 EGP)`);

    // 4. Cancel the 10 EGP Order (Order 3: Water)
    console.log('\n--- Step 4: Cancel 10 EGP Order and Verify Instant Recalculation ---');
    const cancelRes = await apiRequest('DELETE', `/api/customers/${testCustId}/orders/${order3Id}`);
    assert(cancelRes.status === 200 && cancelRes.body.success, 'Successfully cancelled 10 EGP order');

    // Trigger or wait for SSE / UI reload
    await page.evaluate(() => window.loadCustomerRoster());
    await new Promise(r => setTimeout(r, 400));

    // Check Desktop Table after cancellation
    await page.setViewport({ width: 1366, height: 768 });
    const tableIndicator4 = await page.evaluate((targetId) => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      const targetRow = rows.find(r => r.textContent.includes(targetId));
      if (!targetRow) return null;
      const btn = targetRow.querySelector('.btn-order-roster');
      const countEl = targetRow.querySelector('.order-roster-count');
      const totalEl = targetRow.querySelector('.order-roster-total');
      return {
        text: btn ? btn.innerText.trim() : null,
        countText: countEl ? countEl.innerText.trim() : null,
        totalText: totalEl ? totalEl.innerText.trim() : null
      };
    }, testCustId);

    assert(tableIndicator4 && tableIndicator4.text.includes('طلبات (4)'), `Indicator updated to count of 4 orders (Got: "${tableIndicator4 ? tableIndicator4.text : 'N/A'}")`);
    assert(tableIndicator4 && tableIndicator4.text.includes('65.00 EGP'), `Indicator updated to total of 65.00 EGP (75 - 10) (Got: "${tableIndicator4 ? tableIndicator4.text : 'N/A'}")`);
    assert(tableIndicator4 && tableIndicator4.totalText === '65.00 EGP', 'Structured total element is exactly "65.00 EGP"');

    // Check Mobile Cards after cancellation
    await page.setViewport({ width: 390, height: 844 });
    const mobileIndicator4 = await page.evaluate((targetId) => {
      const card = document.querySelector(`.roster-mobile-card[data-cust-id="${targetId}"]`);
      const btn = card ? card.querySelector('.btn-order-roster') : null;
      return btn ? btn.innerText.trim() : null;
    }, testCustId);

    assert(mobileIndicator4 && mobileIndicator4.includes('طلبات (4)') && mobileIndicator4.includes('65.00 EGP'),
      `Mobile card indicator updated to 4 orders totaling 65.00 EGP (Got: "${mobileIndicator4}")`);

    // 5. Checkout and Verify Reset to Default
    console.log('\n--- Step 5: Check-Out Customer and Verify Safe Reset ---');
    const checkOutRes = await apiRequest('POST', '/api/customers/check-out', { id: testCustId, discount: 0 });
    assert(checkOutRes.status === 200 && checkOutRes.body.success, 'Customer checked out successfully');

    await page.evaluate(() => window.loadCustomerRoster());
    await new Promise(r => setTimeout(r, 300));

    const tableIndicatorAfterCheckout = await page.evaluate((targetId) => {
      const rows = Array.from(document.querySelectorAll('#rosterTableBody tr'));
      const targetRow = rows.find(r => r.textContent.includes(targetId));
      if (!targetRow) return null;
      const btn = targetRow.querySelector('.btn-order-roster');
      return Boolean(btn);
    }, testCustId);

    assert(tableIndicatorAfterCheckout === false, 'Orders indicator cleanly hidden when customer is outside the space (not inSpace)');

  } catch (err) {
    console.error('Fatal suite error:', err);
    failed++;
  } finally {
    if (browser) {
      await browser.close();
    }
    // Cleanup isolated test customer
    if (testCustId) {
      console.log('\n--- Cleanup Test Data ---');
      await apiRequest('DELETE', `/api/customers/${testCustId}`);
      console.log(`  🧹 Cleaned up isolated test customer ${testCustId}`);
    }

    console.log('\n================================================================');
    console.log(`📊 TEST SUITE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
    console.log('================================================================\n');

    process.exit(failed > 0 ? 1 : 0);
  }
}

runSuite();
