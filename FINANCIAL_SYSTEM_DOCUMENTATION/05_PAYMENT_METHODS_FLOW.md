# MIX POINT POS — Payment Methods Architecture & Transaction Lifecycles

> **Document ID:** `05_PAYMENT_METHODS_FLOW`  
> **Classification:** Technical Reference / Transaction Flow Specification  
> **Target Audience:** Full-Stack Engineers, Payment Systems Integrators, Financial Auditors  
> **Status:** Fully Audited & Grounded in Source Code  
> **Primary Source Files:**  
> - [`db.js`](file:///e:/proj/mix%20point/db.js) (Lines 907–955, 2354–2560, 2562–2650, 2913–3050)  
> - [`server.js`](file:///e:/proj/mix%20point/server.js) (Lines 2726–2825, 3328–3440)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (Lines 1775–1818, 6700–6810)

---

## 1. Supported Payment Methods Taxonomy

The MIX POINT financial engine classifies all inbound collections into seven discrete payment channels. Method identifiers undergo strict canonicalization via `normalizePaymentMethod()` ([db.js#L907-L920](file:///e:/proj/mix%20point/db.js#L907-L920)).

| Canonical Key | Arabic UI Label | Aliases & Raw String Inputs Handled | Physical Drawer Impact | Treasury Impact |
| :--- | :--- | :--- | :---: | :---: |
| `cash` | 💵 كاش نقدي (Cash) | `cash`, `كاش`, `نقدي`, `نقدى`, `نقد` | **YES (+)** | **YES (+)** |
| `instapay` | ⚡ إنستا باي (InstaPay / IPN) | `instapay`, `insta_pay`, `insta-pay`, `insta`, `ipn`, `انستاباي`, `إنستاباي`, `انستا باي`, `إنستا باي`, `انستا`, `إنستا` | **NO** | **YES (+)** |
| `bank_transfer`| 🏛️ تحويل بنكي (Bank Wire) | `bank_transfer`, `bank_wire`, `bank-transfer`, `bank`, `banktransfer`, `wire`, `wire_transfer`, `تحويل بنكي`, `تحويل بنكى`, `تحويل`, `حساب بنكي`, `بنك` | **NO** | **YES (+)** |
| `card` | 💳 بطاقة بنكية (POS Card) | `card`, `cards`, `visa`, `mastercard`, `credit`, `debit`, `بطاقة`, `بطاقه`, `فيزا`, `ماستركارد`, `بطاقة ائتمان`, `مدى` | **NO** | **YES (+)** |
| `vodafone_cash`| 📱 محافظ إلكترونية (Wallets) | `vodafone_cash`, `vodafone`, `wallet`, `wallets`, `digital_wallet`, `orange_cash`, `etisalat_cash`, `we_pay`, `فودافون كاش`, `محفظة`, `اورانج كاش`, `وي باي` | **NO** | **YES (+)** |
| `balance` | 🪙 رصيد العميل (Customer Credit) | `balance`, `customer_balance`, `رصيد`, `رصيد عميل`, `رصيد العميل` | **NO** | **NO** (Internal Settlement) |
| `split` | 🔀 دفع مقسم (Multi-Tender) | `split`, `مقسم`, `متعدد` | **Per-Component** | **Per-Component** |
| `other` | 🌐 طرق أخرى (Other Accounts) | `other`, `أخرى`, `اخرى`, `غير ذلك` | **NO** | **YES (+)** |
| `unclassified` | ❓ غير مصنف (Unclassified) | `unknown`, `unclassified`, `غير مصنف`, `غير محدد`, empty/null | **NO** | **YES (+)** |

---

## 2. Canonical Payment Normalization Engine

Every API endpoint, service method, and search filter pipes tender strings through `normalizePaymentMethod`:

```javascript
// db.js Lines 907-920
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
```

---

## 3. End-to-End Payment Lifecycle

Payment events originate from two distinct user operations:
1. **Immediate Check-Out Settlement:** Triggered when closing a guest session at reception (`POST /api/customers/check-out`).
2. **Post-Invoice Settlement:** Triggered from the Financial Ledger or Invoices Table (`POST /api/financial/invoices/:id/pay`).

```mermaid
sequenceDiagram
    autonumber
    actor Cashier
    participant UI as Browser (app.js)
    participant Server as Express (server.js)
    participant DB as SQLite Engine (db.js)
    participant Ledger as financial_ledger
    participant Payments as invoice_payments
    participant Invoices as invoices
    participant Drawer as Physical Cash Drawer

    Cashier->>UI: Select Payment Method & Amount
    UI->>Server: POST /api/financial/invoices/:id/pay
    Server->>DB: recordPayment(invoiceId, options)
    activate DB
    Note over DB: Begin SQLite Transaction
    DB->>Invoices: Verify invoice exists & outstanding > 0
    DB->>DB: normalizePaymentMethod(method)

    alt Tender == Customer Balance
        DB->>DB: Verify customer.balance >= amount
        DB->>DB: Deduct amount from customer balance
    end

    DB->>Ledger: INSERT PAYMENT_RECEIVED (direction: CREDIT)
    DB->>Payments: INSERT invoice_payments (amount, method, bDate)
    DB->>Invoices: UPDATE paidAmount, outstandingAmount, status

    alt Method == 'cash'
        Note over DB,Drawer: Drawer Balance increases by amount
    else Method in ['instapay', 'bank', 'card', 'wallet']
        Note over DB: Digital Balances increase; Drawer untouched
    end

    Note over DB: Commit Transaction
    deactivate DB
    Server-->>UI: 200 OK (Payment Recorded)
    UI-->>Cashier: Display Success Badge & Update Strip
```

---

## 4. Single-Tender Payment Execution

Implemented in `recordPayment()` ([db.js#L2354-L2560](file:///e:/proj/mix%20point/db.js#L2354-L2560)):

### 4.1. Validation Rules:
1. **Invoice State:** Invoice must exist, not be voided, and have `outstandingAmount > 0.001`.
2. **Amount Ceiling:** Total paid amount cannot exceed outstanding debt:
   $$\text{PaymentAmount} \le \text{outstandingAmount} + 0.001$$
3. **Customer Balance Check:** If `paymentMethod === 'balance'`, customer's account credit must satisfy:
   $$\text{customer.balance} \ge \text{amount}$$

### 4.2. Atomic Database Operations (Wrapped in `executeTransaction`):
1. **Ledger Record (`financial_ledger`):**
   ```sql
   INSERT INTO financial_ledger (
     id, transactionType, direction, amount, customerId, sessionId, invoiceId,
     paymentMethod, referenceNumber, businessDate, operator, description, status,
     sourceModule, createdAt, isTest
   ) VALUES (
     :txnId, 'PAYMENT_RECEIVED', 'CREDIT', :amount, :customerId, :sessionId, :invoiceId,
     :method, :refNum, :bDate, :operator, :desc, 'posted', 'pos_checkout', :nowIso, :isTest
   );
   ```
2. **Payment Allocation Record (`invoice_payments`):**
   ```sql
   INSERT INTO invoice_payments (
     id, invoiceId, invoiceNumber, sessionId, customerId, ledgerId,
     amount, paymentMethod, referenceNumber, status, operator, notes,
     paidAt, businessDate, isTest, createdAt
   ) VALUES (
     :payId, :invoiceId, :invoiceNumber, :sessionId, :customerId, :txnId,
     :amount, :method, :refNum, 'completed', :operator, :notes,
     :nowIso, :bDate, :isTest, :nowIso
   );
   ```
3. **Invoice Status Resolution:**
   - If residual outstanding $\le 0.001$: `status = 'paid'`, `paidAt = nowIso`.
   - If residual outstanding $> 0.001$: `status = 'partially_paid'`.

---

## 5. Split-Tender Payment Architecture

When a bill is settled across multiple channels (e.g., $150\text{ EGP}$ invoice paid $100\text{ EGP}$ via InstaPay and $50\text{ EGP}$ in Cash), MIX POINT uses a multi-tender payload:

### 5.1. JSON Payload Specification:
```json
{
  "operator": "reception-desk",
  "notes": "Paid part cash part InstaPay",
  "payments": [
    {
      "amount": 100.00,
      "paymentMethod": "instapay",
      "referenceNumber": "IPN-984210"
    },
    {
      "amount": 50.00,
      "paymentMethod": "cash",
      "referenceNumber": null
    }
  ]
}
```

### 5.2. Split Processing Rules ([db.js#L2400-L2540](file:///e:/proj/mix%20point/db.js#L2400-L2540)):
1. **Integrity Summation:**
   $$\sum_{k=1}^{N} \text{payments}[k].\text{amount} \le \text{outstandingAmount} + 0.001$$
2. **Granular Ledger Posting:** Each element in `payments[]` creates an independent row in `financial_ledger` and `invoice_payments`.
3. **Invoice Payment Method Header:**
   - If all payment components share the same method, `invoices.paymentMethod` is set to that method.
   - If components differ, `invoices.paymentMethod` is set to `'split'`.
4. **Reconciliation Independence:**
   - The cash portion ($50\text{ EGP}$) immediately reflects in the **Physical Cash Drawer** expected balance.
   - The InstaPay portion ($100\text{ EGP}$) immediately reflects in the **InstaPay Account Balance**.
   - Both components appear chronologically in the **Treasury Audit Trail**.

---

## 6. Physical vs. Digital Liquidity Separation

A core financial guarantee of MIX POINT POS is the strict mathematical separation between physical bills and digital ledger balances:

```
+-------------------------------------------------------------------------------+
|                             TOTAL TREASURY FUNDS                             |
|                                (1,305.00 EGP)                                 |
+---------------------------------------+---------------------------------------+
|         PHYSICAL CASH DRAWER          |         DIGITAL & BANK ACCOUNTS       |
|             (1,060.00 EGP)            |              (245.00 EGP)             |
+---------------------------------------+---------------------------------------+
| • Opening Cash Float                  | • InstaPay Balance (245.00 EGP)       |
| • Cash Payments (+990.00 EGP)         | • Bank Wire Balance (0.00 EGP)        |
| • Cash Deposits (+415.00 EGP)         | • Card POS Balance (0.00 EGP)         |
| • Cash Withdrawals (-345.00 EGP)      | • Mobile Wallets (0.00 EGP)           |
| • Cash Operational Expenses           | • Customer Account Credits            |
| • Cash Refunds Issued                 | • Digital Disbursements               |
+---------------------------------------+---------------------------------------+
```

### Architectural Safeguard:
In `getCashDrawerState()` ([db.js#L3837-L3842](file:///e:/proj/mix%20point/db.js#L3837-L3842)):
```javascript
// Physical Cash Query - EXPLICITLY restricted to 'cash'
let ledWhere = "WHERE status = 'posted' AND paymentMethod = 'cash'";
```
Non-cash payments (`instapay`, `bank_transfer`, `card`, `vodafone_cash`) are mathematically barred from entering physical drawer calculations. They flow exclusively into digital account aggregates and total treasury funds.

---

## 7. Reversal & Voiding Flow

Invoices can be voided via `voidInvoice()` ([db.js#L2562-L2650](file:///e:/proj/mix%20point/db.js#L2562-L2650)).

### 7.1. Voiding Unpaid Invoices:
- If `paidAmount <= 0.001`:
  - `invoices.status` is set to `'voided'`.
  - `invoices.outstandingAmount` is set to `0`.
  - An offsetting entry `transactionType = 'INVOICE_VOIDED', direction = 'CREDIT'` is posted to `financial_ledger`.

### 7.2. Voiding Paid or Partially Paid Invoices:
- Requires explicit `allowRefund: true` flag.
- **Original-Tender Automatic Refund:**
  - Queries all completed payment records in `invoice_payments` for that invoice.
  - Generates a matching `REFUND_ISSUED` (`direction: 'DEBIT'`) entry for each payment component using its **original payment method**.
  - If a payment was made via `balance`, the customer's balance is automatically credited back:
    ```javascript
    // db.js Lines 2620-2622
    if (rMethod === 'balance') {
      balanceToRestore = Math.round((balanceToRestore + Number(p.amount)) * 100) / 100;
    }
    ```
  - If paid via `instapay`, an InstaPay refund is posted, adjusting InstaPay net collections and the Treasury Audit Trail without touching the physical cash drawer.

