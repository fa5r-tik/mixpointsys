# MIX POINT POS — Financial Database Schema & Architecture

> **Document ID:** `03_DATABASE_SCHEMA`  
> **Classification:** Technical Reference / Database Architecture  
> **Target Audience:** Database Engineers, Backend Developers, Financial Auditors  
> **Status:** Fully Audited & Grounded in Live Schema  
> **Database Engine:** `node:sqlite` (`DatabaseSync`), SQLite 3.x with WAL Mode (`PRAGMA journal_mode = WAL;`) and Foreign Key enforcement (`PRAGMA foreign_keys = ON;`)  
> **Database File:** `data/mixpoint.db` (Primary Production Store)

---

## 1. Overview & Data Layer Philosophy

The MIX POINT POS financial storage architecture is powered by SQLite via Node's native synchronous binding (`node:sqlite`). All operations run within the main process with zero network IPC overhead.

### Architectural Principles:
1. **Append-Only Immutability:** Core financial records in `financial_ledger`, `invoice_payments`, and `cash_drawer_ops` are never destructively updated. Corrections are enacted via compensatory entries (`status = 'voided'`, `status = 'cancelled'`) or offsetting entries (`direction = 'DEBIT'`).
2. **Hybrid Application-Level Referential Integrity:** While `PRAGMA foreign_keys = ON;` is declared ([db.js#L25](file:///e:/proj/mix%20point/db.js#L25)), only `customerId -> customers(id)` has explicit SQL foreign key constraints in table definitions. Inter-financial references (`invoice_payments.invoiceId -> invoices.id`, `expenses.ledgerId -> financial_ledger.id`, `cash_drawer_ops.referenceId`) are enforced programmatically in [db.js](file:///e:/proj/mix%20point/db.js) transactions.
3. **Environment Isolation via Column Partitioning:** Every primary business table incorporates an `isTest INTEGER DEFAULT 0` column and/or `provenance TEXT DEFAULT 'production'` column. All production aggregation queries explicitly enforce `WHERE isTest = 0` to prevent automated test suite data corruption.
4. **Idempotent In-Code Migrations:** Schema migrations are executed directly at server boot ([db.js#L256-L270](file:///e:/proj/mix%20point/db.js#L256-L270), [db.js#L414-L425](file:///e:/proj/mix%20point/db.js#L414-L425)) using guarded `ALTER TABLE ADD COLUMN` queries wrapped in `try { ... } catch (e) {}` blocks.

---

## 2. Entity Relationship Diagram (Mermaid)

```mermaid
erDiagram
    CUSTOMERS ||--o{ SESSIONS : "hosts"
    CUSTOMERS ||--o{ INVOICES : "billed_to"
    CUSTOMERS ||--o{ FINANCIAL_LEDGER : "attributed_to"
    SESSIONS ||--o| INVOICES : "settled_by"
    INVOICES ||--o{ INVOICE_PAYMENTS : "satisfied_by"
    INVOICES ||--o{ FINANCIAL_LEDGER : "creates_ledger_entry"
    INVOICE_PAYMENTS ||--o| FINANCIAL_LEDGER : "links_to_payment_ledger"
    EXPENSES ||--o| FINANCIAL_LEDGER : "posts_expense_ledger"
    EXPENSES ||--o| CASH_DRAWER_OPS : "triggers_drawer_withdrawal"
    CASH_DRAWER_OPS ||--o| DAILY_CLOSINGS : "reconciles_into"
    INVOICE_PAYMENTS ||--o| DAILY_CLOSINGS : "aggregates_into"
    PRICING_SCHEDULES ||--o{ PRICING_VERSIONS : "versions"
    PRICING_VERSIONS ||--o{ PRICING_TIERS : "tiers"
    PRICING_VERSIONS ||--o{ SESSIONS : "rates"
    PRICING_VERSIONS ||--o{ INVOICES : "priced_with"

    CUSTOMERS {
        text id PK
        text name
        text phone
        text email
        text status
        real balance
        text qrCode
        real hourlyRate
        integer inSpace
        text checkInTimestamp
        text ordersJson
        integer wifiCardsCount
        text uuid
        real pendingDiscount
        integer isTest
    }

    SESSIONS {
        text id PK
        text customerId FK
        text checkInTimestamp
        text checkOutTimestamp
        integer durationMinutes
        real hourlyRate
        real timeCost
        integer wifiCardsCount
        real wifiFee
        real ordersTotal
        text ordersJson
        real subtotal
        real discount
        real totalCost
        text status
        text invoiceId
        text customerUuid
        text pricingVersionId
        integer isTest
    }

    INVOICES {
        text id PK
        text sessionId
        text customerId FK
        text invoiceNumber UK
        real billedAmount
        real paidAmount
        real outstandingAmount
        real subtotal
        real discount
        real timeCost
        real wifiFee
        real ordersTotal
        text status
        text paymentMethod
        text paidAt
        text voidedAt
        text voidReason
        text customerUuid
        text pricingVersionId
        integer isTest
    }

    INVOICE_PAYMENTS {
        text id PK
        text invoiceId FK
        text invoiceNumber
        text sessionId
        text customerId
        text ledgerId FK
        real amount
        text paymentMethod
        text referenceNumber
        text status
        text operator
        text paidAt
        text businessDate
        integer isTest
    }

    FINANCIAL_LEDGER {
        text id PK
        text transactionType
        text direction
        real amount
        text customerId FK
        text sessionId
        text invoiceId FK
        text paymentMethod
        text description
        text status
        text sourceModule
        text referenceNumber
        text category
        text businessDate
        text operator
        text metadataJson
        integer isTest
    }

    EXPENSES {
        text id PK
        text category
        text title
        real amount
        text paymentMethod
        integer paidFromDrawer
        text referenceNumber
        text operator
        text expenseDate
        text businessDate
        text status
        text cancelledAt
        text ledgerId FK
        text cashOpId FK
        integer isTest
    }

    CASH_DRAWER_OPS {
        text id PK
        text businessDate
        text opType
        text direction
        real amount
        text category
        text reason
        text referenceId
        real previousBalance
        real newBalance
        real expectedBalance
        real actualCountedCash
        real variance
        text operator
        text notes
        text status
        integer isTest
    }

    DAILY_CLOSINGS {
        text id PK
        text businessDate UK
        text status
        real openingCashBalance
        real cashPaymentsReceived
        real otherCashIn
        real cashRefunds
        real cashWithdrawals
        real cashExpenses
        real expectedCashBalance
        real actualCountedCash
        real cashVariance
        real totalBilled
        real totalCollected
        real netCollected
        real cashCollected
        real instapayCollected
        real bankTransferCollected
        real cardCollected
        real vodafoneCashCollected
        real unclassifiedCollected
        real otherMethodCollected
        real sessionRevenueBilled
        real drinksFoodRevenueBilled
        real additionalServicesBilled
        real totalDiscounts
        real totalExpenses
        real netRevenue
        text snapshotJson
        text digitalReconciliationJson
        text closedBy
        text closedAt
        integer isTest
    }
```

---

## 3. Deep Schema Specifications

### 3.1. `financial_ledger` (General Ledger Journal)
The unified journal recording all balance-affecting transactions across POS checkout, manual adjustments, and expenses.

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | UUIDv4 identifier (`fl_...` or raw UUID). |
| `transactionType` | `TEXT` | NO | `null` |  | `PAYMENT`, `CHARGE`, `EXPENSE`, `REFUND`, `DISCOUNT`, `DRAWER_ADJUSTMENT`. |
| `direction` | `TEXT` | NO | `null` |  | `DEBIT` (outflow/receivable/expense) vs. `CREDIT` (inflow/collection/revenue). |
| `amount` | `REAL` | NO | `null` | `CHECK(amount >= 0)` | Absolute transaction value in EGP. Always non-negative. |
| `customerId` | `TEXT` | YES | `null` | `REFERENCES customers(id)` | Associated customer entity if applicable. |
| `sessionId` | `TEXT` | YES | `null` |  | Associated workstation or guest session. |
| `invoiceId` | `TEXT` | YES | `null` |  | Associated invoice identifier. |
| `paymentMethod` | `TEXT` | YES | `null` |  | Payment channel: `cash`, `instapay`, `bank_transfer`, `card`, `balance`, `other`. |
| `description` | `TEXT` | NO | `null` |  | Human-readable narrative displayed in UI ledger tables. |
| `status` | `TEXT` | YES | `'posted'` |  | `posted` (active, counted), `voided` (cancelled, excluded from aggregates). |
| `sourceModule` | `TEXT` | YES | `'pos_checkout'` |  | Origin subsystem: `pos_checkout`, `pos_session`, `expenses_module`, `treasury`, `manual`. |
| `createdAt` | `TEXT` | NO | `null` |  | ISO 8601 UTC timestamp of journal creation. |
| `isTest` | `INTEGER` | YES | `0` |  | `1` for test assertions; `0` for production data. |
| `provenance` | `TEXT` | YES | `'production'` |  | Audit lineage (`production` vs. test generator). |
| `customerUuid` | `TEXT` | YES | `null` |  | Canonical customer UUID. |
| `referenceNumber` | `TEXT` | YES | `null` |  | External transaction ref (InstaPay ref, Bank TxID, receipt number). |
| `category` | `TEXT` | YES | `null` |  | Sub-classification: `drinks_food`, `space_time`, `wifi`, `ops_expense`. |
| `businessDate` | `TEXT` | YES | `null` |  | YYYY-MM-DD operating date string. |
| `operator` | `TEXT` | YES | `'local-system'` |  | Staff username or identifier who initiated transaction. |
| `metadataJson` | `TEXT` | YES | `'{}'` |  | JSON blob storing itemized breakdown, tax details, or extra metadata. |

---

### 3.2. `invoices` (Sales Invoices)
Represents commercial billing records generated at customer checkout or session closing.

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | Invoice UUID (`inv_...`). |
| `sessionId` | `TEXT` | YES | `null` |  | Associated space usage session. |
| `customerId` | `TEXT` | NO | `null` | `REFERENCES customers(id)` | Obligated customer entity. |
| `invoiceNumber` | `TEXT` | NO | `null` | `UNIQUE` | Human-facing invoice number (e.g., `INV-20261109-001`). |
| `subtotal` | `REAL` | YES | `0` |  | Gross sum of time, orders, and fees prior to discount. |
| `discount` | `REAL` | YES | `0` |  | Discount applied to the invoice in EGP. |
| `billedAmount` | `REAL` | NO | `0` |  | Final payable bill: `subtotal - discount`. |
| `paidAmount` | `REAL` | NO | `0` |  | Total cumulative payments settled against this invoice. |
| `outstandingAmount`| `REAL`| NO | `0` |  | Residual debt: `billedAmount - paidAmount`. |
| `timeCost` | `REAL` | YES | `0` |  | Component billed for workstation/room duration. |
| `wifiFee` | `REAL` | YES | `0` |  | Component billed for internet access / vouchers. |
| `ordersTotal` | `REAL` | YES | `0` |  | Component billed for food and beverages. |
| `status` | `TEXT` | YES | `'unpaid'` |  | Lifecycle: `paid`, `partially_paid`, `unpaid`, `voided`. |
| `paymentMethod` | `TEXT` | YES | `null` |  | Primary or final payment method used. |
| `paidAt` | `TEXT` | YES | `null` |  | ISO 8601 timestamp of complete invoice satisfaction. |
| `voidedAt` | `TEXT` | YES | `null` |  | ISO 8601 timestamp if invoice was voided/cancelled. |
| `voidReason` | `TEXT` | YES | `null` |  | Mandatory justification for voiding. |
| `notes` | `TEXT` | YES | `null` |  | Free-text operational notes. |
| `createdAt` | `TEXT` | NO | `null` |  | Timestamp of creation. |
| `updatedAt` | `TEXT` | NO | `null` |  | Timestamp of last modification. |
| `customerUuid` | `TEXT` | YES | `null` |  | Secondary UUID linking customer. |
| `pricingVersionId` | `TEXT`| YES | `null` |  | Snapshot ID of the active pricing schedule used for duration calculation. |
| `isTest` | `INTEGER` | YES | `0` |  | Test isolation flag. |
| `provenance` | `TEXT` | YES | `'production'` |  | Data origin tag. |

---

### 3.3. `invoice_payments` (Payment Allocations & Split Tender)
Tracks granular payment events tied to invoices. Crucial for split payments (e.g., partial cash + partial InstaPay).

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | Payment UUID (`pay_...`). |
| `invoiceId` | `TEXT` | NO | `null` |  | Target invoice ID being credited. |
| `invoiceNumber` | `TEXT` | YES | `null` |  | Denormalized invoice number for audit query speed. |
| `sessionId` | `TEXT` | YES | `null` |  | Associated session ID. |
| `customerId` | `TEXT` | YES | `null` |  | Associated customer ID. |
| `ledgerId` | `TEXT` | YES | `null` |  | Corresponding transaction row in `financial_ledger`. |
| `amount` | `REAL` | NO | `null` | `CHECK(amount > 0)` | Payment portion settled in this transaction. |
| `paymentMethod` | `TEXT` | NO | `'cash'` |  | Tender method: `cash`, `instapay`, `bank_transfer`, `card`, `balance`. |
| `referenceNumber` | `TEXT` | YES | `null` |  | External transfer verification code. |
| `status` | `TEXT` | YES | `'completed'` |  | `completed`, `reversed`, `failed`. |
| `operator` | `TEXT` | YES | `'local-system'` |  | Cashier / Operator who recorded payment. |
| `notes` | `TEXT` | YES | `null` |  | Staff comments. |
| `paidAt` | `TEXT` | NO | `null` |  | ISO 8601 payment execution timestamp. |
| `businessDate` | `TEXT` | NO | `null` |  | Operational accounting date (`YYYY-MM-DD`). |
| `createdAt` | `TEXT` | NO | `null` |  | Database write timestamp. |
| `isTest` | `INTEGER` | YES | `0` |  | Test isolation flag. |

---

### 3.4. `cash_drawer_ops` (Treasury & Cash Drawer Operations)
Records physical drawer events: manual cash counting, drawer opening drops, cash deposits, cash withdrawals, and shift reconciliations.

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | Operation UUID (`cdo_...`). |
| `businessDate` | `TEXT` | NO | `null` |  | Accounting date (`YYYY-MM-DD`). |
| `opType` | `TEXT` | NO | `null` |  | `opening_balance`, `cash_count`, `deposit`, `withdrawal`, `adjustment`, `closing`. |
| `direction` | `TEXT` | NO | `null` |  | `IN` (drawer cash increased) vs. `OUT` (drawer cash decreased) vs. `COUNT` (audit checkpoint). |
| `amount` | `REAL` | NO | `null` |  | Numeric transaction amount or variance delta. |
| `category` | `TEXT` | YES | `null` |  | Operational category (e.g., `petty_cash_replenish`, `bank_deposit`, `owner_draw`). |
| `reason` | `TEXT` | YES | `null` |  | Formal justification. |
| `referenceId` | `TEXT` | YES | `null` |  | Linked ID (e.g., expense ID or closing ID). |
| `previousBalance` | `REAL` | YES | `null` |  | Physical cash balance prior to operation. |
| `newBalance` | `REAL` | YES | `null` |  | Physical cash balance following operation. |
| `expectedBalance` | `REAL` | YES | `null` |  | Book expected physical cash at count time. |
| `actualCountedCash`| `REAL`| YES | `null` |  | Physical cash bills tallied by cashier. |
| `variance` | `REAL` | YES | `null` |  | Count discrepancy: `actualCountedCash - expectedBalance`. |
| `operator` | `TEXT` | YES | `'local-system'` |  | Responsible employee name/ID. |
| `notes` | `TEXT` | YES | `null` |  | Audit explanation notes. |
| `status` | `TEXT` | YES | `'active'` |  | `active`, `cancelled`. |
| `createdAt` | `TEXT` | NO | `null` |  | Timestamp of drawer operation. |
| `isTest` | `INTEGER` | YES | `0` |  | Test isolation flag. |

---

### 3.5. `expenses` (Operational Disbursements)
Stores operational expenditures (supplies, repairs, utilities, raw materials).

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | Expense UUID (`exp_...`). |
| `category` | `TEXT` | NO | `'other'` |  | Expense category: `supplies`, `maintenance`, `utilities`, `inventory`, `salary`, `other`. |
| `title` | `TEXT` | NO | `null` |  | Description/title of the expense item. |
| `amount` | `REAL` | NO | `null` | `CHECK(amount > 0)` | Expense amount in EGP. |
| `paymentMethod` | `TEXT` | NO | `'cash'` |  | Disbursed via: `cash`, `instapay`, `bank_transfer`, `card`. |
| `paidFromDrawer` | `INTEGER` | YES | `1` |  | `1` if deducted from physical cash drawer; `0` if paid from outside account. |
| `referenceNumber` | `TEXT` | YES | `null` |  | Vendor invoice / receipt number. |
| `notes` | `TEXT` | YES | `null` |  | Item notes. |
| `operator` | `TEXT` | YES | `'local-system'` |  | Operator recording expense. |
| `expenseDate` | `TEXT` | NO | `null` |  | Transaction date/time string. |
| `businessDate` | `TEXT` | NO | `null` |  | Accounting date (`YYYY-MM-DD`). |
| `status` | `TEXT` | YES | `'active'` |  | `active`, `cancelled`. |
| `cancelledAt` | `TEXT` | YES | `null` |  | Timestamp if expense was cancelled. |
| `cancelReason` | `TEXT` | YES | `null` |  | Reason for cancellation. |
| `ledgerId` | `TEXT` | YES | `null` |  | Corresponding row in `financial_ledger`. |
| `cashOpId` | `TEXT` | YES | `null` |  | Corresponding row in `cash_drawer_ops` if `paidFromDrawer = 1`. |
| `createdAt` | `TEXT` | NO | `null` |  | Record creation timestamp. |
| `updatedAt` | `TEXT` | NO | `null` |  | Record update timestamp. |
| `isTest` | `INTEGER` | YES | `0` |  | Test isolation flag. |

---

### 3.6. `daily_closings` (End-of-Day Financial Closings & Reconciliations)
Persisted daily closing ledger recording complete shift/day reconciliation across physical and digital accounts.

| Column | Type | Nullable | Default | Constraints | Description & Business Rules |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `id` | `TEXT` | NO | `null` | `PRIMARY KEY` | Closing UUID (`dc_...`). |
| `businessDate` | `TEXT` | NO | `null` | `INDEX` | Unique business day closed (`YYYY-MM-DD`). |
| `status` | `TEXT` | NO | `'closed'` |  | `closed` or `reopened`. |
| `openingCashBalance` | `REAL` | YES | `0` |  | Starting cash drawer float at start of day. |
| `cashPaymentsReceived` | `REAL` | YES | `0` |  | Total cash received from invoices. |
| `otherCashIn` | `REAL` | YES | `0` |  | Miscellaneous cash deposits into drawer. |
| `cashRefunds` | `REAL` | YES | `0` |  | Total cash refunds paid out. |
| `cashWithdrawals` | `REAL` | YES | `0` |  | Cash withdrawn for bank drops or owner draws. |
| `cashExpenses` | `REAL` | YES | `0` |  | Operational expenses paid out of physical cash. |
| `cashAdjustmentsTotal`| `REAL` | YES | `0` |  | Net adjustments to physical drawer. |
| `expectedCashBalance` | `REAL` | YES | `0` |  | Calculated physical cash expectation. |
| `actualCountedCash` | `REAL` | YES | `0` |  | Actual physical count entered by manager. |
| `cashVariance` | `REAL` | YES | `0` |  | Surplus or shortage: `actualCountedCash - expectedCashBalance`. |
| `varianceNotes` | `TEXT` | YES | `null` |  | Explanation required if variance != 0. |
| `totalBilled` | `REAL` | YES | `0` |  | Gross invoices billed for the day. |
| `totalCollected` | `REAL` | YES | `0` |  | Total collections across all channels (Cash + InstaPay + Bank + Cards). |
| `netCollected` | `REAL` | YES | `0` |  | Collections less refunds. |
| `cashCollected` | `REAL` | YES | `0` |  | Subtotal collected in physical Cash. |
| `instapayCollected` | `REAL` | YES | `0` |  | Subtotal collected via InstaPay digital transfers. |
| `bankTransferCollected` | `REAL` | YES | `0` |  | Subtotal collected via Direct Bank Wire. |
| `cardCollected` | `REAL` | YES | `0` |  | Subtotal collected via POS Credit/Debit Cards. |
| `vodafoneCashCollected` | `REAL` | YES | `0` |  | Subtotal collected via Vodafone Cash / Mobile Wallets. |
| `unclassifiedCollected`| `REAL` | YES | `0` |  | Miscellaneous/unclassified collections. |
| `otherMethodCollected` | `REAL` | YES | `0` |  | Other payment methods legacy subtotal. |
| `sessionRevenueBilled`| `REAL` | YES | `0` |  | Space time billing portion. |
| `drinksFoodRevenueBilled` | `REAL` | YES | `0` |  | Food and drink billing portion. |
| `additionalServicesBilled` | `REAL` | YES | `0` |  | Additional services / wifi billing portion. |
| `totalDiscounts` | `REAL` | YES | `0` |  | Commercial discounts granted during the day. |
| `totalRefunds` | `REAL` | YES | `0` |  | Total reversals and refunds. |
| `totalExpenses` | `REAL` | YES | `0` |  | All expenses recorded for the day. |
| `netRevenue` | `REAL` | YES | `0` |  | Bottom-line result: `totalCollected - totalExpenses`. |
| `invoicesCount` | `INTEGER` | YES | `0` |  | Total active invoices issued. |
| `ordersCount` | `INTEGER` | YES | `0` |  | Total F&B orders served. |
| `cancelledInvoicesCount` | `INTEGER` | YES | `0` |  | Voided invoices count. |
| `cancelledOrdersCount` | `INTEGER` | YES | `0` |  | Voided orders count. |
| `snapshotJson` | `TEXT` | YES | `'{}'` |  | Comprehensive JSON snapshot of all sub-balances at closing time. |
| `digitalReconciliationJson` | `TEXT` | YES | `'{}'` |  | Itemized JSON breakdown per non-cash account (InstaPay, Bank, Card, Wallets). |
| `closedBy` | `TEXT` | YES | `'admin'` |  | User who performed closing. |
| `closedAt` | `TEXT` | NO | `null` |  | Timestamp of day closing. |
| `reopenedBy` | `TEXT` | YES | `null` |  | Staff member who reopened closing (if applicable). |
| `reopenedAt` | `TEXT` | YES | `null` |  | Timestamp of reopening. |
| `reopenReason` | `TEXT` | YES | `null` |  | Justification for audit log. |
| `reopenHistoryJson`| `TEXT` | YES | `'[]'` |  | Audit log of repeated closes/reopens. |
| `notes` | `TEXT` | YES | `null` |  | General day remarks. |
| `createdAt` | `TEXT` | NO | `null` |  | Timestamp. |
| `updatedAt` | `TEXT` | NO | `null` |  | Timestamp. |
| `isTest` | `INTEGER` | YES | `0` |  | Isolation flag. |

---

### 3.7. Supporting Entities

#### `customers`
Stores customer accounts, outstanding balance credits, and active check-in states. Key financial fields:
- `balance REAL DEFAULT 0`: Customer store balance credit (positive = prefunded credit or overpayment).
- `pendingDiscount REAL DEFAULT 0`: Discount to apply on next invoice checkout.
- `hourlyRate REAL DEFAULT 25`: Custom hourly workspace pricing if assigned.

#### `sessions`
Space usage tracking linked to billing:
- `timeCost REAL DEFAULT 0`, `wifiFee REAL DEFAULT 0`, `ordersTotal REAL DEFAULT 0`, `subtotal REAL DEFAULT 0`, `discount REAL DEFAULT 0`, `totalCost REAL DEFAULT 0`.
- `pricingVersionId TEXT`: Links to dynamic pricing tier used during calculation.
- `pricingBreakdownJson TEXT`: Granular audit log showing exact minute-by-minute tiered rate application.

#### `pricing_schedules`, `pricing_versions`, `pricing_tiers`, `pricing_activations`
Dynamic time pricing engine allowing tiered hourly rates (e.g., 1st hour 30 EGP, 2nd hour 25 EGP, 3rd+ hour 20 EGP). Used by [calculateSessionCost](file:///e:/proj/mix%20point/db.js#L1410-L1530) to compute invoice line items.

---

## 4. Complete Indexes Inventory & Query Performance

The database defines 36 SQLite indexes covering primary query search patterns:

| Index Name | Table | Target Columns | Primary Query Use Case |
| :--- | :--- | :--- | :--- |
| `idx_inv_payments_bdate` | `invoice_payments` | `businessDate` | Daily closing payment method aggregation. |
| `idx_inv_payments_date` | `invoice_payments` | `paidAt` | Timestamp range filtering in payment reports. |
| `idx_inv_payments_inv` | `invoice_payments` | `invoiceId` | Fetching split payments for a specific invoice. |
| `idx_inv_payments_ledger` | `invoice_payments` | `ledgerId` | Cross-referencing payment to general ledger. |
| `idx_inv_payments_method` | `invoice_payments` | `paymentMethod` | Payment channel breakdown queries. |
| `idx_ledger_created` | `financial_ledger` | `createdAt` | Ledger chronological listing and date range filters. |
| `idx_ledger_customer` | `financial_ledger` | `customerId` | Customer transaction history statement. |
| `idx_ledger_type` | `financial_ledger` | `transactionType` | Journal filtering by type (`PAYMENT`, `EXPENSE`, etc.). |
| `idx_cash_ops_bdate` | `cash_drawer_ops` | `businessDate` | Drawer ops for a specific business date. |
| `idx_cash_ops_created` | `cash_drawer_ops` | `createdAt` | Audit trail ordering for cash desk. |
| `idx_cash_ops_type` | `cash_drawer_ops` | `opType` | Counting cash reconciliation events. |
| `idx_expenses_bdate` | `expenses` | `businessDate` | End-of-day expense aggregations. |
| `idx_expenses_date` | `expenses` | `expenseDate` | Calendar period expense reporting. |
| `idx_expenses_cat` | `expenses` | `category` | Categorical expense distribution charts. |
| `idx_expenses_status` | `expenses` | `status` | Active vs. voided expense filtering. |
| `idx_daily_closings_bdate` | `daily_closings` | `businessDate` | Quick lookup of day close record. |
| `idx_daily_closings_status`| `daily_closings` | `status` | Checking if day is currently open or closed. |
| `idx_invoices_status` | `invoices` | `status` | Filtering unpaid/outstanding vs. paid invoices. |
| `idx_invoices_customer` | `invoices` | `customerId` | Fetching client invoices. |
| `idx_invoices_pricing` | `invoices` | `pricingVersionId` | Auditing invoices under specific rate version. |
| `idx_invoices_uuid` | `invoices` | `customerUuid` | Secondary customer ID resolution. |
| `idx_sessions_dates` | `sessions` | `checkInTimestamp, checkOutTimestamp` | Finding active vs. completed sessions. |
| `idx_audit_timestamp` | `audit_logs` | `timestamp` | Security log inspection. |
| `idx_audit_category` | `audit_logs` | `category` | Filtering audit logs by domain. |

### Index Optimization Assessment:
- **Strengths:** High coverage of `businessDate` and `createdAt` on all high-volume transaction tables. Foreign key search paths (`invoiceId`, `customerId`) are indexed.
- **Identified Gap 1:** `financial_ledger(businessDate)` lacks a dedicated index (currently only `createdAt`, `customerId`, `transactionType` are indexed). Filtering ledger entries by `businessDate` performs a full table scan.
- **Identified Gap 2:** Composite index on `financial_ledger(isTest, status, createdAt)` would accelerate large ledger summaries when volume scales beyond 100,000 rows.

---

## 5. Schema Evolution & Migration Strategy

SQLite does not have an external schema migration tool (such as Knex, Prisma, or Flyway) in this repository. All schema modifications are managed programmatically in [db.js](file:///e:/proj/mix%20point/db.js):

```javascript
// Sample Migration Pattern in db.js (Lines 414-424)
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN referenceNumber TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN category TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE financial_ledger ADD COLUMN businessDate TEXT`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN bankTransferCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN cardCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN vodafoneCashCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN unclassifiedCollected REAL DEFAULT 0`).run(); } catch (e) {}
try { db.prepare(`ALTER TABLE daily_closings ADD COLUMN digitalReconciliationJson TEXT DEFAULT '{}'`).run(); } catch (e) {}
```

### Evaluation of Migration Approach:
- **Pros:** Zero external tooling dependencies; starts cleanly on any developer machine with single `node server.js`; idempotent (column already exists throws error caught silently).
- **Cons & Technical Debt:**
  1. No version table (`schema_migrations`) tracking applied timestamps or commit SHA.
  2. Silent error catching masks actual syntax mistakes or storage issues.
  3. SQLite cannot drop columns easily in older SQLite versions without table copying.
  4. Adding `NOT NULL` columns without defaults is impossible via simple `ALTER TABLE ADD COLUMN`.

---

## 6. Test Isolation Architecture (`isTest` & `provenance`)

To allow live integration testing against production environments without financial pollution:
1. Every write transaction originating from test harnesses passes `{ isTest: 1, provenance: 'automated_test' }`.
2. Financial summary queries strictly inject `isTest = 0`:
   ```sql
   SELECT SUM(amount) FROM financial_ledger WHERE isTest = 0 AND status = 'posted'
   ```
3. Test cleanup routines execute targeted deletion:
   ```sql
   DELETE FROM financial_ledger WHERE isTest = 1;
   DELETE FROM invoice_payments WHERE isTest = 1;
   DELETE FROM cash_drawer_ops WHERE isTest = 1;
   ```
This design ensures that running automated test suites (`test_financial_refactor_suite.js`, etc.) leaves the financial ledger and closing reports uncorrupted.

