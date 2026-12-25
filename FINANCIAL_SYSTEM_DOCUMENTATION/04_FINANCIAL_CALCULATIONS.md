# MIX POINT POS — Comprehensive Financial Calculations & Algorithmic Specifications

> **Document ID:** `04_FINANCIAL_CALCULATIONS`  
> **Classification:** Technical Reference / Mathematical Specification  
> **Target Audience:** Financial Software Engineers, Backend Developers, Financial Auditors  
> **Status:** Fully Audited & Grounded in Source Code  
> **Primary Source Files:**  
> - [`db.js`](file:///e:/proj/mix%20point/db.js) (Lines 619–780, 2716–2910, 3793–4350, 4637–4780, 1669–1799)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (Lines 4430–4470, 4520–4600)

---

## 1. Overview & Mathematical Principles

The MIX POINT financial engine enforces strict separation between:
1. **Accrual / Billing Accounting:** Billed revenue recognized at the moment an invoice is generated (`invoices.createdAt`).
2. **Cash / Collection Accounting:** Realized cash and digital inflows recognized when payments settle (`financial_ledger.createdAt` / `invoice_payments.paidAt`).
3. **Physical Drawer Accounting:** Physical bank notes held in the physical cash drawer float.
4. **Digital Liquidity Accounting:** Electronic funds held in external bank and mobile accounts (InstaPay, Bank Accounts, Card Settlement Portals, Vodafone Cash).

### Global Arithmetic Rules:
- **Precision:** All monetary amounts are computed in Egyptian Pounds (EGP) with double-precision floating-point arithmetic and clamped to two decimal places:
  $$\text{round2}(x) = \frac{\operatorname{round}((x + \varepsilon) \times 100)}{100}$$
  In code: `Math.round(val * 100) / 100` ([db.js#L2816](file:///e:/proj/mix%20point/db.js#L2816)).
- **Epsilon Tolerance:** Due to floating-point representation, debt checks utilize an epsilon threshold of $0.009\text{ EGP}$ or $0.001\text{ EGP}$ ([db.js#L2755](file:///e:/proj/mix%20point/db.js#L2755), [db.js#L2364](file:///e:/proj/mix%20point/db.js#L2364)).

---

## 2. Temporal & Date Boundary Calculations

Date filtering is managed centrally by `resolveFinancialDateFilter(options)` ([db.js#L619-L780](file:///e:/proj/mix%20point/db.js#L619-L780)).

### 2.1. Egyptian Week Calculation
Unlike western calendars where Monday or Sunday starts the week, Egyptian business practice defines **Saturday** as the first day of the operating week:
```javascript
// db.js Lines 745-748
const dow = now.getDay(); // Sunday=0, Monday=1, ..., Saturday=6
const daysSinceSaturday = (dow + 1) % 7; 
const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceSaturday, 0, 0, 0, 0);
const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
```
$$\text{daysSinceSaturday} = (\text{DayOfWeek} + 1) \bmod 7$$

### 2.2. Preset Boundary Definitions

| Preset Key | Start Boundary ($t_{\text{start}}$) | End Boundary ($t_{\text{end}}$) | Business Date Scope |
| :--- | :--- | :--- | :--- |
| `today` | Current calendar day `00:00:00.000` | Current calendar day `23:59:59.999` | Single current day |
| `yesterday` | Preceding calendar day `00:00:00.000` | Preceding calendar day `23:59:59.999` | Single preceding day |
| `last7days` | Today $- 6$ days `00:00:00.000` | Today `23:59:59.999` | 7 contiguous calendar days |
| `last30days` | Today $- 29$ days `00:00:00.000` | Today `23:59:59.999` | 30 contiguous calendar days |
| `thisWeek` | Most recent Saturday `00:00:00.000` | Current day `23:59:59.999` | Saturday through today |
| `thisMonth` | 1st day of current month `00:00:00.000` | Last day of current month `23:59:59.999` | Complete calendar month |
| `lastMonth` | 1st day of preceding month `00:00:00.000`| Last day of preceding month `23:59:59.999`| Full prior calendar month |
| `customDate` | Specific date `00:00:00.000` | Specific date `23:59:59.999` | Single specified day |
| `customRange`| Start date `00:00:00.000` | End date `23:59:59.999` | Arbitrary custom window |

---

## 3. Core Financial Metrics Catalog & Formulas

All 23 metrics returned by `getFinancialSummary()` ([db.js#L2716-L2910](file:///e:/proj/mix%20point/db.js#L2716-L2910)):

### 3.1. Total Revenue / Total Billed ($R_{\text{billed}}$)
- **Concept:** Cumulative gross value of all commercial obligations generated in the period, net of voided bills.
- **Formula:**
  $$R_{\text{billed}} = \sum_{i \in \text{Invoices}} \begin{cases} \text{billedAmount}_i & \text{if } \text{status}_i \notin \{\text{'voided'}, \text{'void'}\} \\ 0 & \text{otherwise} \end{cases}$$
- **SQL Implementation:** [db.js#L2757](file:///e:/proj/mix%20point/db.js#L2757)
  ```sql
  COALESCE(SUM(CASE WHEN status != 'voided' AND status != 'void' THEN billedAmount ELSE 0 END), 0)
  ```

---

### 3.2. Total Collected (Gross) ($C_{\text{gross}}$)
- **Concept:** Total payments physically or digitally tendered in the period, irrespective of invoice issue date.
- **Formula:**
  $$C_{\text{gross}} = \sum_{t \in \text{Ledger}} \text{amount}_t \quad \text{where } \text{type}_t = \text{'PAYMENT\_RECEIVED'} \land \text{status}_t = \text{'posted'}$$
- **Code Implementation:** [db.js#L2803-L2807](file:///e:/proj/mix%20point/db.js#L2803-L2807)

---

### 3.3. Total Refunds ($R_{\text{refunds}}$)
- **Concept:** Total cash or digital reversals granted to customers in the period.
- **Formula:**
  $$R_{\text{refunds}} = \sum_{t \in \text{Ledger}} \text{amount}_t \quad \text{where } \text{type}_t = \text{'REFUND\_ISSUED'} \land \text{status}_t = \text{'posted'}$$
- **Code Implementation:** [db.js#L2808-L2812](file:///e:/proj/mix%20point/db.js#L2808-L2812)

---

### 3.4. Net Collected ($C_{\text{net}}$)
- **Concept:** Actual retained funds received from customer settlements.
- **Formula:**
  $$C_{\text{net}} = C_{\text{gross}} - R_{\text{refunds}}$$
- **Code Implementation:** [db.js#L2821](file:///e:/proj/mix%20point/db.js#L2821)
  ```javascript
  const netCollected = Math.round((grossCollected - totalRefunds) * 100) / 100;
  ```

---

### 3.5. Payment Methods Breakdown (Per-Channel Formula)
For each channel $m \in \{\text{cash}, \text{instapay}, \text{bank\_transfer}, \text{card}, \text{vodafone\_cash}, \text{balance}, \text{other}\}$:
$$C_{\text{gross}}^{(m)} = \sum \text{amount} \quad (\text{type} = \text{'PAYMENT\_RECEIVED'} \land \text{channel} = m)$$
$$R_{\text{refunds}}^{(m)} = \sum \text{amount} \quad (\text{type} = \text{'REFUND\_ISSUED'} \land \text{channel} = m)$$
$$C_{\text{net}}^{(m)} = C_{\text{gross}}^{(m)} - R_{\text{refunds}}^{(m)}$$

- **Cash Revenue:** $C_{\text{net}}^{(\text{cash})}$ ([db.js#L2822](file:///e:/proj/mix%20point/db.js#L2822))
- **InstaPay Revenue:** $C_{\text{net}}^{(\text{instapay})}$ ([db.js#L2823](file:///e:/proj/mix%20point/db.js#L2823))
- **Bank Transfer Revenue:** $C_{\text{net}}^{(\text{bank\_transfer})}$ ([db.js#L2824](file:///e:/proj/mix%20point/db.js#L2824))
- **Card POS Revenue:** $C_{\text{net}}^{(\text{card})}$ ([db.js#L2825](file:///e:/proj/mix%20point/db.js#L2825))
- **Vodafone Cash Revenue:** $C_{\text{net}}^{(\text{vodafone\_cash})}$ ([db.js#L2826](file:///e:/proj/mix%20point/db.js#L2826))
- **Other Payment Methods Revenue:**
  $$C_{\text{other}} = C_{\text{net}}^{(\text{bank\_transfer})} + C_{\text{net}}^{(\text{vodafone\_cash})} + C_{\text{net}}^{(\text{card})} + C_{\text{net}}^{(\text{balance})} + C_{\text{net}}^{(\text{other})}$$
  ([db.js#L2828-L2830](file:///e:/proj/mix%20point/db.js#L2828-L2830))

---

### 3.6. Total Outstanding Debt ($D_{\text{outstanding}}$)
- **Concept:** Unpaid debt remaining on all active invoices issued within the selected window.
- **Formula:**
  $$D_{\text{outstanding}} = \sum_{i \in \text{Invoices}} \begin{cases} \text{outstandingAmount}_i & \text{if } \text{status}_i \notin \{\text{'voided'}, \text{'void'}\} \\ 0 & \text{otherwise} \end{cases}$$
- **SQL Implementation:** [db.js#L2759](file:///e:/proj/mix%20point/db.js#L2759)

---

### 3.7. Total Operational Expenses ($E_{\text{total}}$)
- **Concept:** Sum of all recorded operational disbursements in the selected period.
- **Formula:**
  $$E_{\text{total}} = \sum_{e \in \text{Expenses}} \text{amount}_e \quad \text{where } \text{status}_e = \text{'active'}$$
- **Code Implementation:** [db.js#L2842](file:///e:/proj/mix%20point/db.js#L2842)
- **Drawer vs. External Expenses:**
  $$E_{\text{cash\_drawer}} = \sum \text{amount}_e \quad (\text{paymentMethod} = \text{'cash'} \land \text{paidFromDrawer} = 1)$$
  $$E_{\text{non\_cash}} = \sum \text{amount}_e \quad (\text{paymentMethod} \ne \text{'cash'} \lor \text{paidFromDrawer} = 0)$$
  ([db.js#L2843-L2844](file:///e:/proj/mix%20point/db.js#L2843-L2844))

---

### 3.8. Net Operating Revenue ($R_{\text{net}}$)
- **Concept:** Bottom-line cash result realized after subtracting operational expenses from collected customer funds.
- **Formula:**
  $$R_{\text{net}} = C_{\text{net}} - E_{\text{total}}$$
- **Code Implementation:** [db.js#L2852](file:///e:/proj/mix%20point/db.js#L2852)
  ```javascript
  const netRevenue = Math.round((netCollected - totalExpenses) * 100) / 100;
  ```

---

### 3.9. Net Billed Revenue ($R_{\text{net\_billed}}$)
- **Concept:** Accrual profitability metric comparing total bills generated against operational expenses.
- **Formula:**
  $$R_{\text{net\_billed}} = R_{\text{billed}} - E_{\text{total}}$$
- **Code Implementation:** [db.js#L2853](file:///e:/proj/mix%20point/db.js#L2853)

---

### 3.10. Revenue Streams Breakdown
Invoices dissect line items into three revenue categories ([db.js#L2762-L2764](file:///e:/proj/mix%20point/db.js#L2762-L2764)):
1. **Space Time Revenue:** $R_{\text{time}} = \sum \text{timeCost}_i$
2. **Wi-Fi Voucher Revenue:** $R_{\text{wifi}} = \sum \text{wifiFee}_i$
3. **Food & Drinks Revenue:** $R_{\text{orders}} = \sum \text{ordersTotal}_i$
4. **Discounts Granted:** $R_{\text{discounts}} = \sum \text{discount}_i$

Identity Check:
$$R_{\text{billed}} = R_{\text{time}} + R_{\text{wifi}} + R_{\text{orders}} - R_{\text{discounts}}$$

---

## 4. Treasury & Drawer Balance Formulas

Implemented in `getCashDrawerState()` ([db.js#L3793-L4350](file:///e:/proj/mix%20point/db.js#L3793-L4350)):

### 4.1. Physical Cash Drawer Expected Balance ($B_{\text{cash}}$)
The physical drawer float is governed by an exact ledger equality:
$$B_{\text{cash}} = B_{\text{opening}} + C_{\text{cash\_payments}} + D_{\text{cash\_in}} - R_{\text{cash\_refunds}} - W_{\text{cash\_out}} - E_{\text{cash\_drawer}} + A_{\text{adjustments}}$$

Where:
- $B_{\text{opening}}$: Starting drawer float recorded for the business day ([db.js#L3834](file:///e:/proj/mix%20point/db.js#L3834)).
- $C_{\text{cash\_payments}}$: Cash payments received on invoices ([db.js#L3860](file:///e:/proj/mix%20point/db.js#L3860)).
- $D_{\text{cash\_in}}$: Manual cash deposits into drawer (`opType = 'CASH_IN'`) ([db.js#L3878](file:///e:/proj/mix%20point/db.js#L3878)).
- $R_{\text{cash\_refunds}}$: Cash returned to customers on voided invoices ([db.js#L3863](file:///e:/proj/mix%20point/db.js#L3863)).
- $W_{\text{cash\_out}}$: Cash withdrawals taken from drawer (`opType = 'CASH_OUT'`) ([db.js#L3880](file:///e:/proj/mix%20point/db.js#L3880)).
- $E_{\text{cash\_drawer}}$: Expenses disbursed directly from drawer cash ([db.js#L3901](file:///e:/proj/mix%20point/db.js#L3901)).
- $A_{\text{adjustments}}$: Cumulative variance adjustments from manual counting (`opType = 'CASH_ADJUSTMENT'`) ([db.js#L3882](file:///e:/proj/mix%20point/db.js#L3882)).

---

### 4.2. Total Digital Funds ($B_{\text{digital}}$)
Aggregates non-physical accounts settled in the period:
$$B_{\text{digital}} = B_{\text{instapay}} + B_{\text{bank}} + B_{\text{card}} + B_{\text{wallets}} + B_{\text{other\_digital}}$$
([db.js#L4040](file:///e:/proj/mix%20point/db.js#L4040))

---

### 4.3. Total Available Treasury Funds ($B_{\text{treasury}}$)
Unifies physical and digital liquidity into a single enterprise balance:
$$B_{\text{treasury}} = B_{\text{cash}} + B_{\text{digital}}$$
([db.js#L4302](file:///e:/proj/mix%20point/db.js#L4302))

```javascript
// db.js Line 4302
const totalTreasuryFunds = Math.round((physicalCashBalance + totalDigitalFunds) * 100) / 100;
```

---

### 4.4. Cash Count Variance ($V_{\text{cash}}$)
When a cashier or manager counts physical bills in the drawer:
$$V_{\text{cash}} = \text{CountedPhysicalCash} - B_{\text{cash\_expected}}$$
- If $V_{\text{cash}} = 0$: Perfect balance (متطابق تماماً).
- If $V_{\text{cash}} > 0$: Cash surplus (فائض نقدي).
- If $V_{\text{cash}} < 0$: Cash deficit / shortage (عجز نقدي).

---

## 5. Daily Closing Aggregations & Snapshotting

In `getDailyClosingPreview()` and `submitDailyClosing()` ([db.js#L4637-L4850](file:///e:/proj/mix%20point/db.js#L4637-L4850)):

```mermaid
graph TD
    A[Daily Invoices & Payments] --> C[Closing Preview Engine]
    B[Cash Drawer Ops & Counts] --> C
    D[Expenses Table] --> C
    C --> E[Expected Cash Balance]
    C --> F[Digital Reconciliation: InstaPay, Bank, Card]
    C --> G[Net Revenue Calculation]
    E & F & G --> H[submitDailyClosing Transaction]
    H --> I[INSERT daily_closings Record]
    H --> J[Persist snapshotJson & digitalReconciliationJson]
```

At closing time, all sub-balances, counts, and discrepancies are locked into a persistent JSON snapshot (`snapshotJson` and `digitalReconciliationJson`) in the `daily_closings` table to ensure that retroactive modifications do not distort historical close reports.

