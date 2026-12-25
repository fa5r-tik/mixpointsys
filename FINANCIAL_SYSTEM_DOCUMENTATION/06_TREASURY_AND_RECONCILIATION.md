# MIX POINT POS — Treasury Management, Liquidity Reconciliations & Daily Financial Closing

> **Document ID:** `06_TREASURY_AND_RECONCILIATION`  
> **Classification:** Technical Reference / Treasury Specification  
> **Target Audience:** Treasury Officers, Financial Controllers, Full-Stack Developers, Database Architects  
> **Status:** Fully Audited & Grounded in Source Code  
> **Primary Source Files:**  
> - [`db.js`](file:///e:/proj/mix%20point/db.js) (Lines 3793–4350, 4360–4635, 4637–5140)  
> - [`server.js`](file:///e:/proj/mix%20point/server.js) (Lines 3445–3780)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (Lines 5120–5420, 5650–5980)

---

## 1. Two-Tier Treasury Model

MIX POINT POS enforces a two-tier liquidity framework. Under this architecture, electronic transactions (InstaPay, Bank Wires, Card POS, Vodafone Cash) are strictly segregated from physical bank notes held in the cashier drawer float, while simultaneously aggregating into an enterprise-wide Total Treasury Funds metric.

```
+===================================================================================================+
|                                    TOTAL ENTERPRISE TREASURY                                      |
|                                         (1,305.00 EGP)                                            |
+=================================================+=================================================+
|            TIER 1: PHYSICAL CASH DRAWER         |            TIER 2: DIGITAL LIQUIDITY            |
|                   (1,060.00 EGP)                |                   (245.00 EGP)                  |
+-------------------------------------------------+-------------------------------------------------+
| • Opening Cash Balance:               0.00 EGP  | • InstaPay Account:                 245.00 EGP  |
| • Cash Invoice Collections:        +990.00 EGP  | • Bank Account:                       0.00 EGP  |
| • Miscellaneous Drawer Inflows:    +415.00 EGP  | • Card POS Settlement:                0.00 EGP  |
| • Cash Drawer Withdrawals:         -345.00 EGP  | • Mobile Wallets (Vodafone):          0.00 EGP  |
| • Cash Operational Expenses:          0.00 EGP  | • Digital Operational Expenses:       0.00 EGP  |
| • Cash Customer Refunds:              0.00 EGP  | • Digital Customer Refunds:           0.00 EGP  |
+=================================================+=================================================+
```

---

## 2. Physical Cash Drawer Architecture

Managed in [getCashDrawerState()](file:///e:/proj/mix%20point/db.js#L3793-L3910).

### 2.1. Mathematical Formula
$$B_{\text{cash\_expected}} = B_{\text{opening}} + C_{\text{cash}} + D_{\text{cash\_in}} - R_{\text{cash}} - W_{\text{cash\_out}} - E_{\text{cash}} + A_{\text{adjustments}}$$

| Component | Code Identifier | Originating Table | Criteria / Filtering |
| :--- | :--- | :--- | :--- |
| Opening Balance ($B_{\text{opening}}$) | `openingCashBalance` | `cash_drawer_ops` | `opType = 'OPENING_BALANCE' AND status = 'active'` |
| Cash Payments ($C_{\text{cash}}$) | `cashPaymentsReceived`| `financial_ledger` | `transactionType = 'PAYMENT_RECEIVED' AND paymentMethod = 'cash'` |
| Other Cash In ($D_{\text{cash\_in}}$) | `otherCashIn` | `cash_drawer_ops` | `opType = 'CASH_IN' AND status = 'active'` |
| Cash Refunds ($R_{\text{cash}}$) | `cashRefunds` | `financial_ledger` | `transactionType = 'REFUND_ISSUED' AND paymentMethod = 'cash'` |
| Cash Withdrawals ($W_{\text{cash\_out}}$)| `cashWithdrawals` | `cash_drawer_ops` | `opType = 'CASH_OUT' AND status = 'active'` |
| Cash Expenses ($E_{\text{cash}}$) | `cashExpenses` | `expenses` | `status = 'active' AND paymentMethod = 'cash' AND paidFromDrawer = 1` |
| Adjustments ($A_{\text{adjustments}}$) | `cashAdjustmentsTotal`| `cash_drawer_ops` | `opType = 'CASH_ADJUSTMENT' AND status = 'active'` |

### 2.2. Drawer Operations Lifecycle
1. **Opening Float Registration (`POST /api/financial/cash-drawer/opening-balance`):**
   - Executed via [setOpeningCashBalance](file:///e:/proj/mix%20point/db.js#L4360).
   - Any previous `OPENING_BALANCE` row for the operating day is marked `status = 'superseded'`.
   - Inserts new row into `cash_drawer_ops` with `direction = 'SET'`.
2. **Cash Inflow / Deposit (`POST /api/financial/cash-drawer/movement` with `type = 'CASH_IN'`):**
   - Executed via [recordCashMovement](file:///e:/proj/mix%20point/db.js#L4422).
   - Inserts row into `cash_drawer_ops` (`direction = 'IN'`) and offsetting row into `financial_ledger` (`direction = 'CREDIT'`).
3. **Cash Withdrawal / Outflow (`POST /api/financial/cash-drawer/movement` with `type = 'CASH_OUT'`):**
   - Inserts row into `cash_drawer_ops` (`direction = 'OUT'`) and offsetting row into `financial_ledger` (`direction = 'DEBIT'`).

---

## 3. Digital Liquidity Reconciliations

Managed in [getCashDrawerState()](file:///e:/proj/mix%20point/db.js#L3933-L4087).

Unlike physical cash which is physically counted from bills in a metal till, digital balances represent external balances verified against banking portals and mobile apps.

### 3.1. Account Formulas
For each digital account channel $a \in \{\text{instapay}, \text{bank\_transfer}, \text{card}, \text{vodafone\_cash}\}$:
$$B_{\text{digital}}^{(a)} = \sum \text{amount}_{\text{payments}}^{(a)} - \sum \text{amount}_{\text{refunds}}^{(a)} - \sum \text{amount}_{\text{expenses}}^{(a)}$$

### 3.2. Channel Isolation Guarantee
Digital movements are queried from `financial_ledger` with the strict exclusion clause:
```sql
WHERE status = 'posted' AND (paymentMethod IS NULL OR paymentMethod != 'cash')
```
Physical cash is never commingled into digital balances, and digital payments never inflate physical drawer expectations.

---

## 4. Complete Unified Treasury Audit Trail

The Treasury Audit Trail ([db.js#L4089-L4293](file:///e:/proj/mix%20point/db.js#L4089-L4293)) merges all physical and digital movements into a unified ledger stream.

### 4.1. Audit Trail Record Structure
Each row in the audit trail exposes:
- `id`: Unique record ID (`cdo_...`, `fl_...`, or `exp_...`).
- `timestamp`: ISO 8601 UTC timestamp.
- `businessDate`: Operating date (`YYYY-MM-DD`).
- `type`: `OPENING_BALANCE`, `CASH_PAYMENT`, `INSTAPAY_PAYMENT`, `BANK_TRANSFER_PAYMENT`, `CARD_PAYMENT`, `WALLET_PAYMENT`, `CASH_IN`, `CASH_OUT`, `CASH_EXPENSE`, `DIGITAL_EXPENSE`, `CASH_ADJUSTMENT`, `CASH_REFUND`, `DIGITAL_REFUND`.
- `direction`: `IN` (inflow) vs. `OUT` (outflow) vs. `ADJUST` / `SET`.
- `amount`: Floating point value in EGP.
- `paymentMethod`: Canonical tender code.
- `accountKey`: Account category (`cash`, `instapay`, `bank_transfer`, `card`, `vodafone_cash`).
- `accountLabel`: Human-readable Arabic label with emoji.
- `reason`: Description, customer name, invoice number, or operational justification.
- `operator`: Staff member or system agent.
- `referenceNumber`: Transaction ID or bank confirmation reference.
- `accountPreviousBalance` & `accountNewBalance`: Running balance for the specific account.
- `treasuryPreviousBalance` & `treasuryNewBalance`: Running balance for the total treasury.

### 4.2. Running Balance Computation Algorithm
```javascript
// db.js Lines 4243-4290
movements.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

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

  runningAccountBalances[acc] = m.accountNewBalance;
  runningTreasuryTotal = m.treasuryNewBalance;
}
```

---

## 5. Manual Cash Counting & Variance Resolution

Implemented in [recordCashCountAndAdjustment()](file:///e:/proj/mix%20point/db.js#L4518-L4565).

### 5.1. The Reconciliation Checkpoint
Cashiers perform mid-shift or end-of-shift drawer tallies. The system evaluates:
$$V_{\text{variance}} = \text{ActualCountedCash} - B_{\text{cash\_expected}}$$

```mermaid
graph TD
    A[Cashier enters Counted Bills] --> B{Compare with Expected Cash}
    B -- "Variance == 0" --> C[Status: Balanced / متطابق تماماً]
    B -- "Variance > 0" --> D[Status: Cash Surplus / فائض نقدي]
    B -- "Variance < 0" --> E[Status: Cash Deficit / عجز نقدي]
    D & E --> F{Reason Provided?}
    F -- No --> G[REJECT: Throw Validation Error]
    F -- Yes --> H[POST cash_drawer_ops: CASH_ADJUSTMENT]
    H --> I[POST financial_ledger: DRAWER_ADJUSTMENT]
    I --> J[New Expected Balance == Counted Balance]
```

### 5.2. Mandatory Justification Safeguard
If $|V_{\text{variance}}| > 0.009\text{ EGP}$, the system forbids silent adjustment:
```javascript
// db.js Lines 4538-4540
if (Math.abs(variance) > 0.009 && !reason) {
  throw new Error(`يوجد فرق في الخزنة بقيمة (${variance > 0 ? '+' : ''}${variance.toFixed(2)} EGP). يجب إدخال سبب واضح لتفسير العجز أو الزيادة قبل تسجيل التسوية.`);
}
```

---

## 6. End-of-Day Financial Closing Protocol

The daily closing protocol ([db.js#L4637-L5140](file:///e:/proj/mix%20point/db.js#L4637-L5140)) seals financial books for a business day.

### 6.1. Multi-Step Closing Workflow

```mermaid
sequenceDiagram
    autonumber
    actor Manager
    participant UI as Daily Closing Tab (app.js)
    participant Server as Express (server.js)
    participant DB as dbEngine (db.js)
    participant Closings as daily_closings Table

    Manager->>UI: Open Daily Financial Closing Tab
    UI->>Server: GET /api/financial/daily-closing?businessDate=YYYY-MM-DD
    Server->>DB: getDailyClosingPreview(businessDate)
    DB-->>Server: Preview Payload (Totals, Expected Cash, Digital Breakdown)
    Server-->>UI: Render Preview Cards & Reconciliation Form

    Manager->>UI: Enter Actual Counted Cash & Confirm Digital Balances
    Manager->>UI: Click "Submit Daily Closing"
    UI->>Server: POST /api/financial/daily-closing/close
    Server->>DB: submitDailyClosing(data, operator)
    activate DB
    Note over DB: Begin SQLite Transaction
    DB->>DB: Verify businessDate is not already closed
    DB->>DB: Calculate Cash Variance
    alt Variance != 0 & recordAdjustment == true
        DB->>DB: recordCashCountAndAdjustment()
    end
    DB->>DB: Serialize snapshotJson & digitalReconciliationJson
    DB->>Closings: INSERT INTO daily_closings (status='closed')
    DB->>DB: logAudit(DAILY_CLOSING_CLOSED)
    Note over DB: Commit Transaction
    deactivate DB
    Server-->>UI: 200 OK (Closed Record)
    UI-->>Manager: Display Closed Badge, Lock Edits, Show Print Option
```

---

### 6.2. Post-Closing Integrity & Reopening Workflow
To preserve audit integrity, closed days are locked. Retroactive edits trigger security alerts.

#### 1. Late Transactions Detection:
If payments are recorded with timestamps later than `daily_closings.closedAt`, [getDailyClosingPreview](file:///e:/proj/mix%20point/db.js#L4684-L4694) flags them:
```sql
SELECT * FROM financial_ledger
WHERE createdAt > :closedAt AND createdAt >= :startOfDay AND createdAt <= :endOfDay
```
The UI displays a high-priority warning banner informing the manager that subsequent transactions occurred after closing.

#### 2. Reopening Protocol ([reopenDailyClosing](file:///e:/proj/mix%20point/db.js#L5069)):
- Requires admin permissions and a mandatory `reason`.
- Sets `daily_closings.status = 'reopened'`.
- Appends audit entry to `reopenHistoryJson`:
  ```json
  [
    {
      "reopenedBy": "super-admin",
      "reopenedAt": "2026-11-09T22:30:00.000Z",
      "reopenReason": "Correction of unrecorded supply expense",
      "previousClosedBy": "shift-cashier",
      "previousClosedAt": "2026-11-09T22:00:00.000Z",
      "previousExpectedCash": 1060.00,
      "previousActualCountedCash": 1060.00,
      "previousVariance": 0.00
    }
  ]
  ```
- Allows adjustments to be entered, after which the day can be re-closed, updating the existing record with new snapshots.

