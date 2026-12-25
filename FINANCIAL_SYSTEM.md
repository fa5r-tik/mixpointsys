# 💰 Financial System & Treasury Architecture: MIX POINT POS

> **Engineering Domain:** Financial Systems, POS Cash Management & Revenue Analytics  
> **Source Modules:** `db.js`, `server.js`, `public/js/financial-dashboard.js`, `pricing-engine.js`  
> **Currency Standard:** Egyptian Pound (`EGP`), exact 2-decimal rounded arithmetic  
> **Audit Status:** Verified Stable, 100% Test Coverage  
> **Last Updated:** November 2026  

---

## 🎯 Executive Overview

The MIX POINT financial engine provides enterprise-grade accounting and treasury controls for co-working spaces. It replaces simplistic single-balance assumptions with a **Dual Reconciliation Architecture**, guarantees data immutability with an **Append-Only General Ledger**, prevents duplicate transactions via **Idempotency**, and ensures strict consistency across physical cash and digital liquidity.

---

## 🏛️ Core Architectural Principles

### 1. Dual Reconciliation Architecture
Traditional POS systems frequently conflate digital payments (such as InstaPay or bank wires) with physical cash inside the register. MIX POINT strictly separates them into two independent tracking domains that aggregate into Total Treasury Funds:

$$\mathbf{Total\ Treasury\ Funds} = \mathbf{Physical\ Cash\ Drawer\ Balance} + \sum \mathbf{Digital\ Accounts}$$

```mermaid
flowchart TD
    subgraph Treasury["🏛️ Total Treasury Funds (EGP 1,305.00)"]
        direction TB
        subgraph Physical["💵 Physical Cash Drawer (EGP 1,060.00)"]
            P1["Opening Cash: 0.00"]
            P2["+ Cash Invoices: 990.00"]
            P3["+ Cash Deposits: 415.00"]
            P4["- Cash Withdrawals: 345.00"]
            P5["- Cash Expenses: 0.00"]
            P6["- Cash Refunds: 0.00"]
        end
        subgraph Digital["💳 Digital Payment Accounts (EGP 245.00)"]
            D1["InstaPay Account: 245.00"]
            D2["Bank Wire Transfers: 0.00"]
            D3["Credit/Debit Cards: 0.00"]
            D4["Digital Wallets: 0.00"]
        end
    end
```

### 2. Append-Only General Ledger (`financial_ledger`)
- Every financial event (invoice payment, expense, deposit, withdrawal, balance adjustment, void reversal) writes an immutable record.
- No direct `UPDATE` queries on historical financial totals.
- Every entry records a `balanceAfter` snapshot of running liquidity.
- All amounts are stored as non-negative floats, while flow is defined by the `direction` column (`IN`, `OUT`, `NEUTRAL`).

### 3. Customer Prepayment & Balance Guardrails
- Customer wallet balances can **never be negative** ($Balance \ge 0$).
- When customer balance is applied toward an invoice, it reduces the outstanding invoice amount without injecting fake external cash into the treasury.
- Adjustments to customer balances always record an audit event and a `CUSTOMER_BALANCE_ADJUSTMENT` ledger entry.

---

## 📊 Key Financial Metric Definitions

| Metric Name | Arabic Label | Definition & Formula |
| :--- | :--- | :--- |
| **Total Billed Revenue** | إجمالي الإيرادات المصدرة | Sum of `totalAmount` across all non-void invoices ($\sum \text{invoices.totalAmount}$). |
| **Total Collected** | إجمالي المبالغ المحصلة | Sum of all actual payments ($\sum \text{invoice\_payments.amount}$). |
| **Cash Collected** | إيرادات الكاش | Payments where `paymentMethod = 'Cash'`. |
| **InstaPay Collected** | إيرادات إنستا باي | Payments where `paymentMethod = 'InstaPay'`. |
| **Other Digital** | طرق دفع أخرى | Payments via Bank Transfer, Card, or Digital Wallets. |
| **Outstanding Amount**| المبالغ المستحقة | Total unpaid invoice balances ($\text{Total Billed} - \text{Total Collected}$). |
| **Total Expenses** | إجمالي المصروفات | Sum of approved operational expenses ($\sum \text{expenses.amount}$). |
| **Net Financial Result**| صافي الإيرادات | $\text{Total Collected} - \text{Total Expenses}$. |
| **Physical Cash Drawer**| رصيد الخزينة النقدي | $\text{Opening Cash} + \text{Cash In} - \text{Cash Out}$. |
| **Total Treasury Funds**| إجمالي أموال المنشأة | $\text{Physical Cash Drawer} + \text{Total Digital Balances}$. |

---

## 🔄 End-to-End Payment Flows

### Flow 1: Customer Check-Out with Cash Payment
1. Reception scans member barcode.
2. `server.js` computes time cost + orders + Wi-Fi - discounts.
3. In atomic transaction:
   - Sets session status to `'completed'`.
   - Inserts record into `invoices` with `paymentStatus = 'paid'`.
   - Inserts record into `invoice_payments` (`paymentMethod = 'Cash'`).
   - Inserts record into `financial_ledger` (`entryType = 'INVOICE_PAYMENT'`, `direction = 'IN'`).
   - Increments physical cash drawer balance.
4. Triggers silent thermal print and sends WhatsApp invoice summary.

### Flow 2: Customer Check-Out with InstaPay
1. Customer transfers amount via InstaPay and displays the transaction reference.
2. Cashier inputs the reference number into the checkout modal.
3. In atomic transaction:
   - Sets session status to `'completed'`.
   - Inserts record into `invoices` with `paymentStatus = 'paid'`.
   - Inserts record into `invoice_payments` (`paymentMethod = 'InstaPay'`, `referenceNumber = '...'`).
   - Inserts record into `financial_ledger` (`entryType = 'INVOICE_PAYMENT'`, `direction = 'IN'`, `paymentMethod = 'InstaPay'`).
   - Increments the **InstaPay Digital Balance** without affecting physical cash.
   - Increments **Total Treasury Funds**.

### Flow 3: Split Payment (Customer Balance + Cash)
1. Customer has an existing prepaid balance of 50.00 EGP.
2. Invoice total is 120.00 EGP.
3. Cashier applies 50.00 EGP from customer balance and collects 70.00 EGP in Cash:
   - Customer balance is debited by 50.00 EGP ($50 - 50 = 0.00$ EGP).
   - Balance payment record: 50.00 EGP (`paymentMethod = 'Customer Balance'`).
   - Cash payment record: 70.00 EGP (`paymentMethod = 'Cash'`).
   - Ledger records 70.00 EGP cash inflow (`direction = 'IN'`).
   - Ledger records 50.00 EGP balance settlement (`direction = 'NEUTRAL'`).

### Flow 4: Treasury Movement Cancellation & Reversal (إلغاء المعاملات والعكس المالي)
When a cashier or manager records a Cash In or Cash Out transaction by mistake:
1. User clicks **"إلغاء المعاملة"** in the Treasury Audit Trail.
2. Confirmation modal prompts for:
   - Required reason for cancellation (`cancelReason`).
   - Supervisor identifier (`cancelledBy`).
   - Optional PIN / authorization check.
3. In a single atomic transaction:
   - The original transaction in `cash_drawer_ops` is preserved and updated:
     `status = 'cancelled'`, `cancelledAt = <ISO>`, `cancelledBy = <User>`, `cancelReason = <Reason>`, `reversalOpId = <RevId>`.
   - An offsetting **Reversal Movement** is inserted into `cash_drawer_ops`:
     - If original was `CASH_IN` (+), reversal is `CASH_IN_REVERSAL` (-).
     - If original was `CASH_OUT` (-), reversal is `CASH_OUT_REVERSAL` (+).
   - The original `financial_ledger` row is marked as `cancelled`, and a new balancing journal entry is posted (`transactionType = 'REVERSAL'`).
   - The drawer expected balance and running balance return to their previous values.
   - An audit record is logged into `audit_logs` (`action = 'CANCEL_TRANSACTION'`).
4. **Guards & Constraints:**
   - **Zero Deletion:** Records are never dropped from SQLite.
   - **No Duplicate Cancellations:** An already cancelled transaction rejects subsequent cancellation attempts.
   - **Closed Day Protection:** Transactions on closed business days cannot be cancelled unless the day is explicitly reopened.

---

## 🔒 Daily Financial Closing Workflow (`/api/finance/daily-closing`)

The daily financial closing guarantees complete reconciliation at the end of each operational shift:

```text
┌────────────────────────────────────────────────────────────────────────┐
│ 1. SYSTEM RETRIEVAL                                                    │
│    • Queries today's payments, expenses, deposits & withdrawals.       │
│    • Expected Cash = Opening + Cash In - Cash Out                      │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 2. PHYSICAL COUNTING                                                   │
│    • Cashier performs physical cash count in register.                 │
│    • Cashier inputs Actual Cash into the Daily Closing interface.      │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 3. DISCREPANCY RECONCILIATION                                          │
│    • Variance = Actual Cash - Expected Cash                            │
│    • Variance == 0  --> Balanced (متطابق)                              │
│    • Variance > 0   --> Surplus (فائض بالخزينة)                         │
│    • Variance < 0   --> Deficit (عجز بالخزينة)                          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 4. CLOSING ARCHIVE & REPORT                                            │
│    • Commits closing snapshot into `daily_closings` table.             │
│    • Prints formal 80mm financial closing audit receipt.               │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 🛡️ Idempotency & Fault-Tolerance

All financial mutation API endpoints support the `Idempotency-Key` HTTP header:
- Client generates a UUID v4 before submitting payment or drawer movement.
- Express middleware checks `idempotency_keys` table.
- If request was already processed, immediately returns stored HTTP status and response payload.
- Protects against double-billing due to unstable Wi-Fi, accidental double-clicks, or browser refreshes.

