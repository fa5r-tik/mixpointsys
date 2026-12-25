/**
 * MIX POINT POS - Comprehensive Thermal Receipt Redesign & Breakdown Test Suite
 * (test_receipt_redesign_suite.js)
 * 
 * Verifies:
 * 1. Arabic Natural Duration formatting (45m, 1h, 1h30m, 2h, 3h15m)
 * 2. Arabic Hour Ordinals & Row Descriptions
 * 3. Progressive Hourly Breakdown table generation
 * 4. Free hours marked as (مجانية) with 0.00 cost
 * 5. Partial hours correctly prorated
 * 6. Minimum charge policy display
 * 7. Self-contained HTML receipt generation (80mm/72mm, RTL, barcode, Google Review QR)
 * 8. Financial totals reconciliation (Stay + WiFi + Orders - Discount = Total)
 * 9. Historical invoice reprint consistency without recalculation
 */

// Force test environment and disable physical printing in all automated tests
process.env.NODE_ENV = 'test';
process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT = 'true';
global.MIXPOINT_DISABLE_PHYSICAL_PRINT = true;

const assert = require('assert');
const pricingEngine = require('./pricing-engine');
const dbEngine = require('./db');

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

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ PASS: ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.message}`);
    testsFailed++;
  }
}

console.log('====================================================');
console.log('🧪 RUNNING MIX POINT THERMAL RECEIPT TEST SUITE');
console.log('====================================================\n');

// ----------------------------------------------------
// SECTION 1: Natural Arabic Duration Formatting
// ----------------------------------------------------
console.log('--- 1. Natural Arabic Duration Formatting ---');

runTest('45 minutes formatted as "45 دقيقة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(45);
  assert.strictEqual(dur, '45 دقيقة');
});

runTest('60 minutes (1 hour) formatted as "ساعة واحدة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(60);
  assert.strictEqual(dur, 'ساعة واحدة');
});

runTest('90 minutes (1h 30m) formatted as "ساعة و30 دقيقة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(90);
  assert.strictEqual(dur, 'ساعة و30 دقيقة');
});

runTest('120 minutes (2 hours) formatted as "ساعتان"', () => {
  const dur = pricingEngine.formatClearArabicDuration(120);
  assert.strictEqual(dur, 'ساعتان');
});

runTest('195 minutes (3h 15m) formatted as "3 ساعات و15 دقيقة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(195);
  assert.strictEqual(dur, '3 ساعات و15 دقيقة');
});

runTest('15 minutes formatted as "15 دقيقة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(15);
  assert.strictEqual(dur, '15 دقيقة');
});

runTest('240 minutes (4 hours) formatted as "4 ساعات"', () => {
  const dur = pricingEngine.formatClearArabicDuration(240);
  assert.strictEqual(dur, '4 ساعات');
});

runTest('720 minutes (12 hours) formatted as "12 ساعة"', () => {
  const dur = pricingEngine.formatClearArabicDuration(720);
  assert.strictEqual(dur, '12 ساعة');
});

// ----------------------------------------------------
// SECTION 2: Arabic Hour Ordinals & Row Descriptions
// ----------------------------------------------------
console.log('\n--- 2. Arabic Hour Ordinals & Row Descriptions ---');

runTest('Hour ordinals 1 to 6 mapped correctly', () => {
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(1), 'الساعة الأولى');
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(2), 'الساعة الثانية');
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(3), 'الساعة الثالثة');
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(4), 'الساعة الرابعة');
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(5), 'الساعة الخامسة');
  assert.strictEqual(pricingEngine.formatArabicHourOrdinal(6), 'الساعة السادسة');
});

runTest('Breakdown description for free hour marked as (مجانية)', () => {
  const desc = pricingEngine.formatBreakdownRowDescription({
    hour: 5,
    minutes: 60,
    cost: 0,
    isFree: true,
    isFullHour: true
  });
  assert.strictEqual(desc, 'الساعة الخامسة (مجانية)');
});

runTest('Breakdown description for minimum charge hour', () => {
  const desc = pricingEngine.formatBreakdownRowDescription({
    hour: 1,
    minutes: 35,
    cost: 40,
    isFree: false,
    isFullHour: false,
    minChargeApplied: true
  });
  assert.strictEqual(desc, 'الساعة الأولى (حد أدنى)');
});

runTest('Breakdown description for partial hour (30 minutes)', () => {
  const desc = pricingEngine.formatBreakdownRowDescription({
    hour: 3,
    minutes: 30,
    cost: 15,
    isFree: false,
    isFullHour: false,
    minChargeApplied: false
  });
  assert.strictEqual(desc, 'الساعة الثالثة (30 دقيقة)');
});

// ----------------------------------------------------
// SECTION 3: Dedicated Hourly Pricing Breakdown Engine
// ----------------------------------------------------
console.log('\n--- 3. Dedicated Hourly Pricing Breakdown Engine ---');

const mockTierSchedule = {
  id: 'pv_test_benchmark',
  versionNumber: 1,
  tiers: [
    { hour: 1, price: 40, isFree: false },
    { hour: 2, price: 35, isFree: false },
    { hour: 3, price: 30, isFree: false },
    { hour: 4, price: 25, isFree: false },
    { hour: 5, price: 0, isFree: true },
    { hour: 6, price: 0, isFree: true }
  ],
  postFinalTierMode: 'repeat_last',
  partialHourPolicy: 'prorated',
  minChargePolicy: 'first_hour'
};

runTest('3-hour progressive stay produces 3 detailed breakdown rows', () => {
  const res = pricingEngine.calculateProgressiveStayCost(180, mockTierSchedule);
  assert.strictEqual(res.timeCost, 105); // 40 + 35 + 30
  assert.strictEqual(res.breakdown.length, 3);
  assert.strictEqual(res.breakdown[0].cost, 40);
  assert.strictEqual(res.breakdown[1].cost, 35);
  assert.strictEqual(res.breakdown[2].cost, 30);
});

runTest('5-hour session includes Hour 5 with 0 EGP and isFree: true', () => {
  const res = pricingEngine.calculateProgressiveStayCost(300, mockTierSchedule);
  assert.strictEqual(res.timeCost, 130); // 40 + 35 + 30 + 25 + 0
  assert.strictEqual(res.breakdown.length, 5);
  const h5 = res.breakdown[4];
  assert.strictEqual(h5.hour, 5);
  assert.strictEqual(h5.cost, 0);
  assert.strictEqual(h5.isFree, true);
  assert.strictEqual(pricingEngine.formatBreakdownRowDescription(h5), 'الساعة الخامسة (مجانية)');
});

runTest('2.5-hour session prorates Hour 3 to 10 EGP (20-min increment) without charging full hour', () => {
  const res = pricingEngine.calculateProgressiveStayCost(150, mockTierSchedule);
  assert.strictEqual(res.timeCost, 85); // 40 + 35 + 10
  assert.strictEqual(res.breakdown.length, 3);
  const h3 = res.breakdown[2];
  assert.strictEqual(h3.hour, 3);
  assert.strictEqual(h3.minutes, 30);
  assert.strictEqual(h3.cost, 10);
  assert.strictEqual(pricingEngine.formatBreakdownRowDescription(h3), 'الساعة الثالثة (20 دقيقة)');
});

runTest('35-minute session applies first-hour minimum charge (40 EGP)', () => {
  const res = pricingEngine.calculateProgressiveStayCost(35, mockTierSchedule);
  assert.strictEqual(res.timeCost, 40);
  assert.strictEqual(res.minChargeApplied, true);
  assert.strictEqual(res.durationMinutes, 35);
  assert.strictEqual(res.billableMinutes, 60);
});

// ----------------------------------------------------
// SECTION 4: Full Financial Reconciliation
// ----------------------------------------------------
console.log('\n--- 4. Full Financial Reconciliation ---');

runTest('Full session cost reconciles Time + WiFi + Orders - Discount', () => {
  const orders = [
    { name: 'شاي', price: 15 },
    { name: 'قهوة تركي', price: 25 }
  ];
  const full = pricingEngine.calculateFullSessionCost(
    150, // 2.5 hours -> 85 EGP
    new Date(),
    mockTierSchedule,
    3, // 3 wifi cards -> 2 extra = 10 EGP
    orders, // 40 EGP
    20 // Discount: 20 EGP
  );

  // Subtotal = 85 (Time) + 10 (WiFi) + 40 (Orders) = 135
  assert.strictEqual(full.stayCost, 85);
  assert.strictEqual(full.wifiFee, 10);
  assert.strictEqual(full.ordersTotal, 40);
  assert.strictEqual(full.subtotal, 135);
  assert.strictEqual(full.discount, 20);
  assert.strictEqual(full.totalCost, 115); // 135 - 20 = 115
  assert.strictEqual(full.pricingBreakdown.length, 3);
});

// ----------------------------------------------------
// SECTION 5: Backend HTML Receipt Generation
// ----------------------------------------------------
console.log('\n--- 5. Backend HTML Receipt Generation (80mm/72mm Thermal Layout) ---');

const server = require('./server');

runTest('generateModernReceiptHtml creates compliant monochrome RTL HTML', () => {
  const dummyCust = {
    name: 'أحمد محمود مصطفى',
    id: 'CUST-0099',
    phone: '01012345678',
    balance: 150
  };
  const breakdown = [
    { hour: 1, minutes: 60, rate: 40, cost: 40, isFree: false, isFullHour: true },
    { hour: 2, minutes: 60, rate: 35, cost: 35, isFree: false, isFullHour: true },
    { hour: 3, minutes: 30, rate: 30, cost: 15, isFree: false, isFullHour: false }
  ];

  const html = server.generateModernReceiptHtml(
    dummyCust,
    '02:00 PM',
    'ساعتان و30 دقيقة',
    40,
    115, // total
    90, // time
    2, // 2 cards -> 1 extra = 5 EGP
    5,
    1,
    [{ name: 'نسكافيه', price: 20 }],
    20,
    0,
    115,
    breakdown,
    'REC-8842'
  );

  assert(typeof html === 'string', 'HTML must be a string');
  assert(html.includes('dir="rtl"'), 'Receipt must be RTL');
  assert(html.includes('72mm'), 'Width must be set to 72mm thermal paper');
  assert(html.includes('REC-8842'), 'Must include official invoice number');
  assert(html.includes('تفاصيل حساب الساعات'), 'Must include dedicated breakdown header');
  assert(html.includes('الساعة الأولى'), 'Must include Hour 1 ordinal');
  assert(html.includes('40.00 ج.م'), 'Must include Hour 1 price');
  assert(html.includes('الساعة الثالثة (30 دقيقة)'), 'Must include partial hour description');
  assert(html.includes('15.00 ج.م'), 'Must include Hour 3 prorated price');
  assert(html.includes('إجمالي حساب الوقت'), 'Must clearly separate time subtotal');
  assert(html.includes('كارت الدخول (2GB)'), 'Must include free entry wifi card');
  assert(html.includes('نسكافيه'), 'Must include itemized orders');
  assert(html.includes('REC-8842'), 'JsBarcode must encode receipt number');
  assert(html.includes('Google Reviews'), 'Must include Google Review QR section');
});

runTest('generateModernReceiptHtml displays free hours as (مجانية) with 0.00 ج.م', () => {
  const dummyCust = { name: 'منى إبراهيم', id: 'CUST-0088', phone: '01111111111', balance: 0 };
  const breakdown = [
    { hour: 1, cost: 40, isFree: false, isFullHour: true },
    { hour: 2, cost: 35, isFree: false, isFullHour: true },
    { hour: 3, cost: 30, isFree: false, isFullHour: true },
    { hour: 4, cost: 25, isFree: false, isFullHour: true },
    { hour: 5, cost: 0, isFree: true, isFullHour: true }
  ];

  const html = server.generateModernReceiptHtml(
    dummyCust,
    '10:00 AM',
    '5 ساعات',
    40,
    130,
    130,
    1,
    0,
    0,
    [],
    0,
    0,
    130,
    breakdown,
    'REC-5500'
  );

  assert(html.includes('الساعة الخامسة (مجانية)'), 'Hour 5 must be marked as (مجانية)');
  assert(html.includes('0.00 ج.م'), 'Hour 5 must display 0.00 ج.م');
});

runTest('generateModernReceiptHtml shows billable vs actual elapsed duration when different', () => {
  const dummyCust = { name: 'سارة خالد', id: 'CUST-0077', phone: '01222222222', balance: 0 };
  const html = server.generateModernReceiptHtml(
    dummyCust,
    '01:00 PM',
    '35 دقيقة',
    40,
    40,
    40,
    1,
    0,
    0,
    [],
    0,
    0,
    40,
    [{ hour: 1, cost: 40, minChargeApplied: true }],
    'REC-35MIN',
    { billableDurationStr: 'ساعة واحدة' }
  );

  assert(html.includes('مدة التواجد الفعلية:'), 'Must show actual duration label when differing');
  assert(html.includes('35 دقيقة'), 'Must show actual elapsed 35 minutes');
  assert(html.includes('الوقت المحاسب عليه (حد أدنى):'), 'Must show billable minimum note');
  assert(html.includes('ساعة واحدة'), 'Must show 1 hour billable');
});

// ----------------------------------------------------
// SECTION 6: Historical Invoices & Safe Reprint
// ----------------------------------------------------
console.log('\n--- 6. Historical Invoices & Safe Thermal Reprint ---');

runTest('Historical invoice retains assigned pricing version without recalculation', () => {
  const db = dbEngine.db;
  const testCustId = 'CUST-TEST-HIST-' + Date.now();
  const nowIso = new Date().toISOString();

  // Create test customer
  dbEngine.saveCustomer({
    id: testCustId,
    name: 'عميل اختبار تاريخي',
    phone: '01999999999',
    balance: 50,
    qrCode: `MIXPOINT:${testCustId}`,
    isTest: true
  }, true, 'test-suite');

  const checkInDate = new Date(Date.now() - 7200000).toISOString(); // 2 hours ago
  const checkoutSummary = {
    checkInTime: '12:00 PM',
    checkOutTime: '02:00 PM',
    durationText: 'ساعتان',
    durationMinutes: 120,
    hourlyRate: 40,
    timeCost: 75,
    wifiCardsCount: 1,
    wifiFee: 0,
    orders: [],
    ordersTotal: 0,
    subtotal: 75,
    discount: 0,
    totalCost: 75,
    pricingVersionId: 'pv_test_benchmark',
    pricingBreakdown: [
      { hour: 1, cost: 40, isFree: false },
      { hour: 2, cost: 35, isFree: false }
    ]
  };

  const invInfo = dbEngine.closeSessionAndCreateInvoice(
    { id: testCustId, name: 'عميل اختبار تاريخي', isTest: true },
    nowIso,
    checkoutSummary,
    'test-suite'
  );

  assert(invInfo && invInfo.invoiceId, 'Invoice must be created');
  assert(invInfo.invoiceNumber, 'Invoice number must be returned');

  // Verify stored invoice
  const inv = dbEngine.getInvoiceById(invInfo.invoiceId);
  assert.strictEqual(inv.billedAmount, 75);
  assert.strictEqual(inv.pricingVersionId, 'pv_test_benchmark');

  // Verify stored session breakdown
  const sess = db.prepare("SELECT * FROM sessions WHERE id = ?").get(inv.sessionId);
  assert(sess, 'Session must exist');
  assert(sess.pricingBreakdownJson, 'pricingBreakdownJson must be stored');
  const parsedBreakdown = JSON.parse(sess.pricingBreakdownJson);
  assert.strictEqual(parsedBreakdown.length, 2);
  assert.strictEqual(parsedBreakdown[0].cost, 40);
  assert.strictEqual(parsedBreakdown[1].cost, 35);

  // Clean up test records
  db.prepare("DELETE FROM financial_ledger WHERE customerId = ?").run(testCustId);
  db.prepare("DELETE FROM invoices WHERE customerId = ?").run(testCustId);
  db.prepare("DELETE FROM sessions WHERE customerId = ?").run(testCustId);
  db.prepare("DELETE FROM customers WHERE id = ?").run(testCustId);
});

// ----------------------------------------------------
// SECTION 7: Live HTTP API Endpoints Integration
// ----------------------------------------------------
console.log('\n--- 7. Live HTTP API Endpoints Integration ---');

(async () => {
  await runAsyncTest('GET /api/financial/invoices/:id/receipt-data returns accurate receipt payload', async () => {
    // Pick first existing invoice from DB
    const firstInv = dbEngine.db.prepare("SELECT * FROM invoices LIMIT 1").get();
    if (!firstInv) {
      console.log('    (Skipped: no existing invoices in DB)');
      return;
    }

    const res = await fetch(`http://localhost:3000/api/financial/invoices/${firstInv.id}/receipt-data`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert(data.data.invoiceNumber, 'Must return invoiceNumber');
    assert(data.data.durationText, 'Must return durationText');
    assert(Array.isArray(data.data.pricingBreakdown), 'pricingBreakdown must be an array');
  });

  await runAsyncTest('POST /api/financial/invoices/:id/print successfully queues thermal reprint', async () => {
    const firstInv = dbEngine.db.prepare("SELECT * FROM invoices LIMIT 1").get();
    if (!firstInv) {
      console.log('    (Skipped: no existing invoices in DB)');
      return;
    }

    const res = await fetch(`http://localhost:3000/api/financial/invoices/${firstInv.id}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-mode': 'true' },
      body: JSON.stringify({ operator: 'test-runner', isTest: true })
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
    assert(data.message.includes('إعادة طباعة') || data.message.includes('للطابعة'));
  });

  await runAsyncTest('POST /api/test-print-receipt accepts progressive breakdown and formats ticket', async () => {
    const res = await fetch(`http://localhost:3000/api/test-print-receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-mode': 'true' },
      body: JSON.stringify({
        name: 'عميل اختبار تجريبي',
        id: 'CUST-0099',
        phone: '01011112222',
        checkInTime: '10:00 AM',
        duration: 'ساعتان',
        hourlyRate: 40,
        totalCost: 75,
        timeCost: 75,
        pricingBreakdown: [
          { hour: 1, cost: 40, isFree: false },
          { hour: 2, cost: 35, isFree: false }
        ]
      })
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.success, true);
  });

  console.log('\n====================================================');
  console.log(`📊 TEST RESULTS: ${testsPassed} Passed, ${testsFailed} Failed`);
  console.log('====================================================');

  process.exitCode = testsFailed > 0 ? 1 : 0;
})();
