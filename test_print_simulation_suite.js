/**
 * MIX POINT POS — Comprehensive Print Preview & Real Execution Simulation Test Suite
 * Validates Check-In, Check-Out, and Wi-Fi Voucher thermal tickets generated
 * directly by the authoritative execution templates.
 */

const http = require('http');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'http://localhost:3000';

function makeRequest(method, endpoint, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint, BASE_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        'Content-Type': 'application/json'
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch (e) {
          resolve({ status: res.statusCode, raw: data });
        }
      });
    });

    req.on('error', reject);
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

async function runTestSuite() {
  console.log('====================================================');
  console.log('🧪 Running MIX POINT Thermal Print Simulation Suite');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    return (async () => {
      try {
        await fn();
        console.log(`  ✅ PASS: ${name}`);
        passed++;
      } catch (err) {
        console.error(`  ❌ FAIL: ${name}`);
        console.error(`     Error: ${err.message}`);
        failed++;
      }
    })();
  }

  // 1. Checkout preview
  await test('GET /api/print/preview?type=checkout returns real execution HTML', async () => {
    const res = await makeRequest('GET', '/api/print/preview?type=checkout');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.type, 'checkout');
    assert(res.body.html, 'Missing html in response');
    assert(res.body.html.includes('MIX POINT'), 'HTML should contain MIX POINT');
    assert(res.body.html.includes('تفاصيل حساب الساعات') || res.body.html.includes('حساب الساعات'), 'HTML should have hourly breakdown');
    assert(res.body.html.includes('Google Reviews') || res.body.html.includes('google-review-qr'), 'HTML should have Google Review QR');
    assert(res.body.html.includes('JsBarcode'), 'HTML should include JsBarcode generation');
    assert(!res.body.html.includes('window.print()'), 'noAutoPrint should suppress automatic popup in preview');
  });

  // 2. Checkin preview
  await test('GET /api/print/preview?type=checkin returns real check-in ticket HTML', async () => {
    const res = await makeRequest('GET', '/api/print/preview?type=checkin');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.type, 'checkin');
    assert(res.body.html, 'Missing html in response');
    assert(res.body.html.includes('تسجيل دخول'), 'HTML should contain Check-In text');
    assert(res.body.html.includes('كود شبكة الواي فاي') || res.body.html.includes('واي فاي'), 'HTML should mention WiFi code');
    assert(res.body.html.includes('2GB') || res.body.html.includes('جيجا'), 'HTML should mention 2GB gift');
    assert(!res.body.html.includes('window.print()'), 'noAutoPrint should suppress automatic popup in preview');
  });

  // 3. Wi-Fi voucher preview
  await test('GET /api/print/preview?type=wifi returns real WiFi voucher ticket HTML', async () => {
    const res = await makeRequest('GET', '/api/print/preview?type=wifi');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.type, 'wifi');
    assert(res.body.html, 'Missing html in response');
    assert(res.body.html.includes('كود شبكة الواي فاي'), 'HTML should contain WiFi code header');
    assert(res.body.html.includes('سعة الباقة: 2GB') || res.body.html.includes('2GB'), 'HTML should have 2GB capacity');
    assert(!res.body.html.includes('window.print()'), 'noAutoPrint should suppress automatic popup in preview');
  });

  // 4. Custom simulation POST for checkout
  await test('POST /api/print/preview with custom checkout simulation parameters', async () => {
    const res = await makeRequest('POST', '/api/print/preview', {
      type: 'checkout',
      customerName: 'المهندس أحمد سمير',
      hourlyRate: 35,
      durationText: '4 ساعات و15 دقيقة',
      ordersTotal: 45,
      extraCards: 2,
      discount: 15
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert(res.body.html.includes('المهندس أحمد سمير'), 'Customer name should be in HTML');
    assert(res.body.html.includes('4 ساعات و15 دقيقة'), 'Duration text should be in HTML');
  });

  // 5. Custom simulation POST for checkin
  await test('POST /api/print/preview with custom checkin simulation parameters', async () => {
    const res = await makeRequest('POST', '/api/print/preview', {
      type: 'checkin',
      customerName: 'دكتورة سارة ممدوح',
      checkInTime: '02:15 م',
      wifiCode: 'SARAH-2GB-884'
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert(res.body.html.includes('دكتورة سارة ممدوح'), 'Customer name should be in HTML');
    assert(res.body.html.includes('02:15 م'), 'Check-in time should be in HTML');
    assert(res.body.html.includes('SARAH-2GB-884'), 'WiFi code should be in HTML');
  });

  // 6. Custom simulation POST for wifi voucher
  await test('POST /api/print/preview with custom wifi voucher parameters', async () => {
    const res = await makeRequest('POST', '/api/print/preview', {
      type: 'wifi',
      customerName: 'جست قاعة الاجتماعات A',
      wifiCode: 'ROOM-A-VIP-77',
      note: 'ورشة عمل الذكاء الاصطناعي'
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert(res.body.html.includes('ROOM-A-VIP-77'), 'WiFi code should be in HTML');
    assert(res.body.html.includes('ورشة عمل الذكاء الاصطناعي') || res.body.html.includes('جست قاعة الاجتماعات A'), 'Note/target should be in HTML');
  });

  // 7. Safety check: /api/print/execute without confirmation
  await test('POST /api/print/execute rejects requests without confirmPhysical: true', async () => {
    const res = await makeRequest('POST', '/api/print/execute', {
      type: 'checkout'
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.body.success, false);
    assert(res.body.message.includes('تأكيد صريح'), 'Should require explicit confirmation');
  });

  // 8. Execution check with confirmPhysical: true
  await test('POST /api/print/execute accepts request with confirmPhysical: true and protects paper in test mode', async () => {
    const res = await makeRequest('POST', '/api/print/execute', {
      type: 'checkout',
      confirmPhysical: true,
      customerName: 'عميل اختبار الطباعة'
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert(res.body.message.includes('تم إرسال') && res.body.message.includes('إلى الطابعة'), 'Should acknowledge queuing print job');
  });

  // 9. Verify client assets in index.html & preview.html & app.js
  await test('UI files contain required Thermal Studio markup & controllers', async () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
    assert(indexHtml.includes('thermal-studio-card'), 'index.html should have thermal-studio-card');
    assert(indexHtml.includes('thermalStudioIframe'), 'index.html should have thermalStudioIframe');
    assert(indexHtml.includes('studioTab_checkout'), 'index.html should have checkout tab');
    assert(indexHtml.includes('studioTab_checkin'), 'index.html should have checkin tab');
    assert(indexHtml.includes('studioTab_wifi'), 'index.html should have wifi tab');

    const previewHtml = fs.readFileSync(path.join(__dirname, 'public', 'preview.html'), 'utf8');
    assert(previewHtml.includes('tabCheckout'), 'preview.html should have tabCheckout');
    assert(previewHtml.includes('tabCheckin'), 'preview.html should have tabCheckin');
    assert(previewHtml.includes('tabWifi'), 'preview.html should have tabWifi');
    assert(previewHtml.includes('livePreviewIframe'), 'preview.html should have livePreviewIframe');
    assert(previewHtml.includes('/api/print/preview'), 'preview.html should call /api/print/preview');

    const appJs = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
    assert(appJs.includes('openThermalStudioModal'), 'app.js should define openThermalStudioModal');
    assert(appJs.includes('switchPrintStudioTab'), 'app.js should define switchPrintStudioTab');
    assert(appJs.includes('renderThermalStudioPreview'), 'app.js should define renderThermalStudioPreview');
    assert(appJs.includes('executePhysicalThermalPrint'), 'app.js should define executePhysicalThermalPrint');
    assert(appJs.includes('printThermalIframe'), 'app.js should define printThermalIframe');
  });

  console.log('\n====================================================');
  console.log(`📊 Suite Results: ${passed} Passed, ${failed} Failed`);
  console.log('====================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch(err => {
  console.error('Fatal Test Runner Error:', err);
  process.exit(1);
});
