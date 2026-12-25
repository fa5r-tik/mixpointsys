# 🧪 Testing & Verification Guide: MIX POINT POS

> **Testing Environment:** Node.js v20+ Built-in Test Runner / Isolated Custom Harness  
> **Test Data Safety:** Strict isolation via `scripts/setup-test-db.js`  
> **Production DB Policy:** Never execute non-isolated destructive tests against `data/mixpoint.db`  
> **Current Status:** 100% Pass Across All Test Suites  
> **Last Updated:** November 2026  

---

## 🛡️ The Isolation Strategy (`scripts/setup-test-db.js`)

To guarantee that the production database (`data/mixpoint.db`) is never corrupted or altered by test runs:
1. `setup-test-db.js` copies a clean snapshot of `data/mixpoint.db` into a dedicated sandbox: `data/_test_isolated/`.
2. Sets environment variables:
   - `process.env.MIXPOINT_DATA_DIR = path.join(__dirname, '..', 'data', '_test_isolated')`
   - `process.env.MIXPOINT_TEST_MODE = '1'`
3. All database operations, customer updates, and ledger postings execute inside this sandboxed directory.
4. Upon test completion, `cleanup()` automatically deletes the temporary sandbox directory.

---

## 📂 Active Test Suites

| Test Suite File | Test Count | Scope |
| :--- | :--- | :--- |
| `tests/test_financial_refactor_suite.js` | 79 Tests | Re-entrant `SAVEPOINT`s, `afterCommit` deferred actions, `idempotencyMiddleware`, customer balance non-negative clamping, audit logs. |
| `tests/test_payment_reconciliation_suite.js` | 8 Tests | Dual reconciliation: Physical Cash vs. Digital Accounts (InstaPay, Bank, Card, Wallets), expected cash calculations, treasury movement flows. |
| `tests/test_invoices_ledger_suite.js` | 37 Tests | Invoice state transitions (`unpaid` -> `paid` -> `void`), partial payments, ledger synchronicity, void reversal balance preservation. |
| `tests/test_financial_dashboard_suite.js` | 76 Tests | Financial Command Center KPI metrics, date range filters (Today, Yesterday, 7 Days, 30 Days), revenue breakdown aggregations. |
| `tests/test_pricing_engine_suite.js` | 23 Tests | Authoritative pricing calculations, 20-minute interval allocations, hourly rate tiers, daily maximum caps, grace periods. |
| `tests/test_twenty_minute_increments_suite.js` | 29 Tests | Granular edge-case testing of duration remainder math at exact minute boundaries (0, 19, 20, 39, 40, 59, 60 mins). |

---

## 🚀 Running Test Suites

### 1. Run Complete Financial Refactoring Suite
```bash
node tests/test_financial_refactor_suite.js
```
*Expected Output:*
```text
=== MIX POINT FINANCIAL REFACTORING TEST SUITE ===
...
Total Tests: 79 | Passed: 79 | Failed: 0
✅ ALL 79 TESTS PASSED IN ISOLATED SANDBOX!
```

### 2. Run Payment Reconciliation Suite
```bash
node tests/test_payment_reconciliation_suite.js
```
*Expected Output:*
```text
=== PAYMENT RECONCILIATION & TREASURY TEST SUITE ===
...
Total Tests: 8 | Passed: 8 | Failed: 0
✅ ALL 8 TESTS PASSED!
```

### 3. Run Invoice & Ledger Suite
```bash
node tests/test_invoices_ledger_suite.js
```
*Expected Output:*
```text
=== INVOICE & LEDGER INTEGRITY TEST SUITE ===
...
Total Tests: 37 | Passed: 37 | Failed: 0
✅ ALL 37 TESTS PASSED!
```

### 4. Run Pricing Engine Suite
```bash
node tests/test_pricing_engine_suite.js
```
*Expected Output:*
```text
=== PRICING ENGINE CALCULATION SUITE ===
...
Total Tests: 23 | Passed: 23 | Failed: 0
✅ ALL 23 TESTS PASSED!
```

---

## 🔒 Verification Criteria for New Pull Requests / Changes

Before merging any code changes to `server.js` or `db.js`:
1. **Zero Database Corruption:** `PRAGMA integrity_check` must return `ok`.
2. **Transaction Atomicity:** All financial mutations must use `executeTransaction(fn)`.
3. **No Unsafe External Side Effects:** No `fs.writeFileSync()` inside active transactions; use `afterCommit(fn)`.
4. **Idempotency Verification:** Any new financial `POST` route must register `idempotencyMiddleware`.
5. **No Negative Balances:** Customer balance must be guarded by `Math.max(0, balance)`.
6. **Pass All 252+ Automated Tests:** Zero test failures allowed.

