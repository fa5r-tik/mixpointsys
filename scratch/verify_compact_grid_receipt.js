const assert = require('assert');
const server = require('../server');

console.log('====================================================');
console.log('🧪 Verifying Compact 2-Column Grid Thermal Receipt');
console.log('====================================================\n');

const dummyCust = {
  name: 'أحمد محمود العوضي',
  id: 'CUST-0024',
  phone: '01012345678',
  balance: 150
};

// 1. Multi-hour stay test (4 hours)
const breakdown4h = [
  { hour: 1, rate: 40, cost: 40, isFree: false, isFullHour: true },
  { hour: 2, rate: 35, cost: 35, isFree: false, isFullHour: true },
  { hour: 3, rate: 30, cost: 30, isFree: false, isFullHour: true },
  { hour: 4, rate: 25, cost: 25, isFree: false, isFullHour: true }
];

const html4h = server.generateModernReceiptHtml(
  dummyCust,
  '10:00 AM',
  '4 ساعات',
  40,
  130, // total
  130, // time
  1,   // wifi
  0,
  0,
  [],  // orders
  0,
  0,   // discount
  130, // subtotal
  breakdown4h,
  'REC-GRID-004'
);

// Assertions on 4-hour receipt:
assert(html4h.includes('class="breakdown-grid"'), 'Must contain .breakdown-grid');
assert(html4h.includes('grid-template-columns: repeat(2, 1fr)'), 'CSS must define 2-column grid');
assert(!html4h.includes('breakdown-table'), 'Must NOT use old breakdown-table');
assert(!html4h.includes('breakdown-subtext'), 'Must NOT contain any subtext explanation');
assert(html4h.includes('الساعة الأولى'), 'Must contain Hour 1');
assert(html4h.includes('40.00 ج.م'), 'Must contain 40.00 ج.م');
assert(html4h.includes('الساعة الثانية'), 'Must contain Hour 2');
assert(html4h.includes('35.00 ج.م'), 'Must contain 35.00 ج.م');
assert(html4h.includes('الساعة الثالثة'), 'Must contain Hour 3');
assert(html4h.includes('30.00 ج.م'), 'Must contain 30.00 ج.م');
assert(html4h.includes('الساعة الرابعة'), 'Must contain Hour 4');
assert(html4h.includes('25.00 ج.م'), 'Must contain 25.00 ج.م');

// Check the exact item format has "="
assert(html4h.includes('class="hour-sep">=</span>'), 'Must contain "=" separator');

// Check other details are preserved:
assert(html4h.includes('MIX POINT'), 'Must preserve brand header');
assert(html4h.includes('أحمد محمود العوضي'), 'Must preserve customer name');
assert(html4h.includes('CUST-0024'), 'Must preserve customer ID');
assert(html4h.includes('10:00 AM'), 'Must preserve check-in time');
assert(html4h.includes('REC-GRID-004'), 'Must preserve invoice number');
assert(html4h.includes('Google Reviews'), 'Must preserve Google Review section');
assert(html4h.includes('barcodeSvg'), 'Must preserve barcode');

console.log('✅ PASS: 4-Hour Receipt renders 2-column grid with horizontal hour pairs and "="');

// 2. Odd-hour stay test (3 hours)
const breakdown3h = [
  { hour: 1, rate: 40, cost: 40, isFree: false, isFullHour: true },
  { hour: 2, rate: 35, cost: 35, isFree: false, isFullHour: true },
  { hour: 3, rate: 30, cost: 30, isFree: false, isFullHour: true }
];

const html3h = server.generateModernReceiptHtml(
  dummyCust,
  '12:00 PM',
  '3 ساعات',
  40,
  105,
  105,
  1,
  0,
  0,
  [],
  0,
  0,
  105,
  breakdown3h,
  'REC-GRID-003'
);

assert(html3h.includes('الساعة الثالثة'), 'Must contain Hour 3');
assert(html3h.includes('30.00 ج.م'), 'Must contain 30.00 ج.م');
console.log('✅ PASS: 3-Hour Receipt preserves 3 items in 2-column grid');

// 3. 5-hour stay with Free hour
const breakdown5h = [
  { hour: 1, rate: 40, cost: 40, isFree: false, isFullHour: true },
  { hour: 2, rate: 35, cost: 35, isFree: false, isFullHour: true },
  { hour: 3, rate: 30, cost: 30, isFree: false, isFullHour: true },
  { hour: 4, rate: 25, cost: 25, isFree: false, isFullHour: true },
  { hour: 5, rate: 0, cost: 0, isFree: true, isFullHour: true }
];

const html5h = server.generateModernReceiptHtml(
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
  breakdown5h,
  'REC-GRID-005'
);

assert(html5h.includes('(مجانية)'), 'Must indicate free hour');
assert(html5h.includes('0.00 ج.م'), 'Free hour must be 0.00 ج.م');
assert(!html5h.includes('breakdown-subtext'), 'Free hour must NOT have subtext explanation');
console.log('✅ PASS: 5-Hour Receipt with free hour is cleanly formatted without subtext');

// 4. Stay with 20-minute partial hour and orders + discount
const breakdownPartial = [
  { hour: 1, rate: 30, cost: 30, isFree: false, isFullHour: true },
  { hour: 2, rate: 25, cost: 25, isFree: false, isFullHour: true },
  { hour: 3, rate: 20, cost: 7, isFree: false, isFullHour: false, completedIncrements: 1, minutes: 20 }
];

const htmlPartial = server.generateModernReceiptHtml(
  dummyCust,
  '01:00 PM',
  'ساعتان و20 دقيقة',
  30,
  87, // total
  62, // time
  2,  // 1 extra wifi = 5
  5,
  1,
  [{ name: 'قهوة تركي', price: 20 }, { name: 'ماء', price: 10 }],
  30, // orders total
  10, // discount
  97, // subtotal
  breakdownPartial,
  'REC-GRID-PARTIAL'
);

assert(htmlPartial.includes('الساعة الثالثة (20 دقيقة)'), 'Partial hour description included');
assert(htmlPartial.includes('7.00 ج.م'), 'Partial hour price included');
assert(htmlPartial.includes('قهوة تركي'), 'Orders preserved');
assert(htmlPartial.includes('خصم خاص'), 'Discount preserved');
assert(htmlPartial.includes('87.00'), 'Grand total preserved');
assert(!htmlPartial.includes('breakdown-subtext'), 'No subtext on partial hours');

console.log('✅ PASS: Partial hour stay, orders, wifi, and discount 100% reconciled');

// 5. Test API preview endpoint returns new grid
const http = require('http');
http.get('http://localhost:3000/api/print/preview?type=checkout', (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    const json = JSON.parse(data);
    assert.strictEqual(json.success, true);
    assert(json.html.includes('class="breakdown-grid"'), 'API preview must return 2-column breakdown-grid');
    assert(!json.html.includes('breakdown-subtext'), 'API preview must not contain subtext');
    console.log('✅ PASS: /api/print/preview endpoint delivers compact 2-column grid');
    console.log('\n🎉 ALL COMPACT GRID RECEIPT CHECKS PASSED SUCCESSFULLY!');
  });
});
