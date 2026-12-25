# 📜 Changelog: MIX POINT POS & Financial Management System

All notable changes to the MIX POINT POS platform are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [3.0.0] - 2026-11-09

### 🎯 Major Architectural Refactoring, Financial Integrity Audit & UI/UX Modernization

#### 🛡️ Database & Financial Integrity
- **Re-entrant SQLite Transactions:**
  - Implemented `dbEngine.executeTransaction(fn)` using SQLite `SAVEPOINT`s (`sp_1`, `sp_2`, etc.) to support safe nested transactional blocks.
  - Replaced raw `BEGIN TRANSACTION` / `COMMIT` statements in `db.js` and `server.js` with structured, re-entrant transaction wrappers.
- **Deferred External Side-Effects (`afterCommitQueue`):**
  - External file operations (`syncCustomersJson()`, `syncWifiCodesJson()`) and SSE events are queued and executed strictly after the outermost transaction commits.
  - Prevents external state desynchronization if a transaction is aborted or rolled back.
- **API Idempotency Protection:**
  - Created `idempotency_keys` table in SQLite schema.
  - Implemented Express `idempotencyMiddleware` intercepting `Idempotency-Key` / `x-idempotency-key` on financial mutation routes (`/api/checkout`, `/api/invoices/:id/pay`, `/api/treasury/movement`, `/api/finance/daily-closing`, `/api/customers/:id/balance`).
- **Customer Balance Safety:**
  - Enforced non-negative balance constraint: customer balance updates are clamped to $\ge 0$ (`Math.max(0, balance)`).
  - Traceable customer balance adjustments: every modification creates a `CUSTOMER_BALANCE_ADJUSTED` audit log and writes a `CUSTOMER_BALANCE_ADJUSTMENT` journal entry into `financial_ledger`.
- **Composite Performance Indexes:**
  - Added indexes: `idx_ledger_bdate`, `idx_ledger_active_comp`, `idx_inv_payments_comp`, and `idx_expenses_comp` to optimize sub-millisecond aggregation queries.

#### 🏦 Treasury & Payment Reconciliation
- **Treasury Transaction Cancellation & Reversals (إلغاء المعاملات والعكس المالي):**
  - Added "Cancel Transaction" capability for Cash In (`CASH_IN`) and Cash Out (`CASH_OUT`) movements.
  - Implemented atomic reversal mechanism: records an auditable `CASH_IN_REVERSAL` or `CASH_OUT_REVERSAL` in `cash_drawer_ops` and `REVERSAL` in `financial_ledger`.
  - Zero deletion policy: historical transactions are preserved with `status = 'cancelled'`, `cancelledAt`, `cancelledBy`, and `cancelReason`.
  - Duplicate cancellation prevention: enforces exactly-once cancellation per transaction.
  - Daily closing guard: blocks cancellation of transactions on closed business days unless reopened by an authorized supervisor.
  - UI visual distinction: cancelled rows render with strikethrough styling and `🚫 ملغاة` badge; dedicated confirmation modal with reason validation.
- **Dual Reconciliation Model:**
  - Strict separation of **Physical Cash Drawer** (Opening + Cash In - Cash Out) from **Digital Accounts** (InstaPay, Bank Wire Transfers, Credit/Debit Cards, Digital Wallets).
  - Dynamic **Total Treasury Funds** calculation combining physical register liquidity with all verified digital accounts.
- **End-of-Day Financial Closing Module:**
  - Automated comparison between calculated expected cash and actual physical cash counted.
  - Variance detection (surplus/deficit) with full digital payment channel verification.
  - Snapshot persistence in `daily_closings` and thermal receipt audit generation.

#### 🎨 Modernized Dark-First UI/UX Design System
- **Neon Cyan Visual Theme:**
  - Updated palette to Deep Charcoal (`#070b14`, `#0d1322`, `#121a2d`) with **`#00DBFF` Neon Cyan** accents.
  - Added ambient glows and high-contrast styling for cards, buttons, and summary banners.
- **Arabic Typography:**
  - Standardized font family using `Cairo` and `Tajawal` with native RTL layout support.
  - Tabular monospace numbers for exact currency alignment (`EGP`).
- **Tabbed Financial Command Center:**
  - Cleaned up cluttered views by grouping metrics into tabbed sub-views: Overview, General Ledger, Invoices, Cash Drawer, and Daily Closing.

#### 🧪 Testing & Safety Tooling
- **Isolated Sandbox Harness (`scripts/setup-test-db.js`):**
  - Enables running comprehensive test suites against cloned temporary databases without mutating `data/mixpoint.db`.
- **Pre-Change Production Backup:**
  - Created timestamped, immutable backup using SQLite `VACUUM INTO` (`backups/pre-change-2026-11-09T20-20-41-977Z/mixpoint.db`).
  - Verified 100% row-for-row integrity across all 16 production tables.
- **Automated Test Suites:**
  - Passed all 252+ test cases across 6 automated test suites with 0 regressions.

---

## [2.1.0] - 2026-10-28
- Centralized pricing engine implementation in `pricing-engine.js`.
- 20-minute billing intervals and progressive pricing tiers.
- Unmanaged Win32 USB barcode scanner hook (`WH_KEYBOARD_LL`).

---

## [2.0.0] - 2026-10-27
- Migration from flat JSON files to SQLite 3 WAL database (`data/mixpoint.db`).
- WhatsApp microservice integration on port 4000.
- Thermal printing subsystem using Windows GDI.

---

## [1.0.0] - 2026-09-05
- Initial reception POS prototype with basic check-in/check-out and local JSON persistence.

