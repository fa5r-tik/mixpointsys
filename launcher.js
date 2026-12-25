/**
 * MIX POINT - Unified Master Supervisor & Sequential Launcher
 * Runs all services (WhatsApp Port 4000, POS Port 3000, Scanner Hook) in strict sequence.
 * Enforces single-instance protection, real client readiness checks, and clean shutdown.
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');
const http = require('http');

// ANSI Color Helpers
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  white: '\x1b[37m'
};

// Child Process References
let whatsappProcess = null;
let posProcess = null;
let scannerProcess = null;
let isShuttingDown = false;
let exitReadline = null;

// Root & Service Paths
const ROOT_DIR = __dirname;
const WHATSAPP_DIR = path.join(ROOT_DIR, 'whatsapp-service');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const LAUNCHER_LOCK_FILE = path.join(DATA_DIR, 'mixpoint-launcher.lock');

// Helper: Sleep
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Helper: Log with timestamp
function log(msg) {
  const ts = new Date().toLocaleTimeString();
  console.log(`[${ts}] ${msg}`);
}

// --------------------------------------------------------
// Pre-flight Process Ownership & Port Inspection
// --------------------------------------------------------

function checkExistingLauncher() {
  try {
    const cmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*launcher.js*' -and $_.ProcessId -ne ${process.pid} } | Select-Object ProcessId, CommandLine | ConvertTo-Json"`;
    const out = execSync(cmd, { encoding: 'utf8', timeout: 5000 }).trim();
    if (!out) return null;
    const parsed = JSON.parse(out);
    const procs = Array.isArray(parsed) ? parsed : [parsed];
    return procs.length > 0 ? procs[0] : null;
  } catch {
    return null;
  }
}

function getPortOwner(port) {
  try {
    const cmd = `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess"`;
    const out = execSync(cmd, { encoding: 'utf8', timeout: 5000 }).trim();
    if (!out) return null;
    const pid = parseInt(out.split(/\r?\n/)[0].trim(), 10);
    if (!pid || isNaN(pid)) return null;

    const pCmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object ProcessId, Name, CommandLine | ConvertTo-Json"`;
    const pOut = execSync(pCmd, { encoding: 'utf8', timeout: 5000 }).trim();
    if (!pOut) return { pid, name: 'Unknown', commandLine: '' };
    const parsed = JSON.parse(pOut);
    return { pid, name: parsed.Name, commandLine: parsed.CommandLine || '' };
  } catch {
    return null;
  }
}

async function verifyAndFreePortIfOwned(port, serviceLabel) {
  const owner = getPortOwner(port);
  if (!owner) return true; // Port is free

  // Check if owner belongs to MIX POINT
  const cmdLower = (owner.commandLine || '').toLowerCase();
  const isMixPoint = cmdLower.includes('mix point') ||
                     cmdLower.includes('whatsapp') ||
                     cmdLower.includes('server.js') ||
                     cmdLower.includes('launcher.js');

  if (isMixPoint) {
    log(`${C.yellow}ℹ️ Found leftover MIX POINT process on Port ${port} (${owner.name} PID ${owner.pid}). Stopping it cleanly...${C.reset}`);
    
    // If port 4000, try graceful HTTP shutdown first
    if (port === 4000) {
      try {
        await queryHttpJson('http://localhost:4000/api/shutdown', 3000);
        await sleep(1500);
      } catch {}
    }

    // If still listening, kill that specific leftover process
    if (getPortOwner(port)) {
      try {
        execSync(`taskkill /F /PID ${owner.pid} 2>nul`);
      } catch {}
      await sleep(1000);
    }

    if (!getPortOwner(port)) {
      log(`${C.green}✓ Port ${port} successfully freed.${C.reset}`);
      return true;
    }
  }

  // If port is still occupied by an UNRELATED application:
  console.log(`\n${C.bold}${C.red}======================================================${C.reset}`);
  console.log(`${C.bold}${C.red}  ❌ [ERROR] Port ${port} (${serviceLabel}) is occupied!${C.reset}`);
  console.log(`${C.bold}${C.red}======================================================${C.reset}`);
  console.log(`  Process Name: ${C.cyan}${owner.name}${C.reset} (PID: ${owner.pid})`);
  console.log(`  CommandLine : ${C.dim}${owner.commandLine}${C.reset}`);
  console.log(`  ${C.yellow}MIX POINT will NOT terminate unrelated applications.${C.reset}`);
  console.log(`  Please close the conflicting application or free Port ${port} before starting.\n`);
  return false;
}

// --------------------------------------------------------
// HTTP Status Query Helper
// --------------------------------------------------------
function queryHttpJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ statusCode: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('HTTP request timeout'));
    });
  });
}

function checkHttpAlive(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// --------------------------------------------------------
// CLEAN SHUTDOWN HANDLER
// --------------------------------------------------------
async function shutdownAll(exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (exitReadline) {
    try { exitReadline.close(); } catch {}
  }

  console.log(`\n\n${C.bold}${C.red}======================================================${C.reset}`);
  console.log(`${C.bold}${C.red}  🛑 Stopping ALL MIX POINT Services & Freeing Ports...${C.reset}`);
  console.log(`${C.bold}${C.red}======================================================${C.reset}\n`);

  // 1. Gracefully stop WhatsApp Service
  console.log(`  ${C.yellow}[1/5] Stopping WhatsApp API Service (Port 4000)...${C.reset}`);
  try {
    await queryHttpJson('http://localhost:4000/api/shutdown', 3000);
    await sleep(2000);
  } catch {}

  if (whatsappProcess && !whatsappProcess.killed) {
    try {
      whatsappProcess.kill('SIGINT');
      whatsappProcess.kill('SIGKILL');
    } catch {}
  }

  // Ensure WhatsApp Puppeteer browser processes are closed
  try {
    const waBrowsersCmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('msedge.exe', 'chrome.exe', 'chromium.exe')) -and ($_.CommandLine -like '*whatsapp-service\\.wwebjs_auth*' -or $_.CommandLine -like '*\\.wwebjs_auth\\session*') } | Select-Object -ExpandProperty ProcessId"`;
    const waBrowsers = execSync(waBrowsersCmd, { encoding: 'utf8', timeout: 5000 }).trim();
    if (waBrowsers) {
      for (const bpid of waBrowsers.split(/\r?\n/)) {
        if (bpid.trim()) {
          try { execSync(`taskkill /F /PID ${bpid.trim()} 2>nul`); } catch {}
        }
      }
    }
  } catch {}

  // 2. Terminate Main POS Server
  console.log(`  ${C.yellow}[2/5] Stopping POS Reception Server (Port 3000)...${C.reset}`);
  if (posProcess && !posProcess.killed) {
    try {
      posProcess.kill('SIGINT');
      posProcess.kill('SIGKILL');
    } catch {}
  }

  // 3. Terminate Scanner Hook
  console.log(`  ${C.yellow}[3/5] Stopping Barcode Scanner Hook...${C.reset}`);
  if (scannerProcess && !scannerProcess.killed) {
    try { scannerProcess.kill(); } catch {}
  }
  try {
    const scCmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*scanner-hook*' } | Select-Object -ExpandProperty ProcessId"`;
    const scOut = execSync(scCmd, { encoding: 'utf8', timeout: 4000 }).trim();
    if (scOut) {
      for (const spid of scOut.split(/\r?\n/)) {
        if (spid.trim()) {
          try { execSync(`taskkill /F /PID ${spid.trim()} 2>nul`); } catch {}
        }
      }
    }
  } catch {}

  // 4. Close POS Kiosk Browser Windows
  console.log(`  ${C.yellow}[4/5] Closing POS Kiosk Browser Windows...${C.reset}`);
  try {
    const kioskCmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -in @('msedge.exe', 'chrome.exe', 'brave.exe')) -and ($_.CommandLine -like '*EdgePOSProfile*' -or $_.CommandLine -like '*ChromePOSProfile*' -or $_.CommandLine -like '*BravePOSProfile*') } | Select-Object -ExpandProperty ProcessId"`;
    const kOut = execSync(kioskCmd, { encoding: 'utf8', timeout: 4000 }).trim();
    if (kOut) {
      for (const kpid of kOut.split(/\r?\n/)) {
        if (kpid.trim()) {
          try { execSync(`taskkill /F /PID ${kpid.trim()} 2>nul`); } catch {}
        }
      }
    }
  } catch {}

  // 5. Clean lock files
  try {
    if (fs.existsSync(LAUNCHER_LOCK_FILE)) fs.unlinkSync(LAUNCHER_LOCK_FILE);
    const waLock = path.join(WHATSAPP_DIR, '.wwebjs_auth', 'service.lock');
    if (fs.existsSync(waLock)) fs.unlinkSync(waLock);
  } catch {}

  console.log(`\n${C.bold}${C.green}======================================================${C.reset}`);
  console.log(`${C.bold}${C.green}  ✅ All MIX POINT Services Stopped Cleanly!${C.reset}`);
  console.log(`${C.bold}${C.green}======================================================${C.reset}\n`);

  process.exit(exitCode);
}

process.on('SIGINT', () => shutdownAll(0));
process.on('SIGTERM', () => shutdownAll(0));
process.on('SIGHUP', () => shutdownAll(0));
process.on('uncaughtException', (err) => {
  console.error(`${C.red}Uncaught error in launcher:${C.reset}`, err);
  shutdownAll(1);
});

// --------------------------------------------------------
// MAIN SEQUENTIAL BOOTSTRAP SEQUENCE
// --------------------------------------------------------
async function main() {
  console.clear();
  console.log(`${C.bold}${C.cyan}`);
  console.log(` ======================================================`);
  console.log(`  🚀 MIX POINT Co-Working Space - Master Launcher`);
  console.log(`  Sequential Startup & Lifecycle Supervisor`);
  console.log(` ======================================================${C.reset}\n`);

  // Pre-check 1: Single Instance verification
  const existingLauncher = checkExistingLauncher();
  if (existingLauncher) {
    console.log(`${C.bold}${C.red}❌ [ERROR] Another MIX POINT Master Launcher is already running (PID: ${existingLauncher.ProcessId})!${C.reset}`);
    console.log(`   To restart the project, please run stop-all.bat first, or close the existing console window.\n`);
    process.exit(1);
  }

  // Pre-check 2: Ensure data directory and write launcher lock
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(LAUNCHER_LOCK_FILE, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }), 'utf8');

  // Pre-check 3: Verify system storage and database files
  const custFile = path.join(DATA_DIR, 'customers.json');
  if (!fs.existsSync(custFile)) fs.writeFileSync(custFile, '[]', 'utf8');

  const wifiFile = path.join(DATA_DIR, 'wifi_codes.json');
  if (!fs.existsSync(wifiFile)) fs.writeFileSync(wifiFile, '[]', 'utf8');

  const barcodesDir = path.join(DATA_DIR, 'barcodes');
  if (!fs.existsSync(barcodesDir)) fs.mkdirSync(barcodesDir, { recursive: true });

  // Pre-check 4: Verify Ports 3000 and 4000 are available
  const p4000Ok = await verifyAndFreePortIfOwned(4000, 'WhatsApp Service');
  if (!p4000Ok) {
    await shutdownAll(1);
    return;
  }
  const p3000Ok = await verifyAndFreePortIfOwned(3000, 'POS Reception Server');
  if (!p3000Ok) {
    await shutdownAll(1);
    return;
  }

  // ----------------------------------------------------
  // STEP 1: Launch WhatsApp Service (Port 4000)
  // ----------------------------------------------------
  console.log(`${C.bold}${C.magenta}======================================================${C.reset}`);
  console.log(`${C.bold}${C.magenta} [1/4] Starting WhatsApp Service (Port 4000)...${C.reset}`);
  console.log(`${C.bold}${C.magenta}======================================================${C.reset}`);

  const sessionExists = fs.existsSync(path.join(WHATSAPP_DIR, '.wwebjs_auth', 'session'));
  if (sessionExists) {
    log(`${C.green}✓ Saved WhatsApp session detected (.wwebjs_auth/session). Auto-restoring...${C.reset}`);
  } else {
    log(`${C.yellow}ℹ️ No saved WhatsApp session. QR code will appear below for initial phone scan...${C.reset}`);
  }

  let waExited = false;
  let waExitCode = null;

  whatsappProcess = spawn(process.execPath, ['server.js'], {
    cwd: WHATSAPP_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
    env: process.env
  });

  whatsappProcess.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    // High-priority QR and status messages pass cleanly
    if (text.includes('▄') || text.includes('█') || text.includes('SCAN THIS QR') || text.includes('READY') || text.includes('Authenticated')) {
      process.stdout.write(text);
    } else {
      process.stdout.write(`${C.dim}[WhatsApp] ${text}${C.reset}`);
    }
  });

  whatsappProcess.stderr.on('data', (chunk) => {
    const errText = chunk.toString();
    if (!errText.includes('Debugger') && !errText.includes('ExperimentalWarning')) {
      process.stderr.write(`${C.yellow}[WhatsApp Notice] ${errText}${C.reset}`);
    }
  });

  whatsappProcess.on('exit', (code) => {
    waExited = true;
    waExitCode = code;
  });

  // Strict sequential wait: poll /api/status until ready: true
  log(`${C.cyan}⏳ Waiting for WhatsApp client to initialize and report readiness...${C.reset}`);
  const maxWaitSeconds = 180; // 3 minutes maximum timeout
  let waClientReady = false;
  let lastReportedState = '';

  for (let s = 0; s < maxWaitSeconds; s++) {
    await sleep(1000);

    if (waExited) {
      console.log(`\n${C.bold}${C.red}❌ [ERROR] WhatsApp service process exited prematurely with code ${waExitCode}!${C.reset}`);
      console.log(`   Remaining startup steps have been cancelled.\n`);
      await shutdownAll(1);
      return;
    }

    try {
      const res = await queryHttpJson('http://localhost:4000/api/status', 2000);
      if (res && res.body) {
        const { state, ready, lastError } = res.body;

        if (state === 'error') {
          console.log(`\n${C.bold}${C.red}❌ [ERROR] WhatsApp client failed with error: ${lastError || 'Unknown initialization error'}${C.reset}`);
          console.log(`   Remaining startup steps have been cancelled.\n`);
          await shutdownAll(1);
          return;
        }

        if (state !== lastReportedState) {
          lastReportedState = state;
          if (state === 'waiting_for_auth') {
            log(`${C.yellow}[WAIT] WhatsApp authentication required. Scan QR code above with phone...${C.reset}`);
          } else if (state === 'authenticating') {
            log(`${C.cyan}[WAIT] Authentication received! Loading session & chats...${C.reset}`);
          } else if (state === 'starting') {
            log(`${C.dim}[WAIT] Starting browser engine and initializing session...${C.reset}`);
          }
        }

        if (ready === true || state === 'ready') {
          waClientReady = true;
          break;
        }
      }
    } catch {
      // Service HTTP server is still spinning up
    }
  }

  if (!waClientReady) {
    console.log(`\n${C.bold}${C.red}❌ [ERROR] WhatsApp client readiness check timed out after ${maxWaitSeconds}s!${C.reset}`);
    console.log(`   Remaining startup steps have been cancelled.\n`);
    await shutdownAll(1);
    return;
  }

  console.log(`\n  ${C.bold}${C.green}✅ [SUCCESS] WhatsApp client is fully READY on Port 4000!${C.reset}\n`);

  // ----------------------------------------------------
  // STEP 2: Browser Selection Dialog (Executes ONLY after WhatsApp is READY)
  // ----------------------------------------------------
  console.log(`${C.bold}${C.blue}======================================================${C.reset}`);
  console.log(`${C.bold}${C.blue} [2/4] Select POS Cashier Browser:${C.reset}`);
  console.log(`${C.bold}${C.blue}======================================================${C.reset}`);
  console.log(`  [1] Microsoft Edge  ${C.green}(Default - Silent Kiosk Printing)${C.reset}`);
  console.log(`  [2] Google Chrome   ${C.dim}(Silent Kiosk Printing)${C.reset}`);
  console.log(`  [3] Brave Browser`);
  console.log(`  [4] Background Only ${C.dim}(No browser window)${C.reset}`);
  console.log(`${C.bold}${C.blue}------------------------------------------------------${C.reset}`);

  const browserChoice = await promptBrowserChoice(8000);
  console.log(`  ${C.cyan}✓ Selected:${C.reset} ${getBrowserLabel(browserChoice)}\n`);

  // ----------------------------------------------------
  // STEP 3: Launch POS Reception Server (Port 3000)
  // ----------------------------------------------------
  console.log(`${C.bold}${C.yellow}======================================================${C.reset}`);
  console.log(`${C.bold}${C.yellow} [3/4] Starting POS Reception Server (Port 3000)...${C.reset}`);
  console.log(`${C.bold}${C.yellow}======================================================${C.reset}`);

  let posExited = false;
  let posExitCode = null;

  posProcess = spawn(process.execPath, ['server.js'], {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
    env: process.env
  });

  posProcess.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    process.stdout.write(`${C.cyan}[POS] ${text}${C.reset}`);
  });

  posProcess.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (!text.includes('Debugger') && !text.includes('ExperimentalWarning')) {
      process.stderr.write(`${C.yellow}[POS Notice] ${text}${C.reset}`);
    }
  });

  posProcess.on('exit', (code) => {
    posExited = true;
    posExitCode = code;
  });

  // Wait for POS server to respond on Port 3000
  log(`${C.cyan}⏳ Waiting for POS server to listen on Port 3000...${C.reset}`);
  let posReady = false;
  for (let i = 0; i < 20; i++) {
    await sleep(600);
    if (posExited) {
      console.log(`\n${C.bold}${C.red}❌ [ERROR] POS Server process exited prematurely with code ${posExitCode}!${C.reset}`);
      await shutdownAll(1);
      return;
    }
    if (await checkHttpAlive('http://localhost:3000')) {
      posReady = true;
      break;
    }
  }

  if (!posReady) {
    console.log(`\n${C.bold}${C.red}❌ [ERROR] POS Reception Server failed to respond on Port 3000!${C.reset}`);
    await shutdownAll(1);
    return;
  }

  console.log(`  ${C.bold}${C.green}✅ [SUCCESS] POS Reception Server is online on Port 3000!${C.reset}\n`);

  // ----------------------------------------------------
  // STEP 4: Launch Barcode Scanner Hook & POS Screen
  // ----------------------------------------------------
  console.log(`${C.bold}${C.cyan}======================================================${C.reset}`);
  console.log(`${C.bold}${C.cyan} [4/4] Starting Barcode Scanner Hook & POS Screen...${C.reset}`);
  console.log(`${C.bold}${C.cyan}======================================================${C.reset}`);

  if (fs.existsSync(path.join(ROOT_DIR, 'scanner-hook.ps1'))) {
    scannerProcess = spawn('powershell', [
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-File', path.join(ROOT_DIR, 'scanner-hook.ps1')
    ], {
      cwd: ROOT_DIR,
      stdio: 'ignore',
      windowsHide: true
    });
    console.log(`  ${C.green}✓ USB Barcode Scanner Hook active globally${C.reset}`);
  }

  // Launch Selected Browser
  launchBrowser(browserChoice);

  // ----------------------------------------------------
  // ALL SYSTEMS ONLINE CONFIRMATION
  // ----------------------------------------------------
  console.log(`\n${C.bold}${C.green}======================================================${C.reset}`);
  console.log(`${C.bold}${C.green}  🎉 ALL SYSTEMS ONLINE & FULLY OPERATIONAL!${C.reset}`);
  console.log(`${C.bold}${C.green}  🚀 MIX POINT POS & WhatsApp Service is Ready${C.reset}`);
  console.log(`${C.bold}${C.green}======================================================${C.reset}`);
  console.log(`  ${C.bold}📍 POS Reception Screen:${C.reset}  ${C.cyan}http://localhost:3000${C.reset}`);
  console.log(`  ${C.bold}📲 WhatsApp API Service:${C.reset}  ${C.cyan}http://localhost:4000${C.reset}`);
  console.log(`  ${C.bold}🖨️ Thermal Printing:${C.reset}      ${C.green}Direct GDI (Arabic Receipt Ready)${C.reset}`);
  console.log(`  ${C.bold}🔌 USB Barcode Scanner:${C.reset}   ${C.green}Active Globally (Works anywhere)${C.reset}`);
  console.log(`${C.bold}${C.green}======================================================${C.reset}`);
  console.log(`  ${C.bold}${C.yellow}💡 To stop all services & free all ports cleanly:${C.reset}`);
  console.log(`     Press ${C.bold}[Ctrl + C]${C.reset} or type ${C.bold}[q]${C.reset} then Enter.`);
  console.log(`${C.bold}${C.green}======================================================${C.reset}\n`);

  listenForExitCommand();
}

// --------------------------------------------------------
// BROWSER SELECTION & LAUNCH HELPERS
// --------------------------------------------------------
function promptBrowserChoice(timeoutMs) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    let answered = false;
    const timer = setTimeout(() => {
      if (!answered) {
        answered = true;
        rl.close();
        console.log(`\n  ${C.dim}(Auto-selected [1] Microsoft Edge after timeout)${C.reset}`);
        resolve('1');
      }
    }, timeoutMs);

    rl.question(`  ${C.bold}Select (1/2/3/4) [Default: 1]: ${C.reset}`, (answer) => {
      if (!answered) {
        answered = true;
        clearTimeout(timer);
        rl.close();
        const trimmed = (answer || '1').trim();
        resolve(['1', '2', '3', '4'].includes(trimmed) ? trimmed : '1');
      }
    });
  });
}

function getBrowserLabel(choice) {
  switch (choice) {
    case '1': return 'Microsoft Edge (Silent Kiosk Printing)';
    case '2': return 'Google Chrome (Silent Kiosk Printing)';
    case '3': return 'Brave Browser';
    case '4': return 'Background Only (No browser window)';
    default: return 'Microsoft Edge';
  }
}

function launchBrowser(choice) {
  const url = 'http://localhost:3000';
  const tempDir = process.env.TEMP || 'C:\\Windows\\Temp';

  try {
    if (choice === '1') {
      const edgeProfile = path.join(tempDir, 'EdgePOSProfile');
      console.log(`  ${C.cyan}🌐 Opening POS Reception screen in Microsoft Edge...${C.reset}`);
      execSync(`start msedge --kiosk-printing --user-data-dir="${edgeProfile}" "${url}"`, { stdio: 'ignore' });
    } else if (choice === '2') {
      const chromeProfile = path.join(tempDir, 'ChromePOSProfile');
      console.log(`  ${C.cyan}🌐 Opening POS Reception screen in Google Chrome...${C.reset}`);
      execSync(`start chrome --kiosk-printing --user-data-dir="${chromeProfile}" "${url}"`, { stdio: 'ignore' });
    } else if (choice === '3') {
      const braveProfile = path.join(tempDir, 'BravePOSProfile');
      console.log(`  ${C.cyan}🌐 Opening POS Reception screen in Brave Browser...${C.reset}`);
      execSync(`start brave --kiosk-printing --user-data-dir="${braveProfile}" "${url}"`, { stdio: 'ignore' });
    } else {
      console.log(`  ${C.yellow}ℹ️ Skipped browser launch. Access manually at: ${url}${C.reset}`);
    }
  } catch (err) {
    console.log(`  ${C.yellow}⚠️ Could not launch browser automatically: ${err.message}${C.reset}`);
  }
}

// --------------------------------------------------------
// TERMINAL INPUT LISTENER FOR SHUTDOWN (Q key)
// --------------------------------------------------------
function listenForExitCommand() {
  exitReadline = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  exitReadline.on('line', (line) => {
    const cmd = line.trim().toLowerCase();
    if (cmd === 'q' || cmd === 'quit' || cmd === 'exit' || cmd === 'stop') {
      exitReadline.close();
      shutdownAll(0);
    }
  });
}

// Run
main().catch((err) => {
  console.error(`${C.red}Fatal Launcher Error:${C.reset}`, err);
  shutdownAll(1);
});
