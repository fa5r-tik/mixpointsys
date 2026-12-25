/**
 * MIX POINT POS - 20-Minute Progressive Increments Test Suite
 * (test_twenty_minute_increments_suite.js)
 * 
 * Verifies:
 * 1. SECTION 1 REGRESSION BENCHMARK:
 *    - 9-hour tier schedule: [40, 35, 30, 25, 0, 0, 20, 15, 15] EGP
 *    - Check-in: 11:00, Calculation time: 19:40 (8 hours and 40 minutes = 520 mins)
 *    - First 8 completed hours: 165 EGP
 *    - Hour 9 (15 EGP tier): 20m = 5 EGP, 40m = 10 EGP, 60m = 15 EGP
 *    - Total at 19:40: 175 EGP (Checkpoints: 8h = 165, 8h20m = 170, 8h40m = 175, 9h = 180)
 * 2. Deterministic Integer Cumulative Remainder Allocation Policy:
 *    - 15 EGP tier: 0 -> 5 -> 10 -> 15 EGP
 *    - 20 EGP tier: 0 -> 7 -> 13 -> 20 EGP
 *    - 40 EGP tier: 0 -> 14 -> 27 -> 40 EGP
 *    - 35 EGP tier: 0 -> 12 -> 23 -> 35 EGP
 *    - 25 EGP tier: 0 -> 9 -> 17 -> 25 EGP
 *    - 30 EGP tier: 0 -> 10 -> 20 -> 30 EGP
 *    - 10 EGP tier: 0 -> 4 -> 7 -> 10 EGP
 *    - 0 EGP tier:  0 -> 0 -> 0 -> 0 EGP
 * 3. Exact Boundaries: 19m, 20m, 39m, 40m, 59m, 60m.
 * 4. Tier Transitions: Crossing into a new tier NEVER adds full hourly price upfront.
 * 5. Fallback Progressive Billing without Custom Pricing Rules:
 *    - Standard 25 EGP default fallback without custom schedule.
 *    - Custom hourlyRate (e.g. 40 EGP) fallback without custom schedule.
 *    - Missing or corrupted pricing configuration explicitly handled (not charging 0 or arbitrary amounts).
 * 6. Full Financial Reconciliation, Receipt, and Invoice Consistency.
 * 7. Frontend / Backend Parity: 100% agreement across all minutes 1 to 540.
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const assert = require('assert');
const pricingEngine = require('./pricing-engine');
const dbEngine = require('./db');
const server = require('./server');

let testsPassed = 0;
let testsFailed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.message}\n`, err.stack);
    testsFailed++;
  }
}

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.message}\n`, err.stack);
    testsFailed++;
  }
}

console.log('=============================================================================');
console.log('🧪 MIX POINT POS — 20-MINUTE PROGRESSIVE INCREMENT BILLING SUITE');
console.log('=============================================================================');

// -----------------------------------------------------------------------------
// SECTION 1: REPORTED SCENARIO REGRESSION BENCHMARK
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 1: Reported Scenario Regression Benchmark ---');

const regressionSchedule = {
  id: 'pv_regression_benchmark',
  name: 'جدول التحقق من الانحدار',
  tiers: [
    { hour: 1, price: 40 },
    { hour: 2, price: 35 },
    { hour: 3, price: 30 },
    { hour: 4, price: 25 },
    { hour: 5, price: 0 },
    { hour: 6, price: 0 },
    { hour: 7, price: 20 },
    { hour: 8, price: 15 },
    { hour: 9, price: 15 }
  ],
  postFinalTierMode: 'repeat_last',
  minChargePolicy: 'none',
  partialHourPolicy: 'prorated'
};

runTest('1.0 Regression Benchmark: Check-in 11:00, Calc 19:40 (8h40m elapsed) = 175 EGP', () => {
  // Test using string timestamps "11:00" and "19:40"
  const resStr = pricingEngine.calculateProgressiveStayCost('11:00', '19:40', regressionSchedule);
  assert.strictEqual(resStr.durationMinutes, 520, 'Elapsed duration must be 520 minutes (8h 40m)');
  assert.strictEqual(resStr.timeCost, 175, 'Expected total at 19:40 must be exactly 175 EGP');

  // Breakdown verification:
  // 8 completed hours: 40 + 35 + 30 + 25 + 0 + 0 + 20 + 15 = 165 EGP
  // Hour 9 (40m): 10 EGP
  assert.strictEqual(resStr.breakdown.length, 9);
  const first8Sum = resStr.breakdown.slice(0, 8).reduce((sum, b) => sum + b.cost, 0);
  assert.strictEqual(first8Sum, 165, 'First 8 completed hours must sum to 165 EGP');

  const h9 = resStr.breakdown[8];
  assert.strictEqual(h9.hour, 9);
  assert.strictEqual(h9.minutes, 40);
  assert.strictEqual(h9.rate, 15);
  assert.strictEqual(h9.cost, 10, 'Ninth hour 40m cumulative charge must be 10 EGP');
  assert.strictEqual(h9.completedIncrements, 2);
  assert.strictEqual(h9.isFullHour, false, 'Ninth hour is NOT a full hour');
});

runTest('1.1 Regression Benchmark: Checkpoints verification (8h=165, 8h20m=170, 8h40m=175, 9h=180)', () => {
  // Checkpoint 1: 8 completed hours (480 mins) = 165 EGP
  const res8h = pricingEngine.calculateProgressiveStayCost(480, regressionSchedule);
  assert.strictEqual(res8h.timeCost, 165, '8 completed hours must be 165 EGP');

  // Checkpoint 2: 8 hours and 20 minutes (500 mins) = 170 EGP
  const res8h20 = pricingEngine.calculateProgressiveStayCost(500, regressionSchedule);
  assert.strictEqual(res8h20.timeCost, 170, '8 hours and 20 minutes must be 170 EGP (165 + 5)');
  assert.strictEqual(res8h20.breakdown[8].cost, 5);

  // Checkpoint 3: 8 hours and 40 minutes (520 mins) = 175 EGP
  const res8h40 = pricingEngine.calculateProgressiveStayCost(520, regressionSchedule);
  assert.strictEqual(res8h40.timeCost, 175, '8 hours and 40 minutes must be 175 EGP (165 + 10)');
  assert.strictEqual(res8h40.breakdown[8].cost, 10);

  // Checkpoint 4: 9 completed hours (540 mins) = 180 EGP
  const res9h = pricingEngine.calculateProgressiveStayCost(540, regressionSchedule);
  assert.strictEqual(res9h.timeCost, 180, '9 completed hours must be 180 EGP (165 + 15)');
  assert.strictEqual(res9h.breakdown[8].cost, 15);
  assert.strictEqual(res9h.breakdown[8].isFullHour, true);
});

runTest('1.2 Regression Benchmark: Agreement across full session checkout, invoice, and receipt breakdown', () => {
  const full = pricingEngine.calculateFullSessionCost(520, regressionSchedule, 1, [], 0);
  assert.strictEqual(full.stayCost, 175);
  assert.strictEqual(full.totalCost, 175);
  assert.strictEqual(full.subtotal, 175);

  const receiptHtml = server.generateModernReceiptHtml(
    { name: 'عميل الاختبار', id: 'CUST-REG-01', phone: '01000000000' },
    '11:00 AM',
    '8 ساعات و40 دقيقة',
    40,
    175,
    175,
    1,
    0,
    0,
    [],
    0,
    0,
    175,
    full.pricingBreakdown,
    'REC-REG-01'
  );

  assert(receiptHtml.includes('175.00'), 'Receipt must display exact total 175.00 EGP');
  assert(receiptHtml.includes('الساعة التاسعة (40 دقيقة)'), 'Receipt must detail Hour 9 (40 دقيقة)');
  assert(receiptHtml.includes('10.00 ج.م'), 'Receipt must display 10.00 ج.م for 40 mins in Hour 9');
});

// -----------------------------------------------------------------------------
// SECTION 2: PURE TIER INCREMENTS & DETERMINISTIC REMAINDER ALLOCATION POLICY
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 2: Deterministic Remainder Allocation Policy ---');

runTest('2.1 A tier priced at 15 EGP: 0 -> 5 -> 10 -> 15 EGP', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(0, 15).cost, 0);
  assert.strictEqual(inc(19, 15).cost, 0);
  assert.strictEqual(inc(20, 15).cost, 5);
  assert.strictEqual(inc(39, 15).cost, 5);
  assert.strictEqual(inc(40, 15).cost, 10);
  assert.strictEqual(inc(59, 15).cost, 10);
  assert.strictEqual(inc(60, 15).cost, 15);
  assert.strictEqual(inc(20, 15).incrementPrice, 5);
});

runTest('2.2 A tier priced at 20 EGP: 0 -> 7 -> 13 -> 20 EGP (Preserves full hour, 40m = 13 NOT 14)', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(0, 20).cost, 0);
  assert.strictEqual(inc(19, 20).cost, 0);
  assert.strictEqual(inc(20, 20).cost, 7);
  assert.strictEqual(inc(39, 20).cost, 7);
  assert.strictEqual(inc(40, 20).cost, 13); // Required deterministic allocation: 13!
  assert.strictEqual(inc(59, 20).cost, 13);
  assert.strictEqual(inc(60, 20).cost, 20); // Preserves exact 20 EGP
  assert.strictEqual(inc(20, 20).incrementPrice, 7);
});

runTest('2.3 A tier priced at 40 EGP: 0 -> 14 -> 27 -> 40 EGP (Preserves full hour, 40m = 27 NOT 28)', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(0, 40).cost, 0);
  assert.strictEqual(inc(19, 40).cost, 0);
  assert.strictEqual(inc(20, 40).cost, 14);
  assert.strictEqual(inc(39, 40).cost, 14);
  assert.strictEqual(inc(40, 40).cost, 27); // Required deterministic allocation: 27!
  assert.strictEqual(inc(59, 40).cost, 27);
  assert.strictEqual(inc(60, 40).cost, 40); // Preserves exact 40 EGP
  assert.strictEqual(inc(20, 40).incrementPrice, 14);
});

runTest('2.4 A tier priced at 35 EGP: 0 -> 12 -> 23 -> 35 EGP', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(19, 35).cost, 0);
  assert.strictEqual(inc(20, 35).cost, 12);
  assert.strictEqual(inc(39, 35).cost, 12);
  assert.strictEqual(inc(40, 35).cost, 23); // 12 + 11 = 23
  assert.strictEqual(inc(59, 35).cost, 23);
  assert.strictEqual(inc(60, 35).cost, 35);
  assert.strictEqual(inc(20, 35).incrementPrice, 12);
});

runTest('2.5 A tier priced at 25 EGP: 0 -> 9 -> 17 -> 25 EGP', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(19, 25).cost, 0);
  assert.strictEqual(inc(20, 25).cost, 9);
  assert.strictEqual(inc(39, 25).cost, 9);
  assert.strictEqual(inc(40, 25).cost, 17); // 9 + 8 = 17
  assert.strictEqual(inc(59, 25).cost, 17);
  assert.strictEqual(inc(60, 25).cost, 25);
  assert.strictEqual(inc(20, 25).incrementPrice, 9);
});

runTest('2.6 A tier priced at 30 EGP: 0 -> 10 -> 20 -> 30 EGP', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(19, 30).cost, 0);
  assert.strictEqual(inc(20, 30).cost, 10);
  assert.strictEqual(inc(39, 30).cost, 10);
  assert.strictEqual(inc(40, 30).cost, 20);
  assert.strictEqual(inc(59, 30).cost, 20);
  assert.strictEqual(inc(60, 30).cost, 30);
});

runTest('2.7 Free tier (0 EGP) and 10 EGP tier', () => {
  const inc = pricingEngine.calculateTierCost;
  assert.strictEqual(inc(20, 0).cost, 0);
  assert.strictEqual(inc(40, 0).cost, 0);
  assert.strictEqual(inc(60, 0).cost, 0);

  // 10 EGP tier: base = 3, rem = 1 -> [4, 3, 3] -> 4, 7, 10
  assert.strictEqual(inc(19, 10).cost, 0);
  assert.strictEqual(inc(20, 10).cost, 4);
  assert.strictEqual(inc(40, 10).cost, 7);
  assert.strictEqual(inc(60, 10).cost, 10);
});

// -----------------------------------------------------------------------------
// SECTION 3: BOUNDARIES, PROGRESSION, AND TIER TRANSITIONS
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 3: Boundaries and Tier Transitions ---');

const testMultiTierSchedule = {
  id: 'pv_test_20min',
  tiers: [
    { hour: 1, price: 40 },
    { hour: 2, price: 35 },
    { hour: 3, price: 30 },
    { hour: 4, price: 25 },
    { hour: 5, price: 0 },
    { hour: 6, price: 0 },
    { hour: 7, price: 20 }
  ],
  postFinalTierMode: 'repeat_last',
  minChargePolicy: 'none',
  partialHourPolicy: 'prorated'
};

runTest('3.1 Hour 2 boundary progression (80m: 40+12=52, 100m: 40+23=63, 120m: 40+35=75)', () => {
  const res80 = pricingEngine.calculateProgressiveStayCost(80, testMultiTierSchedule);
  assert.strictEqual(res80.timeCost, 52); // 40 + 12

  const res100 = pricingEngine.calculateProgressiveStayCost(100, testMultiTierSchedule);
  assert.strictEqual(res100.timeCost, 63); // 40 + 23 = 63 (NOT 64!)
  assert.strictEqual(res100.breakdown[1].cost, 23);

  const res120 = pricingEngine.calculateProgressiveStayCost(120, testMultiTierSchedule);
  assert.strictEqual(res120.timeCost, 75); // 40 + 35
});

runTest('3.2 Crossing into new tier NEVER charges entire tier upfront', () => {
  // Minute 60: Hour 1 = 40 EGP
  const res60 = pricingEngine.calculateProgressiveStayCost(60, testMultiTierSchedule);
  assert.strictEqual(res60.timeCost, 40);

  // Minute 61 (1 min into Hour 2): Still 40 EGP (NOT 75!)
  const res61 = pricingEngine.calculateProgressiveStayCost(61, testMultiTierSchedule);
  assert.strictEqual(res61.timeCost, 40);
  assert.strictEqual(res61.breakdown[1].cost, 0);

  // Minute 79 (19 mins into Hour 2): Still 40 EGP
  const res79 = pricingEngine.calculateProgressiveStayCost(79, testMultiTierSchedule);
  assert.strictEqual(res79.timeCost, 40);
  assert.strictEqual(res79.breakdown[1].cost, 0);

  // Minute 121 (1 min into Hour 3): Hour 1 (40) + Hour 2 (35) + Hour 3 (0) = 75 EGP (NOT 105!)
  const res121 = pricingEngine.calculateProgressiveStayCost(121, testMultiTierSchedule);
  assert.strictEqual(res121.timeCost, 75);
  assert.strictEqual(res121.breakdown[2].cost, 0);

  // Minute 361 (1 min into Hour 7, 20 EGP tier): 130 + 0 = 130 EGP (NOT 150!)
  const res361 = pricingEngine.calculateProgressiveStayCost(361, testMultiTierSchedule);
  assert.strictEqual(res361.timeCost, 130);
  assert.strictEqual(res361.breakdown[6].cost, 0);

  // Minute 380 (20 mins into Hour 7): 130 + 7 = 137 EGP
  const res380 = pricingEngine.calculateProgressiveStayCost(380, testMultiTierSchedule);
  assert.strictEqual(res380.timeCost, 137);

  // Minute 400 (40 mins into Hour 7): 130 + 13 = 143 EGP (NOT 144!)
  const res400 = pricingEngine.calculateProgressiveStayCost(400, testMultiTierSchedule);
  assert.strictEqual(res400.timeCost, 143);
  assert.strictEqual(res400.breakdown[6].cost, 13);
});

// -----------------------------------------------------------------------------
// SECTION 4: PROGRESSIVE BILLING WITH AND WITHOUT PRICING RULES (FALLBACKS)
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 4: Progressive Billing With and Without Pricing Rules ---');

runTest('4.1 Default Fallback Pricing (No custom schedule, rate = 25 EGP/hr)', () => {
  // Calling calculateProgressiveStayCost with null pricingVersion and 25 EGP default rate
  const res8h = pricingEngine.calculateProgressiveStayCost(480, null, { hourlyRate: 25 });
  assert.strictEqual(res8h.timeCost, 200, '8 completed hours at 25 EGP = 200 EGP');

  // Hour 9 at 1 min (481m): Still 200 EGP (does not charge full 225 EGP)
  const res481 = pricingEngine.calculateProgressiveStayCost(481, null, { hourlyRate: 25 });
  assert.strictEqual(res481.timeCost, 200, 'Entering Hour 9 does not charge upfront');

  // Hour 9 at 20 min (500m): 200 + 9 = 209 EGP
  const res8h20 = pricingEngine.calculateProgressiveStayCost(500, null, { hourlyRate: 25 });
  assert.strictEqual(res8h20.timeCost, 209, '8 hours 20 mins = 209 EGP');

  // Hour 9 at 40 min (520m): 200 + 17 = 217 EGP
  const res8h40 = pricingEngine.calculateProgressiveStayCost(520, null, { hourlyRate: 25 });
  assert.strictEqual(res8h40.timeCost, 217, '8 hours 40 mins = 217 EGP');

  // Hour 9 completed (540m): 200 + 25 = 225 EGP
  const res9h = pricingEngine.calculateProgressiveStayCost(540, null, { hourlyRate: 25 });
  assert.strictEqual(res9h.timeCost, 225, '9 completed hours = 225 EGP');
});

runTest('4.2 Custom Flat Hourly Rate (40 EGP/hr) without custom pricing rules', () => {
  // Customer with custom 40 EGP rate and no pricing schedule
  const res100m = pricingEngine.calculateProgressiveStayCost(100, null, { hourlyRate: 40 });
  // 1 hr (40) + 40 mins into hr 2 (27) = 67 EGP
  assert.strictEqual(res100m.timeCost, 67, '100 mins at 40 EGP/hr = 67 EGP (40 + 27)');

  // 8 hours and 40 minutes at 40 EGP/hr: 8 * 40 + 27 = 347 EGP
  const res8h40 = pricingEngine.calculateProgressiveStayCost(520, null, { hourlyRate: 40 });
  assert.strictEqual(res8h40.timeCost, 347, '8h40m at 40 EGP/hr = 347 EGP (320 + 27)');
});

runTest('4.3 Session with completely missing/invalid pricing config handled explicitly', () => {
  // Empty object passed as pricing version
  const resEmpty = pricingEngine.calculateProgressiveStayCost(100, {}, { hourlyRate: 30 });
  assert.strictEqual(resEmpty.timeCost, 50, '100 mins at 30 EGP fallback = 50 EGP (30 + 20)');
  assert.strictEqual(resEmpty.isFallbackPricing, true);
  assert.notStrictEqual(resEmpty.timeCost, 0, 'Must NOT silently charge 0 EGP');

  // Corrupted tiers in object
  const resCorrupted = pricingEngine.calculateProgressiveStayCost(80, { tiers: 'invalid-json' }, { hourlyRate: 35 });
  assert.strictEqual(resCorrupted.timeCost, 47, '80 mins at 35 EGP fallback = 47 EGP (35 + 12)');
  assert.strictEqual(resCorrupted.isFallbackPricing, true);
  assert.notStrictEqual(resCorrupted.timeCost, 0, 'Must NOT silently charge 0 EGP');
});

runTest('4.4 server.calculateDurationAndCost fallback preserves progressive 20-minute policy', () => {
  // Call server.calculateDurationAndCost without pricing version, rate = 20
  const calc20m = server.calculateDurationAndCost(
    new Date(Date.now() - (100 * 60000)).toISOString(),
    new Date(),
    20, // rate
    1,  // wifi
    [], // orders
    0,  // discount
    false // explicitly test fallback mode without pricing schedule
  );
  // 1 hr (20) + 40 mins (13) = 33 EGP
  assert.strictEqual(calc20m.timeCost, 33, '100 mins at 20 EGP fallback must be 33 EGP (20 + 13)');
  assert.strictEqual(calc20m.totalCost, 33);
});

// -----------------------------------------------------------------------------
// SECTION 5: RECEIPT BREAKDOWN EXPLANATIONS & HISTORICAL IMMUTABILITY
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 5: Receipt Breakdown Explanations & Historical Invoices ---');

runTest('5.1 Receipt breakdown explanation formatting reflects deterministic cumulative charges', () => {
  const item20m = { hour: 7, minutes: 20, rate: 20, cost: 7, completedIncrements: 1, isFullHour: false };
  const item40m = { hour: 7, minutes: 40, rate: 20, cost: 13, completedIncrements: 2, isFullHour: false };
  const item60m = { hour: 7, minutes: 60, rate: 20, cost: 20, completedIncrements: 3, isFullHour: true };

  assert.strictEqual(pricingEngine.formatBreakdownRowExplanation(item20m), '20 دقيقة: 7 ج.م (السعر الكامل: 20 ج.م)');
  assert.strictEqual(pricingEngine.formatBreakdownRowExplanation(item40m), '40 دقيقة: 13 ج.م إجمالي تراكمي (السعر الكامل: 20 ج.م)');
  assert.strictEqual(pricingEngine.formatBreakdownRowExplanation(item60m), '60 دقيقة: 20 ج.م إجمالي تراكمي (السعر الكامل: 20 ج.م)');

  const lines40m = pricingEngine.formatBreakdownRowDetailedLines(item40m);
  assert.strictEqual(lines40m[0], 'الساعة السابعة — السعر الكامل: 20 ج.م');
  assert.strictEqual(lines40m[1], '40 دقيقة: 13 ج.م إجمالي تراكمي');
});

runTest('5.2 Historical sessions using older pricing versions are preserved without recalculation', () => {
  const historicalBreakdown = [
    { hour: 1, minutes: 60, rate: 25, cost: 25, isFullHour: true },
    { hour: 2, minutes: 30, rate: 25, cost: 12.5, isFullHour: false }
  ];

  const html = server.generateModernReceiptHtml(
    { name: 'عميل أرشيفي', id: 'CUST-0002', phone: '01222223333', balance: 0 },
    '10:00 AM',
    'ساعة و30 دقيقة',
    25,
    37.5,
    37.5,
    1,
    0,
    0,
    [],
    0,
    0,
    37.5,
    historicalBreakdown,
    'REC-HIST-001',
    { isReprint: true }
  );

  assert(html.includes('REC-HIST-001'), 'Must include historical invoice number');
  assert(html.includes('إعادة طباعة (Reprint)'), 'Must display reprint badge');
  assert(html.includes('37.50'), 'Must preserve historical 37.50 without recalculating');
});

// -----------------------------------------------------------------------------
// SECTION 6: FRONTEND / BACKEND PARITY ACROSS ALL MINUTES 1 TO 540
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 6: Frontend vs Backend Parity ---');

runTest('6.1 100% Parity across all minutes 1 to 540 on Regression Schedule', () => {
  function clientCalculate(totalMinutes, pv) {
    function getTierCumulative(mins, rate, partialPolicy = 'prorated') {
      const p = Math.max(0, Math.round(Number(rate) || 0));
      const m = Math.max(0, Math.min(60, Math.round(Number(mins) || 0)));
      if (p === 0) return 0;
      if (m >= 60 || partialPolicy === 'full_hour') return p;
      if (m < 20) return 0;
      const base = Math.floor(p / 3);
      const rem = p % 3;
      const i1 = rem > 0 ? base + 1 : base;
      const i2 = base;
      if (m >= 40) return i1 + i2;
      return i1;
    }

    const tiers = pv.tiers;
    const tiersMap = new Map();
    tiers.forEach(t => tiersMap.set(t.hour, t.price));
    const finalTierPrice = tiers[tiers.length - 1].price;
    const postFinalTierMode = pv.postFinalTierMode || 'repeat_last';
    const postFinalTierRate = Number(pv.postFinalTierRate) >= 0 ? Number(pv.postFinalTierRate) : 25;
    const partialHourPolicy = pv.partialHourPolicy || 'prorated';
    const minChargePolicy = pv.minChargePolicy || 'none';
    const minChargeAmount = Number(pv.minChargeAmount) || 0;

    let cost = 0;
    if (minChargePolicy === 'first_hour' && totalMinutes <= 60) {
      cost = tiersMap.has(1) ? tiersMap.get(1) : finalTierPrice;
    } else {
      let remaining = totalMinutes;
      let hr = 1;
      while (remaining > 0) {
        const mins = Math.min(60, remaining);
        remaining -= mins;
        let rate = tiersMap.has(hr) ? tiersMap.get(hr) : (postFinalTierMode === 'fixed_rate' ? postFinalTierRate : finalTierPrice);
        cost += getTierCumulative(mins, rate, partialHourPolicy);
        hr++;
      }
    }

    if (minChargePolicy === 'fixed_minimum' && cost < minChargeAmount) {
      cost = minChargeAmount;
    }

    return Math.round(cost);
  }

  for (let min = 1; min <= 540; min++) {
    const backendResult = pricingEngine.calculateProgressiveStayCost(min, regressionSchedule);
    const clientCost = clientCalculate(min, regressionSchedule);
    assert.strictEqual(
      clientCost,
      backendResult.timeCost,
      `Discrepancy at minute ${min}: frontend=${clientCost}, backend=${backendResult.timeCost}`
    );
  }
});

runTest('6.2 100% Parity across all minutes 1 to 540 under Default Fallback (No Schedule)', () => {
  function clientCalculateFallback(totalMinutes, customRate = 25) {
    function getTierCumulative(mins, rate) {
      const p = Math.max(0, Math.round(Number(rate) || 0));
      const m = Math.max(0, Math.min(60, Math.round(Number(mins) || 0)));
      if (p === 0) return 0;
      if (m >= 60) return p;
      if (m < 20) return 0;
      const base = Math.floor(p / 3);
      const rem = p % 3;
      const i1 = rem > 0 ? base + 1 : base;
      const i2 = base;
      if (m >= 40) return i1 + i2;
      return i1;
    }

    const rate = Number(customRate) || 25;
    if (totalMinutes <= 60) return getTierCumulative(totalMinutes, rate);
    const fullHours = Math.floor(totalMinutes / 60);
    const remMins = totalMinutes % 60;
    let total = fullHours * rate;
    total += getTierCumulative(remMins, rate);
    return Math.round(total);
  }

  for (let min = 1; min <= 540; min++) {
    const backendResult = pricingEngine.calculateProgressiveStayCost(min, null, { hourlyRate: 25 });
    const clientCost = clientCalculateFallback(min, 25);
    assert.strictEqual(
      clientCost,
      backendResult.timeCost,
      `Fallback discrepancy at minute ${min}: frontend=${clientCost}, backend=${backendResult.timeCost}`
    );
  }
});

// -----------------------------------------------------------------------------
// SECTION 7: Comprehensive Regression Tests Across ALL Pricing Configurations
// -----------------------------------------------------------------------------
console.log('\n--- SECTION 7: Comprehensive Regression Tests Across ALL Pricing Configurations ---');

// 7.1 Default Fallback Pricing (25 EGP flat rate) at 19, 20, 39, 40, 59, 60 mins & surface consistency
runTest('7.1 Default Fallback Pricing at 19m, 20m, 39m, 40m, 59m, 60m and surface consistency', () => {
  const c19 = pricingEngine.calculateProgressiveStayCost(19, null, { hourlyRate: 25 });
  const c20 = pricingEngine.calculateProgressiveStayCost(20, null, { hourlyRate: 25 });
  const c39 = pricingEngine.calculateProgressiveStayCost(39, null, { hourlyRate: 25 });
  const c40 = pricingEngine.calculateProgressiveStayCost(40, null, { hourlyRate: 25 });
  const c59 = pricingEngine.calculateProgressiveStayCost(59, null, { hourlyRate: 25 });
  const c60 = pricingEngine.calculateProgressiveStayCost(60, null, { hourlyRate: 25 });

  assert.strictEqual(c19.timeCost, 0, '19m under fallback must be 0 EGP');
  assert.strictEqual(c20.timeCost, 9, '20m under fallback must be 9 EGP (8+1)');
  assert.strictEqual(c39.timeCost, 9, '39m under fallback must be 9 EGP');
  assert.strictEqual(c40.timeCost, 17, '40m under fallback must be 17 EGP (9+8)');
  assert.strictEqual(c59.timeCost, 17, '59m under fallback must be 17 EGP');
  assert.strictEqual(c60.timeCost, 25, '60m under fallback must be 25 EGP (9+8+8)');

  // Compare across surfaces for 40m
  const fixedNow = new Date('2026-10-27T12:40:00.000Z');
  const fixedCheckIn = new Date('2026-10-27T12:00:00.000Z').toISOString();
  const serverCalc = server.calculateDurationAndCost(fixedCheckIn, fixedNow, 25, 1, [], 0, false);
  assert.strictEqual(serverCalc.timeCost, 17, 'Server calculateDurationAndCost must match central engine (17 EGP)');
  assert.strictEqual(serverCalc.totalCost, 17, 'Server totalCost must match timeCost when no orders/wifi fee');
  assert.strictEqual(serverCalc.pricingBreakdown[0].cost, 17, 'Receipt pricing breakdown must match (17 EGP)');
});

// 7.2 Custom Progressive Pricing Schedule (different hourly rates: 40, 35, 30, 25, 20)
runTest('7.2 Custom Progressive Pricing Schedule at 19m, 20m, 39m, 40m, 59m, 60m, 79m, 80m, 99m, 100m, 119m, 120m', () => {
  const customSched = {
    id: 'pv_custom_progressive_test',
    name: 'Custom Progressive Schedule',
    tiers: [
      { hour: 1, price: 40 },
      { hour: 2, price: 35 },
      { hour: 3, price: 30 },
      { hour: 4, price: 25 },
      { hour: 5, price: 20 }
    ],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  // Hour 1 (40 EGP tier)
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, customSched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, customSched).timeCost, 14);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, customSched).timeCost, 14);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, customSched).timeCost, 27);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, customSched).timeCost, 27);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, customSched).timeCost, 40);

  // Hour 2 (35 EGP tier)
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(79, customSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(80, customSched).timeCost, 52); // 40 + 12
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(99, customSched).timeCost, 52);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(100, customSched).timeCost, 63); // 40 + 23
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(119, customSched).timeCost, 63);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(120, customSched).timeCost, 75); // 40 + 35

  // Consecutive tiers
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(180, customSched).timeCost, 105); // 75 + 30
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(240, customSched).timeCost, 130); // 105 + 25
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(300, customSched).timeCost, 150); // 130 + 20
});

// 7.3 Custom Flat Hourly Rates (e.g. 20, 30, 35, 40 EGP/hr)
runTest('7.3 Custom Flat Hourly Rates at 19m, 20m, 39m, 40m, 59m, 60m across multiple rates', () => {
  // 40 EGP flat rate
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, null, { hourlyRate: 40 }).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, null, { hourlyRate: 40 }).timeCost, 14);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, null, { hourlyRate: 40 }).timeCost, 14);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, null, { hourlyRate: 40 }).timeCost, 27);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, null, { hourlyRate: 40 }).timeCost, 27);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, null, { hourlyRate: 40 }).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(100, null, { hourlyRate: 40 }).timeCost, 67); // 40 + 27

  // 20 EGP flat rate
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, null, { hourlyRate: 20 }).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, null, { hourlyRate: 20 }).timeCost, 7);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, null, { hourlyRate: 20 }).timeCost, 7);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, null, { hourlyRate: 20 }).timeCost, 13);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, null, { hourlyRate: 20 }).timeCost, 13);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, null, { hourlyRate: 20 }).timeCost, 20);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(100, null, { hourlyRate: 20 }).timeCost, 33); // 20 + 13

  // 15 EGP flat rate
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, null, { hourlyRate: 15 }).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, null, { hourlyRate: 15 }).timeCost, 5);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, null, { hourlyRate: 15 }).timeCost, 5);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, null, { hourlyRate: 15 }).timeCost, 10);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, null, { hourlyRate: 15 }).timeCost, 10);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, null, { hourlyRate: 15 }).timeCost, 15);

  // 35 EGP flat rate
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, null, { hourlyRate: 35 }).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, null, { hourlyRate: 35 }).timeCost, 12);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, null, { hourlyRate: 35 }).timeCost, 12);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, null, { hourlyRate: 35 }).timeCost, 23);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, null, { hourlyRate: 35 }).timeCost, 23);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, null, { hourlyRate: 35 }).timeCost, 35);
});

// 7.4 Pricing Schedules Containing Free Hourly Tiers
runTest('7.4 Pricing Schedules Containing Free Hours (Hour 1 free, and middle hours free)', () => {
  // First hour free schedule: [0, 25, 25]
  const freeH1Sched = {
    id: 'pv_free_h1',
    tiers: [
      { hour: 1, price: 0, isFree: true },
      { hour: 2, price: 25, isFree: false }
    ],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(19, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(20, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(39, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(40, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(59, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, freeH1Sched).timeCost, 0);

  // Hour 2 at 25 EGP/hr
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(79, freeH1Sched).timeCost, 0);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(80, freeH1Sched).timeCost, 9);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(100, freeH1Sched).timeCost, 17);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(120, freeH1Sched).timeCost, 25);

  // Middle free hours schedule: [40, 0, 0, 20]
  const freeMidSched = {
    id: 'pv_free_mid',
    tiers: [
      { hour: 1, price: 40, isFree: false },
      { hour: 2, price: 0, isFree: true },
      { hour: 3, price: 0, isFree: true },
      { hour: 4, price: 20, isFree: false }
    ],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(60, freeMidSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(80, freeMidSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(120, freeMidSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(160, freeMidSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(180, freeMidSched).timeCost, 40);
  // Hour 4 (20 EGP tier)
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(199, freeMidSched).timeCost, 40);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(200, freeMidSched).timeCost, 47); // 40 + 7
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(220, freeMidSched).timeCost, 53); // 40 + 13
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(240, freeMidSched).timeCost, 60); // 40 + 20
});

// 7.5 Pricing Schedules with Repeating Final-Tier vs Fixed Rate
runTest('7.5 Repeating Final-Tier vs Fixed Rate Post-Tier Modes with Progressive Intervals', () => {
  // Repeat last: 9 tiers ending in 15 EGP
  const repLastSched = {
    id: 'pv_rep_last_9',
    tiers: [
      { hour: 1, price: 40 },
      { hour: 2, price: 35 },
      { hour: 3, price: 30 },
      { hour: 4, price: 25 },
      { hour: 5, price: 0 },
      { hour: 6, price: 0 },
      { hour: 7, price: 20 },
      { hour: 8, price: 15 },
      { hour: 9, price: 15 }
    ],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  // 9 completed hours = 180 EGP
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(540, repLastSched).timeCost, 180);
  // Hour 10 repeats 15 EGP: 20m = 5, 40m = 10, 60m = 15
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(559, repLastSched).timeCost, 180);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(560, repLastSched).timeCost, 185); // 180 + 5
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(580, repLastSched).timeCost, 190); // 180 + 10
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(600, repLastSched).timeCost, 195); // 180 + 15

  // Fixed post-tier rate: 2 tiers [40, 35], then fixed_rate = 25 EGP
  const fixedPostSched = {
    id: 'pv_fixed_post',
    tiers: [
      { hour: 1, price: 40 },
      { hour: 2, price: 35 }
    ],
    postFinalTierMode: 'fixed_rate',
    postFinalTierRate: 25,
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(120, fixedPostSched).timeCost, 75); // 40 + 35
  // Hour 3 uses fixed 25 EGP: 20m = 9, 40m = 17, 60m = 25
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(139, fixedPostSched).timeCost, 75);
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(140, fixedPostSched).timeCost, 84); // 75 + 9
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(160, fixedPostSched).timeCost, 92); // 75 + 17
  assert.strictEqual(pricingEngine.calculateProgressiveStayCost(180, fixedPostSched).timeCost, 100); // 75 + 25
});

// 7.6 Programmatic Database Checkout (db.checkOutCustomer) Routes to Authoritative Engine
runTest('7.6 db.checkOutCustomer routes through centralized progressive billing engine', () => {
  const db = dbEngine.db;
  const testCustId = 'CUST-TEST-DB-CO-' + Date.now();
  dbEngine.saveCustomer({
    id: testCustId,
    name: 'عميل اختبار الخروج المباشر',
    phone: '01000000001',
    qrCode: `MIXPOINT:${testCustId}`,
    hourlyRate: 40,
    inSpace: true,
    checkInTimestamp: new Date(Date.now() - 40 * 60000).toISOString(), // 40 mins ago
    wifiCardsCount: 1,
    orders: [{ id: 'O1', name: 'شاي', price: 15 }],
    isTest: true
  }, true, 'test-suite');

  const coRes = dbEngine.checkOutCustomer(testCustId, {
    operator: 'test-runner'
  });

  assert(coRes && coRes.success, 'Checkout must succeed');
  assert.strictEqual(coRes.billingResult.durationMinutes, 40, 'Duration must be 40 mins');
  assert.strictEqual(coRes.billingResult.timeCost, 27, '40 mins at 40 EGP/hr must be 27 EGP (NOT linear 26.7!)');
  assert.strictEqual(coRes.billingResult.ordersTotal, 15, 'Orders total must be 15 EGP');
  assert.strictEqual(coRes.billingResult.totalCost, 42, 'Total cost must be exactly 27 + 15 = 42 EGP');
  assert.strictEqual(coRes.invoice.billedAmount, 42, 'Stored invoice must equal 42 EGP');

  // Clean up
  db.prepare("DELETE FROM financial_ledger WHERE customerId = ?").run(testCustId);
  db.prepare("DELETE FROM invoices WHERE customerId = ?").run(testCustId);
  db.prepare("DELETE FROM sessions WHERE customerId = ?").run(testCustId);
  dbEngine.deleteCustomer(testCustId);
});

// 7.7 Automatic Progressive Billing on New Schedule Creation
runTest('7.7 Creating a new valid pricing schedule automatically enables progressive billing', () => {
  const db = dbEngine.db;
  const schedName = 'جدول متدرج تلقائي ' + Date.now();
  const createdSched = dbEngine.createPricingSchedule({
    name: schedName,
    tiers: [
      { hour: 1, price: 30 },
      { hour: 2, price: 20 }
    ],
    isTest: 1
  }, 'test-admin');

  assert(createdSched && createdSched.currentVersion, 'Schedule must be created with version');
  assert.strictEqual(createdSched.currentVersion.partialHourPolicy, 'prorated', 'Must automatically default to prorated');
  assert.strictEqual(createdSched.currentVersion.minChargePolicy, 'none', 'Must automatically default to none');

  // Progressive intervals on newly created schedule
  const r20 = pricingEngine.calculateProgressiveStayCost(20, createdSched.currentVersion);
  const r40 = pricingEngine.calculateProgressiveStayCost(40, createdSched.currentVersion);
  const r60 = pricingEngine.calculateProgressiveStayCost(60, createdSched.currentVersion);
  const r80 = pricingEngine.calculateProgressiveStayCost(80, createdSched.currentVersion);

  assert.strictEqual(r20.timeCost, 10, '20m of 30 EGP must be 10 EGP');
  assert.strictEqual(r40.timeCost, 20, '40m of 30 EGP must be 20 EGP');
  assert.strictEqual(r60.timeCost, 30, '60m of 30 EGP must be 30 EGP');
  assert.strictEqual(r80.timeCost, 37, '80m (30 + 7) must be 37 EGP');

  // Clean up
  db.prepare("DELETE FROM pricing_tiers WHERE versionId = ?").run(createdSched.currentVersionId);
  db.prepare("DELETE FROM pricing_versions WHERE scheduleId = ?").run(createdSched.id);
  db.prepare("DELETE FROM pricing_schedules WHERE id = ?").run(createdSched.id);
});

// 7.8 Explicit full_hour Policy Preserved as Fundamentally Different Semantics
runTest('7.8 Explicit full_hour policy preserves business semantics (charges full tier price)', () => {
  const fullHourSched = {
    id: 'pv_full_hour_explicit',
    tiers: [{ hour: 1, price: 40 }],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'full_hour',
    minChargePolicy: 'none'
  };

  // Even 20 mins is charged full 40 EGP because partialHourPolicy was explicitly set to full_hour
  const r20 = pricingEngine.calculateProgressiveStayCost(20, fullHourSched);
  assert.strictEqual(r20.timeCost, 40, 'Explicit full_hour policy charges full hour');
  assert.strictEqual(r20.breakdown[0].isFullHour, true);
});

// 7.9 Multi-surface Parity Comparison
runTest('7.9 Multi-surface Parity: Central Engine = Backend Estimate = Checkout = Invoice = Receipt', () => {
  const testVersion = {
    id: 'pv_parity_check',
    tiers: [{ hour: 1, price: 35 }],
    postFinalTierMode: 'repeat_last',
    partialHourPolicy: 'prorated',
    minChargePolicy: 'none'
  };

  // 40 minutes at 35 EGP/hr: 35 / 3 = 11 rem 2 -> i1 = 12, i2 = 11 -> 23 EGP
  const engineResult = pricingEngine.calculateProgressiveStayCost(40, testVersion);
  assert.strictEqual(engineResult.timeCost, 23);

  const fullSession = pricingEngine.calculateFullSessionCost(40, testVersion, 1, [], 0);
  assert.strictEqual(fullSession.timeCost, 23);
  assert.strictEqual(fullSession.totalCost, 23);
  assert.strictEqual(fullSession.pricingBreakdown[0].cost, 23);

  const checkInIso = new Date(Date.now() - 40 * 60000).toISOString();
  const serverResult = server.calculateDurationAndCost(checkInIso, new Date(), 35, 1, [], 0, testVersion);
  assert.strictEqual(serverResult.timeCost, 23);
  assert.strictEqual(serverResult.totalCost, 23);
  assert.strictEqual(serverResult.pricingBreakdown[0].cost, 23);

  const receiptHtml = server.generateModernReceiptHtml(
    { name: 'عميل تطابق', id: 'CUST-PARITY', phone: '01000000000' },
    '10:00 AM',
    serverResult.durationText,
    35,
    serverResult.totalCost,
    serverResult.timeCost,
    1,
    0,
    0,
    [],
    0,
    0,
    serverResult.subtotal,
    serverResult.pricingBreakdown,
    'REC-PARITY'
  );

  assert(receiptHtml.includes('23.00 ج.م'), 'Receipt HTML must display 23.00 ج.م');
});

console.log('\n=============================================================================');
console.log(`📊 RESULTS: ${testsPassed} Passed | ${testsFailed} Failed`);
console.log('=============================================================================');

process.exitCode = testsFailed > 0 ? 1 : 0;

