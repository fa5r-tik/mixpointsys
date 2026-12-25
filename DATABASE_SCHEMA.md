# 🗄️ Database Schema & Data Dictionary: MIX POINT POS

> **Database Engine:** SQLite 3 (using Node.js native `node:sqlite` `DatabaseSync`)  
> **Production File:** `data/mixpoint.db`  
> **Journal Mode:** WAL (Write-Ahead Logging)  
> **Foreign Keys:** Active (`PRAGMA foreign_keys = ON;`)  
> **Synchronous Mode:** `NORMAL`  
> **Last Updated:** November 2026  

---

## 📋 Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    CUSTOMERS ||--o{ CUSTOMER_SESSIONS : attends
    CUSTOMERS ||--o{ INVOICES : billed_to
    CUSTOMERS ||--o{ AUDIT_LOGS : tracked_in
    CUSTOMER_SESSIONS ||--o{ ORDERS : contains
    INVOICES ||--o{ INVOICE_PAYMENTS : paid_by
    INVOICES ||--o{ FINANCIAL_LEDGER : records
    TREASURY_MOVEMENTS ||--o{ FINANCIAL_LEDGER : journals
    EXPENSES ||--o{ FINANCIAL_LEDGER : journals
    DAILY_CLOSINGS ||--o{ FINANCIAL_LEDGER : reconciles
```

---

## 📑 Complete Table Specifications

### 1. `customers`
Stores member registration profiles, subscription plans, contact details, and prepaid balances.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique customer ID (e.g. `CUST-0001`) |
| `name` | TEXT | NOT NULL | Full name of the customer |
| `phone` | TEXT | | Phone number (used for WhatsApp notifications) |
| `email` | TEXT | | Optional email address |
| `status` | TEXT | DEFAULT 'outside' | Current status: `'inside'`, `'outside'`, `'archived'` |
| `plan` | TEXT | DEFAULT 'standard' | Membership plan code |
| `hourlyRate` | REAL | | Custom base hourly rate in EGP (if overridden) |
| `balance` | REAL | DEFAULT 0.0 | Prepaid customer wallet balance in EGP (strictly $\ge 0$) |
| `loyaltyPoints` | INTEGER | DEFAULT 0 | Loyalty point accumulation balance |
| `pendingDiscount` | REAL | DEFAULT 0.0 | Pre-authorized discount amount for next checkout |
| `pendingDiscountReason` | TEXT | | Reason for pre-authorized discount |
| `isTest` | INTEGER | DEFAULT 0 | `1` if customer was created by test suites, `0` for production |
| `createdAt` | TEXT | DEFAULT datetime('now') | Registration timestamp |
| `updatedAt` | TEXT | DEFAULT datetime('now') | Last modification timestamp |

---

### 2. `customer_sessions`
Tracks in-house attendance, arrival and departure timestamps, billed duration, and session cost.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique session ID (e.g. `SES-20261109-XXXX`) |
| `customerId` | TEXT | NOT NULL, REFERENCES customers(id) | Associated member ID |
| `checkIn` | TEXT | NOT NULL | ISO timestamp of check-in |
| `checkOut` | TEXT | | ISO timestamp of check-out |
| `durationMinutes` | INTEGER | DEFAULT 0 | Total billable duration in minutes |
| `hourlyRate` | REAL | NOT NULL | Effective hourly rate charged for session |
| `timeCost` | REAL | DEFAULT 0.0 | Calculated time fee before discounts |
| `ordersCost` | REAL | DEFAULT 0.0 | Consumable F&B orders total |
| `wifiCost` | REAL | DEFAULT 0.0 | Additional Wi-Fi vouchers fee |
| `discountAmount`| REAL | DEFAULT 0.0 | Total discount applied at check-out |
| `totalAmount` | REAL | DEFAULT 0.0 | Final net payable amount |
| `status` | TEXT | DEFAULT 'active' | Session state: `'active'`, `'completed'`, `'cancelled'` |
| `room` | TEXT | DEFAULT 'shared' | Space room tier: `'shared'`, `'quiet'`, `'meeting'` |
| `notes` | TEXT | | Receptionist notes |

---

### 3. `invoices`
Formal financial invoices issued for sessions, guest services, or standalone sales.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique invoice ID (e.g. `INV-20261109-XXXX`) |
| `invoiceNumber` | TEXT | UNIQUE | Sequential invoice number for reporting |
| `customerId` | TEXT | REFERENCES customers(id) | Billed customer ID |
| `customerName` | TEXT | | Cached customer name at billing time |
| `customerPhone`| TEXT | | Cached customer phone number |
| `subtotal` | REAL | NOT NULL | Gross total before discounts in EGP |
| `discountAmount`| REAL | DEFAULT 0.0 | Applied discount in EGP |
| `taxAmount` | REAL | DEFAULT 0.0 | Tax amount in EGP (default 0.0) |
| `totalAmount` | REAL | NOT NULL | Final net billed amount in EGP |
| `paidAmount` | REAL | DEFAULT 0.0 | Total cumulative payments collected |
| `paymentStatus` | TEXT | DEFAULT 'unpaid' | Status: `'paid'`, `'partial'`, `'unpaid'`, `'void'` |
| `paymentMethod` | TEXT | | Initial or primary payment method |
| `bdate` | TEXT | NOT NULL | Business date string (`YYYY-MM-DD`) |
| `notes` | TEXT | | Invoicing notes or cancellation reasons |
| `isTest` | INTEGER | DEFAULT 0 | Test data marker |
| `createdAt` | TEXT | DEFAULT datetime('now') | Invoice creation timestamp |

---

### 4. `invoice_payments`
Atomic transaction records for each monetary collection against an invoice.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique payment ID (e.g. `PAY-20261109-XXXX`) |
| `invoiceId` | TEXT | NOT NULL, REFERENCES invoices(id) | Associated invoice |
| `amount` | REAL | NOT NULL | Amount collected in EGP |
| `paymentMethod` | TEXT | NOT NULL | Method: `'Cash'`, `'InstaPay'`, `'Bank Transfer'`, `'Card'`, `'Wallet'`, `'Customer Balance'` |
| `referenceNumber`| TEXT | | Transaction ref / transfer reference / slip number |
| `receivedBy` | TEXT | | Cashier / Operator identifier |
| `paymentDate` | TEXT | DEFAULT datetime('now') | Payment timestamp |
| `bdate` | TEXT | NOT NULL | Business date string (`YYYY-MM-DD`) |
| `notes` | TEXT | | Payment notes |

---

### 5. `financial_ledger`
Unified, append-only financial journal capturing all economic movements.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique ledger entry ID (e.g. `LEDG-XXXX`) |
| `bdate` | TEXT | NOT NULL | Business date (`YYYY-MM-DD`) |
| `entryType` | TEXT | NOT NULL | Category: `'INVOICE_PAYMENT'`, `'CUSTOMER_BALANCE_ADJUSTMENT'`, `'EXPENSE'`, `'TREASURY_DEPOSIT'`, `'TREASURY_WITHDRAWAL'`, `'INVOICE_VOID_REVERSAL'` |
| `transactionType`| TEXT| NOT NULL | Operational type: `'PAYMENT'`, `'EXPENSE'`, `'DEPOSIT'`, `'WITHDRAWAL'`, `'ADJUSTMENT'` |
| `direction` | TEXT | NOT NULL | Flow: `'IN'`, `'OUT'`, `'NEUTRAL'` |
| `amount` | REAL | NOT NULL | Absolute monetary amount in EGP |
| `paymentMethod` | TEXT | | Payment channel (`Cash`, `InstaPay`, `Bank Transfer`, etc.) |
| `balanceAfter` | REAL | | Calculated running balance of the channel/ledger |
| `referenceId` | TEXT | | Foreign reference (Invoice ID, Expense ID, Customer ID) |
| `description` | TEXT | | Detailed narrative description |
| `createdAt` | TEXT | DEFAULT datetime('now') | Entry creation timestamp |

---

### 6. `expenses`
Operational disbursements and overhead expenditures.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique expense ID (`EXP-XXXX`) |
| `amount` | REAL | NOT NULL | Expense amount in EGP |
| `category` | TEXT | NOT NULL | Category: `'Buffet'`, `'Supplies'`, `'Maintenance'`, `'Utilities'`, `'Salaries'`, `'Other'` |
| `paymentMethod` | TEXT | DEFAULT 'Cash' | Channel drawn from (`Cash`, `InstaPay`, `Bank`) |
| `description` | TEXT | NOT NULL | Description / Item purchased |
| `paidTo` | TEXT | | Payee / Vendor name |
| `approvedBy` | TEXT | | Approving supervisor |
| `bdate` | TEXT | NOT NULL | Business date (`YYYY-MM-DD`) |
| `createdAt` | TEXT | DEFAULT datetime('now') | Timestamp |

---

### 7. `treasury_movements`
Manual cash drawer adjustments, opening balances, owner deposits, and bank transfers.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique movement ID (`TM-XXXX`) |
| `type` | TEXT | NOT NULL | Type: `'DEPOSIT'`, `'WITHDRAWAL'`, `'OPENING_BALANCE'`, `'TRANSFER'` |
| `amount` | REAL | NOT NULL | Amount in EGP |
| `channel` | TEXT | DEFAULT 'Cash' | Account affected (`Cash`, `InstaPay`, `Bank`) |
| `reason` | TEXT | NOT NULL | Purpose / Reason description |
| `performedBy`| TEXT | | Cashier or manager username |
| `bdate` | TEXT | NOT NULL | Business date (`YYYY-MM-DD`) |
| `createdAt` | TEXT | DEFAULT datetime('now') | Timestamp |

---

### 8. `daily_closings`
End-of-day treasury reconciliation snapshots and discrepancy logs.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PRIMARY KEY | Unique closing ID (`DC-YYYYMMDD-XXXX`) |
| `bdate` | TEXT | NOT NULL, UNIQUE | Business date closed |
| `openingCash` | REAL | NOT NULL | Opening cash drawer balance |
| `cashCollected`| REAL | NOT NULL | Total cash collected from invoices |
| `cashDeposits`| REAL | NOT NULL | Total manual cash deposits |
| `cashWithdrawals`| REAL | NOT NULL | Total manual cash withdrawals |
| `cashExpenses`| REAL | NOT NULL | Total cash expenses paid |
| `cashRefunds` | REAL | NOT NULL | Total cash refunds issued |
| `expectedCash`| REAL | NOT NULL | Calculated expected drawer balance |
| `actualCash` | REAL | NOT NULL | Actual physical cash counted by cashier |
| `cashDifference`| REAL | NOT NULL | Surplus (+) or Deficit (-) in EGP |
| `instapayTotal`| REAL | NOT NULL | Total InstaPay receipts |
| `bankTotal` | REAL | NOT NULL | Total Bank Wire receipts |
| `cardTotal` | REAL | NOT NULL | Total Card payments |
| `walletsTotal`| REAL | NOT NULL | Total Digital Wallet receipts |
| `totalTreasury`| REAL | NOT NULL | Total treasury liquidity at close |
| `closedBy` | TEXT | NOT NULL | Cashier or supervisor username |
| `closedAt` | TEXT | DEFAULT datetime('now') | Closure timestamp |
| `notes` | TEXT | | Discrepancy explanation or closing notes |

---

### 9. `idempotency_keys`
Caches HTTP request results to guarantee exactly-once processing for financial mutations.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `key` | TEXT | PRIMARY KEY | Client-supplied idempotency key |
| `route` | TEXT | NOT NULL | Express API route |
| `statusCode` | INTEGER| NOT NULL | Cached HTTP status code (e.g. `200`, `201`) |
| `responseJson`| TEXT | NOT NULL | Serialized JSON response body |
| `createdAt` | TEXT | DEFAULT datetime('now') | Key registration timestamp |

---

### 10. `schema_migrations`
Tracks automated database schema updates and structural versioning.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `version` | INTEGER| PRIMARY KEY | Sequential migration number |
| `name` | TEXT | NOT NULL | Migration name |
| `appliedAt` | TEXT | DEFAULT datetime('now') | Timestamp when applied |

---

## ⚡ Performance Indexes

Composite and single-column indexes optimized for sub-millisecond queries:
- `idx_ledger_bdate` ON `financial_ledger(bdate)`
- `idx_ledger_active_comp` ON `financial_ledger(bdate, direction, paymentMethod)`
- `idx_inv_payments_comp` ON `invoice_payments(bdate, paymentMethod)`
- `idx_expenses_comp` ON `expenses(bdate, paymentMethod)`
- `idx_invoices_status` ON `invoices(paymentStatus, bdate)`
- `idx_sessions_status` ON `customer_sessions(status, customerId)`

