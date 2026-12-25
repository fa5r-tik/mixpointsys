/**
 * MIX POINT - Centralized Relational & Historical Persistence Engine (db.js)
 * Powered by native node:sqlite (Node.js v24+) with ACID Transactions,
 * Append-Only Audit Logging, Double-Entry Financial Ledger & Automatic JSON Sync.
 */

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const pricingEngine = require('./pricing-engine.js');

// Data directory is configurable so tests can run against an isolated copy.
// MIXPOINT_DATA_DIR overrides the default; MIXPOINT_TEST_MODE=true refuses to use the production directory.
const PRODUCTION_DATA_DIR = path.join(__dirname, 'data');
const DATA_DIR = process.env.MIXPOINT_DATA_DIR ? path.resolve(process.env.MIXPOINT_DATA_DIR) : PRODUCTION_DATA_DIR;
if (process.env.MIXPOINT_TEST_MODE === 'true' && path.resolve(DATA_DIR) === path.resolve(PRODUCTION_DATA_DIR)) {
  throw new Error('[db.js] Refusing to start: MIXPOINT_TEST_MODE=true but MIXPOINT_DATA_DIR points at the production data directory.');
}
const DB_PATH = path.join(DATA_DIR, 'mixpoint.db');
const CUSTOMERS_JSON_PATH = path.join(DATA_DIR, 'customers.json');
const WIFI_JSON_PATH = path.join(DATA_DIR, 'wifi_codes.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

// Initialize SQLite connection with WAL mode and foreign key constraints
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// Re-entrant transaction helper.
// - The outermost call opens BEGIN IMMEDIATE; nested calls use SAVEPOINTs, so composite
//   operations (e.g. checkout = invoice + payment) can be made atomic as a whole.
// - Side effects registered via afterCommit() (JSON file sync, etc.) run only after the
//   outermost COMMIT succeeds, and are discarded on rollback.
let txDepth = 0;
let afterCommitQueue = [];

function afterCommit(fn) {
  if (txDepth === 0) { fn(); return; }
  afterCommitQueue.push(fn);
}

function executeTransaction(fn) {
  if (txDepth > 0) {
    const sp = `sp_${txDepth}`;
    db.exec(`SAVEPOINT ${sp};`);
    txDepth++;
    try {
      const result = fn();
      txDepth--;
      db.exec(`RELEASE ${sp};`);
      return result;
    } catch (err) {
      txDepth--;
      db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp};`);
      throw err;
    }
  }

  db.exec('BEGIN IMMEDIATE;');
  txDepth = 1;
  let result;
  try {
    result = fn();
    db.exec('COMMIT;');
  } catch (err) {
    txDepth = 0;
    afterCommitQueue = [];
    customersSyncPending = false;
    wifiSyncPending = false;
    try { db.exec('ROLLBACK;'); } catch (rollbackErr) {
      console.error('[db.js] ROLLBACK failed:', rollbackErr.message);
    }
    throw err;
  }
  txDepth = 0;
  const queue = afterCommitQueue;
  afterCommitQueue = [];
  for (const job of queue) {
    try { job(); } catch (e) { console.error('[db.js] afterCommit job failed:', e.message); }
  }
  return result;
}

// ----------------------------------------------------
// Schema Definition
// ----------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT DEFAULT '',
    status TEXT DEFAULT 'active',
    balance REAL DEFAULT 0,
    qrCode TEXT NOT NULL,
    barcodeImage TEXT,
    hourlyRate REAL DEFAULT 25,
    inSpace INTEGER DEFAULT 0,
    checkInTime TEXT,
    checkInTimestamp TEXT,
    ordersJson TEXT DEFAULT '[]',
    wifiCardsCount INTEGER DEFAULT 0,
    lastWifiCode TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0,
    provenance TEXT DEFAULT 'production'
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    customerId TEXT NOT NULL REFERENCES customers(id),
    checkInTimestamp TEXT NOT NULL,
    checkOutTimestamp TEXT,
    durationMinutes INTEGER DEFAULT 0,
    durationText TEXT,
    hourlyRate REAL DEFAULT 25,
    timeCost REAL DEFAULT 0,
    wifiCardsCount INTEGER DEFAULT 1,
    wifiFee REAL DEFAULT 0,
    ordersTotal REAL DEFAULT 0,
    ordersJson TEXT DEFAULT '[]',
    subtotal REAL DEFAULT 0,
    discount REAL DEFAULT 0,
    totalCost REAL DEFAULT 0,
    status TEXT DEFAULT 'completed',
    invoiceId TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0,
    provenance TEXT DEFAULT 'production'
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    sessionId TEXT,
    customerId TEXT NOT NULL REFERENCES customers(id),
    invoiceNumber TEXT UNIQUE NOT NULL,
    billedAmount REAL NOT NULL DEFAULT 0,
    paidAmount REAL NOT NULL DEFAULT 0,
    outstandingAmount REAL NOT NULL DEFAULT 0,
    timeCost REAL DEFAULT 0,
    wifiFee REAL DEFAULT 0,
    ordersTotal REAL DEFAULT 0,
    subtotal REAL DEFAULT 0,
    discount REAL DEFAULT 0,
    status TEXT DEFAULT 'unpaid',
    paymentMethod TEXT,
    paidAt TEXT,
    voidedAt TEXT,
    voidReason TEXT,
    notes TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0,
    provenance TEXT DEFAULT 'production'
  );

  CREATE TABLE IF NOT EXISTS financial_ledger (
    id TEXT PRIMARY KEY,
    transactionType TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount REAL NOT NULL,
    customerId TEXT REFERENCES customers(id),
    sessionId TEXT,
    invoiceId TEXT,
    paymentMethod TEXT,
    description TEXT NOT NULL,
    status TEXT DEFAULT 'posted',
    sourceModule TEXT DEFAULT 'pos_checkout',
    createdAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0,
    provenance TEXT DEFAULT 'production'
  );

  CREATE TABLE IF NOT EXISTS wifi_vouchers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    used INTEGER DEFAULT 0,
    usedById TEXT,
    usedByName TEXT,
    usedByPhone TEXT,
    usedByNote TEXT,
    usedAt TEXT,
    voucherType TEXT DEFAULT 'guest',
    sessionId TEXT,
    reprintCount INTEGER DEFAULT 0,
    lastReprintAt TEXT,
    isTest INTEGER DEFAULT 0,
    provenance TEXT DEFAULT 'production'
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    outcome TEXT DEFAULT 'success',
    operator TEXT DEFAULT 'unidentified-operator',
    entityType TEXT,
    entityId TEXT,
    sessionId TEXT,
    invoiceId TEXT,
    transactionId TEXT,
    description TEXT NOT NULL,
    metadataJson TEXT DEFAULT '{}',
    isTest INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS system_errors (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    component TEXT NOT NULL,
    severity TEXT NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    detailsJson TEXT DEFAULT '{}',
    recovered INTEGER DEFAULT 1
  );

  -- Indexes for lightning fast queries
  CREATE INDEX IF NOT EXISTS idx_sessions_customer ON sessions(customerId);
  CREATE INDEX IF NOT EXISTS idx_sessions_dates ON sessions(checkInTimestamp, checkOutTimestamp);
  CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customerId);
  CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
  CREATE INDEX IF NOT EXISTS idx_ledger_customer ON financial_ledger(customerId);
  CREATE INDEX IF NOT EXISTS idx_ledger_type ON financial_ledger(transactionType);
  CREATE INDEX IF NOT EXISTS idx_ledger_created ON financial_ledger(createdAt);
  CREATE INDEX IF NOT EXISTS idx_vouchers_code ON wifi_vouchers(code);
  CREATE INDEX IF NOT EXISTS idx_vouchers_used ON wifi_vouchers(used);
  CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp);
  CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs(category);
  CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entityType, entityId);

  -- Pricing Engine Tables
  CREATE TABLE IF NOT EXISTS pricing_schedules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    status TEXT DEFAULT 'draft',
    currentVersionId TEXT,
    scope TEXT DEFAULT 'all',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS pricing_versions (
    id TEXT PRIMARY KEY,
    scheduleId TEXT NOT NULL,
    versionNumber INTEGER NOT NULL,
    name TEXT,
    tiersJson TEXT NOT NULL,
    postFinalTierMode TEXT DEFAULT 'repeat_last',
    postFinalTierRate REAL DEFAULT 25,
    partialHourPolicy TEXT DEFAULT 'prorated',
    minChargePolicy TEXT DEFAULT 'first_hour',
    minChargeAmount REAL DEFAULT 0,
    effectiveFrom TEXT,
    effectiveTo TEXT,
    status TEXT DEFAULT 'draft',
    createdBy TEXT DEFAULT 'system',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    isTest INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS pricing_tiers (
    id TEXT PRIMARY KEY,
    versionId TEXT NOT NULL,
    hourNumber INTEGER NOT NULL,
    price REAL NOT NULL,
    isFree INTEGER DEFAULT 0,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pricing_activations (
    id TEXT PRIMARY KEY,
    scheduleId TEXT NOT NULL,
    versionId TEXT NOT NULL,
    scheduledFor TEXT NOT NULL,
    activatedAt TEXT,
    cancelledAt TEXT,
    status TEXT DEFAULT 'pending',
    activeSessionsMode TEXT DEFAULT 'new_only',
    repricePolicy TEXT DEFAULT 'full_session',
    operator TEXT DEFAULT 'system',
    notes TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );

  -- Indexes for pricing engine
  CREATE INDEX IF NOT EXISTS idx_pricing_sched_status ON pricing_schedules(status);
  CREATE INDEX IF NOT EXISTS idx_pricing_ver_sched ON pricing_versions(scheduleId);
  CREATE INDEX IF NOT EXISTS idx_pricing_ver_status ON pricing_versions(status);
  CREATE INDEX IF NOT EXISTS idx_pricing_tiers_ver ON pricing_tiers(versionId);
  CREATE INDEX IF NOT EXISTS idx_pricing_activations_sched ON pricing_activations(status, scheduledFor);
`);

// Safe incremental migrations for existing databases
try { db.prepare(`ALTER TABLE sessions ADD COLUMN subtotal REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE sessions ADD COLUMN discount REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE invoices ADD COLUMN subtotal REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE invoices ADD COLUMN discount REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE customers ADD COLUMN uuid TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE sessions ADD COLUMN customerUuid TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE invoices ADD COLUMN customerUuid TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN customerUuid TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE customers ADD COLUMN pendingDiscount REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE sessions ADD COLUMN pricingVersionId TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE sessions ADD COLUMN pricingBreakdownJson TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE invoices ADD COLUMN pricingVersionId TEXT`).run(); } catch (e) {}
try { db.prepare(`CREATE INDEX IF NOT EXISTS idx_customers_uuid ON customers(uuid)`).run(); } catch (e) {}
try { db.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_uuid ON sessions(customerUuid)`).run(); } catch (e) {}
try { db.prepare(`CREATE INDEX IF NOT EXISTS idx_invoices_uuid ON invoices(customerUuid)`).run(); } catch (e) {}
try { db.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_pricing ON sessions(pricingVersionId)`).run(); } catch (e) {}
try { db.prepare(`CREATE INDEX IF NOT EXISTS idx_invoices_pricing ON invoices(pricingVersionId)`).run(); } catch (e) {}
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    -- Advanced Financial Management Tables
    CREATE TABLE IF NOT EXISTS invoice_payments (
      id TEXT PRIMARY KEY,
      invoiceId TEXT NOT NULL,
      invoiceNumber TEXT,
      sessionId TEXT,
      customerId TEXT,
      ledgerId TEXT,
      amount REAL NOT NULL,
      paymentMethod TEXT NOT NULL DEFAULT 'cash',
      referenceNumber TEXT,
      status TEXT DEFAULT 'completed',
      operator TEXT DEFAULT 'local-system',
      notes TEXT,
      paidAt TEXT NOT NULL,
      businessDate TEXT NOT NULL,
      isTest INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL DEFAULT 'other',
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      paymentMethod TEXT NOT NULL DEFAULT 'cash',
      paidFromDrawer INTEGER DEFAULT 1,
      referenceNumber TEXT,
      notes TEXT,
      operator TEXT DEFAULT 'local-system',
      expenseDate TEXT NOT NULL,
      businessDate TEXT NOT NULL,
      status TEXT DEFAULT 'active',
      cancelledAt TEXT,
      cancelReason TEXT,
      ledgerId TEXT,
      cashOpId TEXT,
      isTest INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_drawer_ops (
      id TEXT PRIMARY KEY,
      businessDate TEXT NOT NULL,
      opType TEXT NOT NULL,
      direction TEXT NOT NULL,
      amount REAL NOT NULL,
      category TEXT,
      reason TEXT,
      referenceId TEXT,
      previousBalance REAL,
      newBalance REAL,
      expectedBalance REAL,
      actualCountedCash REAL,
      variance REAL,
      operator TEXT DEFAULT 'local-system',
      notes TEXT,
      status TEXT DEFAULT 'active',
      isTest INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_closings (
      id TEXT PRIMARY KEY,
      businessDate TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'closed',
      openingCashBalance REAL DEFAULT 0,
      cashPaymentsReceived REAL DEFAULT 0,
      otherCashIn REAL DEFAULT 0,
      cashRefunds REAL DEFAULT 0,
      cashWithdrawals REAL DEFAULT 0,
      cashExpenses REAL DEFAULT 0,
      cashAdjustmentsTotal REAL DEFAULT 0,
      expectedCashBalance REAL DEFAULT 0,
      actualCountedCash REAL DEFAULT 0,
      cashVariance REAL DEFAULT 0,
      varianceNotes TEXT,
      totalBilled REAL DEFAULT 0,
      totalCollected REAL DEFAULT 0,
      netCollected REAL DEFAULT 0,
      cashCollected REAL DEFAULT 0,
      instapayCollected REAL DEFAULT 0,
      bankTransferCollected REAL DEFAULT 0,
      cardCollected REAL DEFAULT 0,
      vodafoneCashCollected REAL DEFAULT 0,
      unclassifiedCollected REAL DEFAULT 0,
      otherMethodCollected REAL DEFAULT 0,
      digitalReconciliationJson TEXT DEFAULT '{}',
      sessionRevenueBilled REAL DEFAULT 0,
      drinksFoodRevenueBilled REAL DEFAULT 0,
      additionalServicesBilled REAL DEFAULT 0,
      totalDiscounts REAL DEFAULT 0,
      totalRefunds REAL DEFAULT 0,
      totalExpenses REAL DEFAULT 0,
      netRevenue REAL DEFAULT 0,
      invoicesCount INTEGER DEFAULT 0,
      ordersCount INTEGER DEFAULT 0,
      cancelledInvoicesCount INTEGER DEFAULT 0,
      cancelledOrdersCount INTEGER DEFAULT 0,
      snapshotJson TEXT DEFAULT '{}',
      closedBy TEXT DEFAULT 'admin',
      closedAt TEXT NOT NULL,
      reopenedBy TEXT,
      reopenedAt TEXT,
      reopenReason TEXT,
      reopenHistoryJson TEXT DEFAULT '[]',
      notes TEXT,
      isTest INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inv_payments_inv ON invoice_payments(invoiceId);
    CREATE INDEX IF NOT EXISTS idx_inv_payments_ledger ON invoice_payments(ledgerId);
    CREATE INDEX IF NOT EXISTS idx_inv_payments_date ON invoice_payments(paidAt);
    CREATE INDEX IF NOT EXISTS idx_inv_payments_bdate ON invoice_payments(businessDate);
    CREATE INDEX IF NOT EXISTS idx_inv_payments_method ON invoice_payments(paymentMethod);
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expenseDate);
    CREATE INDEX IF NOT EXISTS idx_expenses_bdate ON expenses(businessDate);
    CREATE INDEX IF NOT EXISTS idx_expenses_cat ON expenses(category);
    CREATE INDEX IF NOT EXISTS idx_expenses_status ON expenses(status);
    CREATE INDEX IF NOT EXISTS idx_cash_ops_bdate ON cash_drawer_ops(businessDate);
    CREATE INDEX IF NOT EXISTS idx_cash_ops_type ON cash_drawer_ops(opType);
    CREATE INDEX IF NOT EXISTS idx_cash_ops_created ON cash_drawer_ops(createdAt);
    CREATE INDEX IF NOT EXISTS idx_daily_closings_bdate ON daily_closings(businessDate);
    CREATE INDEX IF NOT EXISTS idx_daily_closings_status ON daily_closings(status);

    -- Advanced High-Performance Indexes
    CREATE INDEX IF NOT EXISTS idx_ledger_bdate ON financial_ledger(businessDate);
    CREATE INDEX IF NOT EXISTS idx_ledger_active_comp ON financial_ledger(isTest, status, createdAt);
    CREATE INDEX IF NOT EXISTS idx_inv_payments_comp ON invoice_payments(invoiceId, status);
    CREATE INDEX IF NOT EXISTS idx_expenses_comp ON expenses(businessDate, status);

    -- Idempotency storage table
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      route TEXT NOT NULL,
      statusCode INTEGER NOT NULL,
      responseJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    -- Schema migrations tracking table
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      appliedAt TEXT NOT NULL
    );
  `);
} catch (e) {
  console.error('[Financial Tables Migration Error]:', e.message);
}

try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN referenceNumber TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN category TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN businessDate TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN operator TEXT DEFAULT 'local-system'`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN metadataJson TEXT DEFAULT '{}'`).run(); } catch (e) {}

try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN bankTransferCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN cardCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN vodafoneCashCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN unclassifiedCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN digitalReconciliationJson TEXT DEFAULT '{}'`).run(); } catch (e) {}

try { db.prepare(`ALTER TABLE cash_drawer_ops ADD COLUMN cancelledAt TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE cash_drawer_ops ADD COLUMN cancelledBy TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE cash_drawer_ops ADD COLUMN cancelReason TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE cash_drawer_ops ADD COLUMN reversalOpId TEXT`).run(); } catch (e) {}

// Bootstrap default pricing schedule if empty
function bootstrapDefaultPricingSchedule() {
  try {
    const activeVersion = db.prepare("SELECT * FROM pricing_versions WHERE status = 'active' LIMIT 1").get();
    if (activeVersion) return activeVersion;

    const nowIso = new Date().toISOString();
    const scheduleId = 'sched_standard';
    const versionId = 'pv_standard_v1';
    const standardTiers = [{ hour: 1, price: 25, isFree: false }];
    const tiersJson = JSON.stringify(standardTiers);

    const existingSched = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(scheduleId);
    if (!existingSched) {
      db.prepare(`
        INSERT INTO pricing_schedules (id, name, description, status, currentVersionId, scope, createdAt, updatedAt, isTest)
        VALUES (?, ?, ?, 'active', ?, 'all', ?, ?, 0)
      `).run(
        scheduleId,
        'الجدول الافتراضي (سعر موحد)',
        'التسعير الافتراضي الموحد 25 جنيه لجميع الساعات',
        versionId,
        nowIso,
        nowIso
      );
    } else {
      db.prepare(`UPDATE pricing_schedules SET status = 'active', currentVersionId = ?, updatedAt = ? WHERE id = ?`)
        .run(versionId, nowIso, scheduleId);
    }

    const existingVersion = db.prepare("SELECT * FROM pricing_versions WHERE id = ?").get(versionId);
    if (!existingVersion) {
      db.prepare(`
        INSERT INTO pricing_versions (id, scheduleId, versionNumber, name, tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, effectiveFrom, status, createdBy, createdAt, updatedAt, isTest)
        VALUES (?, ?, 1, 'الإصدار الموحد v1', ?, 'repeat_last', 25, 'prorated', 'none', 0, ?, 'active', 'system_bootstrap', ?, ?, 0)
      `).run(
        versionId,
        scheduleId,
        tiersJson,
        nowIso,
        nowIso,
        nowIso
      );

      db.prepare(`
        INSERT INTO pricing_tiers (id, versionId, hourNumber, price, isFree, createdAt)
        VALUES (?, ?, 1, 25, 0, ?)
      `).run(`pt_${versionId}_1`, versionId, nowIso);

      db.prepare(`
        INSERT INTO pricing_activations (id, scheduleId, versionId, scheduledFor, activatedAt, status, activeSessionsMode, operator, notes, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, 'active', 'new_only', 'system_bootstrap', 'التهيئة التلقائية لنظام التسعير الموحد', ?, ?)
      `).run(`act_bootstrap_init`, scheduleId, versionId, nowIso, nowIso, nowIso, nowIso);
    } else {
      db.prepare(`UPDATE pricing_versions SET status = 'active', effectiveFrom = ? WHERE id = ?`).run(nowIso, versionId);
    }

    return db.prepare("SELECT * FROM pricing_versions WHERE id = ?").get(versionId);
  } catch (err) {
    console.error('[Pricing Bootstrap Error]:', err.message);
    return null;
  }
}
bootstrapDefaultPricingSchedule();

// ----------------------------------------------------
// Safe Atomic JSON Sync (Keeps customers.json & wifi_codes.json 100% updated)
// ----------------------------------------------------
// JSON mirrors are external side effects: inside a transaction they are deferred until COMMIT
// (and skipped on ROLLBACK), so customers.json can never reflect uncommitted/rolled-back state.
let customersSyncPending = false;
function syncCustomersJson() {
  if (txDepth > 0) {
    if (!customersSyncPending) {
      customersSyncPending = true;
      afterCommitQueue.push(() => { customersSyncPending = false; syncCustomersJsonNow(); });
    }
    return;
  }
  syncCustomersJsonNow();
}

function syncCustomersJsonNow() {
  try {
    const stmt = db.prepare(`SELECT * FROM customers WHERE status != 'archived' ORDER BY id ASC`);
    const rows = stmt.all();
    const formatted = rows.map(r => {
      let orders = [];
      try { orders = JSON.parse(r.ordersJson || '[]'); } catch (e) {}

      // Get last completed session summary if available
      let lastCheckout = null;
      const lastSessStmt = db.prepare(`SELECT * FROM sessions WHERE customerId = ? AND status = 'completed' ORDER BY checkOutTimestamp DESC LIMIT 1`);
      const lastSess = lastSessStmt.get(r.id);
      if (lastSess) {
        lastCheckout = {
          checkInTime: new Date(lastSess.checkInTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
          checkOutTime: new Date(lastSess.checkOutTimestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
          durationText: lastSess.durationText,
          durationMinutes: lastSess.durationMinutes,
          hourlyRate: lastSess.hourlyRate,
          timeCost: lastSess.timeCost,
          wifiCardsCount: lastSess.wifiCardsCount,
          extraCards: Math.max(0, lastSess.wifiCardsCount - 1),
          wifiFee: lastSess.wifiFee,
          orders: orders,
          ordersTotal: lastSess.ordersTotal,
          subtotal: lastSess.subtotal !== null && lastSess.subtotal !== undefined ? lastSess.subtotal : (lastSess.timeCost + lastSess.wifiFee + lastSess.ordersTotal),
          discount: lastSess.discount || 0,
          totalCost: lastSess.totalCost
        };
      }

      return {
        id: r.id,
        name: r.name,
        phone: r.phone,
        email: r.email || '',
        status: r.status || 'active',
        balance: Number(r.balance) || 0,
        qrCode: r.qrCode,
        barcodeImage: r.barcodeImage || null,
        inSpace: Boolean(r.inSpace),
        checkInTime: r.checkInTime || null,
        checkInTimestamp: r.checkInTimestamp || null,
        orders: orders,
        wifiCardsCount: r.wifiCardsCount || 0,
        hourlyRate: r.hourlyRate || getGlobalHourlyRate(),
        lastWifiCode: r.lastWifiCode || null,
        pendingDiscount: Number(r.pendingDiscount) || 0,
        lastCheckout: lastCheckout,
        uuid: r.uuid || null,
        isTest: Boolean(r.isTest)
      };
    });

    const tempPath = CUSTOMERS_JSON_PATH + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(formatted, null, 2), 'utf8');
    fs.copyFileSync(tempPath, CUSTOMERS_JSON_PATH);
    fs.unlinkSync(tempPath);
  } catch (err) {
    console.error('[DB Sync Error] Failed to sync customers.json:', err.message);
  }
}

let wifiSyncPending = false;
function syncWifiCodesJson() {
  if (txDepth > 0) {
    if (!wifiSyncPending) {
      wifiSyncPending = true;
      afterCommitQueue.push(() => { wifiSyncPending = false; syncWifiCodesJsonNow(); });
    }
    return;
  }
  syncWifiCodesJsonNow();
}

function syncWifiCodesJsonNow() {
  try {
    const stmt = db.prepare(`SELECT * FROM wifi_vouchers ORDER BY id ASC`);
    const rows = stmt.all();
    const formatted = rows.map(r => {
      let usedBy = null;
      if (r.usedById && r.usedById !== 'GUEST' && r.usedById !== 'EXPIRED') {
        usedBy = {
          id: r.usedById,
          name: r.usedByName || 'عميل',
          phone: r.usedByPhone || '-',
          note: r.usedByNote || undefined
        };
      } else if (r.usedByNote || r.usedByName) {
        usedBy = {
          id: r.usedById || 'GUEST',
          name: r.usedByName || r.usedByNote || 'جست خارجي',
          phone: r.usedByPhone || '-',
          note: r.usedByNote || 'جست خارجي'
        };
      }

      return {
        code: r.code,
        used: Boolean(r.used),
        usedBy: usedBy,
        usedAt: r.usedAt || null
      };
    });

    const tempPath = WIFI_JSON_PATH + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(formatted, null, 2), 'utf8');
    fs.copyFileSync(tempPath, WIFI_JSON_PATH);
    fs.unlinkSync(tempPath);
  } catch (err) {
    console.error('[DB Sync Error] Failed to sync wifi_codes.json:', err.message);
  }
}

function toLocalBusinessDate(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  if (isNaN(d.getTime())) {
    const fallback = new Date();
    return `${fallback.getFullYear()}-${String(fallback.getMonth() + 1).padStart(2, '0')}-${String(fallback.getDate()).padStart(2, '0')}`;
  }
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseLocalDayBounds(yyyyMmDd) {
  const m = String(yyyyMmDd || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const start = new Date(y, mo, d, 0, 0, 0, 0).toISOString();
  const end = new Date(y, mo, d, 23, 59, 59, 999).toISOString();
  return { startDate: start, endDate: end, businessDate: `${m[1]}-${m[2]}-${m[3]}` };
}

function resolveFinancialDateFilter(options = {}) {
  if (typeof options === 'string') {
    options = { range: options };
  }
  const range = String(options.range || options.period || 'all').trim();
  const customDate = options.customDate || options.date || null;
  const rawStart = options.startDate || null;
  const rawEnd = options.endDate || null;
  const now = new Date();
  const todayStr = toLocalBusinessDate(now);

  // 1. Explicit single customDate or range='customDate' or range='YYYY-MM-DD'
  if (customDate && /^\d{4}-\d{2}-\d{2}$/.test(String(customDate).trim())) {
    const b = parseLocalDayBounds(customDate);
    return {
      period: 'customDate',
      label: `يوم محدد (${b.businessDate})`,
      startDate: b.startDate,
      endDate: b.endDate,
      startBusinessDate: b.businessDate,
      endBusinessDate: b.businessDate
    };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(range)) {
    const b = parseLocalDayBounds(range);
    return {
      period: 'customDate',
      label: `يوم محدد (${b.businessDate})`,
      startDate: b.startDate,
      endDate: b.endDate,
      startBusinessDate: b.businessDate,
      endBusinessDate: b.businessDate
    };
  }

  // 2. Explicit customRange or startDate/endDate when range is customRange or not a preset
  if (range === 'customRange' || ((!options.range || range === 'custom') && (rawStart || rawEnd))) {
    let startIso = null;
    let endIso = null;
    let startBDate = null;
    let endBDate = null;
    if (rawStart) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(rawStart).trim())) {
        const b = parseLocalDayBounds(rawStart);
        startIso = b.startDate;
        startBDate = b.businessDate;
      } else {
        startIso = new Date(rawStart).toISOString();
        startBDate = toLocalBusinessDate(rawStart);
      }
    }
    if (rawEnd) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(rawEnd).trim())) {
        const b = parseLocalDayBounds(rawEnd);
        endIso = b.endDate;
        endBDate = b.businessDate;
      } else {
        endIso = new Date(rawEnd).toISOString();
        endBDate = toLocalBusinessDate(rawEnd);
      }
    }
    return {
      period: 'customRange',
      label: `فترة مخصصة (${startBDate || '...'} إلى ${endBDate || '...'})`,
      startDate: startIso,
      endDate: endIso,
      startBusinessDate: startBDate,
      endBusinessDate: endBDate
    };
  }

  // 3. Presets
  if (range === 'today') {
    const b = parseLocalDayBounds(todayStr);
    return {
      period: 'today',
      label: 'اليوم',
      startDate: b.startDate,
      endDate: b.endDate,
      startBusinessDate: todayStr,
      endBusinessDate: todayStr
    };
  }

  if (range === 'yesterday') {
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yestStr = toLocalBusinessDate(yest);
    const b = parseLocalDayBounds(yestStr);
    return {
      period: 'yesterday',
      label: 'أمس',
      startDate: b.startDate,
      endDate: b.endDate,
      startBusinessDate: yestStr,
      endBusinessDate: yestStr
    };
  }

  if (range === 'last7days' || range === 'week') {
    const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
    const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return {
      period: 'last7days',
      label: 'آخر 7 أيام',
      startDate: startDay.toISOString(),
      endDate: endDay.toISOString(),
      startBusinessDate: toLocalBusinessDate(startDay),
      endBusinessDate: todayStr
    };
  }

  if (range === 'last30days' || range === 'month') {
    const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 0, 0, 0, 0);
    const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return {
      period: 'last30days',
      label: 'آخر 30 يوم',
      startDate: startDay.toISOString(),
      endDate: endDay.toISOString(),
      startBusinessDate: toLocalBusinessDate(startDay),
      endBusinessDate: todayStr
    };
  }

  if (range === 'thisWeek') {
    // Saturday is start of week in Egypt (day 6 -> 0 days back; Sunday=0 -> 1 day back, etc.)
    const dow = now.getDay();
    const daysSinceSaturday = (dow + 1) % 7;
    const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceSaturday, 0, 0, 0, 0);
    const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return {
      period: 'thisWeek',
      label: 'هذا الأسبوع',
      startDate: startDay.toISOString(),
      endDate: endDay.toISOString(),
      startBusinessDate: toLocalBusinessDate(startDay),
      endBusinessDate: todayStr
    };
  }

  if (range === 'thisMonth') {
    const startDay = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const endDay = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    return {
      period: 'thisMonth',
      label: 'هذا الشهر',
      startDate: startDay.toISOString(),
      endDate: endDay.toISOString(),
      startBusinessDate: toLocalBusinessDate(startDay),
      endBusinessDate: toLocalBusinessDate(endDay)
    };
  }

  if (range === 'lastMonth' || range === 'prevMonth' || range === 'previousMonth') {
    const startDay = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const endDay = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    return {
      period: 'lastMonth',
      label: 'الشهر السابق',
      startDate: startDay.toISOString(),
      endDate: endDay.toISOString(),
      startBusinessDate: toLocalBusinessDate(startDay),
      endBusinessDate: toLocalBusinessDate(endDay)
    };
  }

  return {
    period: 'all',
    label: 'كل الأوقات',
    startDate: null,
    endDate: null,
    startBusinessDate: null,
    endBusinessDate: null
  };
}

function parseRangeToDates(range, customOptions = {}) {
  if (!range || range === 'all') {
    if (customOptions && (customOptions.customDate || customOptions.startDate || customOptions.endDate)) {
      const r = resolveFinancialDateFilter({ range, ...customOptions });
      return { startDate: r.startDate, endDate: r.endDate, startBusinessDate: r.startBusinessDate, endBusinessDate: r.endBusinessDate, period: r.period, label: r.label };
    }
    return { startDate: null, endDate: null, startBusinessDate: null, endBusinessDate: null, period: 'all', label: 'كل الأوقات' };
  }
  const resolved = resolveFinancialDateFilter(typeof range === 'object' ? range : { range, ...customOptions });
  return {
    startDate: resolved.startDate,
    endDate: resolved.endDate,
    startBusinessDate: resolved.startBusinessDate,
    endBusinessDate: resolved.endBusinessDate,
    period: resolved.period,
    label: resolved.label
  };
}

// ----------------------------------------------------
// ID Generators
// ----------------------------------------------------
function generateSessionId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  let id;
  let attempts = 0;
  do {
    const rand = Math.floor(1000 + Math.random() * 9000);
    const ms = Date.now().toString().slice(-4);
    id = `SESS-${dateStr}-${rand}-${ms}`;
    const existing = db.prepare('SELECT id FROM sessions WHERE id = ?').get(id);
    if (!existing) break;
    attempts++;
  } while (attempts < 10);
  return id;
}

function generateInvoiceId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  let id;
  let attempts = 0;
  do {
    const rand = Math.floor(1000 + Math.random() * 9000);
    const ms = Date.now().toString().slice(-4);
    id = `INV-${dateStr}-${rand}-${ms}`;
    const existing = db.prepare('SELECT id FROM invoices WHERE id = ?').get(id);
    if (!existing) break;
    attempts++;
  } while (attempts < 10);
  return id;
}

function generateTxnId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  let id;
  let attempts = 0;
  do {
    const rand = Math.floor(1000 + Math.random() * 9000);
    const ms = Date.now().toString().slice(-4);
    id = `TXN-${dateStr}-${rand}-${ms}`;
    const existing = db.prepare('SELECT id FROM financial_ledger WHERE id = ?').get(id);
    if (!existing) break;
    attempts++;
  } while (attempts < 10);
  return id;
}

function generatePaymentId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PAY-${dateStr}-${uniqueSuffix}`;
}

function generateExpenseId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  return `EXP-${dateStr}-${uniqueSuffix}`;
}

function generateCashOpId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CSH-${dateStr}-${uniqueSuffix}`;
}

function generateClosingId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  return `CLS-${dateStr}-${uniqueSuffix}`;
}

function generateAuditId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return `AUD-${dateStr}-${uniqueSuffix}`;
}

function generateErrorId() {
  const d = new Date();
  const dateStr = d.toISOString().slice(0, 10).replace(/-/g, '');
  const uniqueSuffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return `ERR-${dateStr}-${uniqueSuffix}`;
}

function normalizePaymentMethod(method) {
  if (!method || typeof method !== 'string' || !method.trim()) return 'unclassified';
  const m = method.trim().toLowerCase();
  if (['cash', 'كاش', 'نقدي', 'نقدى', 'نقد'].includes(m)) return 'cash';
  if (['instapay', 'insta_pay', 'insta-pay', 'insta', 'ipn', 'انستاباي', 'إنستاباي', 'انستا باي', 'إنستا باي', 'انستا', 'إنستا'].includes(m)) return 'instapay';
  if (['bank_transfer', 'bank_wire', 'bank-transfer', 'bank', 'banktransfer', 'wire', 'wire_transfer', 'تحويل بنكي', 'تحويل بنكى', 'تحويل', 'حساب بنكي', 'حساب بنكى', 'حوالة', 'حواله', 'بنك'].includes(m)) return 'bank_transfer';
  if (['vodafone_cash', 'vodafone', 'wallet', 'wallets', 'digital_wallet', 'orange_cash', 'etisalat_cash', 'we_pay', 'فودافون كاش', 'فودافون', 'محفظة', 'محفظه', 'محفظة إلكترونية', 'محفظه الكترونيه', 'اورانج كاش', 'أورانج كاش', 'اتصالات كاش', 'وي باي'].includes(m)) return 'vodafone_cash';
  if (['card', 'cards', 'visa', 'mastercard', 'credit', 'debit', 'بطاقة', 'بطاقه', 'فيزا', 'ماستركارد', 'بطاقة ائتمان', 'مدى'].includes(m)) return 'card';
  if (['balance', 'customer_balance', 'رصيد', 'رصيد عميل', 'رصيد العميل'].includes(m)) return 'balance';
  if (['split', 'مقسم', 'متعدد'].includes(m)) return 'split';
  if (['other', 'أخرى', 'اخرى', 'غير ذلك'].includes(m)) return 'other';
  if (['unknown', 'unclassified', 'غير مصنف', 'غير محدد'].includes(m)) return 'unclassified';
  return m;
}

// Idempotent backfill of historical PAYMENT_RECEIVED ledger entries into invoice_payments
function syncHistoricalPaymentsToTable() {
  try {
    const ledgerPayments = db.prepare(`
      SELECT l.*, i.invoiceNumber, i.status as invoiceStatus
      FROM financial_ledger l
      LEFT JOIN invoices i ON l.invoiceId = i.id
      WHERE l.transactionType = 'PAYMENT_RECEIVED'
    `).all();

    const refundedInvoiceIds = new Set(
      db.prepare(`SELECT DISTINCT invoiceId FROM financial_ledger WHERE transactionType = 'REFUND_ISSUED' AND invoiceId IS NOT NULL`).all().map(r => r.invoiceId)
    );

    const checkExisting = db.prepare(`SELECT id FROM invoice_payments WHERE ledgerId = ? LIMIT 1`);
    const insertPayment = db.prepare(`
      INSERT INTO invoice_payments (
        id, invoiceId, invoiceNumber, sessionId, customerId, ledgerId,
        amount, paymentMethod, referenceNumber, status, operator, notes,
        paidAt, businessDate, isTest, createdAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const lp of ledgerPayments) {
      if (!lp.id || !lp.invoiceId) continue;
      const exists = checkExisting.get(lp.id);
      if (exists) continue;
      const bDate = lp.businessDate || toLocalBusinessDate(lp.createdAt);
      const method = lp.paymentMethod ? normalizePaymentMethod(lp.paymentMethod) : 'unclassified';
      const status = (lp.invoiceStatus === 'voided' && refundedInvoiceIds.has(lp.invoiceId)) ? 'refunded' : 'completed';
      insertPayment.run(
        generatePaymentId(),
        lp.invoiceId,
        lp.invoiceNumber || lp.invoiceId,
        lp.sessionId || null,
        lp.customerId || null,
        lp.id,
        Number(lp.amount) || 0,
        method,
        lp.referenceNumber || null,
        status,
        lp.operator || 'local-system',
        lp.description || '',
        lp.createdAt,
        bDate,
        lp.isTest ? 1 : 0,
        lp.createdAt
      );
    }

    // Backfill businessDate on financial_ledger where NULL
    const missingBDateRows = db.prepare(`SELECT id, createdAt FROM financial_ledger WHERE businessDate IS NULL`).all();
    if (missingBDateRows.length > 0) {
      const updBDate = db.prepare(`UPDATE financial_ledger SET businessDate = ? WHERE id = ?`);
      for (const r of missingBDateRows) {
        updBDate.run(toLocalBusinessDate(r.createdAt), r.id);
      }
    }
  } catch (err) {
    console.error('[Historical Payment Sync Warning]:', err.message);
  }
}
syncHistoricalPaymentsToTable();

// ----------------------------------------------------
// Audit & Error Logging (Append-Only)
// ----------------------------------------------------
function logAudit(entry) {
  try {
    const id = generateAuditId();
    const timestamp = entry.timestamp || new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO audit_logs (id, timestamp, category, action, outcome, operator, entityType, entityId, sessionId, invoiceId, transactionId, description, metadataJson, isTest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      id,
      timestamp,
      entry.category || 'SYSTEM',
      entry.action || 'UNKNOWN',
      entry.outcome || 'success',
      entry.operator || 'local-system',
      entry.entityType || null,
      entry.entityId || null,
      entry.sessionId || null,
      entry.invoiceId || null,
      entry.transactionId || null,
      entry.description || '',
      JSON.stringify(entry.metadata || {}),
      entry.isTest ? 1 : 0
    );
    return id;
  } catch (err) {
    console.error('[Audit Log Error]:', err.message);
    return null;
  }
}

function logError(component, severity, category, message, details = {}, recovered = 1) {
  try {
    const id = generateErrorId();
    const timestamp = new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO system_errors (id, timestamp, component, severity, category, message, detailsJson, recovered)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      id,
      timestamp,
      component || 'POS_SERVER',
      severity || 'ERROR',
      category || 'GENERAL',
      message || 'Unknown error',
      JSON.stringify(details || {}),
      recovered ? 1 : 0
    );
    return id;
  } catch (err) {
    console.error('[Error Log Failure]:', err.message);
    return null;
  }
}

// ----------------------------------------------------
// Initial Migration from JSON -> SQLite (Idempotent)
// ----------------------------------------------------
function migrateLegacyJsonIfEmpty() {
  const custCount = db.prepare('SELECT COUNT(*) as count FROM customers').get().count;
  if (custCount > 0) return; // Already initialized

  console.log('🔄 Initializing SQLite database from legacy JSON files...');

  if (fs.existsSync(CUSTOMERS_JSON_PATH)) {
    try {
      const customers = JSON.parse(fs.readFileSync(CUSTOMERS_JSON_PATH, 'utf8'));
      const insertCust = db.prepare(`
        INSERT INTO customers (id, name, phone, email, status, balance, qrCode, barcodeImage, hourlyRate, inSpace, checkInTime, checkInTimestamp, ordersJson, wifiCardsCount, lastWifiCode, createdAt, updatedAt, isTest, provenance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'legacy_import')
      `);
      const insertSess = db.prepare(`
        INSERT INTO sessions (id, customerId, checkInTimestamp, checkOutTimestamp, durationMinutes, durationText, hourlyRate, timeCost, wifiCardsCount, wifiFee, ordersTotal, ordersJson, totalCost, status, invoiceId, createdAt, updatedAt, isTest, provenance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, 0, 'legacy_import')
      `);
      const insertInv = db.prepare(`
        INSERT INTO invoices (id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount, timeCost, wifiFee, ordersTotal, status, paymentMethod, paidAt, createdAt, updatedAt, isTest, provenance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', NULL, NULL, ?, ?, 0, 'legacy_import')
      `);
      const insertLedger = db.prepare(`
        INSERT INTO financial_ledger (id, transactionType, direction, amount, customerId, sessionId, invoiceId, paymentMethod, description, status, sourceModule, createdAt, isTest, provenance)
        VALUES (?, 'INVOICE_BILLED', 'DEBIT', ?, ?, ?, ?, NULL, ?, 'posted', 'legacy_import', ?, 0, 'legacy_import')
      `);

      const nowIso = new Date().toISOString();

      customers.forEach(c => {
        const createdAt = nowIso;
        insertCust.run(
          c.id,
          c.name,
          c.phone,
          c.email || '',
          c.status || 'active',
          Number(c.balance) || 0,
          c.qrCode || `MIXPOINT:${c.id}`,
          c.barcodeImage || null,
          Number(c.hourlyRate) || 25,
          c.inSpace ? 1 : 0,
          c.checkInTime || null,
          c.checkInTimestamp || null,
          JSON.stringify(c.orders || []),
          Number(c.wifiCardsCount) || 0,
          c.lastWifiCode || null,
          createdAt,
          createdAt
        );

        // Reconstruct historical session & invoice from lastCheckout if present
        if (c.lastCheckout) {
          const lc = c.lastCheckout;
          const sessId = generateSessionId();
          const invId = generateInvoiceId();
          const txnId = generateTxnId();

          // Approximate past check-in/out timestamps if not full ISO
          const checkOutIso = nowIso;
          const checkInIso = new Date(Date.now() - (Number(lc.durationMinutes) || 60) * 60000).toISOString();

          insertSess.run(
            sessId,
            c.id,
            checkInIso,
            checkOutIso,
            Number(lc.durationMinutes) || 60,
            lc.durationText || '1 ساعة',
            Number(lc.hourlyRate) || 25,
            Number(lc.timeCost) || Number(lc.hourlyRate) || 25,
            Number(lc.wifiCardsCount) || 1,
            Number(lc.wifiFee) || 0,
            Number(lc.ordersTotal) || 0,
            JSON.stringify(lc.orders || []),
            Number(lc.totalCost) || Number(lc.hourlyRate) || 25,
            invId,
            checkOutIso,
            checkOutIso
          );

          insertInv.run(
            invId,
            sessId,
            c.id,
            'REC-' + Math.floor(1000 + Math.random() * 9000),
            Number(lc.totalCost) || 25,
            0, // Billed but unrecorded payment (honest distinction)
            Number(lc.totalCost) || 25,
            Number(lc.timeCost) || 25,
            Number(lc.wifiFee) || 0,
            Number(lc.ordersTotal) || 0,
            checkOutIso,
            checkOutIso
          );

          insertLedger.run(
            txnId,
            Number(lc.totalCost) || 25,
            c.id,
            sessId,
            invId,
            `فاتورة جلسة سابقة مستوردة (${c.name})`,
            checkOutIso
          );
        }
      });
      console.log(`✅ Migrated ${customers.length} customer records into SQLite!`);
    } catch (err) {
      console.error('Migration error for customers.json:', err);
    }
  }

  // Migrate Wi-Fi codes
  if (fs.existsSync(WIFI_JSON_PATH)) {
    try {
      const wifiCodes = JSON.parse(fs.readFileSync(WIFI_JSON_PATH, 'utf8'));
      const insertWifi = db.prepare(`
        INSERT OR IGNORE INTO wifi_vouchers (code, used, usedById, usedByName, usedByPhone, usedByNote, usedAt, voucherType, isTest, provenance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'legacy_import')
      `);

      wifiCodes.forEach(w => {
        let codeStr = '';
        let used = 0;
        let usedById = null;
        let usedByName = null;
        let usedByPhone = null;
        let usedByNote = null;
        let usedAt = null;

        if (typeof w === 'string') {
          codeStr = w.trim();
        } else if (w && w.code) {
          codeStr = w.code.trim();
          used = w.used ? 1 : 0;
          usedAt = w.usedAt || null;
          if (w.usedBy) {
            if (typeof w.usedBy === 'object') {
              usedById = w.usedBy.id || null;
              usedByName = w.usedBy.name || null;
              usedByPhone = w.usedBy.phone || null;
              usedByNote = w.usedBy.note || null;
            } else {
              usedByNote = String(w.usedBy);
            }
          }
        }

        if (codeStr) {
          const voucherType = usedById && usedById.startsWith('CUST-') ? 'member' : 'guest';
          insertWifi.run(codeStr, used, usedById, usedByName, usedByPhone, usedByNote, usedAt, voucherType);
        }
      });
      console.log(`✅ Migrated ${wifiCodes.length} Wi-Fi voucher records into SQLite!`);
    } catch (err) {
      console.error('Migration error for wifi_codes.json:', err);
    }
  }

  logAudit({
    category: 'SYSTEM',
    action: 'MIGRATION_INITIALIZED',
    operator: 'local-system',
    description: 'Initial database schema and legacy data migration completed successfully.'
  });
}

// Run legacy migration if clean database
migrateLegacyJsonIfEmpty();

function getGlobalHourlyRate() {
  try {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'global_hourly_rate'").get();
    if (row && row.value) {
      const val = Number(row.value);
      if (val > 0) return val;
    }
  } catch (e) {}
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const cfg = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
      if (cfg && Number(cfg.globalHourlyRate) > 0) return Number(cfg.globalHourlyRate);
    }
  } catch (e) {}
  return 25;
}

function setGlobalHourlyRate(rate, operator = 'local-receptionist') {
  const num = Math.round(Number(rate));
  if (!num || num <= 0) throw new Error('Invalid hourly rate');
  const nowIso = new Date().toISOString();

  // 1. Update app_settings table
  db.prepare(`
    INSERT INTO app_settings (key, value, updatedAt)
    VALUES ('global_hourly_rate', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
  `).run(String(num), nowIso);

  // 2. Update settings.json
  try {
    let cfg = {};
    if (fs.existsSync(SETTINGS_PATH)) {
      try { cfg = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')); } catch {}
    }
    cfg.globalHourlyRate = num;
    cfg.updatedAt = nowIso;
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (e) {
    console.error('Error saving settings.json:', e.message);
  }

  // 3. Update all customers who are NOT currently in space
  db.prepare("UPDATE customers SET hourlyRate = ?, updatedAt = ? WHERE inSpace = 0").run(num, nowIso);

  // 4. Update standard pricing version tier if present
  try {
    const stdVersion = db.prepare("SELECT * FROM pricing_versions WHERE id = 'pv_standard_v1'").get();
    if (stdVersion) {
      const updatedTiers = [{ hour: 1, price: num, isFree: false }];
      db.prepare("UPDATE pricing_versions SET tiersJson = ?, postFinalTierRate = ?, updatedAt = ? WHERE id = 'pv_standard_v1'")
        .run(JSON.stringify(updatedTiers), num, nowIso);
    }
  } catch (e) {}

  // 5. Sync to customers.json
  syncCustomersJson();

  logAudit({
    category: 'SETTINGS',
    action: 'GLOBAL_RATE_UPDATED',
    operator,
    entityType: 'setting',
    entityId: 'global_hourly_rate',
    description: `تحديث سعر الساعة الأساسي للمكان ليكون ${num} ج/ساعة لجميع العملاء`,
    metadata: { globalHourlyRate: num }
  });

  return num;
}

// Bootstrap initial global hourly rate setting if empty
try {
  const existingSetting = db.prepare("SELECT value FROM app_settings WHERE key = 'global_hourly_rate'").get();
  if (!existingSetting) {
    const initRate = getGlobalHourlyRate();
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO app_settings (key, value, updatedAt)
      VALUES ('global_hourly_rate', ?, ?)
    `).run(String(initRate), nowIso);
    db.prepare("UPDATE customers SET hourlyRate = ? WHERE inSpace = 0").run(initRate);
    syncCustomersJson();
  }
} catch (e) {}

// ----------------------------------------------------
// Core Database Access API
// ----------------------------------------------------
module.exports = {
  db,
  executeTransaction,
  afterCommit,
  normalizePaymentMethod,
  toLocalBusinessDate,
  resolveFinancialDateFilter,
  logAudit,
  logError,
  syncCustomersJson,
  syncWifiCodesJson,
  generateSessionId,
  generateInvoiceId,
  generateTxnId,
  getGlobalHourlyRate,
  setGlobalHourlyRate,

  // --- Customers ---
  getNextAvailableCustomerId(existingCustomers = null) {
    const occupiedNumbers = new Set();

    // 1. Inspect existingCustomers parameter if provided
    if (Array.isArray(existingCustomers)) {
      for (const c of existingCustomers) {
        if (!c || !c.id || typeof c.id !== 'string') continue;
        const match = c.id.trim().match(/^CUST-(\d+)$/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > 0) occupiedNumbers.add(num);
        }
      }
    } else {
      // Otherwise query active customers directly from SQLite
      try {
        const rows = db.prepare("SELECT id FROM customers WHERE status != 'archived'").all();
        for (const r of rows) {
          if (!r || !r.id) continue;
          const match = r.id.trim().match(/^CUST-(\d+)$/i);
          if (match) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num) && num > 0) occupiedNumbers.add(num);
          }
        }
      } catch (e) {}
    }

    // 2. Also check customers.json to guarantee 100% gap-safe allocation across stores
    try {
      if (fs.existsSync(CUSTOMERS_JSON_PATH)) {
        const jsonCusts = JSON.parse(fs.readFileSync(CUSTOMERS_JSON_PATH, 'utf8'));
        for (const c of jsonCusts) {
          if (!c || !c.id) continue;
          const match = c.id.trim().match(/^CUST-(\d+)$/i);
          if (match) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num) && num > 0) occupiedNumbers.add(num);
          }
        }
      }
    } catch (e) {}

    // Find the lowest available positive integer starting from 1
    let candidate = 1;
    while (occupiedNumbers.has(candidate)) {
      candidate++;
    }

    return `CUST-${String(candidate).padStart(4, '0')}`;
  },

  getAllCustomers(includeArchived = false) {
    const query = includeArchived
      ? 'SELECT * FROM customers ORDER BY id ASC'
      : "SELECT * FROM customers WHERE status != 'archived' ORDER BY id ASC";
    const rows = db.prepare(query).all();
    return rows.map(r => ({
      ...r,
      orders: JSON.parse(r.ordersJson || '[]'),
      inSpace: Boolean(r.inSpace),
      isTest: Boolean(r.isTest)
    }));
  },

  getCustomerById(id) {
    const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!row) return null;
    return {
      ...row,
      orders: JSON.parse(row.ordersJson || '[]'),
      inSpace: Boolean(row.inSpace),
      isTest: Boolean(row.isTest)
    };
  },

  saveCustomer(cust, isNew = false, operator = 'local-system') {
    const nowIso = new Date().toISOString();
    const ordersJson = JSON.stringify(cust.orders || []);
    const inSpaceInt = cust.inSpace ? 1 : 0;
    const isTestInt = cust.isTest ? 1 : 0;

    if (isNew) {
      const stmt = db.prepare(`
        INSERT INTO customers (id, name, phone, email, status, balance, qrCode, barcodeImage, hourlyRate, inSpace, checkInTime, checkInTimestamp, ordersJson, wifiCardsCount, lastWifiCode, pendingDiscount, createdAt, updatedAt, isTest, provenance)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'production')
      `);
      stmt.run(
        cust.id,
        cust.name,
        cust.phone,
        cust.email || '',
        cust.status || 'active',
        Number(cust.balance) || 0,
        cust.qrCode || `QR-${cust.id}`,
        cust.barcodeImage || null,
        Number(cust.hourlyRate) || 25,
        inSpaceInt,
        cust.checkInTime || null,
        cust.checkInTimestamp || null,
        ordersJson,
        Number(cust.wifiCardsCount) || 0,
        cust.lastWifiCode || null,
        Number(cust.pendingDiscount) || 0,
        nowIso,
        nowIso,
        isTestInt
      );

      logAudit({
        category: 'CUSTOMER',
        action: 'CUSTOMER_CREATED',
        operator,
        entityType: 'customer',
        entityId: cust.id,
        description: `تسجيل عميل جديد: ${cust.name} (${cust.id})`,
        metadata: { name: cust.name, phone: cust.phone, isTest: Boolean(cust.isTest) },
        isTest: cust.isTest
      });
    } else {
      const existingCust = db.prepare("SELECT balance FROM customers WHERE id = ?").get(cust.id);
      const prevBal = existingCust ? Number(existingCust.balance) || 0 : 0;
      const targetBal = Math.max(0, Math.round((Number(cust.balance) || 0) * 100) / 100);
      const balDiff = Math.round((targetBal - prevBal) * 100) / 100;

      const stmt = db.prepare(`
        UPDATE customers SET
          name = ?, phone = ?, email = ?, status = ?, balance = ?,
          qrCode = ?, barcodeImage = ?, hourlyRate = ?, inSpace = ?,
          checkInTime = ?, checkInTimestamp = ?, ordersJson = ?,
          wifiCardsCount = ?, lastWifiCode = ?, pendingDiscount = ?, updatedAt = ?, isTest = ?
        WHERE id = ?
      `);
      stmt.run(
        cust.name,
        cust.phone,
        cust.email || '',
        cust.status || 'active',
        targetBal,
        cust.qrCode || `QR-${cust.id}`,
        cust.barcodeImage || null,
        Number(cust.hourlyRate) || 25,
        inSpaceInt,
        cust.checkInTime || null,
        cust.checkInTimestamp || null,
        ordersJson,
        Number(cust.wifiCardsCount) || 0,
        cust.lastWifiCode || null,
        Number(cust.pendingDiscount) || 0,
        nowIso,
        isTestInt,
        cust.id
      );

      if (Math.abs(balDiff) > 0.009) {
        const txnId = generateTxnId();
        const bDate = toLocalBusinessDate(nowIso);
        db.prepare(`
          INSERT INTO financial_ledger (
            id, transactionType, direction, amount, customerId, paymentMethod,
            category, businessDate, operator, description, status, sourceModule, createdAt, isTest
          ) VALUES (?, 'CUSTOMER_BALANCE_ADJUSTMENT', ?, ?, ?, 'balance', 'balance_adjustment', ?, ?, ?, 'posted', 'customer_management', ?, ?)
        `).run(
          txnId,
          balDiff > 0 ? 'CREDIT' : 'DEBIT',
          Math.abs(balDiff),
          cust.id,
          bDate,
          operator,
          `تعديل رصيد العميل (${cust.name}): من ${prevBal.toFixed(2)} إلى ${targetBal.toFixed(2)} EGP (${balDiff > 0 ? '+' : ''}${balDiff.toFixed(2)} EGP)`,
          nowIso,
          isTestInt
        );

        logAudit({
          category: 'CUSTOMER',
          action: 'CUSTOMER_BALANCE_ADJUSTED',
          operator,
          entityType: 'customer',
          entityId: cust.id,
          transactionId: txnId,
          description: `تعديل رصيد العميل ${cust.name}: ${balDiff > 0 ? '+' : ''}${balDiff.toFixed(2)} EGP (الرصيد الجديد: ${targetBal.toFixed(2)} EGP)`,
          metadata: { previousBalance: prevBal, newBalance: targetBal, delta: balDiff },
          isTest: Boolean(cust.isTest)
        });
      }
    }
    syncCustomersJson();
    return this.getCustomerById(cust.id);
  },

  deleteCustomer(id, operator = 'local-system') {
    const cust = this.getCustomerById(id);
    if (!cust) return { success: false, code: 'NOT_FOUND', message: 'العميل غير موجود' };

    // 1. Prevent accidental deletion of a customer who is still inside the space
    if (cust.inSpace) {
      return {
        success: false,
        code: 'ACTIVE_SESSION',
        message: `لا يمكن حذف العميل "${cust.name}" لأنه متواجد حالياً داخل المكان (جلسة نشطة). يرجى تسجيل المغادرة (Check-Out) أولاً قبل حذف الحساب.`
      };
    }

    // Check active session in DB as well
    const activeSession = db.prepare("SELECT id FROM sessions WHERE customerId = ? AND status = 'active'").get(id);
    if (activeSession) {
      return {
        success: false,
        code: 'ACTIVE_SESSION',
        message: `يوجد جلسة نشطة مسجلة للعميل "${cust.name}" في النظام. يرجى إنهاء الجلسة أولاً قبل الحذف.`
      };
    }

    // 2. Check if customer has historical records (completed sessions, invoices, ledger entries)
    const sessionCount = db.prepare('SELECT COUNT(*) as count FROM sessions WHERE customerId = ?').get(id).count;
    const invoiceCount = db.prepare('SELECT COUNT(*) as count FROM invoices WHERE customerId = ?').get(id).count;
    const ledgerCount = db.prepare('SELECT COUNT(*) as count FROM financial_ledger WHERE customerId = ?').get(id).count;
    const hasHistory = (sessionCount > 0 || invoiceCount > 0 || ledgerCount > 0);

    const nowIso = new Date().toISOString();
    const customerUuid = cust.uuid || `UID-${id}-${Date.now()}`;

    if (hasHistory) {
      // Historical business records exist: preserve their original financial & visit identity
      // under an immutable archived identifier so that when `id` (e.g. CUST-0001) is reused,
      // the new customer DOES NOT inherit or see the old customer's past invoices and visits.
      const archivedHistoricalId = `ARCHIVED-${id}-${Date.now()}`;

      executeTransaction(() => {
        // 1. Insert archived customer profile first to satisfy foreign key references
        const insertArchivedCust = db.prepare(`
          INSERT INTO customers (
            id, name, phone, email, status, balance, qrCode, barcodeImage,
            hourlyRate, inSpace, checkInTime, checkInTimestamp, ordersJson,
            wifiCardsCount, lastWifiCode, createdAt, updatedAt, isTest, provenance, uuid
          ) VALUES (?, ?, ?, ?, 'archived', 0, ?, NULL, ?, 0, NULL, NULL, '[]', ?, ?, ?, ?, ?, 'archived', ?)
        `);
        insertArchivedCust.run(
          archivedHistoricalId,
          cust.name,
          cust.phone,
          cust.email || '',
          cust.qrCode || `MIXPOINT:${archivedHistoricalId}`,
          Number(cust.hourlyRate) || 25,
          Number(cust.wifiCardsCount) || 0,
          cust.lastWifiCode || null,
          cust.createdAt || nowIso,
          nowIso,
          cust.isTest ? 1 : 0,
          customerUuid
        );

        // 2. Decouple historical sessions
        db.prepare('UPDATE sessions SET customerId = ?, customerUuid = COALESCE(customerUuid, ?) WHERE customerId = ?')
          .run(archivedHistoricalId, customerUuid, id);

        // 3. Decouple historical invoices
        db.prepare('UPDATE invoices SET customerId = ?, customerUuid = COALESCE(customerUuid, ?) WHERE customerId = ?')
          .run(archivedHistoricalId, customerUuid, id);

        // 4. Decouple financial ledger
        db.prepare('UPDATE financial_ledger SET customerId = ?, customerUuid = COALESCE(customerUuid, ?) WHERE customerId = ?')
          .run(archivedHistoricalId, customerUuid, id);

        // 5. Decouple Wi-Fi vouchers used by this historical customer (preserving customer name and notes)
        db.prepare('UPDATE wifi_vouchers SET usedById = ? WHERE usedById = ?')
          .run(archivedHistoricalId, id);

        // 6. Delete the original active customer row from customers table - CUST-0001 is completely freed
        db.prepare('DELETE FROM customers WHERE id = ?').run(id);

        logAudit({
          category: 'CUSTOMER',
          action: 'CUSTOMER_PERMANENTLY_DELETED',
          operator,
          entityType: 'customer',
          entityId: id,
          description: `حذف العميل ${cust.name} (${id}) نهائياً من قاعدة البيانات النشطة وإتاحة الكود للاستخدام مجدداً، مع أرشفة السجلات التاريخية بأمان (${sessionCount} جلسة، ${invoiceCount} فاتورة).`,
          metadata: {
            freedId: id,
            archivedHistoricalId,
            customerUuid,
            name: cust.name,
            phone: cust.phone,
            sessionCount,
            invoiceCount,
            ledgerCount
          }
        });
      });
    } else {
      // No historical records: clean delete from database
      executeTransaction(() => {
        db.prepare('DELETE FROM customers WHERE id = ?').run(id);
        db.prepare('DELETE FROM wifi_vouchers WHERE usedById = ?').run(id);
        logAudit({
          category: 'CUSTOMER',
          action: 'CUSTOMER_PERMANENTLY_DELETED',
          operator,
          entityType: 'customer',
          entityId: id,
          description: `حذف العميل ${cust.name} (${id}) نهائياً وإتاحة الكود للاستخدام مجدداً لعدم وجود زيارات مسجلة.`,
          metadata: { freedId: id, name: cust.name, phone: cust.phone }
        });
      });
    }

    // 3. Remove customer barcode image safely
    if (cust.id) {
      const sanitizedId = String(cust.id).replace(/[^a-zA-Z0-9_-]/g, '');
      const barcodeFile = path.join(__dirname, 'public', 'barcodes', `${sanitizedId}.png`);
      if (fs.existsSync(barcodeFile)) {
        try {
          fs.unlinkSync(barcodeFile);
        } catch (e) {
          console.warn(`[Delete Customer] Could not delete barcode file: ${barcodeFile}`, e.message);
        }
      }
    }

    // 4. Sync customers.json atomically
    syncCustomersJson();

    return {
      success: true,
      message: `تم حذف العميل "${cust.name}" (${id}) نهائياً، وأصبح الكود (${id}) متاحاً للاستخدام مرة أخرى.`,
      deletedCustomer: {
        id: cust.id,
        name: cust.name,
        phone: cust.phone
      }
    };
  },

  // --- Sessions & Check-In / Check-Out ---
  createActiveSession(customer, checkInTimestamp, hourlyRate, wifiCode = null, operator = 'local-system', pricingVersionId = null) {
    const sessId = generateSessionId();
    const nowIso = new Date().toISOString();
    const ts = checkInTimestamp || nowIso;
    const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : (customer.hourlyRate || getGlobalHourlyRate());
    const pv = this.getActivePricingVersion ? this.getActivePricingVersion() : null;
    const pvId = pricingVersionId || (pv ? pv.id : 'pv_standard_v1');

    const stmt = db.prepare(`
      INSERT INTO sessions (id, customerId, checkInTimestamp, checkOutTimestamp, durationMinutes, durationText, hourlyRate, timeCost, wifiCardsCount, wifiFee, ordersTotal, ordersJson, totalCost, status, pricingVersionId, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, NULL, 0, '0 دقيقة', ?, 0, 1, 0, 0, '[]', 0, 'active', ?, ?, ?, ?)
    `);
    stmt.run(sessId, customer.id, ts, rate, pvId, nowIso, nowIso, customer.isTest ? 1 : 0);

    logAudit({
      category: 'ATTENDANCE',
      action: 'CHECK_IN',
      operator,
      entityType: 'session',
      entityId: sessId,
      sessionId: sessId,
      description: `تسجيل دخول العميل: ${customer.name} (${customer.id}) - سعر الساعة: ${rate} EGP${wifiCode ? ` - واي فاي: ${wifiCode}` : ''} - تسعير: ${pvId}`,
      metadata: { checkInTimestamp: ts, hourlyRate: rate, wifiCode, pricingVersionId: pvId },
      isTest: customer.isTest
    });

    return sessId;
  },

  getActiveSession(customerId) {
    const row = db.prepare("SELECT * FROM sessions WHERE customerId = ? AND status = 'active' ORDER BY checkInTimestamp DESC LIMIT 1").get(customerId);
    if (!row) return null;
    return {
      ...row,
      orders: JSON.parse(row.ordersJson || '[]')
    };
  },

  closeSessionAndCreateInvoice(customer, checkOutTimestamp, billingResult, operator = 'local-system') {
    const nowIso = new Date().toISOString();
    const activeSess = this.getActiveSession(customer.id);
    const sessId = activeSess ? activeSess.id : generateSessionId();
    const invId = generateInvoiceId();
    const txnId = generateTxnId();
    let invNumber = billingResult.invoiceNumber;
    if (!invNumber) {
      let attempts = 0;
      do {
        const rand = Math.floor(1000 + Math.random() * 9000);
        invNumber = `REC-${rand}`;
        const existing = db.prepare('SELECT id FROM invoices WHERE invoiceNumber = ?').get(invNumber);
        if (!existing) break;
        attempts++;
      } while (attempts < 10);
      if (attempts >= 10) {
        invNumber = `REC-${Date.now().toString().slice(-6)}`;
      }
    }

    const checkInTs = activeSess ? activeSess.checkInTimestamp : (customer.checkInTimestamp || nowIso);
    const checkOutTs = checkOutTimestamp || nowIso;
    const ordersJson = JSON.stringify(billingResult.orders || []);
    const isTestInt = customer.isTest ? 1 : 0;

    const activePricingVer = this.getActivePricingVersion ? this.getActivePricingVersion() : null;
    const defaultPvId = activePricingVer ? activePricingVer.id : 'pv_standard_v1';
    const pvId = billingResult.pricingVersionId || (activeSess ? activeSess.pricingVersionId : null) || defaultPvId;
    const breakdownJson = JSON.stringify(billingResult.pricingBreakdown || []);

    const calculatedSubtotal = billingResult.subtotal !== undefined && billingResult.subtotal !== null
      ? Number(billingResult.subtotal)
      : Math.round(((Number(billingResult.timeCost) || 0) + (Number(billingResult.wifiFee) || 0) + (Number(billingResult.ordersTotal) || 0)) * 10) / 10;
    const discountAmount = Math.max(0, Number(billingResult.discount) || 0);
    const calculatedTotalCost = billingResult.totalCost !== undefined && billingResult.totalCost !== null
      ? Number(billingResult.totalCost)
      : Math.max(0, Math.round((calculatedSubtotal - discountAmount) * 10) / 10);

    billingResult.subtotal = calculatedSubtotal;
    billingResult.discount = discountAmount;
    billingResult.totalCost = calculatedTotalCost;
    billingResult.pricingVersionId = pvId;

    // 1. Update or Insert Session
    if (activeSess) {
      db.prepare(`
        UPDATE sessions SET
          checkOutTimestamp = ?, durationMinutes = ?, durationText = ?,
          hourlyRate = ?, timeCost = ?, wifiCardsCount = ?, wifiFee = ?,
          ordersTotal = ?, ordersJson = ?, subtotal = ?, discount = ?, totalCost = ?, status = 'completed',
          pricingVersionId = ?, pricingBreakdownJson = ?,
          invoiceId = ?, updatedAt = ?
        WHERE id = ?
      `).run(
        checkOutTs,
        billingResult.durationMinutes,
        billingResult.durationText,
        billingResult.hourlyRate,
        billingResult.timeCost,
        billingResult.wifiCardsCount,
        billingResult.wifiFee,
        billingResult.ordersTotal,
        ordersJson,
        calculatedSubtotal,
        discountAmount,
        calculatedTotalCost,
        pvId,
        breakdownJson,
        invId,
        nowIso,
        activeSess.id
      );
    } else {
      db.prepare(`
        INSERT INTO sessions (id, customerId, checkInTimestamp, checkOutTimestamp, durationMinutes, durationText, hourlyRate, timeCost, wifiCardsCount, wifiFee, ordersTotal, ordersJson, subtotal, discount, totalCost, status, pricingVersionId, pricingBreakdownJson, invoiceId, createdAt, updatedAt, isTest)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?)
      `).run(
        sessId,
        customer.id,
        checkInTs,
        checkOutTs,
        billingResult.durationMinutes,
        billingResult.durationText,
        billingResult.hourlyRate,
        billingResult.timeCost,
        billingResult.wifiCardsCount,
        billingResult.wifiFee,
        billingResult.ordersTotal,
        ordersJson,
        calculatedSubtotal,
        discountAmount,
        calculatedTotalCost,
        pvId,
        breakdownJson,
        invId,
        nowIso,
        nowIso,
        isTestInt
      );
    }

    // 2. Insert Invoice (settled as 'paid' immediately if calculatedTotalCost is zero)
    const initialStatus = calculatedTotalCost <= 0.001 ? 'paid' : 'unpaid';
    const initialOutstanding = calculatedTotalCost <= 0.001 ? 0 : calculatedTotalCost;
    const initialPaid = calculatedTotalCost <= 0.001 ? 0 : 0;

    db.prepare(`
      INSERT INTO invoices (id, sessionId, customerId, invoiceNumber, billedAmount, paidAmount, outstandingAmount, timeCost, wifiFee, ordersTotal, subtotal, discount, pricingVersionId, status, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      invId,
      sessId,
      customer.id,
      invNumber,
      calculatedTotalCost,
      initialPaid,
      initialOutstanding,
      billingResult.timeCost,
      billingResult.wifiFee,
      billingResult.ordersTotal,
      calculatedSubtotal,
      discountAmount,
      pvId,
      initialStatus,
      nowIso,
      nowIso,
      isTestInt
    );

    // 3. Post Debit to Financial Ledger
    db.prepare(`
      INSERT INTO financial_ledger (id, transactionType, direction, amount, customerId, sessionId, invoiceId, description, status, sourceModule, createdAt, isTest)
      VALUES (?, 'INVOICE_BILLED', 'DEBIT', ?, ?, ?, ?, ?, 'posted', 'pos_checkout', ?, ?)
    `).run(
      txnId,
      calculatedTotalCost,
      customer.id,
      sessId,
      invId,
      `فاتورة تسجيل مغادرة (${customer.name}) - المدة: ${billingResult.durationText}${discountAmount > 0 ? ` (خصم: ${discountAmount}ج)` : ''}`,
      nowIso,
      isTestInt
    );

    // 4. Audit Log
    logAudit({
      category: 'ATTENDANCE',
      action: 'CHECK_OUT',
      operator,
      entityType: 'session',
      entityId: sessId,
      sessionId: sessId,
      invoiceId: invId,
      transactionId: txnId,
      description: `تسجيل مغادرة العميل: ${customer.name} - المدة: ${billingResult.durationText} - الإجمالي: ${calculatedTotalCost} EGP${discountAmount > 0 ? ` (خصم: ${discountAmount} EGP)` : ''}`,
      metadata: { billingResult, invoiceNumber: invNumber },
      isTest: customer.isTest
    });

    return { sessionId: sessId, invoiceId: invId, invoiceNumber: invNumber };
  },

  checkInCustomer(customerId, options = {}) {
    const cust = this.getCustomerById(customerId);
    if (!cust) throw new Error('Customer not found');
    const hourlyRate = options.hourlyRate || getGlobalHourlyRate();
    const session = this.createActiveSession(cust, options.checkInTimestamp || new Date().toISOString(), hourlyRate, options.wifiCode || null, options.operator || 'local-system');
    cust.inSpace = true;
    cust.checkInTime = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    cust.checkInTimestamp = options.checkInTimestamp || new Date().toISOString();
    cust.hourlyRate = hourlyRate;
    cust.wifiCardsCount = options.wifiCode ? 1 : 0;
    this.saveCustomer(cust, false, options.operator || 'local-system');
    return { success: true, session, customer: cust };
  },

  addCustomerOrder(customerId, orderData, operator = 'local-system') {
    const cust = this.getCustomerById(customerId);
    if (!cust) throw new Error('Customer not found');
    const orderId = `ORD-${Date.now()}`;
    const order = {
      id: orderId,
      name: orderData.item || orderData.name,
      price: Number(orderData.price) || 0,
      time: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
      timestamp: new Date().toISOString()
    };
    cust.orders = Array.isArray(cust.orders) ? [...cust.orders, order] : [order];
    this.saveCustomer(cust, false, operator);
    return order;
  },

  cancelCustomerOrder(customerId, orderId, options = {}) {
    const cust = this.getCustomerById(customerId);
    if (!cust) {
      const err = new Error('Customer not found');
      err.code = 'CUSTOMER_NOT_FOUND';
      throw err;
    }

    if (!Array.isArray(cust.orders)) {
      cust.orders = [];
    }

    const orderIndex = cust.orders.findIndex(o => o.id === orderId);
    if (orderIndex === -1) {
      // Check if order belongs to a completed session/finalized invoice
      try {
        const completedSession = db.prepare("SELECT id, invoiceId FROM sessions WHERE status = 'completed' AND ordersJson LIKE ?").get(`%"id":"${orderId}"%`);
        if (completedSession) {
          const err = new Error('FINALIZED_ORDER');
          err.code = 'FINALIZED_ORDER';
          err.session = completedSession;
          throw err;
        }
      } catch (checkErr) {
        if (checkErr.code === 'FINALIZED_ORDER') throw checkErr;
      }
      const err = new Error('Order not found');
      err.code = 'ORDER_NOT_FOUND';
      throw err;
    }

    const [removed] = cust.orders.splice(orderIndex, 1);
    const op = options.operator || 'local-system';
    const reason = options.reason || 'أضيف بالخطأ';
    const nowIso = new Date().toISOString();
    const activeSess = this.getActiveSession(customerId);

    this.saveCustomer(cust, false, op);

    // Sync active session in SQLite if one is currently running
    if (activeSess) {
      const remainingOrdersTotal = cust.orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
      try {
        db.prepare(`
          UPDATE sessions SET ordersJson = ?, ordersTotal = ?, updatedAt = ? WHERE id = ?
        `).run(JSON.stringify(cust.orders), remainingOrdersTotal, nowIso, activeSess.id);
      } catch (sessErr) {
        console.error('[dbEngine] Error syncing active session orders:', sessErr.message);
      }
    }

    logAudit({
      timestamp: nowIso,
      category: 'ORDER',
      action: 'ORDER_CANCELLED',
      outcome: 'success',
      operator: op,
      entityType: 'customer',
      entityId: customerId,
      sessionId: activeSess ? activeSess.id : null,
      description: `إلغاء طلب "${removed.name}" (${removed.price} EGP) من حساب العميل ${cust.name}${reason ? ` (السبب: ${reason})` : ''}`,
      metadata: {
        orderId: removed.id,
        customerId,
        sessionId: activeSess ? activeSess.id : null,
        itemName: removed.name,
        originalAmount: removed.price,
        originalTime: removed.time,
        originalTimestamp: removed.timestamp,
        cancellationTimestamp: nowIso,
        cancellationReason: reason,
        actor: op,
        isTest: Boolean(cust.isTest || options.isTest)
      },
      isTest: Boolean(cust.isTest || options.isTest)
    });

    return {
      success: true,
      removedOrder: removed,
      customer: cust,
      activeSession: activeSess
    };
  },

  checkOutCustomer(customerId, options = {}) {
    const cust = this.getCustomerById(customerId);
    if (!cust) throw new Error('Customer not found');

    const activeSess = this.getActiveSession(cust.id);
    const checkInTs = (activeSess && activeSess.checkInTimestamp) || cust.checkInTimestamp || new Date(Date.now() - 3600000).toISOString();
    const checkOutTs = options.checkOutTimestamp || new Date().toISOString();
    const rate = (activeSess && Number(activeSess.hourlyRate) > 0) ? Number(activeSess.hourlyRate) : (Number(cust.hourlyRate) || 25);
    const orders = (Array.isArray(cust.orders) && cust.orders.length > 0)
      ? cust.orders
      : ((activeSess && Array.isArray(activeSess.orders)) ? activeSess.orders : []);
    const wifiCardsCount = (activeSess && Number(activeSess.wifiCardsCount) > 0) ? activeSess.wifiCardsCount : (cust.wifiCardsCount || 1);
    const discount = Math.max(0, Number(options.discount) || 0);

    // Look up pricing version: active session version -> active DB version -> fallback
    let assignedPv = null;
    if (activeSess && activeSess.pricingVersionId) {
      assignedPv = this.getPricingVersionById(activeSess.pricingVersionId);
    }
    if (!assignedPv && typeof this.getActivePricingVersion === 'function') {
      assignedPv = this.getActivePricingVersion();
    }
    if (!assignedPv) {
      assignedPv = {
        id: 'default_fallback',
        name: 'Default Progressive Pricing (Fallback)',
        tiers: [{ hour: 1, price: rate, isFree: false }],
        postFinalTierMode: 'repeat_last',
        postFinalTierRate: rate,
        partialHourPolicy: 'prorated',
        minChargePolicy: 'none',
        minChargeAmount: 0,
        isFallback: true
      };
    } else if (Number(rate) > 0 && (assignedPv.id === 'pv_standard_v1' || assignedPv.scheduleId === 'sched_standard' || assignedPv.isFallback)) {
      assignedPv = {
        ...assignedPv,
        tiers: [{ hour: 1, price: rate, isFree: false }],
        postFinalTierRate: rate
      };
    }

    const billingResult = pricingEngine.calculateFullSessionCost(
      checkInTs,
      checkOutTs,
      assignedPv,
      wifiCardsCount,
      orders,
      discount,
      { hourlyRate: rate }
    );

    const res = this.closeSessionAndCreateInvoice(cust, checkOutTs, billingResult, options.operator || 'local-system');
    const invoice = this.getInvoiceById(res.invoiceId);
    cust.inSpace = false;
    cust.checkInTime = null;
    cust.checkInTimestamp = null;
    cust.orders = [];
    cust.wifiCardsCount = 0;
    cust.hourlyRate = getGlobalHourlyRate();
    this.saveCustomer(cust, false, options.operator || 'local-system');

    return {
      success: true,
      sessionId: res.sessionId,
      invoice,
      billingResult
    };
  },

  // --- Financial Ledger & Invoices ---
  resolveFinancialDateFilter,
  toLocalBusinessDate,

  getInvoices(filters = {}) {
    let sql = `
      SELECT 
        i.*,
        COALESCE(c.name, 'عميل غير مسجل') as customerName,
        COALESCE(c.phone, '-') as customerPhone,
        COALESCE(s.durationMinutes, 0) as durationMinutes,
        COALESCE(s.durationText, '') as durationText,
        COALESCE(s.ordersJson, '[]') as sessionOrdersJson,
        COALESCE(i.ordersTotal, 0) as orderCharges
      FROM invoices i
      LEFT JOIN customers c ON i.customerId = c.id
      LEFT JOIN sessions s ON i.sessionId = s.id
      WHERE 1=1
    `;
    const params = [];

    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    if (isExcludeTest) {
      sql += ' AND i.isTest = 0';
    }
    if (filters.customerId && filters.customerId !== 'all') {
      sql += ' AND i.customerId = ?';
      params.push(filters.customerId);
    }
    if (filters.invoiceNumber && String(filters.invoiceNumber).trim()) {
      const invQ = `%${String(filters.invoiceNumber).trim()}%`;
      sql += ' AND (i.invoiceNumber LIKE ? OR i.id LIKE ?)';
      params.push(invQ, invQ);
    }
    if (filters.search && String(filters.search).trim()) {
      const q = `%${String(filters.search).trim()}%`;
      sql += ' AND (i.invoiceNumber LIKE ? OR i.id LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR i.customerId LIKE ? OR i.notes LIKE ?)';
      params.push(q, q, q, q, q, q);
    }
    if (filters.status && filters.status !== 'all') {
      if (filters.status === 'void' || filters.status === 'voided' || filters.status === 'cancelled') {
        sql += " AND (i.status = 'void' OR i.status = 'voided')";
      } else if (filters.status === 'outstanding') {
        sql += " AND i.status != 'void' AND i.status != 'voided' AND (i.billedAmount - i.paidAmount) > 0.009";
      } else {
        sql += ' AND i.status = ?';
        params.push(filters.status);
      }
    }
    if (filters.activeState && filters.activeState !== 'all') {
      if (filters.activeState === 'active') {
        sql += " AND i.status != 'void' AND i.status != 'voided'";
      } else if (filters.activeState === 'cancelled' || filters.activeState === 'voided') {
        sql += " AND (i.status = 'void' OR i.status = 'voided')";
      }
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      const m = normalizePaymentMethod(filters.paymentMethod);
      if (m === 'unclassified') {
        sql += " AND (i.paymentMethod IS NULL OR i.paymentMethod = '' OR i.paymentMethod = 'unclassified')";
      } else if (m === 'other') {
        sql += " AND i.paymentMethod IN ('vodafone_cash', 'card', 'balance', 'other')";
      } else {
        sql += ` AND (i.paymentMethod = ? OR i.id IN (SELECT invoiceId FROM invoice_payments WHERE paymentMethod = ? AND status = 'completed'))`;
        params.push(m, m);
      }
    }
    if (filters.revenueCategory && filters.revenueCategory !== 'all') {
      if (filters.revenueCategory === 'sessions') {
        sql += ' AND COALESCE(i.timeCost, 0) > 0';
      } else if (filters.revenueCategory === 'drinks_food' || filters.revenueCategory === 'orders') {
        sql += ' AND COALESCE(i.ordersTotal, 0) > 0';
      } else if (filters.revenueCategory === 'services' || filters.revenueCategory === 'wifi') {
        sql += ' AND COALESCE(i.wifiFee, 0) > 0';
      }
    }

    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });
    if (resolvedDates.startDate) {
      sql += ' AND i.createdAt >= ?';
      params.push(resolvedDates.startDate);
    }
    if (resolvedDates.endDate) {
      sql += ' AND i.createdAt <= ?';
      params.push(resolvedDates.endDate);
    }

    const allowedSorts = {
      createdAt: 'i.createdAt',
      billedAmount: 'i.billedAmount',
      paidAmount: 'i.paidAmount',
      outstandingAmount: 'i.outstandingAmount',
      invoiceNumber: 'i.invoiceNumber'
    };
    const sortCol = allowedSorts[filters.sortBy] || 'i.createdAt';
    const sortDir = String(filters.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    sql += ` ORDER BY ${sortCol} ${sortDir}`;

    if (filters.limit) {
      sql += ' LIMIT ?';
      params.push(Number(filters.limit));
      if (filters.offset) {
        sql += ' OFFSET ?';
        params.push(Number(filters.offset));
      }
    }

    const rows = db.prepare(sql).all(...params);

    // Preload payments for returned invoices
    const paymentsByInvoice = {};
    if (rows.length > 0) {
      const allPayments = db.prepare(`SELECT * FROM invoice_payments ORDER BY paidAt ASC`).all();
      for (const p of allPayments) {
        if (!paymentsByInvoice[p.invoiceId]) paymentsByInvoice[p.invoiceId] = [];
        paymentsByInvoice[p.invoiceId].push({
          ...p,
          isTest: Boolean(p.isTest)
        });
      }
    }

    return rows.map(r => {
      const isVoid = r.status === 'void' || r.status === 'voided';
      const billed = Number(r.billedAmount) || 0;
      const paid = Number(r.paidAmount) || 0;
      const outstanding = isVoid ? 0 : Math.max(0, Math.round((billed - paid) * 100) / 100);
      let canonicalStatus = r.status;
      if (isVoid) {
        canonicalStatus = 'voided';
      } else if (outstanding <= 0.001) {
        canonicalStatus = 'paid';
      } else if (paid > 0) {
        canonicalStatus = 'partial';
      } else {
        canonicalStatus = 'unpaid';
      }

      const invPayments = paymentsByInvoice[r.id] || [];
      const activePayments = invPayments.filter(p => p.status === 'completed');
      const paymentBreakdown = { cash: 0, instapay: 0, other: 0 };
      activePayments.forEach(p => {
        const m = normalizePaymentMethod(p.paymentMethod);
        if (m === 'cash') paymentBreakdown.cash = Math.round((paymentBreakdown.cash + Number(p.amount)) * 100) / 100;
        else if (m === 'instapay') paymentBreakdown.instapay = Math.round((paymentBreakdown.instapay + Number(p.amount)) * 100) / 100;
        else paymentBreakdown.other = Math.round((paymentBreakdown.other + Number(p.amount)) * 100) / 100;
      });

      let orders = [];
      try { orders = JSON.parse(r.sessionOrdersJson || '[]'); } catch (e) {}

      return {
        ...r,
        status: canonicalStatus,
        totalAmount: billed,
        billedAmount: billed,
        paidAmount: paid,
        outstandingAmount: outstanding,
        remainingAmount: outstanding,
        isVoid,
        isPaid: canonicalStatus === 'paid',
        isTest: Boolean(r.isTest),
        payments: invPayments,
        paymentBreakdown,
        orders
      };
    });
  },

  getFinancialLedger(filters = {}) {
    let sql = `
      SELECT 
        l.*,
        COALESCE(c.name, 'عميل / خزينة عامة') as customerName,
        COALESCE(c.phone, '-') as customerPhone,
        COALESCE(i.invoiceNumber, l.invoiceId, '-') as invoiceNumber
      FROM financial_ledger l
      LEFT JOIN customers c ON l.customerId = c.id
      LEFT JOIN invoices i ON l.invoiceId = i.id
      WHERE 1=1
    `;
    const params = [];

    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    if (isExcludeTest) {
      sql += ' AND l.isTest = 0';
    }
    if (filters.customerId && filters.customerId !== 'all') {
      sql += ' AND l.customerId = ?';
      params.push(filters.customerId);
    }
    if (filters.invoiceId && filters.invoiceId !== 'all') {
      sql += ' AND (l.invoiceId = ? OR i.invoiceNumber = ?)';
      params.push(filters.invoiceId, filters.invoiceId);
    }
    if (filters.transactionType && filters.transactionType !== 'all') {
      sql += ' AND l.transactionType = ?';
      params.push(filters.transactionType);
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      const m = normalizePaymentMethod(filters.paymentMethod);
      if (m === 'unclassified') {
        sql += " AND (l.paymentMethod IS NULL OR l.paymentMethod = '' OR l.paymentMethod = 'unclassified')";
      } else if (m === 'other') {
        sql += " AND l.paymentMethod IN ('vodafone_cash', 'card', 'balance', 'other')";
      } else {
        sql += ' AND l.paymentMethod = ?';
        params.push(m);
      }
    }
    if (filters.cashDirection && filters.cashDirection !== 'all') {
      if (filters.cashDirection === 'cash_in') {
        sql += " AND ((l.transactionType = 'PAYMENT_RECEIVED' AND l.paymentMethod = 'cash') OR l.transactionType = 'CASH_IN' OR l.transactionType = 'OPENING_BALANCE')";
      } else if (filters.cashDirection === 'cash_out') {
        sql += " AND ((l.transactionType = 'REFUND_ISSUED' AND l.paymentMethod = 'cash') OR l.transactionType IN ('CASH_OUT', 'EXPENSE_RECORDED'))";
      }
    }
    if (filters.activeState && filters.activeState !== 'all') {
      if (filters.activeState === 'active') {
        sql += " AND l.transactionType NOT IN ('VOID', 'REFUND_ISSUED')";
      } else if (filters.activeState === 'cancelled') {
        sql += " AND l.transactionType IN ('VOID', 'REFUND_ISSUED')";
      }
    }
    if (filters.search && String(filters.search).trim()) {
      const q = `%${String(filters.search).trim()}%`;
      sql += ' AND (l.id LIKE ? OR l.description LIKE ? OR l.invoiceId LIKE ? OR i.invoiceNumber LIKE ? OR c.name LIKE ? OR l.referenceNumber LIKE ?)';
      params.push(q, q, q, q, q, q);
    }

    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });
    if (resolvedDates.startDate) {
      sql += ' AND l.createdAt >= ?';
      params.push(resolvedDates.startDate);
    }
    if (resolvedDates.endDate) {
      sql += ' AND l.createdAt <= ?';
      params.push(resolvedDates.endDate);
    }

    const sortDir = String(filters.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    sql += ` ORDER BY l.createdAt ${sortDir}`;
    if (filters.limit) {
      sql += ' LIMIT ?';
      params.push(Number(filters.limit));
      if (filters.offset) {
        sql += ' OFFSET ?';
        params.push(Number(filters.offset));
      }
    }

    const rows = db.prepare(sql).all(...params);
    return rows.map(r => ({
      ...r,
      timestamp: r.createdAt,
      direction: (r.direction || 'credit').toLowerCase(),
      paymentMethod: r.paymentMethod || (r.transactionType === 'PAYMENT_RECEIVED' ? 'unclassified' : null),
      isTest: Boolean(r.isTest)
    }));
  },

  getInvoiceById(id) {
    if (!id) return null;
    const row = db.prepare(`
      SELECT 
        i.*,
        COALESCE(c.name, 'عميل غير مسجل') as customerName,
        COALESCE(c.phone, '-') as customerPhone,
        COALESCE(s.durationMinutes, 0) as durationMinutes,
        COALESCE(s.durationText, '') as durationText,
        COALESCE(s.ordersJson, '[]') as sessionOrdersJson,
        COALESCE(i.ordersTotal, 0) as orderCharges
      FROM invoices i
      LEFT JOIN customers c ON i.customerId = c.id
      LEFT JOIN sessions s ON i.sessionId = s.id
      WHERE i.id = ? OR i.invoiceNumber = ?
    `).get(id, id);
    if (!row) return null;

    const isVoid = row.status === 'void' || row.status === 'voided';
    const billed = Number(row.billedAmount) || 0;
    const paid = Number(row.paidAmount) || 0;
    const outstanding = isVoid ? 0 : Math.max(0, Math.round((billed - paid) * 100) / 100);
    let canonicalStatus = row.status;
    if (isVoid) {
      canonicalStatus = 'voided';
    } else if (outstanding <= 0.001) {
      canonicalStatus = 'paid';
    } else if (paid > 0) {
      canonicalStatus = 'partial';
    } else {
      canonicalStatus = 'unpaid';
    }

    const payments = db.prepare(`SELECT * FROM invoice_payments WHERE invoiceId = ? ORDER BY paidAt ASC`).all(row.id).map(p => ({
      ...p,
      isTest: Boolean(p.isTest)
    }));

    const paymentBreakdown = { cash: 0, instapay: 0, other: 0 };
    payments.filter(p => p.status === 'completed').forEach(p => {
      const m = normalizePaymentMethod(p.paymentMethod);
      if (m === 'cash') paymentBreakdown.cash = Math.round((paymentBreakdown.cash + Number(p.amount)) * 100) / 100;
      else if (m === 'instapay') paymentBreakdown.instapay = Math.round((paymentBreakdown.instapay + Number(p.amount)) * 100) / 100;
      else paymentBreakdown.other = Math.round((paymentBreakdown.other + Number(p.amount)) * 100) / 100;
    });

    let orders = [];
    try { orders = JSON.parse(row.sessionOrdersJson || '[]'); } catch (e) {}

    return {
      ...row,
      status: canonicalStatus,
      totalAmount: billed,
      billedAmount: billed,
      paidAmount: paid,
      outstandingAmount: outstanding,
      remainingAmount: outstanding,
      isVoid,
      isPaid: canonicalStatus === 'paid',
      isTest: Boolean(row.isTest),
      payments,
      paymentBreakdown,
      orders
    };
  },

  recordPayment(invoiceId, amountOrOptions, paymentMethod = 'cash', notes = '', operator = 'local-system', extraOptions = {}) {
    return executeTransaction(() => {
      const inv = this.getInvoiceById(invoiceId);
      if (!inv) throw new Error('الفاتورة غير موجودة');
      if (inv.isVoid || inv.status === 'voided' || inv.status === 'void') {
        throw new Error('لا يمكن تسجيل سداد لفاتورة ملغاة');
      }

      const currentOutstanding = Math.round((inv.billedAmount - inv.paidAmount) * 100) / 100;
      if (currentOutstanding <= 0.001 || inv.status === 'paid') {
        throw new Error('الفاتورة مسددة بالكامل بالفعل ولا توجد مبالغ مستحقة');
      }

      let paymentsList = [];
      let generalNotes = notes || '';
      let op = operator || 'local-system';
      let customPaidAt = extraOptions.paidAt || null;

      if (typeof amountOrOptions === 'object' && amountOrOptions !== null) {
        generalNotes = amountOrOptions.notes !== undefined ? amountOrOptions.notes : generalNotes;
        op = amountOrOptions.operator || op;
        customPaidAt = amountOrOptions.paidAt || customPaidAt;
        if (Array.isArray(amountOrOptions.payments) && amountOrOptions.payments.length > 0) {
          paymentsList = amountOrOptions.payments.map(p => ({
            amount: Math.round(Number(p.amount) * 100) / 100,
            paymentMethod: normalizePaymentMethod(p.paymentMethod || 'cash'),
            referenceNumber: p.referenceNumber ? String(p.referenceNumber).trim() : null,
            notes: p.notes !== undefined ? String(p.notes).trim() : generalNotes
          }));
        } else {
          paymentsList = [{
            amount: Math.round(Number(amountOrOptions.amount) * 100) / 100,
            paymentMethod: normalizePaymentMethod(amountOrOptions.paymentMethod || paymentMethod || 'cash'),
            referenceNumber: amountOrOptions.referenceNumber ? String(amountOrOptions.referenceNumber).trim() : null,
            notes: generalNotes
          }];
        }
      } else {
        paymentsList = [{
          amount: Math.round(Number(amountOrOptions) * 100) / 100,
          paymentMethod: normalizePaymentMethod(paymentMethod || 'cash'),
          referenceNumber: extraOptions.referenceNumber ? String(extraOptions.referenceNumber).trim() : null,
          notes: generalNotes
        }];
      }

      if (paymentsList.length === 0) {
        throw new Error('يرجى إدخال مبلغ سداد صحيح أكبر من الصفر');
      }

      let totalPayRounded = 0;
      let totalBalanceDeduction = 0;

      for (const comp of paymentsList) {
        if (isNaN(comp.amount) || comp.amount <= 0) {
          throw new Error('يرجى إدخال مبلغ سداد صحيح أكبر من الصفر لكل طريقة دفع');
        }
        totalPayRounded = Math.round((totalPayRounded + comp.amount) * 100) / 100;
        if (comp.paymentMethod === 'balance') {
          totalBalanceDeduction = Math.round((totalBalanceDeduction + comp.amount) * 100) / 100;
        }
      }

      if (totalPayRounded > currentOutstanding + 0.001) {
        throw new Error(`مبلغ السداد المدخل (${totalPayRounded.toFixed(2)} EGP) يتجاوز الرصيد المتبقي المستحق على الفاتورة (${currentOutstanding.toFixed(2)} EGP)`);
      }

      // Check customer balance first if any component uses customer balance
      if (totalBalanceDeduction > 0) {
        const cust = this.getCustomerById(inv.customerId);
        if (!cust || (cust.balance || 0) < totalBalanceDeduction - 0.001) {
          throw new Error(`رصيد العميل الحالي (${((cust && cust.balance) || 0).toFixed(2)} EGP) غير كافٍ لسداد هذا المبلغ (${totalBalanceDeduction.toFixed(2)} EGP)`);
        }
        const newCustBalance = Math.max(0, Math.round((cust.balance - totalBalanceDeduction) * 100) / 100);
        const nowForCust = new Date().toISOString();
        db.prepare('UPDATE customers SET balance = ?, updatedAt = ? WHERE id = ?').run(newCustBalance, nowForCust, cust.id);
        syncCustomersJson();
      }

      const newPaid = Math.round((inv.paidAmount + totalPayRounded) * 100) / 100;
      const newOutstanding = Math.max(0, Math.round((inv.billedAmount - newPaid) * 100) / 100);
      const newStatus = newOutstanding <= 0.001 ? 'paid' : 'partial';
      const nowIso = customPaidAt ? new Date(customPaidAt).toISOString() : new Date().toISOString();
      const paidBusinessDate = toLocalBusinessDate(nowIso);

      const ledgerEntries = [];
      const paymentRecords = [];

      const insertLedgerStmt = db.prepare(`
        INSERT INTO financial_ledger (
          id, transactionType, direction, amount, customerId, sessionId, invoiceId,
          paymentMethod, referenceNumber, category, businessDate, operator,
          description, status, sourceModule, createdAt, isTest
        )
        VALUES (?, 'PAYMENT_RECEIVED', 'CREDIT', ?, ?, ?, ?, ?, ?, 'revenue_collection', ?, ?, ?, 'posted', 'pos_payment', ?, ?)
      `);

      const insertPaymentStmt = db.prepare(`
        INSERT INTO invoice_payments (
          id, invoiceId, invoiceNumber, sessionId, customerId, ledgerId,
          amount, paymentMethod, referenceNumber, status, operator, notes,
          paidAt, businessDate, isTest, createdAt
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?)
      `);

      for (const comp of paymentsList) {
        const txnId = generateTxnId();
        const payId = generatePaymentId();
        const isSplit = paymentsList.length > 1;
        const desc = `سداد ${isSplit ? 'مقسم من ' : (newStatus === 'paid' ? 'كامل ' : 'دفعة من ')}فاتورة #${inv.invoiceNumber} (${comp.paymentMethod})${comp.referenceNumber ? ` [مرجع: ${comp.referenceNumber}]` : ''}${comp.notes ? ` - ${comp.notes}` : ''}`;

        insertLedgerStmt.run(
          txnId,
          comp.amount,
          inv.customerId,
          inv.sessionId,
          inv.id,
          comp.paymentMethod,
          comp.referenceNumber || null,
          paidBusinessDate,
          op,
          desc,
          nowIso,
          inv.isTest ? 1 : 0
        );

        insertPaymentStmt.run(
          payId,
          inv.id,
          inv.invoiceNumber,
          inv.sessionId,
          inv.customerId,
          txnId,
          comp.amount,
          comp.paymentMethod,
          comp.referenceNumber || null,
          op,
          comp.notes || '',
          nowIso,
          paidBusinessDate,
          inv.isTest ? 1 : 0,
          nowIso
        );

        ledgerEntries.push({ id: txnId, amount: comp.amount, paymentMethod: comp.paymentMethod, direction: 'credit' });
        paymentRecords.push({ id: payId, ledgerId: txnId, amount: comp.amount, paymentMethod: comp.paymentMethod, referenceNumber: comp.referenceNumber, paidAt: nowIso });
      }

      // Determine canonical paymentMethod label on invoice
      const allActiveMethods = db.prepare(`SELECT DISTINCT paymentMethod FROM invoice_payments WHERE invoiceId = ? AND status = 'completed'`).all(inv.id).map(r => r.paymentMethod);
      const invoicePaymentMethod = allActiveMethods.length > 1 ? 'split' : (allActiveMethods[0] || paymentsList[0].paymentMethod);

      db.prepare(`
        UPDATE invoices SET
          paidAmount = ?, outstandingAmount = ?, status = ?,
          paymentMethod = ?, paidAt = ?, notes = ?, updatedAt = ?
        WHERE id = ?
      `).run(newPaid, newOutstanding, newStatus, invoicePaymentMethod, nowIso, generalNotes || inv.notes || '', nowIso, inv.id);

      logAudit({
        category: 'PAYMENT',
        action: paymentsList.length > 1 ? 'SPLIT_PAYMENT_RECORDED' : 'PAYMENT_RECORDED',
        operator: op,
        entityType: 'invoice',
        entityId: inv.id,
        invoiceId: inv.id,
        transactionId: ledgerEntries[0].id,
        description: `تسجيل سداد بقيمة ${totalPayRounded.toFixed(2)} EGP للفاتورة #${inv.invoiceNumber} (${paymentsList.map(p => `${p.amount} ${p.paymentMethod}`).join(' + ')})`,
        metadata: {
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          amount: totalPayRounded,
          paymentMethod: invoicePaymentMethod,
          payments: paymentsList,
          notes: generalNotes,
          newStatus,
          previousPaid: inv.paidAmount,
          remaining: newOutstanding
        },
        isTest: inv.isTest
      });

      const updated = this.getInvoiceById(inv.id);
      return {
        success: true,
        invoice: updated,
        ledgerEntry: ledgerEntries[0],
        ledgerEntries,
        paymentRecords
      };
    });
  },

  recordInvoicePayment(invoiceId, options = {}) {
    if (options && Array.isArray(options.payments) && options.payments.length > 0) {
      return this.recordPayment(invoiceId, options);
    }
    return this.recordPayment(
      invoiceId,
      options.amount,
      options.paymentMethod || 'cash',
      options.notes || '',
      options.operator || 'local-system',
      { referenceNumber: options.referenceNumber, paidAt: options.paidAt }
    );
  },

  voidInvoice(invoiceId, reasonOrOptions, operator = 'local-system') {
    let reason = reasonOrOptions;
    let op = operator;
    let allowRefund = false;
    let explicitRefundMethod = null;
    if (typeof reasonOrOptions === 'object' && reasonOrOptions !== null) {
      reason = reasonOrOptions.reason;
      op = reasonOrOptions.operator || operator;
      allowRefund = Boolean(reasonOrOptions.allowRefund);
      explicitRefundMethod = reasonOrOptions.refundMethod || null;
    }

    return executeTransaction(() => {
      const inv = this.getInvoiceById(invoiceId);
      if (!inv) throw new Error('الفاتورة غير موجودة');
      if (inv.isVoid || inv.status === 'voided' || inv.status === 'void') {
        throw new Error('الفاتورة ملغاة بالفعل مسبقاً ولا يمكن إلغاؤها مجدداً');
      }

      const nowIso = new Date().toISOString();
      const bDate = toLocalBusinessDate(nowIso);
      const voidTxnId = generateTxnId();
      let refundTxnId = null;

      // Handle partially or fully paid invoices safely according to financial rules:
      if (inv.paidAmount > 0.001) {
        if (!allowRefund) {
          throw new Error(`لا يمكن إلغاء هذه الفاتورة مباشرة لوجود مبالغ محصلة بقيمة (${inv.paidAmount.toFixed(2)} EGP). يجب تأكيد استرداد المبلغ للعميل (Refund) لإتمام الإلغاء بأمان مالي.`);
        }

        const activePayments = db.prepare(`SELECT * FROM invoice_payments WHERE invoiceId = ? AND status = 'completed'`).all(inv.id);
        let balanceToRestore = 0;

        if (activePayments.length > 0 && !explicitRefundMethod) {
          // Refund each payment component by its original method
          for (const p of activePayments) {
            const rTxnId = generateTxnId();
            if (!refundTxnId) refundTxnId = rTxnId;
            const rMethod = normalizePaymentMethod(p.paymentMethod || inv.paymentMethod || 'cash');
            db.prepare(`
              INSERT INTO financial_ledger (
                id, transactionType, direction, amount, customerId, sessionId, invoiceId,
                paymentMethod, businessDate, operator, description, status, sourceModule, createdAt, isTest
              )
              VALUES (?, 'REFUND_ISSUED', 'DEBIT', ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 'invoice_refund', ?, ?)
            `).run(
              rTxnId,
              Number(p.amount),
              inv.customerId,
              inv.sessionId,
              inv.id,
              rMethod,
              bDate,
              op,
              `استرداد مالي (Refund) للمبالغ المحصلة عن الفاتورة الملغاة #${inv.invoiceNumber} (${rMethod}): ${reason || 'إلغاء واسترداد'}`,
              nowIso,
              inv.isTest ? 1 : 0
            );
            if (rMethod === 'balance') {
              balanceToRestore = Math.round((balanceToRestore + Number(p.amount)) * 100) / 100;
            }
          }
        } else {
          // Single refund entry
          refundTxnId = generateTxnId();
          const effectiveRefundMethod = normalizePaymentMethod(explicitRefundMethod || (inv.paymentMethod && inv.paymentMethod !== 'split' ? inv.paymentMethod : 'cash'));
          db.prepare(`
            INSERT INTO financial_ledger (
              id, transactionType, direction, amount, customerId, sessionId, invoiceId,
              paymentMethod, businessDate, operator, description, status, sourceModule, createdAt, isTest
            )
            VALUES (?, 'REFUND_ISSUED', 'DEBIT', ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 'invoice_refund', ?, ?)
          `).run(
            refundTxnId,
            inv.paidAmount,
            inv.customerId,
            inv.sessionId,
            inv.id,
            effectiveRefundMethod,
            bDate,
            op,
            `استرداد مالي (Refund) للمبالغ المحصلة عن الفاتورة الملغاة #${inv.invoiceNumber}: ${reason || 'إلغاء واسترداد'}`,
            nowIso,
            inv.isTest ? 1 : 0
          );
          if (inv.paymentMethod === 'balance' || effectiveRefundMethod === 'balance') {
            balanceToRestore = inv.paidAmount;
          }
        }

        // Mark invoice_payments as refunded
        db.prepare(`UPDATE invoice_payments SET status = 'refunded' WHERE invoiceId = ? AND status = 'completed'`).run(inv.id);

        // If paid via customer balance, restore it back to customer balance
        if (balanceToRestore > 0) {
          const cust = this.getCustomerById(inv.customerId);
          if (cust) {
            const restoredBalance = Math.round(((cust.balance || 0) + balanceToRestore) * 100) / 100;
            db.prepare('UPDATE customers SET balance = ?, updatedAt = ? WHERE id = ?').run(restoredBalance, nowIso, cust.id);
            syncCustomersJson();
          }
        }
      }

      // Update invoice status to voided
      db.prepare(`
        UPDATE invoices SET
          status = 'voided', voidedAt = ?, voidReason = ?, outstandingAmount = 0, updatedAt = ?
        WHERE id = ?
      `).run(nowIso, reason || 'إلغاء الفاتورة من قبل الإدارة', nowIso, inv.id);

      // Reversing Ledger Entry for original billed debit
      db.prepare(`
        INSERT INTO financial_ledger (
          id, transactionType, direction, amount, customerId, sessionId, invoiceId,
          businessDate, operator, description, status, sourceModule, createdAt, isTest
        )
        VALUES (?, 'VOID', 'CREDIT', ?, ?, ?, ?, ?, ?, ?, 'posted', 'invoice_void', ?, ?)
      `).run(
        voidTxnId,
        inv.billedAmount,
        inv.customerId,
        inv.sessionId,
        inv.id,
        bDate,
        op,
        `عكس قيد الفاتورة الملغاة #${inv.invoiceNumber}: ${reason || 'إلغاء إداري'}`,
        nowIso,
        inv.isTest ? 1 : 0
      );

      logAudit({
        category: 'INVOICE',
        action: 'INVOICE_VOIDED',
        operator: op,
        entityType: 'invoice',
        entityId: inv.id,
        invoiceId: inv.id,
        transactionId: voidTxnId,
        description: `إلغاء الفاتورة #${inv.invoiceNumber} - السبب: ${reason || 'غير محدد'}${inv.paidAmount > 0 ? ` (تم استرداد ${inv.paidAmount.toFixed(2)} EGP)` : ''}`,
        metadata: { billedAmount: inv.billedAmount, paidAmount: inv.paidAmount, reason, allowRefund, refundTxnId },
        isTest: inv.isTest
      });

      const updated = this.getInvoiceById(inv.id);
      return {
        success: true,
        invoice: { ...updated, status: 'voided', isVoid: true },
        ledgerEntry: { id: voidTxnId, amount: inv.billedAmount, direction: 'credit' },
        refundEntry: refundTxnId ? { id: refundTxnId, amount: inv.paidAmount, direction: 'debit' } : null
      };
    });
  },

  getFinancialSummary(startDateOrRange, endDate, includeTest = false) {
    let filterOpts = {};
    let inclTest = includeTest;

    if (typeof startDateOrRange === 'string') {
      if (['today', 'yesterday', 'week', 'last7days', 'month', 'last30days', 'thisWeek', 'thisMonth', 'lastMonth', 'prevMonth', 'all'].includes(startDateOrRange) || /^\d{4}-\d{2}-\d{2}$/.test(startDateOrRange)) {
        filterOpts = { range: startDateOrRange };
      } else {
        filterOpts = { startDate: startDateOrRange, endDate };
      }
    } else if (typeof startDateOrRange === 'object' && startDateOrRange !== null) {
      filterOpts = {
        range: startDateOrRange.range || startDateOrRange.period,
        customDate: startDateOrRange.customDate || startDateOrRange.date,
        startDate: startDateOrRange.startDate,
        endDate: startDateOrRange.endDate
      };
      inclTest = startDateOrRange.includeTest !== undefined
        ? Boolean(startDateOrRange.includeTest)
        : (startDateOrRange.excludeTest !== undefined ? !Boolean(Number(startDateOrRange.excludeTest)) : false);
    }

    const resolvedDates = resolveFinancialDateFilter(filterOpts);
    const start = resolvedDates.startDate;
    const end = resolvedDates.endDate;

    let invWhere = 'WHERE 1=1';
    const invParams = [];
    if (!inclTest) invWhere += ' AND isTest = 0';
    if (start) { invWhere += ' AND createdAt >= ?'; invParams.push(start); }
    if (end) { invWhere += ' AND createdAt <= ?'; invParams.push(end); }

    // 1. Invoices Summary (Billed Date = invoices.createdAt)
    const invStmt = db.prepare(`
      SELECT
        COUNT(*) as totalInvoices,
        COUNT(CASE WHEN status != 'voided' AND status != 'void' THEN 1 END) as activeInvoicesCount,
        COUNT(CASE WHEN status = 'paid' THEN 1 END) as paidInvoicesCount,
        COUNT(CASE WHEN status = 'partial' THEN 1 END) as partialInvoicesCount,
        COUNT(CASE WHEN status != 'voided' AND status != 'void' AND (billedAmount - paidAmount) > 0.009 THEN 1 END) as outstandingInvoicesCount,
        COUNT(CASE WHEN status = 'voided' OR status = 'void' THEN 1 END) as voidedInvoicesCount,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN billedAmount ELSE 0 END), 0) as totalBilled,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN paidAmount ELSE 0 END), 0) as totalPaidOnBilledInvoices,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN outstandingAmount ELSE 0 END), 0) as totalOutstanding,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN discount ELSE 0 END), 0) as totalDiscounts,
        COALESCE(SUM(CASE WHEN status = 'voided' OR status = 'void' THEN billedAmount ELSE 0 END), 0) as totalVoided,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN timeCost ELSE 0 END), 0) as timeRevenue,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN wifiFee ELSE 0 END), 0) as wifiRevenue,
        COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN ordersTotal ELSE 0 END), 0) as ordersRevenue
      FROM invoices
      ${invWhere}
    `);
    const invRes = invStmt.get(...invParams);

    // 2. Collected Payments & Refunds Summary (Payment Date = financial_ledger.createdAt)
    let ledWhere = 'WHERE 1=1';
    const ledParams = [];
    if (!inclTest) ledWhere += ' AND isTest = 0';
    if (start) { ledWhere += ' AND createdAt >= ?'; ledParams.push(start); }
    if (end) { ledWhere += ' AND createdAt <= ?'; ledParams.push(end); }

    const ledgerRows = db.prepare(`
      SELECT transactionType, paymentMethod, amount
      FROM financial_ledger
      ${ledWhere} AND status = 'posted' AND transactionType IN ('PAYMENT_RECEIVED', 'REFUND_ISSUED')
    `).all(...ledParams);

    let grossCollected = 0;
    let totalRefunds = 0;
    let refundsCount = 0;
    let paymentsCount = 0;

    const methodStats = {
      cash: { gross: 0, refunds: 0, net: 0, count: 0 },
      instapay: { gross: 0, refunds: 0, net: 0, count: 0 },
      bank_transfer: { gross: 0, refunds: 0, net: 0, count: 0 },
      vodafone_cash: { gross: 0, refunds: 0, net: 0, count: 0 },
      card: { gross: 0, refunds: 0, net: 0, count: 0 },
      balance: { gross: 0, refunds: 0, net: 0, count: 0 },
      other: { gross: 0, refunds: 0, net: 0, count: 0 },
      unclassified: { gross: 0, refunds: 0, net: 0, count: 0 }
    };

    for (const r of ledgerRows) {
      const amt = Number(r.amount) || 0;
      const m = normalizePaymentMethod(r.paymentMethod);
      const bucket = methodStats[m] ? m : 'other';
      if (r.transactionType === 'PAYMENT_RECEIVED') {
        grossCollected += amt;
        paymentsCount++;
        methodStats[bucket].gross += amt;
        methodStats[bucket].count++;
      } else if (r.transactionType === 'REFUND_ISSUED') {
        totalRefunds += amt;
        refundsCount++;
        methodStats[bucket].refunds += amt;
      }
    }

    Object.keys(methodStats).forEach(k => {
      methodStats[k].gross = Math.round(methodStats[k].gross * 100) / 100;
      methodStats[k].refunds = Math.round(methodStats[k].refunds * 100) / 100;
      methodStats[k].net = Math.round((methodStats[k].gross - methodStats[k].refunds) * 100) / 100;
    });

    const netCollected = Math.round((grossCollected - totalRefunds) * 100) / 100;
    const cashRevenue = methodStats.cash.net;
    const instapayRevenue = methodStats.instapay.net;
    const bankTransferRevenue = methodStats.bank_transfer.net;
    const cardRevenue = methodStats.card.net;
    const vodafoneCashRevenue = methodStats.vodafone_cash.net;
    const balanceRevenue = methodStats.balance.net;
    const otherPaymentMethodsRevenue = Math.round(
      (methodStats.bank_transfer.net + methodStats.vodafone_cash.net + methodStats.card.net + methodStats.balance.net + methodStats.other.net + methodStats.unclassified.net) * 100
    ) / 100;

    // 3. Operational Expenses Summary (Expense Date = expenses.expenseDate)
    let expWhere = "WHERE status = 'active'";
    const expParams = [];
    if (!inclTest) expWhere += ' AND isTest = 0';
    if (start) { expWhere += ' AND expenseDate >= ?'; expParams.push(start); }
    if (end) { expWhere += ' AND expenseDate <= ?'; expParams.push(end); }

    const expStmt = db.prepare(`
      SELECT
        COUNT(*) as expensesCount,
        COALESCE(SUM(amount), 0) as totalExpenses,
        COALESCE(SUM(CASE WHEN paymentMethod = 'cash' AND paidFromDrawer = 1 THEN amount ELSE 0 END), 0) as cashExpenses,
        COALESCE(SUM(CASE WHEN paymentMethod != 'cash' OR paidFromDrawer = 0 THEN amount ELSE 0 END), 0) as nonCashExpenses
      FROM expenses
      ${expWhere}
    `);
    const expRes = expStmt.get(...expParams);

    const totalBilled = Math.round(invRes.totalBilled * 100) / 100;
    const totalExpenses = Math.round((expRes.totalExpenses || 0) * 100) / 100;
    const netRevenue = Math.round((netCollected - totalExpenses) * 100) / 100;
    const netBilledRevenue = Math.round((totalBilled - totalExpenses) * 100) / 100;

    return {
      dateFilter: resolvedDates,
      invoicesCount: invRes.totalInvoices || 0,
      totalInvoices: invRes.totalInvoices || 0,
      activeInvoicesCount: invRes.activeInvoicesCount || 0,
      paidInvoicesCount: invRes.paidInvoicesCount || 0,
      partialInvoicesCount: invRes.partialInvoicesCount || 0,
      outstandingInvoicesCount: invRes.outstandingInvoicesCount || 0,
      voidedInvoicesCount: invRes.voidedInvoicesCount || 0,
      totalRevenue: totalBilled,
      totalBilled,
      totalPaid: Math.round(invRes.totalPaidOnBilledInvoices * 100) / 100,
      actualCollected: Math.round(grossCollected * 100) / 100,
      totalCollected: Math.round(grossCollected * 100) / 100,
      netCollected,
      totalRefunds: Math.round(totalRefunds * 100) / 100,
      refundsCount,
      paymentsCount,
      cashRevenue,
      cashGrossCollected: methodStats.cash.gross,
      cashRefunds: methodStats.cash.refunds,
      instapayRevenue,
      instapayGrossCollected: methodStats.instapay.gross,
      instapayRefunds: methodStats.instapay.refunds,
      bankTransferRevenue,
      bankTransferGrossCollected: methodStats.bank_transfer.gross,
      bankTransferRefunds: methodStats.bank_transfer.refunds,
      cardRevenue,
      cardGrossCollected: methodStats.card.gross,
      cardRefunds: methodStats.card.refunds,
      vodafoneCashRevenue,
      vodafoneCashGrossCollected: methodStats.vodafone_cash.gross,
      vodafoneCashRefunds: methodStats.vodafone_cash.refunds,
      balanceRevenue,
      otherPaymentMethodsRevenue,
      unclassifiedRevenue: methodStats.unclassified.net,
      paymentMethods: methodStats,
      totalOutstanding: Math.round(invRes.totalOutstanding * 100) / 100,
      totalDiscounts: Math.round((invRes.totalDiscounts || 0) * 100) / 100,
      totalVoided: Math.round(invRes.totalVoided * 100) / 100,
      totalExpenses,
      cashExpenses: Math.round((expRes.cashExpenses || 0) * 100) / 100,
      nonCashExpenses: Math.round((expRes.nonCashExpenses || 0) * 100) / 100,
      expensesCount: expRes.expensesCount || 0,
      netRevenue,
      netBilledRevenue,
      averageInvoiceValue: (invRes.activeInvoicesCount > 0)
        ? Math.round((invRes.totalBilled / invRes.activeInvoicesCount) * 100) / 100
        : 0,
      breakdown: {
        time: Math.round(invRes.timeRevenue * 100) / 100,
        wifi: Math.round(invRes.wifiRevenue * 100) / 100,
        orders: Math.round(invRes.ordersRevenue * 100) / 100
      }
    };
  },

  // --- Payment Methods Management & Breakdown ---
  getPaymentsList(filters = {}) {
    let sql = `
      SELECT
        p.*,
        COALESCE(c.name, 'عميل غير مسجل') as customerName,
        COALESCE(c.phone, '-') as customerPhone,
        COALESCE(i.invoiceNumber, p.invoiceNumber, p.invoiceId) as displayInvoiceNumber,
        COALESCE(i.billedAmount, 0) as invoiceBilledAmount,
        COALESCE(i.status, 'paid') as invoiceStatus
      FROM invoice_payments p
      LEFT JOIN customers c ON p.customerId = c.id
      LEFT JOIN invoices i ON p.invoiceId = i.id
      WHERE 1=1
    `;
    const params = [];

    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    if (isExcludeTest) {
      sql += ' AND p.isTest = 0';
    }
    if (filters.customerId && filters.customerId !== 'all') {
      sql += ' AND p.customerId = ?';
      params.push(filters.customerId);
    }
    if (filters.invoiceId && filters.invoiceId !== 'all') {
      sql += ' AND (p.invoiceId = ? OR p.invoiceNumber = ? OR i.invoiceNumber = ?)';
      params.push(filters.invoiceId, filters.invoiceId, filters.invoiceId);
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      const m = normalizePaymentMethod(filters.paymentMethod);
      if (m === 'other') {
        sql += " AND p.paymentMethod IN ('vodafone_cash', 'card', 'balance', 'other')";
      } else {
        sql += ' AND p.paymentMethod = ?';
        params.push(m);
      }
    }
    if (filters.status && filters.status !== 'all') {
      sql += ' AND p.status = ?';
      params.push(filters.status);
    }
    if (filters.search && String(filters.search).trim()) {
      const q = `%${String(filters.search).trim()}%`;
      sql += ' AND (p.id LIKE ? OR p.invoiceNumber LIKE ? OR i.invoiceNumber LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR p.referenceNumber LIKE ? OR p.notes LIKE ?)';
      params.push(q, q, q, q, q, q, q);
    }

    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });
    if (resolvedDates.startDate) {
      sql += ' AND p.paidAt >= ?';
      params.push(resolvedDates.startDate);
    }
    if (resolvedDates.endDate) {
      sql += ' AND p.paidAt <= ?';
      params.push(resolvedDates.endDate);
    }

    sql += ' ORDER BY p.paidAt DESC';
    if (filters.limit) {
      sql += ' LIMIT ?';
      params.push(Number(filters.limit));
      if (filters.offset) {
        sql += ' OFFSET ?';
        params.push(Number(filters.offset));
      }
    }

    const rows = db.prepare(sql).all(...params);
    return rows.map(r => ({
      ...r,
      invoiceNumber: r.displayInvoiceNumber,
      amount: Math.round((Number(r.amount) || 0) * 100) / 100,
      paymentMethod: normalizePaymentMethod(r.paymentMethod),
      isTest: Boolean(r.isTest)
    }));
  },

  getPaymentMethodsBreakdown(filters = {}) {
    const summary = this.getFinancialSummary({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate,
      excludeTest: filters.excludeTest,
      includeTest: filters.includeTest
    });
    const pm = summary.paymentMethods;

    const methodDefinitions = [
      { key: 'cash', label: 'كاش نقدي (Cash)' },
      { key: 'instapay', label: 'إنستا باي (InstaPay / IPN)' },
      { key: 'bank_transfer', label: 'تحويل بنكي (Bank Transfer)' },
      { key: 'vodafone_cash', label: 'فودافون كاش ومحافظ إلكترونية (Digital Wallets)' },
      { key: 'card', label: 'بطاقات بنكية / فيزا وماستركارد (Cards)' },
      { key: 'balance', label: 'رصيد العميل (Customer Balance)' },
      { key: 'other', label: 'طرق دفع أخرى (Other)' },
      { key: 'unclassified', label: 'غير مصنف (Unclassified)' }
    ];

    const table = methodDefinitions.map(def => {
      const stats = pm[def.key] || { gross: 0, refunds: 0, net: 0, count: 0 };
      return {
        method: def.key,
        label: def.label,
        grossCollected: stats.gross,
        refunds: stats.refunds,
        netCollected: stats.net,
        count: stats.count
      };
    });

    const otherGross = Math.round(((pm.bank_transfer?.gross || 0) + (pm.vodafone_cash?.gross || 0) + (pm.card?.gross || 0) + (pm.balance?.gross || 0) + (pm.other?.gross || 0) + (pm.unclassified?.gross || 0)) * 100) / 100;
    const otherRefunds = Math.round(((pm.bank_transfer?.refunds || 0) + (pm.vodafone_cash?.refunds || 0) + (pm.card?.refunds || 0) + (pm.balance?.refunds || 0) + (pm.other?.refunds || 0) + (pm.unclassified?.refunds || 0)) * 100) / 100;
    const otherNet = Math.round((otherGross - otherRefunds) * 100) / 100;
    const otherCount = (pm.bank_transfer?.count || 0) + (pm.vodafone_cash?.count || 0) + (pm.card?.count || 0) + (pm.balance?.count || 0) + (pm.other?.count || 0) + (pm.unclassified?.count || 0);

    return {
      dateFilter: summary.dateFilter,
      table,
      subBreakdown: {
        bank_transfer: pm.bank_transfer,
        vodafone_cash: pm.vodafone_cash,
        card: pm.card,
        balance: pm.balance,
        other: pm.other,
        unclassified: pm.unclassified
      },
      otherTotals: {
        grossCollected: otherGross,
        refunds: otherRefunds,
        netCollected: otherNet,
        count: otherCount
      },
      totals: {
        grossCollected: summary.totalCollected,
        totalRefunds: summary.totalRefunds,
        netCollected: summary.netCollected,
        paymentsCount: summary.paymentsCount
      }
    };
  },

  // --- Separate Revenue Categories & Drinks/Food Analytics ---
  getMenuCatalog() {
    return [
      {
        category: 'مشروبات ساخنة',
        items: [
          { id: 'tea', name: 'شاي', price: 15 },
          { id: 'green_tea', name: 'شاي أخضر', price: 15 },
          { id: 'turkish_coffee', name: 'قهوة تركي', price: 20 },
          { id: 'double_coffee', name: 'قهوة دبل / ميكس', price: 25 },
          { id: 'french_coffee', name: 'قهوة فرنساوي', price: 55 },
          { id: 'espresso', name: 'اسبريسو', price: 50 },
          { id: 'cappuccino', name: 'كابتشينو', price: 60 },
          { id: 'nescafe', name: 'نسكافيه', price: 25 },
          { id: 'karkadeh', name: 'كركديه', price: 20 }
        ]
      },
      {
        category: 'مشروبات باردة',
        items: [
          { id: 'cans', name: 'كانز كولا / شويبس', price: 20 },
          { id: 'spanish_latte', name: 'سبانيش لاتيه', price: 115 },
          { id: 'ice_latte', name: 'آيس لاتيه', price: 100 },
          { id: 'frappe_caramel', name: 'فرابيه كراميل', price: 110 }
        ]
      },
      {
        category: 'مياه ومرطبات',
        items: [
          { id: 'water', name: 'مياه معدنية', price: 10 }
        ]
      },
      {
        category: 'سناكس ومأكولات',
        items: [
          { id: 'snacks', name: 'سناكس / شيبسي', price: 15 },
          { id: 'long_chips', name: 'لونج شيبس (Long Chips)', price: 35 }
        ]
      }
    ];
  },

  getDrinksAndFoodAnalytics(filters = {}) {
    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });

    // Build lookup from MENU_CATALOG
    const catalog = this.getMenuCatalog();
    const productMetaByName = {};
    const productMetaById = {};
    const foodCategoryKeywords = ['سناكس', 'مأكولات', 'طعام', 'أطعمة', 'food', 'snack', 'ساندوتش', 'كرواسون', 'كيك', 'وافل', 'شيبسي', 'شيبس', 'chips', 'مولتو', 'بسكويت'];
    const waterKeywords = ['مياه', 'ميه', 'water', 'ازازه مياه'];
    const coldDrinkKeywords = ['كانز', 'كولا', 'شويبس', 'فرابيه', 'لاتيه', 'latte', 'ice', 'آيس', 'عصير', 'بارد'];

    const classifyType = (catName = '', itemName = '') => {
      const combined = `${catName} ${itemName}`.toLowerCase();
      for (const kw of foodCategoryKeywords) {
        if (combined.includes(kw)) return 'food';
      }
      return 'drinks';
    };

    const classifyCategory = (itemName = '') => {
      const lower = String(itemName || '').toLowerCase();
      for (const kw of foodCategoryKeywords) {
        if (lower.includes(kw)) return 'سناكس ومأكولات';
      }
      for (const kw of waterKeywords) {
        if (lower.includes(kw)) return 'مياه ومرطبات';
      }
      for (const kw of coldDrinkKeywords) {
        if (lower.includes(kw)) return 'مشروبات باردة';
      }
      return 'مشروبات ساخنة';
    };

    catalog.forEach(cat => {
      (cat.items || []).forEach(item => {
        const type = classifyType(cat.category, item.name);
        const meta = { id: item.id, name: item.name, category: cat.category, price: item.price, type };
        productMetaByName[item.name.trim()] = meta;
        productMetaById[item.id] = meta;
      });
    });

    // Query invoices + sessions in period
    let invSql = `
      SELECT
        i.id as invoiceId,
        i.invoiceNumber,
        i.sessionId,
        i.customerId,
        i.billedAmount,
        i.paidAmount,
        i.outstandingAmount,
        i.ordersTotal,
        i.status,
        i.createdAt,
        s.ordersJson
      FROM invoices i
      LEFT JOIN sessions s ON i.sessionId = s.id
      WHERE 1=1
    `;
    const invParams = [];
    if (isExcludeTest) invSql += ' AND i.isTest = 0';
    if (resolvedDates.startDate) { invSql += ' AND i.createdAt >= ?'; invParams.push(resolvedDates.startDate); }
    if (resolvedDates.endDate) { invSql += ' AND i.createdAt <= ?'; invParams.push(resolvedDates.endDate); }

    const invRows = db.prepare(invSql).all(...invParams);

    const filterProduct = filters.product && filters.product !== 'all' ? String(filters.product).trim().toLowerCase() : null;
    const filterCategory = filters.category && filters.category !== 'all' ? String(filters.category).trim() : null;

    let totalDrinksRevenue = 0;
    let totalFoodRevenue = 0;
    let totalOrdersRevenue = 0;
    let netCollectedOrdersRevenue = 0;
    let outstandingOrdersRevenue = 0;
    let ordersCount = 0; // Number of orders/sessions with F&B items matching filter
    let totalItemsSold = 0;

    const productSalesMap = {};
    const categorySalesMap = {};
    const cancelledOrdersList = [];
    let cancelledFromVoidedInvoicesCount = 0;
    let cancelledFromVoidedInvoicesAmount = 0;

    for (const row of invRows) {
      const isVoid = row.status === 'voided' || row.status === 'void';
      let items = [];
      try { items = JSON.parse(row.ordersJson || '[]'); } catch (e) { items = []; }

      // Fallback if invoice had ordersTotal > 0 but session ordersJson was empty
      if (items.length === 0 && Number(row.ordersTotal) > 0) {
        items = [{ id: 'UNSPECIFIED_ORDER', name: 'طلبات مشروبات وسناكس', price: Number(row.ordersTotal) }];
      }

      if (items.length === 0) continue;

      if (isVoid) {
        for (const item of items) {
          const itemName = String(item.name || 'مشروب').trim();
          const itemPrice = Number(item.price) || 0;
          const meta = productMetaByName[itemName] || productMetaById[item.id] || {
            id: item.id || itemName,
            name: itemName,
            category: classifyCategory(itemName),
            type: classifyType('', itemName)
          };
          if (filterCategory) {
            if (filterCategory === 'drinks' && meta.type !== 'drinks') continue;
            if (filterCategory === 'food' && meta.type !== 'food') continue;
            if (filterCategory !== 'drinks' && filterCategory !== 'food' && meta.category !== filterCategory) continue;
          }
          if (filterProduct && !itemName.toLowerCase().includes(filterProduct) && String(meta.id).toLowerCase() !== filterProduct) continue;

          cancelledFromVoidedInvoicesCount++;
          cancelledFromVoidedInvoicesAmount += itemPrice;
          cancelledOrdersList.push({
            id: `VOID-${row.invoiceId}-${item.id || cancelledFromVoidedInvoicesCount}`,
            itemName,
            category: meta.category,
            type: meta.type,
            amount: itemPrice,
            reason: `فاتورة ملغاة (#${row.invoiceNumber})`,
            customerId: row.customerId,
            sessionId: row.sessionId,
            invoiceNumber: row.invoiceNumber,
            timestamp: row.createdAt,
            source: 'voided_invoice'
          });
        }
        continue;
      }

      // Active invoice collection ratio
      const billed = Number(row.billedAmount) || 0;
      const paid = Number(row.paidAmount) || 0;
      const collectionRatio = billed > 0 ? Math.min(1, Math.max(0, paid / billed)) : 1;

      let matchedInThisOrder = false;
      for (const item of items) {
        const itemName = String(item.name || item.item || 'مشروب').trim();
        const itemQty = Math.max(1, Number(item.quantity) || 1);
        const unitPrice = Number(item.price ?? item.unitPrice) || 0;
        const itemPrice = item.totalAmount !== undefined ? Number(item.totalAmount) : (unitPrice * itemQty);
        const meta = productMetaByName[itemName] || productMetaById[item.id] || {
          id: item.id || itemName,
          name: itemName,
          category: classifyCategory(itemName),
          type: classifyType('', itemName)
        };

        if (filterCategory) {
          if (filterCategory === 'drinks' && meta.type !== 'drinks') continue;
          if (filterCategory === 'food' && meta.type !== 'food') continue;
          if (filterCategory !== 'drinks' && filterCategory !== 'food' && meta.category !== filterCategory) continue;
        }
        if (filterProduct && !itemName.toLowerCase().includes(filterProduct) && String(meta.id).toLowerCase() !== filterProduct) continue;

        matchedInThisOrder = true;
        totalItemsSold += itemQty;
        totalOrdersRevenue += itemPrice;
        if (meta.type === 'food') {
          totalFoodRevenue += itemPrice;
        } else {
          totalDrinksRevenue += itemPrice;
        }

        const itemCollected = itemPrice * collectionRatio;
        const itemOutstanding = Math.max(0, itemPrice - itemCollected);
        netCollectedOrdersRevenue += itemCollected;
        outstandingOrdersRevenue += itemOutstanding;

        if (!productSalesMap[itemName]) {
          productSalesMap[itemName] = {
            id: meta.id,
            name: itemName,
            category: meta.category,
            type: meta.type,
            unitPrice,
            quantitySold: 0,
            revenue: 0,
            collectedRevenue: 0,
            outstandingRevenue: 0,
            ordersSet: new Set()
          };
        }
        productSalesMap[itemName].quantitySold += itemQty;
        productSalesMap[itemName].revenue += itemPrice;
        productSalesMap[itemName].collectedRevenue += itemCollected;
        productSalesMap[itemName].outstandingRevenue += itemOutstanding;
        productSalesMap[itemName].ordersSet.add(row.invoiceId);

        if (!categorySalesMap[meta.category]) {
          categorySalesMap[meta.category] = {
            category: meta.category,
            type: meta.type,
            quantitySold: 0,
            revenue: 0,
            collectedRevenue: 0,
            productsSet: new Set()
          };
        }
        categorySalesMap[meta.category].quantitySold += itemQty;
        categorySalesMap[meta.category].revenue += itemPrice;
        categorySalesMap[meta.category].collectedRevenue += itemCollected;
        categorySalesMap[meta.category].productsSet.add(itemName);
      }

      if (matchedInThisOrder) {
        ordersCount += items.length;
      }
    }

    // Also include cancelled orders from audit_logs (action = 'ORDER_CANCELLED')
    let audSql = `SELECT * FROM audit_logs WHERE action = 'ORDER_CANCELLED'`;
    const audParams = [];
    if (isExcludeTest) audSql += ' AND isTest = 0';
    if (resolvedDates.startDate) { audSql += ' AND timestamp >= ?'; audParams.push(resolvedDates.startDate); }
    if (resolvedDates.endDate) { audSql += ' AND timestamp <= ?'; audParams.push(resolvedDates.endDate); }
    audSql += ' ORDER BY timestamp DESC';

    const cancelledLogs = db.prepare(audSql).all(...audParams);
    let cancelledAuditCount = 0;
    let cancelledAuditAmount = 0;

    for (const log of cancelledLogs) {
      let metaJson = {};
      try { metaJson = JSON.parse(log.metadataJson || '{}'); } catch (e) {}
      const nestedOrder = metaJson.order || {};
      const itemName = String(metaJson.itemName || nestedOrder.name || nestedOrder.item || 'طلب ملغى').trim();
      const cancQty = Math.max(1, Number(metaJson.quantity || nestedOrder.quantity) || 1);
      const origAmt = metaJson.originalAmount !== undefined
        ? Number(metaJson.originalAmount)
        : ((Number(nestedOrder.price || metaJson.price) || 0) * cancQty);
      const meta = productMetaByName[itemName] || {
        id: metaJson.orderId || nestedOrder.id || itemName,
        name: itemName,
        category: classifyCategory(itemName),
        type: classifyType('', itemName)
      };

      if (filterCategory) {
        if (filterCategory === 'drinks' && meta.type !== 'drinks') continue;
        if (filterCategory === 'food' && meta.type !== 'food') continue;
        if (filterCategory !== 'drinks' && filterCategory !== 'food' && meta.category !== filterCategory) continue;
      }
      if (filterProduct && !itemName.toLowerCase().includes(filterProduct) && String(meta.id).toLowerCase() !== filterProduct) continue;

      cancelledAuditCount++;
      cancelledAuditAmount += origAmt;
      cancelledOrdersList.push({
        id: log.id,
        orderId: metaJson.orderId || nestedOrder.id || log.entityId,
        itemName,
        productName: itemName,
        quantity: cancQty,
        category: meta.category,
        type: meta.type,
        amount: Math.round(origAmt * 100) / 100,
        totalAmount: Math.round(origAmt * 100) / 100,
        reason: metaJson.cancellationReason || log.description,
        customerId: metaJson.customerId || null,
        sessionId: log.sessionId || metaJson.sessionId || null,
        timestamp: log.timestamp,
        cancelledAt: log.timestamp,
        operator: log.operator,
        source: 'order_cancelled'
      });
    }

    const productSales = Object.values(productSalesMap)
      .map(p => ({
        id: p.id,
        name: p.name,
        productName: p.name,
        category: p.category,
        type: p.type,
        unitPrice: Math.round(p.unitPrice * 100) / 100,
        quantitySold: p.quantitySold,
        revenue: Math.round(p.revenue * 100) / 100,
        totalRevenue: Math.round(p.revenue * 100) / 100,
        collectedRevenue: Math.round(p.collectedRevenue * 100) / 100,
        netCollected: Math.round(p.collectedRevenue * 100) / 100,
        outstandingRevenue: Math.round(p.outstandingRevenue * 100) / 100,
        ordersCount: p.ordersSet.size
      }))
      .sort((a, b) => b.revenue - a.revenue || b.quantitySold - a.quantitySold);

    const categorySales = Object.values(categorySalesMap)
      .map(c => ({
        category: c.category,
        type: c.type,
        quantitySold: c.quantitySold,
        revenue: Math.round(c.revenue * 100) / 100,
        totalRevenue: Math.round(c.revenue * 100) / 100,
        collectedRevenue: Math.round(c.collectedRevenue * 100) / 100,
        productsCount: c.productsSet.size
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const roundedDrinksRev = Math.round(totalDrinksRevenue * 100) / 100;
    const roundedFoodRev = Math.round(totalFoodRevenue * 100) / 100;
    const roundedTotalOrdersRev = Math.round(totalOrdersRevenue * 100) / 100;
    const roundedNetCollectedOrdersRev = Math.round(netCollectedOrdersRevenue * 100) / 100;
    const roundedCancelledAmt = Math.round((cancelledAuditAmount + cancelledFromVoidedInvoicesAmount) * 100) / 100;
    const totalCancCount = cancelledAuditCount + cancelledFromVoidedInvoicesCount;

    return {
      dateFilter: resolvedDates,
      totalDrinksRevenue: roundedDrinksRev,
      totalFoodRevenue: roundedFoodRev,
      totalOrdersRevenue: roundedTotalOrdersRev,
      netCollectedOrdersRevenue: roundedNetCollectedOrdersRev,
      outstandingOrdersRevenue: Math.round(outstandingOrdersRevenue * 100) / 100,
      ordersCount,
      totalItemsSold,
      cancelledOrdersCount: totalCancCount,
      cancelledOrdersAmount: roundedCancelledAmt,
      cancelledDuringSessionCount: cancelledAuditCount,
      cancelledDuringSessionAmount: Math.round(cancelledAuditAmount * 100) / 100,
      cancelledFromVoidedInvoicesCount,
      cancelledFromVoidedInvoicesAmount: Math.round(cancelledFromVoidedInvoicesAmount * 100) / 100,
      summary: {
        drinksRevenue: roundedDrinksRev,
        foodRevenue: roundedFoodRev,
        totalRevenue: roundedTotalOrdersRev,
        netCollectedAmount: roundedNetCollectedOrdersRev,
        totalOrdersCount: ordersCount,
        totalQuantitySold: totalItemsSold,
        cancelledOrdersCount: totalCancCount,
        cancelledRevenueAmount: roundedCancelledAmt
      },
      productSales,
      products: productSales,
      categorySales,
      categories: categorySales,
      cancelledOrders: cancelledOrdersList.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))),
      availableCategories: catalog.map(c => c.category),
      availableProducts: catalog.flatMap(c => (c.items || []).map(i => ({ id: i.id, name: i.name, category: c.category, price: i.price })))
    };
  },

  getRevenueCategoriesBreakdown(filters = {}) {
    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });

    let invWhere = "WHERE status != 'voided' AND status != 'void'";
    const invParams = [];
    if (isExcludeTest) invWhere += ' AND isTest = 0';
    if (resolvedDates.startDate) { invWhere += ' AND createdAt >= ?'; invParams.push(resolvedDates.startDate); }
    if (resolvedDates.endDate) { invWhere += ' AND createdAt <= ?'; invParams.push(resolvedDates.endDate); }

    const invRows = db.prepare(`
      SELECT id, billedAmount, paidAmount, outstandingAmount, timeCost, wifiFee, ordersTotal, discount, subtotal
      FROM invoices
      ${invWhere}
    `).all(...invParams);

    let grossTimeCharges = 0;
    let totalDiscounts = 0;
    let netSessionBilled = 0;
    let collectedSessionRevenue = 0;
    let outstandingSessionRevenue = 0;
    let sessionsCount = 0;

    let wifiVouchersRevenue = 0;
    let collectedServicesRevenue = 0;
    let outstandingServicesRevenue = 0;
    let servicesInvoicesCount = 0;

    for (const inv of invRows) {
      const timeCost = Number(inv.timeCost) || 0;
      const wifiFee = Number(inv.wifiFee) || 0;
      const discount = Number(inv.discount) || 0;
      const billed = Number(inv.billedAmount) || 0;
      const paid = Number(inv.paidAmount) || 0;
      const ratio = billed > 0 ? Math.min(1, Math.max(0, paid / billed)) : 1;

      if (timeCost > 0 || discount > 0) {
        sessionsCount++;
      }
      grossTimeCharges += timeCost;
      totalDiscounts += discount;
      const netTimeForInv = Math.max(0, timeCost - discount);
      netSessionBilled += netTimeForInv;
      collectedSessionRevenue += netTimeForInv * ratio;
      outstandingSessionRevenue += netTimeForInv * (1 - ratio);

      if (wifiFee > 0) {
        servicesInvoicesCount++;
        wifiVouchersRevenue += wifiFee;
        collectedServicesRevenue += wifiFee * ratio;
        outstandingServicesRevenue += wifiFee * (1 - ratio);
      }
    }

    const drinksAndFood = this.getDrinksAndFoodAnalytics(filters);
    const expensesList = this.getExpenses(filters);

    const expensesByCategory = {};
    let totalExpenses = 0;
    let cashExpenses = 0;
    let nonCashExpenses = 0;

    for (const exp of expensesList) {
      if (exp.status !== 'active') continue;
      const amt = Number(exp.amount) || 0;
      totalExpenses += amt;
      if (exp.paymentMethod === 'cash' && exp.paidFromDrawer) {
        cashExpenses += amt;
      } else {
        nonCashExpenses += amt;
      }
      const cat = exp.category || 'other';
      if (!expensesByCategory[cat]) {
        expensesByCategory[cat] = { category: cat, count: 0, amount: 0 };
      }
      expensesByCategory[cat].count++;
      expensesByCategory[cat].amount = Math.round((expensesByCategory[cat].amount + amt) * 100) / 100;
    }

    return {
      dateFilter: resolvedDates,
      sessionRevenue: {
        sessionsCount,
        grossTimeCharges: Math.round(grossTimeCharges * 100) / 100,
        grossSessionCharges: Math.round(grossTimeCharges * 100) / 100,
        hourlyPricingCharges: Math.round(grossTimeCharges * 100) / 100,
        subscriptionRevenue: 0,
        discountsAndAdjustments: Math.round(totalDiscounts * 100) / 100,
        discountsApplied: Math.round(totalDiscounts * 100) / 100,
        netSessionBilled: Math.round(netSessionBilled * 100) / 100,
        netSessionRevenue: Math.round(netSessionBilled * 100) / 100,
        collectedSessionRevenue: Math.round(collectedSessionRevenue * 100) / 100,
        outstandingSessionRevenue: Math.round(outstandingSessionRevenue * 100) / 100,
        averageSessionCharge: sessionsCount > 0 ? Math.round((grossTimeCharges / sessionsCount) * 100) / 100 : 0
      },
      drinksAndFood,
      drinksAndFoodRevenue: {
        ...drinksAndFood,
        drinksRevenue: drinksAndFood.totalDrinksRevenue,
        foodRevenue: drinksAndFood.totalFoodRevenue,
        totalBilled: drinksAndFood.totalOrdersRevenue,
        netCollected: drinksAndFood.netCollectedOrdersRevenue
      },
      additionalServices: {
        servicesInvoicesCount,
        wifiVouchersRevenue: Math.round(wifiVouchersRevenue * 100) / 100,
        wifiRevenue: Math.round(wifiVouchersRevenue * 100) / 100,
        otherServicesRevenue: 0,
        totalServicesBilled: Math.round(wifiVouchersRevenue * 100) / 100,
        totalBilled: Math.round(wifiVouchersRevenue * 100) / 100,
        collectedServicesRevenue: Math.round(collectedServicesRevenue * 100) / 100,
        outstandingServicesRevenue: Math.round(outstandingServicesRevenue * 100) / 100
      },
      expenses: {
        expensesCount: expensesList.filter(e => e.status === 'active').length,
        totalExpenses: Math.round(totalExpenses * 100) / 100,
        cashExpenses: Math.round(cashExpenses * 100) / 100,
        nonCashExpenses: Math.round(nonCashExpenses * 100) / 100,
        byCategory: Object.values(expensesByCategory).sort((a, b) => b.amount - a.amount)
      }
    };
  },

  // --- Operational Expenses Management ---
  addExpense(data = {}, operator = 'local-system') {
    return executeTransaction(() => {
      const title = String(data.title || data.reason || data.description || '').trim();
      if (!title) throw new Error('يرجى إدخال بيان / سبب المصروف');

      const amount = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (isNaN(amount) || amount <= 0) {
        throw new Error('يرجى إدخال قيمة مصروف صحيحة أكبر من الصفر');
      }

      const category = String(data.category || 'other').trim();
      const paymentMethod = normalizePaymentMethod(data.paymentMethod || 'cash');
      const paidFromDrawer = data.paidFromDrawer !== undefined ? (data.paidFromDrawer ? 1 : 0) : (paymentMethod === 'cash' ? 1 : 0);
      const referenceNumber = data.referenceNumber ? String(data.referenceNumber).trim() : null;
      const notes = data.notes ? String(data.notes).trim() : '';
      const op = data.operator || operator || 'local-system';
      const nowIso = data.expenseDate ? new Date(data.expenseDate).toISOString() : new Date().toISOString();
      const bDate = data.businessDate || toLocalBusinessDate(nowIso);
      const isTest = data.isTest ? 1 : 0;

      const expId = generateExpenseId();
      const txnId = generateTxnId();
      let cashOpId = null;

      // 1. Record in financial_ledger as EXPENSE_RECORDED (distinct from revenue/sales)
      db.prepare(`
        INSERT INTO financial_ledger (
          id, transactionType, direction, amount, paymentMethod, referenceNumber,
          category, businessDate, operator, description, status, sourceModule, createdAt, isTest
        )
        VALUES (?, 'EXPENSE_RECORDED', 'DEBIT', ?, ?, ?, ?, ?, ?, ?, 'posted', 'expenses_module', ?, ?)
      `).run(
        txnId,
        amount,
        paymentMethod,
        referenceNumber,
        category,
        bDate,
        op,
        `مصروف تشغيلي (${category}): ${title}${notes ? ` - ${notes}` : ''}`,
        nowIso,
        isTest
      );

      // 2. If paid in cash from drawer, record in cash_drawer_ops as CASH_EXPENSE
      if (paymentMethod === 'cash' && paidFromDrawer) {
        cashOpId = generateCashOpId();
        db.prepare(`
          INSERT INTO cash_drawer_ops (
            id, businessDate, opType, direction, amount, category, reason,
            referenceId, operator, notes, status, isTest, createdAt
          )
          VALUES (?, ?, 'CASH_EXPENSE', 'OUT', ?, ?, ?, ?, ?, ?, 'active', ?, ?)
        `).run(
          cashOpId,
          bDate,
          amount,
          category,
          title,
          expId,
          op,
          notes,
          isTest,
          nowIso
        );
      }

      // 3. Insert into expenses table
      db.prepare(`
        INSERT INTO expenses (
          id, category, title, amount, paymentMethod, paidFromDrawer, referenceNumber,
          notes, operator, expenseDate, businessDate, status, ledgerId, cashOpId,
          isTest, createdAt, updatedAt
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
      `).run(
        expId,
        category,
        title,
        amount,
        paymentMethod,
        paidFromDrawer,
        referenceNumber,
        notes,
        op,
        nowIso,
        bDate,
        txnId,
        cashOpId,
        isTest,
        nowIso,
        nowIso
      );

      logAudit({
        category: 'EXPENSE',
        action: 'EXPENSE_RECORDED',
        operator: op,
        entityType: 'expense',
        entityId: expId,
        transactionId: txnId,
        description: `تسجيل مصروف تشغيلي بقيمة ${amount.toFixed(2)} EGP (${title}) - طريقة الدفع: ${paymentMethod}`,
        metadata: { expenseId: expId, title, category, amount, paymentMethod, paidFromDrawer: Boolean(paidFromDrawer), businessDate: bDate },
        isTest: Boolean(isTest)
      });

      const created = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(expId);
      return {
        success: true,
        expense: {
          ...created,
          paidFromDrawer: Boolean(created.paidFromDrawer),
          isTest: Boolean(created.isTest)
        }
      };
    });
  },

  getExpenses(filters = {}) {
    let sql = `SELECT * FROM expenses WHERE 1=1`;
    const params = [];

    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    if (isExcludeTest) {
      sql += ' AND isTest = 0';
    }
    if (filters.status && filters.status !== 'all') {
      sql += ' AND status = ?';
      params.push(filters.status);
    } else if (!filters.includeCancelled) {
      sql += " AND status = 'active'";
    }
    if (filters.category && filters.category !== 'all') {
      sql += ' AND category = ?';
      params.push(filters.category);
    }
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      sql += ' AND paymentMethod = ?';
      params.push(normalizePaymentMethod(filters.paymentMethod));
    }
    if (filters.search && String(filters.search).trim()) {
      const q = `%${String(filters.search).trim()}%`;
      sql += ' AND (title LIKE ? OR notes LIKE ? OR category LIKE ? OR referenceNumber LIKE ? OR id LIKE ?)';
      params.push(q, q, q, q, q);
    }

    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });
    if (resolvedDates.startDate) {
      sql += ' AND expenseDate >= ?';
      params.push(resolvedDates.startDate);
    }
    if (resolvedDates.endDate) {
      sql += ' AND expenseDate <= ?';
      params.push(resolvedDates.endDate);
    }

    sql += ' ORDER BY expenseDate DESC';
    if (filters.limit) {
      sql += ' LIMIT ?';
      params.push(Number(filters.limit));
      if (filters.offset) {
        sql += ' OFFSET ?';
        params.push(Number(filters.offset));
      }
    }

    const rows = db.prepare(sql).all(...params);
    return rows.map(r => ({
      ...r,
      amount: Math.round((Number(r.amount) || 0) * 100) / 100,
      paidFromDrawer: Boolean(r.paidFromDrawer),
      isTest: Boolean(r.isTest)
    }));
  },

  cancelExpense(expenseId, reason = '', operator = 'local-system') {
    return executeTransaction(() => {
      const exp = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(expenseId);
      if (!exp) throw new Error('المصروف غير موجود');
      if (exp.status === 'cancelled') throw new Error('تم إلغاء هذا المصروف مسبقاً');

      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE expenses SET status = 'cancelled', cancelledAt = ?, cancelReason = ?, updatedAt = ?
        WHERE id = ?
      `).run(nowIso, reason || 'إلغاء إداري', nowIso, expenseId);

      if (exp.cashOpId) {
        db.prepare(`UPDATE cash_drawer_ops SET status = 'cancelled' WHERE id = ?`).run(exp.cashOpId);
      }
      if (exp.ledgerId) {
        db.prepare(`UPDATE financial_ledger SET status = 'cancelled' WHERE id = ?`).run(exp.ledgerId);
      }

      logAudit({
        category: 'EXPENSE',
        action: 'EXPENSE_CANCELLED',
        operator,
        entityType: 'expense',
        entityId: exp.id,
        description: `إلغاء مصروف تشغيلي (${exp.title}) بقيمة ${Number(exp.amount).toFixed(2)} EGP - السبب: ${reason || 'إلغاء إداري'}`,
        metadata: { expenseId: exp.id, amount: exp.amount, reason },
        isTest: Boolean(exp.isTest)
      });

      return { success: true, expenseId: exp.id };
    });
  },

  // --- Cash Drawer Management (إدارة الخزنة) ---
  getCashDrawerState(options = {}) {
    const isExcludeTest = options.excludeTest !== undefined ? Boolean(Number(options.excludeTest)) : !Boolean(options.includeTest);
    const targetDate = options.businessDate || options.customDate || options.date || toLocalBusinessDate(new Date());

    // Resolve date bounds for the requested businessDate (or range if explicitly requested)
    let resolvedDates;
    if (options.range && options.range !== 'today' && options.range !== 'customDate') {
      resolvedDates = resolveFinancialDateFilter({
        range: options.range,
        customDate: options.customDate || options.date,
        startDate: options.startDate,
        endDate: options.endDate
      });
    } else {
      resolvedDates = resolveFinancialDateFilter({
        range: 'customDate',
        customDate: targetDate
      });
    }

    const bDate = resolvedDates.startBusinessDate || targetDate;
    const startIso = resolvedDates.startDate;
    const endIso = resolvedDates.endDate;

    // 1. Opening Balance for this businessDate (or Period)
    let opWhere = "WHERE 1=1";
    const opParams = [];
    if (isExcludeTest) opWhere += ' AND isTest = 0';
    if (resolvedDates.period === 'customDate' || resolvedDates.period === 'today' || resolvedDates.period === 'yesterday') {
      opWhere += ' AND businessDate = ?';
      opParams.push(bDate);
    } else {
      if (startIso) { opWhere += ' AND createdAt >= ?'; opParams.push(startIso); }
      if (endIso) { opWhere += ' AND createdAt <= ?'; opParams.push(endIso); }
    }

    const drawerOps = db.prepare(`SELECT * FROM cash_drawer_ops ${opWhere} ORDER BY createdAt ASC`).all(...opParams);

    // Latest Opening Balance entry in this period (or 0 if none set)
    const openingEntries = drawerOps.filter(o => o.opType === 'OPENING_BALANCE' && o.status === 'active');
    const latestOpeningEntry = openingEntries.length > 0 ? openingEntries[openingEntries.length - 1] : null;
    const openingCashBalance = latestOpeningEntry ? Math.round((Number(latestOpeningEntry.amount) || 0) * 100) / 100 : 0;

    // 2. Cash Payments Received & Cash Refunds from financial_ledger
    let ledWhere = "WHERE status = 'posted' AND paymentMethod = 'cash'";
    const ledParams = [];
    if (isExcludeTest) ledWhere += ' AND isTest = 0';
    if (startIso) { ledWhere += ' AND createdAt >= ?'; ledParams.push(startIso); }
    if (endIso) { ledWhere += ' AND createdAt <= ?'; ledParams.push(endIso); }

    const cashLedgerRows = db.prepare(`
      SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
      FROM financial_ledger l
      LEFT JOIN customers c ON l.customerId = c.id
      LEFT JOIN invoices i ON l.invoiceId = i.id
      ${ledWhere.replace(/status/g, 'l.status').replace(/paymentMethod/g, 'l.paymentMethod').replace(/isTest/g, 'l.isTest').replace(/createdAt/g, 'l.createdAt')}
      ORDER BY l.createdAt ASC
    `).all(...ledParams);

    let cashPaymentsReceived = 0;
    let cashRefunds = 0;
    let cashPaymentsCount = 0;
    let cashRefundsCount = 0;

    for (const r of cashLedgerRows) {
      const amt = Number(r.amount) || 0;
      if (r.transactionType === 'PAYMENT_RECEIVED') {
        cashPaymentsReceived += amt;
        cashPaymentsCount++;
      } else if (r.transactionType === 'REFUND_ISSUED') {
        cashRefunds += amt;
        cashRefundsCount++;
      }
    }
    cashPaymentsReceived = Math.round(cashPaymentsReceived * 100) / 100;
    cashRefunds = Math.round(cashRefunds * 100) / 100;

    // 3. Other Cash In & Cash Withdrawals from cash_drawer_ops
    let otherCashIn = 0;
    let cashWithdrawals = 0;
    let cashAdjustmentsTotal = 0;

    for (const op of drawerOps) {
      const amt = Number(op.amount) || 0;
      if (op.opType === 'CASH_IN') {
        if (op.status !== 'cancelled') {
          otherCashIn += amt;
        }
      } else if (op.opType === 'CASH_IN_REVERSAL') {
        // Reversal of Cash In
      } else if (op.opType === 'CASH_OUT') {
        if (op.status !== 'cancelled') {
          cashWithdrawals += amt;
        }
      } else if (op.opType === 'CASH_OUT_REVERSAL') {
        // Reversal of Cash Out
      } else if (op.opType === 'CASH_ADJUSTMENT') {
        if (op.status === 'active') {
          cashAdjustmentsTotal += amt;
        }
      }
    }
    otherCashIn = Math.round(otherCashIn * 100) / 100;
    cashWithdrawals = Math.round(cashWithdrawals * 100) / 100;
    cashAdjustmentsTotal = Math.round(cashAdjustmentsTotal * 100) / 100;

    // 4. Cash Expenses from expenses table
    let expWhere = "WHERE status = 'active' AND paymentMethod = 'cash' AND paidFromDrawer = 1";
    const expParams = [];
    if (isExcludeTest) expWhere += ' AND isTest = 0';
    if (startIso) { expWhere += ' AND expenseDate >= ?'; expParams.push(startIso); }
    if (endIso) { expWhere += ' AND expenseDate <= ?'; expParams.push(endIso); }

    const cashExpenseRows = db.prepare(`SELECT * FROM expenses ${expWhere} ORDER BY expenseDate ASC`).all(...expParams);
    let cashExpenses = 0;
    for (const e of cashExpenseRows) {
      cashExpenses += Number(e.amount) || 0;
    }
    cashExpenses = Math.round(cashExpenses * 100) / 100;

    // 5. Formula Calculation:
    // Opening Cash Balance + Cash Payments Received + Other Cash In - Cash Refunds - Cash Withdrawals - Cash Expenses
    const formulaExpectedCashBalance = Math.round(
      (openingCashBalance + cashPaymentsReceived + otherCashIn - cashRefunds - cashWithdrawals - cashExpenses) * 100
    ) / 100;

    const expectedCashBalance = Math.round((formulaExpectedCashBalance + cashAdjustmentsTotal) * 100) / 100;

    // 6. Adjustments & Manual Counts Audit Trail
    const adjustmentsHistory = drawerOps
      .filter(o => o.opType === 'CASH_ADJUSTMENT')
      .map(o => ({
        id: o.id,
        businessDate: o.businessDate,
        previousBalance: Math.round((Number(o.previousBalance) || 0) * 100) / 100,
        adjustmentAmount: Math.round((Number(o.amount) || 0) * 100) / 100,
        newBalance: Math.round((Number(o.newBalance) || 0) * 100) / 100,
        expectedBalance: Math.round((Number(o.expectedBalance) || 0) * 100) / 100,
        actualCountedCash: Math.round((Number(o.actualCountedCash) || 0) * 100) / 100,
        variance: Math.round((Number(o.variance) || 0) * 100) / 100,
        reason: o.reason,
        operator: o.operator,
        notes: o.notes,
        timestamp: o.createdAt,
        isTest: Boolean(o.isTest)
      }))
      .reverse();

    const latestCount = adjustmentsHistory.length > 0 ? adjustmentsHistory[0] : null;

    // 7. Digital Payments & Non-Cash Ledger Rows
    let nonCashWhere = "WHERE status = 'posted' AND (paymentMethod IS NULL OR paymentMethod != 'cash')";
    const nonCashParams = [];
    if (isExcludeTest) nonCashWhere += ' AND isTest = 0';
    if (startIso) { nonCashWhere += ' AND createdAt >= ?'; nonCashParams.push(startIso); }
    if (endIso) { nonCashWhere += ' AND createdAt <= ?'; nonCashParams.push(endIso); }

    const nonCashLedgerRows = db.prepare(`
      SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
      FROM financial_ledger l
      LEFT JOIN customers c ON l.customerId = c.id
      LEFT JOIN invoices i ON l.invoiceId = i.id
      ${nonCashWhere.replace(/status/g, 'l.status').replace(/paymentMethod/g, 'l.paymentMethod').replace(/isTest/g, 'l.isTest').replace(/createdAt/g, 'l.createdAt')}
      ORDER BY l.createdAt ASC
    `).all(...nonCashParams);

    let instapayGross = 0;
    let instapayRefunds = 0;
    let instapayCount = 0;

    let bankTransferGross = 0;
    let bankTransferRefunds = 0;
    let bankTransferCount = 0;

    let cardGross = 0;
    let cardRefunds = 0;
    let cardCount = 0;

    let vodafoneGross = 0;
    let vodafoneRefunds = 0;
    let vodafoneCount = 0;

    let otherDigitalGross = 0;
    let otherDigitalRefunds = 0;
    let otherDigitalCount = 0;

    const digitalBreakdown = {
      instapay: { gross: 0, refunds: 0, net: 0, count: 0, label: 'إنستا باي (InstaPay)' },
      bank_transfer: { gross: 0, refunds: 0, net: 0, count: 0, label: 'تحويل بنكي (Bank Transfer)' },
      vodafone_cash: { gross: 0, refunds: 0, net: 0, count: 0, label: 'فودافون كاش ومحافظ إلكترونية' },
      card: { gross: 0, refunds: 0, net: 0, count: 0, label: 'بطاقة بنكية (Card)' },
      balance: { gross: 0, refunds: 0, net: 0, count: 0, label: 'رصيد العميل' },
      other: { gross: 0, refunds: 0, net: 0, count: 0, label: 'طرق أخرى' },
      unclassified: { gross: 0, refunds: 0, net: 0, count: 0, label: 'غير مصنف' }
    };

    for (const r of nonCashLedgerRows) {
      const amt = Number(r.amount) || 0;
      const m = normalizePaymentMethod(r.paymentMethod);
      if (m === 'cash') continue; // Extra safety guard: physical cash is strictly excluded
      const bucket = digitalBreakdown[m] ? m : 'other';

      if (r.transactionType === 'PAYMENT_RECEIVED') {
        if (m === 'instapay') {
          instapayGross += amt;
          instapayCount++;
        } else if (m === 'bank_transfer') {
          bankTransferGross += amt;
          bankTransferCount++;
        } else if (m === 'card') {
          cardGross += amt;
          cardCount++;
        } else if (m === 'vodafone_cash') {
          vodafoneGross += amt;
          vodafoneCount++;
        } else {
          otherDigitalGross += amt;
          otherDigitalCount++;
        }
        digitalBreakdown[bucket].gross += amt;
        digitalBreakdown[bucket].count++;
      } else if (r.transactionType === 'REFUND_ISSUED') {
        if (m === 'instapay') {
          instapayRefunds += amt;
        } else if (m === 'bank_transfer') {
          bankTransferRefunds += amt;
        } else if (m === 'card') {
          cardRefunds += amt;
        } else if (m === 'vodafone_cash') {
          vodafoneRefunds += amt;
        } else {
          otherDigitalRefunds += amt;
        }
        digitalBreakdown[bucket].refunds += amt;
      }
    }

    instapayGross = Math.round(instapayGross * 100) / 100;
    instapayRefunds = Math.round(instapayRefunds * 100) / 100;
    const instapayCollected = Math.round((instapayGross - instapayRefunds) * 100) / 100;

    bankTransferGross = Math.round(bankTransferGross * 100) / 100;
    bankTransferRefunds = Math.round(bankTransferRefunds * 100) / 100;
    const bankTransferCollected = Math.round((bankTransferGross - bankTransferRefunds) * 100) / 100;

    cardGross = Math.round(cardGross * 100) / 100;
    cardRefunds = Math.round(cardRefunds * 100) / 100;
    const cardCollected = Math.round((cardGross - cardRefunds) * 100) / 100;

    vodafoneGross = Math.round(vodafoneGross * 100) / 100;
    vodafoneRefunds = Math.round(vodafoneRefunds * 100) / 100;
    const vodafoneCashCollected = Math.round((vodafoneGross - vodafoneRefunds) * 100) / 100;

    otherDigitalGross = Math.round(otherDigitalGross * 100) / 100;
    otherDigitalRefunds = Math.round(otherDigitalRefunds * 100) / 100;
    const otherDigitalCollected = Math.round((otherDigitalGross - otherDigitalRefunds) * 100) / 100;

    const totalNonCashCollected = Math.round((instapayCollected + bankTransferCollected + cardCollected + vodafoneCashCollected + otherDigitalCollected) * 100) / 100;

    Object.keys(digitalBreakdown).forEach(k => {
      digitalBreakdown[k].gross = Math.round(digitalBreakdown[k].gross * 100) / 100;
      digitalBreakdown[k].refunds = Math.round(digitalBreakdown[k].refunds * 100) / 100;
      digitalBreakdown[k].net = Math.round((digitalBreakdown[k].gross - digitalBreakdown[k].refunds) * 100) / 100;
    });

    // Digital expenses (paid from outside physical drawer)
    let digExpWhere = "WHERE status = 'active' AND (paidFromDrawer = 0 OR paymentMethod != 'cash')";
    const digExpParams = [];
    if (isExcludeTest) digExpWhere += ' AND isTest = 0';
    if (startIso) { digExpWhere += ' AND expenseDate >= ?'; digExpParams.push(startIso); }
    if (endIso) { digExpWhere += ' AND expenseDate <= ?'; digExpParams.push(endIso); }

    const digExpenseRows = db.prepare(`SELECT * FROM expenses ${digExpWhere} ORDER BY expenseDate ASC`).all(...digExpParams);
    let digitalExpenses = 0;
    for (const e of digExpenseRows) {
      digitalExpenses += Number(e.amount) || 0;
    }
    digitalExpenses = Math.round(digitalExpenses * 100) / 100;

    const digitalSummary = {
      instapayGross,
      instapayRefunds,
      instapayCollected,
      instapayCount,
      bankTransferGross,
      bankTransferRefunds,
      bankTransferCollected,
      bankTransferCount,
      cardGross,
      cardRefunds,
      cardCollected,
      cardCount,
      vodafoneCashGross: vodafoneGross,
      vodafoneCashRefunds: vodafoneRefunds,
      vodafoneCashCollected,
      vodafoneCashCount: vodafoneCount,
      otherDigitalGross,
      otherDigitalRefunds,
      otherDigitalCollected,
      otherDigitalCount,
      totalNonCashCollected,
      digitalPaymentsCount: instapayCount + bankTransferCount + cardCount + vodafoneCount + otherDigitalCount,
      digitalExpenses,
      breakdown: digitalBreakdown
    };

    // 8. Complete Unified Treasury & Cash Audit Trail (ALL Cash + Digital movements)
    const movements = [];

    // (A) Cash drawer operations
    for (const op of drawerOps) {
      if (op.opType === 'CASH_EXPENSE') continue; // Represented via cashExpenseRows to avoid duplicate display
      const isCancelled = op.status === 'cancelled';
      const isReversal = op.opType === 'CASH_IN_REVERSAL' || op.opType === 'CASH_OUT_REVERSAL';

      let reasonText = op.reason || op.notes || '';
      if (!reasonText) {
        if (op.opType === 'CASH_IN') reasonText = 'توريد نقدية إضافي';
        else if (op.opType === 'CASH_OUT') reasonText = 'سحب نقدية';
        else if (op.opType === 'CASH_IN_REVERSAL') reasonText = `عملية عكسية لإلغاء توريد نقدية #${op.referenceId || ''}`;
        else if (op.opType === 'CASH_OUT_REVERSAL') reasonText = `عملية عكسية لإلغاء سحب نقدي #${op.referenceId || ''}`;
        else if (op.opType === 'OPENING_BALANCE') reasonText = 'رصيد افتتاحي';
        else reasonText = 'تسوية جرد';
      }

      let catText = op.category;
      if (!catText) {
        if (op.opType === 'CASH_IN_REVERSAL') catText = 'حركة عكسية (إلغاء توريد)';
        else if (op.opType === 'CASH_OUT_REVERSAL') catText = 'حركة عكسية (إلغاء سحب)';
        else catText = op.opType;
      }

      movements.push({
        id: op.id,
        type: op.opType,
        direction: op.direction,
        amount: Math.round((Number(op.amount) || 0) * 100) / 100,
        category: catText,
        paymentMethod: 'cash',
        paymentMethodLabel: 'كاش نقدي',
        accountKey: 'cash',
        accountLabel: '💵 الخزنة النقدية (Physical Cash)',
        reason: reasonText,
        operator: op.operator,
        timestamp: op.createdAt,
        businessDate: op.businessDate,
        referenceNumber: op.referenceId || op.id,
        variance: op.variance,
        status: op.status || 'active',
        isCancelled: isCancelled,
        cancelledAt: op.cancelledAt || null,
        cancelledBy: op.cancelledBy || null,
        cancelReason: op.cancelReason || null,
        reversalOpId: op.reversalOpId || null,
        isReversal: isReversal,
        cancellable: !isCancelled && !isReversal && ['CASH_IN', 'CASH_OUT'].includes(op.opType)
      });
    }

    // (B) Cash ledger rows (Cash payments and cash refunds)
    for (const r of cashLedgerRows) {
      if (r.transactionType === 'PAYMENT_RECEIVED' || r.transactionType === 'REFUND_ISSUED') {
        movements.push({
          id: r.id,
          type: r.transactionType === 'PAYMENT_RECEIVED' ? 'CASH_PAYMENT' : 'CASH_REFUND',
          direction: r.transactionType === 'PAYMENT_RECEIVED' ? 'IN' : 'OUT',
          amount: Math.round((Number(r.amount) || 0) * 100) / 100,
          category: r.transactionType === 'PAYMENT_RECEIVED' ? 'تحصيل فواتير نقداً' : 'استرداد نقدي',
          paymentMethod: 'cash',
          paymentMethodLabel: 'كاش نقدي',
          accountKey: 'cash',
          accountLabel: '💵 الخزنة النقدية (Physical Cash)',
          reason: r.description || `فاتورة #${r.invoiceNumber} (${r.customerName})`,
          operator: r.operator || 'local-system',
          timestamp: r.createdAt,
          businessDate: r.businessDate || toLocalBusinessDate(r.createdAt),
          referenceNumber: r.referenceNumber || r.invoiceNumber,
          invoiceId: r.invoiceId,
          invoiceNumber: r.invoiceNumber,
          customerName: r.customerName
        });
      }
    }

    // (C) Non-cash ledger rows (InstaPay, Bank Transfer, Cards, Wallets, Digital Refunds)
    for (const r of nonCashLedgerRows) {
      if (r.transactionType === 'PAYMENT_RECEIVED' || r.transactionType === 'REFUND_ISSUED') {
        const m = normalizePaymentMethod(r.paymentMethod);
        if (m === 'cash') continue;
        let accKey = m;
        let accLbl = '⚡ حساب إنستا باي (InstaPay)';
        let methodLbl = 'إنستا باي (IPN)';
        let typeCode = 'INSTAPAY_PAYMENT';

        if (m === 'instapay') {
          accLbl = '⚡ حساب إنستا باي (InstaPay)';
          methodLbl = 'إنستا باي (IPN)';
          typeCode = 'INSTAPAY_PAYMENT';
        } else if (m === 'bank_transfer') {
          accLbl = '🏛️ الحساب البنكي (Bank)';
          methodLbl = 'تحويل بنكي';
          typeCode = 'BANK_TRANSFER_PAYMENT';
        } else if (m === 'card') {
          accLbl = '💳 تسويات البطاقات (Card POS)';
          methodLbl = 'بطاقة بنكية';
          typeCode = 'CARD_PAYMENT';
        } else if (m === 'vodafone_cash') {
          accLbl = '📱 محفظة إلكترونية (Digital Wallet)';
          methodLbl = 'فودافون كاش ومحافظ';
          typeCode = 'WALLET_PAYMENT';
        } else if (m === 'balance') {
          accLbl = '🪙 رصيد العميل (Customer Balance)';
          methodLbl = 'رصيد العميل';
          typeCode = 'DIGITAL_PAYMENT';
        } else {
          accLbl = '🌐 حسابات أخرى (Other Accounts)';
          methodLbl = 'طرق دفع رقمية أخرى';
          typeCode = 'DIGITAL_PAYMENT';
        }

        if (r.transactionType === 'REFUND_ISSUED') {
          typeCode = 'DIGITAL_REFUND';
        }

        movements.push({
          id: r.id,
          type: typeCode,
          direction: r.transactionType === 'PAYMENT_RECEIVED' ? 'IN' : 'OUT',
          amount: Math.round((Number(r.amount) || 0) * 100) / 100,
          category: r.transactionType === 'PAYMENT_RECEIVED' ? `تحصيل إلكتروني (${methodLbl})` : `استرداد إلكتروني (${methodLbl})`,
          paymentMethod: m,
          paymentMethodLabel: methodLbl,
          accountKey: accKey,
          accountLabel: accLbl,
          reason: r.description || `فاتورة #${r.invoiceNumber} (${r.customerName})`,
          operator: r.operator || 'local-system',
          timestamp: r.createdAt,
          businessDate: r.businessDate || toLocalBusinessDate(r.createdAt),
          referenceNumber: r.referenceNumber || r.invoiceNumber,
          invoiceId: r.invoiceId,
          invoiceNumber: r.invoiceNumber,
          customerName: r.customerName
        });
      }
    }

    // (D) Cash Expenses
    for (const exp of cashExpenseRows) {
      movements.push({
        id: exp.id,
        type: 'CASH_EXPENSE',
        direction: 'OUT',
        amount: Math.round((Number(exp.amount) || 0) * 100) / 100,
        category: exp.category,
        paymentMethod: 'cash',
        paymentMethodLabel: 'كاش نقدي',
        accountKey: 'cash',
        accountLabel: '💵 الخزنة النقدية (Physical Cash)',
        reason: `مصروف نقدي: ${exp.title}`,
        operator: exp.operator,
        timestamp: exp.expenseDate,
        businessDate: exp.businessDate,
        referenceNumber: exp.id
      });
    }

    // (E) Digital Expenses
    for (const exp of digExpenseRows) {
      const m = normalizePaymentMethod(exp.paymentMethod || 'other');
      const isInsta = m === 'instapay';
      movements.push({
        id: exp.id,
        type: 'DIGITAL_EXPENSE',
        direction: 'OUT',
        amount: Math.round((Number(exp.amount) || 0) * 100) / 100,
        category: exp.category,
        paymentMethod: m,
        paymentMethodLabel: isInsta ? 'إنستا باي (IPN)' : (m === 'bank_transfer' ? 'تحويل بنكي' : 'دفع إلكتروني'),
        accountKey: isInsta ? 'instapay' : (m === 'bank_transfer' ? 'bank_transfer' : 'other'),
        accountLabel: isInsta ? '⚡ حساب إنستا باي (InstaPay)' : (m === 'bank_transfer' ? '🏛️ الحساب البنكي (Bank)' : '🌐 حسابات أخرى'),
        reason: `مصروف إلكتروني: ${exp.title}`,
        operator: exp.operator,
        timestamp: exp.expenseDate,
        businessDate: exp.businessDate,
        referenceNumber: exp.id
      });
    }

    // Sort chronologically (ascending) to compute running account and treasury balances
    movements.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

    const runningAccountBalances = {
      cash: openingCashBalance,
      instapay: 0,
      bank_transfer: 0,
      vodafone_cash: 0,
      card: 0,
      balance: 0,
      other: 0,
      unclassified: 0
    };
    let runningTreasuryTotal = openingCashBalance;

    for (const m of movements) {
      const acc = runningAccountBalances.hasOwnProperty(m.accountKey) ? m.accountKey : 'other';
      const prevAccBal = runningAccountBalances[acc];
      const prevTreasury = runningTreasuryTotal;
      const amt = m.amount;

      let newAccBal = prevAccBal;
      let newTreasury = prevTreasury;

      if (m.type === 'CASH_ADJUSTMENT') {
        newAccBal = prevAccBal + amt;
        newTreasury = prevTreasury + amt;
      } else if (m.type === 'OPENING_BALANCE') {
        newAccBal = amt;
        newTreasury = (prevTreasury - prevAccBal) + amt;
      } else if (m.direction === 'IN') {
        newAccBal = prevAccBal + amt;
        newTreasury = prevTreasury + amt;
      } else if (m.direction === 'OUT') {
        newAccBal = prevAccBal - amt;
        newTreasury = prevTreasury - amt;
      }

      m.accountPreviousBalance = Math.round(prevAccBal * 100) / 100;
      m.accountNewBalance = Math.round(newAccBal * 100) / 100;
      m.treasuryPreviousBalance = Math.round(prevTreasury * 100) / 100;
      m.treasuryNewBalance = Math.round(newTreasury * 100) / 100;
      m.previousBalance = m.accountPreviousBalance;
      m.newBalance = m.accountNewBalance;

      runningAccountBalances[acc] = m.accountNewBalance;
      runningTreasuryTotal = m.treasuryNewBalance;
    }

    // Sort descending (newest first) for UI presentation
    movements.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));

    const physicalCashBalance = expectedCashBalance;
    const instapayBalance = instapayCollected;
    const bankTransferBalance = bankTransferCollected;
    const cardBalance = cardCollected;
    const vodafoneCashBalance = vodafoneCashCollected;
    const otherDigitalBalance = otherDigitalCollected;
    const totalDigitalFunds = totalNonCashCollected;
    const totalTreasuryFunds = Math.round((physicalCashBalance + totalDigitalFunds) * 100) / 100;

    const treasuryBreakdown = {
      physicalCash: physicalCashBalance,
      instapay: instapayBalance,
      bankTransfer: bankTransferBalance,
      card: cardBalance,
      vodafoneCash: vodafoneCashBalance,
      otherDigital: otherDigitalBalance,
      totalDigitalFunds,
      totalTreasuryFunds
    };

    return {
      businessDate: bDate,
      dateFilter: resolvedDates,
      hasOpeningBalanceSet: Boolean(latestOpeningEntry),
      openingBalanceRecord: latestOpeningEntry,
      openingCashBalance,
      openingBalance: openingCashBalance,
      cashPaymentsReceived,
      cashPaymentsCount,
      otherCashIn,
      cashRefunds,
      cashRefundsCount,
      cashWithdrawals,
      cashExpenses,
      cashExpensesCount: cashExpenseRows.length,
      formulaExpectedCashBalance,
      cashAdjustmentsTotal,
      cashAdjustments: cashAdjustmentsTotal,
      expectedCashBalance,
      physicalCashBalance,
      totalTreasuryFunds,
      totalTreasuryBalance: totalTreasuryFunds,
      treasuryBreakdown,
      actualCountedCash: latestCount ? latestCount.actualCountedCash : null,
      variance: latestCount ? Math.round((latestCount.actualCountedCash - expectedCashBalance) * 100) / 100 : 0,
      latestCount,
      adjustmentsHistory,
      movements,
      treasuryAuditTrail: movements,
      digitalSummary,
      instapayBalance,
      bankTransferBalance,
      cardBalance,
      vodafoneCashBalance,
      otherDigitalBalance,
      totalDigitalFunds,
      instapayCollected,
      bankTransferCollected,
      cardCollected,
      vodafoneCashCollected,
      otherDigitalCollected,
      totalNonCashCollected
    };
  },

  setOpeningCashBalance(data = {}, operator = 'local-system') {
    return executeTransaction(() => {
      const amount = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (isNaN(amount) || amount < 0) {
        throw new Error('يرجى إدخال رصيد افتتاحي صحيح للخزنة (صفر أو أكثر)');
      }
      const op = data.operator || operator || 'local-system';
      const nowIso = data.createdAt ? new Date(data.createdAt).toISOString() : new Date().toISOString();
      const bDate = data.businessDate || toLocalBusinessDate(nowIso);
      const reason = String(data.reason || data.notes || `رصيد افتتاح الخزنة ليوم ${bDate}`).trim();
      const isTest = data.isTest ? 1 : 0;

      // Mark any prior OPENING_BALANCE for the same businessDate and test-mode as superseded so there is 1 active opening balance per day
      const existingOpening = db.prepare(`
        SELECT * FROM cash_drawer_ops
        WHERE businessDate = ? AND opType = 'OPENING_BALANCE' AND status = 'active' AND isTest = ?
        ORDER BY createdAt DESC LIMIT 1
      `).get(bDate, isTest);

      if (existingOpening) {
        db.prepare(`UPDATE cash_drawer_ops SET status = 'superseded' WHERE id = ?`).run(existingOpening.id);
      }

      const opId = generateCashOpId();
      db.prepare(`
        INSERT INTO cash_drawer_ops (
          id, businessDate, opType, direction, amount, category, reason,
          previousBalance, newBalance, operator, notes, status, isTest, createdAt
        )
        VALUES (?, ?, 'OPENING_BALANCE', 'SET', ?, 'opening_balance', ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        opId,
        bDate,
        amount,
        reason,
        existingOpening ? existingOpening.amount : 0,
        amount,
        op,
        data.notes || '',
        isTest,
        nowIso
      );

      logAudit({
        category: 'CASH_DRAWER',
        action: 'OPENING_BALANCE_SET',
        operator: op,
        entityType: 'cash_drawer',
        entityId: opId,
        description: `تحديد الرصيد الافتتاحي للخزنة ليوم ${bDate} بقيمة ${amount.toFixed(2)} EGP`,
        metadata: { opId, businessDate: bDate, amount, previousOpening: existingOpening ? existingOpening.amount : null, reason },
        isTest: Boolean(isTest)
      });

      return {
        success: true,
        operationId: opId,
        cashDrawer: this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(isTest), excludeTest: !isTest })
      };
    });
  },

  recordCashMovement(data = {}, operator = 'local-system') {
    return executeTransaction(() => {
      const rawType = String(data.type || data.opType || 'CASH_IN').toUpperCase();
      if (!['CASH_IN', 'CASH_OUT'].includes(rawType)) {
        throw new Error('نوع حركة الخزنة غير صالح (يجب أن يكون CASH_IN أو CASH_OUT)');
      }

      const amount = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (isNaN(amount) || amount <= 0) {
        throw new Error('يرجى إدخال مبلغ صحيح أكبر من الصفر لحركة الخزنة');
      }

      const reason = String(data.reason || data.title || '').trim();
      if (!reason) {
        throw new Error('يرجى إدخال سبب واضح لعملية الإيداع أو السحب النقدي');
      }

      const category = String(data.category || (rawType === 'CASH_IN' ? 'إيداع نقدي' : 'سحب نقدي')).trim();
      const op = data.operator || operator || 'local-system';
      const nowIso = data.createdAt ? new Date(data.createdAt).toISOString() : new Date().toISOString();
      const bDate = data.businessDate || toLocalBusinessDate(nowIso);
      const isTest = data.isTest ? 1 : 0;
      const direction = rawType === 'CASH_IN' ? 'IN' : 'OUT';

      const currentState = this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(isTest), excludeTest: !isTest });
      const prevBal = currentState.expectedCashBalance;
      const newBal = rawType === 'CASH_IN'
        ? Math.round((prevBal + amount) * 100) / 100
        : Math.round((prevBal - amount) * 100) / 100;

      const opId = generateCashOpId();
      const txnId = generateTxnId();

      db.prepare(`
        INSERT INTO cash_drawer_ops (
          id, businessDate, opType, direction, amount, category, reason,
          referenceId, previousBalance, newBalance, operator, notes, status, isTest, createdAt
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        opId,
        bDate,
        rawType,
        direction,
        amount,
        category,
        reason,
        txnId,
        prevBal,
        newBal,
        op,
        data.notes || '',
        isTest,
        nowIso
      );

      db.prepare(`
        INSERT INTO financial_ledger (
          id, transactionType, direction, amount, paymentMethod, category,
          businessDate, operator, description, status, sourceModule, createdAt, isTest
        )
        VALUES (?, ?, ?, ?, 'cash', ?, ?, ?, ?, 'posted', 'cash_drawer', ?, ?)
      `).run(
        txnId,
        rawType,
        rawType === 'CASH_IN' ? 'CREDIT' : 'DEBIT',
        amount,
        category,
        bDate,
        op,
        `${rawType === 'CASH_IN' ? 'إيداع نقدي بالخزنة' : 'سحب نقدي من الخزنة'} (${category}): ${reason}`,
        nowIso,
        isTest
      );

      logAudit({
        category: 'CASH_DRAWER',
        action: rawType,
        operator: op,
        entityType: 'cash_drawer',
        entityId: opId,
        transactionId: txnId,
        description: `${rawType === 'CASH_IN' ? 'إيداع نقدي بالخزنة' : 'سحب نقدي من الخزنة'} بقيمة ${amount.toFixed(2)} EGP - السبب: ${reason}`,
        metadata: { opId, txnId, type: rawType, amount, category, reason, previousBalance: prevBal, newBalance: newBal, businessDate: bDate },
        isTest: Boolean(isTest)
      });

      return {
        success: true,
        operationId: opId,
        ledgerId: txnId,
        cashDrawer: this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(isTest), excludeTest: !isTest })
      };
    });
  },

  cancelCashMovement(opId, data = {}, operator = 'admin') {
    return executeTransaction(() => {
      if (!opId) throw new Error('معرف حركة الخزنة مطلوب للإلغاء');

      const op = db.prepare('SELECT * FROM cash_drawer_ops WHERE id = ?').get(opId);
      if (!op) {
        throw new Error(`حركة الخزنة غير موجودة برقم (${opId})`);
      }

      if (op.status === 'cancelled') {
        throw new Error(`هذه المعاملة ملغاة بالفعل مسبقاً في (${op.cancelledAt || '--'}) بواسطة (${op.cancelledBy || '--'}) ولا يمكن إلغاؤها أكثر من مرة`);
      }

      if (!['CASH_IN', 'CASH_OUT'].includes(op.opType)) {
        throw new Error(`لا يمكن إلغاء هذه الحركة (نوع الحركة: ${op.opType}). خاصية الإلغاء متاحة لعمليات التوريد (CASH_IN) والسحب (CASH_OUT) فقط`);
      }

      const reason = String(data.reason || data.cancelReason || '').trim();
      if (!reason || reason.length < 3) {
        throw new Error('يرجى كتابة سبب واضح ومفصل لإلغاء المعاملة (3 أحرف على الأقل)');
      }

      const opUser = String(data.operator || data.cancelledBy || operator || 'admin').trim();
      const nowIso = data.createdAt ? new Date(data.createdAt).toISOString() : new Date().toISOString();
      const bDate = op.businessDate;

      // Check if this date has a closed daily closing
      const closedDay = db.prepare(`
        SELECT * FROM daily_closings
        WHERE businessDate = ? AND status = 'closed' AND isTest = ?
        LIMIT 1
      `).get(bDate, op.isTest);

      if (closedDay) {
        throw new Error(`لا يمكن إلغاء معاملة ليومية مغلقة مالياً (تاريخ: ${bDate}). يجب إعادة فتح اليومية أولاً من خلال صلاحيات الإدارة لتعديل السجلات.`);
      }

      const revOpId = generateCashOpId();
      const revTxnId = generateTxnId();

      const isOriginalCashIn = op.opType === 'CASH_IN';
      const revOpType = isOriginalCashIn ? 'CASH_IN_REVERSAL' : 'CASH_OUT_REVERSAL';
      const revDirection = isOriginalCashIn ? 'OUT' : 'IN';
      const revCategory = isOriginalCashIn ? 'إلغاء توريد نقدي (عكسي)' : 'إلغاء سحب نقدي (عكسي)';
      const revReason = `عملية عكسية لإلغاء المعاملة #${op.id} (${op.reason || op.category || ''}): ${reason}`;

      const currentState = this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(op.isTest), excludeTest: !op.isTest });
      const prevBal = currentState.expectedCashBalance;
      const newBal = revDirection === 'IN'
        ? Math.round((prevBal + op.amount) * 100) / 100
        : Math.round((prevBal - op.amount) * 100) / 100;

      // 1. Mark original operation as cancelled
      db.prepare(`
        UPDATE cash_drawer_ops
        SET status = 'cancelled',
            cancelledAt = ?,
            cancelledBy = ?,
            cancelReason = ?,
            reversalOpId = ?
        WHERE id = ?
      `).run(nowIso, opUser, reason, revOpId, op.id);

      // 2. Insert Reversal Operation in cash_drawer_ops
      db.prepare(`
        INSERT INTO cash_drawer_ops (
          id, businessDate, opType, direction, amount, category, reason,
          referenceId, previousBalance, newBalance, operator, notes, status, isTest, createdAt
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        revOpId,
        bDate,
        revOpType,
        revDirection,
        op.amount,
        revCategory,
        revReason,
        op.id,
        prevBal,
        newBal,
        opUser,
        `Reversal of ${op.id}. Original operator: ${op.operator}`,
        op.isTest,
        nowIso
      );

      // 3. Update original in financial_ledger
      if (op.referenceId) {
        db.prepare(`
          UPDATE financial_ledger
          SET status = 'cancelled'
          WHERE id = ? OR referenceNumber = ?
        `).run(op.referenceId, op.id);
      }

      // 4. Insert reversal in financial_ledger
      db.prepare(`
        INSERT INTO financial_ledger (
          id, transactionType, direction, amount, paymentMethod, category,
          businessDate, operator, description, status, sourceModule, referenceNumber, createdAt, isTest
        )
        VALUES (?, 'REVERSAL', ?, ?, 'cash', ?, ?, ?, ?, 'posted', 'cash_drawer', ?, ?, ?)
      `).run(
        revTxnId,
        revDirection === 'IN' ? 'CREDIT' : 'DEBIT',
        op.amount,
        revCategory,
        bDate,
        opUser,
        revReason,
        op.id,
        nowIso,
        op.isTest
      );

      // 5. Audit Log
      logAudit({
        category: 'CASH_DRAWER',
        action: 'CANCEL_TRANSACTION',
        operator: opUser,
        entityType: 'cash_drawer_op',
        entityId: op.id,
        transactionId: revTxnId,
        description: `إلغاء معاملة ${isOriginalCashIn ? 'توريد نقدي' : 'سحب نقدي'} #${op.id} بقيمة ${op.amount.toFixed(2)} EGP - السبب: ${reason} - تم تسجيل عملية عكسية #${revOpId}`,
        metadata: {
          originalOpId: op.id,
          reversalOpId: revOpId,
          reversalTxnId: revTxnId,
          originalType: op.opType,
          amount: op.amount,
          cancelReason: reason,
          cancelledBy: opUser,
          cancelledAt: nowIso,
          businessDate: bDate,
          previousBalance: prevBal,
          newBalance: newBal
        },
        isTest: Boolean(op.isTest)
      });

      return {
        success: true,
        cancelledOpId: op.id,
        reversalOpId: revOpId,
        message: `تم إلغاء المعاملة #${op.id} بنجاح وتسجيل عملية عكسية برقم #${revOpId}`,
        cashDrawer: this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(op.isTest), excludeTest: !op.isTest })
      };
    });
  },

  recordCashCountAndAdjustment(data = {}, operator = 'local-system') {
    return executeTransaction(() => {
      if (data.actualCountedCash === undefined || data.actualCountedCash === null || data.actualCountedCash === '') {
        throw new Error('يرجى إدخال المبلغ الفعلي المعدود داخل الخزنة');
      }
      const actualCountedCash = Math.round(Number(data.actualCountedCash) * 100) / 100;
      if (isNaN(actualCountedCash) || actualCountedCash < 0) {
        throw new Error('المبلغ الفعلي المعدود غير صالح');
      }

      const op = data.operator || operator || 'local-system';
      const nowIso = data.createdAt ? new Date(data.createdAt).toISOString() : new Date().toISOString();
      const bDate = data.businessDate || toLocalBusinessDate(nowIso);
      const isTest = data.isTest ? 1 : 0;

      const currentState = this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(isTest), excludeTest: !isTest });
      const expectedCashBalance = currentState.expectedCashBalance;
      const variance = Math.round((actualCountedCash - expectedCashBalance) * 100) / 100;
      const reason = String(data.reason || data.notes || '').trim();

      if (Math.abs(variance) > 0.009 && !reason) {
        throw new Error(`يوجد فرق في الخزنة بقيمة (${variance > 0 ? '+' : ''}${variance.toFixed(2)} EGP). يجب إدخال سبب واضح لتفسير العجز أو الزيادة قبل تسجيل التسوية.`);
      }

      const effectiveReason = reason || 'جرد فعلي مطابق للرصيد المتوقع بالخزنة';
      const opId = generateCashOpId();
      const txnId = generateTxnId();

      db.prepare(`
        INSERT INTO cash_drawer_ops (
          id, businessDate, opType, direction, amount, category, reason,
          referenceId, previousBalance, newBalance, expectedBalance, actualCountedCash,
          variance, operator, notes, status, isTest, createdAt
        )
        VALUES (?, ?, 'CASH_ADJUSTMENT', 'ADJUST', ?, 'cash_reconciliation', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        opId,
        bDate,
        variance,
        effectiveReason,
        txnId,
        expectedCashBalance,
        actualCountedCash,
        expectedCashBalance,
        actualCountedCash,
        variance,
        op,
        data.notes || '',
        isTest,
        nowIso
      );

      if (Math.abs(variance) > 0.009) {
        db.prepare(`
          INSERT INTO financial_ledger (
            id, transactionType, direction, amount, paymentMethod, category,
            businessDate, operator, description, status, sourceModule, createdAt, isTest
          )
          VALUES (?, 'CASH_ADJUSTMENT', ?, ?, 'cash', 'cash_reconciliation', ?, ?, ?, 'posted', 'cash_drawer', ?, ?)
        `).run(
          txnId,
          variance > 0 ? 'CREDIT' : 'DEBIT',
          Math.abs(variance),
          bDate,
          op,
          `تسوية جرد خزنة (${variance > 0 ? 'زيادة' : 'عجز'} بقيمة ${variance.toFixed(2)} EGP) - المتوقع: ${expectedCashBalance.toFixed(2)} | الفعلي: ${actualCountedCash.toFixed(2)} - السبب: ${effectiveReason}`,
          nowIso,
          isTest
        );
      }

      logAudit({
        category: 'CASH_DRAWER',
        action: 'CASH_ADJUSTMENT_RECORDED',
        operator: op,
        entityType: 'cash_drawer',
        entityId: opId,
        transactionId: Math.abs(variance) > 0.009 ? txnId : null,
        description: `جرد وتسوية الخزنة ليوم ${bDate}: المتوقع ${expectedCashBalance.toFixed(2)} EGP | الفعلي ${actualCountedCash.toFixed(2)} EGP | الفرق ${variance > 0 ? '+' : ''}${variance.toFixed(2)} EGP (${effectiveReason})`,
        metadata: {
          opId,
          businessDate: bDate,
          previousBalance: expectedCashBalance,
          adjustmentAmount: variance,
          newBalance: actualCountedCash,
          expectedCashBalance,
          actualCountedCash,
          variance,
          reason: effectiveReason
        },
        isTest: Boolean(isTest)
      });

      const updatedDrawer = this.getCashDrawerState({ businessDate: bDate, includeTest: Boolean(isTest), excludeTest: !isTest });
      const adjObj = {
        id: opId,
        businessDate: bDate,
        previousBalance: expectedCashBalance,
        adjustmentAmount: variance,
        amount: variance,
        newBalance: actualCountedCash,
        expectedCashBalance,
        actualCountedCash,
        variance,
        reason: effectiveReason,
        operator: op,
        timestamp: nowIso
      };
      return {
        success: true,
        adjustment: adjObj,
        adjustmentOp: adjObj,
        cashDrawer: { ...updatedDrawer, drawer: updatedDrawer, adjustmentOp: adjObj },
        drawer: updatedDrawer
      };
    });
  },

  // --- Daily Financial Closing (إغلاق يومية الخزنة) ---
  getDailyClosingPreview(businessDate, options = {}) {
    const bDate = businessDate && /^\d{4}-\d{2}-\d{2}$/.test(String(businessDate).trim())
      ? String(businessDate).trim()
      : toLocalBusinessDate(businessDate || new Date());
    const isExcludeTest = options.excludeTest !== undefined ? Boolean(Number(options.excludeTest)) : !Boolean(options.includeTest);

    const filterOpts = {
      range: 'customDate',
      customDate: bDate,
      excludeTest: isExcludeTest ? 1 : 0,
      includeTest: !isExcludeTest
    };

    const summary = this.getFinancialSummary(filterOpts);
    const categories = this.getRevenueCategoriesBreakdown(filterOpts);
    const cashDrawer = this.getCashDrawerState({ businessDate: bDate, excludeTest: isExcludeTest ? 1 : 0, includeTest: !isExcludeTest });
    const payments = this.getPaymentsList(filterOpts);
    const expenses = this.getExpenses(filterOpts);

    // Check if there is an existing closing record for this businessDate
    const existingClosing = db.prepare(`
      SELECT * FROM daily_closings
      WHERE businessDate = ? AND isTest = ?
      ORDER BY createdAt DESC LIMIT 1
    `).get(bDate, isExcludeTest ? 0 : 1) || db.prepare(`
      SELECT * FROM daily_closings
      WHERE businessDate = ?
      ORDER BY createdAt DESC LIMIT 1
    `).get(bDate);

    let parsedExisting = null;
    let lateTransactionsAfterClosing = [];
    if (existingClosing && (isExcludeTest ? !existingClosing.isTest : true)) {
      let snap = {};
      let reopenHist = [];
      let digReconcilSaved = [];
      try { snap = JSON.parse(existingClosing.snapshotJson || '{}'); } catch (e) {}
      try { reopenHist = JSON.parse(existingClosing.reopenHistoryJson || '[]'); } catch (e) {}
      try { digReconcilSaved = JSON.parse(existingClosing.digitalReconciliationJson || '[]'); } catch (e) {}
      parsedExisting = {
        ...existingClosing,
        snapshot: snap,
        reopenHistory: reopenHist,
        digitalReconciliation: digReconcilSaved,
        isTest: Boolean(existingClosing.isTest)
      };

      if (existingClosing.status === 'closed' && existingClosing.closedAt) {
        const bounds = parseLocalDayBounds(bDate);
        if (bounds) {
          lateTransactionsAfterClosing = db.prepare(`
            SELECT * FROM financial_ledger
            WHERE createdAt > ? AND createdAt >= ? AND createdAt <= ?
            ${isExcludeTest ? 'AND isTest = 0' : ''}
            ORDER BY createdAt DESC
          `).all(existingClosing.closedAt, bounds.startDate, bounds.endDate);
        }
      }
    }

    const pm = summary.paymentMethods || {};
    const getSavedDig = (mKey) => {
      if (!parsedExisting || !Array.isArray(parsedExisting.digitalReconciliation)) return null;
      return parsedExisting.digitalReconciliation.find(x => x.method === mKey) || null;
    };

    const digitalReconciliation = [
      {
        method: 'instapay',
        label: '⚡ إنستا باي (InstaPay / IPN)',
        received: pm.instapay?.gross || 0,
        refunded: pm.instapay?.refunds || 0,
        expected: pm.instapay?.net || 0,
        count: pm.instapay?.count || 0,
        confirmedAmount: getSavedDig('instapay')?.confirmedAmount ?? (pm.instapay?.net || 0),
        discrepancy: Math.round(((getSavedDig('instapay')?.confirmedAmount ?? (pm.instapay?.net || 0)) - (pm.instapay?.net || 0)) * 100) / 100,
        status: getSavedDig('instapay')?.status ?? ((pm.instapay?.net || 0) > 0 ? 'reconciled' : 'recorded'),
        isManuallyConfirmed: Boolean(getSavedDig('instapay')),
        verificationSource: getSavedDig('instapay') ? 'manual_operator_confirmation' : 'system_expected_default'
      },
      {
        method: 'bank_transfer',
        label: '🏛️ تحويل بنكي (Bank Transfer)',
        received: pm.bank_transfer?.gross || 0,
        refunded: pm.bank_transfer?.refunds || 0,
        expected: pm.bank_transfer?.net || 0,
        count: pm.bank_transfer?.count || 0,
        confirmedAmount: getSavedDig('bank_transfer')?.confirmedAmount ?? (pm.bank_transfer?.net || 0),
        discrepancy: Math.round(((getSavedDig('bank_transfer')?.confirmedAmount ?? (pm.bank_transfer?.net || 0)) - (pm.bank_transfer?.net || 0)) * 100) / 100,
        status: getSavedDig('bank_transfer')?.status ?? ((pm.bank_transfer?.net || 0) > 0 ? 'reconciled' : 'recorded'),
        isManuallyConfirmed: Boolean(getSavedDig('bank_transfer')),
        verificationSource: getSavedDig('bank_transfer') ? 'manual_operator_confirmation' : 'system_expected_default'
      },
      {
        method: 'vodafone_cash',
        label: '📱 فودافون كاش ومحافظ إلكترونية (Digital Wallets)',
        received: pm.vodafone_cash?.gross || 0,
        refunded: pm.vodafone_cash?.refunds || 0,
        expected: pm.vodafone_cash?.net || 0,
        count: pm.vodafone_cash?.count || 0,
        confirmedAmount: getSavedDig('vodafone_cash')?.confirmedAmount ?? (pm.vodafone_cash?.net || 0),
        discrepancy: Math.round(((getSavedDig('vodafone_cash')?.confirmedAmount ?? (pm.vodafone_cash?.net || 0)) - (pm.vodafone_cash?.net || 0)) * 100) / 100,
        status: getSavedDig('vodafone_cash')?.status ?? ((pm.vodafone_cash?.net || 0) > 0 ? 'reconciled' : 'recorded'),
        isManuallyConfirmed: Boolean(getSavedDig('vodafone_cash')),
        verificationSource: getSavedDig('vodafone_cash') ? 'manual_operator_confirmation' : 'system_expected_default'
      },
      {
        method: 'card',
        label: '💳 بطاقات بنكية (Cards / POS)',
        received: pm.card?.gross || 0,
        refunded: pm.card?.refunds || 0,
        expected: pm.card?.net || 0,
        count: pm.card?.count || 0,
        confirmedAmount: getSavedDig('card')?.confirmedAmount ?? (pm.card?.net || 0),
        discrepancy: Math.round(((getSavedDig('card')?.confirmedAmount ?? (pm.card?.net || 0)) - (pm.card?.net || 0)) * 100) / 100,
        status: getSavedDig('card')?.status ?? ((pm.card?.net || 0) > 0 ? 'reconciled' : 'recorded'),
        isManuallyConfirmed: Boolean(getSavedDig('card')),
        verificationSource: getSavedDig('card') ? 'manual_operator_confirmation' : 'system_expected_default'
      },
      {
        method: 'other',
        label: '🌐 طرق دفع رقمية أخرى وغير مصنفة',
        received: Math.round(((pm.other?.gross || 0) + (pm.unclassified?.gross || 0)) * 100) / 100,
        refunded: Math.round(((pm.other?.refunds || 0) + (pm.unclassified?.refunds || 0)) * 100) / 100,
        expected: Math.round(((pm.other?.net || 0) + (pm.unclassified?.net || 0)) * 100) / 100,
        count: (pm.other?.count || 0) + (pm.unclassified?.count || 0),
        confirmedAmount: getSavedDig('other')?.confirmedAmount ?? Math.round(((pm.other?.net || 0) + (pm.unclassified?.net || 0)) * 100) / 100,
        discrepancy: Math.round(((getSavedDig('other')?.confirmedAmount ?? Math.round(((pm.other?.net || 0) + (pm.unclassified?.net || 0)) * 100) / 100) - Math.round(((pm.other?.net || 0) + (pm.unclassified?.net || 0)) * 100) / 100) * 100) / 100,
        status: getSavedDig('other')?.status ?? (Math.round(((pm.other?.net || 0) + (pm.unclassified?.net || 0)) * 100) > 0 ? 'reconciled' : 'recorded'),
        isManuallyConfirmed: Boolean(getSavedDig('other')),
        verificationSource: getSavedDig('other') ? 'manual_operator_confirmation' : 'system_expected_default'
      }
    ];

    return {
      businessDate: bDate,
      isClosed: Boolean(parsedExisting && parsedExisting.status === 'closed'),
      closingStatus: parsedExisting ? parsedExisting.status : 'open',
      existingClosing: parsedExisting,
      lateTransactionsAfterClosing,
      summary,
      categories,
      cashDrawer,
      totalTreasuryFunds: cashDrawer.totalTreasuryFunds,
      physicalCashBalance: cashDrawer.physicalCashBalance,
      instapayBalance: cashDrawer.instapayBalance,
      totalDigitalFunds: cashDrawer.totalDigitalFunds,
      treasuryBreakdown: cashDrawer.treasuryBreakdown,
      digitalSummary: cashDrawer.digitalSummary,
      digitalReconciliation,
      paymentsCount: payments.length,
      payments,
      expensesCount: expenses.length,
      expenses
    };
  },

  getFinancialReconciliation(targetBusinessDate, options = {}) {
    const bDate = targetBusinessDate && /^\d{4}-\d{2}-\d{2}$/.test(String(targetBusinessDate).trim())
      ? String(targetBusinessDate).trim()
      : toLocalBusinessDate(new Date());
    const preview = this.getDailyClosingPreview(bDate, options);

    const bounds = parseLocalDayBounds(bDate);
    const startIso = bounds ? bounds.startDate : null;
    const endIso = bounds ? bounds.endDate : null;
    const isExcludeTest = options.excludeTest !== undefined ? Boolean(Number(options.excludeTest)) : !Boolean(options.includeTest);

    let ledWhere = "WHERE status = 'posted' AND (paymentMethod IS NULL OR paymentMethod != 'cash')";
    const ledParams = [];
    if (isExcludeTest) ledWhere += ' AND isTest = 0';
    if (startIso) { ledWhere += ' AND createdAt >= ?'; ledParams.push(startIso); }
    if (endIso) { ledWhere += ' AND createdAt <= ?'; ledParams.push(endIso); }

    const digitalTransactions = db.prepare(`
      SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(c.phone, '-') as customerPhone,
             COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
      FROM financial_ledger l
      LEFT JOIN customers c ON l.customerId = c.id
      LEFT JOIN invoices i ON l.invoiceId = i.id
      ${ledWhere.replace(/status/g, 'l.status').replace(/paymentMethod/g, 'l.paymentMethod').replace(/isTest/g, 'l.isTest').replace(/createdAt/g, 'l.createdAt')}
      ORDER BY l.createdAt DESC
    `).all(...ledParams);

    return {
      businessDate: bDate,
      physicalCash: {
        openingCashBalance: preview.cashDrawer.openingCashBalance,
        cashPaymentsReceived: preview.cashDrawer.cashPaymentsReceived,
        otherCashIn: preview.cashDrawer.otherCashIn,
        cashRefunds: preview.cashDrawer.cashRefunds,
        cashWithdrawals: preview.cashDrawer.cashWithdrawals,
        cashExpenses: preview.cashDrawer.cashExpenses,
        cashAdjustmentsTotal: preview.cashDrawer.cashAdjustmentsTotal,
        expectedCashBalance: preview.cashDrawer.expectedCashBalance,
        actualCountedCash: preview.cashDrawer.actualCountedCash,
        variance: preview.cashDrawer.variance,
        adjustmentsHistory: preview.cashDrawer.adjustmentsHistory
      },
      digitalReconciliation: preview.digitalReconciliation,
      digitalTransactions,
      totalTreasuryFunds: preview.totalTreasuryFunds,
      physicalCashBalance: preview.physicalCashBalance,
      totalDigitalFunds: preview.totalDigitalFunds,
      isClosed: preview.isClosed,
      closingStatus: preview.closingStatus
    };
  },

  submitDailyClosing(data = {}, operator = 'admin') {
    return executeTransaction(() => {
      const bDate = data.businessDate && /^\d{4}-\d{2}-\d{2}$/.test(String(data.businessDate).trim())
        ? String(data.businessDate).trim()
        : toLocalBusinessDate(new Date());
      const isTest = data.isTest ? 1 : 0;
      const op = data.operator || data.closedBy || operator || 'admin';

      // Check for duplicate active closing on the same businessDate
      const existingClosed = db.prepare(`
        SELECT * FROM daily_closings
        WHERE businessDate = ? AND status = 'closed' AND isTest = ?
        LIMIT 1
      `).get(bDate, isTest);

      if (existingClosed) {
        throw new Error(`تم إغلاق يومية الخزنة لتاريخ (${bDate}) مسبقاً بواسطة (${existingClosed.closedBy}). لا يمكن تكرار الإغلاق لنفس اليوم إلا بعد إعادة فتح اليومية للتصحيح.`);
      }

      if (data.actualCountedCash === undefined || data.actualCountedCash === null || data.actualCountedCash === '') {
        throw new Error('يرجى إدخال النقدية الفعلية المعدودة بالخزنة لإتمام إغلاق اليومية');
      }
      const actualCountedCash = Math.round(Number(data.actualCountedCash) * 100) / 100;
      if (isNaN(actualCountedCash) || actualCountedCash < 0) {
        throw new Error('قيمة النقدية الفعلية المعدودة غير صالحة');
      }

      const preview = this.getDailyClosingPreview(bDate, { includeTest: Boolean(isTest), excludeTest: !isTest });
      const expectedCashBalance = preview.cashDrawer.expectedCashBalance;
      const cashVariance = Math.round((actualCountedCash - expectedCashBalance) * 100) / 100;
      const varianceNotes = String(data.varianceNotes || data.reason || data.notes || '').trim();

      if (Math.abs(cashVariance) > 0.009 && !varianceNotes) {
        throw new Error(`يوجد فرق في الخزنة عند الإغلاق بقيمة (${cashVariance > 0 ? '+' : ''}${cashVariance.toFixed(2)} EGP). يرجى كتابة سبب العجز أو الزيادة قبل تأكيد الإغلاق اليومي.`);
      }

      // If recordAdjustment is requested and variance != 0, record the auditable adjustment
      if (data.recordAdjustment && Math.abs(cashVariance) > 0.009) {
        this.recordCashCountAndAdjustment({
          businessDate: bDate,
          actualCountedCash,
          reason: `تسوية إغلاق يومية الخزنة: ${varianceNotes}`,
          operator: op,
          isTest: Boolean(isTest)
        }, op);
      }

      const nowIso = new Date().toISOString();
      const snapshot = {
        businessDate: bDate,
        closedAt: nowIso,
        closedBy: op,
        summary: preview.summary,
        categories: {
          sessionRevenue: preview.categories.sessionRevenue,
          drinksAndFood: {
            totalDrinksRevenue: preview.categories.drinksAndFood.totalDrinksRevenue,
            totalFoodRevenue: preview.categories.drinksAndFood.totalFoodRevenue,
            totalOrdersRevenue: preview.categories.drinksAndFood.totalOrdersRevenue,
            netCollectedOrdersRevenue: preview.categories.drinksAndFood.netCollectedOrdersRevenue,
            ordersCount: preview.categories.drinksAndFood.ordersCount,
            totalItemsSold: preview.categories.drinksAndFood.totalItemsSold,
            cancelledOrdersCount: preview.categories.drinksAndFood.cancelledOrdersCount,
            cancelledOrdersAmount: preview.categories.drinksAndFood.cancelledOrdersAmount,
            productSales: preview.categories.drinksAndFood.productSales,
            categorySales: preview.categories.drinksAndFood.categorySales
          },
          additionalServices: preview.categories.additionalServices,
          expenses: preview.categories.expenses
        },
        cashDrawer: {
          openingCashBalance: preview.cashDrawer.openingCashBalance,
          cashPaymentsReceived: preview.cashDrawer.cashPaymentsReceived,
          otherCashIn: preview.cashDrawer.otherCashIn,
          cashRefunds: preview.cashDrawer.cashRefunds,
          cashWithdrawals: preview.cashDrawer.cashWithdrawals,
          cashExpenses: preview.cashDrawer.cashExpenses,
          cashAdjustmentsTotal: preview.cashDrawer.cashAdjustmentsTotal,
          expectedCashBalance,
          physicalCashBalance: preview.cashDrawer.physicalCashBalance || expectedCashBalance,
          totalTreasuryFunds: preview.cashDrawer.totalTreasuryFunds,
          treasuryBreakdown: preview.cashDrawer.treasuryBreakdown,
          actualCountedCash,
          cashVariance,
          varianceNotes,
          digitalSummary: preview.cashDrawer.digitalSummary
        },
        digitalReconciliation: data.digitalReconciliation || preview.digitalReconciliation
      };

      // Check if we are re-closing a previously reopened record
      const reopenedRecord = db.prepare(`
        SELECT * FROM daily_closings
        WHERE businessDate = ? AND status = 'reopened' AND isTest = ?
        ORDER BY createdAt DESC LIMIT 1
      `).get(bDate, isTest);

      let closingId;
      if (reopenedRecord) {
        closingId = reopenedRecord.id;
        db.prepare(`
          UPDATE daily_closings SET
            status = 'closed',
            openingCashBalance = ?,
            cashPaymentsReceived = ?,
            otherCashIn = ?,
            cashRefunds = ?,
            cashWithdrawals = ?,
            cashExpenses = ?,
            cashAdjustmentsTotal = ?,
            expectedCashBalance = ?,
            actualCountedCash = ?,
            cashVariance = ?,
            varianceNotes = ?,
            totalBilled = ?,
            totalCollected = ?,
            netCollected = ?,
            cashCollected = ?,
            instapayCollected = ?,
            bankTransferCollected = ?,
            cardCollected = ?,
            vodafoneCashCollected = ?,
            unclassifiedCollected = ?,
            otherMethodCollected = ?,
            sessionRevenueBilled = ?,
            drinksFoodRevenueBilled = ?,
            additionalServicesBilled = ?,
            totalDiscounts = ?,
            totalRefunds = ?,
            totalExpenses = ?,
            netRevenue = ?,
            invoicesCount = ?,
            ordersCount = ?,
            cancelledInvoicesCount = ?,
            cancelledOrdersCount = ?,
            digitalReconciliationJson = ?,
            snapshotJson = ?,
            closedBy = ?,
            closedAt = ?,
            notes = ?,
            updatedAt = ?
          WHERE id = ?
        `).run(
          preview.cashDrawer.openingCashBalance,
          preview.cashDrawer.cashPaymentsReceived,
          preview.cashDrawer.otherCashIn,
          preview.cashDrawer.cashRefunds,
          preview.cashDrawer.cashWithdrawals,
          preview.cashDrawer.cashExpenses,
          preview.cashDrawer.cashAdjustmentsTotal,
          expectedCashBalance,
          actualCountedCash,
          cashVariance,
          varianceNotes,
          preview.summary.totalBilled,
          preview.summary.totalCollected,
          preview.summary.netCollected,
          preview.summary.cashRevenue,
          preview.summary.instapayRevenue,
          preview.summary.bankTransferRevenue || 0,
          preview.summary.cardRevenue || 0,
          preview.summary.vodafoneCashRevenue || 0,
          preview.summary.unclassifiedRevenue || 0,
          preview.summary.otherPaymentMethodsRevenue || 0,
          preview.categories.sessionRevenue.netSessionBilled,
          preview.categories.drinksAndFood.totalOrdersRevenue,
          preview.categories.additionalServices.totalServicesBilled,
          preview.summary.totalDiscounts,
          preview.summary.totalRefunds,
          preview.summary.totalExpenses,
          preview.summary.netRevenue,
          preview.summary.activeInvoicesCount,
          preview.categories.drinksAndFood.ordersCount,
          preview.summary.voidedInvoicesCount,
          preview.categories.drinksAndFood.cancelledOrdersCount,
          JSON.stringify(data.digitalReconciliation || preview.digitalReconciliation || []),
          JSON.stringify(snapshot),
          op,
          nowIso,
          data.notes || varianceNotes || '',
          nowIso,
          closingId
        );
      } else {
        closingId = generateClosingId();
        db.prepare(`
          INSERT INTO daily_closings (
            id, businessDate, status,
            openingCashBalance, cashPaymentsReceived, otherCashIn, cashRefunds,
            cashWithdrawals, cashExpenses, cashAdjustmentsTotal, expectedCashBalance,
            actualCountedCash, cashVariance, varianceNotes,
            totalBilled, totalCollected, netCollected,
            cashCollected, instapayCollected, bankTransferCollected, cardCollected, vodafoneCashCollected, unclassifiedCollected, otherMethodCollected,
            sessionRevenueBilled, drinksFoodRevenueBilled, additionalServicesBilled,
            totalDiscounts, totalRefunds, totalExpenses, netRevenue,
            invoicesCount, ordersCount, cancelledInvoicesCount, cancelledOrdersCount,
            digitalReconciliationJson, snapshotJson, closedBy, closedAt, notes, isTest, createdAt, updatedAt
          )
          VALUES (?, ?, 'closed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          closingId,
          bDate,
          preview.cashDrawer.openingCashBalance,
          preview.cashDrawer.cashPaymentsReceived,
          preview.cashDrawer.otherCashIn,
          preview.cashDrawer.cashRefunds,
          preview.cashDrawer.cashWithdrawals,
          preview.cashDrawer.cashExpenses,
          preview.cashDrawer.cashAdjustmentsTotal,
          expectedCashBalance,
          actualCountedCash,
          cashVariance,
          varianceNotes,
          preview.summary.totalBilled,
          preview.summary.totalCollected,
          preview.summary.netCollected,
          preview.summary.cashRevenue,
          preview.summary.instapayRevenue,
          preview.summary.bankTransferRevenue || 0,
          preview.summary.cardRevenue || 0,
          preview.summary.vodafoneCashRevenue || 0,
          preview.summary.unclassifiedRevenue || 0,
          preview.summary.otherPaymentMethodsRevenue || 0,
          preview.categories.sessionRevenue.netSessionBilled,
          preview.categories.drinksAndFood.totalOrdersRevenue,
          preview.categories.additionalServices.totalServicesBilled,
          preview.summary.totalDiscounts,
          preview.summary.totalRefunds,
          preview.summary.totalExpenses,
          preview.summary.netRevenue,
          preview.summary.activeInvoicesCount,
          preview.categories.drinksAndFood.ordersCount,
          preview.summary.voidedInvoicesCount,
          preview.categories.drinksAndFood.cancelledOrdersCount,
          JSON.stringify(data.digitalReconciliation || preview.digitalReconciliation || []),
          JSON.stringify(snapshot),
          op,
          nowIso,
          data.notes || varianceNotes || '',
          isTest,
          nowIso,
          nowIso
        );
      }

      logAudit({
        category: 'DAILY_CLOSING',
        action: 'DAILY_CLOSING_CONFIRMED',
        operator: op,
        entityType: 'daily_closing',
        entityId: closingId,
        description: `إغلاق يومية الخزنة لتاريخ ${bDate} — المحصل الصافي: ${preview.summary.netCollected.toFixed(2)} EGP | النقدية المتوقعة: ${expectedCashBalance.toFixed(2)} EGP | المعدود الفعلي: ${actualCountedCash.toFixed(2)} EGP | الفرق: ${cashVariance.toFixed(2)} EGP`,
        metadata: {
          closingId,
          businessDate: bDate,
          expectedCashBalance,
          actualCountedCash,
          cashVariance,
          netCollected: preview.summary.netCollected,
          totalExpenses: preview.summary.totalExpenses,
          netRevenue: preview.summary.netRevenue
        },
        isTest: Boolean(isTest)
      });

      const saved = db.prepare(`SELECT * FROM daily_closings WHERE id = ?`).get(closingId);
      const closingObj = {
        ...saved,
        cashRevenue: saved.cashCollected,
        instapayRevenue: saved.instapayCollected,
        drinksFoodRevenue: saved.drinksFoodRevenueBilled,
        variance: saved.cashVariance,
        differenceReason: saved.varianceNotes,
        snapshot,
        reopenHistory: JSON.parse(saved.reopenHistoryJson || '[]'),
        isTest: Boolean(saved.isTest)
      };
      return {
        success: true,
        closing: { ...closingObj, closingRecord: closingObj },
        closingRecord: closingObj
      };
    });
  },

  reopenDailyClosing(closingIdOrDate, data = {}, operator = 'admin') {
    return executeTransaction(() => {
      const reason = String(data.reason || data.reopenReason || '').trim();
      if (!reason) {
        throw new Error('يرجى إدخال سبب واضح لإعادة فتح يومية الخزنة المغلقة');
      }
      const op = data.operator || data.reopenedBy || operator || 'admin';
      const nowIso = new Date().toISOString();

      let row = db.prepare(`SELECT * FROM daily_closings WHERE id = ?`).get(closingIdOrDate);
      if (!row) {
        row = db.prepare(`SELECT * FROM daily_closings WHERE businessDate = ? ORDER BY createdAt DESC LIMIT 1`).get(closingIdOrDate);
      }
      if (!row) {
        throw new Error('سجل إغلاق اليومية غير موجود');
      }
      if (row.status === 'reopened') {
        throw new Error('هذه اليومية مفتوحة بالفعل للتصحيح');
      }

      let reopenHistory = [];
      try { reopenHistory = JSON.parse(row.reopenHistoryJson || '[]'); } catch (e) { reopenHistory = []; }
      reopenHistory.push({
        reopenedBy: op,
        reopenedAt: nowIso,
        reopenReason: reason,
        previousClosedBy: row.closedBy,
        previousClosedAt: row.closedAt,
        previousExpectedCash: row.expectedCashBalance,
        previousActualCountedCash: row.actualCountedCash,
        previousVariance: row.cashVariance
      });

      db.prepare(`
        UPDATE daily_closings SET
          status = 'reopened',
          reopenedBy = ?,
          reopenedAt = ?,
          reopenReason = ?,
          reopenHistoryJson = ?,
          updatedAt = ?
        WHERE id = ?
      `).run(op, nowIso, reason, JSON.stringify(reopenHistory), nowIso, row.id);

      logAudit({
        category: 'DAILY_CLOSING',
        action: 'DAILY_CLOSING_REOPENED',
        operator: op,
        entityType: 'daily_closing',
        entityId: row.id,
        description: `إعادة فتح يومية الخزنة لتاريخ ${row.businessDate} للتصحيح - السبب: ${reason}`,
        metadata: { closingId: row.id, businessDate: row.businessDate, reopenReason: reason, reopenedBy: op },
        isTest: Boolean(row.isTest)
      });

      const updated = db.prepare(`SELECT * FROM daily_closings WHERE id = ?`).get(row.id);
      const closingObj = {
        ...updated,
        cashRevenue: updated.cashCollected,
        instapayRevenue: updated.instapayCollected,
        drinksFoodRevenue: updated.drinksFoodRevenueBilled,
        variance: updated.cashVariance,
        differenceReason: updated.varianceNotes,
        snapshot: JSON.parse(updated.snapshotJson || '{}'),
        reopenHistory,
        isTest: Boolean(updated.isTest)
      };
      return {
        success: true,
        closing: { ...closingObj, closingRecord: closingObj },
        closingRecord: closingObj
      };
    });
  },

  getDailyClosingsHistory(filters = {}) {
    let sql = `SELECT * FROM daily_closings WHERE 1=1`;
    const params = [];
    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    if (isExcludeTest) {
      sql += ' AND isTest = 0';
    }
    if (filters.status && filters.status !== 'all') {
      sql += ' AND status = ?';
      params.push(filters.status);
    }
    if (filters.businessDate) {
      sql += ' AND businessDate = ?';
      params.push(filters.businessDate);
    }
    sql += ' ORDER BY businessDate DESC, createdAt DESC';
    if (filters.limit) {
      sql += ' LIMIT ?';
      params.push(Number(filters.limit));
    }

    const rows = db.prepare(sql).all(...params);
    return rows.map(r => {
      let snapshot = {};
      let reopenHistory = [];
      let digitalReconciliation = [];
      try { snapshot = JSON.parse(r.snapshotJson || '{}'); } catch (e) {}
      try { reopenHistory = JSON.parse(r.reopenHistoryJson || '[]'); } catch (e) {}
      try { digitalReconciliation = JSON.parse(r.digitalReconciliationJson || '[]'); } catch (e) {}
      return {
        ...r,
        snapshot,
        reopenHistory,
        digitalReconciliation,
        isTest: Boolean(r.isTest)
      };
    });
  },

  // --- Financial Charts & Analytics ---
  getFinancialChartsData(filters = {}) {
    const isExcludeTest = filters.excludeTest !== undefined ? Boolean(Number(filters.excludeTest)) : !Boolean(filters.includeTest);
    const resolvedDates = resolveFinancialDateFilter({
      range: filters.range,
      customDate: filters.customDate || filters.date,
      startDate: filters.startDate,
      endDate: filters.endDate
    });

    const start = resolvedDates.startDate;
    const end = resolvedDates.endDate;

    // 1. Invoices in period
    let invWhere = "WHERE status != 'voided' AND status != 'void'";
    const invParams = [];
    if (isExcludeTest) invWhere += ' AND isTest = 0';
    if (start) { invWhere += ' AND createdAt >= ?'; invParams.push(start); }
    if (end) { invWhere += ' AND createdAt <= ?'; invParams.push(end); }
    const invoices = db.prepare(`SELECT createdAt, billedAmount, paidAmount, timeCost, wifiFee, ordersTotal, discount FROM invoices ${invWhere} ORDER BY createdAt ASC`).all(...invParams);

    // 2. Payments & Refunds in period
    let ledWhere = "WHERE status = 'posted' AND transactionType IN ('PAYMENT_RECEIVED', 'REFUND_ISSUED')";
    const ledParams = [];
    if (isExcludeTest) ledWhere += ' AND isTest = 0';
    if (start) { ledWhere += ' AND createdAt >= ?'; ledParams.push(start); }
    if (end) { ledWhere += ' AND createdAt <= ?'; ledParams.push(end); }
    const ledgerPayments = db.prepare(`SELECT createdAt, transactionType, paymentMethod, amount FROM financial_ledger ${ledWhere} ORDER BY createdAt ASC`).all(...ledParams);

    // 3. Expenses in period
    let expWhere = "WHERE status = 'active'";
    const expParams = [];
    if (isExcludeTest) expWhere += ' AND isTest = 0';
    if (start) { expWhere += ' AND expenseDate >= ?'; expParams.push(start); }
    if (end) { expWhere += ' AND expenseDate <= ?'; expParams.push(end); }
    const expenses = db.prepare(`SELECT expenseDate, category, amount, paymentMethod, paidFromDrawer FROM expenses ${expWhere} ORDER BY expenseDate ASC`).all(...expParams);

    // 4. Cash drawer ops in period
    let cashOpWhere = "WHERE status = 'active'";
    const cashOpParams = [];
    if (isExcludeTest) cashOpWhere += ' AND isTest = 0';
    if (start) { cashOpWhere += ' AND createdAt >= ?'; cashOpParams.push(start); }
    if (end) { cashOpWhere += ' AND createdAt <= ?'; cashOpParams.push(end); }
    const cashOps = db.prepare(`SELECT businessDate, opType, amount, createdAt FROM cash_drawer_ops ${cashOpWhere} ORDER BY createdAt ASC`).all(...cashOpParams);

    const dailyMap = {};
    const ensureDay = (dStr) => {
      if (!dailyMap[dStr]) {
        dailyMap[dStr] = {
          date: dStr,
          billed: 0,
          collected: 0,
          cashCollected: 0,
          instapayCollected: 0,
          otherCollected: 0,
          sessionRevenue: 0,
          drinksRevenue: 0,
          servicesRevenue: 0,
          expenses: 0,
          cashExpenses: 0,
          openingCash: 0,
          cashIn: 0,
          cashOut: 0,
          cashAdjustments: 0
        };
      }
      return dailyMap[dStr];
    };

    for (const inv of invoices) {
      const dStr = toLocalBusinessDate(inv.createdAt);
      const day = ensureDay(dStr);
      day.billed += Number(inv.billedAmount) || 0;
      day.sessionRevenue += Math.max(0, (Number(inv.timeCost) || 0) - (Number(inv.discount) || 0));
      day.drinksRevenue += Number(inv.ordersTotal) || 0;
      day.servicesRevenue += Number(inv.wifiFee) || 0;
    }

    for (const lp of ledgerPayments) {
      const dStr = toLocalBusinessDate(lp.createdAt);
      const day = ensureDay(dStr);
      const amt = (Number(lp.amount) || 0) * (lp.transactionType === 'REFUND_ISSUED' ? -1 : 1);
      day.collected += amt;
      const m = normalizePaymentMethod(lp.paymentMethod);
      if (m === 'cash') day.cashCollected += amt;
      else if (m === 'instapay') day.instapayCollected += amt;
      else day.otherCollected += amt;
    }

    for (const exp of expenses) {
      const dStr = toLocalBusinessDate(exp.expenseDate);
      const day = ensureDay(dStr);
      const amt = Number(exp.amount) || 0;
      day.expenses += amt;
      if (exp.paymentMethod === 'cash' && exp.paidFromDrawer) {
        day.cashExpenses += amt;
      }
    }

    for (const op of cashOps) {
      const dStr = op.businessDate || toLocalBusinessDate(op.createdAt);
      const day = ensureDay(dStr);
      const amt = Number(op.amount) || 0;
      if (op.opType === 'OPENING_BALANCE') day.openingCash = amt;
      else if (op.opType === 'CASH_IN') day.cashIn += amt;
      else if (op.opType === 'CASH_OUT') day.cashOut += amt;
      else if (op.opType === 'CASH_ADJUSTMENT') day.cashAdjustments += amt;
    }

    const sortedDays = Object.values(dailyMap)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(d => {
        const billed = Math.round(d.billed * 100) / 100;
        const collected = Math.round(d.collected * 100) / 100;
        const expensesVal = Math.round(d.expenses * 100) / 100;
        const expectedCash = Math.round((d.openingCash + d.cashCollected + d.cashIn - d.cashOut - d.cashExpenses + d.cashAdjustments) * 100) / 100;
        return {
          date: d.date,
          billed,
          collected,
          netRevenue: Math.round((collected - expensesVal) * 100) / 100,
          cashCollected: Math.round(d.cashCollected * 100) / 100,
          instapayCollected: Math.round(d.instapayCollected * 100) / 100,
          otherCollected: Math.round(d.otherCollected * 100) / 100,
          sessionRevenue: Math.round(d.sessionRevenue * 100) / 100,
          drinksRevenue: Math.round(d.drinksRevenue * 100) / 100,
          servicesRevenue: Math.round(d.servicesRevenue * 100) / 100,
          expenses: expensesVal,
          expectedCashBalance: expectedCash
        };
      });

    // Weekly aggregation (ISO week start)
    const weeklyMap = {};
    for (const d of sortedDays) {
      const dt = new Date(d.date + 'T12:00:00');
      const dow = dt.getDay();
      const daysSinceSat = (dow + 1) % 7;
      const satDate = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - daysSinceSat);
      const weekKey = toLocalBusinessDate(satDate);
      if (!weeklyMap[weekKey]) {
        weeklyMap[weekKey] = { weekStart: weekKey, billed: 0, collected: 0, expenses: 0, netRevenue: 0 };
      }
      weeklyMap[weekKey].billed = Math.round((weeklyMap[weekKey].billed + d.billed) * 100) / 100;
      weeklyMap[weekKey].collected = Math.round((weeklyMap[weekKey].collected + d.collected) * 100) / 100;
      weeklyMap[weekKey].expenses = Math.round((weeklyMap[weekKey].expenses + d.expenses) * 100) / 100;
      weeklyMap[weekKey].netRevenue = Math.round((weeklyMap[weekKey].collected - weeklyMap[weekKey].expenses) * 100) / 100;
    }

    // Monthly aggregation (YYYY-MM)
    const monthlyMap = {};
    for (const d of sortedDays) {
      const monthKey = d.date.slice(0, 7);
      if (!monthlyMap[monthKey]) {
        monthlyMap[monthKey] = { month: monthKey, billed: 0, collected: 0, expenses: 0, netRevenue: 0 };
      }
      monthlyMap[monthKey].billed = Math.round((monthlyMap[monthKey].billed + d.billed) * 100) / 100;
      monthlyMap[monthKey].collected = Math.round((monthlyMap[monthKey].collected + d.collected) * 100) / 100;
      monthlyMap[monthKey].expenses = Math.round((monthlyMap[monthKey].expenses + d.expenses) * 100) / 100;
      monthlyMap[monthKey].netRevenue = Math.round((monthlyMap[monthKey].collected - monthlyMap[monthKey].expenses) * 100) / 100;
    }

    const summary = this.getFinancialSummary(filters);
    const drinksAndFood = this.getDrinksAndFoodAnalytics(filters);

    return {
      dateFilter: resolvedDates,
      revenueByDay: sortedDays,
      revenueByWeek: Object.values(weeklyMap).sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
      revenueByMonth: Object.values(monthlyMap).sort((a, b) => a.month.localeCompare(b.month)),
      cashVsInstapay: [
        { method: 'cash', label: 'كاش (Cash)', amount: summary.cashRevenue },
        { method: 'instapay', label: 'إنستا باي (InstaPay)', amount: summary.instapayRevenue },
        { method: 'other', label: 'طرق أخرى', amount: summary.otherPaymentMethodsRevenue }
      ],
      sessionVsDrinks: [
        { category: 'sessions', label: 'إيرادات الجلسات', amount: Math.max(0, Math.round((summary.breakdown.time - summary.totalDiscounts) * 100) / 100) },
        { category: 'drinks_food', label: 'المشروبات والأطعمة', amount: summary.breakdown.orders },
        { category: 'services', label: 'خدمات إضافية (واي فاي)', amount: summary.breakdown.wifi }
      ],
      expensesOverTime: sortedDays.map(d => ({ date: d.date, expenses: d.expenses })),
      productSalesRanking: drinksAndFood.productSales.slice(0, 15),
      dailyCashBalance: sortedDays.map(d => ({
        date: d.date,
        cashCollected: d.cashCollected,
        expectedCashBalance: d.expectedCashBalance
      }))
    };
  },

  // --- Complete Transaction / Invoice Inspector ---
  getTransactionDetails(id) {
    if (!id) return null;

    // 1. Check if id is an Invoice ID or Invoice Number
    let invoice = this.getInvoiceById(id);
    let ledgerEntry = null;
    let expense = null;
    let cashOp = null;

    if (!invoice) {
      ledgerEntry = db.prepare(`SELECT * FROM financial_ledger WHERE id = ?`).get(id);
      if (ledgerEntry && ledgerEntry.invoiceId) {
        invoice = this.getInvoiceById(ledgerEntry.invoiceId);
      }
    }

    if (!invoice && !ledgerEntry) {
      const paymentRow = db.prepare(`SELECT * FROM invoice_payments WHERE id = ?`).get(id);
      if (paymentRow) {
        invoice = this.getInvoiceById(paymentRow.invoiceId);
        if (paymentRow.ledgerId) {
          ledgerEntry = db.prepare(`SELECT * FROM financial_ledger WHERE id = ?`).get(paymentRow.ledgerId);
        }
      }
    }

    if (!invoice) {
      expense = db.prepare(`SELECT * FROM expenses WHERE id = ? OR ledgerId = ?`).get(id, id);
      cashOp = db.prepare(`SELECT * FROM cash_drawer_ops WHERE id = ? OR referenceId = ?`).get(id, id);
    }

    let session = null;
    if (invoice && invoice.sessionId) {
      const sRow = db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(invoice.sessionId);
      if (sRow) {
        let orders = [];
        let pricingBreakdown = [];
        try { orders = JSON.parse(sRow.ordersJson || '[]'); } catch (e) {}
        try { pricingBreakdown = JSON.parse(sRow.pricingBreakdownJson || '[]'); } catch (e) {}
        session = { ...sRow, orders, pricingBreakdown };
      }
    }

    const relatedLedgerEntries = invoice
      ? this.getFinancialLedger({ invoiceId: invoice.id, includeTest: true })
      : (ledgerEntry ? [ledgerEntry] : []);

    const auditTrail = db.prepare(`
      SELECT * FROM audit_logs
      WHERE entityId = ? OR invoiceId = ? OR transactionId = ?
      ORDER BY timestamp DESC LIMIT 50
    `).all(
      invoice ? invoice.id : id,
      invoice ? invoice.id : id,
      ledgerEntry ? ledgerEntry.id : id
    ).map(a => {
      let metadata = {};
      try { metadata = JSON.parse(a.metadataJson || '{}'); } catch (e) {}
      return { ...a, metadata };
    });

    return {
      id,
      type: invoice ? 'invoice' : (expense ? 'expense' : (cashOp ? 'cash_op' : (ledgerEntry ? 'ledger' : 'unknown'))),
      invoice,
      session,
      ledgerEntry,
      expense,
      cashOp,
      payments: invoice ? invoice.payments : [],
      paymentBreakdown: invoice ? invoice.paymentBreakdown : null,
      relatedLedgerEntries,
      auditTrail
    };
  },

  // --- Unified Authoritative Financial Dashboard Payload ---
  getFinancialDashboardData(filters = {}) {
    const summary = this.getFinancialSummary(filters);
    const paymentMethods = this.getPaymentMethodsBreakdown(filters);
    const categories = this.getRevenueCategoriesBreakdown(filters);
    const cashDrawer = this.getCashDrawerState({
      businessDate: filters.businessDate || filters.customDate || filters.date,
      range: filters.range,
      startDate: filters.startDate,
      endDate: filters.endDate,
      excludeTest: filters.excludeTest,
      includeTest: filters.includeTest
    });
    const dailyClosingPreview = this.getDailyClosingPreview(
      filters.businessDate || filters.customDate || toLocalBusinessDate(new Date()),
      { excludeTest: filters.excludeTest, includeTest: filters.includeTest }
    );
    const closingsHistory = this.getDailyClosingsHistory({
      excludeTest: filters.excludeTest,
      includeTest: filters.includeTest,
      limit: 30
    });
    const charts = this.getFinancialChartsData(filters);
    const invoices = this.getInvoices(filters);
    const payments = this.getPaymentsList(filters);
    const ledger = this.getFinancialLedger({
      ...filters,
      type: filters.transactionType || filters.type,
      limit: filters.limit || 200
    });
    const expenses = this.getExpenses({
      ...filters,
      includeCancelled: true
    });

    return {
      dateFilter: summary.dateFilter,
      summary,
      paymentMethods,
      categories,
      drinksAndFood: categories.drinksAndFood,
      cashDrawer,
      dailyClosing: dailyClosingPreview,
      closingsHistory,
      charts,
      invoices,
      payments,
      ledger,
      expenses
    };
  },

  // --- Customer History & Lifetime Analytics ---
  getCustomerHistory(customerId) {
    const cust = this.getCustomerById(customerId);
    if (!cust) return null;

    // Sessions list
    const sessions = db.prepare(`
      SELECT * FROM sessions WHERE customerId = ? ORDER BY checkInTimestamp DESC
    `).all(customerId).map(s => ({
      ...s,
      orders: JSON.parse(s.ordersJson || '[]'),
      isTest: Boolean(s.isTest)
    }));

    // Invoices list
    const invoices = db.prepare(`
      SELECT * FROM invoices WHERE customerId = ? ORDER BY createdAt DESC
    `).all(customerId).map(i => ({ ...i, isTest: Boolean(i.isTest) }));

    // Timeline audit events
    const timeline = db.prepare(`
      SELECT * FROM audit_logs
      WHERE entityId = ? OR metadataJson LIKE ?
      ORDER BY timestamp DESC LIMIT 100
    `).all(customerId, `%"customerId":"${customerId}"%`).map(e => ({
      ...e,
      metadata: JSON.parse(e.metadataJson || '{}'),
      isTest: Boolean(e.isTest)
    }));

    // Calculate Lifetime Customer Analytics
    const completedSessions = sessions.filter(s => s.status === 'completed');
    const totalVisits = completedSessions.length;
    let totalMinutes = 0;
    let longestVisitMinutes = 0;
    let shortestVisitMinutes = completedSessions.length > 0 ? Infinity : 0;
    const visitedDates = new Set();
    const orderedProductsMap = {};

    completedSessions.forEach(s => {
      const mins = Number(s.durationMinutes) || 0;
      totalMinutes += mins;
      if (mins > longestVisitMinutes) longestVisitMinutes = mins;
      if (mins < shortestVisitMinutes) shortestVisitMinutes = mins;
      if (s.checkInTimestamp) {
        visitedDates.add(s.checkInTimestamp.slice(0, 10));
      }
      if (Array.isArray(s.orders)) {
        s.orders.forEach(o => {
          const name = o.name || 'مشروب';
          if (!orderedProductsMap[name]) {
            orderedProductsMap[name] = { name, count: 0, totalSpend: 0 };
          }
          orderedProductsMap[name].count += 1;
          orderedProductsMap[name].totalSpend += Number(o.price) || 0;
        });
      }
    });

    if (shortestVisitMinutes === Infinity) shortestVisitMinutes = 0;

    const avgVisitMinutes = totalVisits > 0 ? Math.round(totalMinutes / totalVisits) : 0;
    const firstVisit = completedSessions.length > 0 ? completedSessions[completedSessions.length - 1].checkInTimestamp : null;
    const lastVisit = completedSessions.length > 0 ? completedSessions[0].checkOutTimestamp : null;

    // Financial totals
    let totalBilled = 0;
    let totalPaid = 0;
    let totalOutstanding = 0;
    invoices.forEach(inv => {
      if (inv.status !== 'voided') {
        totalBilled += inv.billedAmount;
        totalPaid += inv.paidAmount;
        totalOutstanding += inv.outstandingAmount;
      }
    });

    // Wi-Fi vouchers issued to this customer
    const vouchersCount = db.prepare('SELECT COUNT(*) as count FROM wifi_vouchers WHERE usedById = ?').get(customerId).count;

    return {
      customer: cust,
      analytics: {
        totalVisits,
        completedVisits: totalVisits,
        totalMinutes,
        totalMinutesSpent: totalMinutes,
        totalHours: Math.round((totalMinutes / 60) * 10) / 10,
        distinctDaysCount: visitedDates.size,
        calendarDaysVisited: visitedDates.size,
        avgVisitMinutes,
        averageVisitDurationMinutes: avgVisitMinutes,
        longestVisitMinutes,
        shortestVisitMinutes,
        firstVisitDate: firstVisit,
        lastVisitDate: lastVisit,
        firstVisit: firstVisit,
        lastVisit: lastVisit,
        totalBilled: Math.round(totalBilled * 100) / 100,
        totalBilledRevenue: Math.round(totalBilled * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        totalPaidAmount: Math.round(totalPaid * 100) / 100,
        totalOutstanding: Math.round(totalOutstanding * 100) / 100,
        outstandingAmount: Math.round(totalOutstanding * 100) / 100,
        vouchersIssuedCount: vouchersCount,
        totalVouchersIssued: vouchersCount,
        mostFrequentProduct: Object.values(orderedProductsMap).sort((a, b) => b.count - a.count)[0] || null,
        orderedProducts: Object.values(orderedProductsMap).sort((a, b) => b.count - a.count)
      },
      sessions,
      invoices,
      timeline
    };
  },

  // --- Business Analytics Dashboard ---
  getAnalyticsOverview(startDate, endDate, includeTest = false) {
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (!includeTest) {
      whereClause += ' AND isTest = 0';
    }
    if (startDate) {
      whereClause += ' AND checkInTimestamp >= ?';
      params.push(startDate);
    }
    if (endDate) {
      whereClause += ' AND checkInTimestamp <= ?';
      params.push(endDate);
    }

    // Sessions metrics
    const sessStmt = db.prepare(`
      SELECT
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completedVisits,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as activeVisits,
        COUNT(DISTINCT customerId) as uniqueCustomers,
        COALESCE(AVG(CASE WHEN status = 'completed' THEN durationMinutes END), 0) as avgDurationMinutes,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN totalCost END), 0) as totalBilledRevenue,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN discount END), 0) as totalDiscounts,
        COALESCE(SUM(ordersTotal), 0) as ordersRevenueTotal
      FROM sessions
      ${whereClause}
    `);
    const sessRes = sessStmt.get(...params);

    // Invoices paid revenue
    let invWhere = 'WHERE 1=1';
    const invParams = [];
    if (!includeTest) invWhere += ' AND isTest = 0';
    if (startDate) { invWhere += ' AND createdAt >= ?'; invParams.push(startDate); }
    if (endDate) { invWhere += ' AND createdAt <= ?'; invParams.push(endDate); }

    const invStmt = db.prepare(`
      SELECT
        COALESCE(SUM(paidAmount), 0) as totalPaidRevenue,
        COALESCE(SUM(outstandingAmount), 0) as totalOutstandingRevenue,
        COALESCE(AVG(billedAmount), 0) as avgInvoiceValue,
        COUNT(*) as totalInvoicesCount
      FROM invoices
      ${invWhere} AND status != 'voided'
    `);
    const invRes = invStmt.get(...invParams);

    // Wi-Fi Vouchers stats
    let wifiWhere = 'WHERE 1=1';
    const wifiParams = [];
    if (!includeTest) wifiWhere += ' AND isTest = 0';
    if (startDate) { wifiWhere += ' AND usedAt >= ?'; wifiParams.push(startDate); }
    if (endDate) { wifiWhere += ' AND usedAt <= ?'; wifiParams.push(endDate); }

    const wifiStmt = db.prepare(`
      SELECT
        COUNT(CASE WHEN used = 1 THEN 1 END) as totalVouchersUsed,
        COUNT(CASE WHEN used = 1 AND voucherType = 'member' THEN 1 END) as memberVouchers,
        COUNT(CASE WHEN used = 1 AND voucherType = 'guest' THEN 1 END) as guestVouchers,
        COUNT(CASE WHEN used = 0 THEN 1 END) as availableVouchers
      FROM wifi_vouchers
      ${wifiWhere}
    `);
    const wifiRes = wifiStmt.get(...wifiParams);

    return {
      completedVisits: sessRes.completedVisits || 0,
      activeVisitsNow: sessRes.activeVisits || 0,
      uniqueCustomers: sessRes.uniqueCustomers || 0,
      avgDurationMinutes: Math.round(sessRes.avgDurationMinutes || 0),
      totalBilledRevenue: Math.round(sessRes.totalBilledRevenue * 100) / 100,
      totalPaidRevenue: Math.round(invRes.totalPaidRevenue * 100) / 100,
      totalOutstandingRevenue: Math.round(invRes.totalOutstandingRevenue * 100) / 100,
      totalDiscounts: Math.round((sessRes.totalDiscounts || 0) * 100) / 100,
      avgInvoiceValue: Math.round(invRes.avgInvoiceValue * 100) / 100,
      totalInvoicesCount: invRes.totalInvoicesCount || 0,
      vouchers: {
        totalUsed: wifiRes.totalVouchersUsed || 0,
        member: wifiRes.memberVouchers || 0,
        guest: wifiRes.guestVouchers || 0,
        availablePool: wifiRes.availableVouchers || 0
      }
    };
  },

  getAnalyticsCharts(startDate, endDate, includeTest = false) {
    let whereClause = "WHERE status = 'completed'";
    const params = [];

    if (!includeTest) whereClause += ' AND isTest = 0';
    if (startDate) { whereClause += ' AND checkInTimestamp >= ?'; params.push(startDate); }
    if (endDate) { whereClause += ' AND checkInTimestamp <= ?'; params.push(endDate); }

    // 1. Daily breakdown
    const dailyRows = db.prepare(`
      SELECT
        SUBSTR(checkInTimestamp, 1, 10) as date,
        COUNT(*) as visits,
        COALESCE(SUM(totalCost), 0) as billedRevenue,
        COALESCE(AVG(durationMinutes), 0) as avgDuration
      FROM sessions
      ${whereClause}
      GROUP BY SUBSTR(checkInTimestamp, 1, 10)
      ORDER BY date ASC
    `).all(...params);

    // 2. Hourly distribution (0-23 hours) for Peak Counter Traffic
    const allSessions = db.prepare(`SELECT checkInTimestamp FROM sessions ${whereClause}`).all(...params);
    const hourlyCounts = new Array(24).fill(0);
    allSessions.forEach(s => {
      try {
        const hour = new Date(s.checkInTimestamp).getHours();
        if (hour >= 0 && hour < 24) hourlyCounts[hour]++;
      } catch (e) {}
    });

    return {
      daily: dailyRows.map(d => ({
        date: d.date,
        visits: d.visits,
        billedRevenue: Math.round(d.billedRevenue * 100) / 100,
        avgDurationMinutes: Math.round(d.avgDuration)
      })),
      hourlyDistribution: hourlyCounts.map((count, hour) => ({
        hour,
        label: `${String(hour).padStart(2, '0')}:00`,
        visitsCount: count
      }))
    };
  },

  getAnalyticsProducts(startDate, endDate, includeTest = false) {
    let whereClause = "WHERE status = 'completed'";
    const params = [];

    if (!includeTest) whereClause += ' AND isTest = 0';
    if (startDate) { whereClause += ' AND checkInTimestamp >= ?'; params.push(startDate); }
    if (endDate) { whereClause += ' AND checkInTimestamp <= ?'; params.push(endDate); }

    const sessions = db.prepare(`SELECT ordersJson FROM sessions ${whereClause}`).all(...params);
    const productsMap = {};

    sessions.forEach(s => {
      try {
        const orders = JSON.parse(s.ordersJson || '[]');
        orders.forEach(o => {
          const name = (o.name || 'مشروب').trim();
          const price = Number(o.price) || 0;
          if (!productsMap[name]) {
            productsMap[name] = { name, quantitySold: 0, totalBilledValue: 0 };
          }
          productsMap[name].quantitySold += 1;
          productsMap[name].totalBilledValue += price;
        });
      } catch (e) {}
    });

    const list = Object.values(productsMap).sort((a, b) => b.quantitySold - a.quantitySold);
    return list;
  },

  getAnalyticsCustomers(startDate, endDate, includeTest = false) {
    let whereClause = "WHERE s.status = 'completed'";
    const params = [];

    if (!includeTest) whereClause += ' AND s.isTest = 0';
    if (startDate) { whereClause += ' AND s.checkInTimestamp >= ?'; params.push(startDate); }
    if (endDate) { whereClause += ' AND s.checkInTimestamp <= ?'; params.push(endDate); }

    // Top Visitors by visit count
    const topVisitors = db.prepare(`
      SELECT
        c.id, c.name, c.phone,
        COUNT(s.id) as visitCount,
        COALESCE(SUM(s.durationMinutes), 0) as totalMinutesSpent,
        COALESCE(SUM(s.totalCost), 0) as totalBilledAmount
      FROM customers c
      JOIN sessions s ON c.id = s.customerId
      ${whereClause}
      GROUP BY c.id
      ORDER BY visitCount DESC
      LIMIT 10
    `).all(...params);

    // Top Spenders by total billed amount
    const topSpenders = db.prepare(`
      SELECT
        c.id, c.name, c.phone,
        COUNT(s.id) as visitCount,
        COALESCE(SUM(s.totalCost), 0) as totalBilledAmount
      FROM customers c
      JOIN sessions s ON c.id = s.customerId
      ${whereClause}
      GROUP BY c.id
      ORDER BY totalBilledAmount DESC
      LIMIT 10
    `).all(...params);

    // Retention metrics: customers with >= 2 visits vs total customers
    const custVisits = db.prepare(`
      SELECT customerId, COUNT(*) as cnt
      FROM sessions s
      ${whereClause}
      GROUP BY customerId
    `).all(...params);

    const totalActiveUsers = custVisits.length;
    const returningUsers = custVisits.filter(x => x.cnt > 1).length;
    const retentionRate = totalActiveUsers > 0 ? Math.round((returningUsers / totalActiveUsers) * 100) : 0;

    return {
      topVisitors: topVisitors.map(v => ({
        ...v,
        totalBilledAmount: Math.round(v.totalBilledAmount * 100) / 100,
        totalHoursSpent: Math.round((v.totalMinutesSpent / 60) * 10) / 10
      })),
      topSpenders: topSpenders.map(s => ({
        ...s,
        totalBilledAmount: Math.round(s.totalBilledAmount * 100) / 100
      })),
      retention: {
        totalActiveMembersInPeriod: totalActiveUsers,
        returningMembersCount: returningUsers,
        retentionRatePercent: retentionRate
      }
    };
  },

  getDiagnostics() {
    const orphanedSessions = db.prepare('SELECT COUNT(*) as cnt FROM sessions WHERE customerId NOT IN (SELECT id FROM customers)').get().cnt;
    const unlinkedInvoices = db.prepare('SELECT COUNT(*) as cnt FROM invoices WHERE customerId NOT IN (SELECT id FROM customers)').get().cnt;
    const activeSessionsCount = db.prepare("SELECT COUNT(*) as cnt FROM sessions WHERE status = 'active'").get().cnt;
    const customersInSpaceCount = db.prepare('SELECT COUNT(*) as cnt FROM customers WHERE inSpace = 1').get().cnt;
    const duplicateLedgerEntries = db.prepare(`
      SELECT COUNT(*) as cnt FROM (
        SELECT invoiceId, transactionType, COUNT(*) as c
        FROM financial_ledger
        WHERE invoiceId IS NOT NULL AND transactionType = 'INVOICE_BILLED'
        GROUP BY invoiceId, transactionType
        HAVING c > 1
      )
    `).get().cnt;

    return {
      status: (orphanedSessions === 0 && unlinkedInvoices === 0 && duplicateLedgerEntries === 0) ? 'healthy' : 'warning',
      orphanedSessions,
      unlinkedInvoices,
      activeSessionsCount,
      customersInSpaceCount,
      spaceAttendanceMismatch: Math.abs(activeSessionsCount - customersInSpaceCount),
      duplicateLedgerEntries,
      staleOpenSessions: [],
      orphanInvoices: [],
      unbalancedTransactions: []
    };
  },

  getBusinessAnalytics(range = 'all', excludeTest = 1) {
    const { startDate, endDate } = parseRangeToDates(range);
    const includeTest = !Boolean(Number(excludeTest));
    const overview = this.getAnalyticsOverview(startDate, endDate, includeTest);
    const charts = this.getAnalyticsCharts(startDate, endDate, includeTest);
    const products = this.getAnalyticsProducts(startDate, endDate, includeTest);
    const customersMetrics = this.getAnalyticsCustomers(startDate, endDate, includeTest);
    const diagnostics = this.getDiagnostics();

    return {
      businessOverview: {
        totalBilledRevenue: overview.totalBilledRevenue,
        totalPaidRevenue: overview.totalPaidRevenue,
        totalOutstandingRevenue: overview.totalOutstandingRevenue,
        totalDiscounts: overview.totalDiscounts || 0,
        completedVisits: overview.completedVisits,
        uniqueCustomers: overview.uniqueCustomers,
        averageDurationMinutes: overview.avgDurationMinutes,
        averageInvoiceValue: overview.avgInvoiceValue,
        totalInvoices: overview.totalInvoicesCount,
        activeSessionsNow: overview.activeVisitsNow,
        wifiVouchersIssued: overview.vouchers.totalUsed,
        wifiChargesTotal: (overview.vouchers.totalUsed > 1 ? (overview.vouchers.totalUsed - 1) * 5 : 0)
      },
      timeAnalysis: {
        revenueByDay: charts.daily.map(d => ({
          date: d.date,
          visits: d.visits,
          billed: d.billedRevenue,
          paid: 0
        })),
        visitsByHour: charts.hourlyDistribution.map(h => ({
          hour: h.hour,
          label: h.label,
          count: h.visitsCount
        }))
      },
      productAnalysis: {
        topOrderedItems: products.map(p => ({
          item: p.name,
          quantity: p.quantitySold,
          totalBilled: p.totalBilledValue
        })),
        totalOrdersCount: products.reduce((sum, p) => sum + p.quantitySold, 0),
        totalOrdersBilled: products.reduce((sum, p) => sum + p.totalBilledValue, 0)
      },
      customerAnalysis: {
        mostFrequentVisitors: customersMetrics.topVisitors.map(v => ({
          id: v.id,
          name: v.name,
          phone: v.phone,
          visits: v.visitCount,
          totalBilled: v.totalBilledAmount
        })),
        topSpenders: customersMetrics.topSpenders.map(s => ({
          id: s.id,
          name: s.name,
          phone: s.phone,
          visits: s.visitCount,
          totalBilled: s.totalBilledAmount
        }))
      },
      dataIntegrity: diagnostics
    };
  },

  // --- Audit Logs Retrieval ---
  getAuditLogs(filters = {}) {
    let sql = 'SELECT * FROM audit_logs WHERE 1=1';
    const params = [];

    if (!filters.includeTest) {
      sql += ' AND isTest = 0';
    }
    if (filters.category) {
      sql += ' AND category = ?';
      params.push(filters.category);
    }
    if (filters.action) {
      sql += ' AND action = ?';
      params.push(filters.action);
    }
    if (filters.search) {
      sql += ' AND (description LIKE ? OR entityId LIKE ?)';
      params.push(`%${filters.search}%`, `%${filters.search}%`);
    }

    sql += ' ORDER BY timestamp DESC';
    const limit = Number(filters.limit) || 100;
    const offset = Number(filters.offset) || 0;
    sql += ` LIMIT ${limit} OFFSET ${offset}`;

    const rows = db.prepare(sql).all(...params);
    return rows.map(r => ({
      ...r,
      metadata: JSON.parse(r.metadataJson || '{}'),
      isTest: Boolean(r.isTest)
    }));
  },

  getSystemErrors(filters = {}) {
    let sql = 'SELECT * FROM system_errors WHERE 1=1';
    const params = [];

    if (filters.severity) {
      sql += ' AND severity = ?';
      params.push(filters.severity);
    }
    if (filters.component) {
      sql += ' AND component = ?';
      params.push(filters.component);
    }

    sql += ' ORDER BY timestamp DESC LIMIT 100';
    const rows = db.prepare(sql).all(...params);
    return rows.map(r => ({
      ...r,
      details: JSON.parse(r.detailsJson || '{}'),
      recovered: Boolean(r.recovered)
    }));
  },

  // --- Test Data Management & Safe Cleanup ---
  generateSampleTestData(operator = 'admin', options = {}) {
    const custCount = Math.max(1, Math.min(20, Number(options.count || options.custCount) || 3));
    const sessionsPerCust = Math.max(1, Math.min(10, Number(options.sessionsPerCust) || 2));

    const namePool = [
      'سارة محمود (تجريبي)', 'كريم عادل (تجريبي)', 'يوسف أحمد (تجريبي)',
      'نور الدين حسن (تجريبي)', 'مريم خالد (تجريبي)', 'عمر طارق (تجريبي)',
      'هند إبراهيم (تجريبي)', 'زياد مصطفى (تجريبي)', 'سلمى حسام (تجريبي)',
      'أحمد نبيل (تجريبي)', 'فاطمة سمير (تجريبي)', 'علي الشريف (تجريبي)',
      'رنا وائل (تجريبي)', 'ماجد كمال (تجريبي)', 'داليا يحيى (تجريبي)',
      'بلال شريف (تجريبي)', 'ياسمين بدر (تجريبي)', 'حمزة فاروق (تجريبي)',
      'آية مجدي (تجريبي)', 'تامر فؤاد (تجريبي)'
    ];

    const drinkItems = [
      { name: 'شاي أخضر بالنعناع', price: 15 },
      { name: 'كابتشينو كراميل', price: 25 },
      { name: 'قهوة تركي مظبوط', price: 20 },
      { name: 'عصير برتقال فريش', price: 30 },
      { name: 'سبانيش لاتيه مثلج', price: 35 }
    ];

    const createdCusts = [];
    const nowMs = Date.now();

    for (let idx = 0; idx < custCount; idx++) {
      const name = namePool[idx % namePool.length] + (idx >= namePool.length ? ` #${idx + 1}` : '');
      const custId = `TEST-${Math.floor(1000 + Math.random() * 9000)}`;
      const phone = `0109999${String(idx + 1).padStart(4, '0')}`;
      const cust = {
        id: custId,
        name,
        phone,
        email: `test${idx + 1}@mixpoint-demo.com`,
        status: 'active',
        balance: 100,
        qrCode: `MIXPOINT:${custId}`,
        hourlyRate: 25,
        inSpace: false,
        isTest: true
      };
      this.saveCustomer(cust, true, operator);
      createdCusts.push(cust);

      // Create requested number of completed past sessions for each test customer
      for (let s = 1; s <= sessionsPerCust; s++) {
        const sessId = generateSessionId();
        const invId = generateInvoiceId();
        const txnId = generateTxnId();
        const checkInDate = new Date(nowMs - (idx * 24 + s * 4) * 3600000);
        const durMins = 60 + (s * 30);
        const checkOutDate = new Date(checkInDate.getTime() + durMins * 60000);
        const timeResult = pricingEngine.calculateProgressiveStayCost(durMins, null, { hourlyRate: 25 });
        const timeCost = timeResult.timeCost;
        const drink = drinkItems[(idx + s) % drinkItems.length];
        const ordersTotal = drink.price;
        const orders = [{ id: `ORD-TEST-${s}`, name: drink.name, price: drink.price, time: '10:30 AM' }];
        const subtotal = timeCost + ordersTotal;
        const totalCost = subtotal;

        db.prepare(`
          INSERT INTO sessions (id, customerId, checkInTimestamp, checkOutTimestamp, durationMinutes, durationText, hourlyRate, timeCost, wifiCardsCount, wifiFee, ordersTotal, ordersJson, subtotal, discount, totalCost, status, invoiceId, createdAt, updatedAt, isTest, provenance)
          VALUES (?, ?, ?, ?, ?, ?, 25, ?, 1, 0, ?, ?, ?, 0, ?, 'completed', ?, ?, ?, 1, 'test_generator')
        `).run(sessId, custId, checkInDate.toISOString(), checkOutDate.toISOString(), durMins, `${Math.floor(durMins/60)} ساعة و ${durMins%60} دقيقة`, timeCost, ordersTotal, JSON.stringify(orders), subtotal, totalCost, invId, checkOutDate.toISOString(), checkOutDate.toISOString());

        db.prepare(`
          INSERT INTO invoices (id, sessionId, customerId, invoiceNumber, subtotal, discount, billedAmount, paidAmount, outstandingAmount, timeCost, wifiFee, ordersTotal, status, createdAt, updatedAt, isTest, provenance)
          VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?, 0, ?, 'unpaid', ?, ?, 1, 'test_generator')
        `).run(invId, sessId, custId, 'INV-TEST-' + Math.floor(1000 + Math.random() * 9000), subtotal, totalCost, totalCost, timeCost, ordersTotal, checkOutDate.toISOString(), checkOutDate.toISOString());

        db.prepare(`
          INSERT INTO financial_ledger (id, transactionType, direction, amount, customerId, sessionId, invoiceId, description, status, sourceModule, createdAt, isTest, provenance)
          VALUES (?, 'INVOICE_BILLED', 'DEBIT', ?, ?, ?, ?, 'فاتورة جلسة تجريبية لاختبار التقارير واللوحات', 'posted', 'test_generator', ?, 1, 'test_generator')
        `).run(txnId, totalCost, custId, sessId, invId, checkOutDate.toISOString());
      }
    }

    const totalSessions = createdCusts.length * sessionsPerCust;
    createdCusts.created = {
      customers: createdCusts.length,
      sessions: totalSessions,
      invoices: totalSessions,
      ledgerEntries: totalSessions
    };

    logAudit({
      category: 'ADMIN',
      action: 'TEST_DATA_GENERATED',
      operator,
      description: `تم توليد ${createdCusts.length} عملاء تجريبيين مع ${totalSessions} جلسة وفاتورة وهمية لاختبار النظام بأمان.`,
      metadata: { customersCount: createdCusts.length, sessionsCount: totalSessions },
      isTest: true
    });

    return createdCusts;
  },

  createCustomer(custData, operator = 'local-system') {
    const id = custData.id || `TEST-${Math.floor(1000 + Math.random() * 9000)}`;
    const cust = {
      id,
      name: custData.name,
      phone: custData.phone || '-',
      email: custData.email || '',
      status: custData.status || 'active',
      balance: custData.balance || 0,
      qrCode: custData.qrCode || `MIXPOINT:${id}`,
      hourlyRate: custData.hourlyRate || 25,
      inSpace: false,
      isTest: Boolean(custData.isTest)
    };
    return this.saveCustomer(cust, true, operator);
  },

  getTestDataCounts() {
    const custs = db.prepare('SELECT COUNT(*) as c FROM customers WHERE isTest = 1').get().c;
    const sess = db.prepare('SELECT COUNT(*) as c FROM sessions WHERE isTest = 1').get().c;
    const invs = db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 1').get().c;
    const txns = db.prepare('SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 1').get().c;
    const pays = db.prepare('SELECT COUNT(*) as c FROM invoice_payments WHERE isTest = 1').get().c;
    const exps = db.prepare('SELECT COUNT(*) as c FROM expenses WHERE isTest = 1').get().c;
    const cashOps = db.prepare('SELECT COUNT(*) as c FROM cash_drawer_ops WHERE isTest = 1').get().c;
    const closings = db.prepare('SELECT COUNT(*) as c FROM daily_closings WHERE isTest = 1').get().c;
    const audits = db.prepare('SELECT COUNT(*) as c FROM audit_logs WHERE isTest = 1').get().c;

    const total = custs + sess + invs + txns + pays + exps + cashOps + closings + audits;
    return {
      testCustomers: custs,
      testSessions: sess,
      testInvoices: invs,
      testTransactions: txns,
      testPayments: pays,
      testExpenses: exps,
      testCashOps: cashOps,
      testClosings: closings,
      testAuditLogs: audits,
      totalTestRecords: total,
      total,
      customers: custs,
      sessions: sess,
      invoices: invs,
      ledgerEntries: txns
    };
  },

  cleanupTestData(operator = 'admin') {
    const backup = this.createInstantBackup();
    const counts = this.cleanupTestDataOnly(operator);
    return {
      success: true,
      backupFile: backup.backupDbPath || backup.dbBackup,
      dbBackup: backup.backupDbPath,
      deleted: counts
    };
  },

  cleanupTestDataOnly(operator = 'admin') {
    const counts = this.getTestDataCounts();

    // Safe isolated deletion of test marked records and test-named customers
    db.prepare(`
      DELETE FROM invoice_payments
      WHERE isTest = 1
         OR customerId IN (SELECT id FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%')
    `).run();

    db.prepare(`DELETE FROM expenses WHERE isTest = 1`).run();
    db.prepare(`DELETE FROM cash_drawer_ops WHERE isTest = 1`).run();
    db.prepare(`DELETE FROM daily_closings WHERE isTest = 1`).run();

    db.prepare(`
      DELETE FROM financial_ledger 
      WHERE isTest = 1 
         OR customerId IN (SELECT id FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%')
    `).run();

    db.prepare(`
      DELETE FROM invoices 
      WHERE isTest = 1 
         OR customerId IN (SELECT id FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%')
    `).run();

    db.prepare(`
      DELETE FROM sessions 
      WHERE isTest = 1 
         OR customerId IN (SELECT id FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%')
    `).run();

    // Find test customer IDs to clean barcode files before deleting
    const testCustRows = db.prepare("SELECT id FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%'").all();
    const testCustIds = testCustRows.map(r => r.id);

    db.prepare("DELETE FROM customers WHERE isTest = 1 OR name LIKE '%اختبار%' OR name LIKE '%test%' OR name LIKE '%تجريب%' OR id LIKE 'TEST-%'").run();
    db.prepare("DELETE FROM wifi_vouchers WHERE isTest = 1 OR usedByName LIKE '%اختبار%' OR usedByName LIKE '%test%' OR usedByName LIKE '%تجريب%'").run();
    db.prepare("DELETE FROM audit_logs WHERE isTest = 1 OR description LIKE '%اختبار%' OR description LIKE '%test%' OR description LIKE '%تجريب%'").run();

    // Clean barcode PNGs for test customers
    const barcodesDir = path.join(__dirname, 'public', 'barcodes');
    if (fs.existsSync(barcodesDir)) {
      testCustIds.forEach(id => {
        const p = path.join(barcodesDir, `${id}.png`);
        if (fs.existsSync(p)) {
          try { fs.unlinkSync(p); } catch (e) {}
        }
      });
    }

    // Clean any orphaned temp receipt files
    const tempFiles = ['temp_receipt.html', 'temp_checkin_receipt.html', 'temp_guest_wifi_receipt.html'];
    tempFiles.forEach(f => {
      const p = path.join(__dirname, f);
      if (fs.existsSync(p)) {
        try { fs.unlinkSync(p); } catch (e) {}
      }
    });

    logAudit({
      category: 'ADMIN',
      action: 'TEST_DATA_CLEANED',
      operator,
      description: `تم تنظيف وحذف جميع السجلات التجريبية (${counts.totalTestRecords} سجل) بأمان تام دون المساس بالبيانات الإنتاجية.`,
      metadata: counts,
      isTest: false
    });

    syncCustomersJson();
    return counts;
  },

  createInstantBackup() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDbPath = path.join(BACKUP_DIR, `mixpoint_backup_${stamp}.db`);
    const backupCustPath = path.join(BACKUP_DIR, `customers_backup_${stamp}.json`);
    const backupWifiPath = path.join(BACKUP_DIR, `wifi_backup_${stamp}.json`);

    try {
      // Flush WAL to disk
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      fs.copyFileSync(DB_PATH, backupDbPath);
      if (fs.existsSync(CUSTOMERS_JSON_PATH)) fs.copyFileSync(CUSTOMERS_JSON_PATH, backupCustPath);
      if (fs.existsSync(WIFI_JSON_PATH)) fs.copyFileSync(WIFI_JSON_PATH, backupWifiPath);

      logAudit({
        category: 'ADMIN',
        action: 'BACKUP_CREATED',
        operator: 'local-system',
        description: `تم إنشاء نسخة احتياطية فورية كاملة لقاعدة البيانات والملفات: ${stamp}`
      });

      return {
        success: true,
        stamp,
        backupDbPath,
        backupCustPath,
        backupWifiPath
      };
    } catch (err) {
      logError('DATABASE', 'ERROR', 'BACKUP_FAILED', err.message);
      throw err;
    }
  },

  // --- Dynamic Progressive Hourly Pricing Engine Persistence ---
  getActivePricingVersion() {
    let row = db.prepare(`
      SELECT v.*, s.name as scheduleName, s.description as scheduleDescription, s.scope
      FROM pricing_versions v
      JOIN pricing_schedules s ON v.scheduleId = s.id
      WHERE v.status = 'active'
      ORDER BY v.effectiveFrom DESC
      LIMIT 1
    `).get();

    if (!row) {
      bootstrapDefaultPricingSchedule();
      row = db.prepare(`
        SELECT v.*, s.name as scheduleName, s.description as scheduleDescription, s.scope
        FROM pricing_versions v
        JOIN pricing_schedules s ON v.scheduleId = s.id
        WHERE v.status = 'active'
        ORDER BY v.effectiveFrom DESC
        LIMIT 1
      `).get();
    }

    if (!row) {
      return {
        id: 'pv_standard_v1',
        scheduleId: 'sched_standard',
        versionNumber: 1,
        scheduleName: 'الجدول القياسي',
        name: 'التسعير الموحد',
        tiers: [{ hour: 1, price: 25, isFree: false }],
        postFinalTierMode: 'repeat_last',
        postFinalTierRate: 25,
        partialHourPolicy: 'prorated',
        minChargePolicy: 'first_hour',
        minChargeAmount: 25,
        status: 'active'
      };
    }

    let tiers = [];
    try { tiers = JSON.parse(row.tiersJson || '[]'); } catch { tiers = [{ hour: 1, price: 25, isFree: false }]; }
    return {
      ...row,
      tiers: pricingEngine.normalizePricingTiers(tiers)
    };
  },

  getPricingVersionById(id) {
    if (!id) return null;
    const row = db.prepare(`
      SELECT v.*, s.name as scheduleName, s.description as scheduleDescription, s.scope
      FROM pricing_versions v
      JOIN pricing_schedules s ON v.scheduleId = s.id
      WHERE v.id = ?
    `).get(id);

    if (!row) return null;
    let tiers = [];
    try { tiers = JSON.parse(row.tiersJson || '[]'); } catch { tiers = []; }
    return {
      ...row,
      tiers: pricingEngine.normalizePricingTiers(tiers)
    };
  },

  getAllPricingSchedules() {
    const schedules = db.prepare("SELECT * FROM pricing_schedules ORDER BY createdAt DESC").all();
    return schedules.map(s => {
      let currentVersion = null;
      if (s.currentVersionId) {
        currentVersion = this.getPricingVersionById(s.currentVersionId);
      }
      const versionsCount = db.prepare("SELECT COUNT(*) as count FROM pricing_versions WHERE scheduleId = ?").get(s.id).count;
      const pendingActivation = db.prepare("SELECT * FROM pricing_activations WHERE scheduleId = ? AND status = 'pending' ORDER BY scheduledFor ASC LIMIT 1").get(s.id);
      return {
        ...s,
        currentVersion,
        versionsCount,
        pendingActivation
      };
    });
  },

  getPricingScheduleById(id) {
    const schedule = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(id);
    if (!schedule) return null;
    const versions = db.prepare("SELECT * FROM pricing_versions WHERE scheduleId = ? ORDER BY versionNumber DESC").all(id).map(v => {
      let tiers = [];
      try { tiers = JSON.parse(v.tiersJson || '[]'); } catch { tiers = []; }
      return {
        ...v,
        tiers: pricingEngine.normalizePricingTiers(tiers)
      };
    });
    const currentVersion = schedule.currentVersionId ? versions.find(v => v.id === schedule.currentVersionId) : (versions[0] || null);
    const pendingActivation = db.prepare("SELECT * FROM pricing_activations WHERE scheduleId = ? AND status = 'pending' ORDER BY scheduledFor ASC LIMIT 1").get(schedule.id);
    return {
      ...schedule,
      versions,
      currentVersion,
      pendingActivation
    };
  },

  createPricingSchedule(data, operator = 'system') {
    const nowIso = new Date().toISOString();
    const schedId = 'sched_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    const verId = 'pv_' + schedId + '_v1';

    const name = String(data.name || '').trim();
    if (!name) throw new Error('اسم جدول التسعير مطلوب');

    const tiers = pricingEngine.normalizePricingTiers(data.tiers);
    if (!tiers || tiers.length === 0) throw new Error('يجب تحديد شريحة تسعير واحدة على الأقل');

    const description = data.description ? String(data.description).trim() : '';
    const postFinalTierMode = ['repeat_last', 'fixed_rate'].includes(data.postFinalTierMode) ? data.postFinalTierMode : 'repeat_last';
    const postFinalTierRate = Number(data.postFinalTierRate) >= 0 ? Number(data.postFinalTierRate) : 25;
    const partialHourPolicy = ['prorated', 'full_hour'].includes(data.partialHourPolicy) ? data.partialHourPolicy : 'prorated';
    const minChargePolicy = ['first_hour', 'none', 'fixed_minimum'].includes(data.minChargePolicy) ? data.minChargePolicy : 'none';
    const minChargeAmount = Number(data.minChargeAmount) || 0;
    const isTest = data.isTest ? 1 : 0;
    const tiersJson = JSON.stringify(tiers);

    db.prepare(`
      INSERT INTO pricing_schedules (id, name, description, status, currentVersionId, scope, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, 'draft', ?, 'all', ?, ?, ?)
    `).run(schedId, name, description, verId, nowIso, nowIso, isTest);

    db.prepare(`
      INSERT INTO pricing_versions (id, scheduleId, versionNumber, name, tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, status, createdBy, createdAt, updatedAt, isTest)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
    `).run(verId, schedId, `${name} (v1)`, tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, operator, nowIso, nowIso, isTest);

    const insertTier = db.prepare(`
      INSERT INTO pricing_tiers (id, versionId, hourNumber, price, isFree, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    tiers.forEach(t => {
      insertTier.run(`pt_${verId}_${t.hour}`, verId, t.hour, t.price, t.isFree ? 1 : 0, nowIso);
    });

    logAudit({
      category: 'PRICING',
      action: 'SCHEDULE_CREATED',
      operator,
      entityType: 'pricing_schedule',
      entityId: schedId,
      description: `تم إنشاء جدول تسعير جديد: "${name}" (${tiers.length} شرائح ساعية)`,
      metadata: { scheduleId: schedId, versionId: verId, tiersCount: tiers.length },
      isTest: !!isTest
    });

    return this.getPricingScheduleById(schedId);
  },

  createPricingVersion(scheduleId, data, operator = 'system') {
    const sched = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(scheduleId);
    if (!sched) throw new Error(`جدول التسعير ${scheduleId} غير موجود`);

    const nowIso = new Date().toISOString();
    const maxVerRow = db.prepare("SELECT MAX(versionNumber) as maxV FROM pricing_versions WHERE scheduleId = ?").get(scheduleId);
    const nextVer = (maxVerRow && maxVerRow.maxV ? maxVerRow.maxV : 1) + 1;
    const verId = `pv_${scheduleId}_v${nextVer}`;

    const tiers = pricingEngine.normalizePricingTiers(data.tiers);
    if (!tiers || tiers.length === 0) throw new Error('يجب تحديد شريحة تسعير واحدة على الأقل');

    const versionName = data.name ? String(data.name).trim() : `${sched.name} (v${nextVer})`;
    const postFinalTierMode = ['repeat_last', 'fixed_rate'].includes(data.postFinalTierMode) ? data.postFinalTierMode : 'repeat_last';
    const postFinalTierRate = Number(data.postFinalTierRate) >= 0 ? Number(data.postFinalTierRate) : 25;
    const partialHourPolicy = ['prorated', 'full_hour'].includes(data.partialHourPolicy) ? data.partialHourPolicy : 'prorated';
    const minChargePolicy = ['first_hour', 'none', 'fixed_minimum'].includes(data.minChargePolicy) ? data.minChargePolicy : 'none';
    const minChargeAmount = Number(data.minChargeAmount) || 0;
    const isTest = sched.isTest ? 1 : 0;
    const tiersJson = JSON.stringify(tiers);

    db.prepare(`
      INSERT INTO pricing_versions (id, scheduleId, versionNumber, name, tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, status, createdBy, createdAt, updatedAt, isTest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
    `).run(verId, scheduleId, nextVer, versionName, tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, operator, nowIso, nowIso, isTest);

    const insertTier = db.prepare(`
      INSERT INTO pricing_tiers (id, versionId, hourNumber, price, isFree, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    tiers.forEach(t => {
      insertTier.run(`pt_${verId}_${t.hour}`, verId, t.hour, t.price, t.isFree ? 1 : 0, nowIso);
    });

    logAudit({
      category: 'PRICING',
      action: 'VERSION_CREATED',
      operator,
      entityType: 'pricing_version',
      entityId: verId,
      description: `تم إنشاء إصدار تسعير جديد ${versionName} لجدول: ${sched.name}`,
      metadata: { scheduleId, versionId: verId, versionNumber: nextVer, tiersCount: tiers.length },
      isTest: !!isTest
    });

    return this.getPricingVersionById(verId);
  },

  updatePricingSchedule(scheduleId, data, operator = 'system') {
    const sched = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(scheduleId);
    if (!sched) throw new Error(`جدول التسعير ${scheduleId} غير موجود`);

    const nowIso = new Date().toISOString();
    const name = data.name !== undefined ? String(data.name).trim() : sched.name;
    const description = data.description !== undefined ? String(data.description).trim() : sched.description;

    db.prepare(`UPDATE pricing_schedules SET name = ?, description = ?, updatedAt = ? WHERE id = ?`)
      .run(name, description, nowIso, scheduleId);

    // If tiers were provided
    if (data.tiers) {
      const currentVerId = sched.currentVersionId;
      let isUsed = false;
      if (currentVerId) {
        const sessCount = db.prepare("SELECT COUNT(*) as c FROM sessions WHERE pricingVersionId = ?").get(currentVerId).c;
        const invCount = db.prepare("SELECT COUNT(*) as c FROM invoices WHERE pricingVersionId = ?").get(currentVerId).c;
        isUsed = (sessCount > 0 || invCount > 0);
      }

      if (sched.status === 'active' || isUsed) {
        // Must create a new version to guarantee immutability of historical calculations
        const newVer = this.createPricingVersion(scheduleId, {
          name: `${name} (مُحدّث)`,
          tiers: data.tiers,
          postFinalTierMode: data.postFinalTierMode,
          postFinalTierRate: data.postFinalTierRate,
          partialHourPolicy: data.partialHourPolicy,
          minChargePolicy: data.minChargePolicy,
          minChargeAmount: data.minChargeAmount
        }, operator);

        db.prepare(`UPDATE pricing_schedules SET currentVersionId = ?, updatedAt = ? WHERE id = ?`)
          .run(newVer.id, nowIso, scheduleId);
      } else if (currentVerId) {
        // Safe in-place update of unreferenced draft version
        const tiers = pricingEngine.normalizePricingTiers(data.tiers);
        const tiersJson = JSON.stringify(tiers);
        const postFinalTierMode = ['repeat_last', 'fixed_rate'].includes(data.postFinalTierMode) ? data.postFinalTierMode : 'repeat_last';
        const postFinalTierRate = Number(data.postFinalTierRate) >= 0 ? Number(data.postFinalTierRate) : 25;
        const partialHourPolicy = ['prorated', 'full_hour'].includes(data.partialHourPolicy) ? data.partialHourPolicy : 'prorated';
        const minChargePolicy = ['first_hour', 'none', 'fixed_minimum'].includes(data.minChargePolicy) ? data.minChargePolicy : 'none';
        const minChargeAmount = Number(data.minChargeAmount) || 0;

        db.prepare(`
          UPDATE pricing_versions SET
            tiersJson = ?, postFinalTierMode = ?, postFinalTierRate = ?,
            partialHourPolicy = ?, minChargePolicy = ?, minChargeAmount = ?, updatedAt = ?
          WHERE id = ?
        `).run(tiersJson, postFinalTierMode, postFinalTierRate, partialHourPolicy, minChargePolicy, minChargeAmount, nowIso, currentVerId);

        db.prepare("DELETE FROM pricing_tiers WHERE versionId = ?").run(currentVerId);
        const insertTier = db.prepare(`
          INSERT INTO pricing_tiers (id, versionId, hourNumber, price, isFree, createdAt)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        tiers.forEach(t => {
          insertTier.run(`pt_${currentVerId}_${t.hour}`, currentVerId, t.hour, t.price, t.isFree ? 1 : 0, nowIso);
        });
      }
    }

    logAudit({
      category: 'PRICING',
      action: 'SCHEDULE_UPDATED',
      operator,
      entityType: 'pricing_schedule',
      entityId: scheduleId,
      description: `تم تحديث جدول التسعير: "${name}"`,
      metadata: { scheduleId },
      isTest: !!sched.isTest
    });

    return this.getPricingScheduleById(scheduleId);
  },

  deletePricingSchedule(scheduleId, operator = 'system') {
    const sched = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(scheduleId);
    if (!sched) throw new Error('جدول التسعير غير موجود');
    if (sched.status === 'active') {
      throw new Error('لا يمكن حذف جدول التسعير النشط حالياً. يرجى تفعيل جدول آخر أولاً.');
    }

    const usedInSessions = db.prepare(`
      SELECT COUNT(*) as c FROM sessions s
      JOIN pricing_versions v ON s.pricingVersionId = v.id
      WHERE v.scheduleId = ?
    `).get(scheduleId).c;

    const nowIso = new Date().toISOString();

    if (usedInSessions > 0) {
      db.prepare(`UPDATE pricing_schedules SET status = 'archived', updatedAt = ? WHERE id = ?`).run(nowIso, scheduleId);
      db.prepare(`UPDATE pricing_versions SET status = 'archived', updatedAt = ? WHERE scheduleId = ?`).run(nowIso, scheduleId);
      logAudit({
        category: 'PRICING',
        action: 'SCHEDULE_ARCHIVED',
        operator,
        entityType: 'pricing_schedule',
        entityId: scheduleId,
        description: `تم أرشفة جدول التسعير: "${sched.name}" لارتباطه بجلسات وفواتير سابقة`,
        metadata: { scheduleId }
      });
      return { success: true, action: 'archived', message: 'تم أرشفة جدول التسعير بنجاح للحفاظ على سلامة الفواتير السابقة' };
    } else {
      db.prepare("DELETE FROM pricing_activations WHERE scheduleId = ?").run(scheduleId);
      db.prepare(`
        DELETE FROM pricing_tiers WHERE versionId IN (SELECT id FROM pricing_versions WHERE scheduleId = ?)
      `).run(scheduleId);
      db.prepare("DELETE FROM pricing_versions WHERE scheduleId = ?").run(scheduleId);
      db.prepare("DELETE FROM pricing_schedules WHERE id = ?").run(scheduleId);

      logAudit({
        category: 'PRICING',
        action: 'SCHEDULE_DELETED',
        operator,
        entityType: 'pricing_schedule',
        entityId: scheduleId,
        description: `تم حذف مسودة جدول التسعير: "${sched.name}" نهائياً`,
        metadata: { scheduleId }
      });
      return { success: true, action: 'deleted', message: 'تم حذف مسودة جدول التسعير بنجاح' };
    }
  },

  activatePricingVersion(versionId, activeSessionsMode = 'new_only', operator = 'system', notes = '') {
    const version = this.getPricingVersionById(versionId);
    if (!version) throw new Error(`إصدار التسعير ${versionId} غير موجود`);

    const nowIso = new Date().toISOString();

    // 1. Mark existing active versions as superseded
    db.prepare(`
      UPDATE pricing_versions SET status = 'superseded', effectiveTo = ?, updatedAt = ?
      WHERE status = 'active' AND id != ?
    `).run(nowIso, nowIso, versionId);

    // 2. Mark other schedules as draft if they were active
    db.prepare(`
      UPDATE pricing_schedules SET status = 'draft', updatedAt = ?
      WHERE status = 'active' AND id != ?
    `).run(nowIso, version.scheduleId);

    // 3. Mark target version active
    db.prepare(`
      UPDATE pricing_versions SET status = 'active', effectiveFrom = ?, updatedAt = ?
      WHERE id = ?
    `).run(nowIso, nowIso, versionId);

    // 4. Mark target schedule active
    db.prepare(`
      UPDATE pricing_schedules SET status = 'active', currentVersionId = ?, updatedAt = ?
      WHERE id = ?
    `).run(versionId, nowIso, version.scheduleId);

    // 5. Record activation event
    const actId = 'act_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    db.prepare(`
      INSERT INTO pricing_activations (id, scheduleId, versionId, scheduledFor, activatedAt, status, activeSessionsMode, operator, notes, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
    `).run(actId, version.scheduleId, versionId, nowIso, nowIso, activeSessionsMode, operator, notes || 'تفعيل فوري', nowIso, nowIso);

    let repricedCount = 0;
    if (activeSessionsMode === 'reprice_active') {
      repricedCount = this.repriceActiveSessions(versionId, operator);
    }

    logAudit({
      category: 'PRICING',
      action: 'PRICING_ACTIVATED',
      operator,
      entityType: 'pricing_version',
      entityId: versionId,
      description: `تم تفعيل إصدار التسعير: "${version.name}" (${version.scheduleName}) - النمط: ${activeSessionsMode === 'reprice_active' ? 'إعادة تسعير الجلسات النشطة' : 'للجلسات الجديدة فقط'}${repricedCount > 0 ? ` (تم تحديث ${repricedCount} جلسة نشطة)` : ''}`,
      metadata: { versionId, scheduleId: version.scheduleId, activeSessionsMode, repricedCount },
      isTest: !!version.isTest
    });

    return {
      success: true,
      activationId: actId,
      version: this.getPricingVersionById(versionId),
      activeSessionsMode,
      repricedCount
    };
  },

  repriceActiveSessions(versionId, operator = 'system') {
    const version = this.getPricingVersionById(versionId);
    if (!version) throw new Error(`إصدار التسعير ${versionId} غير موجود`);

    const nowIso = new Date().toISOString();
    const activeSessions = db.prepare("SELECT * FROM sessions WHERE status = 'active'").all();
    let count = 0;

    for (const sess of activeSessions) {
      let orders = [];
      try { orders = JSON.parse(sess.ordersJson || '[]'); } catch { orders = []; }

      const costResult = pricingEngine.calculateFullSessionCost(
        sess.checkInTimestamp,
        new Date(),
        version,
        sess.wifiCardsCount || 1,
        orders,
        sess.discount || 0
      );

      const breakdownJson = JSON.stringify(costResult.pricingBreakdown || []);

      db.prepare(`
        UPDATE sessions SET
          pricingVersionId = ?,
          pricingBreakdownJson = ?,
          hourlyRate = ?,
          timeCost = ?,
          subtotal = ?,
          totalCost = ?,
          updatedAt = ?
        WHERE id = ?
      `).run(
        versionId,
        breakdownJson,
        costResult.hourlyRate,
        costResult.timeCost,
        costResult.subtotal,
        costResult.totalCost,
        nowIso,
        sess.id
      );

      // Update customer record hourlyRate
      db.prepare(`UPDATE customers SET hourlyRate = ?, updatedAt = ? WHERE id = ?`)
        .run(costResult.hourlyRate, nowIso, sess.customerId);

      logAudit({
        category: 'PRICING',
        action: 'ACTIVE_SESSION_REPRICED',
        operator,
        entityType: 'session',
        entityId: sess.id,
        sessionId: sess.id,
        description: `إعادة تسعير الجلسة النشطة (${sess.id}) وفق الإصدار: ${version.name} - التكلفة المقدرة: ${costResult.totalCost} EGP`,
        metadata: { sessionId: sess.id, customerId: sess.customerId, versionId, totalCost: costResult.totalCost }
      });

      count++;
    }

    if (count > 0) {
      syncCustomersJson();
    }

    return count;
  },

  schedulePricingActivation(scheduleId, versionId, scheduledFor, activeSessionsMode = 'new_only', operator = 'system', notes = '') {
    const targetDate = new Date(scheduledFor);
    if (isNaN(targetDate.getTime())) {
      throw new Error('تاريخ ووقت الجدولة غير صالح');
    }

    const sched = db.prepare("SELECT * FROM pricing_schedules WHERE id = ?").get(scheduleId);
    if (!sched) throw new Error('جدول التسعير غير موجود');

    const version = db.prepare("SELECT * FROM pricing_versions WHERE id = ?").get(versionId);
    if (!version) throw new Error('إصدار التسعير غير موجود');

    const nowIso = new Date().toISOString();
    const scheduledIso = targetDate.toISOString();
    const actId = 'act_sched_' + Date.now() + '_' + Math.floor(Math.random() * 1000);

    db.prepare(`
      INSERT INTO pricing_activations (id, scheduleId, versionId, scheduledFor, status, activeSessionsMode, operator, notes, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `).run(actId, scheduleId, versionId, scheduledIso, activeSessionsMode, operator, notes || 'تفعيل مجدول مستقبلي', nowIso, nowIso);

    if (version.status === 'draft') {
      db.prepare(`UPDATE pricing_versions SET status = 'scheduled', updatedAt = ? WHERE id = ?`).run(nowIso, versionId);
    }
    if (sched.status === 'draft') {
      db.prepare(`UPDATE pricing_schedules SET status = 'scheduled', updatedAt = ? WHERE id = ?`).run(nowIso, scheduleId);
    }

    logAudit({
      category: 'PRICING',
      action: 'PRICING_SCHEDULED',
      operator,
      entityType: 'pricing_activation',
      entityId: actId,
      description: `تمت جدولة تفعيل جدول "${sched.name}" (${version.name}) في: ${scheduledIso} (النمط: ${activeSessionsMode})`,
      metadata: { activationId: actId, scheduleId, versionId, scheduledFor: scheduledIso, activeSessionsMode },
      isTest: !!sched.isTest
    });

    return {
      success: true,
      activationId: actId,
      scheduledFor: scheduledIso,
      schedule: sched,
      version
    };
  },

  cancelScheduledPricingActivation(activationId, operator = 'system') {
    const act = db.prepare("SELECT * FROM pricing_activations WHERE id = ?").get(activationId);
    if (!act) throw new Error('الجدولة غير موجودة');
    if (act.status !== 'pending') throw new Error('لا يمكن إلغاء جدولة غير معلقة');

    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE pricing_activations SET status = 'cancelled', cancelledAt = ?, updatedAt = ? WHERE id = ?`)
      .run(nowIso, nowIso, activationId);

    const otherPending = db.prepare("SELECT COUNT(*) as c FROM pricing_activations WHERE versionId = ? AND status = 'pending' AND id != ?").get(act.versionId, activationId).c;
    if (otherPending === 0) {
      db.prepare(`UPDATE pricing_versions SET status = 'draft', updatedAt = ? WHERE id = ? AND status = 'scheduled'`).run(nowIso, act.versionId);
      db.prepare(`UPDATE pricing_schedules SET status = 'draft', updatedAt = ? WHERE id = ? AND status = 'scheduled'`).run(nowIso, act.scheduleId);
    }

    logAudit({
      category: 'PRICING',
      action: 'PRICING_SCHEDULE_CANCELLED',
      operator,
      entityType: 'pricing_activation',
      entityId: activationId,
      description: `تم إلغاء تفعيل الجدولة المعلقة (${activationId}) لجدول التسعير`,
      metadata: { activationId, scheduleId: act.scheduleId, versionId: act.versionId }
    });

    return { success: true, message: 'تم إلغاء الجدولة بنجاح' };
  },

  getPricingActivations(options = 50) {
    let limit = 50;
    let statusFilter = null;

    if (typeof options === 'number') {
      limit = options;
    } else if (typeof options === 'string') {
      statusFilter = options;
    } else if (options && typeof options === 'object') {
      if (options.limit) limit = Number(options.limit) || 50;
      if (options.status) statusFilter = options.status;
    }

    let sql = `
      SELECT a.*, s.name as scheduleName, v.name as versionName, v.versionNumber
      FROM pricing_activations a
      JOIN pricing_schedules s ON a.scheduleId = s.id
      JOIN pricing_versions v ON a.versionId = v.id
    `;
    const params = [];

    if (statusFilter) {
      sql += ` WHERE a.status = ?`;
      params.push(statusFilter);
    }

    sql += ` ORDER BY a.scheduledFor DESC LIMIT ?`;
    params.push(limit);

    return db.prepare(sql).all(...params);
  },

  reconcileScheduledPricingActivations(operator = 'reconciliation-engine') {
    const nowIso = new Date().toISOString();
    const dueActivations = db.prepare(`
      SELECT * FROM pricing_activations
      WHERE status = 'pending' AND scheduledFor <= ?
      ORDER BY scheduledFor ASC
    `).all(nowIso);

    const activatedList = [];
    for (const act of dueActivations) {
      try {
        console.log(`[Pricing Engine] ⏰ Auto-reconciling due scheduled activation ${act.id} for version ${act.versionId}...`);
        const result = this.activatePricingVersion(
          act.versionId,
          act.activeSessionsMode,
          operator,
          `تنفيذ آلي للجدولة المستحقة (${act.id})`
        );
        db.prepare(`UPDATE pricing_activations SET status = 'active', activatedAt = ?, updatedAt = ? WHERE id = ?`)
          .run(nowIso, nowIso, act.id);
        activatedList.push(result);
      } catch (err) {
        console.error(`[Pricing Engine Error] Failed to reconcile activation ${act.id}:`, err);
        logError('PRICING', 'ERROR', 'SCHEDULE_RECONCILE_FAILED', `فشل التفعيل التلقائي للجدولة ${act.id}: ${err.message}`, { activationId: act.id, error: err.message });
      }
    }

    return activatedList;
  },

  getSessionPricingDetails(sessionId) {
    const sess = db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
    if (!sess) return null;
    let breakdown = [];
    try { breakdown = JSON.parse(sess.pricingBreakdownJson || '[]'); } catch { breakdown = []; }
    const version = sess.pricingVersionId ? this.getPricingVersionById(sess.pricingVersionId) : null;
    return {
      session: sess,
      version,
      breakdown
    };
  },

  // --- Idempotency Management ---
  getIdempotencyRecord(key) {
    if (!key) return null;
    try {
      return db.prepare("SELECT * FROM idempotency_keys WHERE key = ?").get(String(key).trim());
    } catch {
      return null;
    }
  },

  saveIdempotencyRecord(key, route, statusCode, responseJson) {
    if (!key) return;
    try {
      const nowIso = new Date().toISOString();
      const payload = typeof responseJson === 'string' ? responseJson : JSON.stringify(responseJson);
      db.prepare(`
        INSERT OR REPLACE INTO idempotency_keys (key, route, statusCode, responseJson, createdAt)
        VALUES (?, ?, ?, ?, ?)
      `).run(String(key).trim(), String(route), Number(statusCode) || 200, payload, nowIso);
    } catch (err) {
      console.warn('[Idempotency] Could not save idempotency record:', err.message);
    }
  }
};
