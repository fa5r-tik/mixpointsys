# 01 — Frontend Architecture & Component Breakdown

## MIX POINT POS — Financial Management Interface Documentation

---

### 1. Overview & File Manifest

The client-side financial interface is implemented as a high-performance, vanilla JavaScript Single Page Application (SPA). It uses semantic HTML5, modern CSS3 with custom variables, and an event-driven architecture powered by Server-Sent Events (SSE) for live background updates.

| File Path | Size | Primary Responsibility |
| :--- | :---: | :--- |
| [`public/index.html`](file:///e:/proj/mix%20point/public/index.html) | ~235 KB | DOM layout, financial modal templates, 9-tab dashboard structure, SVG icons. |
| [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) | ~362 KB | Financial controllers, state management, AJAX fetchers, DOM renderers, event listeners. |
| [`public/style.css`](file:///e:/proj/mix%20point/public/style.css) | ~153 KB | Dark-mode theme, grid layouts, KPI badges, responsive breakpoints, equation strips. |
| [`public/preview.html`](file:///e:/proj/mix%20point/public/preview.html) | ~38 KB | Thermal receipt preview engine for 80mm ESC/POS thermal printers. |

---

### 2. Global State Management (`public/app.js`)

The financial interface maintains its reactive client state using global variables declared in [`public/app.js`](file:///e:/proj/mix%20point/public/app.js#L4640-L4660) and [`public/app.js`](file:///e:/proj/mix%20point/public/app.js#L5120-L5135):

```javascript
// Global Financial Filter & Pagination State
let currentFinRange = 'today';            // Active preset: today, yesterday, week, month, etc.
let currentFinFilter = null;              // Resolved date range object { range, startDate, endDate }
let currentFinStatusFilter = 'all';       // Invoice status: all, paid, partial, unpaid, voided
let currentFinMethodFilter = 'all';       // Payment method: all, cash, instapay, bank_transfer, card, etc.
let currentFinSearchQuery = '';           // Free-text search string
let currentFinPage = 1;                   // Invoices table current page
let finPageSize = 25;                     // Rows per page (25, 50, 100, 250)
let currentFinSubTab = 'invoices';        // Active sub-tab under #finSecTransactions: invoices | payments | ledger

// Treasury & Daily Closing State
let currentDrawerExpectedCash = 0;        // Cached expected physical cash balance
let currentClosingExpectedCash = 0;       // Cached expected cash for daily closing calculation
let currentCashDrawerMovements = [];      // In-memory unified treasury movements array
let currentTreasuryAccountFilter = 'all'; // Treasury account filter: all | cash | instapay | bank_transfer | cards_wallets
let currentTreasuryTypeFilter = 'all';    // Movement direction: all | IN | OUT | ADJUST
let currentFinTrendMode = 'day';          // Chart aggregation: day | week | month
```

---

### 3. User Navigation Journey & Hierarchy

The user opens the Financial Command Center by clicking the primary navigation button in the POS header:

1. **Launch**: Click `#btnOpenFinancialReport` (`📊 مركز العمليات والتقارير المالية`).
2. **Modal Reveal**: Removes `.hidden` from `#financialCenterModal`.
3. **Automatic Data Hydration**: Invokes `loadFinancialLedger()` which triggers parallel fetch requests:
   - `GET /api/financial/summary` -> Hydrates the Executive KPI Strip.
   - `GET /api/financial/invoices` -> Populates Invoices table.
   - `GET /api/financial/payments` -> Populates Payments table.
   - `GET /api/financial/ledger` -> Populates General Ledger journal table.
   - `GET /api/financial/cash-drawer` -> Hydrates Treasury & Cash Drawer balances.
4. **Tab Switching**: The user clicks any of the 9 navigation buttons in `#finModuleNav`. The function `switchFinSection(sectionKey)` hides all other sections and reveals only the target section (**Progressive Disclosure**).

```mermaid
flowchart TD
    MAIN[POS Main Reception View] -->|Click #btnOpenFinancialReport| MODAL[Financial Command Center Modal]
    MODAL --> STRIP[Executive Strip: 7 Top KPI Cards]
    MODAL --> FILTER[Date & Period Filter Bar]
    MODAL --> NAV[Module Navigation Bar - 9 Tabs]
    
    NAV --> TAB1[1. Overview #finSecOverview]
    NAV --> TAB2[2. Payment Methods #finSecPaymentMethods]
    NAV --> TAB3[3. Cash Drawer & Treasury #finSecCashDrawer]
    NAV --> TAB4[4. Drinks & Food #finSecDrinksFood]
    NAV --> TAB5[5. Expenses #finSecExpenses]
    NAV --> TAB6[6. Daily Closing #finSecDailyClosing]
    NAV --> TAB7[7. Invoices & Payments #finSecTransactions]
    NAV --> TAB8[8. General Ledger #finSecTransactions]
    NAV --> TAB9[9. Financial Analytics #finSecCharts]
```

---

### 4. Executive KPI Strip (`#finOverviewKpiGrid`)

Located at the top of the financial modal, this strip presents seven core metrics formatted in EGP:

| DOM ID | Metric Name (Arabic & English) | CSS Class | Data Source (`summary`) |
| :--- | :--- | :--- | :--- |
| `#finKpiBilled` | إجمالي الإيرادات (Total Billed Revenue) | `.kpi-card` | `summary.totalRevenue` / `summary.totalBilled` |
| `#finKpiPaid` | إجمالي المحصل (Total Collected) | `.kpi-card` | `summary.netCollected` / `summary.totalCollected` |
| `#finKpiCash` | إيرادات الكاش (Cash Revenue) | `.kpi-card` | `summary.cashRevenue` |
| `#finKpiInstapay` | إيرادات إنستا باي (InstaPay Revenue) | `.kpi-card` | `summary.instapayRevenue` |
| `#finKpiOutstanding` | المبالغ المستحقة (Outstanding Amount) | `.kpi-card` | `summary.totalOutstanding` |
| `#finKpiExpenses` | المصروفات التشغيلية (Total Expenses) | `.kpi-card` | `summary.totalExpenses` |
| `#finKpiNetRevenue` | صافي الإيرادات (Net Revenue) | `.kpi-card` | `summary.netRevenue` |

---

### 5. Detailed Component Inventory: The 9 Module Sections

#### Section 1: Overview (`#finSecOverview`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1075-L1168)
- **Purpose**: High-level visual summary and quick-navigation launchpad.
- **Components**:
  - **Revenue Categories Breakdown Grid**:
    - `#finCatSessionRevenue`: Net session hourly charges (`categorySummary.sessionRevenue.netSessionBilled`).
    - `#finCatDrinksFoodRevenue`: Combined F&B sales (`categorySummary.drinksAndFood.totalOrdersRevenue`).
    - `#finCatServicesRevenue`: Wi-Fi card vouchers (`categorySummary.additionalServices.totalServicesBilled`).
    - `#finCatExpensesTotal`: Operational expenses (`categorySummary.expenses.totalExpenses`).
  - **Quick Cash & Digital Drawer Status Card**:
    - `#ovwTotalTreasuryFunds`: Total available treasury funds.
    - `#ovwCashDrawerExpected`: Physical cash expected in drawer.
    - `#ovwInstapayCollected`: InstaPay received today.
    - `#ovwNonCashCollected`: Sum of all digital non-cash receipts.
  - **Quick Action Tiles**: Direct shortcuts triggering `switchFinSection(key)`.

#### Section 2: Payment Methods (`#finSecPaymentMethods`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1170-L1202)
- **Purpose**: Multi-channel reconciliation across all payment modes.
- **Table**: `#finPaymentMethodsTable`
  - Columns: طريقة الدفع, عدد الحركات, إجمالي المحصل (Gross), المرتجعات (Refunds), صافي المحصل (Net), النسبة المئوية (Share %).
  - Rendered by: `renderPaymentMethodsTable(data)` in `public/app.js`.

#### Section 3: Complete Treasury & Cash Drawer (`#finSecCashDrawer`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1204-L1375)
- **Purpose**: Physical cash drawer auditing, digital account balances, cash counting, and unified movements stream.
- **Top Treasury Banner Strip**:
  - `#treasuryTotalFundsVal`: Total Treasury Funds (1,305.00 EGP).
  - `#treasuryPhysicalCashVal`: Physical Cash Drawer Balance (1,060.00 EGP).
  - `#treasuryDigitalFundsVal`: Digital Accounts Balance (245.00 EGP).
- **Clickable Breakdown Equation Strip (`.fin-treasury-breakdown-strip`)**:
  - `#tbBtnCash` (`#tbPhysicalCash`): Filters audit trail to cash movements.
  - `#tbBtnInstapay` (`#tbInstapay`): Filters audit trail to InstaPay movements.
  - `#tbBtnBank` (`#tbBank`): Filters audit trail to Bank Transfer movements.
  - `#tbBtnCardsWallets` (`#tbCardsWallets`): Filters audit trail to Cards & Wallets.
  - `#tbBtnTotal` (`#tbTotalTreasury`): Resets filter to show all movements.
- **Physical Cash Drawer Equation Strip (`.fin-cash-equation-strip`)**:
  - `#drawerOpeningVal` (+) `#drawerCashSalesVal` (+) `#drawerCashInVal` (-) `#drawerCashRefundsVal` (-) `#drawerCashOutVal` (-) `#drawerCashExpensesVal` (+) `#drawerAdjustmentsVal` (=) `#drawerExpectedBalanceVal`.
- **Digital Payment Summary Card (`.fin-digital-summary-card`)**:
  - Displays `#drawerInstapayVal`, `#drawerBankTransferVal`, `#drawerOtherDigitalVal`, `#drawerTotalNonCashVal`.
- **Manual Cash Counting Panel (`#cashCountAdjustForm`)**:
  - Inputs: `#countExpectedDisplay`, `#countActualCashInput`, `#countVarianceDisplay`, `#countReasonInput`, `#countOperatorInput`, `#countApplyAdjustmentCheck`.
  - Submission handler: `submitCashCountAdjustment(event)` -> `POST /api/financial/cash-drawer/count-adjust`.
- **Complete Treasury Audit Trail Table (`#treasuryAuditTable`)**:
  - Quick filter tabs: `[🌐 الكل]`, `[💵 كاش الدرج]`, `[⚡ إنستا باي]`, `[🏛️ بنك]`, `[📱 بطاقات ومحافظ]`.
  - Select filter: `#treasuryMovementTypeFilter` (`all`, `IN`, `OUT`, `ADJUST`).
  - Columns: الوقت, الحساب المتأثر, نوع الحركة, المبلغ, رصيد الحساب قبل ← بعد, إجمالي الخزينة بعد, البيان والسبب, المسؤول.

#### Section 4: Drinks & Food Analytics (`#finSecDrinksFood`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1377-L1460)
- **Purpose**: Separates cafeteria/food revenues from hourly session rates.
- **KPIs**: `#dfKpiDrinksRev`, `#dfKpiFoodRev`, `#dfKpiTotalOrders`, `#dfKpiCancelledOrders`.
- **Controls**: `#dfCategoryFilter` (`all`, `المشروبات الساخنة`, `المشروبات الباردة`, `سناكس ومأكولات`), `#dfProductSearch`.
- **Tables**:
  - Top Selling Products: `#dfProductsRankingTable`.
  - Cancelled Orders & Voided F&B: `#dfCancelledOrdersTable`.

#### Section 5: Operational Expenses (`#finSecExpenses`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1462-L1545)
- **Purpose**: Records expenditures and subtracts cash expenses from the drawer.
- **Controls**: `#expCategoryFilter`, `#expPaidFromFilter`, button `➕ تسجيل مصروف جديد` (`openAddExpenseModal()`).
- **Table**: `#finExpensesTable` with delete/cancel action (`cancelExpenseItem(id)`).

#### Section 6: Daily Financial Closing (`#finSecDailyClosing`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1547-L1680)
- **Purpose**: Step-by-step end-of-day accounting closure, cash count verification, and digital account sign-off.
- **Controls**: `#closingBusinessDateInput`, `#closingStatusBadge`, button `🖨️ طباعة تقرير الإغلاق` (`printDailyClosingReport()`).
- **Step 1: Revenue & Collection Audit**: Detailed review box (#clsReviewBilled through #clsReviewNet).
- **Step 2: Physical Cash & Treasury Reconciliation**:
  - `#clsExpectedCash` (Physical cash: 1,060.00 EGP).
  - `#clsClosingInstapay` (InstaPay balance: 245.00 EGP).
  - `#clsClosingOtherDigital` (Other digital: 0.00 EGP).
  - `#clsTotalTreasuryFunds` (Total treasury funds: 1,305.00 EGP).
  - `#clsActualCountedCashInput` (Physical count entry).
  - `#clsVarianceDisplay` (Computed difference).
  - `#clsVarianceReasonInput` (Mandatory if variance != 0).
  - `#btnConfirmDailyClosing` (Submits `POST /api/financial/daily-closing/close`).
- **Step 3: Dedicated Digital Payment Reconciliation Table**:
  - Table `#clsDigitalReconciliationTable`: Per-method input for confirmed bank statements.
- **Reopen Mechanism**: Banner `#closingAlreadyClosedBanner` with button `🔓 إعادة فتح اليومية للتعديل` (`openReopenClosingModal()`).

#### Section 7: Invoices & Collected Payments (`#finSecTransactions`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1750-L1860)
- **Sub-Tabs**:
  - Sub-Tab 1: Invoices List (`#finSubInvoices`, table `#finInvoicesTable` - exactly 9 columns).
  - Sub-Tab 2: Collected Payments Log (`#finSubPayments`, table `#finPaymentsTable` - 10 columns).
- **Actions per invoice**:
  - `💵 تسجيل سداد`: Calls `openRecordPaymentModal(invoiceId)`.
  - `🚫 إلغاء الفاتورة`: Calls `openVoidInvoiceModal(invoiceId)`.
  - `🔍 تفاصيل`: Calls `openFinTransactionDetails(invoiceId)`.
  - `🖨️ طباعة`: Calls `reprintInvoiceThermal(invoiceId)`.

#### Section 8: General Ledger (`#finSecTransactions` -> `#finSubLedger`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1861-L1895)
- **Table**: `#finLedgerTable`.
- **Columns**: رقم القيد, التاريخ, نوع الحركة, الوصف, المبلغ, مدين / دائن, العميل المرتبط, الجلسة / الفاتورة.

#### Section 9: Financial Analytics & Visual Charts (`#finSecCharts`)
- **File**: [`public/index.html`](file:///e:/proj/mix%20point/public/index.html#L1682-L1748)
- **Charts rendered using pure HTML/CSS flex/bar visualizations**:
  - Chart 1: Revenue vs. Expenses Trend (`#chartRevenueExpensesTrend`).
  - Chart 2: Cash vs. InstaPay & Digital (`#chartCashVsInstapay`).
  - Chart 3: Session Revenue vs. Drinks & Food (`#chartSessionVsDrinks`).
  - Chart 4: Product Sales Ranking (`#chartTopProducts`).
  - Chart 5: Expenses Over Time (`#chartExpensesTrend`).
  - Chart 6: Daily Cash Balance Evolution (`#chartDailyCashBalance`).

---

### 6. Modal Dialogs Deep-Dive

#### 1. Record Payment Modal (`#recordPaymentModal`)
- **Purpose**: Processes full, partial, or split payments.
- **Features**:
  - Quick-fill percentage chips (25%, 50%, 75%, 100%).
  - Multi-method split payment builder (`#splitPaymentsList`): Allows adding multiple payment rows dynamically.
  - Payment method dropdown: Cash, InstaPay, Bank Transfer, Card, Vodafone Cash, Customer Account Balance.

#### 2. Void Invoice Modal (`#voidInvoiceModal`)
- **Purpose**: Cancels an issued invoice and safely handles collected money.
- **Safety Mechanism**: If the invoice has collected payments (`paidAmount > 0`), it dynamically displays a mandatory **Refund Authorization** checkbox (`#voidAllowRefundCheck`) and optional refund method override.

#### 3. Cash Drawer Operation Modal (`#cashDrawerOpModal`)
- **Purpose**: Administering drawer cash inflows/outflows.
- **Modes**:
  - `OPENING`: Sets the daily opening cash balance.
  - `CASH_IN`: Records mid-day cash injection.
  - `CASH_OUT`: Records cash withdrawal.

#### 4. Reopen Closing Modal (`#reopenClosingModal`)
- **Purpose**: Unlocks a previously closed business day for corrections.
- **Requirements**: Mandatory justification reason and administrator username.

#### 5. Transaction Inspector Modal (`#finTransactionDetailsModal`)
- **Purpose**: Comprehensive 360-degree audit inspector for a single invoice.
- **Displays**: Invoice metadata, time breakdown, ordered items, all ledger journal entries, payment records, and customer details.

---

### Cross-Reference Index
- [Executive Overview](00_EXECUTIVE_OVERVIEW.md)
- [Backend API Reference & Route Catalog](02_BACKEND_API_REFERENCE.md)
- [UI/UX Inventory & Component State](08_UI_UX_INVENTORY.md)

