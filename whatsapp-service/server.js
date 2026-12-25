require('dotenv').config();
const express = require('express');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Enable CORS for frontend and API status inquiries
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Paths & session configuration
const AUTH_DATA_PATH = path.join(__dirname, '.wwebjs_auth');
const SESSION_DIR = path.join(AUTH_DATA_PATH, 'session');
const SERVICE_LOCK_FILE = path.join(AUTH_DATA_PATH, 'service.lock');
const TEMPLATES_FILE = path.join(__dirname, 'data', 'message_templates.json');
const FAILED_MESSAGES_FILE = path.join(__dirname, 'data', 'failed_messages.json');
const UPLOADS_DIR = path.join(__dirname, 'data', 'uploads');

// Ensure data directories exist
if (!fs.existsSync(path.join(__dirname, 'data'))) fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Normalize phone numbers helper
function normalizePhoneNumber(rawPhone) {
  if (!rawPhone) return '';
  const arabicNumbers = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  let phoneStr = String(rawPhone).trim().replace(/[٠-٩]/g, d => arabicNumbers.indexOf(d));
  let phone = phoneStr.replace(/[^0-9]/g, '');
  if (phone.startsWith('002')) {
    phone = phone.substring(2);
  }
  if (phone.length === 11 && phone.startsWith('01')) {
    phone = '2' + phone;
  }
  return phone;
}

// Templates persistence helpers
function loadTemplatesFromDisk() {
  try {
    if (fs.existsSync(TEMPLATES_FILE)) {
      return JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf8'));
    }
  } catch (e) {
    console.warn('⚠️ Could not load templates:', e.message);
  }
  return [];
}

function saveTemplatesToDisk(templates) {
  try {
    fs.writeFileSync(TEMPLATES_FILE, JSON.stringify(templates, null, 2), 'utf8');
  } catch (e) {
    console.warn('⚠️ Could not save templates:', e.message);
  }
}

let messageTemplates = loadTemplatesFromDisk();

// ----------------------------------------------------
// Failed Messages & Retry Queue Helpers
// ----------------------------------------------------
function loadFailedMessagesFromDisk() {
  try {
    if (fs.existsSync(FAILED_MESSAGES_FILE)) {
      return JSON.parse(fs.readFileSync(FAILED_MESSAGES_FILE, 'utf8'));
    }
  } catch (e) {
    console.warn('⚠️ Could not load failed messages:', e.message);
  }
  return [];
}

function saveFailedMessagesToDisk(failedList) {
  try {
    const trimmed = (failedList || []).slice(0, 300);
    fs.writeFileSync(FAILED_MESSAGES_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
  } catch (e) {
    console.warn('⚠️ Could not save failed messages:', e.message);
  }
}

function recordFailedMessage({
  phone,
  customerId = null,
  customerName = null,
  triggerType = 'direct',
  templateName = null,
  message = '',
  mediaBase64 = null,
  mediaMimeType = null,
  mediaFilename = null,
  errorReason = 'Unknown error'
}) {
  try {
    const list = loadFailedMessagesFromDisk();
    const cleanPhone = normalizePhoneNumber(phone);
    const id = 'fail_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);

    let finalMediaBase64 = mediaBase64;
    let finalMimeType = mediaMimeType;
    let finalFilename = mediaFilename;

    if (!finalMediaBase64 && customerId) {
      const barcodePath = path.join(__dirname, '..', 'public', 'barcodes', `${customerId}.png`);
      if (fs.existsSync(barcodePath)) {
        try {
          finalMediaBase64 = fs.readFileSync(barcodePath).toString('base64');
          finalMimeType = 'image/png';
          finalFilename = `${customerId}.png`;
        } catch {}
      }
    }

    const entry = {
      id,
      timestamp: new Date().toISOString(),
      phone: cleanPhone || phone,
      customerId: customerId ? String(customerId) : null,
      customerName: customerName || null,
      triggerType,
      templateName,
      message,
      hasMedia: Boolean(finalMediaBase64),
      mediaBase64: finalMediaBase64,
      mediaMimeType: finalMimeType,
      mediaFilename: finalFilename,
      errorReason: String(errorReason || 'Unknown error'),
      status: 'pending',
      retryCount: 0,
      lastRetryAt: null
    };

    list.unshift(entry);
    saveFailedMessagesToDisk(list);
    console.log(`📝 [WhatsApp Failed Queue] Logged failed message for ${customerName || cleanPhone || phone} (${templateName || triggerType}) - Error: ${errorReason}`);
    return entry;
  } catch (err) {
    console.warn('⚠️ Could not record failed message:', err.message);
    return null;
  }
}

// Connection and lifecycle state
let clientState = 'starting'; // 'starting' | 'waiting_for_auth' | 'authenticating' | 'ready' | 'disconnected' | 'error' | 'destroying'
let isClientReady = false;
let lastQr = null;
let lastErrorMessage = null;
let client = null;
let isShuttingDown = false;
let clientInitAttempt = 0;

// Determine available browser executable (Edge / Chrome)
const possibleBrowserPaths = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
let executablePath = null;
for (const p of possibleBrowserPaths) {
  if (fs.existsSync(p)) {
    executablePath = p;
    break;
  }
}

// ----------------------------------------------------
// Single-Instance & Process Ownership Helpers
// ----------------------------------------------------

function runPowershellJson(psScript) {
  try {
    const fullScript = `$ProgressPreference = 'SilentlyContinue';\n${psScript}`;
    const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
    const stdout = execSync(`powershell -NoProfile -EncodedCommand ${encoded}`, { encoding: 'utf8', timeout: 6000 }).trim();
    if (!stdout) return [];
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function acquireServiceLock() {
  if (!fs.existsSync(AUTH_DATA_PATH)) {
    fs.mkdirSync(AUTH_DATA_PATH, { recursive: true });
  }

  if (fs.existsSync(SERVICE_LOCK_FILE)) {
    try {
      const content = fs.readFileSync(SERVICE_LOCK_FILE, 'utf8');
      const lockData = JSON.parse(content);
      if (lockData.pid && lockData.pid !== process.pid) {
        // Check if lockData.pid is actively running
        const checkCmd = `Get-CimInstance Win32_Process -Filter "ProcessId = ${lockData.pid}" | Select-Object -ExpandProperty ProcessId`;
        const activeProcs = runPowershellJson(checkCmd);
        if (activeProcs.length > 0 && String(activeProcs[0]) === String(lockData.pid)) {
          const cmdLineCmd = `Get-CimInstance Win32_Process -Filter "ProcessId = ${lockData.pid}" | Select-Object -ExpandProperty CommandLine`;
          const cmdLines = runPowershellJson(cmdLineCmd);
          const cmdLine = String(cmdLines[0] || '').toLowerCase();
          if (cmdLine.includes('whatsapp') || cmdLine.includes('server.js')) {
            console.error(`❌ [WhatsApp Error] Another WhatsApp service instance is already running (PID: ${lockData.pid})!`);
            clientState = 'error';
            lastErrorMessage = `Another WhatsApp service instance is already running (PID: ${lockData.pid}).`;
            process.exit(1);
          }
        }
      }
      console.log(`ℹ️ [WhatsApp Recovery] Cleared stale service lock from previous run.`);
    } catch (e) {
      // Stale or unreadable lock
    }
  }

  try {
    fs.writeFileSync(SERVICE_LOCK_FILE, JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString()
    }), 'utf8');
  } catch (err) {
    console.warn(`⚠️ [WhatsApp] Could not write service lock:`, err.message);
  }
}

function releaseServiceLock() {
  try {
    if (fs.existsSync(SERVICE_LOCK_FILE)) {
      const content = fs.readFileSync(SERVICE_LOCK_FILE, 'utf8');
      const lockData = JSON.parse(content);
      if (lockData.pid === process.pid) {
        fs.unlinkSync(SERVICE_LOCK_FILE);
      }
    }
  } catch {}
}

// Check for and cleanly handle any orphaned browser processes for our specific session
function cleanupStaleSessionBrowsers() {
  try {
    // 1. If an active client instance has a pupBrowser process, kill its entire process tree
    if (client && client.pupBrowser) {
      try {
        const proc = typeof client.pupBrowser.process === 'function' ? client.pupBrowser.process() : null;
        if (proc && proc.pid) {
          try { execSync(`taskkill /F /T /PID ${proc.pid} 2>nul`); } catch {}
        }
      } catch {}
    }

    // 2. Query all msedge/chrome/chromium processes holding our session directory
    const psScript = `Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('msedge.exe', 'chrome.exe', 'chromium.exe')) -and ($_.CommandLine -like '*whatsapp-service*' -or $_.CommandLine -like '*\\.wwebjs_auth*' -or $_.CommandLine -like '*--user-data-dir=*session*') } | Select-Object ProcessId, ParentProcessId, Name | ConvertTo-Json`;
    const procs = runPowershellJson(psScript);

    if (procs && procs.length > 0) {
      // Collect unique PIDs - when preparing a new client, ALL existing session browsers are stale
      const stalePids = Array.from(new Set(procs.map(p => p.ProcessId)));
      console.log(`🧹 [WhatsApp Recovery] Detected ${stalePids.length} stale orphaned browser process(es) holding session. Terminating cleanly...`);
      for (const pid of stalePids) {
        try {
          execSync(`taskkill /F /T /PID ${pid} 2>nul`);
        } catch {}
      }
      const end = Date.now() + 1200;
      while (Date.now() < end) {}
      console.log(`✅ [WhatsApp Recovery] Stale browser processes cleaned.`);
    }

    // 3. Clear stale lockfiles from session directory if present
    const lockFiles = [
      path.join(SESSION_DIR, 'lockfile'),
      path.join(SESSION_DIR, 'SingletonLock'),
      path.join(SESSION_DIR, 'SingletonSocket'),
      path.join(SESSION_DIR, 'SingletonCookie'),
      path.join(SESSION_DIR, 'DevToolsActivePort')
    ];

    for (const lf of lockFiles) {
      if (fs.existsSync(lf)) {
        try {
          fs.unlinkSync(lf);
          console.log(`✅ [WhatsApp Recovery] Stale lockfile cleared: ${path.basename(lf)}`);
        } catch (e) {
          // May be momentarily locked if process was just killed
        }
      }
    }
  } catch (err) {
    console.warn(`⚠️ [WhatsApp Recovery Notice] Browser check notice:`, err.message);
  }
}

// ----------------------------------------------------
// Health Check & Detached Frame Auto-Recovery
// ----------------------------------------------------

let healthCheckTimer = null;
let recoveryTimer = null;
let isRecovering = false;

function isDetachedFrameError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  return (
    msg.includes('detached Frame') ||
    msg.includes('Session closed') ||
    msg.includes('Target closed') ||
    msg.includes('Protocol error') ||
    msg.includes('Execution context was destroyed') ||
    msg.includes('Navigating frame was detached')
  );
}

function runHealthCheck() {
  if (healthCheckTimer) clearInterval(healthCheckTimer);

  healthCheckTimer = setInterval(async () => {
    if (!isClientReady || !client || isRecovering || isShuttingDown) return;

    try {
      if (!client.pupPage || client.pupPage.isClosed()) {
        console.warn('⚠️ [WhatsApp Health] Puppeteer page is closed or missing. Triggering auto-recovery...');
        triggerAutoRecovery('Page closed or missing');
        return;
      }

      // Non-intrusive lightweight heartbeat check
      const isAlive = await Promise.race([
        client.pupPage.evaluate(() => typeof window.WWebJS !== 'undefined'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Health timeout')), 6000))
      ]);

      if (!isAlive) {
        console.warn('⚠️ [WhatsApp Health] window.WWebJS is undefined in active page. Triggering recovery...');
        triggerAutoRecovery('window.WWebJS undefined');
      }
    } catch (err) {
      if (isDetachedFrameError(err)) {
        console.warn(`⚠️ [WhatsApp Health] Detached Frame detected during periodic health check: ${err.message}`);
        triggerAutoRecovery(`Health check detached frame: ${err.message}`);
      }
    }
  }, 2 * 60 * 1000); // Check every 2 minutes
}

async function triggerAutoRecovery(reason = 'Unknown') {
  if (isRecovering || isShuttingDown) return;
  isRecovering = true;
  isClientReady = false;
  clientState = 'recovering';
  lastErrorMessage = `Auto-recovery in progress: ${reason}`;
  console.warn(`🔄 [WhatsApp Recovery] Initiating auto-recovery (Reason: ${reason})...`);

  if (healthCheckTimer) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }

  if (recoveryTimer) clearTimeout(recoveryTimer);

  recoveryTimer = setTimeout(async () => {
    try {
      if (client) {
        console.log('⏳ [WhatsApp Recovery] Destroying old client session safely...');
        try {
          await Promise.race([
            client.destroy(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('destroy timeout')), 6000))
          ]);
        } catch (e) {
          console.warn('⚠️ [WhatsApp Recovery] Client destroy notice:', e.message);
        }
        client = null;
      }

      cleanupStaleSessionBrowsers();

      console.log('🔄 [WhatsApp Recovery] Re-initializing WhatsApp client...');
      initWhatsAppClient();
    } catch (err) {
      console.error('❌ [WhatsApp Recovery Error]:', err.message);
      clientState = 'error';
      lastErrorMessage = err.message;
    } finally {
      isRecovering = false;
    }
  }, 1000);
}

// ----------------------------------------------------
// Initialize WhatsApp Web Client
// ----------------------------------------------------
function initWhatsAppClient() {
  if (client) {
    try {
      client.destroy().catch(() => {});
    } catch {}
    client = null;
  }

  clientInitAttempt++;
  clientState = 'starting';
  isClientReady = false;
  lastErrorMessage = null;

  // Clean any stale browser processes before starting Puppeteer
  cleanupStaleSessionBrowsers();

  console.log(`⏳ Initializing WhatsApp Web Client (Attempt #${clientInitAttempt})...`);

  client = new Client({
    authStrategy: new LocalAuth({
      dataPath: AUTH_DATA_PATH
    }),
    authTimeoutMs: 60000,
    qrMaxRetries: 5,
    takeoverOnConflict: true,
    puppeteer: {
      headless: true,
      protocolTimeout: 90000,
      timeout: 60000,
      ...(executablePath ? { executablePath } : {}),
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--disable-gpu',
        '--disable-software-rasterizer',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-breakpad',
        '--disable-component-update',
        '--disable-default-apps',
        '--disable-domain-reliability',
        '--disable-features=IsolateOrigins,site-per-process,TranslateUI',
        '--disable-hang-monitor',
        '--disable-ipc-flooding-protection',
        '--disable-popup-blocking',
        '--disable-prompt-on-repost',
        '--disable-renderer-backgrounding',
        '--disable-sync',
        '--metrics-recording-only',
        '--no-default-browser-check',
        '--password-store=basic',
        '--use-mock-keychain',
        '--js-flags=--max-old-space-size=512'
      ]
    }
  });

  client.on('qr', (qr) => {
    lastQr = qr;
    clientState = 'waiting_for_auth';
    isClientReady = false;
    console.log('\n======================================================');
    console.log(' 📲 SCAN THIS QR CODE WITH YOUR WHATSAPP APP:');
    console.log('======================================================\n');
    qrcode.generate(qr, { small: true });
    console.log('\n======================================================\n');
  });

  client.on('authenticated', () => {
    clientState = 'authenticating';
    console.log('✅ [WhatsApp] Session Authenticated Successfully!');
  });

  client.on('loading_screen', (percent, message) => {
    console.log(`[${new Date().toLocaleTimeString()}] [WAIT] Loading: ${percent}% - ${message}`);
  });

  client.on('auth_failure', (msg) => {
    clientState = 'error';
    lastErrorMessage = `Authentication failure: ${msg}`;
    isClientReady = false;
    console.error('❌ [WhatsApp] Authentication Failure:', msg);
    console.log('ℹ️ Preserved WhatsApp session data (.wwebjs_auth).');
  });

  client.on('ready', () => {
    clientState = 'ready';
    isClientReady = true;
    lastQr = null;
    lastErrorMessage = null;
    console.log('🚀 [WhatsApp] Client is READY! You can now send messages via API.');

    // Start background health check
    runHealthCheck();

    // Attach lifecycle listeners to catch detached frame or page crashes early
    if (client.pupBrowser) {
      try {
        client.pupBrowser.removeAllListeners('disconnected');
        client.pupBrowser.on('disconnected', () => {
          console.warn('⚠️ [WhatsApp] Puppeteer browser disconnected.');
          triggerAutoRecovery('Browser disconnected');
        });
      } catch {}
    }

    if (client.pupPage) {
      try {
        client.pupPage.removeAllListeners('error');
        client.pupPage.on('error', (err) => {
          console.warn('⚠️ [WhatsApp] Puppeteer page error/crash:', err.message);
          triggerAutoRecovery(`Page error: ${err.message}`);
        });

        client.pupPage.removeAllListeners('close');
        client.pupPage.on('close', () => {
          console.warn('⚠️ [WhatsApp] Puppeteer page was closed.');
          triggerAutoRecovery('Page closed');
        });
      } catch {}
    }
  });

  client.on('disconnected', async (reason) => {
    console.warn('⚠️ [WhatsApp] Disconnected:', reason);
    clientState = 'disconnected';
    isClientReady = false;

    if (healthCheckTimer) {
      clearInterval(healthCheckTimer);
      healthCheckTimer = null;
    }

    if (!isShuttingDown) {
      console.log('🔄 [WhatsApp] Reconnecting client in 5 seconds...');
      setTimeout(() => {
        if (!isShuttingDown) {
          initWhatsAppClient();
        }
      }, 5000);
    }
  });

  const initStart = Date.now();
  client.initialize().then(() => {
    const elapsed = ((Date.now() - initStart) / 1000).toFixed(1);
    console.log(`⚡ [WhatsApp] Client initialized in ${elapsed}s`);
  }).catch((err) => {
    clientState = 'error';
    lastErrorMessage = err.message || 'Unknown initialization error';
    console.error('❌ Failed to initialize WhatsApp client:', lastErrorMessage);
    console.log('ℹ️ Preserved WhatsApp session data (.wwebjs_auth).');

    // Never exit the process! Retry client initialization with a graceful delay.
    if (!isShuttingDown) {
      console.log('🔄 [WhatsApp] Will retry client initialization in 10 seconds...');
      setTimeout(() => {
        if (!isShuttingDown && !isClientReady) {
          initWhatsAppClient();
        }
      }, 10000);
    }
  });
}

// ----------------------------------------------------
// ----------------------------------------------------
// API Endpoints
// ----------------------------------------------------

// 1. Status API: GET /api/status (and alias /status)
function getStatusPayload() {
  const failedList = loadFailedMessagesFromDisk();
  const pendingFailedCount = failedList.filter(m => m.status === 'pending').length;

  return {
    status: isClientReady ? 'connected' : 'disconnected',
    state: clientState,
    ready: isClientReady,
    authenticated: ['authenticating', 'ready'].includes(clientState),
    hasSavedSession: fs.existsSync(SESSION_DIR),
    lastError: lastErrorMessage,
    qr: clientState === 'waiting_for_auth' ? lastQr : null,
    pid: process.pid,
    uptime: Math.round(process.uptime()),
    pendingFailedCount
  };
}

app.get('/api/status', (req, res) => {
  res.json(getStatusPayload());
});

app.get('/status', (req, res) => {
  res.json(getStatusPayload());
});

const DIRECT_SEND_ONCE_LOG_FILE = path.join(__dirname, 'data', 'direct_send_once_log.json');
function getDirectSendOnceLog() {
  try {
    if (fs.existsSync(DIRECT_SEND_ONCE_LOG_FILE)) {
      return JSON.parse(fs.readFileSync(DIRECT_SEND_ONCE_LOG_FILE, 'utf8'));
    }
  } catch {}
  return [];
}
function recordDirectSendOnce(cleanPhone) {
  try {
    const list = getDirectSendOnceLog();
    if (!list.includes(cleanPhone)) {
      list.push(cleanPhone);
      fs.writeFileSync(DIRECT_SEND_ONCE_LOG_FILE, JSON.stringify(list, null, 2), 'utf8');
    }
  } catch {}
}

// 2. Send Message API: POST /api/send
app.post('/api/send', async (req, res) => {
  const { phone, message, mediaBase64, mediaMimeType, mediaFilename, sendOnce, customerId, customerName } = req.body;
  const cleanPhone = normalizePhoneNumber(phone);

  try {
    if (!phone || !message) {
      return res.status(400).json({
        success: false,
        message: "Both 'phone' and 'message' are required."
      });
    }

    if (!isClientReady || !client) {
      recordFailedMessage({
        phone: cleanPhone || phone,
        customerId,
        customerName,
        message,
        mediaBase64,
        mediaMimeType,
        mediaFilename,
        triggerType: 'direct',
        errorReason: 'خدمة الواتساب غير متصلة حالياً'
      });
      return res.status(503).json({
        success: false,
        state: clientState,
        message: "WhatsApp client is not connected yet. Please wait or scan the QR code first."
      });
    }

    if (!cleanPhone || cleanPhone.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Invalid phone number format. Use international format like 2010xxxxxxxx."
      });
    }

    // Check "Send once only" rule for direct send
    if (sendOnce) {
      const sentList = getDirectSendOnceLog();
      if (sentList.includes(cleanPhone)) {
        console.log(`[WhatsApp API] ⏭️ Skipped sending to ${cleanPhone} ('sendOnce' is enabled and number has already received message).`);
        return res.json({
          success: true,
          skipped: true,
          message: "تم تخطي الإرسال - خيار 'إرسال مرة واحدة فقط' مفعّل وقد تم الإرسال لهذا الرقم مسبقاً",
          phone: cleanPhone
        });
      }
    }

    const chatId = `${cleanPhone}@c.us`;

    try {
      const isRegistered = await client.isRegisteredUser(chatId);
      if (!isRegistered) {
        console.warn(`[WhatsApp API] ⚠️ Number ${cleanPhone} is not registered on WhatsApp.`);
        recordFailedMessage({
          phone: cleanPhone,
          customerId,
          customerName,
          message,
          mediaBase64,
          mediaMimeType,
          mediaFilename,
          triggerType: 'direct',
          errorReason: 'الرقم غير مسجل على واتساب'
        });
        return res.status(400).json({
          success: false,
          message: "هذا الرقم غير مسجل على واتساب، تأكد من صحة الرقم."
        });
      }
    } catch (checkErr) {
      console.warn(`[WhatsApp API] Could not verify if number is registered:`, checkErr.message);
      if (isDetachedFrameError(checkErr)) {
        triggerAutoRecovery(checkErr.message);
        recordFailedMessage({
          phone: cleanPhone,
          customerId,
          customerName,
          message,
          mediaBase64,
          mediaMimeType,
          mediaFilename,
          triggerType: 'direct',
          errorReason: checkErr.message
        });
        return res.status(503).json({
          success: false,
          recovering: true,
          message: "حدثت إعادة مزامنة لجلسة الواتساب (Detached Frame)، جاري استعادة الاتصال تلقائياً خلال لحظات..."
        });
      }
    }

    if (mediaBase64) {
      const media = new MessageMedia(
        mediaMimeType || 'image/png',
        mediaBase64,
        mediaFilename || 'barcode.png'
      );
      await client.sendMessage(chatId, media, { caption: message });
    } else {
      await client.sendMessage(chatId, message);
    }

    if (sendOnce) {
      recordDirectSendOnce(cleanPhone);
    }

    console.log(`[WhatsApp API] 📨 Message sent to ${cleanPhone}: "${message.substring(0, 40)}..."`);

    return res.json({
      success: true,
      message: "Message sent successfully",
      phone: cleanPhone
    });
  } catch (err) {
    console.error('[WhatsApp API Error]:', err);
    recordFailedMessage({
      phone: cleanPhone || phone,
      customerId,
      customerName,
      message,
      mediaBase64,
      mediaMimeType,
      mediaFilename,
      triggerType: 'direct',
      errorReason: err.message || 'Unknown error'
    });
    if (isDetachedFrameError(err)) {
      triggerAutoRecovery(err.message);
      return res.status(503).json({
        success: false,
        recovering: true,
        message: "حدثت إعادة مزامنة لجلسة الواتساب (Detached Frame)، جاري استعادة الاتصال تلقائياً خلال لحظات..."
      });
    }
    return res.status(500).json({
      success: false,
      message: "Failed to send message: " + (err.message || 'Unknown error')
    });
  }
});

// 3. QR Image API: GET /api/qr-image
app.get('/api/qr-image', async (req, res) => {
  try {
    if (!lastQr) {
      return res.json({ success: false, message: 'No QR code available' });
    }
    const dataUrl = await QRCode.toDataURL(lastQr, {
      width: 300,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    });
    return res.json({ success: true, qrImageDataUrl: dataUrl });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 4. Templates CRUD API
app.get('/api/templates', (req, res) => {
  messageTemplates = loadTemplatesFromDisk();
  res.json({ success: true, templates: messageTemplates });
});

app.post('/api/templates', (req, res) => {
  try {
    const { name, type, message, order, sendMode, enabled, attachBarcode, sendOnce, mediaBase64, mediaMimeType, mediaFilename, mediaSize } = req.body;
    const id = 'tpl_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const template = {
      id, name, type, message,
      order: order || (messageTemplates.length + 1),
      sendMode: sendMode || 'with_caption',
      enabled: enabled !== false,
      attachBarcode: attachBarcode !== false,
      sendOnce: Boolean(sendOnce),
      sentLog: [],
      mediaBase64: mediaBase64 || null,
      mediaMimeType: mediaMimeType || null,
      mediaFilename: mediaFilename || null,
      mediaSize: mediaSize || 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    messageTemplates.push(template);
    saveTemplatesToDisk(messageTemplates);
    console.log(`[WhatsApp Templates] ➕ Created template: "${name}" (${type}) [sendOnce: ${template.sendOnce}]`);
    return res.json({ success: true, template });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/templates/:id', (req, res) => {
  try {
    const idx = messageTemplates.findIndex(t => t.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, message: 'Template not found' });
    const updates = req.body;
    if (updates.sendOnce !== undefined) updates.sendOnce = Boolean(updates.sendOnce);
    const updatedSentLog = updates.resetSentLog ? [] : (Array.isArray(updates.sentLog) ? updates.sentLog : (messageTemplates[idx].sentLog || []));
    messageTemplates[idx] = {
      ...messageTemplates[idx],
      ...updates,
      id: req.params.id,
      sentLog: updatedSentLog,
      updatedAt: new Date().toISOString()
    };
    saveTemplatesToDisk(messageTemplates);
    console.log(`[WhatsApp Templates] ✏️ Updated template: "${messageTemplates[idx].name}"`);
    return res.json({ success: true, template: messageTemplates[idx] });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/templates/:id/reset-log', (req, res) => {
  try {
    const idx = messageTemplates.findIndex(t => t.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, message: 'Template not found' });
    messageTemplates[idx].sentLog = [];
    messageTemplates[idx].updatedAt = new Date().toISOString();
    saveTemplatesToDisk(messageTemplates);
    console.log(`[WhatsApp Templates] 🔄 Reset sent log for: "${messageTemplates[idx].name}"`);
    return res.json({ success: true, message: 'تم تصفير سجل الإرسال بنجاح', template: messageTemplates[idx] });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/templates/:id', (req, res) => {
  try {
    const idx = messageTemplates.findIndex(t => t.id === req.params.id);
    if (idx === -1) return res.status(404).json({ success: false, message: 'Template not found' });
    const removed = messageTemplates.splice(idx, 1)[0];
    saveTemplatesToDisk(messageTemplates);
    console.log(`[WhatsApp Templates] 🗑️ Deleted template: "${removed.name}"`);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 5. Send using templates API: POST /api/send-template
app.post('/api/send-template', async (req, res) => {
  try {
    const { phone, triggerType, customerData } = req.body;
    if (!phone) return res.status(400).json({ success: false, message: 'Phone is required' });

    const cleanPhone = normalizePhoneNumber(phone);
    if (!cleanPhone || cleanPhone.length < 8) {
      return res.status(400).json({ success: false, message: 'Invalid phone number' });
    }

    const activeTemplates = messageTemplates
      .filter(t => t.enabled && t.type === (triggerType || 'on_register'))
      .sort((a, b) => (a.order || 1) - (b.order || 1));

    if (!isClientReady || !client) {
      for (const tpl of activeTemplates) {
        let msg = (tpl.message || '').replace(/\{\{(\w+)\}\}/g, (match, varName) => {
          if (customerData && customerData[varName] !== undefined && customerData[varName] !== null) return customerData[varName];
          return match;
        });
        recordFailedMessage({
          phone: cleanPhone,
          customerId: customerData?.id,
          customerName: customerData?.name,
          triggerType: triggerType || 'on_register',
          templateName: tpl.name,
          message: msg,
          mediaBase64: (tpl.attachBarcode !== false && customerData?.barcodeBase64) || tpl.mediaBase64 || null,
          mediaMimeType: (tpl.attachBarcode !== false && customerData?.barcodeBase64) ? 'image/png' : tpl.mediaMimeType,
          mediaFilename: (tpl.attachBarcode !== false && customerData?.barcodeBase64) ? `${customerData.id || 'barcode'}.png` : tpl.mediaFilename,
          errorReason: 'خدمة الواتساب غير متصلة حالياً'
        });
      }
      return res.status(503).json({ success: false, message: 'WhatsApp client is not ready' });
    }

    const chatId = `${cleanPhone}@c.us`;

    if (!activeTemplates.length) {
      return res.json({ success: true, message: 'No active templates for this trigger', sentCount: 0 });
    }

    let sentCount = 0;
    let skippedOnceCount = 0;
    for (const tpl of activeTemplates) {
      let msg = '';
      let media = null;
      try {
        // Check "Send once only" rule
        if (tpl.sendOnce) {
          const sentLog = Array.isArray(tpl.sentLog) ? tpl.sentLog : [];
          const custId = customerData && customerData.id ? String(customerData.id) : null;
          const isAlreadySent = sentLog.includes(cleanPhone) || (custId && sentLog.includes(custId));

          if (isAlreadySent) {
            console.log(`[WhatsApp Templates] ⏭️ Skipped template "${tpl.name}" for ${cleanPhone} (Send once only rule - already sent).`);
            skippedOnceCount++;
            continue;
          }
        }

        // Replace variables in message
        msg = (tpl.message || '').replace(/\{\{(\w+)\}\}/g, (match, varName) => {
          if (customerData && customerData[varName] !== undefined && customerData[varName] !== null) return customerData[varName];
          if (varName === 'date') return new Date().toLocaleDateString('ar-EG');
          if (varName === 'time') return new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
          return match;
        });

        const hasMedia = tpl.mediaBase64 && tpl.mediaMimeType;
        if (hasMedia) {
          media = new MessageMedia(tpl.mediaMimeType, tpl.mediaBase64, tpl.mediaFilename || 'file');
        } else if (tpl.attachBarcode !== false && customerData && customerData.barcodeBase64) {
          media = new MessageMedia('image/png', customerData.barcodeBase64, `${customerData.id || 'barcode'}.png`);
        }

        if (tpl.sendMode === 'media_only' && media) {
          await client.sendMessage(chatId, media);
        } else if (tpl.sendMode === 'separate' && media) {
          if (msg) {
            await client.sendMessage(chatId, msg);
            await new Promise(r => setTimeout(r, 600));
          }
          await client.sendMessage(chatId, media);
        } else if (tpl.sendMode === 'with_caption' && media) {
          await client.sendMessage(chatId, media, { caption: msg });
        } else if (msg) {
          await client.sendMessage(chatId, msg);
        }

        sentCount++;
        console.log(`[WhatsApp Templates] 📨 Sent template "${tpl.name}" to ${cleanPhone}`);

        // Record in sentLog if sendOnce is enabled
        if (tpl.sendOnce) {
          if (!Array.isArray(tpl.sentLog)) tpl.sentLog = [];
          if (!tpl.sentLog.includes(cleanPhone)) tpl.sentLog.push(cleanPhone);
          if (customerData && customerData.id && !tpl.sentLog.includes(String(customerData.id))) {
            tpl.sentLog.push(String(customerData.id));
          }
          saveTemplatesToDisk(messageTemplates);
        }

        await new Promise(r => setTimeout(r, 600));
      } catch (tplErr) {
        console.error(`[WhatsApp Templates] ❌ Failed to send template "${tpl.name}":`, tplErr.message);

        recordFailedMessage({
          phone: cleanPhone,
          customerId: customerData?.id,
          customerName: customerData?.name,
          triggerType: triggerType || 'on_register',
          templateName: tpl.name,
          message: msg,
          mediaBase64: (media && media.data) || (tpl.attachBarcode !== false && customerData?.barcodeBase64) || null,
          mediaMimeType: (media && media.mimetype) || (tpl.attachBarcode !== false && customerData?.barcodeBase64 ? 'image/png' : null),
          mediaFilename: (media && media.filename) || (tpl.attachBarcode !== false && customerData?.barcodeBase64 ? `${customerData.id || 'barcode'}.png` : null),
          errorReason: tplErr.message
        });

        if (isDetachedFrameError(tplErr)) {
          triggerAutoRecovery(tplErr.message);
          return res.status(503).json({
            success: false,
            recovering: true,
            sentCount,
            skippedOnceCount,
            total: activeTemplates.length,
            message: "حدثت إعادة مزامنة لجلسة الواتساب (Detached Frame)، جاري استعادة الاتصال تلقائياً خلال لحظات..."
          });
        }
      }
    }

    return res.json({ success: true, sentCount, skippedOnceCount, total: activeTemplates.length });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 6. Logout API: POST /api/logout
app.post('/api/logout', async (req, res) => {
  try {
    if (client) {
      console.log('🔌 [WhatsApp] Logout requested via API...');
      await client.logout();
      clientState = 'disconnected';
      isClientReady = false;
      lastQr = null;
      console.log('✅ [WhatsApp] Logged out successfully.');
      // Re-initialize to show QR
      setTimeout(() => {
        if (!isShuttingDown) initWhatsAppClient();
      }, 2000);
    }
    return res.json({ success: true, message: 'Logged out' });
  } catch (err) {
    console.error('❌ [WhatsApp] Logout error:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 7. Reconnect API: POST /api/reconnect
app.post('/api/reconnect', async (req, res) => {
  try {
    console.log('🔄 [WhatsApp] Reconnect requested via API...');
    triggerAutoRecovery('Manual API Reconnect');
    return res.json({ success: true, message: 'Reconnecting...' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ----------------------------------------------------
// 8. Failed Messages & Retry Queue Endpoints
// ----------------------------------------------------

app.get('/api/failed-messages', (req, res) => {
  try {
    const list = loadFailedMessagesFromDisk();
    const sanitized = list.map(item => ({
      ...item,
      mediaBase64: item.hasMedia ? '[MEDIA_ATTACHED]' : null
    }));
    const pendingCount = list.filter(m => m.status === 'pending').length;
    return res.json({
      success: true,
      total: list.length,
      pendingCount,
      messages: sanitized
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/failed-messages/:id/retry', async (req, res) => {
  try {
    if (!isClientReady || !client) {
      return res.status(503).json({
        success: false,
        message: 'خدمة الواتساب غير متصلة حالياً، يرجى الانتظار حتى اكتمال الاتصال'
      });
    }

    const list = loadFailedMessagesFromDisk();
    const idx = list.findIndex(m => m.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: 'الرسالة غير موجودة في السجل' });
    }

    const item = list[idx];
    const cleanPhone = normalizePhoneNumber(item.phone);
    const chatId = `${cleanPhone}@c.us`;

    let media = null;
    if (item.hasMedia) {
      let b64 = item.mediaBase64;
      if ((!b64 || b64 === '[MEDIA_ATTACHED]') && item.customerId) {
        const bPath = path.join(__dirname, '..', 'public', 'barcodes', `${item.customerId}.png`);
        if (fs.existsSync(bPath)) {
          b64 = fs.readFileSync(bPath).toString('base64');
        }
      }
      if (b64 && b64 !== '[MEDIA_ATTACHED]') {
        media = new MessageMedia(item.mediaMimeType || 'image/png', b64, item.mediaFilename || 'file.png');
      }
    }

    if (media && item.message) {
      await client.sendMessage(chatId, media, { caption: item.message });
    } else if (media) {
      await client.sendMessage(chatId, media);
    } else if (item.message) {
      await client.sendMessage(chatId, item.message);
    }

    item.status = 'resolved';
    item.resolvedAt = new Date().toISOString();
    item.retryCount = (item.retryCount || 0) + 1;
    saveFailedMessagesToDisk(list);

    console.log(`✅ [WhatsApp Failed Queue] Retried message successfully for ${item.customerName || cleanPhone}`);
    return res.json({ success: true, message: 'تم إرسال الرسالة بنجاح' });
  } catch (err) {
    console.error(`❌ [WhatsApp Failed Queue] Retry error:`, err.message);
    const list = loadFailedMessagesFromDisk();
    const idx = list.findIndex(m => m.id === req.params.id);
    if (idx !== -1) {
      list[idx].retryCount = (list[idx].retryCount || 0) + 1;
      list[idx].lastRetryAt = new Date().toISOString();
      list[idx].errorReason = err.message;
      saveFailedMessagesToDisk(list);
    }
    return res.status(500).json({ success: false, message: 'فشل الإرسال: ' + err.message });
  }
});

app.post('/api/failed-messages/retry-all', async (req, res) => {
  try {
    if (!isClientReady || !client) {
      return res.status(503).json({
        success: false,
        message: 'خدمة الواتساب غير متصلة حالياً'
      });
    }

    const list = loadFailedMessagesFromDisk();
    const pending = list.filter(m => m.status === 'pending');
    if (!pending.length) {
      return res.json({ success: true, message: 'لا توجد رسائل معلقة لإعادة إرسالها', retriedCount: 0 });
    }

    let retriedCount = 0;
    let failedCount = 0;

    for (const item of pending) {
      try {
        const cleanPhone = normalizePhoneNumber(item.phone);
        const chatId = `${cleanPhone}@c.us`;

        let media = null;
        if (item.hasMedia) {
          let b64 = item.mediaBase64;
          if ((!b64 || b64 === '[MEDIA_ATTACHED]') && item.customerId) {
            const bPath = path.join(__dirname, '..', 'public', 'barcodes', `${item.customerId}.png`);
            if (fs.existsSync(bPath)) {
              b64 = fs.readFileSync(bPath).toString('base64');
            }
          }
          if (b64 && b64 !== '[MEDIA_ATTACHED]') {
            media = new MessageMedia(item.mediaMimeType || 'image/png', b64, item.mediaFilename || 'file.png');
          }
        }

        if (media && item.message) {
          await client.sendMessage(chatId, media, { caption: item.message });
        } else if (media) {
          await client.sendMessage(chatId, media);
        } else if (item.message) {
          await client.sendMessage(chatId, item.message);
        }

        item.status = 'resolved';
        item.resolvedAt = new Date().toISOString();
        item.retryCount = (item.retryCount || 0) + 1;
        retriedCount++;
        await new Promise(r => setTimeout(r, 1200));
      } catch (e) {
        item.retryCount = (item.retryCount || 0) + 1;
        item.lastRetryAt = new Date().toISOString();
        item.errorReason = e.message;
        failedCount++;
      }
    }

    saveFailedMessagesToDisk(list);
    return res.json({
      success: true,
      retriedCount,
      failedCount,
      total: pending.length,
      message: `تم إعادة إرسال ${retriedCount} رسالة بنجاح (${failedCount} فشل)`
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/failed-messages/:id', (req, res) => {
  try {
    let list = loadFailedMessagesFromDisk();
    list = list.filter(m => m.id !== req.params.id);
    saveFailedMessagesToDisk(list);
    return res.json({ success: true, message: 'تم حذف الرسالة من السجل' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/failed-messages/clear', (req, res) => {
  try {
    const { onlyResolved } = req.body || {};
    let list = loadFailedMessagesFromDisk();
    if (onlyResolved) {
      list = list.filter(m => m.status === 'pending');
    } else {
      list = [];
    }
    saveFailedMessagesToDisk(list);
    return res.json({ success: true, message: 'تم مسح السجل بنجاح' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 8. Serve Dashboard: GET /dashboard
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard.html'));
});
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'dashboard.html'));
});

// 9. Graceful Shutdown Endpoint: POST /api/shutdown and GET /api/shutdown
async function gracefulShutdown(reason = 'Shutdown requested') {
  if (isShuttingDown) return;
  isShuttingDown = true;
  clientState = 'destroying';
  isClientReady = false;

  console.log(`\n🛑 [WhatsApp] Graceful shutdown initiated (${reason})...`);

  if (healthCheckTimer) {
    clearInterval(healthCheckTimer);
    healthCheckTimer = null;
  }
  if (recoveryTimer) {
    clearTimeout(recoveryTimer);
    recoveryTimer = null;
  }

  if (client) {
    try {
      console.log('⏳ [WhatsApp] Calling client.destroy() to close browser cleanly...');
      await Promise.race([
        client.destroy(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('destroy timeout')), 6000))
      ]);
      console.log('✅ [WhatsApp] Browser session closed cleanly.');
    } catch (err) {
      console.warn('⚠️ [WhatsApp] Warning during client destroy:', err.message);
    }
  }

  // Ensure no stale browser processes remain for our session
  try {
    cleanupStaleSessionBrowsers();
  } catch {}

  releaseServiceLock();
  console.log('✅ [WhatsApp] WhatsApp service stopped cleanly.');
  process.exit(0);
}

app.all('/api/shutdown', (req, res) => {
  console.log(`🛑 [WhatsApp] Shutdown requested from ${req.ip || 'local'} via ${req.method} (UA: ${req.get('user-agent') || 'none'})`);
  res.json({ success: true, message: 'Shutting down WhatsApp service gracefully' });
  setImmediate(() => gracefulShutdown('HTTP /api/shutdown'));
});

// ----------------------------------------------------
// Process Signals and Server Boot
// ----------------------------------------------------
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('exit', () => releaseServiceLock());

process.on('uncaughtException', (err) => {
  console.error('[WhatsApp Process Warning - Uncaught Exception]:', err.message);
});

process.on('unhandledRejection', (reason) => {
  console.error('[WhatsApp Process Warning - Unhandled Rejection]:', (reason && reason.message) || reason);
});

// Start Express and initialize WhatsApp Web
acquireServiceLock();

const server = app.listen(PORT, () => {
  console.log(`======================================================`);
  console.log(` 🚀 WhatsApp API Service Running on Port ${PORT}`);
  console.log(` 📍 Dashboard:     http://localhost:${PORT}/dashboard`);
  console.log(` 📍 Health/Status: http://localhost:${PORT}/api/status`);
  console.log(` 📍 Send Endpoint: POST http://localhost:${PORT}/api/send`);
  console.log(` 📍 Templates:     ${messageTemplates.length} loaded`);
  console.log(`======================================================`);

  initWhatsAppClient();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ [WhatsApp Fatal] Port ${PORT} is already in use by another process!`);
  } else {
    console.error(`❌ [WhatsApp Fatal] Server error:`, err.message);
  }
  releaseServiceLock();
  process.exit(1);
});
