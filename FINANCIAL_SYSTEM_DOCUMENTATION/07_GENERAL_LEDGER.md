# MIX POINT POS — General Financial Ledger Architecture

> **Document ID:** `07_GENERAL_LEDGER`  
> **Classification:** Technical Reference / Accounting Architecture  
> **Target Audience:** Financial Architects, Accounting Systems Engineers, Backend Developers  
> **Status:** Fully Audited & Grounded in Source Code  
> **Primary Source Files:**  
> - [`db.js`](file:///e:/proj/mix%20point/db.js) (Lines 2191–2286, 2770–2831, 3602–3620, 4478–4496, 4565–4585)  
> - [`server.js`](file:///e:/proj/mix%20point/server.js) (Lines 3370–3440, 3630–3675)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (Lines 4870–5030)

---

## 1. Architectural Classification: Journal vs. Double-Entry

### 1.1. Core Architectural Truth
The `financial_ledger` table is an **append-only unified transaction journal** rather than a classical multi-account double-entry general ledger with balanced nominal accounts (Chart of Accounts).

In a traditional double-entry system, a \$100 cash sale requires two balancing entries:
- *Debit:* Cash Asset Account (\$100)
- *Credit:* Revenue Nominal Account (\$100)

In MIX POINT POS, each commercial event writes a single transaction row containing a `transactionType` and an operational `direction` (`DEBIT` vs. `CREDIT`). Downstream engines ([getFinancialSummary](file:///e:/proj/mix%20point/db.js#L2716), [getCashDrawerState](file:///e:/proj/mix%20point/db.js#L3793)) dynamically evaluate these journal rows to derive financial positions, cash floats, and net revenues.

### 1.2. Why This Design Exists
1. **Lightweight POS Velocity:** Zero complex ledger balancing locks during fast-paced customer check-outs.
2. **Audit Traceability:** Every event captures external IDs (`customerId`, `invoiceId`, `sessionId`, `referenceNumber`) directly in a single row without requiring multi-table ledger balancing joins.
3. **Compensatory Reversals:** Rather than deleting or mutating rows, corrections are effected through compensatory records (`REFUND_ISSUED`, `INVOICE_VOIDED`).

---

## 2. Complete Transaction Types Catalog

The system enforces 8 distinct transaction types across the platform:

| `transactionType` | Direction | Originating Module | Code Location | Business Meaning & Financial Impact |
| :--- | :---: | :--- | :--- | :--- |
| `INVOICE_BILLED` | `DEBIT` | `pos_checkout` | [db.js#L1801](file:///e:/proj/mix%20point/db.js#L1801) | **Accrual Bill Created:** Obligation billed to customer. Increases total billed revenue and customer debt. |
| `PAYMENT_RECEIVED`| `CREDIT` | `pos_checkout` / `treasury` | [db.js#L2430](file:///e:/proj/mix%20point/db.js#L2430) | **Settlement Collected:** Cash or digital funds collected against an invoice. Decreases outstanding debt; increases treasury. |
| `REFUND_ISSUED` | `DEBIT` | `invoice_refund` | [db.js#L2602](file:///e:/proj/mix%20point/db.js#L2602) | **Customer Refund:** Money returned upon voiding a settled invoice. Deducts from net collected and treasury. |
| `INVOICE_VOIDED` | `CREDIT` | `invoice_void` | [db.js#L2670](file:///e:/proj/mix%20point/db.js#L2670) | **Billing Reversal:** Reverses billed receivable on cancelled invoices without cash refund. |
| `CASH_IN` | `CREDIT` | `cash_drawer` | [db.js#L4479](file:///e:/proj/mix%20point/db.js#L4479) | **Treasury Deposit:** Cash added into drawer float (e.g., owner deposit, petty cash replenishment). |
| `CASH_OUT` | `DEBIT` | `cash_drawer` | [db.js#L4479](file:///e:/proj/mix%20point/db.js#L4479) | **Treasury Withdrawal:** Cash removed from drawer (e.g., bank drop, safe transfer, owner draw). |
| `EXPENSE_RECORDED`| `DEBIT` | `expenses_module` | [db.js#L3604](file:///e:/proj/mix%20point/db.js#L3604) | **Operational Expense:** Money disbursed for supplies, maintenance, utility bills. |
| `DRAWER_ADJUSTMENT`| `CREDIT` / `DEBIT`| `cash_drawer` | [db.js#L4570](file:///e:/proj/mix%20point/db.js#L4570) | **Cash Reconciliation Discrepancy:** Adjusts book expected balance to physical count (`CREDIT` for surplus, `DEBIT` for deficit). |

---

## 3. Direction Semantics & Operational Convention

In MIX POINT POS, `direction` operates from the perspective of the **Entity Account / Cash Desk**:

### 3.1. `CREDIT` (Inflows & Reversals)
- **Customer Receivable:** When a customer pays (`PAYMENT_RECEIVED`), their receivable balance is credited (reduced).
- **Cash Drawer:** When cash is deposited (`CASH_IN` or surplus `DRAWER_ADJUSTMENT`), the drawer cash balance is credited (increased).
- **Invoice Debt Cancellation:** When an invoice is voided (`INVOICE_VOIDED`), the outstanding debt is credited (cleared).

### 3.2. `DEBIT` (Outflows & Obligations)
- **Customer Receivable:** When a customer checks out (`INVOICE_BILLED`), their account is debited (obligation created).
- **Cash Drawer:** When cash is withdrawn (`CASH_OUT`, `EXPENSE_RECORDED`, or shortage `DRAWER_ADJUSTMENT`), the drawer cash balance is debited (decreased).
- **Customer Refund:** When money is returned (`REFUND_ISSUED`), the treasury is debited (reduced).

---

## 4. Ledger Data Model & Foreign Reference Architecture

```mermaid
erDiagram
    CUSTOMERS ||--o{ FINANCIAL_LEDGER : "attributed_to"
    SESSIONS ||--o{ FINANCIAL_LEDGER : "session_origin"
    INVOICES ||--o{ FINANCIAL_LEDGER : "invoice_settlement"

    FINANCIAL_LEDGER {
        text id PK "fl_... or uuid"
        text transactionType "PAYMENT_RECEIVED, EXPENSE_RECORDED, etc."
        text direction "DEBIT or CREDIT"
        real amount "Absolute positive value in EGP"
        text customerId FK "References customers(id)"
        text sessionId "Workstation session ID"
        text invoiceId "Linked commercial invoice"
        text paymentMethod "cash, instapay, bank_transfer, card, balance"
        text description "Narrative text shown in UI"
        text status "posted or voided"
        text sourceModule "pos_checkout, expenses_module, treasury"
        text businessDate "YYYY-MM-DD operating date"
        text referenceNumber "External bank ref / receipt number"
        text operator "Username of cashier/operator"
        text metadataJson "Itemized breakdown payload"
        text createdAt "ISO 8601 UTC timestamp"
        integer isTest "0 for production, 1 for tests"
    }
```

### Key Referential Guarantees:
- **`customerId`:** Linked to `customers.id`. Provides customer account statements (`/api/customers/:id/history`).
- **`invoiceId`:** Linked to `invoices.id`. Allows auditing all payments and refunds belonging to an invoice.
- **`businessDate`:** Canonical operational date (`YYYY-MM-DD`). Allows shifts running past midnight to reconcile into the proper operating day.
- **`status`:** Defaults to `'posted'`. All analytical summary queries enforce `status = 'posted'`.

---

## 5. Query Filter Architecture & Downstream Consumers

The general ledger query engine [getFinancialLedger()](file:///e:/proj/mix%20point/db.js#L2191-L2286) powers four key subsystems:

```mermaid
graph TD
    A[financial_ledger Table] --> B[getFinancialLedger API Engine]
    B --> C[1. General Ledger UI View]
    B --> D[2. Customer Statement / History]
    B --> E[3. Invoices Payment Tracking]
    B --> F[4. CSV & Printable Reports]
    
    A --> G[getFinancialSummary Aggregate Engine]
    G --> H[Executive Financial Dashboard]
    
    A --> I[getCashDrawerState Aggregate Engine]
    I --> J[Physical Cash Drawer & Treasury Audit Trail]
```

### 5.1. Query Filter Resolution:
1. **Test Data Segregation:** `isTest = 0` injected by default.
2. **Channel Resolution:** `paymentMethod = 'cash'` vs. digital channels (`instapay`, `bank_transfer`, `card`).
3. **Cash Flow Direction Filter:**
   - `cash_in`: `(transactionType = 'PAYMENT_RECEIVED' AND paymentMethod = 'cash') OR transactionType IN ('CASH_IN', 'OPENING_BALANCE')`
   - `cash_out`: `(transactionType = 'REFUND_ISSUED' AND paymentMethod = 'cash') OR transactionType IN ('CASH_OUT', 'EXPENSE_RECORDED')`
4. **Full-Text Search:** Inspects `id`, `description`, `invoiceId`, `invoiceNumber`, `customerName`, `referenceNumber`.
5. **Temporal Windowing:** Applied via `createdAt >= startDate AND createdAt <= endDate`.

---

## 6. Complete Matrix of Ledger Insertion Call Sites

| Source Action | File & Line Reference | Type & Direction Written | Description Generated |
| :--- | :--- | :--- | :--- |
| **Session Checkout** | [db.js#L1801](file:///e:/proj/mix%20point/db.js#L1801) | `INVOICE_BILLED` (`DEBIT`) | `فاتورة تسجيل مغادرة (اسم العميل) - المدة: X دقيقة` |
| **Invoice Payment** | [db.js#L2430](file:///e:/proj/mix%20point/db.js#L2430) | `PAYMENT_RECEIVED` (`CREDIT`) | `سداد فاتورة #INV-XXXX (طريقة الدفع)` |
| **Invoice Voiding** | [db.js#L2602](file:///e:/proj/mix%20point/db.js#L2602) | `REFUND_ISSUED` (`DEBIT`) | `استرداد مالي (Refund) للمبالغ المحصلة عن الفاتورة الملغاة` |
| **Invoice Voiding** | [db.js#L2670](file:///e:/proj/mix%20point/db.js#L2670) | `INVOICE_VOIDED` (`CREDIT`) | `إلغاء فاتورة غير مسددة #INV-XXXX` |
| **Add Expense** | [db.js#L3604](file:///e:/proj/mix%20point/db.js#L3604) | `EXPENSE_RECORDED` (`DEBIT`) | `مصروف تشغيلي (الفئة): بيان المصروف` |
| **Cash Deposit** | [db.js#L4479](file:///e:/proj/mix%20point/db.js#L4479) | `CASH_IN` (`CREDIT`) | `إيداع نقدي بالخزنة (الفئة): السبب` |
| **Cash Withdrawal** | [db.js#L4479](file:///e:/proj/mix%20point/db.js#L4479) | `CASH_OUT` (`DEBIT`) | `سحب نقدي من الخزنة (الفئة): السبب` |
| **Cash Count Adjustment** | [db.js#L4570](file:///e:/proj/mix%20point/db.js#L4570) | `DRAWER_ADJUSTMENT` (`CREDIT` / `DEBIT`) | `تسوية جرد نقدية بالخزنة: السبب` |

---

## 7. Migration Blueprint to Balanced Double-Entry

For future architectural restructuring to standard accounting principles, the recommended pathway is:
1. Introduce a **Chart of Accounts (COA)** table (`accounts: id, code, name, type, currency`).
2. Introduce a **Journal Header** table (`journal_entries: id, entryNumber, date, memo, status`).
3. Introduce a **Journal Lines** table (`journal_lines: id, entryId, accountId, debit, credit`).
4. Map existing `transactionType` entries into standard balanced pairs:
   - `INVOICE_BILLED` $\to$ Debit: Accounts Receivable (1200) / Credit: Sales Revenue (4100).
   - `PAYMENT_RECEIVED` (Cash) $\to$ Debit: Cash on Hand (1010) / Credit: Accounts Receivable (1200).
   - `PAYMENT_RECEIVED` (InstaPay) $\to$ Debit: InstaPay Clearing Account (1020) / Credit: Accounts Receivable (1200).
   - `EXPENSE_RECORDED` $\to$ Debit: Operating Expense (5100) / Credit: Cash on Hand (1010).

