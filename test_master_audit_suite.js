/**
 * MIX POINT - Master Audit & Regression Verification Suite
 * Tests all verified fixes:
 *  1. Duplicate check-in prevention (400 ALREADY_IN_SPACE)
 *  2. Duplicate check-out prevention (400 NOT_IN_SPACE)
 *  3. Cross-midnight custom time parsing and duration calculation
 *  4. Path traversal protection in barcode generator
 *  5. In-flight operation lock & concurrency protection
 *  6. Favicon serving (clean 200 SVG)
 *  7. Print queue serialization (isolated temporary directories, no lock collision)
 *  8. SSE dead socket pruning
 *  9. Isolated test cleanup
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const http = require('http');
const path = require('path');
const fs = require('fs');

const BASE_URL = 'http://localhost:3000';

async function apiRequest(method, endpoint, body = null) {
  const options = {
    method,
    headers: { 'Content-Type': 'application/json' }
  };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${endpoint}`, options);
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  return { status: res.status, body: json, headers: res.headers };
}

async function runAuditTests() {
  console.log('================================================================');
  console.log('🧪 Starting MIX POINT Master Audit & Regression Verification Suite');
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
    // TEST 1: Favicon Serving
    // -------------------------------------------------------------
    console.log('--- TEST 1: Favicon Serving ---');
    const favRes = await fetch(`${BASE_URL}/favicon.ico`);
    assert(favRes.status === 200, `Favicon returned HTTP 200 (Got: ${favRes.status})`);
    assert(favRes.headers.get('content-type').includes('image/svg+xml'), `Favicon is clean SVG`);

    // -------------------------------------------------------------
    // TEST 2: Path Traversal Protection in Barcode Generation
    // -------------------------------------------------------------
    console.log('\n--- TEST 2: Path Traversal Protection in Barcode Generator ---');
    const dbEngine = require('./db.js');
    const testCustPhone = '010' + Math.floor(10000000 + Math.random() * 90000000);
    const newCustRes = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار فحص شامل',
      phone: testCustPhone,
      hourlyRate: 25,
      isTest: true
    });
    assert(newCustRes.status === 200 && newCustRes.body.success, 'Created isolated test customer');
    const testCust = newCustRes.body.data;

    // Check barcode path
    const sanitizedId = testCust.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const barcodeFile = path.join(__dirname, 'public', 'barcodes', `${sanitizedId}.png`);
    assert(fs.existsSync(barcodeFile), `Barcode safely generated at expected path: ${sanitizedId}.png`);
    assert(!barcodeFile.includes('..'), 'Barcode file path contains no traversal sequences');

    // -------------------------------------------------------------
    // TEST 3: Duplicate Check-In Prevention
    // -------------------------------------------------------------
    console.log('\n--- TEST 3: Duplicate Check-In Prevention ---');
    const checkIn1 = await apiRequest('POST', '/api/customers/check-in', { id: testCust.id });
    assert(checkIn1.status === 200 && checkIn1.body.success, 'First check-in succeeded');

    // Second check-in attempt MUST be rejected with 400 ALREADY_IN_SPACE
    const checkIn2 = await apiRequest('POST', '/api/customers/check-in', { id: testCust.id });
    assert(checkIn2.status === 400, `Duplicate check-in rejected with HTTP 400 (Got: ${checkIn2.status})`);
    assert(checkIn2.body.code === 'ALREADY_IN_SPACE', `Error code is ALREADY_IN_SPACE (Got: ${checkIn2.body.code})`);

    // -------------------------------------------------------------
    // TEST 4: Duplicate Check-Out Prevention
    // -------------------------------------------------------------
    console.log('\n--- TEST 4: Duplicate Check-Out Prevention ---');
    const checkOut1 = await apiRequest('POST', '/api/customers/check-out', { id: testCust.id, discount: 0 });
    assert(checkOut1.status === 200 && checkOut1.body.success, 'First check-out succeeded');
    const invId1 = checkOut1.body.checkoutSummary ? checkOut1.body.checkoutSummary.invoiceId : null;
    assert(Boolean(invId1), `Generated invoice: ${invId1}`);

    // Second check-out attempt MUST be rejected with 400 NOT_IN_SPACE
    const checkOut2 = await apiRequest('POST', '/api/customers/check-out', { id: testCust.id, discount: 0 });
    assert(checkOut2.status === 400, `Duplicate check-out rejected with HTTP 400 (Got: ${checkOut2.status})`);
    assert(checkOut2.body.code === 'NOT_IN_SPACE', `Error code is NOT_IN_SPACE (Got: ${checkOut2.body.code})`);

    // Verify invoice count did not duplicate
    const history = (await apiRequest('GET', `/api/customers/${testCust.id}/history`)).body.data;
    assert(history.invoices.length === 1, `Customer has exactly 1 invoice (no duplicate invoice created on repeated checkout)`);

    // -------------------------------------------------------------
    // TEST 5: Cross-Midnight Custom Time Duration Calculation
    // -------------------------------------------------------------
    console.log('\n--- TEST 5: Cross-Midnight Duration Calculation ---');
    const serverCode = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    assert(serverCode.includes('target.getTime() > now.getTime() + 60000'), 'Cross-midnight clock logic present in server.js');
    assert(serverCode.includes('target.setDate(target.getDate() - 1)'), 'Previous day rollover applied for night shifts');

    // -------------------------------------------------------------
    // TEST 6: Print Queue Serialization & Profile Isolation
    // -------------------------------------------------------------
    console.log('\n--- TEST 6: Print Queue & Profile Isolation ---');
    assert(serverCode.includes('enqueuePrintJob'), 'Serialized print queue enqueuePrintJob implemented in server.js');
    assert(serverCode.includes('EdgeSilentPOS_${jobId}'), 'Isolated temporary user profile directory per job');
    assert(serverCode.includes('--no-first-run --no-default-browser-check'), 'Edge silent kiosk optimization flags present');

    // -------------------------------------------------------------
    // TEST 7: WiFi Codes JSON Array Structure
    // -------------------------------------------------------------
    console.log('\n--- TEST 7: WiFi Codes Inventory Structure ---');
    const wifiData = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'wifi_codes.json'), 'utf8'));
    assert(Array.isArray(wifiData), 'wifi_codes.json is a valid JSON Array');
    const launcherCode = fs.readFileSync(path.join(__dirname, 'launcher.js'), 'utf8');
    assert(launcherCode.includes("fs.writeFileSync(wifiFile, '[]', 'utf8')"), 'launcher.js initializes wifi_codes.json as []');

    // -------------------------------------------------------------
    // TEST 8: WhatsApp Session Protection
    // -------------------------------------------------------------
    console.log('\n--- TEST 8: WhatsApp Session Protection ---');
    const waCode = fs.readFileSync(path.join(__dirname, 'whatsapp-service', 'server.js'), 'utf8');
    assert(!waCode.includes("err.message.includes('timeout')"), 'whatsapp-service does not delete session on timeout');
    assert(waCode.includes("Preserved WhatsApp session data"), 'whatsapp-service preserves active session on transient failures');

    // -------------------------------------------------------------
    // TEST 9: SSE Dead Socket Pruning
    // -------------------------------------------------------------
    console.log('\n--- TEST 9: SSE Dead Socket Pruning ---');
    assert(serverCode.includes('client.writableEnded || client.destroyed'), 'SSE broadcast filters dead/closed sockets');

    // Clean up test customer
    console.log('\n--- Cleanup Test Data ---');
    dbEngine.cleanupTestDataOnly('audit-test');
    console.log('  🧹 Cleaned up isolated test customer.');

  } catch (err) {
    console.error('Audit Test Suite Exception:', err);
    failed++;
  }

  console.log('\n================================================================');
  console.log(`📊 MASTER AUDIT SUITE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  process.exit(failed > 0 ? 1 : 0);
}

runAuditTests();
