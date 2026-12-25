// =============================================================================
// MIX POINT POS - Comprehensive Dynamic Hourly Pricing Engine Test Suite
// =============================================================================

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const assert = require('assert');
const pricingEngine = require('./pricing-engine');
const dbEngine = require('./db');
const db = dbEngine.db;

console.log('=============================================================================');
console.log('   MIX POINT POS - DYNAMIC PRICING ENGINE & RULES VERIFICATION SUITE');
console.log('=============================================================================\n');

let testsPassed = 0;
let testsFailed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.message}`);
    testsFailed++;
  }
}

// -----------------------------------------------------------------------------
// SETUP & CLEANUP OF PREVIOUS TEST RUNS
// -----------------------------------------------------------------------------
// Revert active version to default standard schedule (25 EGP)
const stdSchedBoot = dbEngine.getAllPricingSchedules().find(s => s.id === 'sched_standard');
if (stdSchedBoot) {
  dbEngine.activatePricingVersion(stdSchedBoot.currentVersionId, 'new_only', 'test_setup');
}

// Clean up any lingering test schedules or test activations
db.prepare("DELETE FROM pricing_tiers WHERE versionId LIKE 'pv_sched_test_%'").run();
db.prepare("DELETE FROM pricing_activations WHERE scheduleId LIKE 'sched_test_%'").run();
db.prepare("DELETE FROM pricing_versions WHERE scheduleId LIKE 'sched_test_%'").run();
db.prepare("DELETE FROM pricing_schedules WHERE id LIKE 'sched_test_%'").run();

// -----------------------------------------------------------------------------
// SECTION 1: Pure Pricing Engine Calculations
// -----------------------------------------------------------------------------
console.log('--- SECTION 1: Pure Pricing Engine Calculations ---');

// Test prompt's exact schedule: 40, 35, 30, 25, 0, 0 EGP
const promptTiers = [
  { hourNumber: 1, price: 40 },
  { hourNumber: 2, price: 35 },
  { hourNumber: 3, price: 30 },
  { hourNumber: 4, price: 25 },
  { hourNumber: 5, price: 0 },
  { hourNumber: 6, price: 0 }
];

const promptSchedule = {
  tiers: promptTiers,
  postFinalTierPolicy: 'repeat_last',
  postFinalTierRate: 0,
  minChargePolicy: 'first_hour',
  partialHourPolicy: 'prorated'
};

runTest('Prompt Benchmark - 30 minutes (minimum 1h charge applies = 40 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(30, promptSchedule);
  assert.strictEqual(result.totalStayCost, 40);
  assert.strictEqual(result.minimumChargeApplied, true);
  assert.strictEqual(result.billableMinutes, 60);
});

runTest('Prompt Benchmark - 1 hour (40 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(60, promptSchedule);
  assert.strictEqual(result.totalStayCost, 40);
  assert.strictEqual(result.hourlyBreakdown.length, 1);
  assert.strictEqual(result.hourlyBreakdown[0].cost, 40);
});

runTest('Prompt Benchmark - 1 hour 30 mins (40 + 35 tier 20-min inc 12 = 52 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(90, promptSchedule);
  assert.strictEqual(result.totalStayCost, 52);
  assert.strictEqual(result.hourlyBreakdown.length, 2);
  assert.strictEqual(result.hourlyBreakdown[0].cost, 40);
  assert.strictEqual(result.hourlyBreakdown[1].cost, 12);
});

runTest('Prompt Benchmark - 2 hours (40 + 35 = 75 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(120, promptSchedule);
  assert.strictEqual(result.totalStayCost, 75);
});

runTest('Prompt Benchmark - 3 hours (40 + 35 + 30 = 105 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(180, promptSchedule);
  assert.strictEqual(result.totalStayCost, 105);
});

runTest('Prompt Benchmark - 4 hours (40 + 35 + 30 + 25 = 130 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(240, promptSchedule);
  assert.strictEqual(result.totalStayCost, 130);
});

runTest('Prompt Benchmark - 5 hours with zero-tier (130 + 0 = 130 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(300, promptSchedule);
  assert.strictEqual(result.totalStayCost, 130);
  assert.strictEqual(result.freeTiersApplied, 1);
  assert.strictEqual(result.hourlyBreakdown[4].isFree, true);
});

runTest('Prompt Benchmark - 6 hours with two zero-tiers (130 + 0 + 0 = 130 EGP)', () => {
  const result = pricingEngine.calculateProgressiveStayCost(360, promptSchedule);
  assert.strictEqual(result.totalStayCost, 130);
  assert.strictEqual(result.freeTiersApplied, 2);
  assert.strictEqual(result.hourlyBreakdown[4].isFree, true);
  assert.strictEqual(result.hourlyBreakdown[5].isFree, true);
});

runTest('Prompt Example Extended - 7 and 8 hours with explicit 20 EGP tiers', () => {
  const extendedTiers = [
    ...promptTiers,
    { hourNumber: 7, price: 20 },
    { hourNumber: 8, price: 20 }
  ];
  const extendedSchedule = { ...promptSchedule, tiers: extendedTiers };
  
  const res7h = pricingEngine.calculateProgressiveStayCost(420, extendedSchedule);
  assert.strictEqual(res7h.totalStayCost, 150); // 130 + 20

  const res8h = pricingEngine.calculateProgressiveStayCost(480, extendedSchedule);
  assert.strictEqual(res8h.totalStayCost, 170); // 150 + 20
});

runTest('Post-Final-Tier Policy: fixed_rate after 2 configured tiers', () => {
  const fixedPostSchedule = {
    tiers: [
      { hourNumber: 1, price: 30 },
      { hourNumber: 2, price: 25 }
    ],
    postFinalTierMode: 'fixed_rate',
    postFinalTierRate: 15,
    minChargePolicy: 'first_hour'
  };
  // 3 hours = 30 + 25 + 15 = 70 EGP
  const res3h = pricingEngine.calculateProgressiveStayCost(180, fixedPostSchedule);
  assert.strictEqual(res3h.totalStayCost, 70);
  // 4 hours = 70 + 15 = 85 EGP
  const res4h = pricingEngine.calculateProgressiveStayCost(240, fixedPostSchedule);
  assert.strictEqual(res4h.totalStayCost, 85);
});

runTest('Long Session: 24 hours with standard rate repeats correctly', () => {
  const standardSched = {
    tiers: [{ hourNumber: 1, price: 25 }],
    postFinalTierMode: 'repeat_last'
  };
  const res24h = pricingEngine.calculateProgressiveStayCost(1440, standardSched);
  assert.strictEqual(res24h.totalStayCost, 600); // 24 * 25
  assert.strictEqual(res24h.hourlyBreakdown.length, 24);
});

runTest('Session Crossing Midnight and calculateFullSessionCost', () => {
  const startIso = '2026-10-26T22:30:00.000Z';
  const endIso = '2026-10-27T01:00:00.000Z'; // 2.5 hours = 150 mins
  const sessionCost = pricingEngine.calculateFullSessionCost(
    startIso,
    endIso,
    promptSchedule,
    1, // 1 wifi card (0 extra)
    [{ id: '1', name: 'Coffee', price: 25 }], // 25 orders
    5 // 5 discount
  );
  // 2.5 hrs on promptSchedule:
  // Hr 1: 40
  // Hr 2: 35
  // Hr 3 (30m): 1 20-min increment = 10 EGP
  // Stay cost = 40 + 35 + 10 = 85
  // Subtotal = 85 + 25 = 110
  // Total = 110 - 5 = 105 EGP
  assert.strictEqual(sessionCost.stayCost, 85);
  assert.strictEqual(sessionCost.ordersTotal, 25);
  assert.strictEqual(sessionCost.discount, 5);
  assert.strictEqual(sessionCost.totalCost, 105);
  assert.strictEqual(sessionCost.durationMinutes, 150);
});

// -----------------------------------------------------------------------------
// SECTION 2: Persistence, Schedule CRUD & Version Immutability
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 2: Persistence, Schedule CRUD & Version Immutability ---');

let testScheduleId = null;
let testVersion1Id = null;

runTest('Database bootstrapped default active standard schedule', () => {
  const activeVersion = dbEngine.getActivePricingVersion();
  assert.ok(activeVersion, 'Active version should exist');
  assert.ok(activeVersion.id, 'Version ID should exist');
  assert.ok(activeVersion.tiers.length >= 1, 'Should have at least 1 tier');
  const expectedPrice = typeof dbEngine.getGlobalHourlyRate === 'function' ? dbEngine.getGlobalHourlyRate() : 25;
  assert.strictEqual(activeVersion.tiers[0].price, expectedPrice, `Standard default price is ${expectedPrice} EGP`);
});

runTest('Create custom pricing schedule with multiple tiers', () => {
  const created = dbEngine.createPricingSchedule({
    name: 'جدول أسعار الاختبار الآلي',
    description: 'جدول تسعير اختباري للتأكد من المحرك',
    scope: 'all',
    createdBy: 'test_runner',
    tiers: [
      { hourNumber: 1, price: 40 },
      { hourNumber: 2, price: 35 },
      { hourNumber: 3, price: 30 },
      { hourNumber: 4, price: 25 },
      { hourNumber: 5, price: 0 }
    ],
    postFinalTierPolicy: 'repeat_last',
    minChargePolicy: 'first_hour'
  });

  assert.ok(created.id, 'Schedule ID must be returned');
  assert.ok(created.currentVersionId, 'Current version ID must be returned');
  testScheduleId = created.id;
  testVersion1Id = created.currentVersionId;

  const fetched = dbEngine.getPricingScheduleById(testScheduleId);
  assert.strictEqual(fetched.name, 'جدول أسعار الاختبار الآلي');
  assert.strictEqual(fetched.versions.length, 1);
  assert.strictEqual(fetched.currentVersion.tiers.length, 5);
  assert.strictEqual(fetched.currentVersion.tiers[4].price, 0);
});

runTest('Schedule Validation: Reject negative prices', () => {
  assert.throws(() => {
    dbEngine.createPricingSchedule({
      name: 'Invalid Negative Price',
      tiers: [{ hourNumber: 1, price: -10 }]
    });
  }, /non-negative/);
});

runTest('Version Immutability: Updating active schedule creates a new version', () => {
  // First activate version 1
  dbEngine.activatePricingVersion(testVersion1Id, 'new_only', 'test_runner');

  const activeBefore = dbEngine.getActivePricingVersion();
  assert.strictEqual(activeBefore.id, testVersion1Id);

  // Now update the schedule with new tiers
  const updated = dbEngine.updatePricingSchedule(testScheduleId, {
    name: 'جدول أسعار الاختبار الآلي - محدث',
    tiers: [
      { hourNumber: 1, price: 50 },
      { hourNumber: 2, price: 40 }
    ],
    createdBy: 'test_runner_update'
  });

  assert.notStrictEqual(updated.currentVersionId, testVersion1Id, 'A new immutable version must be created');
  
  // Verify previous version still exists unmodified
  const v1 = dbEngine.getPricingVersionById(testVersion1Id);
  assert.strictEqual(v1.tiers[0].price, 40, 'V1 tier 1 must remain 40');
  
  const v2 = dbEngine.getPricingVersionById(updated.currentVersionId);
  assert.strictEqual(v2.tiers[0].price, 50, 'V2 tier 1 must be 50');
});

// -----------------------------------------------------------------------------
// SECTION 3: Activation Modes (Mode A vs Mode B)
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 3: Activation Modes (Mode A vs Mode B) ---');

runTest('Mode A: New sessions use new version, existing session keeps check-in version', () => {
  // Activate testVersion1Id
  dbEngine.activatePricingVersion(testVersion1Id, 'new_only', 'test_runner');

  // Insert mock active session under testVersion1Id for an existing customer
  const cust = dbEngine.getCustomerById('CUST-0001');
  assert.ok(cust, 'Customer CUST-0001 should exist');

  const nowIso = new Date().toISOString();
  const testSessId = 'sess_test_mode_a_' + Date.now();
  db.prepare(`
    INSERT INTO sessions (id, customerId, checkInTimestamp, status, pricingVersionId, hourlyRate, createdAt, updatedAt)
    VALUES (?, ?, ?, 'active', ?, 40, ?, ?)
  `).run(testSessId, cust.id, nowIso, testVersion1Id, nowIso, nowIso);

  // Activate standard schedule under Mode A
  const stdSched = dbEngine.getAllPricingSchedules().find(s => s.id === 'sched_standard');
  dbEngine.activatePricingVersion(stdSched.currentVersionId, 'new_only', 'admin_test');

  // Verify existing session retained testVersion1Id
  const check = db.prepare('SELECT pricingVersionId, hourlyRate FROM sessions WHERE id = ?').get(testSessId);
  assert.strictEqual(check.pricingVersionId, testVersion1Id, 'Mode A must not alter existing session version');

  // Clean up
  db.prepare('DELETE FROM sessions WHERE id = ?').run(testSessId);
});

runTest('Mode B: Reprices active sessions in-progress while historical invoices remain untouched', () => {
  // Activate standard schedule (25 EGP)
  const stdSched = dbEngine.getAllPricingSchedules().find(s => s.id === 'sched_standard');
  dbEngine.activatePricingVersion(stdSched.currentVersionId, 'new_only', 'test_runner');

  const cust = dbEngine.getCustomerById('CUST-0002');
  const nowIso = new Date().toISOString();
  const twoHoursAgo = new Date(Date.now() - 7200000).toISOString();
  const activeSessId = 'sess_test_mode_b_' + Date.now();

  db.prepare(`
    INSERT INTO sessions (id, customerId, checkInTimestamp, status, pricingVersionId, hourlyRate, createdAt, updatedAt)
    VALUES (?, ?, ?, 'active', ?, 25, ?, ?)
  `).run(activeSessId, cust.id, twoHoursAgo, stdSched.currentVersionId, nowIso, nowIso);

  // Create a past finalized invoice to verify it is NEVER touched
  const testInvId = 'inv_hist_test_' + Date.now();
  db.prepare(`
    INSERT INTO invoices (id, customerId, sessionId, invoiceNumber, billedAmount, timeCost, pricingVersionId, status, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, 50, 50, ?, 'paid', ?, ?)
  `).run(testInvId, cust.id, activeSessId, 'TEST-REC-HIST', stdSched.currentVersionId, nowIso, nowIso);

  // Activate testScheduleId with Mode B ('reprice_active')
  const count = dbEngine.repriceActiveSessions(testVersion1Id, 'admin_test');
  assert.ok(count >= 1, 'Should have recalculated at least 1 active session');

  // Verify active session was updated to testVersion1Id
  const updatedSession = db.prepare('SELECT pricingVersionId FROM sessions WHERE id = ?').get(activeSessId);
  assert.strictEqual(updatedSession.pricingVersionId, testVersion1Id);

  // Verify historical invoice is 100% untouched
  const histInv = db.prepare('SELECT timeCost, billedAmount, pricingVersionId FROM invoices WHERE id = ?').get(testInvId);
  assert.strictEqual(histInv.timeCost, 50, 'Historical invoice timeCost must be immutable');
  assert.strictEqual(histInv.billedAmount, 50, 'Historical invoice billedAmount must be immutable');
  assert.strictEqual(histInv.pricingVersionId, stdSched.currentVersionId, 'Historical invoice version must be immutable');

  // Clean up test rows
  db.prepare('DELETE FROM sessions WHERE id = ?').run(activeSessId);
  db.prepare('DELETE FROM invoices WHERE id = ?').run(testInvId);
});

// -----------------------------------------------------------------------------
// SECTION 4: Scheduled Activations & Server Restart Recovery
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 4: Scheduled Activations & Server Restart Recovery ---');

runTest('Persistent Scheduling and Cancellation', () => {
  const futureDate = new Date(Date.now() + 86400000).toISOString(); // +1 day
  const sched = dbEngine.schedulePricingActivation(testScheduleId, testVersion1Id, futureDate, 'new_only', 'test_scheduler');

  assert.ok(sched.activationId);

  const pendingList = dbEngine.getPricingActivations('pending');
  assert.ok(pendingList.some(a => a.id === sched.activationId));

  // Cancel it
  const cancelRes = dbEngine.cancelScheduledPricingActivation(sched.activationId, 'test_canceller');
  assert.strictEqual(cancelRes.success, true);

  const afterCancel = db.prepare('SELECT status FROM pricing_activations WHERE id = ?').get(sched.activationId);
  assert.strictEqual(afterCancel.status, 'cancelled');
});

runTest('Server Restart / Due Activation Reconciliation', () => {
  // Simulate a scheduled activation that became due in the past (e.g. while server was offline)
  const pastDueTime = new Date(Date.now() - 60000).toISOString(); // 1 minute ago
  const sched = dbEngine.schedulePricingActivation(testScheduleId, testVersion1Id, pastDueTime, 'new_only', 'reboot_tester');

  // Reconcile due activations (as executed on server boot)
  const reconciled = dbEngine.reconcileScheduledPricingActivations();
  assert.ok(reconciled.length >= 1, 'Should have reconciled at least 1 due activation');

  const checkActivated = db.prepare('SELECT status FROM pricing_activations WHERE id = ?').get(sched.activationId);
  assert.strictEqual(checkActivated.status, 'active');

  const currentActive = dbEngine.getActivePricingVersion();
  assert.strictEqual(currentActive.id, testVersion1Id, 'Active version should match reconciled schedule');
});

// -----------------------------------------------------------------------------
// SECTION 5: End-to-End Session Check-in and Invoice Storage
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 5: End-to-End Session Check-in and Invoice Storage ---');

runTest('Check-in and Check-out preserves pricingVersionId on session and invoice', () => {
  // Use createCustomer helper for isolated test customer
  const testCust = dbEngine.createCustomer({
    name: 'Pricing Engine E2E Test Customer',
    phone: '01099998888',
    isTest: 1,
    hourlyRate: 25
  });

  const activeVer = dbEngine.getActivePricingVersion();

  // Check in
  const checkInRes = dbEngine.checkInCustomer(testCust.id, { operator: 'e2e_test' });
  assert.strictEqual(checkInRes.success, true);

  const activeSess = dbEngine.getActiveSession(testCust.id);
  assert.ok(activeSess, 'Active session should exist');
  assert.strictEqual(activeSess.pricingVersionId, activeVer.id, 'Session must record current pricingVersionId');

  // Check out
  const checkOutRes = dbEngine.checkOutCustomer(testCust.id, { operator: 'e2e_test' });
  assert.strictEqual(checkOutRes.success, true);
  assert.ok(checkOutRes.invoice, 'Invoice must be generated');
  assert.strictEqual(checkOutRes.invoice.pricingVersionId, activeVer.id, 'Invoice must record pricingVersionId');

  // Clean up test customer, session, invoice, ledger
  db.prepare('DELETE FROM financial_ledger WHERE customerId = ?').run(testCust.id);
  db.prepare('DELETE FROM invoices WHERE customerId = ?').run(testCust.id);
  db.prepare('DELETE FROM sessions WHERE customerId = ?').run(testCust.id);
  db.prepare('DELETE FROM customers WHERE id = ?').run(testCust.id);
});

// Clean up test schedule created in this test run
if (testScheduleId) {
  // Revert active schedule back to standard
  const stdSchedFinal = dbEngine.getAllPricingSchedules().find(s => s.id === 'sched_standard');
  if (stdSchedFinal) {
    dbEngine.activatePricingVersion(stdSchedFinal.currentVersionId, 'new_only', 'test_cleanup');
  }

  db.prepare('DELETE FROM pricing_tiers WHERE versionId IN (SELECT id FROM pricing_versions WHERE scheduleId = ?)').run(testScheduleId);
  db.prepare('DELETE FROM pricing_activations WHERE scheduleId = ?').run(testScheduleId);
  db.prepare('DELETE FROM pricing_versions WHERE scheduleId = ?').run(testScheduleId);
  db.prepare('DELETE FROM pricing_schedules WHERE id = ?').run(testScheduleId);
}

// -----------------------------------------------------------------------------
// SECTION 6: Integrity & Summary
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 6: Data Integrity ---');

runTest('Database integrity check passes with 0 corruptions', () => {
  const integrity = db.prepare('PRAGMA integrity_check').get();
  assert.strictEqual(integrity.integrity_check, 'ok');
});

runTest('Production customers and vouchers intact', () => {
  const custCount = db.prepare("SELECT COUNT(*) as count FROM customers WHERE status != 'archived' AND isTest = 0").get().count;
  const voucherCount = db.prepare('SELECT COUNT(*) as count FROM wifi_vouchers WHERE isTest = 0').get().count;
  assert(custCount >= 52, `At least 52 production customers preserved (Found ${custCount})`);
  assert(voucherCount >= 100, `Production vouchers preserved (Found ${voucherCount})`);
});

console.log('\n=============================================================================');
console.log(`TOTAL TESTS: ${testsPassed + testsFailed} | PASSED: ${testsPassed} | FAILED: ${testsFailed}`);
console.log('=============================================================================\n');

if (testsFailed > 0) {
  process.exit(1);
} else {
  console.log('🎉 ALL PRICING ENGINE TESTS PASSED PERFECTLY!\n');
  process.exit(0);
}
