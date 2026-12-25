/**
 * MIX POINT POS - Comprehensive Customer Deletion & ID Reuse Regression Test Suite
 * Tests all 14 scenarios outlined in the specification with 100% isolated test data.
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const BASE_URL = 'http://localhost:3000';

async function apiRequest(method, endpointPath, body = null) {
  const options = {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-mode': 'true' }
  };
  if (body) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${endpointPath}`, options);
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    json = null;
  }
  return { status: res.status, body: json };
}

async function runTestSuite() {
  console.log('================================================================');
  console.log('🧪 Starting Customer Deletion & ID Reuse Test Suite');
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

  try {
    // -------------------------------------------------------------
    // SCENARIO 5: Gap-Filling & Lowest Available ID Allocation
    // -------------------------------------------------------------
    console.log('--- Test 1: Lowest Available ID Allocation & Gap-Filling ---');
    const existingBefore = (await apiRequest('GET', '/api/customers')).body;
    const occupiedNumbers = new Set(
      existingBefore
        .map(c => {
          const m = String(c.id).match(/^CUST-(\d+)$/);
          return m ? parseInt(m[1], 10) : null;
        })
        .filter(n => n !== null)
    );
    let expectedGapNumA = 1;
    while (occupiedNumbers.has(expectedGapNumA)) expectedGapNumA++;
    const expectedIdA = `CUST-${String(expectedGapNumA).padStart(4, '0')}`;
    occupiedNumbers.add(expectedGapNumA);
    let expectedGapNumB = expectedGapNumA + 1;
    while (occupiedNumbers.has(expectedGapNumB)) expectedGapNumB++;
    const expectedIdB = `CUST-${String(expectedGapNumB).padStart(4, '0')}`;

    const randomPhone1 = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const resA = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار فجوة أول',
      phone: randomPhone1,
      hourlyRate: 25,
      isTest: true
    });
    assert(resA.status === 200 && resA.body.success, 'Created customer A successfully');
    const custA = resA.body.data;
    assert(custA && custA.id === expectedIdA, `Customer A received lowest missing ID: "${custA ? custA.id : 'N/A'}" (expected ${expectedIdA})`);

    const randomPhone2 = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const resB = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار فجوة ثان',
      phone: randomPhone2,
      hourlyRate: 25,
      isTest: true
    });
    assert(resB.status === 200 && resB.body.success, 'Created customer B successfully');
    const custB = resB.body.data;
    assert(custB && custB.id === expectedIdB, `Customer B received next lowest ID: "${custB ? custB.id : 'N/A'}" (expected ${expectedIdB})`);

    // -------------------------------------------------------------
    // SCENARIO 4: Occupied ID is never assigned to another customer
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Occupied IDs are never assigned ---');
    const allCustsAfterAB = (await apiRequest('GET', '/api/customers')).body;
    const countA = allCustsAfterAB.filter(c => c.id === expectedIdA).length;
    const countB = allCustsAfterAB.filter(c => c.id === expectedIdB).length;
    assert(countA === 1 && countB === 1, `Both ${expectedIdA} and ${expectedIdB} are occupied by exactly 1 unique customer`);

    // -------------------------------------------------------------
    // SCENARIO 10: Active customer cannot be accidentally deleted
    // -------------------------------------------------------------
    console.log('\n--- Test 3: Active Customer in Space Cannot Be Deleted ---');
    // Check in Customer A
    const checkInA = await apiRequest('POST', '/api/customers/check-in', { id: custA.id, hourlyRate: 25 });
    assert(checkInA.status === 200 && checkInA.body.data.inSpace, `Customer A checked into space`);

    // Attempt to delete Customer A while inside space
    const deleteActiveRes = await apiRequest('DELETE', `/api/customers/${custA.id}`);
    assert(deleteActiveRes.status === 400, `Deletion of active customer rejected with 400 Bad Request (Status: ${deleteActiveRes.status})`);
    assert(deleteActiveRes.body.code === 'ACTIVE_SESSION', `Error code is ACTIVE_SESSION`);
    assert(deleteActiveRes.body.message.includes('جلسة نشطة') || deleteActiveRes.body.message.includes('المغادرة'), `Error message guides receptionist: "${deleteActiveRes.body.message}"`);

    // Verify Customer A is still in database and still in space
    const verifyStillActive = (await apiRequest('GET', `/api/customers/qr/${custA.id}`)).body.data;
    assert(verifyStillActive && verifyStillActive.inSpace === true, `Customer A remains intact and in space`);

    // -------------------------------------------------------------
    // SCENARIO 13: Historical Records Protection & Decoupling
    // -------------------------------------------------------------
    console.log('\n--- Test 4: Historical Records Protection & Decoupling ---');
    // Add an order to Customer A and check out to generate historical session & invoice
    await apiRequest('POST', `/api/customers/${custA.id}/orders`, { name: 'قهوة اسبريسو', price: 20 });
    const checkOutA = await apiRequest('POST', '/api/customers/check-out', { id: custA.id, discount: 0 });
    assert(checkOutA.status === 200 && checkOutA.body.success, `Customer A checked out (session & invoice finalized)`);

    const invoiceIdA = checkOutA.body.checkoutSummary.invoiceId;
    assert(Boolean(invoiceIdA), `Invoice generated for Customer A: ${invoiceIdA}`);

    // Verify Customer A history has 1 session and 1 invoice before deletion
    const historyBeforeDel = (await apiRequest('GET', `/api/customers/${custA.id}/history`)).body.data;
    assert(historyBeforeDel && historyBeforeDel.sessions.length === 1, `Customer A has 1 historical session`);
    assert(historyBeforeDel && historyBeforeDel.invoices.length === 1, `Customer A has 1 historical invoice`);

    // -------------------------------------------------------------
    // SCENARIO 1 & 2: Delete Customer Successfully & Verify Persistence
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Permanent Customer Deletion ---');
    // Now Customer A is checked out (inSpace = false). Deletion should succeed!
    const deleteARes = await apiRequest('DELETE', `/api/customers/${custA.id}`);
    assert(deleteARes.status === 200 && deleteARes.body.success, `Customer A deleted successfully (Status: 200)`);
    assert(deleteARes.body.message.includes(expectedIdA), `Response confirms ID ${expectedIdA} is now free for reuse`);

    // Verify Customer A no longer appears in active database
    const allCustsAfterDelA = (await apiRequest('GET', '/api/customers')).body;
    assert(!allCustsAfterDelA.some(c => c.id === custA.id), `Customer A (${expectedIdA}) is absent from active customer list`);

    // Verify GET /api/customers/qr/CUST-xxxx returns 404
    const qrLookupOld = await apiRequest('GET', `/api/customers/qr/${custA.id}`);
    assert(qrLookupOld.status === 404, `QR scanner lookup for deleted ${expectedIdA} returns 404 Not Found`);

    // -------------------------------------------------------------
    // SCENARIO 7 & 8: Barcode file cleanup & verification
    // -------------------------------------------------------------
    console.log('\n--- Test 6: Old Customer Barcode Cleanup ---');
    const barcodePathA = path.join(__dirname, 'public', 'barcodes', `${expectedIdA}.png`);
    assert(!fs.existsSync(barcodePathA), `Old barcode file ${expectedIdA}.png was permanently deleted from disk`);

    // -------------------------------------------------------------
    // SCENARIO 3: Create New Customer and Confirm Deleted ID is Reused
    // -------------------------------------------------------------
    console.log('\n--- Test 7: Confirm Deleted ID is Reused by Next Customer ---');
    const randomPhoneNew = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const resNew = await apiRequest('POST', '/api/customers', {
      name: 'عميل جديد معاد استخدامه (خالد)',
      phone: randomPhoneNew,
      hourlyRate: 30,
      isTest: true
    });
    assert(resNew.status === 200 && resNew.body.success, `Created new customer successfully`);
    const custNew = resNew.body.data;
    assert(custNew && custNew.id === expectedIdA, `New customer received the reused ID "${custNew ? custNew.id : 'N/A'}" (expected ${expectedIdA})`);
    assert(custNew && custNew.name === 'عميل جديد معاد استخدامه (خالد)', `New customer has correct name`);
    assert(custNew && custNew.qrCode === `MIXPOINT:${expectedIdA}`, `New customer has correct QR payload: ${custNew ? custNew.qrCode : 'N/A'}`);
    assert(fs.existsSync(barcodePathA), `Fresh barcode PNG generated for reused ID ${expectedIdA}`);

    // -------------------------------------------------------------
    // SCENARIO 13 Part 2: Verify New Customer DOES NOT inherit old history!
    // -------------------------------------------------------------
    console.log('\n--- Test 8: Historical Data Decoupling & Clean Slate ---');
    const historyNew = (await apiRequest('GET', `/api/customers/${custNew.id}/history`)).body.data;
    assert(historyNew && historyNew.sessions.length === 0, `New customer with reused ID has 0 past sessions (old sessions NOT inherited)`);
    assert(historyNew && historyNew.invoices.length === 0, `New customer with reused ID has 0 past invoices (old invoices NOT inherited)`);

    // Verify old invoice still exists in database and is not lost!
    const dbEngine = require('./db.js');
    const invoiceRecord = dbEngine.getInvoiceById(invoiceIdA);
    assert(invoiceRecord !== null, `Old invoice ${invoiceIdA} still exists in system database`);
    assert(invoiceRecord && invoiceRecord.customerId.startsWith(`ARCHIVED-${expectedIdA}`),
      `Old invoice customerId points to decoupled historical ID: "${invoiceRecord ? invoiceRecord.customerId : 'N/A'}"`);

    // -------------------------------------------------------------
    // SCENARIO 9: Deleting Nonexistent Customer
    // -------------------------------------------------------------
    console.log('\n--- Test 9: Deleting Nonexistent Customer Returns 404 ---');
    const nonExistDel = await apiRequest('DELETE', '/api/customers/CUST-9999-FAKE');
    assert(nonExistDel.status === 404, `Deleting nonexistent customer safely returned 404 (Status: ${nonExistDel.status})`);

    // -------------------------------------------------------------
    // SCENARIO 11: Unrelated Customers and Vouchers Unchanged
    // -------------------------------------------------------------
    console.log('\n--- Test 10: Unrelated Records Remain Intact ---');
    const custBCheck = (await apiRequest('GET', `/api/customers/qr/${custB.id}`)).body.data;
    assert(custBCheck && custBCheck.id === custB.id && custBCheck.name === custB.name,
      `Unrelated customer B (${custB.id}) remains completely intact`);

    // -------------------------------------------------------------
    // SCENARIO 12: Concurrency Protection Against Duplicate IDs
    // -------------------------------------------------------------
    console.log('\n--- Test 11: Concurrency Protection (Parallel Customer Creation) ---');
    // Currently, CUST-0001 and CUST-0002 are occupied.
    // Next available is CUST-0049 (since 3..48 exist).
    // Let's fire 5 parallel registration requests concurrently!
    const parallelPhones = Array.from({ length: 5 }, () => '010' + Math.floor(10000000 + Math.random() * 90000000));
    const parallelPromises = parallelPhones.map((phone, idx) =>
      apiRequest('POST', '/api/customers', {
        name: `عميل توازي ${idx + 1}`,
        phone,
        hourlyRate: 25,
        isTest: true
      })
    );

    const parallelResults = await Promise.all(parallelPromises);
    const allocatedIds = parallelResults.map(r => r.body && r.body.data && r.body.data.id).filter(Boolean);
    const uniqueIds = new Set(allocatedIds);

    assert(allocatedIds.length === 5, `All 5 concurrent requests succeeded`);
    assert(uniqueIds.size === 5, `All 5 allocated IDs are completely unique (No duplicates! Allocated: ${allocatedIds.join(', ')})`);

    // -------------------------------------------------------------
    // SCENARIO 14: Browser UI Confirmation Modal & SSE Synchronization
    // -------------------------------------------------------------
    console.log('\n--- Test 12: Browser UI Confirmation Modal & SSE Test ---');
    const browser = await puppeteer.launch({
      headless: true,
      executablePath: edgePath,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
      const page1 = await browser.newPage();
      page1.on('console', msg => {
        if (msg.text().includes('SSE') || msg.text().includes('Delete')) console.log('  [Browser 1]:', msg.text());
      });
      await page1.setViewport({ width: 1280, height: 800 });
      await page1.goto(BASE_URL, { waitUntil: 'networkidle2' });

      const page2 = await browser.newPage();
      await page2.setViewport({ width: 1280, height: 800 });
      await page2.goto(BASE_URL, { waitUntil: 'networkidle2' });

      // Create a test customer to delete via UI
      const testUiPhone = '010' + Math.floor(10000000 + Math.random() * 90000000);
      const testUiRes = await apiRequest('POST', '/api/customers', {
        name: 'عميل تجربة الواجهة للحذف',
        phone: testUiPhone,
        hourlyRate: 25,
        isTest: true
      });
      const testUiCust = testUiRes.body.data;
      assert(Boolean(testUiCust), `Created UI test customer (${testUiCust ? testUiCust.id : 'N/A'})`);

      // Trigger delete confirmation modal via window.openDeleteCustomerModal in Tab 1
      await page1.evaluate((id, name, phone) => {
        window.openDeleteCustomerModal(id, name, phone, false);
      }, testUiCust.id, testUiCust.name, testUiCust.phone);

      // Verify Delete Modal opened
      await page1.waitForSelector('#deleteCustomerModal:not(.hidden)', { timeout: 5000 });
      const modalCustName = await page1.$eval('#deleteCustName', el => el.textContent);
      const modalCustId = await page1.$eval('#deleteCustId', el => el.textContent);
      assert(modalCustName.includes('عميل تجربة الواجهة'), `Modal displays correct customer name: "${modalCustName}"`);
      assert(modalCustId.includes(testUiCust.id), `Modal displays correct customer ID: "${modalCustId}"`);

      // Capture screenshot of the confirmation modal in action
      await page1.screenshot({ path: 'screenshots_test/delete_customer_modal_open.png' });

      // Click Confirm Deletion in Tab 1
      await page1.evaluate(() => document.getElementById('btnConfirmDeleteCust').click());

      // Wait for modal to close
      await page1.waitForSelector('#deleteCustomerModal.hidden', { timeout: 5000 });
      assert(true, 'Deletion modal closed after confirmation in Tab 1');

      // Verify Tab 2 received real-time SSE update without reloading
      await new Promise(r => setTimeout(r, 1500));
      const tab2Banner = await page2.$eval('#statusBanner', el => el.textContent);
      assert(tab2Banner.includes('حذف') || tab2Banner.includes('متاح'), `Tab 2 received SSE synchronization ("${tab2Banner.trim().replace(/\s+/g, ' ')}")`);

    } finally {
      await browser.close();
    }

  } catch (err) {
    console.error('Test Suite Exception:', err);
    failed++;
  } finally {
    // Clean up test customers
    console.log('\n--- Cleanup Test Data ---');
    try {
      const dbEngine = require('./db.js');
      dbEngine.cleanupTestDataOnly('automated-test');
      console.log('  🧹 Cleaned up isolated test records safely.');
    } catch (e) {
      console.warn('  ⚠️ Cleanup warning:', e.message);
    }
  }

  console.log('\n================================================================');
  console.log(`📊 TEST SUITE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  process.exit(failed > 0 ? 1 : 0);
}

runTestSuite();
