/**
 * MIX POINT POS — Global Default Rate & Temporary Check-In Rate Override Test Suite
 * 
 * Verifies that:
 * 1. The global header rate (#globalDefaultRate) is the authoritative base rate for all clients.
 * 2. Editing the rate during check-in (#checkinModalRate) is strictly a temporary override for that active stay.
 * 3. The active session bills at the custom temporary rate (progressive 20-min increments).
 * 4. Upon check-out, the customer's permanent base rate automatically reverts back to the global rate.
 * 5. Updating the global rate updates all inactive customers and syncs across the system.
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const dbEngine = require('./db.js');

const PORT = 3000;

function apiRequest(method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const postData = body ? JSON.stringify(body) : '';
    const req = http.request({
      hostname: 'localhost',
      port: PORT,
      path: urlPath,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'x-test-mode': 'true',
        'Content-Length': Buffer.byteLength(postData)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runTestSuite() {
  console.log('================================================================');
  console.log('🧪 Starting Global Rate & Temporary Check-In Rate Override Suite');
  console.log('================================================================\n');

  let testCustId = null;

  try {
    // ---------------------------------------------------------
    // STEP 1: Verify Initial Global Rate API
    // ---------------------------------------------------------
    console.log('--- Step 1: Verify Initial Global Default Rate API ---');
    const getGlobalRes = await apiRequest('GET', '/api/settings/global-rate');
    assert.strictEqual(getGlobalRes.status, 200, 'GET /api/settings/global-rate returns HTTP 200');
    assert.strictEqual(typeof getGlobalRes.body.globalHourlyRate, 'number', 'globalHourlyRate is a number');
    const initialGlobalRate = getGlobalRes.body.globalHourlyRate;
    console.log(`  ✅ PASS: Current global default hourly rate is ${initialGlobalRate} EGP/hr`);

    // ---------------------------------------------------------
    // STEP 2: Create Test Customer and Verify Base Rate
    // ---------------------------------------------------------
    console.log('\n--- Step 2: Create Test Customer and Verify Base Rate ---');
    const createRes = await apiRequest('POST', '/api/customers', {
      name: 'عميل اختبار تسعير مؤقت',
      phone: '01099887766',
      balance: 0,
      isTest: true
    });
    assert.strictEqual(createRes.status, 200, 'Customer created successfully');
    assert(createRes.body.success, 'Success is true');
    testCustId = createRes.body.data.id;
    console.log(`  ✅ PASS: Created test customer ${testCustId}`);

    // Verify customer's initial base rate matches global rate
    const customersJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'customers.json'), 'utf8'));
    const testCustInJson = customersJson.find(c => c.id === testCustId);
    assert(testCustInJson, 'Customer found in customers.json');
    assert.strictEqual(Number(testCustInJson.hourlyRate), initialGlobalRate, `Customer base rate is ${initialGlobalRate}`);
    console.log(`  ✅ PASS: Customer initial base rate correctly set to global rate (${initialGlobalRate} EGP/hr)`);

    // ---------------------------------------------------------
    // STEP 3: Check-In With Temporary Override Rate (45 EGP/hr)
    // ---------------------------------------------------------
    console.log('\n--- Step 3: Check-In With Temporary Override Rate (45 EGP/hr) ---');
    const temporaryRate = 45;
    const checkInRes = await apiRequest('POST', '/api/customers/check-in', {
      id: testCustId,
      hourlyRate: temporaryRate
    });
    assert.strictEqual(checkInRes.status, 200, 'Check-in returned HTTP 200');
    assert(checkInRes.body.success, 'Check-in succeeded');
    assert.strictEqual(Number(checkInRes.body.data.hourlyRate), temporaryRate, `Active stay rate is ${temporaryRate} EGP/hr`);

    // Verify in database that active session recorded the temporary rate
    const activeSession = dbEngine.getActiveSession(testCustId);
    assert(activeSession, 'Active session exists in DB');
    assert.strictEqual(Number(activeSession.hourlyRate), temporaryRate, `DB active session hourlyRate is ${temporaryRate}`);
    console.log(`  ✅ PASS: Active session successfully locked to temporary rate (${temporaryRate} EGP/hr)`);

    // ---------------------------------------------------------
    // STEP 4: Check-Out and Verify Invoice Billing Rate
    // ---------------------------------------------------------
    console.log('\n--- Step 4: Check-Out and Verify Invoice Billing Rate ---');
    const checkOutRes = await apiRequest('POST', '/api/customers/check-out', {
      id: testCustId,
      discount: 0
    });
    assert.strictEqual(checkOutRes.status, 200, 'Check-out returned HTTP 200');
    assert(checkOutRes.body.success, 'Check-out succeeded');
    const checkoutSummary = checkOutRes.body.checkoutSummary;
    assert.strictEqual(Number(checkoutSummary.hourlyRate), temporaryRate, `Invoice checkout billed at temporary rate (${temporaryRate} EGP/hr)`);
    console.log(`  ✅ PASS: Checkout invoice correctly billed using temporary rate (${temporaryRate} EGP/hr)`);

    // ---------------------------------------------------------
    // STEP 5: Verify Base Rate Reverted Back to Global Default Rate
    // ---------------------------------------------------------
    console.log('\n--- Step 5: Verify Base Rate Reverted Back to Global Default Rate ---');
    const updatedCustomersJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'customers.json'), 'utf8'));
    const checkedOutCustInJson = updatedCustomersJson.find(c => c.id === testCustId);
    assert(!checkedOutCustInJson.inSpace, 'Customer is no longer inSpace');
    assert.strictEqual(Number(checkedOutCustInJson.hourlyRate), initialGlobalRate, `Customer base rate reverted to ${initialGlobalRate} EGP/hr (Got: ${checkedOutCustInJson.hourlyRate})`);
    
    // Check in SQLite as well
    const custInDb = dbEngine.getCustomerById(testCustId);
    assert.strictEqual(Number(custInDb.hourlyRate), initialGlobalRate, `Customer in DB reverted to ${initialGlobalRate} EGP/hr (Got: ${custInDb.hourlyRate})`);
    console.log(`  ✅ PASS: Customer base rate safely restored to global default rate (${initialGlobalRate} EGP/hr) in JSON & SQLite!`);

    // ---------------------------------------------------------
    // STEP 6: Check-In Second Time Without Override (Uses Global Rate)
    // ---------------------------------------------------------
    console.log('\n--- Step 6: Check-In Second Time Without Override (Uses Global Rate) ---');
    const checkIn2Res = await apiRequest('POST', '/api/customers/check-in', {
      id: testCustId
      // No hourlyRate specified -> must use global rate
    });
    assert.strictEqual(checkIn2Res.status, 200, 'Second check-in succeeded');
    assert.strictEqual(Number(checkIn2Res.body.data.hourlyRate), initialGlobalRate, `Second session uses global rate (${initialGlobalRate} EGP/hr)`);
    console.log(`  ✅ PASS: Subsequent check-in defaults to global rate (${initialGlobalRate} EGP/hr), not the temporary rate!`);

    const checkOut2Res = await apiRequest('POST', '/api/customers/check-out', { id: testCustId, discount: 0 });
    assert.strictEqual(checkOut2Res.status, 200, 'Second check-out succeeded');
    console.log('  ✅ PASS: Second check-out completed cleanly');

    // ---------------------------------------------------------
    // STEP 7: Change Global Default Rate and Verify Systemwide Update
    // ---------------------------------------------------------
    console.log('\n--- Step 7: Update Global Default Rate and Verify Systemwide Sync ---');
    const newGlobalRate = 30;
    const updateRateRes = await apiRequest('POST', '/api/settings/global-rate', {
      globalHourlyRate: newGlobalRate
    });
    assert.strictEqual(updateRateRes.status, 200, 'POST /api/settings/global-rate returned HTTP 200');
    assert.strictEqual(Number(updateRateRes.body.globalHourlyRate), newGlobalRate, `Global rate updated to ${newGlobalRate}`);

    // Verify GET returns new global rate
    const verifyGetRes = await apiRequest('GET', '/api/settings/global-rate');
    assert.strictEqual(Number(verifyGetRes.body.globalHourlyRate), newGlobalRate, `GET confirms global rate is ${newGlobalRate}`);

    // Verify inactive customer has new global rate
    const custAfterUpdate = dbEngine.getCustomerById(testCustId);
    assert.strictEqual(Number(custAfterUpdate.hourlyRate), newGlobalRate, `Inactive customer rate automatically updated to new global rate (${newGlobalRate})`);
    console.log(`  ✅ PASS: Global rate updated to ${newGlobalRate} EGP/hr and applied to all inactive clients!`);

    // Restore original global rate
    await apiRequest('POST', '/api/settings/global-rate', { globalHourlyRate: initialGlobalRate });
    console.log(`  ✅ PASS: Restored global hourly rate to original ${initialGlobalRate} EGP/hr`);

  } finally {
    // Cleanup test customer
    if (testCustId) {
      console.log('\n--- Cleanup Test Data ---');
      try {
        await apiRequest('DELETE', `/api/customers/${testCustId}`);
        console.log(`  🧹 Cleaned up isolated test customer ${testCustId}`);
      } catch (e) {
        console.warn('  Cleanup warning:', e.message);
      }
    }
  }

  console.log('\n================================================================');
  console.log('📊 GLOBAL RATE & TEMPORARY OVERRIDE SUITE: ALL ASSERTIONS PASSED');
  console.log('================================================================\n');
}

runTestSuite().catch(err => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
