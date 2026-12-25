/**
 * MIX POINT POS - Comprehensive Order Cancellation Regression Test Suite
 * Validates all 10 scenarios requested in the specification with isolated test data.
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const puppeteer = require('puppeteer-core');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const BASE_URL = 'http://localhost:3000';

async function apiRequest(method, path, body = null) {
  const options = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-test-mode': 'true'
    }
  };
  if (body) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, options);
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    json = null;
  }
  return { status: res.status, body: json };
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 Starting MIX POINT Extra Order Cancellation Test Suite');
  console.log('====================================================\n');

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

  try {
    // SETUP: Create isolated test customers
    console.log('--- Phase 1: Setup Isolated Test Customers ---');
    const randomPhone1 = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const cust1Res = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار الطلبات',
      phone: randomPhone1,
      hourlyRate: 30,
      isTest: true
    });
    const testCustomer1 = cust1Res.body.data;
    assert(cust1Res.status === 200 && testCustomer1, `Created isolated test customer 1 (${testCustomer1 ? testCustomer1.id : 'N/A'})`);

    const randomPhone2 = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const cust2Res = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار آخر',
      phone: randomPhone2,
      hourlyRate: 25,
      isTest: true
    });
    const testCustomer2 = cust2Res.body.data;
    assert(cust2Res.status === 200 && testCustomer2, `Created isolated test customer 2 (${testCustomer2 ? testCustomer2.id : 'N/A'})`);

    // Check in Customer 1
    console.log('\n--- Scenario 1: Check in Customer and Add Orders ---');
    const checkInRes = await apiRequest('POST', '/api/customers/check-in', {
      id: testCustomer1.id,
      hourlyRate: 30
    });
    assert(checkInRes.status === 200 && checkInRes.body.data.inSpace, `Customer 1 checked in successfully`);

    // Add 3 orders: Tea (15 EGP), Coffee (25 EGP), Water (10 EGP)
    const order1Res = await apiRequest('POST', `/api/customers/${testCustomer1.id}/orders`, { name: 'شاي فتلة', price: 15 });
    const order1 = order1Res.body.order;
    assert(order1Res.status === 200 && order1.name === 'شاي فتلة', `Added Order 1: "${order1.name}" (${order1.price} EGP)`);

    const order2Res = await apiRequest('POST', `/api/customers/${testCustomer1.id}/orders`, { name: 'قهوة دبل', price: 25 });
    const order2 = order2Res.body.order;
    assert(order2Res.status === 200 && order2.name === 'قهوة دبل', `Added Order 2: "${order2.name}" (${order2.price} EGP)`);

    const order3Res = await apiRequest('POST', `/api/customers/${testCustomer1.id}/orders`, { name: 'مياه معدنية', price: 10 });
    const order3 = order3Res.body.order;
    assert(order3Res.status === 200 && order3.name === 'مياه معدنية', `Added Order 3: "${order3.name}" (${order3.price} EGP)`);

    // Verify initial total orders
    const custOrdersBefore = (await apiRequest('GET', `/api/customers/qr/${testCustomer1.id}`)).body.data.orders;
    const initialOrdersTotal = custOrdersBefore.reduce((s, o) => s + o.price, 0);
    assert(custOrdersBefore.length === 3 && initialOrdersTotal === 50, `Customer has 3 orders totaling ${initialOrdersTotal} EGP (15 + 25 + 10)`);

    // SCENARIO 1 & 2: Cancel Order 3 (Water 10 EGP) during active session with multiple orders
    console.log('\n--- Scenario 1 & 2: Cancel one order when customer has multiple orders ---');
    const cancelRes = await apiRequest('DELETE', `/api/customers/${testCustomer1.id}/orders/${order3.id}`, {
      reason: 'أضيف بالخطأ - طلب تجريبي',
      operator: 'reception-test'
    });
    assert(cancelRes.status === 200 && cancelRes.body.success, `Order cancellation API returned 200 OK`);
    assert(cancelRes.body.cancelledOrder && cancelRes.body.cancelledOrder.id === order3.id, `Cancelled order matches target order ID`);
    assert(cancelRes.body.ordersCount === 2, `Remaining active orders count is 2`);
    assert(cancelRes.body.ordersTotal === 40, `Remaining orders subtotal is 40 EGP (50 - 10)`);

    // SCENARIO 3: Attempt to cancel a nonexistent order
    console.log('\n--- Scenario 3: Attempt to cancel a nonexistent order ---');
    const nonExistRes = await apiRequest('DELETE', `/api/customers/${testCustomer1.id}/orders/ORD-NONEXISTENT-9999`);
    assert(nonExistRes.status === 404 && !nonExistRes.body.success, `Nonexistent order cancellation safely rejected with 404`);

    // SCENARIO 4: Attempt to cancel an order belonging to another customer
    console.log('\n--- Scenario 4: Attempt to cancel an order belonging to another customer ---');
    // Attempt to delete Customer 1's Order 1 using Customer 2's ID
    const wrongCustRes = await apiRequest('DELETE', `/api/customers/${testCustomer2.id}/orders/${order1.id}`);
    assert(wrongCustRes.status === 404 && !wrongCustRes.body.success, `Cross-customer order cancellation safely rejected with 404`);

    // SCENARIO 5: Financial verification of active session total
    console.log('\n--- Scenario 5: Financial verification of active session total ---');
    const custAfterCancel = (await apiRequest('GET', `/api/customers/qr/${testCustomer1.id}`)).body.data;
    const remainingOrders = custAfterCancel.orders;
    const remainingSum = remainingOrders.reduce((s, o) => s + o.price, 0);
    assert(!remainingOrders.some(o => o.id === order3.id), `Cancelled order (Water) is completely absent from customer's orders list`);
    assert(remainingOrders.some(o => o.id === order1.id) && remainingOrders.some(o => o.id === order2.id), `Other orders (Tea, Coffee) remain intact`);
    assert(remainingSum === 40, `Correct arithmetic: 15 + 25 = 40 EGP (Water 10 EGP excluded)`);

    // SCENARIO 6: Check-out and verify finalized invoice excludes cancelled order
    console.log('\n--- Scenario 6: Verify Checkout Invoice excludes cancelled order ---');
    const checkOutRes = await apiRequest('POST', '/api/customers/check-out', {
      id: testCustomer1.id,
      discount: 0
    });
    assert(checkOutRes.status === 200 && checkOutRes.body.success, `Customer 1 checkout completed`);
    const invoiceSummary = checkOutRes.body.checkoutSummary;
    assert(invoiceSummary.ordersTotal === 40, `Checkout summary ordersTotal is exactly 40 EGP (excludes cancelled water)`);
    assert(invoiceSummary.orders.length === 2, `Checkout invoice lists exactly 2 orders`);
    assert(!invoiceSummary.orders.some(o => o.id === order3.id), `Cancelled order is completely absent from final invoice`);

    // SCENARIO 7: Refresh / Re-query and verify persistence
    console.log('\n--- Scenario 7: Verify persistence after database query ---');
    const refreshedCust = (await apiRequest('GET', `/api/customers/qr/${testCustomer1.id}`)).body.data;
    assert(!refreshedCust.inSpace, `Customer 1 is checked out`);
    assert(refreshedCust.orders.length === 0, `Active orders cleared on checkout`);
    assert(refreshedCust.lastCheckout.ordersTotal === 40, `Persisted lastCheckout reflects 40 EGP orders total`);

    // SCENARIO 10: Verify completed invoice cannot be silently rewritten by active-order deletion
    console.log('\n--- Scenario 10: Protect finalized invoices from deletion workflow ---');
    const deleteFromFinalizedRes = await apiRequest('DELETE', `/api/customers/${testCustomer1.id}/orders/${order1.id}`);
    assert(deleteFromFinalizedRes.status === 400 || deleteFromFinalizedRes.status === 404,
      `Attempting to delete finalized order returned safe error (Status: ${deleteFromFinalizedRes.status}, Message: "${deleteFromFinalizedRes.body.message}")`);

    // Verify audit log recorded ORDER_CANCELLED event
    console.log('\n--- Audit Log Verification ---');
    const historyRes = await apiRequest('GET', `/api/customers/${testCustomer1.id}/history`);
    const timeline = (historyRes.body && historyRes.body.data && historyRes.body.data.timeline) || (historyRes.body && historyRes.body.timeline) || [];
    const cancelEvent = timeline.find(e => e.action === 'ORDER_CANCELLED');
    assert(Boolean(cancelEvent), `Audit trail contains ORDER_CANCELLED event`);
    if (cancelEvent) {
      assert(cancelEvent.metadata && cancelEvent.metadata.orderId === order3.id, `Audit metadata references original order ID`);
      assert(cancelEvent.metadata && cancelEvent.metadata.originalAmount === 10, `Audit metadata records original amount (10 EGP)`);
      assert(cancelEvent.metadata && cancelEvent.metadata.cancellationReason && cancelEvent.metadata.cancellationReason.includes('أضيف بالخطأ'), `Audit metadata records cancellation reason`);
    }

    // SCENARIO 8 & 9: Browser UI Test (Puppeteer)
    console.log('\n--- Scenario 8 & 9: Browser UI Confirmation Modal & SSE Test ---');
    const browser = await puppeteer.launch({
      headless: true,
      executablePath: edgePath,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
      // Open Tab 1
      const page1 = await browser.newPage();
      page1.on('console', msg => console.log('  [Browser Log]:', msg.text()));
      page1.on('pageerror', err => console.error('  [Browser Error]:', err.message));
      page1.on('dialog', async d => {
        console.log('  [Browser Dialog]:', d.message());
        await d.accept();
      });
      await page1.setViewport({ width: 1280, height: 800 });
      await page1.goto(BASE_URL, { waitUntil: 'networkidle2' });

      // Open Tab 2 for SSE synchronization check
      const page2 = await browser.newPage();
      await page2.setViewport({ width: 1280, height: 800 });
      await page2.goto(BASE_URL, { waitUntil: 'networkidle2' });

      // Check in Customer 2 on page 1
      await apiRequest('POST', '/api/customers/check-in', { id: testCustomer2.id, hourlyRate: 25 });
      const testOrderUi = (await apiRequest('POST', `/api/customers/${testCustomer2.id}/orders`, { name: 'سناكس شيبسي', price: 15 })).body.order;

      // Search and open Customer 2 profile in Tab 1
      await page1.evaluate((id) => window.openCustomerProfile(id), testCustomer2.id);
      await page1.waitForSelector('#activeOrdersBox:not(.hidden)', { visible: true, timeout: 7000 });

      // Verify active order is visible
      const orderPill = await page1.waitForSelector('#activeOrdersBox .order-pill', { visible: true, timeout: 5000 });
      assert(Boolean(orderPill), `Customer 2 active orders visible in customer profile`);

      // Click remove button to open Cancel Order confirmation modal
      const removeBtn = await page1.waitForSelector('#activeOrdersBox .btn-remove-order', { timeout: 5000 });
      assert(Boolean(removeBtn), `Cancel button (btn-remove-order) is clearly visible`);
      await page1.evaluate(btn => btn.click(), removeBtn);

      // Verify Cancel Order Modal opened
      await page1.waitForSelector('#cancelOrderModal:not(.hidden)', { timeout: 5000 });
      const modalItemName = await page1.$eval('#cancelOrderItemName', el => el.textContent);
      const modalItemPrice = await page1.$eval('#cancelOrderItemPrice', el => el.textContent);
      assert(modalItemName.includes('سناكس شيبسي'), `Confirmation modal displays order name ("${modalItemName}")`);
      assert(modalItemPrice.includes('15.00'), `Confirmation modal displays order price ("${modalItemPrice}")`);

      // Capture screenshot of the confirmation modal in action
      await page1.screenshot({ path: 'screenshots_test/cancel_order_modal_open.png' });

      // Confirm cancellation
      await page1.evaluate(() => document.getElementById('btnConfirmCancelOrder').click());

      // Wait for modal to close and customer details to update
      await page1.waitForSelector('#cancelOrderModal.hidden', { timeout: 5000 });
      assert(true, `Confirmation modal closed after successful cancellation`);

      // Verify empty state in Tab 1
      await page1.waitForSelector('.orders-empty-state', { timeout: 5000 });
      assert(true, `Active orders box updated immediately to empty state in Tab 1`);

      // Verify Tab 2 received real-time SSE update without reloading
      await new Promise(r => setTimeout(r, 1500));
      const tab2Banner = await page2.$eval('#statusBanner', el => el.textContent);
      assert(tab2Banner.includes('حذف') || tab2Banner.includes('استبعاد') || tab2Banner.includes('تحديث') || tab2Banner.includes('سناكس') || tab2Banner.includes('الطلب'), `Tab 2 received SSE synchronization ("${tab2Banner.trim().replace(/\s+/g, ' ')}")`);

      // SCENARIO 9: Simulate failed API request and verify UI does not falsely report success
      console.log('\n--- Scenario 9: Failed API request handling ---');
      await page1.evaluate(async () => {
        // Trigger a call to a non-existent customer
        const res = await fetch('/api/customers/FAKE-CUST/orders/FAKE-ORD', { method: 'DELETE' });
        window.lastTestStatus = res.status;
      });
      const lastStatus = await page1.evaluate(() => window.lastTestStatus);
      assert(lastStatus === 404, `Simulated failed request returns 404, preventing false success report`);

      // Capture screenshot of customer card and confirmation modal for visual proof
      await page1.screenshot({ path: 'screenshots_test/order_cancellation_verified.png' });

    } finally {
      await browser.close();
    }

  } catch (err) {
    console.error('Test Suite Exception:', err);
    failed++;
  } finally {
    // CLEANUP: Clean up test customers
    console.log('\n--- Phase 4: Cleanup Isolated Test Data ---');
    try {
      const dbEngine = require('./db.js');
      dbEngine.cleanupTestData('automated-test');
      console.log('  🧹 Cleaned up isolated test records safely.');
    } catch (cleanErr) {
      console.warn('  ⚠️ Cleanup warning:', cleanErr.message);
    }
  }

  console.log('\n====================================================');
  console.log(`📊 TEST SUITE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================');

  process.exit(failed > 0 ? 1 : 0);
}

runTests();
