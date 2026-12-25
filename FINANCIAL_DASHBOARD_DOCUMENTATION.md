# MIX POINT POS — Advanced Financial Dashboard & Revenue Analytics Documentation

## 1. Executive Architecture Overview

The **MIX POINT Financial Management & Revenue Analytics System** provides an authoritative, real-time double-entry-aligned accounting and analytics platform integrated directly with the Reception POS checkout, customer sessions, drinks & food order management, cash drawer operations, operational expenses, and daily closing workflows.

All financial metrics are computed on the backend in [`db.js`](file:///e:/proj/mix%20point/db.js) from persisted SQLite transactions (`invoices`, `invoice_payments`, `financial_ledger`, `sessions`, `expenses`, `cash_drawer_ops`, `daily_closings`, and `audit_logs`) and served via REST endpoints in [`server.js`](file:///e:/proj/mix%20point/server.js) with real-time Server-Sent Events (`SSE`) synchronization to [`public/app.js`](file:///e:/proj/mix%20point/public/app.js).

---

## 2. Authoritative Accounting Definitions & Formulas

To prevent mixing issued invoices with collected payments or operational expenses, the dashboard enforces strict separation between **Billed**, **Collected**, **Outstanding**, **Refunded/Voided**, **Expenses**, and **Net Financial Results**:

| Metric | Arabic Label | Formula & Data Source | Date Boundary Basis |
|---|---|---|---|
| **Total Revenue (Billed)** | إجمالي الإيرادات (المفوترة) | $\sum \text{billedAmount}$ of active (`status NOT IN ('void', 'voided')`) invoices in `invoices` | **Invoice Date** (`invoices.createdAt`) |
| **Total Collected (Net)** | إجمالي المبالغ المحصلة | $\sum \text{PAYMENT\_RECEIVED} - \sum \text{REFUND\_ISSUED}$ from `financial_ledger` (`status = 'posted'`) | **Payment Date** (`financial_ledger.createdAt` / `invoice_payments.paidAt`) |
| **Cash Revenue** | إيرادات الكاش | $\sum \text{Cash Payments} - \sum \text{Cash Refunds}$ (`paymentMethod = 'cash'`) | **Payment Date** |
| **InstaPay Revenue** | إيرادات إنستا باي | $\sum \text{InstaPay Payments} - \sum \text{InstaPay Refunds}$ (`paymentMethod = 'instapay'`) | **Payment Date** |
| **Other Payment Methods** | طرق الدفع الأخرى | $\sum (\text{vodafone\_cash} + \text{card} + \text{balance} + \text{other} + \text{unclassified})$ | **Payment Date** |
| **Outstanding Invoices** | الفواتير المستحقة | $\sum \text{outstandingAmount}$ of active unpaid/partially paid invoices | **Invoice Date** |
| **Cancelled / Voided Invoices** | الفواتير الملغاة والمرتجعات | $\sum \text{billedAmount}$ of voided invoices + $\sum \text{REFUND\_ISSUED}$ | **Invoice Date / Refund Date** |
| **Total Expenses** | إجمالي المصروفات | $\sum \text{amount}$ of active records in `expenses` (`status = 'active'`) | **Expense Date** (`expenses.expenseDate`) |
| **Net Revenue** | صافي الإيرادات | $\text{Net Collected} - \text{Total Expenses}$ (also displays $\text{Net Billed} - \text{Total Expenses}$) | **Period Composite** |

---

## 3. Advanced Date & Period Filtering Engine

Implemented in [`resolveFinancialDateFilter`](file:///e:/proj/mix%20point/db.js#L1867-L1982) and [`toLocalBusinessDate`](file:///e:/proj/mix%20point/db.js#L1838-L1850), all date filters operate on local business day boundaries (`00:00:00.000` to `23:59:59.999` local time) so that an invoice created on one day is never confused with a payment collected on another day:

- `today` (اليوم)
- `yesterday` (أمس)
- `last7days` (آخر 7 أيام)
- `last30days` (آخر 30 يوم)
- `thisWeek` (هذا الأسبوع)
- `thisMonth` (هذا الشهر)
- `lastMonth` / `prevMonth` (الشهر السابق)
- `customDate` (تاريخ يوم محدد بالكامل)
- `customRange` (فترة مخصصة من تاريخ إلى تاريخ)
- `all` (كل الفترات)

---

## 4. Separate Revenue Categories

Implemented in [`getRevenueCategoriesBreakdown`](file:///e:/proj/mix%20point/db.js#L3380-L3527) and [`getDrinksAndFoodAnalytics`](file:///e:/proj/mix%20point/db.js#L3084-L3378):

### A. Session Revenue (`إيرادات الجلسات والوقت`)
- Tracks gross customer session/hourly charges (`timeCost`), applied discounts (`discount`), net billed session revenue (`timeCost - discount`), proportionally collected session revenue, and outstanding session balances.

### B. Drinks & Food Revenue (`إيرادات المشروبات والأطعمة`)
- Parses itemized orders from completed sessions/invoices (`sessions.ordersJson`) and cross-references [`data/menu.json`](file:///e:/proj/mix%20point/data/menu.json) categories:
  - **Drinks (`مشروبات`):** `المشروبات الساخنة`, `المشروبات الباردة`, `القهوة المختصة`, `مشروبات الطاقة والمياه`.
  - **Food & Snacks (`أطعمة وسناكس`):** `سناكس ومأكولات`.
- Computes:
  - Total Drinks Revenue & Total Food Revenue.
  - Number of Orders & Total Quantity Sold (`totalItemsSold`).
  - Per-product sales ranking (quantity sold, unit price, gross billed revenue, net collected amount).
  - Per-category sales breakdown.
  - Cancelled Orders audit trail (combining in-session cancelled orders from `audit_logs` where `action = 'ORDER_CANCELLED'` and orders on voided invoices).
- Supports filtering by **Category**, **Product Name/ID**, and **Date Range**.

### C. Additional Services (`الخدمات الإضافية`)
- Separately tracks extra Wi-Fi voucher fees (`wifiFee`) and other non-session service charges.

### D. Operational Expenses (`المصروفات التشغيلية`)
- Stored in the dedicated `expenses` table (`EXPENSE_RECORDED` in `financial_ledger`) and never mixed as negative sales.

---

## 5. Payment Methods & Split Payments Architecture

Implemented in [`recordInvoicePayment`](file:///e:/proj/mix%20point/db.js#L2302-L2547), [`getPaymentsList`](file:///e:/proj/mix%20point/db.js#L2883-L2965), and [`getPaymentMethodsBreakdown`](file:///e:/proj/mix%20point/db.js#L2968-L3081):

- Every payment component is persisted in the `invoice_payments` table and linked to its parent `invoiceId` and `financial_ledger` entry (`ledgerId`).
- **Split Payments Support:** A single invoice (e.g., `200 EGP`) can be settled using multiple payment methods in one atomic transaction (e.g., `100 EGP Cash + 100 EGP InstaPay`):
  - The invoice's `billedAmount` remains `200 EGP` (never duplicated).
  - The invoice's `paymentMethod` is recorded as `'split'`.
  - Two distinct rows are written to `invoice_payments` and `financial_ledger` (`100 EGP cash` and `100 EGP instapay`), ensuring exact reconciliation in both the Cash Drawer and Payment Method totals.
- **Historical Data Integrity:** Historical ledger entries lacking a payment method are classified explicitly as `unclassified` (`غير مصنف تاريخياً`) rather than fabricating a payment method.

---

## 6. Database Schema Additions & Migrations

All schema migrations in [`db.js`](file:///e:/proj/mix%20point/db.js#L254-L475) are idempotent (`CREATE TABLE IF NOT EXISTS` and safe column checks):

1. **`invoice_payments`**: Stores individual and split payment components (`id`, `invoiceId`, `invoiceNumber`, `customerId`, `sessionId`, `ledgerId`, `amount`, `paymentMethod`, `referenceNumber`, `status`, `operator`, `notes`, `paidAt`, `businessDate`, `isTest`).
2. **`expenses`**: Stores operational expenses (`id`, `category`, `title`, `amount`, `paymentMethod`, `paidFromDrawer`, `referenceNumber`, `notes`, `operator`, `expenseDate`, `businessDate`, `status`, `ledgerId`, `cashOpId`, `isTest`).
3. **`cash_drawer_ops`**: Stores opening balances, cash-in deposits, cash-out withdrawals, cash expenses, and auditable manual count adjustments (`id`, `businessDate`, `opType`, `direction`, `amount`, `category`, `reason`, `referenceId`, `previousBalance`, `newBalance`, `expectedBalance`, `actualCountedCash`, `variance`, `operator`, `notes`, `status`, `isTest`).
4. **`daily_closings`**: Stores immutable daily closing snapshots and reopening audit trails (`id`, `businessDate`, `status`, `openingCashBalance`, `cashPaymentsReceived`, `otherCashIn`, `cashRefunds`, `cashWithdrawals`, `cashExpenses`, `cashAdjustmentsTotal`, `expectedCashBalance`, `actualCountedCash`, `cashVariance`, `varianceNotes`, `totalBilled`, `totalCollected`, `netCollected`, `cashCollected`, `instapayCollected`, `otherMethodCollected`, `sessionRevenueBilled`, `drinksFoodRevenueBilled`, `additionalServicesBilled`, `totalDiscounts`, `totalRefunds`, `totalExpenses`, `netRevenue`, `snapshotJson`, `closedBy`, `closedAt`, `reopenedBy`, `reopenedAt`, `reopenReason`, `reopenHistoryJson`, `isTest`).

---

## 7. Backend REST API Reference

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/financial/dashboard` | `GET` | Unified financial dashboard payload (KPI summary, payment methods, categories, drinks/food, cash drawer, expenses, daily closing preview, charts, invoices, payments, ledger) |
| `/api/financial/summary` | `GET` | Executive KPI summary metrics for any date preset or custom range |
| `/api/financial/payments` | `GET` | Collected payments list & payment method breakdown table |
| `/api/financial/categories` | `GET` | Separated revenue categories (Sessions, Drinks & Food, Additional Services, Expenses) |
| `/api/financial/drinks-food` | `GET` | Detailed Drinks & Food analytics with product/category/date filtering & cancelled orders |
| `/api/financial/invoices/:id/pay` | `POST` | Record single or split payment (`payments: [...]`) atomically |
| `/api/financial/invoices/:id/void` | `POST` | Void invoice with optional refund authorization |
| `/api/financial/expenses` | `GET / POST` | List or create operational expenses |
| `/api/financial/expenses/:id` | `DELETE` | Cancel an operational expense with reason and audit trail |
| `/api/financial/cash-drawer` | `GET` | Live cash drawer reconciliation state & movement history |
| `/api/financial/cash-drawer/opening` | `POST` | Set opening cash balance for a business date |
| `/api/financial/cash-drawer/movement` | `POST` | Record `CASH_IN` or `CASH_OUT` drawer operation |
| `/api/financial/cash-drawer/count-adjust` | `POST` | Record manual cash count and auditable variance adjustment |
| `/api/financial/daily-closing` | `GET` | Preview daily closing numbers and historical closing reports |
| `/api/financial/daily-closing/close` | `POST` | Confirm and lock daily financial closing |
| `/api/financial/daily-closing/reopen` | `POST` | Authorized reopening of a closed business day with mandatory reason |
| `/api/financial/charts` | `GET` | Time-series and comparative chart datasets |
| `/api/financial/transactions/:id/details` | `GET` | Full transaction/invoice inspector payload (invoice, split payments, session orders, ledger entries) |

