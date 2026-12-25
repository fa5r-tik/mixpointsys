const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cors = require('cors');
const { exec } = require('child_process');
const bwipjs = require('bwip-js');
const dbEngine = require('./db.js');
const pricingEngine = require('./pricing-engine.js');

// Global Safety Process Error Handlers to prevent silent server terminations
process.on('uncaughtException', (err) => {
  console.error('[POS Server Uncaught Exception]:', err.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[POS Server Unhandled Rejection]:', reason);
});

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.MIXPOINT_DATA_DIR ? path.resolve(process.env.MIXPOINT_DATA_DIR) : path.join(__dirname, 'data');
const CUSTOMERS_FILE = path.join(DATA_DIR, 'customers.json');
const WIFI_CODES_FILE = path.join(DATA_DIR, 'wifi_codes.json');
const BARCODES_DIR = path.join(__dirname, 'public', 'barcodes');

// In-flight operation lock to prevent duplicate concurrent check-ins or check-outs
const customerOperationLocks = new Set();
const invoiceOperationLocks = new Set();

if (!fs.existsSync(BARCODES_DIR)) {
  fs.mkdirSync(BARCODES_DIR, { recursive: true });
}

// Google Review QR Configuration
const GOOGLE_REVIEW_URL = 'https://g.page/r/CU6Y7jYCA7GUEAI/review';
const GOOGLE_REVIEW_QR_PATH = path.join(__dirname, 'public', 'google-review-qr.png');

function getGoogleReviewQrBase64() {
  try {
    if (fs.existsSync(GOOGLE_REVIEW_QR_PATH)) {
      return 'data:image/png;base64,' + fs.readFileSync(GOOGLE_REVIEW_QR_PATH).toString('base64');
    }
  } catch (e) {
    console.warn('[QR] Error reading google-review-qr.png:', e.message);
  }
  return '';
}

// Wi-Fi Codes Helpers
function getWifiCodes() {
  try {
    if (!fs.existsSync(WIFI_CODES_FILE)) {
      fs.writeFileSync(WIFI_CODES_FILE, JSON.stringify([], null, 2), 'utf8');
      return [];
    }
    const data = fs.readFileSync(WIFI_CODES_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    console.error('Error reading wifi_codes.json:', error);
    return [];
  }
}

function saveWifiCodes(codes) {
  try {
    fs.writeFileSync(WIFI_CODES_FILE, JSON.stringify(codes, null, 2), 'utf8');
    return true;
  } catch (error) {
    console.error('Error writing to wifi_codes.json:', error);
    return false;
  }
}

function claimNextWifiCode(customer, customNote = null) {
  // Never consume real Wi-Fi vouchers for test customers
  if (customer && (customer.isTest || (customer.name && (customer.name.includes('اختبار') || customer.name.toLowerCase().includes('test'))))) {
    const dummyCode = 'TEST-' + Math.floor(100000 + Math.random() * 900000);
    console.log(`[WiFi System] 🧪 Assigned dummy Wi-Fi code "${dummyCode}" for test customer "${customer.name}" (pool preserved)`);
    return dummyCode;
  }

  const codes = getWifiCodes();
  // Find first unused code (supports plain strings or objects)
  const index = codes.findIndex(c => {
    if (typeof c === 'string') return true;
    return c && !c.used;
  });

  if (index === -1) {
    console.warn('[WiFi System] ⚠️ No available WiFi codes left in data/wifi_codes.json!');
    return null;
  }

  const item = codes[index];
  let codeStr = '';

  const usedByObj = customer ? {
    id: customer.id,
    name: customer.name,
    phone: customer.phone || '-',
    note: customNote || undefined
  } : {
    id: 'GUEST',
    name: customNote || 'جست خارجي',
    phone: '-',
    note: customNote || 'جست خارجي'
  };

  if (typeof item === 'string') {
    codeStr = item;
    codes[index] = {
      code: codeStr,
      used: true,
      usedBy: usedByObj,
      usedAt: new Date().toISOString()
    };
  } else {
    codeStr = item.code;
    item.used = true;
    item.usedBy = usedByObj;
    item.usedAt = new Date().toISOString();
  }

  saveWifiCodes(codes);
  console.log(`[WiFi System] 📶 Assigned Wi-Fi code "${codeStr}" to "${usedByObj.name}"`);
  return codeStr;
}

// Barcode Generation Helper: creates PNG image on disk & returns base64
async function generateAndSaveBarcode(customerId, qrCodeText) {
  try {
    const sanitizedId = String(customerId || '').replace(/[^a-zA-Z0-9_-]/g, '') || 'UNKNOWN';
    const textToEncode = qrCodeText || `MIXPOINT:${sanitizedId}`;
    const pngBuffer = await bwipjs.toBuffer({
      bcid: 'code128',
      text: textToEncode,
      scale: 3,
      height: 12,
      includetext: true,
      textxalign: 'center',
      backgroundcolor: 'FFFFFF',
      paddingwidth: 10,
      paddingheight: 10
    });

    const fileName = `${sanitizedId}.png`;
    const filePath = path.join(BARCODES_DIR, fileName);
    fs.writeFileSync(filePath, pngBuffer);

    return {
      success: true,
      buffer: pngBuffer,
      base64: pngBuffer.toString('base64'),
      filePath,
      urlPath: `/barcodes/${fileName}`
    };
  } catch (err) {
    console.error(`[Barcode Generator Error] for ${customerId}:`, err);
    return { success: false, error: err.message };
  }
}

const FAILED_WA_LOG_FILE = path.join(__dirname, 'whatsapp-service', 'data', 'failed_messages.json');
function logFailedWhatsappFromPOS(entry) {
  try {
    let list = [];
    if (fs.existsSync(FAILED_WA_LOG_FILE)) {
      list = JSON.parse(fs.readFileSync(FAILED_WA_LOG_FILE, 'utf8'));
    }
    const id = 'fail_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    list.unshift({
      id,
      timestamp: new Date().toISOString(),
      status: 'pending',
      retryCount: 0,
      lastRetryAt: null,
      ...entry
    });
    fs.writeFileSync(FAILED_WA_LOG_FILE, JSON.stringify(list.slice(0, 300), null, 2), 'utf8');
  } catch {}
}

// WhatsApp Dispatcher Helper: sends message and barcode image via WhatsApp API (Port 4000)
async function sendCustomerWelcomeWhatsApp(customer, barcodeBase64) {
  const WHATSAPP_SERVICE_ORIGIN = process.env.WHATSAPP_SERVICE_ORIGIN || 'http://localhost:4000';
  try {
    // 1. Try sending via templates first (configured in WhatsApp Dashboard)
    const templatePayload = {
      phone: customer.phone,
      triggerType: 'on_register',
      customerData: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        qrCode: customer.id,
        barcodeBase64
      }
    };

    const fetchWithRecovery = async (url, payload, timeoutMs = 12000) => {
      const doFetch = async () => {
        const ctrl = new AbortController();
        const tId = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: ctrl.signal
          });
          clearTimeout(tId);
          return await res.json();
        } catch (e) {
          clearTimeout(tId);
          return null;
        }
      };

      let resData = await doFetch();
      // If service is actively recovering from detached frame, wait 4s and retry once
      if (resData && (resData.recovering || (resData.message && resData.message.includes('Detached Frame')))) {
        console.log(`[WhatsApp API] ⏳ Service is auto-recovering WhatsApp session. Retrying in 4 seconds...`);
        await new Promise(r => setTimeout(r, 4000));
        resData = await doFetch();
      }
      return resData;
    };

    // 1. First attempt: dispatch registered templates via /api/send-template
    const tplData = await fetchWithRecovery(`${WHATSAPP_SERVICE_ORIGIN}/api/send-template`, templatePayload, 12000);
    if (tplData && tplData.success && tplData.sentCount > 0) {
      console.log(`[WhatsApp API] ✅ Sent ${tplData.sentCount} registration template(s) to ${customer.name} (${customer.phone})`);
      return { success: true, message: 'تم إرسال رسائل الترحيب وقوالب الواتساب بنجاح' };
    }

    // 2. Default fallback message if no templates or template send returned 0
    const message =
      ` - Your Account successfully registered at MIX POINT Co-Working Space.

 - 🌟 Name: ${customer.name}
 - 🏷️ Id: ${customer.id}
 - 📱 Phone: ${customer.phone}

 - 📌 Please keep the barcode image saved on your phone for easy check-in and check-out on every visit.
`;

    const payload = {
      phone: customer.phone,
      message: message,
      mediaBase64: barcodeBase64,
      mediaMimeType: 'image/png',
      mediaFilename: `${customer.id}-barcode.png`
    };

    const data = await fetchWithRecovery(`${WHATSAPP_SERVICE_ORIGIN}/api/send`, payload, 15000);
    if (data && data.success) {
      console.log(`[WhatsApp API] ✅ Sent welcome message + barcode to ${customer.name} (${customer.phone})`);
      return { success: true, message: 'تم إرسال الرسالة والباركود بنجاح عبر واتساب' };
    } else if (data) {
      console.warn(`[WhatsApp API] ⚠️ WhatsApp service returned error:`, data.message);
      return { success: false, message: data.message || 'خطأ من سيرفر الواتساب' };
    } else {
      logFailedWhatsappFromPOS({
        phone: customer.phone,
        customerId: customer.id,
        customerName: customer.name,
        triggerType: 'on_register',
        templateName: 'رسالة الترحيب والباركود عند التسجيل',
        message: message,
        hasMedia: true,
        mediaFilename: `${customer.id}.png`,
        mediaMimeType: 'image/png',
        errorReason: 'سيرفر الواتساب غير متصل أو لا يستجيب'
      });
      return { success: false, message: 'سيرفر الواتساب غير متصل أو لا يستجيب' };
    }
  } catch (err) {
    console.warn(`[WhatsApp API] ⚠️ Failed to reach WhatsApp service:`, err.message);
    logFailedWhatsappFromPOS({
      phone: customer.phone,
      customerId: customer.id,
      customerName: customer.name,
      triggerType: 'on_register',
      templateName: 'رسالة الترحيب والباركود عند التسجيل',
      message: message,
      hasMedia: true,
      mediaFilename: `${customer.id}.png`,
      mediaMimeType: 'image/png',
      errorReason: err.name === 'AbortError' ? 'انتهى وقت الاتصال بسيرفر الواتساب (Timeout)' : 'سيرفر الواتساب غير متصل أو لا يستجيب'
    });
    if (err.name === 'AbortError') {
      return { success: false, message: 'انتهى وقت الاتصال بسيرفر الواتساب (Timeout)' };
    }
    return { success: false, message: 'سيرفر الواتساب غير متصل أو لا يستجيب' };
  }
}

// Background event dispatcher for check-in / check-out
function dispatchCustomerEventWhatsApp(phone, triggerType, customerData) {
  if (!phone || customerData?.isTest || (customerData?.name && customerData.name.includes('اختبار'))) return;
  const WHATSAPP_SERVICE_ORIGIN = process.env.WHATSAPP_SERVICE_ORIGIN || 'http://localhost:4000';
  setImmediate(async () => {
    try {
      const ctrl = new AbortController();
      const tId = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(`${WHATSAPP_SERVICE_ORIGIN}/api/send-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, triggerType, customerData }),
        signal: ctrl.signal
      });
      clearTimeout(tId);
      const data = await res.json();
      if (data && (data.recovering || (data.message && data.message.includes('Detached Frame')))) {
        await new Promise(r => setTimeout(r, 4500));
        fetch(`${WHATSAPP_SERVICE_ORIGIN}/api/send-template`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone, triggerType, customerData })
        }).catch(() => {});
        return;
      }
      if (data.success && data.sentCount > 0) {
        console.log(`[WhatsApp Event] 📨 Sent ${data.sentCount} message(s) for event "${triggerType}" to ${phone}`);
      }
    } catch (err) {
      logFailedWhatsappFromPOS({
        phone,
        customerId: customerData?.id,
        customerName: customerData?.name,
        triggerType,
        templateName: triggerType === 'on_checkin' ? 'قوالب الدخول' : 'قوالب الخروج',
        errorReason: 'سيرفر الواتساب غير متصل أو لا يستجيب'
      });
    }
  });
}

// Middleware
app.use(cors());
app.use(express.json());
app.use((req, res, next) => {
  if (req.headers['x-test-mode'] === 'true' || req.headers['x-test-suite'] === 'true') {
    req.isTest = true;
  }
  next();
});

// Idempotency Middleware for Financial Mutations
function idempotencyMiddleware(req, res, next) {
  if (req.method !== 'POST' && req.method !== 'PUT') return next();
  const idempKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'] || (req.body && req.body.idempotencyKey);
  if (!idempKey || typeof idempKey !== 'string') return next();

  const cleanKey = idempKey.trim();
  const cached = dbEngine.getIdempotencyRecord ? dbEngine.getIdempotencyRecord(cleanKey) : null;
  if (cached) {
    try {
      const data = JSON.parse(cached.responseJson);
      res.setHeader('X-Idempotency-Hit', 'true');
      return res.status(cached.statusCode).json(data);
    } catch {
      // Fall through if parse fails
    }
  }

  // Intercept response to store on success
  const originalJson = res.json.bind(res);
  res.json = function (body) {
    if (res.statusCode >= 200 && res.statusCode < 300 && dbEngine.saveIdempotencyRecord) {
      dbEngine.saveIdempotencyRecord(cleanKey, req.originalUrl || req.url, res.statusCode, body);
    }
    return originalJson(body);
  };

  next();
}
app.use(idempotencyMiddleware);
app.use(express.static(path.join(__dirname, 'public')));

// Favicon handler to prevent 404 errors in browser console
app.get('/favicon.ico', (req, res) => {
  res.type('image/svg+xml');
  res.send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#06b6d4"/><text x="50" y="68" font-size="50" font-weight="900" font-family="Arial,sans-serif" fill="#0f172a" text-anchor="middle">M</text></svg>');
});

// SSE Connected Clients Array for Real-time Live UI Updates
let sseClients = [];

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.push(res);

  req.on('close', () => {
    sseClients = sseClients.filter(c => c !== res);
  });
});

function broadcastSse(eventData) {
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  sseClients = sseClients.filter(client => {
    try {
      if (client.writableEnded || client.destroyed) return false;
      client.write(payload);
      return true;
    } catch (e) {
      return false;
    }
  });
}

function broadcastCustomerUpdate(customer, extraData = {}) {
  broadcastSse({ type: 'attendance-update', data: customer, ...extraData });
}

// Arabic QWERTY layout to English Keyboard Normalizer
function normalizeArabicString(str) {
  const arToEnMap = {
    'ض': 'q', 'ص': 'w', 'ث': 'e', 'ق': 'r', 'ف': 't', 'غ': 'y', 'ع': 'u', 'ه': 'i', 'خ': 'o', 'ح': 'p',
    'ج': '[', 'د': ']', 'ش': 'a', 'س': 's', 'ي': 'd', 'ب': 'f', 'ل': 'g', 'ا': 'h', 'ت': 'j', 'ن': 'k',
    'م': 'l', 'ك': ';', 'ط': '\'', 'ئ': 'z', 'ء': 'x', 'ؤ': 'c', 'ر': 'v', 'لا': 'b', 'ى': 'n', 'ة': 'm',
    '’': 'm', '÷': 'i', 'ْ': 'x', '؛': 'p', '×': 'o', 'آ': 'i', '}': 't', 'ٍ': 's', 'أ': 'h', 'ـ': 'j',
    'ذ': '`', 'ظ': '/'
  };
  return str.split('').map(ch => arToEnMap[ch] || ch).join('').toUpperCase();
}

// Helper to read customers JSON safely
function getCustomers() {
  try {
    const data = fs.readFileSync(CUSTOMERS_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    console.error('Error reading customers.json:', error);
    return [];
  }
}

// Helper to save customers JSON safely and atomically
function saveCustomers(customers) {
  if (!Array.isArray(customers)) {
    console.error('Validation error: saveCustomers expected an array, got:', typeof customers);
    return false;
  }
  // Validate dataset integrity
  for (const c of customers) {
    if (!c || !c.id || typeof c.id !== 'string' || !c.name) {
      console.error('Validation error: customer entry missing required fields:', c);
      return false;
    }
  }

  const tempFile = CUSTOMERS_FILE + '.tmp';
  try {
    fs.writeFileSync(tempFile, JSON.stringify(customers, null, 2), 'utf8');
    fs.copyFileSync(tempFile, CUSTOMERS_FILE);
    fs.unlinkSync(tempFile);
    return true;
  } catch (error) {
    console.error('Error writing to customers.json:', error);
    if (fs.existsSync(tempFile)) {
      try { fs.unlinkSync(tempFile); } catch (e) { }
    }
    return false;
  }
}

// Helper to parse custom check-in time or default to now
function parseCustomTimeToDate(customTime) {
  const now = new Date();
  if (!customTime) return now;

  if (typeof customTime === 'string') {
    const timeMatch = customTime.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (timeMatch) {
      const hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2], 10);
      const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
      // If entered time is later than current time by > 1 minute, it belongs to the previous day (cross-midnight night shift)
      if (target.getTime() > now.getTime() + 60000) {
        target.setDate(target.getDate() - 1);
      }
      return target;
    }
    const parsedDate = new Date(customTime);
    if (!isNaN(parsedDate.getTime())) {
      return parsedDate;
    }
  }
  return now;
}

// Helper to calculate elapsed duration string and total cost using Centralized Progressive Pricing Engine
function calculateDurationAndCost(checkInTimestamp, checkOutTimestamp = new Date(), hourlyRate = 25, wifiCardsCount = 1, orders = [], discount = 0, pricingVersion = null) {
  let pv = pricingVersion;
  if (pv !== false && pv !== 'none') {
    if (!pv && dbEngine && typeof dbEngine.getActivePricingVersion === 'function') {
      pv = dbEngine.getActivePricingVersion();
    }
  } else {
    pv = null;
  }

  const effectiveRate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;

  if (!pv) {
    // Explicit fallback when no active pricing schedule is configured
    pv = {
      id: 'default_fallback',
      name: 'Default Progressive Pricing (Fallback)',
      tiers: [{ hour: 1, price: effectiveRate, isFree: false }],
      postFinalTierMode: 'repeat_last',
      postFinalTierRate: effectiveRate,
      partialHourPolicy: 'prorated',
      minChargePolicy: 'none',
      minChargeAmount: 0,
      isFallback: true
    };
  } else if (Number(hourlyRate) > 0 && (pv.id === 'pv_standard_v1' || pv.scheduleId === 'sched_standard' || pv.isFallback || (Array.isArray(pv.tiers) && pv.tiers.length === 1 && pv.tiers[0].price !== effectiveRate))) {
    pv = {
      ...pv,
      tiers: [{ hour: 1, price: effectiveRate, isFree: false }],
      postFinalTierRate: effectiveRate,
      minChargeAmount: 0
    };
  }

  return pricingEngine.calculateFullSessionCost(
    checkInTimestamp,
    checkOutTimestamp,
    pv,
    wifiCardsCount,
    orders,
    discount,
    { hourlyRate: effectiveRate }
  );
}

// Helper to generate self-contained modern HTML receipt with embedded JsBarcode and dynamic hourly pricing breakdown
function generateModernReceiptHtml(cust, checkInTimeStr, durationStr, hourlyRate = 25, totalCost = 25, timeCost = null, wifiCardsCount = 1, wifiFee = null, extraCards = null, orders = [], ordersTotal = null, discount = 0, subtotal = null, pricingBreakdown = [], invoiceNumber = null, options = {}) {
  const receiptNo = invoiceNumber || ('REC-' + Math.floor(1000 + Math.random() * 9000));
  const todayStr = options.dateStr || new Date().toLocaleDateString('ar-EG');
  const nowStr = options.timeStr || new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;
  const totalCards = Math.max(1, Number(wifiCardsCount) || 1);
  const extraCount = extraCards !== null && extraCards !== undefined ? Number(extraCards) : Math.max(0, totalCards - 1);
  const fee = wifiFee !== null && wifiFee !== undefined ? Number(wifiFee) : (extraCount * 5);
  const ordersList = Array.isArray(orders) ? orders : (cust && Array.isArray(cust.orders) ? cust.orders : []);
  const ordTotal = ordersTotal !== null && ordersTotal !== undefined ? Number(ordersTotal) : ordersList.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
  const tCost = timeCost !== null && timeCost !== undefined ? Number(timeCost) : (Number(totalCost) > (fee + ordTotal) ? Number(totalCost) - (fee + ordTotal) : rate);
  const discountVal = Math.max(0, Number(discount) || 0);
  const subtotalVal = subtotal !== null && subtotal !== undefined ? Number(subtotal) : Math.round((tCost + fee + ordTotal) * 10) / 10;
  const cost = totalCost !== null && totalCost !== undefined ? Number(totalCost) : Math.max(0, Math.round((subtotalVal - discountVal) * 10) / 10);
  const isReprint = Boolean(options.isReprint);
  const badgeText = isReprint ? 'إعادة طباعة (Reprint)' : 'تسجيل مغادرة (Check-Out)';

  // Build Breakdown Grid Items (2-Column Horizontal Flow)
  const breakdownList = Array.isArray(pricingBreakdown) ? pricingBreakdown : [];
  let breakdownGridHtml = '';
  if (breakdownList.length > 0) {
    breakdownGridHtml = breakdownList.map((item, index) => {
      const desc = pricingEngine.formatBreakdownRowDescription(item);
      const isFree = item.isFree || Number(item.cost) === 0;
      const priceFormatted = isFree ? '0.00 ج.م' : `${Number(item.cost).toFixed(2)} ج.م`;
      const isSingleOnly = breakdownList.length === 1;
      return `<div class="breakdown-item${isSingleOnly ? ' span-full' : ''}">
        <span class="hour-name">${desc}</span>
        <span class="hour-sep">=</span>
        <span class="hour-price">${priceFormatted}</span>
      </div>`;
    }).join('');
  } else {
    // Fallback single item if no granular breakdown exists (e.g. legacy ticket)
    breakdownGridHtml = `<div class="breakdown-item span-full">
      <span class="hour-name">حساب الوقت (${rate} ج/س)</span>
      <span class="hour-sep">=</span>
      <span class="hour-price">${tCost.toFixed(2)} ج.م</span>
    </div>`;
  }

  // Determine Duration Phrasing (actual vs billable)
  const durationText = durationStr || 'ساعة واحدة';
  const showBillableDiff = options.billableDurationStr && options.billableDurationStr !== durationText;

  // Read local JsBarcode script for 100% offline barcode rendering
  let jsBarcodeScript = '';
  try {
    const jsBarcodePath = path.join(__dirname, 'public', 'jsbarcode.min.js');
    if (fs.existsSync(jsBarcodePath)) {
      jsBarcodeScript = fs.readFileSync(jsBarcodePath, 'utf8');
    }
  } catch (e) {
    console.warn('[Barcode] Could not read local jsbarcode.min.js:', e.message);
  }

  const googleReviewQr = getGoogleReviewQrBase64();

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Receipt ${receiptNo}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 2.5mm 3.5mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      direction: rtl;
      text-align: center;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header h1 {
      font-size: 18px;
      font-weight: 900;
      letter-spacing: 1px;
      margin-bottom: 2px;
    }
    .header p {
      font-size: 9.5px;
      color: #333;
    }
    .divider {
      border-top: 1px dashed #000;
      margin: 5px 0;
    }
    .divider-double {
      border-top: 2px solid #000;
      margin: 6px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 2px 0;
      font-size: 11px;
      word-break: break-word;
    }
    .row .label {
      color: #333;
      font-weight: 600;
      text-align: right;
    }
    .row .val {
      font-weight: 800;
      color: #000;
      text-align: left;
      direction: ltr;
    }
    .badge-checkout {
      display: inline-block;
      padding: 1px 6px;
      border: 1px solid #000;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
      direction: rtl;
    }
    .breakdown-box {
      margin: 4px 0;
      padding: 3px 0 4px 0;
      border-top: 1px dashed #000;
      border-bottom: 1px dashed #000;
      text-align: right;
    }
    .breakdown-title {
      font-size: 10px;
      font-weight: 900;
      text-align: center;
      margin-bottom: 3px;
      color: #000;
      letter-spacing: 0.5px;
    }
    .breakdown-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 2px 4px;
      width: 100%;
      direction: rtl;
      box-sizing: border-box;
    }
    .breakdown-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 1.5px 3.5px;
      background: #fafafa;
      border: 0.5px solid #bbb;
      border-radius: 2px;
      font-size: 9px;
      line-height: 1.25;
      box-sizing: border-box;
      min-width: 0;
    }
    .breakdown-item.span-full {
      grid-column: span 2;
    }
    .hour-name {
      font-weight: 700;
      color: #111;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 8.5px;
    }
    .hour-sep {
      color: #333;
      font-weight: 700;
      margin: 0 1px;
      font-size: 8.5px;
      flex-shrink: 0;
    }
    .hour-price {
      font-weight: 900;
      color: #000;
      white-space: nowrap;
      direction: ltr;
      font-size: 8.5px;
      flex-shrink: 0;
    }
    .total-box {
      border: 1.5px dashed #000;
      background: #f7f7f7;
      padding: 6px 8px;
      margin: 6px 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 900;
    }
    .total-box .total-num {
      font-size: 14px;
      font-weight: 900;
      direction: ltr;
    }
    .barcode-box {
      margin: 8px 0 4px 0;
      text-align: center;
    }
    .barcode-box svg {
      max-width: 100%;
      height: 38px;
    }
    .review-box {
      margin: 6px 0 4px 0;
      padding: 5px 4px;
      border: 1px dashed #000;
      border-radius: 4px;
      text-align: center;
      background: #fafafa;
    }
    .review-stars {
      font-size: 11px;
      letter-spacing: 2px;
      line-height: 1;
      margin-bottom: 2px;
    }
    .review-heading {
      font-size: 11px;
      font-weight: 900;
      color: #000;
      margin-bottom: 2px;
    }
    .review-qr-img {
      width: 90px;
      height: 90px;
      display: block;
      margin: 3px auto;
      image-rendering: pixelated;
    }
    .review-sub {
      font-size: 9.5px;
      font-weight: 700;
      color: #111;
      margin-top: 2px;
    }
    .review-rate-badge {
      display: inline-block;
      font-size: 8.5px;
      font-weight: 900;
      padding: 1px 6px;
      border: 1px solid #000;
      border-radius: 3px;
      margin-top: 2px;
      letter-spacing: 0.5px;
      background: #fff;
    }
    .footer {
      font-size: 9.5px;
      color: #444;
      margin-top: 4px;
      line-height: 1.3;
    }
  </style>
</head>
<body>

  <div class="header">
    <h1>MIX POINT</h1>
    <p>Co-Working Space</p>
    <p>Branch: Main Reception Desk</p>
  </div>

  <div class="divider-double"></div>

  <div class="row">
    <span class="label">رقم الإيصال:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="label">التاريخ:</span>
    <span class="val">${todayStr}</span>
  </div>
  <div class="row">
    <span class="label">نوع العملية:</span>
    <span class="val"><span class="badge-checkout">${badgeText}</span></span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">اسم العميل:</span>
    <span class="val" style="direction: rtl; text-align: right;">${cust.name}</span>
  </div>
  <div class="row">
    <span class="label">كود العميل:</span>
    <span class="val">${cust.id}</span>
  </div>
  <div class="row">
    <span class="label">رقم الهاتف:</span>
    <span class="val">${cust.phone || '-'}</span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">وقت الدخول:</span>
    <span class="val">${checkInTimeStr || '10:00 AM'}</span>
  </div>
  <div class="row">
    <span class="label">وقت المغادرة:</span>
    <span class="val">${nowStr}</span>
  </div>

  ${showBillableDiff ? `
  <div class="row">
    <span class="label">مدة التواجد الفعلية:</span>
    <span class="val" style="direction: rtl;">${durationText}</span>
  </div>
  <div class="row" style="color: #444; font-size: 10px;">
    <span class="label">الوقت المحاسب عليه (حد أدنى):</span>
    <span class="val" style="direction: rtl;">${options.billableDurationStr}</span>
  </div>` : `
  <div class="row" style="font-weight: bold;">
    <span class="label">مدة التواجد:</span>
    <span class="val" style="direction: rtl;">${durationText}</span>
  </div>`}

  <!-- Dedicated Progressive Hourly Pricing Breakdown (Compact 2-Column Grid) -->
  <div class="breakdown-box">
    <div class="breakdown-title">تفاصيل حساب الساعات</div>
    <div class="breakdown-grid">
      ${breakdownGridHtml}
    </div>
  </div>

  <div class="row" style="font-weight: bold; padding-top: 2px;">
    <span class="label">إجمالي حساب الوقت:</span>
    <span class="val">EGP ${tCost.toFixed(2)}</span>
  </div>

  <div class="row">
    <span class="label">كارت الدخول (2GB):</span>
    <span class="val" style="color: #047857; direction: rtl;">مجاني (Free)</span>
  </div>
  ${extraCount > 0 ? `
  <div class="row">
    <span class="label">كروت إضافية (${extraCount} كارت 2GB × 5ج):</span>
    <span class="val">+ EGP ${fee.toFixed(2)}</span>
  </div>` : `
  <div class="row" style="color: #666; font-size: 10px;">
    <span class="label">كروت إضافية (2GB بـ 5ج):</span>
    <span class="val">0 كارت (0ج)</span>
  </div>`}
  ${ordTotal > 0 ? `
  <div class="row" style="border-top: 1px dotted #333; margin-top: 3px; padding-top: 2px;">
    <span class="label">طلبات ومشروبات إضافية:</span>
    <span class="val" style="color: #047857;">+ EGP ${ordTotal.toFixed(2)}</span>
  </div>
  ${ordersList.map(o => `
  <div class="row" style="font-size: 9.5px; color: #444; padding-right: 8px;">
    <span>• ${o.name}</span>
    <span>${Number(o.price).toFixed(2)} ج</span>
  </div>`).join('')}
  ` : ''}
  ${discountVal > 0 ? `
  <div class="row" style="border-top: 1px dashed #444; margin-top: 4px; padding-top: 3px; font-weight: bold;">
    <span class="label">المجموع الفرعي (Subtotal):</span>
    <span class="val">EGP ${subtotalVal.toFixed(2)}</span>
  </div>
  <div class="row" style="color: #dc2626; font-weight: bold;">
    <span class="label">خصم خاص (Discount):</span>
    <span class="val">- EGP ${discountVal.toFixed(2)}</span>
  </div>` : ''}

  <div class="total-box">
    <span>إجمالي الحساب المستحق:</span>
    <span class="total-num">EGP ${cost.toFixed(2)}</span>
  </div>

  ${options.paymentMethod ? `
  <div class="row" style="color: #047857; font-weight: bold; font-size: 10px;">
    <span class="label">طريقة السداد:</span>
    <span class="val" style="direction: rtl;">${options.paymentMethod === 'instapay' ? 'إنستا باي (InstaPay)' : (options.paymentMethod === 'cash' ? 'كاش (نقدي)' : options.paymentMethod)}${options.referenceNumber ? ` [مرجع: ${options.referenceNumber}]` : ''}</span>
  </div>` : ''}

  ${(options.paidAmount !== undefined && options.paidAmount !== null && Number(options.paidAmount) > 0) ? `
  <div class="row" style="color: #047857; font-weight: bold;">
    <span class="label">المبلغ المدفوع (Paid):</span>
    <span class="val">EGP ${Number(options.paidAmount).toFixed(2)}</span>
  </div>
  <div class="row" style="color: #b91c1c; font-weight: bold;">
    <span class="label">المبلغ المتبقي (Due):</span>
    <span class="val">EGP ${Math.max(0, cost - Number(options.paidAmount)).toFixed(2)}</span>
  </div>` : ''}

  <div class="row">
    <span class="label">الرصيد المتبقي بالحساب:</span>
    <span class="val">EGP ${cust.balance || 0}</span>
  </div>

  <div class="divider"></div>

  <div class="barcode-box">
    <svg id="barcodeSvg"></svg>
  </div>

  <!-- Google Review Section -->
  <div class="review-box">
    <div class="review-stars">⭐⭐⭐⭐⭐</div>
    <div class="review-heading">قيمنا على جوجل • Rate Us</div>
    ${googleReviewQr ? `<img class="review-qr-img" src="${googleReviewQr}" alt="Google Review QR" />` : ''}
    <div class="review-sub">امسح الكود لتقييم تجربتك</div>
    <div class="review-rate-badge">Google Reviews ★ 5.0</div>
  </div>

  <div class="divider-double"></div>

  <div class="footer">
    <p>شكراً لزيارتكم MIX POINT!</p>
    <p>نتمنى لكم يوماً سعيداً ومثمراً</p>
  </div>

  <script>
    ${jsBarcodeScript}

    window.addEventListener('load', () => {
      try {
        if (window.JsBarcode) {
          JsBarcode('#barcodeSvg', '${receiptNo}', {
            format: 'CODE128',
            width: 1.5,
            height: 38,
            displayValue: true,
            fontSize: 11,
            font: 'monospace',
            margin: 2
          });
        }
      } catch (e) {}
${options.noAutoPrint ? '' : `
      setTimeout(() => {
        window.print();
        setTimeout(() => {
          window.close();
        }, 1500);
      }, 250);`}
    });
  </script>
</body>
</html>`;
}

// ==========================================================================
// Compact Financial Safe & Accounting Reprint Receipt Generator (80mm / 72mm)
// Concise, monochrome, free of promotional / review / QR elements
// Used strictly for historical invoice reprinting in the Financial Ledger
// ==========================================================================
function generateFinancialReprintReceiptHtml(arg1, arg2 = {}, ...rest) {
  let inv = null;
  let cust = null;
  let sess = null;
  let breakdown = null;
  let orders = null;
  let options = {};
  let receiptNo = 'INV-0000';
  let dateStr = '';
  let timeStr = '';
  let checkInTime = null;
  let checkOutTime = null;
  let durationText = null;
  let timeCost = 0;
  let wifiFee = 0;
  let extraCards = 0;
  let ordersTotal = 0;
  let discount = 0;
  let totalAmount = 0;
  let paidAmount = 0;
  let isVoid = false;
  let remainingAmount = 0;

  // Support Positional Arguments (cust, checkInTimeStr, durationStr, hourlyRate, ...)
  if (typeof arg2 === 'string' || rest.length >= 2) {
    cust = arg1 || {};
    checkInTime = arg2 || null;
    durationText = rest[0] || null;
    const hourlyRate = Number(rest[1]) || 25;
    totalAmount = Number(rest[2]) || 0;
    timeCost = rest[3] !== null && rest[3] !== undefined ? Number(rest[3]) : totalAmount;
    const wifiCardsCount = Number(rest[4]) || 1;
    wifiFee = rest[5] !== null && rest[5] !== undefined ? Number(rest[5]) : 0;
    extraCards = rest[6] !== null && rest[6] !== undefined ? Number(rest[6]) : Math.max(0, wifiCardsCount - 1);
    orders = Array.isArray(rest[7]) ? rest[7] : [];
    ordersTotal = rest[8] !== null && rest[8] !== undefined ? Number(rest[8]) : orders.reduce((s, o) => s + (Number(o.price) || 0), 0);
    discount = Number(rest[9]) || 0;
    const subtotal = rest[10] !== null && rest[10] !== undefined ? Number(rest[10]) : (timeCost + wifiFee + ordersTotal);
    breakdown = Array.isArray(rest[11]) ? rest[11] : [];
    receiptNo = rest[12] || 'INV-0000';
    options = rest[13] || {};

    dateStr = options.dateStr || new Date().toLocaleDateString('ar-EG');
    timeStr = options.timeStr || new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    checkOutTime = timeStr;
    paidAmount = options.paidAmount !== undefined ? Number(options.paidAmount) : totalAmount;
    remainingAmount = options.outstandingAmount !== undefined ? Number(options.outstandingAmount) : Math.max(0, Math.round((totalAmount - paidAmount) * 100) / 100);
  } else {
    // Support Object Style: { invoice, customer, session, breakdown, orders } or (inv, options)
    options = arg2 || {};
    let invObj = arg1;

    if (invObj && invObj.invoice) {
      if (!cust) cust = invObj.customer;
      if (!sess) sess = invObj.session;
      if (!breakdown) breakdown = invObj.pricingBreakdown || invObj.breakdown;
      if (!orders) orders = invObj.orders;
      invObj = invObj.invoice;
    }

    if (typeof invObj === 'string') {
      invObj = dbEngine.getInvoiceById(invObj);
    }

    inv = invObj || {};

    if (!sess && inv.sessionId) {
      try { sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE id = ?").get(inv.sessionId); } catch (e) {}
    }
    if (!sess && inv.customerId) {
      try { sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE customerId = ? ORDER BY checkOutTimestamp DESC LIMIT 1").get(inv.customerId); } catch (e) {}
    }

    if (!cust && inv.customerId) {
      try { cust = dbEngine.getCustomerById(inv.customerId); } catch (e) {}
    }
    if (!cust) {
      cust = {
        id: inv.customerId || 'CUST--',
        name: inv.customerName || '',
        phone: inv.customerPhone || '-',
        balance: 0
      };
    }

    if (!breakdown && sess && sess.pricingBreakdownJson) {
      try { breakdown = JSON.parse(sess.pricingBreakdownJson); } catch (e) { breakdown = []; }
    }
    if (!breakdown) breakdown = [];

    if (!orders && sess && sess.ordersJson) {
      try { orders = JSON.parse(sess.ordersJson); } catch (e) { orders = []; }
    }
    if (!orders) orders = [];

    receiptNo = inv.invoiceNumber || inv.id || 'INV-0000';
    const createdAtDate = inv.createdAt ? new Date(inv.createdAt) : new Date();
    dateStr = options.dateStr || createdAtDate.toLocaleDateString('ar-EG');
    timeStr = options.timeStr || createdAtDate.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

    timeCost = inv.timeCost !== undefined ? Number(inv.timeCost) : (sess?.timeCost !== undefined ? Number(sess.timeCost) : 0);
    wifiFee = inv.wifiFee !== undefined ? Number(inv.wifiFee) : (sess?.wifiFee !== undefined ? Number(sess.wifiFee) : 0);
    const wifiCardsCount = sess?.wifiCardsCount !== undefined ? Number(sess.wifiCardsCount) : 1;
    extraCards = Math.max(0, wifiCardsCount - 1);
    ordersTotal = inv.ordersTotal !== undefined ? Number(inv.ordersTotal) : (sess?.ordersTotal !== undefined ? Number(sess.ordersTotal) : orders.reduce((s, o) => s + (Number(o.price) || 0), 0));
    const subtotal = inv.subtotal !== undefined ? Number(inv.subtotal) : (sess?.subtotal !== undefined ? Number(sess.subtotal) : (timeCost + wifiFee + ordersTotal));
    discount = inv.discount !== undefined ? Number(inv.discount) : (sess?.discount !== undefined ? Number(sess.discount) : 0);
    totalAmount = inv.billedAmount !== undefined ? Number(inv.billedAmount) : (inv.totalAmount !== undefined ? Number(inv.totalAmount) : Math.max(0, subtotal - discount));
    paidAmount = inv.paidAmount !== undefined ? Number(inv.paidAmount) : (options.paidAmount !== undefined ? Number(options.paidAmount) : 0);

    isVoid = inv.status === 'voided' || inv.status === 'void';
    remainingAmount = isVoid ? 0 : (inv.outstandingAmount !== undefined ? Number(inv.outstandingAmount) : (options.outstandingAmount !== undefined ? Number(options.outstandingAmount) : Math.max(0, Math.round((totalAmount - paidAmount) * 100) / 100)));

    checkInTime = sess && sess.checkInTimestamp ? new Date(sess.checkInTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : null;
    checkOutTime = sess && sess.checkOutTimestamp ? new Date(sess.checkOutTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : timeStr;
    durationText = (sess && sess.durationText) || inv.durationText || (inv.durationMinutes ? `${inv.durationMinutes} دقيقة` : null);
  }

  let statusBadgeText = '';
  if (isVoid) {
    statusBadgeText = 'ملغاة (VOIDED)';
  } else if (remainingAmount <= 0.001) {
    statusBadgeText = 'مدفوعة بالكامل (Paid)';
  } else if (paidAmount > 0) {
    statusBadgeText = 'مدفوعة جزئياً (Partial)';
  } else {
    statusBadgeText = 'غير مسددة (Unpaid)';
  }

  // Hourly Breakdown rows (if available)
  const breakdownList = Array.isArray(breakdown) ? breakdown : [];
  let breakdownRowsHtml = '';
  if (breakdownList.length > 0) {
    breakdownRowsHtml = breakdownList.map(item => {
      const desc = pricingEngine.formatBreakdownRowDescription ? pricingEngine.formatBreakdownRowDescription(item) : (item.description || `ساعة ${item.hourNumber || 1}`);
      const isFree = item.isFree || Number(item.cost) === 0;
      const priceFormatted = isFree ? '0.00 ج.م' : `${Number(item.cost).toFixed(2)} ج.م`;
      return `<div class="breakdown-item${breakdownList.length === 1 ? ' span-full' : ''}">
        <span class="hour-name">${desc}</span>
        <span class="hour-sep">=</span>
        <span class="hour-price">${priceFormatted}</span>
      </div>`;
    }).join('');
  }

  // Read local JsBarcode script for offline barcode rendering
  let jsBarcodeScript = '';
  try {
    const jsBarcodePath = path.join(__dirname, 'public', 'jsbarcode.min.js');
    if (fs.existsSync(jsBarcodePath)) {
      jsBarcodeScript = fs.readFileSync(jsBarcodePath, 'utf8');
    }
  } catch (e) {}

  const hasCustName = cust && cust.name && cust.name !== 'عميل سابق' && cust.name !== 'عميل غير مسجل' && cust.name.trim() !== '';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Reprint ${receiptNo}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 2mm 3mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: 10.5px;
      line-height: 1.3;
      direction: rtl;
      text-align: center;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header h1 {
      font-size: 16px;
      font-weight: 900;
      letter-spacing: 0.5px;
      margin-bottom: 1px;
    }
    .header p {
      font-size: 9px;
      color: #000;
    }
    .badge-reprint {
      display: inline-block;
      padding: 1.5px 6px;
      border: 1.5px solid #000;
      font-size: 9px;
      font-weight: 900;
      margin: 2px 0 2px 0;
      letter-spacing: 0.5px;
    }
    .divider {
      border-top: 1px dashed #000;
      margin: 3px 0;
    }
    .divider-double {
      border-top: 2px solid #000;
      margin: 4px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 1px 0;
      font-size: 10px;
      word-break: break-word;
    }
    .row .label {
      color: #000;
      font-weight: 600;
      text-align: right;
    }
    .row .val {
      font-weight: 800;
      color: #000;
      text-align: left;
      direction: ltr;
    }
    .row .val-rtl {
      font-weight: 800;
      color: #000;
      text-align: left;
      direction: rtl;
    }
    .status-tag {
      display: inline-block;
      padding: 0.5px 5px;
      border: 1px solid #000;
      font-size: 9px;
      font-weight: 800;
    }
    .breakdown-box {
      margin: 2px 0;
      padding: 2px 0;
      border-top: 1px dashed #000;
      border-bottom: 1px dashed #000;
      text-align: right;
    }
    .breakdown-title {
      font-size: 9px;
      font-weight: 800;
      text-align: center;
      margin-bottom: 2px;
    }
    .breakdown-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 1.5px 3px;
      width: 100%;
      direction: rtl;
      box-sizing: border-box;
    }
    .breakdown-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 1px 3px;
      background: #ffffff;
      border: 1px solid #000;
      font-size: 8px;
      line-height: 1.2;
      box-sizing: border-box;
      min-width: 0;
    }
    .breakdown-item.span-full {
      grid-column: span 2;
    }
    .hour-name {
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 8px;
    }
    .hour-sep {
      font-weight: 700;
      margin: 0 1px;
      font-size: 8px;
      flex-shrink: 0;
    }
    .hour-price {
      font-weight: 900;
      white-space: nowrap;
      direction: ltr;
      font-size: 8px;
      flex-shrink: 0;
    }
    .total-box {
      border: 2px solid #000;
      background: #ffffff;
      padding: 3px 5px;
      margin: 3px 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11.5px;
      font-weight: 900;
    }
    .total-box .total-num {
      font-size: 13px;
      font-weight: 900;
      direction: ltr;
    }
    .barcode-box {
      margin: 4px 0 2px 0;
      text-align: center;
    }
    .barcode-box svg {
      max-width: 100%;
      height: 26px;
    }
    .footer-note {
      font-size: 8px;
      font-weight: 700;
      margin-top: 2px;
      line-height: 1.2;
      color: #000;
    }
  </style>
</head>
<body>

  <div class="header">
    <h1>MIX POINT</h1>
    <p>Co-Working Space</p>
    <div class="badge-reprint">إعادة طباعة (Reprint) • نسخة الخزنة</div>
  </div>

  <div class="divider-double"></div>

  <div class="row">
    <span class="label">رقم الفاتورة:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="label">التاريخ والوقت:</span>
    <span class="val">${dateStr} ${timeStr}</span>
  </div>
  <div class="row">
    <span class="label">حالة الفاتورة:</span>
    <span class="val-rtl"><span class="status-tag">${statusBadgeText}</span></span>
  </div>

  ${hasCustName ? `
  <div class="divider"></div>
  <div class="row">
    <span class="label">اسم العميل:</span>
    <span class="val-rtl">${cust.name}</span>
  </div>` : ''}

  ${(checkInTime || durationText || breakdownRowsHtml || extraCards > 0 || ordersTotal > 0) ? `
  <div class="divider"></div>
  ${checkInTime ? `
  <div class="row">
    <span class="label">وقت الدخول:</span>
    <span class="val">${checkInTime}</span>
  </div>` : ''}
  ${checkOutTime ? `
  <div class="row">
    <span class="label">وقت الخروج:</span>
    <span class="val">${checkOutTime}</span>
  </div>` : ''}
  ${durationText ? `
  <div class="row" style="font-weight: 700;">
    <span class="label">مدة الجلسة:</span>
    <span class="val-rtl">${durationText}</span>
  </div>` : ''}

  ${breakdownRowsHtml ? `
  <div class="breakdown-box">
    <div class="breakdown-title">حساب الساعات</div>
    <div class="breakdown-grid">
      ${breakdownRowsHtml}
    </div>
  </div>` : ''}

  ${timeCost > 0 ? `
  <div class="row">
    <span class="label">حساب الوقت:</span>
    <span class="val">EGP ${timeCost.toFixed(2)}</span>
  </div>` : ''}

  ${extraCards > 0 ? `
  <div class="row">
    <span class="label">كروت واي فاي إضافية (${extraCards}):</span>
    <span class="val">+ EGP ${wifiFee.toFixed(2)}</span>
  </div>` : ''}

  ${ordersTotal > 0 ? `
  <div class="row">
    <span class="label">طلبات ومشروبات:</span>
    <span class="val">+ EGP ${ordersTotal.toFixed(2)}</span>
  </div>` : ''}
  ` : ''}

  ${discount > 0 ? `
  <div class="row" style="font-weight: 700;">
    <span class="label">الخصم المطبق:</span>
    <span class="val">- EGP ${discount.toFixed(2)}</span>
  </div>` : ''}

  <div class="total-box">
    <span>إجمالي المبلغ:</span>
    <span class="total-num">EGP ${totalAmount.toFixed(2)}</span>
  </div>

  <div class="row" style="font-weight: 700;">
    <span class="label">المبلغ المدفوع:</span>
    <span class="val">EGP ${paidAmount.toFixed(2)}</span>
  </div>
  <div class="row" style="font-weight: 700;">
    <span class="label">المبلغ المتبقي:</span>
    <span class="val">EGP ${remainingAmount.toFixed(2)}</span>
  </div>

  <div class="divider"></div>

  <div class="barcode-box">
    <svg id="barcodeSvg"></svg>
  </div>

  <div class="footer-note">
    نسخة أرشيف الخزنة والحسابات
  </div>

  <script>
    ${jsBarcodeScript}

    window.addEventListener('load', () => {
      try {
        if (window.JsBarcode) {
          JsBarcode('#barcodeSvg', '${receiptNo}', {
            format: 'CODE128',
            width: 1.3,
            height: 26,
            displayValue: true,
            fontSize: 9.5,
            font: 'monospace',
            margin: 1
          });
        }
      } catch (e) {}
${options.noAutoPrint ? '' : `
      setTimeout(() => {
        try { window.print(); } catch (e) {}
        setTimeout(() => {
          try { window.close(); } catch (e) {}
        }, 1500);
      }, 250);`}
    });
  </script>
</body>
</html>`;
}

// Serialized Printing Queue to prevent Chromium singleton profile lock collisions (Error code: 32)
let printQueuePromise = Promise.resolve();

function enqueuePrintJob(jobName, htmlContent, onCompleteMsg = '', options = {}) {
  // Master Safety Switch for Physical Thermal Printing:
  // Zero physical printing allowed if in test mode, simulation, or suppressed via env/options
  const isPhysicalPrintDisabled = 
    process.env.NODE_ENV === 'test' ||
    process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT === 'true' ||
    global.MIXPOINT_DISABLE_PHYSICAL_PRINT === true ||
    options.simulate === true ||
    options.isTest === true ||
    (!options.isPhysicalAllowed && typeof jobName === 'string' && (jobName.includes('test') || jobName.includes('simulat')));

  if (isPhysicalPrintDisabled) {
    console.log(`[Thermal Print Simulated] 🛡️ Physical printing BLOCKED for "${jobName}" (Test / Simulation Mode Active - Zero Paper Wasted)`);
    return Promise.resolve({ success: true, simulated: true });
  }

  // Ensure HTML Content contains the auto-print & auto-close trigger script for silent Edge printing
  let printableHtml = String(htmlContent || '');
  if (!printableHtml.includes('window.print()')) {
    const autoPrintScript = `
  <script>
    window.addEventListener('load', () => {
      setTimeout(() => {
        try { window.print(); } catch (e) {}
        setTimeout(() => {
          try { window.close(); } catch (e) {}
        }, 1500);
      }, 350);
    });
  </script>`;
    if (printableHtml.includes('</body>')) {
      printableHtml = printableHtml.replace('</body>', `${autoPrintScript}\n</body>`);
    } else {
      printableHtml += autoPrintScript;
    }
  }

  printQueuePromise = printQueuePromise.then(() => {
    return new Promise((resolve) => {
      let isDone = false;
      let tempHtmlPath = '';
      let jobUserDataDir = '';

      const finalize = () => {
        if (isDone) return;
        isDone = true;
        clearTimeout(safetyTimer);

        // Clean up temp HTML file
        try {
          if (tempHtmlPath && fs.existsSync(tempHtmlPath)) fs.unlinkSync(tempHtmlPath);
        } catch (e) { }

        // Clean up temp profile folder after a short delay
        setTimeout(() => {
          try {
            if (jobUserDataDir && fs.existsSync(jobUserDataDir)) {
              fs.rmSync(jobUserDataDir, { recursive: true, force: true });
            }
          } catch (e) { }
          resolve();
        }, 1200);
      };

      // Safety timeout: Never let a single print job freeze the queue for more than 12 seconds
      const safetyTimer = setTimeout(() => {
        console.warn(`[Thermal Print Queue Timeout] Job "${jobName}" took over 12s. Forcing queue progression.`);
        finalize();
      }, 12000);

      try {
        const jobId = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        tempHtmlPath = path.join(os.tmpdir(), `mixpoint_${jobName}_${jobId}.html`);
        fs.writeFileSync(tempHtmlPath, printableHtml, 'utf8');

        // Find Edge executable
        const edgePaths = [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
        ];
        let edgePath = edgePaths.find(p => fs.existsSync(p)) || 'msedge.exe';

        // Isolated temporary user profile directory per job to prevent singleton lock violations
        jobUserDataDir = path.join(os.tmpdir(), `EdgeSilentPOS_${jobId}`);

        const printCmd = `"${edgePath}" --kiosk-printing --user-data-dir="${jobUserDataDir}" --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --window-position=-2000,-2000 --window-size=10,10 "${tempHtmlPath}"`;

        exec(printCmd, { timeout: 10000, windowsHide: true }, (err) => {
          if (err) {
            console.error(`[Thermal Print Error - ${jobName}]:`, err.message);
          } else if (onCompleteMsg) {
            console.log(onCompleteMsg);
          }
          finalize();
        });
      } catch (err) {
        console.error(`[Thermal Print Queue Error - ${jobName}]:`, err.message);
        finalize();
      }
    });
  }).catch((err) => {
    console.error('[Thermal Print Queue Fatal Error]:', err);
  });
}

// Direct Silent Modern Thermal Printing via Edge Kiosk Mode
function printThermalReceiptDirect(cust, checkInTimeStr, durationStr, hourlyRate = 25, totalCost = 25, timeCost = null, wifiCardsCount = 1, wifiFee = null, extraCards = null, orders = [], ordersTotal = null, discount = 0, subtotal = null, pricingBreakdown = [], invoiceNumber = null, options = {}) {
  // Never trigger physical thermal printing for test customers, test environment, or simulation
  const isTest = !cust || cust.isTest || options.isTest || options.simulate ||
    process.env.NODE_ENV === 'test' ||
    process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT === 'true' ||
    global.MIXPOINT_DISABLE_PHYSICAL_PRINT === true ||
    (cust.name && (cust.name.includes('اختبار') || cust.name.includes('تجريب') || cust.name.toLowerCase().includes('test')));

  if (isTest && !options.isPhysicalAllowed) {
    console.log(`[Modern Thermal Print] 🚫 Skipped physical thermal print for test customer/mode: ${cust ? cust.name : 'Unknown'}`);
    return;
  }

  const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;
  const totalCards = Math.max(1, Number(wifiCardsCount) || 1);
  const extraCount = extraCards !== null && extraCards !== undefined ? Number(extraCards) : Math.max(0, totalCards - 1);
  const fee = wifiFee !== null && wifiFee !== undefined ? Number(wifiFee) : (extraCount * 5);
  const ordersList = Array.isArray(orders) ? orders : (cust && Array.isArray(cust.orders) ? cust.orders : []);
  const ordTotal = ordersTotal !== null && ordersTotal !== undefined ? Number(ordersTotal) : ordersList.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
  const tCost = timeCost !== null && timeCost !== undefined ? Number(timeCost) : (Number(totalCost) > (fee + ordTotal) ? Number(totalCost) - (fee + ordTotal) : rate);
  const discountVal = Math.max(0, Number(discount) || 0);
  const subtotalVal = subtotal !== null && subtotal !== undefined ? Number(subtotal) : Math.round((tCost + fee + ordTotal) * 10) / 10;
  const cost = totalCost !== null && totalCost !== undefined && Number(totalCost) >= 0 ? Number(totalCost) : Math.max(0, Math.round((subtotalVal - discountVal) * 10) / 10);

  try {
    const htmlContent = generateModernReceiptHtml(cust, checkInTimeStr, durationStr, rate, cost, tCost, totalCards, fee, extraCount, ordersList, ordTotal, discountVal, subtotalVal, pricingBreakdown, invoiceNumber, options);
    const successMsg = `[Modern Thermal Print] ✅ Printed successfully for ${cust.name} (Ticket: ${invoiceNumber || 'REC'}, Time: ${tCost.toFixed(2)} EGP, Entry Card 2GB: Free, Extra WiFi (${extraCount}): ${fee.toFixed(2)} EGP, Total: ${cost.toFixed(2)} EGP)`;
    enqueuePrintJob('checkout_receipt', htmlContent, successMsg, options);
  } catch (err) {
    console.error('[Modern Thermal Print Error]:', err.message);
  }
}

// Helper to generate self-contained modern HTML Check-In receipt with WiFi code
function generateCheckInReceiptHtml(cust, checkInTimeStr, hourlyRate = 25, wifiCode = null, options = {}) {
  const receiptNo = 'IN-' + Math.floor(1000 + Math.random() * 9000);
  const todayStr = new Date().toLocaleDateString('ar-EG');
  const nowStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;

  let jsBarcodeScript = '';
  try {
    const jsBarcodePath = path.join(__dirname, 'public', 'jsbarcode.min.js');
    if (fs.existsSync(jsBarcodePath)) {
      jsBarcodeScript = fs.readFileSync(jsBarcodePath, 'utf8');
    }
  } catch (e) {
    console.warn('[Barcode] Could not read local jsbarcode.min.js:', e.message);
  }

  const wifiDisplay = wifiCode || 'لا يوجد كود متاح';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Check-In Receipt ${receiptNo}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 3mm 4mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      direction: rtl;
      text-align: center;
    }
    .header h1 {
      font-size: 18px;
      font-weight: 900;
      letter-spacing: 1px;
      margin-bottom: 2px;
    }
    .header p {
      font-size: 9.5px;
      color: #333;
    }
    .divider {
      border-top: 1px dashed #000;
      margin: 5px 0;
    }
    .divider-double {
      border-top: 2px solid #000;
      margin: 6px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 2px 0;
      font-size: 11px;
    }
    .row .label {
      color: #333;
      font-weight: 600;
    }
    .row .val {
      font-weight: 800;
      color: #000;
    }
    .badge-checkin {
      display: inline-block;
      padding: 2px 8px;
      border: 1.5px solid #000;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 900;
      background: #f0f0f0;
    }
    .wifi-box {
      border: 1.5px dashed #000;
      background: #f8f8f8;
      padding: 7px 6px;
      margin: 6px 0;
      text-align: center;
      border-radius: 4px;
    }
    .wifi-header {
      font-size: 10.5px;
      font-weight: 900;
      margin-bottom: 3px;
      color: #000;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .wifi-code {
      font-size: 16px;
      font-weight: 900;
      letter-spacing: 2px;
      font-family: Consolas, 'Courier New', monospace;
      color: #000;
      direction: ltr;
      display: block;
      margin-top: 2px;
      background: #fff;
      border: 1px solid #ccc;
      padding: 4px 6px;
      border-radius: 3px;
    }
    .barcode-box {
      margin: 8px 0 4px 0;
      text-align: center;
    }
    .barcode-box svg {
      max-width: 100%;
      height: 38px;
    }
    .footer {
      font-size: 9.5px;
      color: #444;
      margin-top: 4px;
      line-height: 1.3;
    }
  </style>
</head>
<body>

  <div class="header">
    <h1>MIX POINT</h1>
    <p>Co-Working Space</p>
    <p>Branch: Main Reception Desk</p>
  </div>

  <div class="divider-double"></div>

  <div class="row">
    <span class="label">رقم الإيصال:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="label">التاريخ:</span>
    <span class="val">${todayStr}</span>
  </div>
  <div class="row">
    <span class="label">نوع العملية:</span>
    <span class="val"><span class="badge-checkin">تسجيل دخول (Check-In)</span></span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">اسم العميل:</span>
    <span class="val">${cust.name}</span>
  </div>
  <div class="row">
    <span class="label">كود العميل:</span>
    <span class="val">${cust.id}</span>
  </div>
  <div class="row">
    <span class="label">رقم الهاتف:</span>
    <span class="val">${cust.phone || '-'}</span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">وقت الدخول:</span>
    <span class="val">${checkInTimeStr || nowStr}</span>
  </div>
  <div class="row">
    <span class="label">سعر الساعة:</span>
    <span class="val">EGP ${rate} / ساعة</span>
  </div>

  <div class="wifi-box">
    <div class="wifi-header">📶 كود شبكة الواي فاي المجاني (2GB Free Wi-Fi)</div>
    <span class="wifi-code">${wifiDisplay}</span>
    <div style="font-size: 9.5px; color: #555; margin-top: 3px;">هدية تسجيل الدخول: باقة نت 2 جيجا مجاناً</div>
  </div>

  <div class="row">
    <span class="label">الرصيد المتبقي بالحساب:</span>
    <span class="val">EGP ${cust.balance || 0}</span>
  </div>

  <div class="divider"></div>

  <div class="barcode-box">
    <svg id="barcodeSvg"></svg>
  </div>

  <div class="divider-double"></div>

  <div class="footer">
    <p>أهلاً بك في MIX POINT!</p>
    <p>نتمنى لك وقتاً ممتعاً ومثمراً 🚀</p>
  </div>

  <script>
    ${jsBarcodeScript}

    window.addEventListener('load', () => {
      try {
        if (window.JsBarcode) {
          JsBarcode('#barcodeSvg', '${cust.id || receiptNo}', {
            format: 'CODE128',
            width: 1.5,
            height: 38,
            displayValue: true,
            fontSize: 11,
            font: 'monospace',
            margin: 2
          });
        }
      } catch (e) {}
${options.noAutoPrint ? '' : `
      setTimeout(() => {
        window.print();
        setTimeout(() => {
          window.close();
        }, 1500);
      }, 250);`}
    });
  </script>
</body>
</html>`;
}

// Direct Silent Modern Thermal Printing for Check-In
function printCheckInThermalReceiptDirect(cust, checkInTimeStr, hourlyRate = 25, wifiCode = null, options = {}) {
  // Never trigger physical check-in thermal printing for test customers, test environment, or simulation
  const isTest = !cust || cust.isTest || options.isTest || options.simulate ||
    process.env.NODE_ENV === 'test' ||
    process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT === 'true' ||
    global.MIXPOINT_DISABLE_PHYSICAL_PRINT === true ||
    (cust.name && (cust.name.includes('اختبار') || cust.name.includes('تجريب') || cust.name.toLowerCase().includes('test')));

  if (isTest) {
    console.log(`[Check-In Thermal Print] 🚫 Skipped check-in thermal print for test customer/mode: ${cust ? cust.name : 'Unknown'}`);
    return;
  }

  const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;

  try {
    const htmlContent = generateCheckInReceiptHtml(cust, checkInTimeStr, rate, wifiCode);
    const successMsg = `[Check-In Thermal Print] ✅ Printed Check-In receipt successfully for ${cust.name} (WiFi: ${wifiCode || 'None'})`;
    enqueuePrintJob('checkin_receipt', htmlContent, successMsg, options);
  } catch (err) {
    console.error('[Check-In Thermal Print Error]:', err.message);
  }
}

// Wi-Fi Codes Management Endpoints
app.get('/api/wifi/codes', (req, res) => {
  const codes = getWifiCodes();
  const available = codes.filter(c => (typeof c === 'string') || !c.used).length;
  const used = codes.filter(c => typeof c === 'object' && c.used).length;
  res.json({ total: codes.length, available, used, codes });
});

app.post('/api/wifi/codes', (req, res) => {
  const { codes: newCodes } = req.body;
  if (!newCodes || !Array.isArray(newCodes)) {
    return res.status(400).json({ success: false, message: 'مطلوب مصفوفة من الأكواد codes' });
  }
  const existing = getWifiCodes();
  newCodes.forEach(codeItem => {
    if (typeof codeItem === 'string' && codeItem.trim()) {
      existing.push({
        code: codeItem.trim(),
        used: false,
        usedBy: null,
        usedAt: null
      });
    } else if (codeItem && codeItem.code) {
      existing.push({
        code: codeItem.code,
        used: !!codeItem.used,
        usedBy: codeItem.usedBy || null,
        usedAt: codeItem.usedAt || null
      });
    }
  });
  saveWifiCodes(existing);
  res.json({ success: true, message: `تمت إضافة ${newCodes.length} كود بنجاح`, total: existing.length });
});

// Helper to generate HTML receipt for Wi-Fi voucher (for Guest OR Registered Customer)
function generateWifiVoucherReceiptHtml(wifiCode, note = '', customer = null, options = {}) {
  const receiptNo = 'WIFI-' + Math.floor(1000 + Math.random() * 9000);
  const todayStr = new Date().toLocaleDateString('ar-EG');
  const nowStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

  const isCustomer = !!customer;
  const badgeText = isCustomer ? 'كود إنترنت لعميل (Customer Wi-Fi)' : 'كود إنترنت لضيف (Guest Wi-Fi)';

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Wi-Fi Voucher ${receiptNo}</title>
  <style>
    @page { size: 80mm auto; margin: 0mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 3mm 4mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      direction: rtl;
      text-align: center;
    }
    .header h1 { font-size: 18px; font-weight: 900; letter-spacing: 1px; margin-bottom: 2px; }
    .header p { font-size: 9.5px; color: #333; }
    .divider { border-top: 1px dashed #000; margin: 5px 0; }
    .divider-double { border-top: 2px solid #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 2px 0; font-size: 11px; }
    .row .label { color: #333; font-weight: 600; }
    .row .val { font-weight: 800; color: #000; }
    .badge-voucher {
      display: inline-block;
      padding: 2px 8px;
      border: 1.5px solid #000;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 900;
      background: #f0f0f0;
    }
    .wifi-box {
      border: 2px dashed #000;
      background: #f8f8f8;
      padding: 9px 6px;
      margin: 8px 0;
      text-align: center;
      border-radius: 4px;
    }
    .wifi-header { font-size: 11px; font-weight: 900; margin-bottom: 3px; color: #000; }
    .wifi-code {
      font-size: 20px;
      font-weight: 900;
      letter-spacing: 3px;
      font-family: Consolas, 'Courier New', monospace;
      color: #000;
      direction: ltr;
      display: block;
      margin: 3px 0;
      background: #fff;
      border: 1.5px solid #000;
      padding: 5px 8px;
      border-radius: 4px;
    }
    .wifi-sub { font-size: 9px; color: #555; }
    .footer { font-size: 9.5px; color: #444; margin-top: 6px; line-height: 1.3; }
  </style>
</head>
<body>
  <div class="header">
    <h1>MIX POINT</h1>
    <p>Co-Working Space</p>
    <p>Branch: Main Reception Desk</p>
  </div>
  <div class="divider-double"></div>
  <div class="row">
    <span class="label">رقم الإيصال:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="label">التاريخ والوقت:</span>
    <span class="val">${todayStr} - ${nowStr}</span>
  </div>
  <div class="row">
    <span class="label">نوع العملية:</span>
    <span class="val"><span class="badge-voucher">${badgeText}</span></span>
  </div>
  <div class="divider"></div>
  ${isCustomer ? `
  <div class="row">
    <span class="label">اسم العميل:</span>
    <span class="val">${customer.name}</span>
  </div>
  <div class="row">
    <span class="label">كود العميل:</span>
    <span class="val">${customer.id}</span>
  </div>
  <div class="row">
    <span class="label">رقم الهاتف:</span>
    <span class="val">${customer.phone || '-'}</span>
  </div>
  ${note ? `
  <div class="row">
    <span class="label">البيان / ملاحظة:</span>
    <span class="val">${note}</span>
  </div>` : ''}
  ` : `
  <div class="row">
    <span class="label">جهة الصرف / البيان:</span>
    <span class="val">${note || 'جست خارجي'}</span>
  </div>
  `}
  <div class="wifi-box">
    <div class="wifi-header">📶 كود شبكة الواي فاي (سعة 2GB)</div>
    <span class="wifi-code">${wifiCode || 'لا يوجد كود'}</span>
    <span class="wifi-sub">باقة إنترنت سعة 2 جيجا بايت (2GB) • رسوم الكارت: 5 جنيه</span>
  </div>
  <div class="divider-double"></div>
  <div class="footer">
    <p>أهلاً بكم في MIX POINT!</p>
    <p>نتمنى لكم تجربة رائعة وموفقة 🚀</p>
  </div>
  <script>
    window.addEventListener('load', () => {
${options.noAutoPrint ? '' : `      setTimeout(() => {
        window.print();
        setTimeout(() => { window.close(); }, 1500);
      }, 250);`}
    });
  </script>
</body>
</html>`;
}

// Direct Silent Modern Thermal Printing for Wi-Fi Voucher (Guest or Customer)
function printWifiVoucherReceiptDirect(wifiCode, note = 'جست خارجي', customer = null, options = {}) {
  // Never trigger physical thermal printing for test customers, test notes, or simulation
  const isTest = options.isTest || options.simulate ||
    process.env.NODE_ENV === 'test' ||
    process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT === 'true' ||
    global.MIXPOINT_DISABLE_PHYSICAL_PRINT === true ||
    (note && (note.includes('اختبار') || note.includes('تجريب') || note.toLowerCase().includes('test'))) ||
    (customer && (customer.isTest || (customer.name && (customer.name.includes('اختبار') || customer.name.includes('تجريب') || customer.name.toLowerCase().includes('test')))));

  if (isTest) {
    console.log(`[WiFi Voucher Print] 🚫 Skipped wifi voucher thermal print for test mode: ${customer ? customer.name : note}`);
    return;
  }

  try {
    const htmlContent = generateWifiVoucherReceiptHtml(wifiCode, note, customer);
    const targetDesc = customer ? `${customer.name} (${customer.id})` : note;
    const successMsg = `[WiFi Voucher Print] ✅ Printed voucher for "${targetDesc}" (Code: ${wifiCode})`;
    enqueuePrintJob('wifi_voucher', htmlContent, successMsg, options);
  } catch (err) {
    console.error('[WiFi Voucher Print Error]:', err.message);
  }
}

// Endpoint to issue a manual / guest / customer Wi-Fi code
app.post('/api/wifi/issue-guest', (req, res) => {
  const { note, customerId, printReceipt = true } = req.body;
  const customers = getCustomers();
  let targetCust = null;
  if (customerId) {
    targetCust = customers.find(c => c.id === customerId);
  }

  const defaultNote = targetCust ? `عميل: ${targetCust.name}` : 'جست خارجي';
  const labelNote = (note && String(note).trim()) || defaultNote;

  const wifiCode = claimNextWifiCode(targetCust, labelNote);
  if (!wifiCode) {
    return res.status(400).json({
      success: false,
      message: 'عفواً، لا توجد أكواد واي فاي متاحة في النظام حالياً! يرجى إضافة أكواد جديدة.'
    });
  }

  // Update customer record if targetCust
  if (targetCust) {
    targetCust.lastWifiCode = wifiCode;
    targetCust.wifiCardsCount = (Number(targetCust.wifiCardsCount) || (targetCust.inSpace ? 1 : 0)) + 1;
    saveCustomers(customers);
    broadcastCustomerUpdate(targetCust, { action: 'wifi-issued', wifiCode });
  }

  if (printReceipt !== false) {
    printWifiVoucherReceiptDirect(wifiCode, labelNote, targetCust);
  }

  return res.json({
    success: true,
    message: `تم إصدار كود الواي فاي بنجاح: ${wifiCode}${targetCust ? ` (كارت إضافي 2GB بـ 5ج لحساب العميل، إجمالي الكروت: ${targetCust.wifiCardsCount})` : ''}`,
    code: wifiCode,
    note: labelNote,
    customer: targetCust ? { id: targetCust.id, name: targetCust.name, phone: targetCust.phone, wifiCardsCount: targetCust.wifiCardsCount } : null,
    printed: printReceipt !== false
  });
});

// Endpoint to reprint a guest/customer wifi voucher
app.post('/api/wifi/reprint', (req, res) => {
  const { code, note = 'جست خارجي', customerId } = req.body;
  if (!code) {
    return res.status(400).json({ success: false, message: 'الكود مطلوب' });
  }
  let targetCust = null;
  if (customerId) {
    const customers = getCustomers();
    targetCust = customers.find(c => c.id === customerId);
  }
  printWifiVoucherReceiptDirect(code, note, targetCust);
  return res.json({ success: true, message: 'تم إرسال أمر الطباعة للطابعة' });
});

// 1. Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'MIX POINT Reception POS Server is running',
    timestamp: new Date().toISOString()
  });
});

// 2. Get all customers endpoint
app.get('/api/customers', (req, res) => {
  const customers = getCustomers();
  res.json(customers);
});

// Helper to normalize phone numbers for duplicate checking
function normalizePhoneNumber(phone) {
  if (!phone) return '';
  let cleaned = String(phone).replace(/\D/g, ''); // keep only digits
  if (cleaned.startsWith('20') && cleaned.length > 10) {
    cleaned = cleaned.substring(2);
  }
  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }
  return cleaned;
}

// Concurrency mutex to guarantee sequential customer creation and prevent duplicate ID allocation
let customerCreationMutex = Promise.resolve();
function withCustomerCreationLock(fn) {
  const result = customerCreationMutex.then(fn, fn);
  customerCreationMutex = result.catch(() => { });
  return result;
}

// 2.5. Add New Customer Endpoint (مع توليد وحفظ صورة الباركود وإرسالها عبر الواتساب تلقائياً)
app.post('/api/customers', async (req, res) => {
  return withCustomerCreationLock(async () => {
    const { name, phone, email, balance } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ success: false, message: 'الاسم ورقم الهاتف مطلوبين' });
    }

    const customers = getCustomers();

    // Prevent duplicate phone numbers
    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();
    const normPhone = normalizePhoneNumber(trimmedPhone);

    if (normPhone) {
      const existing = customers.find(c => normalizePhoneNumber(c.phone) === normPhone);
      if (existing) {
        return res.status(400).json({
          success: false,
          message: `رقم الهاتف (${trimmedPhone}) مسجل بالفعل للعميل "${existing.name}" (${existing.id})! لا يمكن تسجيل نفس رقم الهاتف مرتين.`
        });
      }
    }

    // Allocate lowest available sequential ID (gap-filling reuse)
    const newId = dbEngine.getNextAvailableCustomerId(customers);
    const newQrCode = `MIXPOINT:${newId}`;

    // Generate & Save Barcode PNG
    const barcodeRes = await generateAndSaveBarcode(newId, newQrCode);

    const isTest = Boolean(req.body.isTest || (trimmedName && (trimmedName.includes('اختبار') || trimmedName.toLowerCase().includes('test'))));
    const newUuid = `UID-${newId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const newCustomer = {
      id: newId,
      uuid: newUuid,
      name: trimmedName,
      phone: trimmedPhone,
      email: (email || '').trim(),
      status: 'active',
      balance: Number(balance) || 0,
      qrCode: newQrCode,
      barcodeImage: barcodeRes.success ? barcodeRes.urlPath : null,
      inSpace: false,
      checkInTime: null,
      checkInTimestamp: null,
      hourlyRate: dbEngine.getGlobalHourlyRate(),
      isTest
    };

    customers.push(newCustomer);

    if (saveCustomers(customers)) {
      dbEngine.saveCustomer(newCustomer, true, req.body.operator || 'unidentified-operator');
      // Broadcast new customer to all SSE clients safely
      broadcastSse({ type: 'customer-added', data: newCustomer });

      console.log(`[POS] ✅ New Customer Added: ${newCustomer.name} (${newCustomer.id}) | Barcode: ${newCustomer.qrCode}${isTest ? ' [TEST]' : ''}`);
      if (barcodeRes.success) {
        console.log(`[POS] 🖼️ Barcode Image Saved: ${barcodeRes.filePath}`);
      }

      // Send Welcome Message + Barcode Image via WhatsApp (asynchronous background dispatch - skipped for test customers)
      let whatsappResult = { success: false, message: isTest ? 'تم تخطي الواتساب للعملاء التجريبيين' : 'لم يتم إرسال الواتساب' };
      if (!isTest && barcodeRes.success && barcodeRes.base64) {
        whatsappResult = await sendCustomerWelcomeWhatsApp(newCustomer, barcodeRes.base64);
      }

      return res.json({
        success: true,
        message: whatsappResult.success
          ? `تم إضافة العميل ${newCustomer.name} وإرسال الباركود عبر واتساب بنجاح! 📲`
          : `تم إضافة العميل ${newCustomer.name} بنجاح! (${whatsappResult.message})`,
        data: newCustomer,
        whatsapp: whatsappResult
      });
    }

    return res.status(500).json({ success: false, message: 'فشل في حفظ البيانات' });
  });
});

// 2.52. Update / Edit Customer Endpoint
app.put('/api/customers/:id', (req, res) => {
  handleCustomerUpdate(req, res);
});
app.post('/api/customers/:id/update', (req, res) => {
  handleCustomerUpdate(req, res);
});

function handleCustomerUpdate(req, res) {
  const { id } = req.params;
  const { name, phone, email, balance, hourlyRate } = req.body;
  const customers = getCustomers();
  const index = customers.findIndex(c => c.id === id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: 'العميل غير مسجل بالنظام' });
  }

  if (!name || !phone) {
    return res.status(400).json({ success: false, message: 'الاسم ورقم الهاتف مطلوبين' });
  }

  const trimmedName = name.trim();
  const trimmedPhone = phone.trim();
  const normPhone = normalizePhoneNumber(trimmedPhone);

  if (normPhone) {
    const existing = customers.find(c => c.id !== id && normalizePhoneNumber(c.phone) === normPhone);
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `رقم الهاتف (${trimmedPhone}) مسجل بالفعل لعميل آخر: "${existing.name}" (${existing.id})! لا يمكن تكرار رقم الهاتف.`
      });
    }
  }

  customers[index].name = trimmedName;
  customers[index].phone = trimmedPhone;
  if (email !== undefined) customers[index].email = email.trim();
  if (balance !== undefined && balance !== '') customers[index].balance = Number(balance) || 0;
  if (hourlyRate !== undefined && hourlyRate !== '') customers[index].hourlyRate = Number(hourlyRate) || 25;

  if (saveCustomers(customers)) {
    dbEngine.saveCustomer(customers[index], false, req.body.operator || 'unidentified-operator');

    // Broadcast update via SSE to all active clients safely
    broadcastCustomerUpdate(customers[index], { action: 'customer-updated' });

    console.log(`[POS] ✏️ Customer Updated: ${customers[index].name} (${customers[index].id}) | Phone: ${customers[index].phone}`);
    return res.json({
      success: true,
      message: `تم تحديث بيانات العميل ${customers[index].name} بنجاح!`,
      data: customers[index]
    });
  } else {
    return res.status(500).json({ success: false, message: 'فشل في حفظ التعديلات' });
  }
}

// 2.55. Manual WhatsApp Barcode Resend Endpoint for Any Customer
app.post('/api/customers/:id/send-whatsapp', async (req, res) => {
  const { id } = req.params;
  const customers = getCustomers();
  const cust = customers.find(c => c.id === id);

  if (!cust) {
    return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  }

  if (!cust.phone) {
    return res.status(400).json({ success: false, message: 'لا يوجد رقم هاتف مسجل لهذا العميل' });
  }

  // Ensure barcode image exists or re-generate
  const barcodeRes = await generateAndSaveBarcode(cust.id, cust.qrCode || `MIXPOINT:${cust.id}`);
  if (!barcodeRes.success || !barcodeRes.base64) {
    return res.status(500).json({ success: false, message: 'فشل في توليد صورة الباركود' });
  }

  // Update customer barcodeImage if not set
  if (!cust.barcodeImage) {
    cust.barcodeImage = barcodeRes.urlPath;
    saveCustomers(customers);
  }

  const result = await sendCustomerWelcomeWhatsApp(cust, barcodeRes.base64);
  if (result.success) {
    return res.json({
      success: true,
      message: `تم إرسال كود العميل والباركود إلى واتساب (${cust.phone}) بنجاح! 📲`,
      whatsapp: result
    });
  } else {
    return res.status(502).json({
      success: false,
      message: `فشل في إرسال الواتساب: ${result.message}`,
      whatsapp: result
    });
  }
});

// 2.56. WhatsApp Service Status Proxy
app.get('/api/whatsapp/status', async (req, res) => {
  try {
    const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL || 'http://localhost:4000/api/status';
    const response = await fetch(WHATSAPP_API_URL);
    const data = await response.json();
    return res.json(data);
  } catch (err) {
    return res.json({ status: 'disconnected', message: 'WhatsApp service is offline' });
  }
});

// 2.6. Permanent Delete Customer Endpoint (with ID reuse & active session protection)
app.delete('/api/customers/:id', (req, res) => {
  const { id } = req.params;
  const operator = req.body?.operator || 'receptionist';
  const customers = getCustomers();
  const customer = customers.find(c => c.id === id);

  if (!customer) {
    return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  }

  // 1. Prevent accidental deletion of a customer who is still inside the space
  if (customer.inSpace) {
    return res.status(400).json({
      success: false,
      code: 'ACTIVE_SESSION',
      message: `لا يمكن حذف العميل "${customer.name}" لأنه متواجد حالياً داخل المكان (جلسة نشطة). يرجى تسجيل المغادرة (Check-Out) أولاً قبل حذف الحساب.`
    });
  }

  // Check DB active session as well
  const activeDbSession = dbEngine.getActiveSession ? dbEngine.getActiveSession(id) : null;
  if (activeDbSession) {
    return res.status(400).json({
      success: false,
      code: 'ACTIVE_SESSION',
      message: `يوجد جلسة نشطة مسجلة للعميل "${customer.name}" في قاعدة البيانات. يرجى إنهاء الجلسة أولاً قبل الحذف.`
    });
  }

  // Delegate deletion to dbEngine which handles database removal & historical record decoupling
  const deleteResult = dbEngine.deleteCustomer(id, operator);
  if (!deleteResult || !deleteResult.success) {
    return res.status(400).json({
      success: false,
      code: deleteResult?.code || 'DELETE_FAILED',
      message: deleteResult?.message || 'فشل في حذف العميل'
    });
  }

  // Remove from JSON store atomically
  const updatedCustomers = customers.filter(c => c.id !== id);
  saveCustomers(updatedCustomers);

  // Broadcast deletion to all connected SSE clients safely
  broadcastSse({
    type: 'customer-deleted',
    action: 'customer-deleted',
    data: { id: customer.id, name: customer.name }
  });

  console.log(`[POS] 🗑️ Customer Permanently Deleted: ${customer.name} (${customer.id}) - ID is now available for reuse`);
  return res.json({
    success: true,
    message: deleteResult.message || `تم حذف العميل "${customer.name}" (${customer.id}) نهائياً، وأصبح الكود متاحاً للاستخدام مرة أخرى.`,
    data: { id: customer.id, name: customer.name }
  });
});

// 3. Smart Get customer by QR / Barcode Code endpoint
app.get('/api/customers/qr/:qrCode', (req, res) => {
  const rawQr = decodeURIComponent(req.params.qrCode).trim();
  const normalizedQr = normalizeArabicString(rawQr);

  console.log(`[POS Scan Event] Raw Scan: "${rawQr}" | Normalized: "${normalizedQr}"`);

  const customers = getCustomers();
  const customer = customers.find(c => {
    const code = c.qrCode.toUpperCase();
    const id = c.id.toUpperCase();
    const numSuffix = id.replace(/[^0-9]/g, '');

    return code === rawQr.toUpperCase() ||
      code === normalizedQr ||
      normalizedQr.includes(id) ||
      rawQr.toUpperCase().includes(id) ||
      (numSuffix && (rawQr.endsWith(numSuffix) || normalizedQr.endsWith(numSuffix)));
  });

  if (customer) {
    console.log(`[POS Scan Event] Match Found: ${customer.name} (${customer.id})`);
    return res.json({
      success: true,
      data: customer
    });
  } else {
    console.warn(`[POS Scan Event] No match found for: "${rawQr}"`);
    return res.status(404).json({
      success: false,
      message: 'Customer Not Found'
    });
  }
});

// 3.9. Global Hourly Rate Settings Endpoints
app.get('/api/settings/global-rate', (req, res) => {
  try {
    const rate = dbEngine.getGlobalHourlyRate();
    res.json({ success: true, globalHourlyRate: rate });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/settings/global-rate', (req, res) => {
  try {
    const { globalHourlyRate } = req.body;
    const num = Number(globalHourlyRate);
    if (!num || num <= 0) {
      return res.status(400).json({ success: false, message: 'سعر الساعة يجب أن يكون رقماً أكبر من صفر' });
    }
    const updatedRate = dbEngine.setGlobalHourlyRate(num, req.body.operator || 'local-receptionist');

    // Broadcast SSE to all connected clients
    broadcastSse({
      type: 'global-rate-updated',
      globalHourlyRate: updatedRate
    });

    console.log(`[POS Settings] 💰 Global hourly rate updated to ${updatedRate} EGP/hr across all clients`);
    res.json({ success: true, globalHourlyRate: updatedRate });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 4. Check-In Customer Endpoint (تسجيل دخول المكان مع إمكانية تحديد وقت مخصص وسعر الساعة وطباعة إيصال الدخول بكود الواي فاي)
app.post('/api/customers/check-in', (req, res) => {
  const { id, customTime, hourlyRate } = req.body;
  if (!id) return res.status(400).json({ success: false, message: 'معرف العميل مطلوب' });

  if (customerOperationLocks.has(id)) {
    return res.status(409).json({ success: false, code: 'OPERATION_IN_PROGRESS', message: 'عملية أخرى جارية على هذا العميل، يرجى الانتظار ثوانٍ قليلة.' });
  }

  customerOperationLocks.add(id);
  try {
    const customers = getCustomers();
    const index = customers.findIndex(c => c.id === id);

    if (index === -1) {
      return res.status(404).json({ success: false, message: 'العميل غير موجود' });
    }

    if (customers[index].inSpace) {
      return res.status(400).json({
        success: false,
        code: 'ALREADY_IN_SPACE',
        message: `العميل "${customers[index].name}" متواجد بالفعل داخل المكان منذ ${customers[index].checkInTime || ''}.`
      });
    }

    const checkInDate = parseCustomTimeToDate(customTime);
    customers[index].inSpace = true;
    customers[index].checkInTimestamp = checkInDate.toISOString();
    customers[index].checkInTime = checkInDate.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    // Reset orders and discount for new check-in session
    customers[index].orders = [];
    customers[index].pendingDiscount = 0;
    customers[index].pendingDiscountReason = null;
    customers[index].wifiCardsCount = (Number(customers[index].wifiCardsCount) || 0) + 1;
    const baseGlobalRate = dbEngine.getGlobalHourlyRate();
    const effectiveSessionRate = (hourlyRate !== undefined && hourlyRate !== null && Number(hourlyRate) > 0)
      ? Number(hourlyRate)
      : baseGlobalRate;
    customers[index].hourlyRate = effectiveSessionRate;

    // Assign next unused WiFi Code
    const wifiCode = claimNextWifiCode(customers[index]);
    customers[index].lastWifiCode = wifiCode;

    saveCustomers(customers);
    dbEngine.createActiveSession(customers[index], checkInDate.toISOString(), customers[index].hourlyRate, wifiCode, req.body.operator || 'unidentified-operator');
    dbEngine.saveCustomer(customers[index], false, req.body.operator || 'unidentified-operator');

    broadcastCustomerUpdate(customers[index], { action: 'check-in' });
    console.log(`[POS Attendance] 🟢 Customer Check-In: ${customers[index].name} (${customers[index].id}) at ${customers[index].checkInTime} - Rate: ${customers[index].hourlyRate} EGP/hr - WiFi: ${wifiCode || 'None'}`);

    // Print Check-In Thermal Receipt with WiFi Code (skipped for test customers)
    if (!customers[index].isTest && !customers[index].name.includes('اختبار')) {
      printCheckInThermalReceiptDirect(customers[index], customers[index].checkInTime, customers[index].hourlyRate, wifiCode);
    }

    // Send Check-In WhatsApp template if configured
    dispatchCustomerEventWhatsApp(customers[index].phone, 'on_checkin', {
      id: customers[index].id,
      name: customers[index].name,
      phone: customers[index].phone,
      wifiCode: wifiCode || '',
      time: customers[index].checkInTime,
      hourlyRate: customers[index].hourlyRate
    });

    return res.json({
      success: true,
      message: `تسجيل دخول ناجح للعميل: ${customers[index].name} (وقت الدخول: ${customers[index].checkInTime} - السعر: ${customers[index].hourlyRate} ج/ساعة)${wifiCode ? ` • كود الواي فاي: ${wifiCode}` : ''}`,
      data: customers[index],
      wifiCode
    });
  } finally {
    customerOperationLocks.delete(id);
  }
});

// 4.5. Add Order / Extra Charge Endpoint (إضافة حساب إضافي / مشاريب / شاي / قهوة لحساب العميل)
app.post('/api/customers/:id/orders', (req, res) => {
  const { id } = req.params;
  const { name, price } = req.body;
  const customers = getCustomers();
  const index = customers.findIndex(c => c.id === id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  }

  const itemName = (name || '').trim();
  const itemPrice = Number(price);

  if (!itemName) {
    return res.status(400).json({ success: false, message: 'يرجى كتابة اسم الطلب أو المشروب (مثال: شاي)' });
  }
  if (isNaN(itemPrice) || itemPrice <= 0) {
    return res.status(400).json({ success: false, message: 'يرجى كتابة سعر صحيح للمشروب أو الطلب' });
  }

  const newOrder = {
    id: 'ORD-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
    name: itemName,
    price: itemPrice,
    time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
    timestamp: new Date().toISOString()
  };

  if (!Array.isArray(customers[index].orders)) {
    customers[index].orders = [];
  }
  customers[index].orders.push(newOrder);

  saveCustomers(customers);
  dbEngine.saveCustomer(customers[index], false, req.body.operator || 'unidentified-operator');
  dbEngine.logAudit({
    category: 'ORDER',
    action: 'ORDER_ADDED',
    operator: req.body.operator || 'unidentified-operator',
    entityType: 'customer',
    entityId: id,
    description: `إضافة طلب "${newOrder.name}" (${newOrder.price} EGP) لحساب العميل ${customers[index].name}`,
    metadata: newOrder
  });

  broadcastCustomerUpdate(customers[index], { action: 'order-added', order: newOrder });
  console.log(`[POS Order] ☕ Added extra charge: "${newOrder.name}" (${newOrder.price} EGP) to ${customers[index].name} (${customers[index].id})`);

  return res.json({
    success: true,
    message: `تم إضافة "${newOrder.name}" (${newOrder.price} جنيه) لحساب ${customers[index].name} بنجاح!`,
    data: customers[index],
    order: newOrder
  });
});

// 4.6. Delete / Cancel Extra Order Endpoint (إلغاء واستبعاد طلب أضيف بالخطأ من حساب العميل)
app.delete('/api/customers/:id/orders/:orderId', (req, res) => {
  const { id, orderId } = req.params;
  const reason = (req.body && req.body.reason ? String(req.body.reason).trim() : (req.query && req.query.reason ? String(req.query.reason).trim() : 'أضيف بالخطأ'));
  const operator = (req.body && req.body.operator) || 'local-receptionist';

  try {
    const customers = getCustomers();
    const index = customers.findIndex(c => c.id === id);

    if (index === -1) {
      return res.status(404).json({ success: false, code: 'CUSTOMER_NOT_FOUND', message: 'العميل غير موجود' });
    }

    if (!Array.isArray(customers[index].orders)) {
      customers[index].orders = [];
    }

    const orderIndex = customers[index].orders.findIndex(o => o.id === orderId);
    if (orderIndex === -1) {
      // Check if order belongs to a completed session/finalized invoice
      try {
        const completedSession = dbEngine.db && dbEngine.db.prepare
          ? dbEngine.db.prepare("SELECT id, invoiceId FROM sessions WHERE status = 'completed' AND ordersJson LIKE ?").get(`%"id":"${orderId}"%`)
          : null;
        if (completedSession) {
          return res.status(400).json({
            success: false,
            code: 'FINALIZED_ORDER',
            message: 'لا يمكن حذف هذا الطلب لأنه مسجل بالفعل في فاتورة سابقة مُغلقة ومحاسب عليها. لحذف أو تسوية فاتورة سابقة، يرجى استخدام إجراء إلغاء الفاتورة (Void Invoice).'
          });
        }
      } catch (errCheck) {
        // Continue to 404
      }
      return res.status(404).json({ success: false, code: 'ORDER_NOT_FOUND', message: 'الطلب غير موجود في قائمة طلبات العميل الحالية أو تم إلغاؤه مسبقاً' });
    }

    // Safely remove order from customer's active orders
    const removed = customers[index].orders.splice(orderIndex, 1)[0];
    saveCustomers(customers);

    // Call dbEngine to sync SQLite customer, active session orders, and record ORDER_CANCELLED audit log
    dbEngine.cancelCustomerOrder(id, orderId, {
      reason,
      operator,
      isTest: Boolean(customers[index].isTest || (req.body && req.body.isTest))
    });

    const remainingOrders = customers[index].orders;
    const remainingOrdersTotal = remainingOrders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

    // Broadcast real-time SSE update to all connected screens/tabs
    broadcastCustomerUpdate(customers[index], {
      action: 'order-deleted',
      orderId,
      order: removed,
      reason,
      remainingOrdersCount: remainingOrders.length,
      ordersTotal: remainingOrdersTotal
    });

    console.log(`[POS Order] 🗑️ Safely cancelled order "${removed.name}" (${removed.price} EGP) from ${customers[index].name} (${customers[index].id}) - Reason: "${reason}"`);

    return res.json({
      success: true,
      message: `تم إلغاء وحذف "${removed.name}" (${removed.price} EGP) من حساب ${customers[index].name} بنجاح`,
      data: customers[index],
      cancelledOrder: removed,
      ordersCount: remainingOrders.length,
      ordersTotal: remainingOrdersTotal
    });
  } catch (err) {
    console.error('[POS Order Error] Failed to cancel order:', err);
    if (err.code === 'FINALIZED_ORDER') {
      return res.status(400).json({
        success: false,
        code: 'FINALIZED_ORDER',
        message: 'لا يمكن حذف هذا الطلب لأنه مسجل بالفعل في فاتورة سابقة مُغلقة ومحاسب عليها. يرجى استخدام إجراء إلغاء الفاتورة (Void Invoice).'
      });
    }
    return res.status(500).json({ success: false, message: 'حدث خطأ غير متوقع أثناء إلغاء الطلب: ' + err.message });
  }
});

// 4.8. Pre-Checkout Discount Endpoint (تفعيل خصم مسبق للعميل قبل تسجيل الخروج ليتم تطبيقه تلقائياً بالاسكانر)
app.post('/api/customers/:id/discount', (req, res) => {
  const { id } = req.params;
  const { discount, reason } = req.body;
  const customers = getCustomers();
  const index = customers.findIndex(c => c.id === id);

  if (index === -1) {
    return res.status(404).json({ success: false, message: 'العميل غير موجود' });
  }

  const cust = customers[index];
  if (!cust.inSpace) {
    return res.status(400).json({ success: false, message: 'العميل غير متواجد داخل المكان لتفعيل خصم مسبق' });
  }

  const discountAmount = Math.max(0, Number(discount) || 0);
  customers[index].pendingDiscount = discountAmount;
  customers[index].pendingDiscountReason = reason ? String(reason).trim() : null;

  saveCustomers(customers);
  dbEngine.saveCustomer(customers[index], false, req.body.operator || 'cashier');
  broadcastCustomerUpdate(customers[index], { action: 'discount-updated', discount: discountAmount });

  console.log(`[POS Discount] 🏷️ Set pending discount of ${discountAmount} EGP for ${cust.name} (${cust.id})`);

  return res.json({
    success: true,
    message: discountAmount > 0
      ? `تم تفعيل خصم مسبق بقيمة ${discountAmount} EGP للعميل: ${cust.name} (سيُطبق تلقائياً عند مسح الباركود بالاسكانر)`
      : `تم إلغاء الخصم المسبق للعميل: ${cust.name}`,
    pendingDiscount: discountAmount,
    data: customers[index]
  });
});

// 5. Check-Out Customer Endpoint & Direct Background Thermal Printing
app.post('/api/customers/check-out', (req, res) => {
  const { id, discount } = req.body;
  if (!id) return res.status(400).json({ success: false, message: 'معرف العميل مطلوب' });

  if (customerOperationLocks.has(id)) {
    return res.status(409).json({ success: false, code: 'OPERATION_IN_PROGRESS', message: 'عملية أخرى جارية على هذا العميل، يرجى الانتظار ثوانٍ قليلة.' });
  }

  customerOperationLocks.add(id);
  try {
    const customers = getCustomers();
    const index = customers.findIndex(c => c.id === id);

    if (index === -1) {
      return res.status(404).json({ success: false, message: 'العميل غير موجود' });
    }

    const cust = customers[index];
    if (!cust.inSpace) {
      return res.status(400).json({
        success: false,
        code: 'NOT_IN_SPACE',
        message: `العميل "${cust.name}" غير متواجد داخل المكان حالياً (تم تسجيل مغادرته مسبقاً).`
      });
    }

    const prevCheckInTime = cust.checkInTime || '10:00 AM';
    const prevTimestamp = cust.checkInTimestamp || new Date().toISOString();
    const rate = Number(cust.hourlyRate) > 0 ? Number(cust.hourlyRate) : 25;
    const wifiCardsCount = Number(cust.wifiCardsCount) > 0 ? Number(cust.wifiCardsCount) : 1;
    const currentOrders = Array.isArray(cust.orders) ? cust.orders : [];
    const reqDiscount = (discount !== undefined && discount !== null) ? Number(discount) : null;
    const discountAmount = reqDiscount !== null ? Math.max(0, reqDiscount) : Math.max(0, Number(cust.pendingDiscount) || 0);

    const activeDbSess = dbEngine.getActiveSession ? dbEngine.getActiveSession(cust.id) : null;
    const assignedPv = activeDbSess && activeDbSess.pricingVersionId ? dbEngine.getPricingVersionById(activeDbSess.pricingVersionId) : null;

    const billingCalc = calculateDurationAndCost(prevTimestamp, new Date(), rate, wifiCardsCount, currentOrders, discountAmount, assignedPv);
    const { durationText, durationMinutes, timeCost, extraCards, wifiFee, orders, ordersTotal, subtotal, totalCost, pricingVersionId, pricingBreakdown } = billingCalc;

    const checkoutSummary = {
      checkInTime: prevCheckInTime,
      checkOutTime: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
      durationText,
      durationMinutes,
      hourlyRate: billingCalc.hourlyRate || rate,
      timeCost,
      wifiCardsCount,
      extraCards,
      wifiFee,
      orders,
      ordersTotal,
      subtotal,
      discount: discountAmount,
      totalCost,
      pricingVersionId,
      pricingBreakdown
    };

    const isTestCheckout = customers[index].isTest || 
      req.isTest || 
      req.body?.isTest || 
      req.headers['x-test-mode'] === 'true' ||
      customers[index].name.includes('اختبار') || 
      customers[index].name.includes('تجريب') || 
      customers[index].name.toLowerCase().includes('test');

    customers[index].inSpace = false;
    customers[index].checkInTime = null;
    customers[index].checkInTimestamp = null;
    customers[index].wifiCardsCount = 0;
    customers[index].orders = [];
    customers[index].pendingDiscount = 0;
    customers[index].pendingDiscountReason = null;
    customers[index].lastCheckout = checkoutSummary;
    customers[index].hourlyRate = dbEngine.getGlobalHourlyRate();

    let invoiceInfo;
    let paymentResult = null;
    const reqMethod = req.body && req.body.paymentMethod ? String(req.body.paymentMethod).trim() : null;

    dbEngine.executeTransaction(() => {
      invoiceInfo = dbEngine.closeSessionAndCreateInvoice(customers[index], new Date().toISOString(), checkoutSummary, req.body.operator || 'unidentified-operator');
      checkoutSummary.invoiceId = invoiceInfo.invoiceId;
      checkoutSummary.invoiceNumber = invoiceInfo.invoiceNumber;
      dbEngine.saveCustomer(customers[index], false, req.body.operator || 'unidentified-operator');

      // If paymentMethod was provided at check-out (and not 'unpaid' / totalCost > 0), record the payment immediately
      if (reqMethod && reqMethod !== 'unpaid' && totalCost > 0) {
        try {
          paymentResult = dbEngine.recordPayment(
            invoiceInfo.invoiceId,
            req.body.paidAmount !== undefined ? Number(req.body.paidAmount) : totalCost,
            reqMethod,
            req.body.paymentNotes || 'سداد فوري عند تسجيل المغادرة',
            req.body.operator || 'pos-operator',
            { referenceNumber: req.body.referenceNumber || null, isTest: isTestCheckout }
          );
          checkoutSummary.paymentStatus = 'paid';
          checkoutSummary.paymentMethod = reqMethod;
          checkoutSummary.paidAmount = totalCost;
        } catch (payErr) {
          console.warn(`[Check-Out Payment] Could not record auto-payment for invoice ${invoiceInfo.invoiceId}:`, payErr.message);
        }
      }
    });

    saveCustomers(customers);

    broadcastCustomerUpdate(customers[index], { action: 'check-out', checkoutSummary });
    console.log(`[POS Attendance] 🔴 Customer Check-Out: ${cust.name} (${cust.id}) - Duration: ${durationText}, Rate: ${rate}, WiFi: ${extraCards} (${wifiFee} EGP), Orders: ${orders.length} (${ordersTotal} EGP), Subtotal: ${subtotal} EGP, Discount: ${discountAmount} EGP, Total: ${totalCost} EGP`);

    // Print Thermal Receipt directly to Epson Printer in background using GDI (skipped for test customers / test mode)
    if (!isTestCheckout) {
      printThermalReceiptDirect(customers[index], prevCheckInTime, durationText, rate, totalCost, timeCost, wifiCardsCount, wifiFee, extraCards, orders, ordersTotal, discountAmount, subtotal, pricingBreakdown, checkoutSummary.invoiceNumber);
    } else {
      console.log(`[POS Attendance] 🛡️ Physical print skipped for test checkout: ${customers[index].name}`);
    }

    // Send Check-Out WhatsApp template if configured
    dispatchCustomerEventWhatsApp(cust.phone, 'on_checkout', {
      id: cust.id,
      name: cust.name,
      phone: cust.phone,
      duration: durationText,
      total: totalCost,
      subtotal,
      discount: discountAmount,
      invoiceNumber: checkoutSummary.invoiceNumber || ''
    });

    return res.json({
      success: true,
      message: `تسجيل مغادرة ناجح للعميل: ${cust.name} (المدة: ${durationText}${extraCards > 0 ? ` - كروت: ${extraCards}` : ''}${ordersTotal > 0 ? ` - طلبات: ${ordersTotal}ج` : ''}${discountAmount > 0 ? ` - خصم: ${discountAmount}ج` : ''} - الحساب: ${totalCost} EGP)`,
      data: customers[index],
      durationText,
      hourlyRate: rate,
      timeCost,
      wifiCardsCount,
      extraCards,
      wifiFee,
      orders,
      ordersTotal,
      subtotal,
      discount: discountAmount,
      totalCost,
      checkInTime: prevCheckInTime,
      checkoutSummary
    });
  } finally {
    customerOperationLocks.delete(id);
  }
});

// 6. Print Customer Barcode Endpoint
app.post('/api/customers/print-barcode', (req, res) => {
  const { id } = req.body;
  const customers = getCustomers();
  const cust = customers.find(c => c.id === id);

  if (cust) {
    return res.json({
      success: true,
      message: `باركود العميل ${cust.name} جاهز للطباعة`
    });
  }

  return res.status(404).json({ success: false, message: 'العميل غير موجود' });
});

// 6.5. Direct Test Print Thermal Receipt via GDI (Physical print strictly disabled unless allowPhysical: true)
app.post('/api/test-print-receipt', (req, res) => {
  const { allowPhysical, name, id, phone, checkInTime, duration, hourlyRate, totalCost, timeCost, wifiCardsCount, wifiFee, balance, orders, ordersTotal, pricingBreakdown, invoiceNumber, discount, subtotal } = req.body;
  
  const dummyCust = {
    name: name || 'عميل تجريبي',
    id: id || 'CUST-0001',
    phone: phone || '01000000000',
    balance: balance !== undefined ? balance : 0,
    orders: orders || [],
    isTest: true
  };
  const count = Number(wifiCardsCount) >= 0 ? Number(wifiCardsCount) : 1;
  const extraCount = req.body.extraCards !== undefined ? Number(req.body.extraCards) : Math.max(0, count - 1);
  const fee = wifiFee !== undefined ? Number(wifiFee) : (extraCount * 5);
  const ordTotal = ordersTotal !== undefined ? Number(ordersTotal) : (Array.isArray(orders) ? orders.reduce((s, o) => s + (Number(o.price) || 0), 0) : 0);
  const tCost = timeCost !== undefined ? Number(timeCost) : (Number(totalCost) > (fee + ordTotal) ? Number(totalCost) - (fee + ordTotal) : 25);
  const disc = Number(discount) || 0;
  const subtot = subtotal !== undefined ? Number(subtotal) : (tCost + fee + ordTotal);
  const tot = totalCost !== undefined ? Number(totalCost) : Math.max(0, subtot - disc);

  // Safety Switch: Never spool physical thermal print unless user explicitly authorized allowPhysical: true
  if (allowPhysical !== true) {
    console.log(`[Test Print API] 🛡️ Physical printing blocked for test receipt (Simulation Mode - Zero Paper Wasted)`);
    return res.json({ 
      success: true, 
      simulated: true, 
      message: 'تمت محاكاة طباعة الإيصال وتجهيز البيانات بنجاح دون إهدار ورق الطباعة' 
    });
  }

  printThermalReceiptDirect(dummyCust, checkInTime, duration, hourlyRate, tot, tCost, count, fee, extraCount, orders || [], ordTotal, disc, subtot, pricingBreakdown || [], invoiceNumber || null, { isPhysicalAllowed: true });
  res.json({ success: true, message: 'تم إرسال الإيصال للطابعة بنجاح' });
});

// Preview Page Route
app.get('/preview', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'preview.html'));
});

// 7. Direct Background Hardware Scan Handler (Works even when browser is closed!)
app.post('/api/background-scan', (req, res) => {
  const { qrCode } = req.body;
  if (!qrCode) return res.status(400).json({ success: false });

  const rawQr = qrCode.trim();
  const normalizedQr = normalizeArabicString(rawQr);

  const customers = getCustomers();
  const index = customers.findIndex(c => {
    const code = c.qrCode.toUpperCase();
    const id = c.id.toUpperCase();
    const numSuffix = id.replace(/[^0-9]/g, '');

    return code === rawQr.toUpperCase() ||
      code === normalizedQr ||
      normalizedQr.includes(id) ||
      rawQr.toUpperCase().includes(id) ||
      (numSuffix && (rawQr.endsWith(numSuffix) || normalizedQr.endsWith(numSuffix)));
  });

  if (index !== -1) {
    const cust = customers[index];
    const nowMs = Date.now();
    const customerKey = cust.id;
    if (global._recentBackgroundScans && global._recentBackgroundScans.has(customerKey)) {
      const lastTime = global._recentBackgroundScans.get(customerKey);
      if (nowMs - lastTime < 2000) {
        console.log(`⏳ [Background Scan] Debounced duplicate scan for ${cust.name} (${customerKey})`);
        return res.json({ success: true, debounced: true, data: cust });
      }
    }
    if (!global._recentBackgroundScans) global._recentBackgroundScans = new Map();
    global._recentBackgroundScans.set(customerKey, nowMs);
    if (!cust.inSpace) {
      // Check-In
      const now = new Date();
      customers[index].inSpace = true;
      customers[index].checkInTimestamp = now.toISOString();
      customers[index].checkInTime = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
      customers[index].orders = [];
      customers[index].pendingDiscount = 0;
      customers[index].pendingDiscountReason = null;
      customers[index].wifiCardsCount = (Number(customers[index].wifiCardsCount) || 0) + 1;
      customers[index].hourlyRate = dbEngine.getGlobalHourlyRate();

      // Assign next unused WiFi Code
      const wifiCode = claimNextWifiCode(customers[index]);
      customers[index].lastWifiCode = wifiCode;

      saveCustomers(customers);
      dbEngine.createActiveSession(customers[index], now.toISOString(), customers[index].hourlyRate, wifiCode, 'background-scanner');
      dbEngine.saveCustomer(customers[index], false, 'background-scanner');

      broadcastCustomerUpdate(customers[index], { action: 'check-in' });
      console.log(`⚡ [Background Auto Check-In] 🟢 ${cust.name} is now Checked In! (WiFi: ${wifiCode || 'None'})`);

      // Print Check-In Thermal Receipt with WiFi Code
      printCheckInThermalReceiptDirect(customers[index], customers[index].checkInTime, customers[index].hourlyRate, wifiCode);

      // WhatsApp Check-In Dispatch
      dispatchCustomerEventWhatsApp(customers[index].phone, 'on_checkin', {
        id: customers[index].id,
        name: customers[index].name,
        phone: customers[index].phone,
        wifiCode: wifiCode || '',
        time: customers[index].checkInTime,
        hourlyRate: customers[index].hourlyRate
      });

      return res.json({ success: true, action: 'check-in', data: customers[index], wifiCode });
    } else {
      // Check-Out & Direct Thermal Print (with pendingDiscount if pre-activated by cashier)
      const prevCheckIn = cust.checkInTime || '10:00 AM';
      const prevTimestamp = cust.checkInTimestamp || new Date().toISOString();
      const rate = Number(cust.hourlyRate) > 0 ? Number(cust.hourlyRate) : 25;
      const wifiCardsCount = Number(cust.wifiCardsCount) > 0 ? Number(cust.wifiCardsCount) : 1;
      const currentOrders = Array.isArray(cust.orders) ? cust.orders : [];
      const discountAmount = Math.max(0, Number(cust.pendingDiscount) || 0);
      const activeDbSess = dbEngine.getActiveSession ? dbEngine.getActiveSession(cust.id) : null;
      const assignedPv = activeDbSess && activeDbSess.pricingVersionId ? dbEngine.getPricingVersionById(activeDbSess.pricingVersionId) : null;

      const billingCalc = calculateDurationAndCost(prevTimestamp, new Date(), rate, wifiCardsCount, currentOrders, discountAmount, assignedPv);
      const { durationText, durationMinutes, timeCost, extraCards, wifiFee, orders, ordersTotal, subtotal, totalCost, pricingVersionId, pricingBreakdown } = billingCalc;

      const checkoutSummary = {
        checkInTime: prevCheckIn,
        checkOutTime: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
        durationText,
        durationMinutes,
        hourlyRate: billingCalc.hourlyRate || rate,
        timeCost,
        wifiCardsCount,
        extraCards,
        wifiFee,
        orders,
        ordersTotal,
        subtotal,
        discount: discountAmount,
        totalCost,
        pricingVersionId,
        pricingBreakdown
      };

      customers[index].inSpace = false;
      customers[index].checkInTime = null;
      customers[index].checkInTimestamp = null;
      customers[index].wifiCardsCount = 0;
      customers[index].orders = [];
      customers[index].pendingDiscount = 0;
      customers[index].pendingDiscountReason = null;
      customers[index].lastCheckout = checkoutSummary;
      customers[index].hourlyRate = dbEngine.getGlobalHourlyRate();
      saveCustomers(customers);
      const invoiceInfo = dbEngine.closeSessionAndCreateInvoice(customers[index], new Date().toISOString(), checkoutSummary, 'background-scanner');
      checkoutSummary.invoiceId = invoiceInfo.invoiceId;
      checkoutSummary.invoiceNumber = invoiceInfo.invoiceNumber;
      dbEngine.saveCustomer(customers[index], false, 'background-scanner');

      broadcastCustomerUpdate(customers[index], { action: 'check-out', checkoutSummary });
      console.log(`⚡ [Background Auto Check-Out] 🔴 ${cust.name} Checked Out -> Duration: ${durationText}, Rate: ${rate}, WiFi: ${extraCards} (${wifiFee} EGP), Orders: ${orders.length} (${ordersTotal} EGP), Discount: ${discountAmount} EGP, Total: ${totalCost} EGP`);
      printThermalReceiptDirect(cust, prevCheckIn, durationText, rate, totalCost, timeCost, wifiCardsCount, wifiFee, extraCards, orders, ordersTotal, discountAmount, subtotal, pricingBreakdown, checkoutSummary.invoiceNumber);

      // WhatsApp Check-Out Dispatch
      dispatchCustomerEventWhatsApp(cust.phone, 'on_checkout', {
        id: cust.id,
        name: cust.name,
        phone: cust.phone,
        duration: durationText,
        total: totalCost,
        subtotal,
        discount: discountAmount,
        invoiceNumber: checkoutSummary.invoiceNumber || ''
      });

      return res.json({
        success: true,
        action: 'check-out',
        data: customers[index],
        durationText,
        hourlyRate: rate,
        timeCost,
        wifiCardsCount,
        extraCards,
        wifiFee,
        orders,
        ordersTotal,
        discount: discountAmount,
        totalCost,
        checkInTime: prevCheckIn,
        checkoutSummary
      });
    }
  }

  return res.status(404).json({ success: false, message: 'Customer Not Found' });
});

// ========================================================
// 8. CUSTOMER HISTORY, ANALYTICS, FINANCIALS & AUDIT LOGS APIS
// ========================================================

// 8.1. Customer Full History, Sessions & Lifetime Analytics
app.get('/api/customers/:id/history', (req, res) => {
  try {
    const history = dbEngine.getCustomerHistory(req.params.id);
    if (!history) {
      return res.status(404).json({ success: false, message: 'العميل غير موجود' });
    }
    res.json({ success: true, data: history });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'CUSTOMER_HISTORY_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.2. Business Analytics Overview (Revenue Billed vs Paid, Visits, Active)
app.get('/api/analytics/overview', (req, res) => {
  try {
    const { range, startDate, endDate, includeTest, excludeTest } = req.query;
    if (range || (!startDate && !endDate)) {
      const isExcludeTest = excludeTest !== undefined ? Number(excludeTest) : (includeTest === 'true' ? 0 : 1);
      const data = dbEngine.getBusinessAnalytics(range || 'today', isExcludeTest);
      return res.json({ success: true, data });
    }
    const overview = dbEngine.getAnalyticsOverview(startDate, endDate, includeTest === 'true');
    res.json({ success: true, data: overview });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'ANALYTICS_OVERVIEW_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.3. Analytics Charts (Daily Revenue & Hourly Visits Distribution)
app.get('/api/analytics/charts', (req, res) => {
  try {
    const { startDate, endDate, includeTest } = req.query;
    const charts = dbEngine.getAnalyticsCharts(startDate, endDate, includeTest === 'true');
    res.json({ success: true, data: charts });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'ANALYTICS_CHARTS_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.4. Analytics Products Sold Breakdown
app.get('/api/analytics/products', (req, res) => {
  try {
    const { startDate, endDate, includeTest } = req.query;
    const products = dbEngine.getAnalyticsProducts(startDate, endDate, includeTest === 'true');
    res.json({ success: true, data: products });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'ANALYTICS_PRODUCTS_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.5. Analytics Customer Leaderboards & Retention
app.get('/api/analytics/customers', (req, res) => {
  try {
    const { startDate, endDate, includeTest } = req.query;
    const customersMetrics = dbEngine.getAnalyticsCustomers(startDate, endDate, includeTest === 'true');
    res.json({ success: true, data: customersMetrics });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'ANALYTICS_CUSTOMERS_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.6. System Data Integrity Diagnostics
app.get('/api/analytics/diagnostics', (req, res) => {
  try {
    const diagnostics = dbEngine.getDiagnostics();
    res.json({ success: true, data: diagnostics });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.7. Financial Invoices List
app.get('/api/financial/invoices', (req, res) => {
  try {
    const invoices = dbEngine.getInvoices(req.query);
    res.json({ success: true, data: invoices });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'FINANCIAL_INVOICES_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.8. Single Invoice Details
app.get('/api/financial/invoices/:id', (req, res) => {
  try {
    const inv = dbEngine.getInvoiceById(req.params.id);
    if (!inv) return res.status(404).json({ success: false, message: 'الفاتورة غير موجودة' });
    res.json({ success: true, data: inv });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.85. Historical Invoice Receipt Data (for On-Screen Preview & Printing Modal)
app.get('/api/financial/invoices/:id/receipt-data', (req, res) => {
  try {
    const { id } = req.params;
    const inv = dbEngine.getInvoiceById(id);
    if (!inv) return res.status(404).json({ success: false, message: 'الفاتورة غير موجودة' });

    let sess = null;
    if (inv.sessionId) {
      sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE id = ?").get(inv.sessionId);
    }
    if (!sess) {
      sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE customerId = ? ORDER BY checkOutTimestamp DESC LIMIT 1").get(inv.customerId);
    }

    const cust = dbEngine.getCustomerById(inv.customerId) || {
      id: inv.customerId,
      name: 'عميل سابق',
      phone: '-',
      balance: 0
    };

    let breakdown = [];
    try {
      if (sess && sess.pricingBreakdownJson) breakdown = JSON.parse(sess.pricingBreakdownJson);
    } catch (e) { breakdown = []; }

    let orders = [];
    try {
      if (sess && sess.ordersJson) orders = JSON.parse(sess.ordersJson);
    } catch (e) { orders = []; }

    const checkInTime = sess && sess.checkInTimestamp ? new Date(sess.checkInTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '10:00 AM';
    const checkOutTime = sess && sess.checkOutTimestamp ? new Date(sess.checkOutTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : (inv.createdAt ? new Date(inv.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : null);

    res.json({
      success: true,
      data: {
        invoice: inv,
        customer: cust,
        session: sess,
        checkInTime,
        checkOutTime,
        durationText: sess?.durationText || 'ساعة واحدة',
        durationMinutes: sess?.durationMinutes || 60,
        hourlyRate: sess?.hourlyRate || 25,
        timeCost: inv.timeCost ?? sess?.timeCost ?? 25,
        wifiCardsCount: sess?.wifiCardsCount || 1,
        wifiFee: inv.wifiFee ?? sess?.wifiFee ?? 0,
        extraCards: Math.max(0, (sess?.wifiCardsCount || 1) - 1),
        orders,
        ordersTotal: inv.ordersTotal ?? sess?.ordersTotal ?? 0,
        subtotal: inv.subtotal ?? sess?.subtotal ?? inv.billedAmount,
        discount: inv.discount ?? sess?.discount ?? 0,
        totalCost: inv.billedAmount,
        paidAmount: inv.paidAmount,
        outstandingAmount: inv.outstandingAmount,
        pricingBreakdown: breakdown,
        invoiceNumber: inv.invoiceNumber
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب بيانات الإيصال: ' + err.message });
  }
});

// 8.86. Thermal Re-Print of Historical Closed Invoice (Preserving exact historical rate & breakdown)
app.post('/api/financial/invoices/:id/print', (req, res) => {
  try {
    const { id } = req.params;
    const inv = dbEngine.getInvoiceById(id);
    if (!inv) {
      return res.status(404).json({ success: false, message: 'الفاتورة غير موجودة' });
    }

    let sess = null;
    if (inv.sessionId) {
      sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE id = ?").get(inv.sessionId);
    }
    if (!sess) {
      sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE customerId = ? ORDER BY checkOutTimestamp DESC LIMIT 1").get(inv.customerId);
    }

    const cust = dbEngine.getCustomerById(inv.customerId) || {
      id: inv.customerId,
      name: 'عميل سابق',
      phone: '-',
      balance: 0
    };

    let breakdown = [];
    try {
      if (sess && sess.pricingBreakdownJson) breakdown = JSON.parse(sess.pricingBreakdownJson);
    } catch (e) { breakdown = []; }

    let orders = [];
    try {
      if (sess && sess.ordersJson) orders = JSON.parse(sess.ordersJson);
    } catch (e) { orders = []; }

    const checkInTime = sess && sess.checkInTimestamp ? new Date(sess.checkInTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '10:00 AM';
    const checkOutTime = sess && sess.checkOutTimestamp ? new Date(sess.checkOutTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : (inv.createdAt ? new Date(inv.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : null);
    const dateStr = inv.createdAt ? new Date(inv.createdAt).toLocaleDateString('ar-EG') : new Date().toLocaleDateString('ar-EG');
    const durationText = (sess && sess.durationText) || 'ساعة واحدة';

    const wifiCardsCount = sess ? (sess.wifiCardsCount || 1) : 1;
    const extraCards = Math.max(0, wifiCardsCount - 1);
    const wifiFee = inv.wifiFee !== undefined ? inv.wifiFee : (sess ? sess.wifiFee : 0);
    const ordersTotal = inv.ordersTotal !== undefined ? inv.ordersTotal : (sess ? sess.ordersTotal : 0);
    const timeCost = inv.timeCost !== undefined ? inv.timeCost : (sess ? sess.timeCost : 25);
    const subtotal = inv.subtotal !== undefined ? inv.subtotal : (sess ? sess.subtotal : (timeCost + wifiFee + ordersTotal));
    const discount = inv.discount !== undefined ? inv.discount : (sess ? sess.discount : 0);
    const totalCost = inv.billedAmount !== undefined ? inv.billedAmount : (inv.totalAmount !== undefined ? inv.totalAmount : subtotal - discount);

    const options = {
      isReprint: true,
      dateStr,
      timeStr: checkOutTime,
      paidAmount: inv.paidAmount,
      outstandingAmount: inv.outstandingAmount
    };

    const htmlContent = generateFinancialReprintReceiptHtml({
      invoice: inv,
      customer: cust,
      session: sess,
      breakdown,
      orders
    }, options);

    const isTestReprint = 
      cust.isTest || 
      req.isTest ||
      req.body?.isTest || 
      req.body?.operator === 'test-runner' || 
      req.headers['x-test-mode'] === 'true' ||
      process.env.NODE_ENV === 'test' ||
      process.env.MIXPOINT_DISABLE_PHYSICAL_PRINT === 'true' ||
      global.MIXPOINT_DISABLE_PHYSICAL_PRINT === true ||
      (cust.name && (cust.name.includes('اختبار') || cust.name.includes('تجريب') || cust.name.toLowerCase().includes('test')));

    if (isTestReprint) {
      console.log(`[Modern Thermal Print] 🚫 Skipped physical thermal reprint for test customer/operator/mode: ${cust.name}`);
    } else {
      enqueuePrintJob('reprint_invoice', htmlContent, `[Modern Thermal Print] 🖨️ Re-printed historical invoice #${inv.invoiceNumber} for ${cust.name}`);
    }

    return res.json({
      success: true,
      message: `تم إرسال إعادة طباعة الفاتورة #${inv.invoiceNumber} للطابعة بنجاح`,
      data: {
        invoiceNumber: inv.invoiceNumber,
        customerName: cust.name,
        totalCost,
        breakdown
      }
    });
  } catch (err) {
    console.error('[Thermal Reprint Error]:', err.message);
    return res.status(500).json({ success: false, message: 'فشل في إعادة طباعة الفاتورة: ' + err.message });
  }
});

// ====================================================
// 8.87. Thermal Print Preview & Realistic Simulation API
// Exact HTML from actual execution templates (Checkout, Checkin, WiFi)
// ====================================================

function buildThermalTicketHtml(type = 'checkout', params = {}, options = {}) {
  const { invoiceId, customerId, customerName, wifiCode, note } = params;
  const noAutoPrint = options.noAutoPrint !== undefined ? options.noAutoPrint : (params.noAutoPrint !== undefined ? params.noAutoPrint : true);
  const opts = { ...options, noAutoPrint };

  // 1. Check-Out Receipt (إيصال تسجيل خروج وحساب تفصيلي)
  if (type === 'checkout') {
    // A. Historical invoice specified
    if (invoiceId) {
      const inv = dbEngine.getInvoiceById(invoiceId);
      if (inv) {
        let sess = null;
        if (inv.sessionId) {
          sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE id = ?").get(inv.sessionId);
        }
        if (!sess) {
          sess = dbEngine.db.prepare("SELECT * FROM sessions WHERE customerId = ? ORDER BY checkOutTimestamp DESC LIMIT 1").get(inv.customerId);
        }
        const cust = dbEngine.getCustomerById(inv.customerId) || {
          id: inv.customerId,
          name: inv.customerName || 'عميل سابق',
          phone: inv.customerPhone || '-',
          balance: 0
        };

        let breakdown = [];
        try { if (sess && sess.pricingBreakdownJson) breakdown = JSON.parse(sess.pricingBreakdownJson); } catch (e) {}
        let orders = [];
        try { if (sess && sess.ordersJson) orders = JSON.parse(sess.ordersJson); } catch (e) {}

        const checkInTime = sess && sess.checkInTimestamp ? new Date(sess.checkInTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '10:00 AM';
        const checkOutTime = sess && sess.checkOutTimestamp ? new Date(sess.checkOutTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : (inv.createdAt ? new Date(inv.createdAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : null);
        const durationText = sess?.durationText || 'ساعة واحدة';
        const wifiCardsCount = sess?.wifiCardsCount || 1;
        const extraCards = Math.max(0, wifiCardsCount - 1);
        const wifiFee = inv.wifiFee ?? sess?.wifiFee ?? 0;
        const ordersTotal = inv.ordersTotal ?? sess?.ordersTotal ?? 0;
        const timeCost = inv.timeCost ?? sess?.timeCost ?? 25;
        const subtotal = inv.subtotal ?? sess?.subtotal ?? inv.billedAmount;
        const discount = inv.discount ?? sess?.discount ?? 0;
        const totalCost = inv.billedAmount ?? inv.totalAmount ?? (subtotal - discount);

        const html = generateFinancialReprintReceiptHtml({
          invoice: inv,
          customer: cust,
          session: sess,
          breakdown,
          orders
        }, {
          ...opts,
          isReprint: true,
          dateStr: inv.createdAt ? new Date(inv.createdAt).toLocaleDateString('ar-EG') : new Date().toLocaleDateString('ar-EG'),
          timeStr: checkOutTime,
          paidAmount: inv.paidAmount,
          outstandingAmount: inv.outstandingAmount
        });

        return {
          type: 'checkout',
          title: `إعادة طباعة فاتورة #${inv.invoiceNumber} (نسخة الخزنة)`,
          receiptNo: inv.invoiceNumber,
          customerName: cust.name,
          totalAmount: totalCost,
          html
        };
      }
    }

    // B. Active customer inside the space specified
    if (customerId) {
      const customers = getCustomers();
      const cust = customers.find(c => c.id === customerId);
      if (cust && cust.inSpace) {
        const checkInTime = cust.checkInTime || '10:00 AM';
        const checkInTimestamp = cust.checkInTimestamp || new Date().toISOString();
        const rate = Number(cust.hourlyRate) > 0 ? Number(cust.hourlyRate) : 25;
        const wifiCardsCount = Number(cust.wifiCardsCount) > 0 ? Number(cust.wifiCardsCount) : 1;
        const orders = Array.isArray(cust.orders) ? cust.orders : [];
        const discount = Math.max(0, Number(cust.pendingDiscount) || 0);

        const activeDbSess = dbEngine.getActiveSession ? dbEngine.getActiveSession(cust.id) : null;
        const assignedPv = activeDbSess && activeDbSess.pricingVersionId ? dbEngine.getPricingVersionById(activeDbSess.pricingVersionId) : null;
        const billingCalc = calculateDurationAndCost(checkInTimestamp, new Date(), rate, wifiCardsCount, orders, discount, assignedPv);

        const html = generateModernReceiptHtml(
          cust,
          checkInTime,
          billingCalc.durationText,
          billingCalc.hourlyRate || rate,
          billingCalc.totalCost,
          billingCalc.timeCost,
          wifiCardsCount,
          billingCalc.wifiFee,
          billingCalc.extraCards,
          orders,
          billingCalc.ordersTotal,
          discount,
          billingCalc.subtotal,
          billingCalc.pricingBreakdown,
          'REC-LIVE',
          {
            ...opts,
            isReprint: false,
            paidAmount: 0,
            outstandingAmount: billingCalc.totalCost
          }
        );

        return {
          type: 'checkout',
          title: `معاينة إيصال مغادرة لحظي - ${cust.name}`,
          receiptNo: 'REC-LIVE',
          customerName: cust.name,
          totalAmount: billingCalc.totalCost,
          html
        };
      }
    }

    // C. Realistic Live Store Simulation using Active System Configuration
    const sampleCust = {
      id: customerId || 'CUST-0024',
      name: customerName || 'أحمد محمود العوضي',
      phone: params.phone || '01012345678',
      balance: params.balance !== undefined ? Number(params.balance) : 150
    };
    const sampleCheckIn = params.checkInTime || '12:30 م';
    const sampleDuration = params.durationText || 'ساعتان و20 دقيقة';
    const sampleRate = Number(params.hourlyRate) > 0 ? Number(params.hourlyRate) : 30;
    const sampleOrders = Array.isArray(params.orders) ? params.orders : (
      params.ordersTotal ? [{ name: 'مشروبات / طلبات إضافية', price: Number(params.ordersTotal) }] : [
        { name: 'قهوة تركي مضبوط', price: 20 },
        { name: 'مياه معدنية', price: 10 }
      ]
    );
    const ordersTotal = params.ordersTotal !== undefined ? Number(params.ordersTotal) : 30;
    const extraCards = params.extraCards !== undefined ? Number(params.extraCards) : 1;
    const wifiFee = extraCards * 5;
    const timeCost = params.timeCost !== undefined ? Number(params.timeCost) : 62;
    const discount = params.discount !== undefined ? Number(params.discount) : 10;
    const subtotal = params.subtotal !== undefined ? Number(params.subtotal) : Math.round((timeCost + wifiFee + ordersTotal) * 10) / 10;
    const totalCost = params.totalCost !== undefined ? Number(params.totalCost) : Math.max(0, Math.round((subtotal - discount) * 10) / 10);

    const sampleBreakdown = Array.isArray(params.pricingBreakdown) ? params.pricingBreakdown : [
      { hour: 1, cost: sampleRate, isFree: false, description: 'الساعة الأولى' },
      { hour: 2, cost: Math.max(10, sampleRate - 5), isFree: false, description: 'الساعة الثانية' },
      { hour: 3, cost: 7, isFree: false, description: 'الساعة الثالثة (20 دقيقة)' }
    ];

    const html = generateModernReceiptHtml(
      sampleCust,
      sampleCheckIn,
      sampleDuration,
      sampleRate,
      totalCost,
      timeCost,
      extraCards + 1,
      wifiFee,
      extraCards,
      sampleOrders,
      ordersTotal,
      discount,
      subtotal,
      sampleBreakdown,
      params.receiptNo || 'REC-SIM-9821',
      {
        ...opts,
        isReprint: false,
        paidAmount: totalCost,
        outstandingAmount: 0
      }
    );

    return {
      type: 'checkout',
      title: 'محاكاة واقعية: إيصال تسجيل مغادرة وحساب كامل',
      receiptNo: params.receiptNo || 'REC-SIM-9821',
      customerName: sampleCust.name,
      totalAmount: totalCost,
      html
    };
  }

  // 2. Check-In Ticket (تذكرة تسجيل دخول وترحيب)
  if (type === 'checkin') {
    let cust = null;
    let rate = Number(params.hourlyRate) > 0 ? Number(params.hourlyRate) : 25;
    let checkInTime = params.checkInTime || new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    let code = wifiCode || null;

    if (customerId) {
      cust = dbEngine.getCustomerById(customerId) || getCustomers().find(c => c.id === customerId);
      if (cust) {
        if (!params.hourlyRate) rate = Number(cust.hourlyRate) || 25;
        if (cust.inSpace && cust.checkInTime && !params.checkInTime) checkInTime = cust.checkInTime;
        if (!code) code = cust.lastWifiCode;
      }
    }

    if (!cust) {
      cust = {
        id: customerId || 'CUST-0042',
        name: customerName || 'كريم سامي عبد الرحمن',
        phone: params.phone || '01223456789',
        balance: params.balance !== undefined ? Number(params.balance) : 80
      };
      if (!params.hourlyRate) rate = 30;
    }
    if (!code) {
      const avail = getWifiCodes().find(c => (typeof c === 'string' && c) || (c && !c.used));
      code = typeof avail === 'string' ? avail : (avail?.code || 'MIX-984210');
    }

    const html = generateCheckInReceiptHtml(cust, checkInTime, rate, code, opts);
    return {
      type: 'checkin',
      title: `تذكرة تسجيل دخول - ${cust.name}`,
      receiptNo: 'IN-SIM-4521',
      customerName: cust.name,
      wifiCode: code,
      html
    };
  }

  // 3. Wi-Fi Voucher Ticket (كارت كود إنترنت لضيف أو عميل)
  if (type === 'wifi') {
    let targetCust = null;
    if (customerId) {
      targetCust = dbEngine.getCustomerById(customerId) || getCustomers().find(c => c.id === customerId);
    }
    let code = wifiCode;
    if (!code) {
      if (targetCust && targetCust.lastWifiCode) {
        code = targetCust.lastWifiCode;
      } else {
        const avail = getWifiCodes().find(c => (typeof c === 'string' && c) || (c && !c.used));
        code = typeof avail === 'string' ? avail : (avail?.code || 'GUEST-748921');
      }
    }
    const labelNote = note || (customerName ? `عميل: ${customerName}` : (targetCust ? `عميل: ${targetCust.name}` : 'كارت إنترنت لضيف (2GB)'));

    const html = generateWifiVoucherReceiptHtml(code, labelNote, targetCust || (customerName ? { name: customerName } : null), opts);
    return {
      type: 'wifi',
      title: `كارت كود الواي فاي - ${targetCust ? targetCust.name : labelNote}`,
      receiptNo: 'WIFI-SIM-1092',
      customerName: targetCust?.name,
      wifiCode: code,
      html
    };
  }

  throw new Error(`نوع التذكرة غير معروف: ${type}`);
}

// 8.88. Preview Thermal Ticket (GET & POST)
app.get('/api/print/preview', (req, res) => {
  try {
    const type = req.query.type || 'checkout';
    const result = buildThermalTicketHtml(type, req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في إنشاء معاينة التذكرة: ' + err.message });
  }
});

app.post('/api/print/preview', (req, res) => {
  try {
    const type = req.body.type || 'checkout';
    const result = buildThermalTicketHtml(type, req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في إنشاء معاينة التذكرة: ' + err.message });
  }
});

// 8.89. Execute Thermal Print from Preview Studio (Only with explicit confirmation)
app.post('/api/print/execute', (req, res) => {
  try {
    const { type = 'checkout', confirmPhysical = false } = req.body;
    
    // Safety check: require explicit confirmation
    if (!confirmPhysical) {
      return res.status(400).json({ 
        success: false, 
        message: 'مطلوب تأكيد صريح لتشغيل الطابعة الورقية الفعلية (confirmPhysical = true) لتجنب هدر الورق.' 
      });
    }

    // Build the ticket using authoritative execution generator WITH auto-print enabled!
    const ticketData = buildThermalTicketHtml(type, req.body, { noAutoPrint: false });
    // In production, when sending to physical thermal printer, queue it
    enqueuePrintJob(`manual_${type}`, ticketData.html, `[Thermal Studio] 🖨️ Physical print dispatched for ${ticketData.title}`, { simulate: false, isPhysicalAllowed: true });

    res.json({
      success: true,
      message: `تم إرسال (${ticketData.title}) إلى الطابعة الحرارية بنجاح! 🖨️`,
      receiptNo: ticketData.receiptNo
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في إرسال أمر الطباعة: ' + err.message });
  }
});

// 8.9. Record Invoice Payment (Supports Single & Split Payments)
app.post('/api/financial/invoices/:id/pay', (req, res) => {
  const invoiceId = req.params.id;
  if (invoiceOperationLocks.has(invoiceId)) {
    return res.status(409).json({ success: false, code: 'OPERATION_IN_PROGRESS', message: 'عملية دفع أخرى جارية على هذه الفاتورة حالياً، يرجى الانتظار ثوانٍ قليلة.' });
  }

  invoiceOperationLocks.add(invoiceId);
  try {
    const { amount, paymentMethod, payments, referenceNumber, notes, operator, paidAt } = req.body;
    let updatedInv;
    if (Array.isArray(payments) && payments.length > 0) {
      updatedInv = dbEngine.recordPayment(invoiceId, {
        payments,
        notes,
        operator: operator || 'unidentified-operator',
        paidAt
      });
    } else {
      updatedInv = dbEngine.recordPayment(
        invoiceId,
        amount,
        paymentMethod,
        notes,
        operator || 'unidentified-operator',
        { referenceNumber, paidAt }
      );
    }
    broadcastCustomerUpdate({ id: updatedInv.invoice?.customerId || updatedInv.customerId }, { action: 'invoice-paid', invoice: updatedInv.invoice || updatedInv });
    broadcastSse({ type: 'financial-updated', action: 'payment-recorded', invoiceId });
    res.json({
      success: true,
      message: Array.isArray(payments) && payments.length > 1 ? 'تم تسجيل السداد المقسم بنجاح' : 'تم تسجيل السداد بنجاح',
      data: updatedInv.invoice || updatedInv,
      ledgerEntry: updatedInv.ledgerEntry,
      ledgerEntries: updatedInv.ledgerEntries,
      paymentRecords: updatedInv.paymentRecords
    });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'RECORD_PAYMENT_API', err.message);
    res.status(400).json({ success: false, message: err.message, error: err.message });
  } finally {
    invoiceOperationLocks.delete(invoiceId);
  }
});

// 8.10. Void Invoice
app.post('/api/financial/invoices/:id/void', (req, res) => {
  const invoiceId = req.params.id;
  if (invoiceOperationLocks.has(invoiceId)) {
    return res.status(409).json({ success: false, code: 'OPERATION_IN_PROGRESS', message: 'عملية إلغاء أخرى جارية على هذه الفاتورة حالياً، يرجى الانتظار ثوانٍ قليلة.' });
  }

  invoiceOperationLocks.add(invoiceId);
  try {
    const { reason, operator, allowRefund, refundMethod } = req.body;
    const result = dbEngine.voidInvoice(invoiceId, { reason, operator: operator || 'unidentified-operator', allowRefund, refundMethod });
    const voidedInv = result.invoice || result;
    broadcastCustomerUpdate({ id: voidedInv.customerId }, { action: 'invoice-voided', invoice: voidedInv });
    broadcastSse({ type: 'financial-updated', action: 'invoice-voided', invoiceId });
    res.json({ 
      success: true, 
      message: result.refundEntry ? 'تم إلغاء الفاتورة وتوثيق استرداد المبلغ وعكس القيود في الدفتر المالي' : 'تم إلغاء الفاتورة وتسجيل قيد الإلغاء في الدفتر المالي', 
      data: voidedInv,
      refundEntry: result.refundEntry,
      ledgerEntry: result.ledgerEntry
    });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'VOID_INVOICE_API', err.message);
    res.status(400).json({ success: false, message: err.message, error: err.message });
  } finally {
    invoiceOperationLocks.delete(invoiceId);
  }
});

// 8.11. Financial Ledger Transactions
app.get('/api/financial/ledger', (req, res) => {
  try {
    const ledger = dbEngine.getFinancialLedger(req.query);
    res.json({ success: true, data: ledger });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function resolveFinancialQueryFilters(req) {
  const q = req.query || {};
  const isIncludeTest =
    q.includeTest === 'true' ||
    q.includeTest === '1' ||
    req.headers['x-test-mode'] === 'true' ||
    (q.excludeTest !== undefined && Number(q.excludeTest) === 0);
  return {
    ...q,
    includeTest: isIncludeTest,
    excludeTest: isIncludeTest ? 0 : 1
  };
}

// 8.12. Financial Revenue Summary
app.get('/api/financial/summary', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const summary = dbEngine.getFinancialSummary({
      range: f.range || 'all',
      customDate: f.customDate || f.date,
      startDate: f.startDate,
      endDate: f.endDate,
      includeTest: f.includeTest,
      excludeTest: f.excludeTest
    });
    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.12a. Unified Financial Management Dashboard Payload
app.get('/api/financial/dashboard', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const dashboardData = dbEngine.getFinancialDashboardData({
      range: f.range || 'all',
      customDate: f.customDate || f.date,
      businessDate: f.businessDate,
      startDate: f.startDate,
      endDate: f.endDate,
      product: f.product,
      category: f.category,
      includeTest: f.includeTest,
      excludeTest: f.excludeTest
    });
    res.json({ success: true, data: dashboardData });
  } catch (err) {
    dbEngine.logError('POS_SERVER', 'ERROR', 'FINANCIAL_DASHBOARD_API', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.12b. Payment Methods Breakdown & Payments History
app.get('/api/financial/payments', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const payments = dbEngine.getPaymentsList(f);
    const breakdown = dbEngine.getPaymentMethodsBreakdown(f);
    res.json({ success: true, data: payments, breakdown });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.12c. Separate Revenue Categories & Drinks/Food Analytics
app.get('/api/financial/categories', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const categories = dbEngine.getRevenueCategoriesBreakdown(f);
    res.json({ success: true, data: categories });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/financial/drinks-food', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const analytics = dbEngine.getDrinksAndFoodAnalytics(f);
    res.json({ success: true, data: analytics });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.12d. Operational Expenses Management
app.get('/api/financial/expenses', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const expenses = dbEngine.getExpenses(f);
    res.json({ success: true, data: expenses });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/financial/expenses', (req, res) => {
  try {
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const result = dbEngine.addExpense({ ...req.body, isTest: isTestReq }, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'expense-added', expense: result.expense });
    res.json({
      success: true,
      message: 'تم تسجيل المصروف التشغيلي بنجاح',
      data: result.expense
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.delete('/api/financial/expenses/:id', (req, res) => {
  try {
    const reason = req.body?.reason || req.query?.reason || 'إلغاء إداري';
    const operator = req.body?.operator || req.query?.operator || 'admin';
    const result = dbEngine.cancelExpense(req.params.id, reason, operator);
    broadcastSse({ type: 'financial-updated', action: 'expense-cancelled', expenseId: req.params.id });
    res.json({
      success: true,
      message: 'تم إلغاء المصروف بنجاح',
      data: result
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



// 8.12e. Cash Drawer Management (إدارة الخزنة)
app.get('/api/financial/cash-drawer', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const state = dbEngine.getCashDrawerState(f);
    res.json({ success: true, data: state });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/financial/cash-drawer/opening', (req, res) => {
  try {
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const result = dbEngine.setOpeningCashBalance({ ...req.body, isTest: isTestReq }, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'cash-opening-set', cashDrawer: result.cashDrawer });
    res.json({
      success: true,
      message: 'تم حفظ الرصيد الافتتاحي للخزنة بنجاح',
      data: result.cashDrawer,
      operationId: result.operationId
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.post('/api/financial/cash-drawer/movement', (req, res) => {
  try {
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const result = dbEngine.recordCashMovement({ ...req.body, isTest: isTestReq }, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'cash-movement', cashDrawer: result.cashDrawer });
    res.json({
      success: true,
      message: req.body.type === 'CASH_OUT' ? 'تم تسجيل السحب النقدي من الخزنة بنجاح' : 'تم تسجيل الإيداع النقدي بالخزنة بنجاح',
      data: result.cashDrawer,
      operationId: result.operationId,
      ledgerId: result.ledgerId
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.post('/api/financial/cash-drawer/movement/:id/cancel', idempotencyMiddleware, (req, res) => {
  try {
    const opId = req.params.id;
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const operator = req.body.operator || req.headers['x-operator'] || 'admin';
    const result = dbEngine.cancelCashMovement(opId, { ...req.body, isTest: isTestReq }, operator);
    broadcastSse({
      type: 'financial-updated',
      action: 'cash-movement-cancelled',
      cancelledOpId: result.cancelledOpId,
      reversalOpId: result.reversalOpId,
      cashDrawer: result.cashDrawer
    });
    res.json({
      success: true,
      message: result.message,
      data: result.cashDrawer,
      cancelledOpId: result.cancelledOpId,
      reversalOpId: result.reversalOpId
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.delete('/api/financial/cash-drawer/movement/:id', (req, res) => {
  try {
    const opId = req.params.id;
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const operator = req.body.operator || req.query.operator || 'admin';
    const reason = req.body.reason || req.query.reason;
    const result = dbEngine.cancelCashMovement(opId, { ...req.body, reason, isTest: isTestReq }, operator);
    broadcastSse({
      type: 'financial-updated',
      action: 'cash-movement-cancelled',
      cancelledOpId: result.cancelledOpId,
      reversalOpId: result.reversalOpId,
      cashDrawer: result.cashDrawer
    });
    res.json({
      success: true,
      message: result.message,
      data: result.cashDrawer,
      cancelledOpId: result.cancelledOpId,
      reversalOpId: result.reversalOpId
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.post('/api/financial/cash-drawer/count-adjust', (req, res) => {
  try {
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const result = dbEngine.recordCashCountAndAdjustment({ ...req.body, isTest: isTestReq }, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'cash-adjusted', adjustment: result.adjustment });
    res.json({
      success: true,
      message: 'تم توثيق الجرد الفعلي وتسوية الخزنة بنجاح',
      data: result.cashDrawer,
      adjustment: result.adjustment
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



// 8.12e2. Financial Reconciliation Workspace (مطابقة النقدية والمدفوعات الإلكترونية)
app.get('/api/financial/reconciliation', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const bDate = f.businessDate || f.date || dbEngine.toLocalBusinessDate(new Date());
    const reconciliationData = dbEngine.getFinancialReconciliation(bDate, f);
    res.json({
      success: true,
      data: reconciliationData
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.12f. Daily Financial Closing (إغلاق يومية الخزنة)
app.get('/api/financial/daily-closing', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const bDate = f.businessDate || f.date || dbEngine.toLocalBusinessDate(new Date());
    const preview = dbEngine.getDailyClosingPreview(bDate, f);
    const history = dbEngine.getDailyClosingsHistory(f);
    res.json({
      success: true,
      data: preview,
      history
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/financial/daily-closing/close', (req, res) => {
  try {
    const isTestReq = Boolean(req.body.isTest || req.headers['x-test-mode'] === 'true');
    const result = dbEngine.submitDailyClosing({ ...req.body, isTest: isTestReq }, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'daily-closing-confirmed', closing: result.closing });
    res.json({
      success: true,
      message: `تم إغلاق يومية الخزنة لتاريخ (${result.closing.businessDate}) وحفظ التقرير المالي بنجاح`,
      data: result.closing
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



app.post('/api/financial/daily-closing/reopen', (req, res) => {
  try {
    const target = req.body.closingId || req.body.id || req.body.businessDate;
    const result = dbEngine.reopenDailyClosing(target, req.body, req.body.operator || 'admin');
    broadcastSse({ type: 'financial-updated', action: 'daily-closing-reopened', closing: result.closing });
    res.json({
      success: true,
      message: `تم إعادة فتح يومية الخزنة لتاريخ (${result.closing.businessDate}) للتصحيح بنجاح`,
      data: result.closing
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



// 8.12g. Financial Charts & Transaction Details Inspector
app.get('/api/financial/charts', (req, res) => {
  try {
    const f = resolveFinancialQueryFilters(req);
    const charts = dbEngine.getFinancialChartsData(f);
    res.json({ success: true, data: charts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/financial/transactions/:id/details', (req, res) => {
  try {
    const details = dbEngine.getTransactionDetails(req.params.id);
    if (!details || details.type === 'unknown') {
      return res.status(404).json({ success: false, message: 'السجل المالي غير موجود' });
    }
    res.json({ success: true, data: details });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.13. Append-Only System Audit Logs
app.get('/api/audit-logs', (req, res) => {
  try {
    const logs = dbEngine.getAuditLogs(req.query);
    res.json({ success: true, data: logs });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.14. System Technical Errors Diagnostics
app.get('/api/system-logs', (req, res) => {
  try {
    const errors = dbEngine.getSystemErrors(req.query);
    res.json({ success: true, data: errors });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 8.15. Safe Test Data Management
app.post('/api/admin/test-data/generate', (req, res) => {
  try {
    const custCount = Math.max(1, Math.min(20, parseInt(req.body.custCount || req.body.count) || 3));
    const sessionsPerCust = Math.max(1, Math.min(10, parseInt(req.body.sessionsPerCust) || 2));
    const operator = req.body.operator || 'admin';

    const created = dbEngine.generateSampleTestData(operator, { custCount, sessionsPerCust });
    const createdInfo = created.created || {
      customers: created.length,
      sessions: created.length * sessionsPerCust,
      invoices: created.length * sessionsPerCust,
      ledgerEntries: created.length * sessionsPerCust
    };

    res.json({
      success: true,
      message: `تم توليد ${createdInfo.customers} عملاء تجريبيين و ${createdInfo.sessions} جلسة بنجاح`,
      data: created,
      created: createdInfo
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message, error: err.message });
  }
});

app.get('/api/admin/test-data/preview', (req, res) => {
  try {
    const counts = dbEngine.getTestDataCounts();
    res.json({ success: true, data: counts });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/admin/test-data/cleanup', (req, res) => {
  try {
    const result = dbEngine.cleanupTestData(req.body.operator || 'admin');
    res.json({
      success: true,
      message: 'تم تنظيف وحذف كافة السجلات التجريبية بأمان تام',
      backupFile: result.backupFile,
      deleted: result.deleted
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post(['/api/admin/customers/archive', '/api/admin/customers/:id/archive'], (req, res) => {
  try {
    const custId = req.params.id || req.body.id;
    if (!custId) return res.status(400).json({ success: false, message: 'معرف العميل مطلوب' });
    const success = dbEngine.deleteCustomer(custId, req.body.operator || 'admin');
    res.json({ success, message: success ? 'تم أرشفة العميل بنجاح مع الاحتفاظ بسجل زياراته ومعاملاته المالية' : 'فشل في الأرشفة' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/admin/backup', (req, res) => {
  try {
    const result = dbEngine.createInstantBackup();
    res.json({
      success: true,
      message: 'تم إنشاء نسخة احتياطية فورية بنجاح',
      dbBackup: result.backupDbPath,
      data: result
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/admin/integrity-check', (req, res) => {
  try {
    const row = dbEngine.db.prepare('PRAGMA integrity_check').get();
    res.json({ success: true, integrity: row ? row.integrity_check : 'unknown' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ====================================================
// Dynamic Progressive Pricing Engine API Endpoints
// ====================================================

// 1. Get active pricing schedule & version
app.get('/api/pricing/active', (req, res) => {
  try {
    const activeVersion = dbEngine.getActivePricingVersion();
    res.json({
      success: true,
      data: activeVersion
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب التسعير النشط: ' + err.message });
  }
});

// 2. List all pricing schedules with version summaries
app.get('/api/pricing/schedules', (req, res) => {
  try {
    const schedules = dbEngine.getAllPricingSchedules();
    res.json({
      success: true,
      data: schedules
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب جداول التسعير: ' + err.message });
  }
});

// 3. Get single schedule details with all its versions
app.get('/api/pricing/schedules/:id', (req, res) => {
  try {
    const schedule = dbEngine.getPricingScheduleById(req.params.id);
    if (!schedule) {
      return res.status(404).json({ success: false, message: 'جدول التسعير غير موجود' });
    }
    res.json({
      success: true,
      data: schedule
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب بيانات جدول التسعير: ' + err.message });
  }
});

// 4. Create new pricing schedule
app.post('/api/pricing/schedules', (req, res) => {
  try {
    const { name, description, tiers, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, scope, isTest, operator } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'اسم جدول التسعير مطلوب' });
    }
    if (!tiers || !Array.isArray(tiers) || tiers.length === 0) {
      return res.status(400).json({ success: false, message: 'يجب تحديد شريحة ساعية واحدة على الأقل' });
    }

    const created = dbEngine.createPricingSchedule({
      name,
      description,
      tiers,
      postFinalTierMode,
      postFinalTierRate,
      partialHourPolicy,
      minChargePolicy,
      minChargeAmount,
      scope,
      isTest: Boolean(isTest)
    }, operator || 'admin');

    res.json({
      success: true,
      message: `تم إنشاء جدول التسعير "${created.name}" بنجاح`,
      data: created
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في إنشاء جدول التسعير: ' + err.message });
  }
});

// 5. Update pricing schedule (draft update or new immutable version)
app.put('/api/pricing/schedules/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, tiers, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, operator } = req.body;

    const updated = dbEngine.updatePricingSchedule(id, {
      name,
      description,
      tiers,
      postFinalTierMode,
      postFinalTierRate,
      partialHourPolicy,
      minChargePolicy,
      minChargeAmount
    }, operator || 'admin');

    res.json({
      success: true,
      message: `تم تحديث جدول التسعير "${updated.name}" بنجاح`,
      data: updated
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في تحديث جدول التسعير: ' + err.message });
  }
});

// 6. Delete or archive pricing schedule
app.delete('/api/pricing/schedules/:id', (req, res) => {
  try {
    const { id } = req.params;
    const result = dbEngine.deletePricingSchedule(id, req.body?.operator || 'admin');
    res.json({
      success: true,
      message: result.message,
      action: result.action
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});



// 7. Live calculation preview endpoint
app.post('/api/pricing/preview', (req, res) => {
  try {
    const { tiers, postFinalTierMode = 'repeat_last', postFinalTierRate = 25, partialHourPolicy = 'prorated', minChargePolicy = 'first_hour', minChargeAmount = 0, sampleMinutes } = req.body;

    const testVersion = {
      tiers: pricingEngine.normalizePricingTiers(tiers),
      postFinalTierMode,
      postFinalTierRate: Number(postFinalTierRate) >= 0 ? Number(postFinalTierRate) : 25,
      partialHourPolicy,
      minChargePolicy,
      minChargeAmount: Number(minChargeAmount) || 0
    };

    const defaultCheckpoints = [20, 40, 60, 80, 100, 120, 180, 240, 300, 360, 480, 720, 1440];
    const minutesToCalculate = Array.isArray(sampleMinutes) && sampleMinutes.length > 0 ? sampleMinutes : defaultCheckpoints;

    const now = new Date();
    const previews = minutesToCalculate.map(mins => {
      const start = new Date(now.getTime() - (mins * 60000));
      const calc = pricingEngine.calculateProgressiveStayCost(start, now, testVersion);
      return {
        minutes: mins,
        durationText: calc.durationText,
        timeCost: calc.timeCost,
        breakdown: calc.breakdown,
        minChargeApplied: calc.minChargeApplied
      };
    });

    res.json({
      success: true,
      data: {
        previews,
        version: testVersion
      }
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في حساب المعاينة: ' + err.message });
  }
});

// 8. Activate pricing version immediately (Mode A: New sessions only | Mode B: Reprice active)
app.post('/api/pricing/activate', (req, res) => {
  try {
    const { versionId, activeSessionsMode = 'new_only', operator, notes } = req.body;
    if (!versionId) {
      return res.status(400).json({ success: false, message: 'معرف إصدار التسعير مطلوب' });
    }

    const result = dbEngine.activatePricingVersion(
      versionId,
      activeSessionsMode,
      operator || 'admin',
      notes || 'تفعيل فوري عبر لوحة التحكم'
    );

    broadcastSse({
      type: 'pricing_updated',
      data: {
        versionId,
        scheduleName: result.version.scheduleName,
        activeSessionsMode,
        repricedCount: result.repricedCount
      }
    });

    if (result.repricedCount > 0) {
      const customers = getCustomers();
      customers.forEach(c => {
        if (c.inSpace) {
          broadcastCustomerUpdate(c, { action: 'pricing-repriced' });
        }
      });
    }

    res.json({
      success: true,
      message: `تم تفعيل جدول "${result.version.scheduleName}" (${result.version.name}) بنجاح${result.repricedCount > 0 ? ` (تم تحديث تكلفة ${result.repricedCount} جلسة نشطة)` : ''}`,
      data: result
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في تفعيل جدول التسعير: ' + err.message });
  }
});

// 9. Schedule pricing activation for future date & time
app.post('/api/pricing/schedule-activation', (req, res) => {
  try {
    const { scheduleId, versionId, scheduledFor, activeSessionsMode = 'new_only', operator, notes } = req.body;
    if (!scheduleId || !versionId || !scheduledFor) {
      return res.status(400).json({ success: false, message: 'معرف الجدول والإصدار وتاريخ الجدولة مطلوبين' });
    }

    const scheduledDate = new Date(scheduledFor);
    if (isNaN(scheduledDate.getTime())) {
      return res.status(400).json({ success: false, message: 'صيغة تاريخ الجدولة غير صحيحة' });
    }
    if (scheduledDate.getTime() <= Date.now()) {
      return res.status(400).json({ success: false, message: 'يجب اختيار موعد تفعيل مستقبلي (لاحق للوقت الحالي)' });
    }

    const result = dbEngine.schedulePricingActivation(
      scheduleId,
      versionId,
      scheduledDate.toISOString(),
      activeSessionsMode,
      operator || 'admin',
      notes
    );

    broadcastSse({
      type: 'pricing_scheduled',
      data: result
    });

    res.json({
      success: true,
      message: `تم جدولة تفعيل جدول "${result.schedule.name}" بنجاح في موعد: ${new Date(result.scheduledFor).toLocaleString('ar-EG')}`,
      data: result
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'فشل في جدولة التفعيل: ' + err.message });
  }
});

// 10. Cancel scheduled pricing activation
app.post('/api/pricing/cancel-activation', (req, res) => {
  try {
    const { activationId, operator } = req.body;
    if (!activationId) {
      return res.status(400).json({ success: false, message: 'معرف الجدولة مطلوب' });
    }

    const result = dbEngine.cancelScheduledPricingActivation(activationId, operator || 'admin');

    broadcastSse({
      type: 'pricing_activation_cancelled',
      data: { activationId }
    });

    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// 11. Get pricing activations history & audit
app.get('/api/pricing/activations', (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 50;
    const activations = dbEngine.getPricingActivations(limit);
    res.json({
      success: true,
      data: activations
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب سجلات التفعيل: ' + err.message });
  }
});

// 12. Get pricing breakdown for specific session
app.get('/api/pricing/session/:sessionId', (req, res) => {
  try {
    const details = dbEngine.getSessionPricingDetails(req.params.sessionId);
    if (!details) {
      return res.status(404).json({ success: false, message: 'الجلسة غير موجودة' });
    }
    res.json({
      success: true,
      data: details
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'فشل في جلب تفاصيل تسعير الجلسة: ' + err.message });
  }
});

// Reconcile due scheduled pricing activations on server startup
try {
  const startupActivated = dbEngine.reconcileScheduledPricingActivations('system-boot');
  if (startupActivated.length > 0) {
    console.log(`[Pricing Engine] 🚀 Startup: Reconciled ${startupActivated.length} scheduled pricing activation(s).`);
  }
} catch (e) {
  console.error('[Pricing Engine Startup Error]:', e.message);
}

// Background scheduler: check for due scheduled pricing activations every 30 seconds
const pricingSchedulerInterval = setInterval(() => {
  try {
    const activated = dbEngine.reconcileScheduledPricingActivations('cron-scheduler');
    if (activated && activated.length > 0) {
      broadcastSse({
        type: 'pricing_updated',
        data: {
          activations: activated
        }
      });
      console.log(`[Pricing Engine] ⏰ Auto-reconciled and broadcasted ${activated.length} scheduled pricing activation(s).`);
    }
  } catch (e) {
    console.error('[Pricing Scheduler Cron Error]:', e.message);
  }
}, 30000);
if (pricingSchedulerInterval && pricingSchedulerInterval.unref) {
  pricingSchedulerInterval.unref();
}

// Start Server if run directly
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`===================================================`);
    console.log(` 🚀 MIX POINT Reception POS Background Server Started`);
    console.log(` 📍 URL: http://localhost:3000`);
    console.log(` 🖨️ GDI Thermal Printing Enabled (No Garbled Symbols)`);
    console.log(` ⚡ SSE Real-Time Live UI Updates Enabled!`);
    console.log(`===================================================`);
  });
}

module.exports = {
  app,
  generateModernReceiptHtml,
  generateFinancialReprintReceiptHtml,
  generateCheckInReceiptHtml,
  generateWifiVoucherReceiptHtml,
  buildThermalTicketHtml,
  printThermalReceiptDirect,
  calculateDurationAndCost
};
