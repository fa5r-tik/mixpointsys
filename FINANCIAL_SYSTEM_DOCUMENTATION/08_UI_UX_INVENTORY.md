# MIX POINT POS — Comprehensive Financial UI/UX Component Inventory

> **Document ID:** `08_UI_UX_INVENTORY`  
> **Classification:** Technical Reference / UI-UX Component Specification  
> **Target Audience:** Frontend Developers, UI/UX Designers, Product Managers  
> **Status:** Fully Audited & Grounded in Live Source Code  
> **Primary Source Files:**  
> - [`public/index.html`](file:///e:/proj/mix%20point/public/index.html) (Lines 1180–1950)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (Lines 4430–7000)  
> - [`public/style.css`](file:///e:/proj/mix%20point/public/style.css)

---

## 1. Executive Metric Strip (7 Top KPI Cards)

Located inside `#finOverviewKpiGrid` at the top of the financial workspace ([index.html#L1220-L1295](file:///e:/proj/mix%20point/public/index.html#L1220-L1295)). Data populated via `renderFinancialKpis()` ([app.js#L4450-L4520](file:///e:/proj/mix%20point/public/app.js#L4450-L4520)).

```
+-----------------------------------------------------------------------------------------------------------------------------+
|                                              EXECUTIVE FINANCIAL KPI STRIP                                                  |
+---------------+---------------+---------------+---------------+---------------+---------------+-----------------------------+
|    CARD 1     |    CARD 2     |    CARD 3     |    CARD 4     |    CARD 5     |    CARD 6     |           CARD 7            |
|  Total Billed |Total Collected|  Cash Revenue |InstaPay Rev.  |  Outstanding  |Total Expenses |     Net Operating Rev.      |
|  إجمالي الفواتير |إجمالي المحصل  |  إيرادات الكاش| إيرادات إنستاباي|المبالغ المستحقة|  المصروفات    |       صافي الإيرادات         |
| 1,235.00 EGP  | 1,235.00 EGP  |  990.00 EGP   |  245.00 EGP   |   0.00 EGP    |   0.00 EGP    |        1,235.00 EGP         |
| 180 Invoices  | Net Collections| Drawer Inflow| IPN Transfer  | 0 Unsettled   | 0 Entries     | Collected Less Expenses     |
+---------------+---------------+---------------+---------------+---------------+---------------+-----------------------------+
```

| # | Card DOM ID | Subtitle DOM ID | Arabic Label | Color Accent | Formula / Binding |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | `finKpiBilled` | `finKpiCount` | إجمالي الإيرادات المفوترة | Slate/Blue (`text-slate-800`) | `summary.totalBilled` (Total invoices issued) |
| 2 | `finKpiPaid` | `finKpiCollectedSub` | إجمالي المبالغ المحصلة | Emerald Green (`text-emerald-700`) | `summary.totalCollected` (Gross collected) |
| 3 | `finKpiCash` | `finKpiCashSub` | إيرادات الكاش النقدي | Amber/Orange (`text-amber-700`) | `summary.cashRevenue` (Cash net of refunds) |
| 4 | `finKpiInstapay` | `finKpiInstapaySub`| إيرادات إنستا باي | Purple (`text-purple-700`) | `summary.instapayRevenue` (IPN collections) |
| 5 | `finKpiOutstanding`| `finKpiOutstandingSub`| الفواتير والمبالغ المستحقة | Rose Red (`text-rose-700`) | `summary.totalOutstanding` (Active debt) |
| 6 | `finKpiExpenses`| `finKpiExpensesSub`| المصروفات التشغيلية | Gray/Rose (`text-rose-600`) | `summary.totalExpenses` (Disbursed costs) |
| 7 | `finKpiNetRevenue` | `finKpiNetRevenueSub` | صافي الإيرادات التشغيلية | Cyan/Emerald (`text-emerald-800`)| `summary.netRevenue` (Net Collected - Expenses) |

---

## 2. Global Period & Advanced Filtering Controls

Located above the KPI strip ([index.html#L1190-L1215](file:///e:/proj/mix%20point/public/index.html#L1190-L1215)). Managed by `selectFinQuickRange()` and `debounceFinSearch()` ([app.js#L4380-L4445](file:///e:/proj/mix%20point/public/app.js#L4380-L4445)).

### 2.1. Quick Preset Pills (`#finPeriodPills`)
Interactive pill buttons allowing 1-click temporal changes. Active button receives `.bg-blue-600.text-white`:
1. **اليوم (Today):** `data-range="today"`
2. **أمس (Yesterday):** `data-range="yesterday"`
3. **آخر 7 أيام (Last 7 Days):** `data-range="last7days"`
4. **آخر 30 يوم (Last 30 Days):** `data-range="last30days"`
5. **هذا الأسبوع (This Week):** `data-range="thisWeek"` (Saturday to Today)
6. **هذا الشهر (This Month):** `data-range="thisMonth"`
7. **الشهر السابق (Previous Month):** `data-range="lastMonth"`

### 2.2. Filter Inputs Inventory

| DOM ID | Element Type | Default Value | Trigger Event | Bound Filter Property |
| :--- | :--- | :--- | :--- | :--- |
| `finRangeSelect` | `<select>` | `'today'` | `onchange` | `currentFinFilter.range` |
| `finCustomDateGroup` | `<div>` (Collapsible)| Hidden | Visibility toggle | Container for single date |
| `finCustomDateInput` | `<input type="date">`| Today's Date | `onchange` | `currentFinFilter.customDate` |
| `finCustomRangeGroup`| `<div>` (Collapsible)| Hidden | Visibility toggle | Container for custom range |
| `finStartDateInput` | `<input type="date">`| Empty | `onchange` | `currentFinFilter.startDate` |
| `finEndDateInput` | `<input type="date">`| Empty | `onchange` | `currentFinFilter.endDate` |
| `finSearchInput` | `<input type="text">`| Empty | `oninput` (300ms debounce)| `currentFinFilter.search` |
| `finMethodFilterSelect`| `<select>` | `'all'` | `onchange` | `currentFinFilter.paymentMethod` |
| `finStatusSelect` | `<select>` | `'all'` | `onchange` | `currentFinFilter.status` |
| `finExcludeTest` | `<input type="checkbox">`| `checked` (`1`) | `onchange` | `currentFinFilter.excludeTest` |

---

## 3. Financial Sub-Module Navigation (9 Tabs)

Container: `#financialsTabContent` ([index.html#L1300-L1750](file:///e:/proj/mix%20point/public/index.html#L1300-L1750)). Controlled via `switchFinSection(sectionKey)` ([app.js#L4750-L4830](file:///e:/proj/mix%20point/public/app.js#L4750-L4830)).

```mermaid
graph LR
    SubTabs[9 Navigation Tabs] --> S1[1. finSectionSummary: الملخص العام والرسوم]
    SubTabs --> S2[2. finSectionLedger: دفتر الأستاذ العام]
    SubTabs --> S3[3. finSectionInvoices: إدارة الفواتير]
    SubTabs --> S4[4. finSectionCashDrawer: إدارة الخزنة وحركة النقدية]
    SubTabs --> S5[5. finSectionFoodDrinks: إيرادات المشروبات والمأكولات]
    SubTabs --> S6[6. finSectionExpenses: المصروفات التشغيلية]
    SubTabs --> S7[7. finSectionDailyClosing: الإغلاق والتسوية اليومية]
    SubTabs --> S8[8. finSectionAudit: سجل الرقابة المالية]
    SubTabs --> S9[9. finSectionReports: التقارير والطباعة]
```

---

### Tab 1: الملخص والرسوم البيانية (`finSectionSummary`)
- **Visual Analytics:**
  - `#finHourlyRevenueChart`: Hourly cash and digital revenue distribution bars.
  - `#finDailyTrendChart`: Daily revenue vs. expense historical line chart.
  - `#finPaymentMethodsPie`: Circular breakdown of collections across Cash, InstaPay, Bank, Card.
- **Categorical Cards:**
  - Space Time Billing (`#finSummaryTimeRevenue`).
  - Internet / Wi-Fi Charges (`#finSummaryWifiRevenue`).
  - Food & Beverage Sales (`#finSummaryFoodRevenue`).
  - Commercial Discounts Granted (`#finSummaryDiscounts`).

---

### Tab 2: دفتر الأستاذ العام (`finSectionLedger`)
- **Table Container:** `#finLedgerTableContainer`, Table Body: `#finLedgerTableBody`
- **Columns (8):**
  1. التاريخ والوقت (`timestamp`)
  2. رقم المعاملة (`id`)
  3. نوع المعاملة (`transactionType`)
  4. العميل / الجهة (`customerName`)
  5. طريقة الدفع (`paymentMethod`)
  6. المدين / Debit (`direction == 'debit'`)
  7. الدائن / Credit (`direction == 'credit'`)
  8. إجراءات (`openFinTransactionDetails`)
- **Actions:** Export to CSV (`#btnExportLedgerCsv`), Print Ledger (`#btnPrintLedger`).

---

### Tab 3: إدارة الفواتير (`finSectionInvoices`)
- **Table Container:** `#finInvoicesTableContainer`, Table Body: `#finInvoicesTableBody`
- **Columns (9):**
  1. رقم الفاتورة (`invoiceNumber`)
  2. العميل (`customerName`)
  3. وقت الإصدار (`createdAt`)
  4. الإجمالي المفوتر (`billedAmount`)
  5. المدفوع (`paidAmount`)
  6. المستحق المتبقي (`outstandingAmount`)
  7. طريقة الدفع (`paymentMethod`)
  8. الحالة (`status`: Paid, Partial, Unpaid, Voided)
  9. إجراءات: زر سداد (`openRecordPaymentModal`), زر إلغاء (`openVoidInvoiceModal`), زر معاينة وطباعة (`printInvoiceThermal`).
- **Pagination Controls:** `#finInvoicesPrevBtn`, `#finInvoicesNextBtn`, `#finInvoicesPageIndicator`.

---

### Tab 4: إدارة الخزنة وحركة النقدية (`finSectionCashDrawer`)
Split into 3 primary UI regions:
1. **Liquidity Split Strip:**
   - Physical Cash Drawer Expected: `#drawerExpectedCashBalance`
   - Total Available Treasury Funds: `#drawerTotalTreasuryBalance`
   - InstaPay Balance: `#drawerInstapayBalance`
   - Other Digital Accounts: `#drawerOtherDigitalBalance`
2. **Drawer Operations Toolbar:**
   - Button: `btnSetOpeningBalance` (Opens Opening Float Modal)
   - Button: `btnAddCashMovement` (Opens Cash In / Cash Out Modal)
3. **Treasury Audit Trail Table (`#treasuryAuditTableBody`):**
   - Displays combined Cash and Non-Cash movements with running balances.
   - Filter dropdown: `#treasuryAuditAccountFilter` (`all`, `cash`, `instapay`, `bank_transfer`, `card`, `vodafone_cash`).

---

### Tab 5: إيرادات المشروبات والمأكولات (`finSectionFoodDrinks`)
- **KPI Metrics:**
  - Total F&B Sales (`#foodTotalBilledRevenue`)
  - Net Collected F&B (`#foodNetCollectedRevenue`)
  - Total Items Sold (`#foodTotalItemsSold`)
  - Voided Orders (`#foodCancelledOrdersCount`)
- **Item Breakdown Table (`#foodItemsTableBody`):**
  - Item name, category, units sold, unit price, total volume.

---

### Tab 6: المصروفات التشغيلية (`finSectionExpenses`)
- **Toolbar:** Button `btnAddExpenseModal` (Dispatches `#addExpenseModal`).
- **Category Filter:** `#expenseCategoryFilter` (All, Supplies, Maintenance, Utilities, Raw Materials, Salaries, Other).
- **Expenses Table (`#expensesTableBody`):**
  - Date, Category, Title, Disbursed Amount, Payment Channel, Drawer Deducted (`paidFromDrawer`), Operator, Actions (Cancel Expense).

---

### Tab 7: الإغلاق والتسوية اليومية (`finSectionDailyClosing`)
- **Operating Date Picker:** `#closingDatePicker`
- **Real-Time Preview Strip:**
  - Expected Physical Cash (`#closingPreviewExpectedCash`)
  - Total Billed Today (`#closingPreviewTotalBilled`)
  - Net Collections (`#closingPreviewNetCollected`)
  - Digital Accounts Breakdown (`#closingPreviewDigitalGrid`)
- **Physical Cash Count Form:**
  - Input: `#closingActualCashInput`
  - Computed Variance Badge: `#closingVarianceBadge` (Surplus, Deficit, or Matched)
  - Justification Textarea: `#closingVarianceNotes` (Mandatory if variance != 0)
  - Checkbox: `#closingRecordAdjustmentCheck` (Automatically post ledger adjustment)
- **Submit Button:** `#btnSubmitDailyClosing`
- **Historical Closings Drawer:** `#closingHistoryTableBody` with Reopen trigger (`openReopenClosingModal`).

---

## 4. Financial Modals Specification (5 Modals)

### 4.1. Record Payment Modal (`#recordPaymentModal`)
- **Purpose:** Settle unpaid or partially paid invoices with single or multi-tender split payments.
- **Trigger:** `window.openRecordPaymentModal(invoiceId)` ([app.js#L6620](file:///e:/proj/mix%20point/public/app.js#L6620))
- **Key Elements:**
  - Invoice Header: `#payModalInvoiceId`, Remaining Debt: `#payModalRemainingAmount`
  - Tender Mode Selector: Radio `#payModeSingle` vs `#payModeSplit`
  - Single Mode Inputs: `#payAmountInput`, `#payMethodSelect`, `#payRefInput`
  - Split Mode Container: `#splitPaymentsRowsContainer` with dynamic row addition (`#btnAddSplitRow`)
  - Split Row Template: `.split-amount-input`, `.split-method-select`, `.split-ref-input`, `.btn-remove-split`
  - Error Alert: `#payModalAlert`
  - Submit Button: `#btnSubmitPayment`

---

### 4.2. Void Invoice Modal (`#voidInvoiceModal`)
- **Purpose:** Cancel an invoice and process obligatory refunds for settled amounts.
- **Trigger:** `window.openVoidInvoiceModal(invoiceId)` ([app.js#L6812](file:///e:/proj/mix%20point/public/app.js#L6812))
- **Key Elements:**
  - Warning Banner: `#voidModalWarningText`
  - Refund Section: `#voidRefundSection` (Shown only if `paidAmount > 0`)
  - Checkbox: `#voidAllowRefundCheck` ("أؤكد استرداد المبالغ المسددة للعميل")
  - Mandatory Reason: `#voidReasonInput`
  - Submit Button: `#btnSubmitVoid`

---

### 4.3. Cash Drawer Operation Modal (`#cashDrawerOpModal`)
- **Purpose:** Register opening balance float, manual cash in (deposits), or cash out (withdrawals).
- **Trigger:** `window.openCashDrawerModal(opType)` ([app.js#L5250](file:///e:/proj/mix%20point/public/app.js#L5250))
- **Key Elements:**
  - Operation Type Input: `#cashOpTypeInput` (`OPENING_BALANCE`, `CASH_IN`, `CASH_OUT`)
  - Amount: `#cashOpAmountInput`
  - Category: `#cashOpCategorySelect`
  - Reason / Notes: `#cashOpReasonInput`
  - Submit Button: `#btnSubmitCashOp`

---

### 4.4. Reopen Closing Modal (`#reopenClosingModal`)
- **Purpose:** Unlock a closed business day to allow adjustments and revisions.
- **Trigger:** `window.openReopenClosingModal(closingId)` ([app.js#L5920](file:///e:/proj/mix%20point/public/app.js#L5920))
- **Key Elements:**
  - Closed Record Header: `#reopenClosingDateLabel`
  - Mandatory Justification: `#reopenClosingReasonInput`
  - Submit Button: `#btnSubmitReopenClosing`

---

### 4.5. Transaction Details Modal (`#finTransactionDetailsModal`)
- **Purpose:** Display complete audit receipt, customer profile, itemized items, and pricing breakdown for any ledger or invoice row.
- **Trigger:** `window.openFinTransactionDetails(txOrInvoiceId)` ([app.js#L6400](file:///e:/proj/mix%20point/public/app.js#L6400))
- **Key Elements:**
  - Receipt Container: `#finTxDetailsContent`
  - Thermal Print Trigger: `#btnPrintTxThermal`

---

## 5. UI/UX Strengths & Usability Gaps

### 5.1. Verified Strengths:
1. **Clean Visual Hierarchy:** The 7-card executive strip at the top gives instantaneous visibility into billed revenue, actual cash in till, digital funds, and outstanding debts.
2. **Clear Color Semantics:**
   - Emerald Green for cash collections and positive balance.
   - Purple for InstaPay IPN payments.
   - Rose/Red for expenses, unpaid debt, and voided bills.
3. **Contextual Safeguards:** Buttons disable with loading spinners (`⏳ جاري المعالجة...`) during AJAX writes, preventing double-submission.
4. **Split-Payment Feedback:** Live sum calculator alerts cashiers immediately if split tender amounts fail to match the invoice remainder.

### 5.2. Usability Gaps & Refactoring Opportunities:
1. **Horizontal Tab Overload on Mobile:** 9 sub-tabs require horizontal scrolling on screens narrower than $1024\text{px}$. A dropdown selector or grouped accordion is recommended for mobile devices.
2. **Redundant Date Inputs:** Date inputs exist both in the global header and within specific sub-tabs (e.g., `#closingDatePicker` vs `#finCustomDateInput`), causing occasional user confusion regarding which picker takes precedence.
3. **Lack of Instant CSV Export on Invoices Table:** While the General Ledger tab has a direct CSV export button, the Invoices tab lacks a one-click CSV export.

