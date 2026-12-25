# 02 — Backend API Reference & Route Catalog

## MIX POINT POS — Financial Backend Controllers & Endpoints

---

### 1. Overview & Query Filter Resolution

All financial REST endpoints are defined in [`server.js`](file:///e:/proj/mix%20point/server.js) and powered by the underlying persistence engine in [`db.js`](file:///e:/proj/mix%20point/db.js).

Incoming HTTP requests to financial read endpoints pass through a centralized filter resolution utility:

```javascript
// server.js (Lines 3725-3738)
function resolveFinancialQueryFilters(req) {
  const query = req.query || {};
  const isExcludeTest = query.excludeTest !== undefined 
    ? Boolean(Number(query.excludeTest)) 
    : (query.includeTest !== undefined ? !Boolean(query.includeTest) : true);

  return {
    range: query.range || query.period || 'today',
    customDate: query.customDate || query.date || null,
    startDate: query.startDate || null,
    endDate: query.endDate || null,
    status: query.status || 'all',
    paymentMethod: query.paymentMethod || 'all',
    search: query.search ? String(query.search).trim() : '',
    excludeTest: isExcludeTest ? 1 : 0,
    includeTest: !isExcludeTest,
    page: Math.max(1, parseInt(query.page, 10) || 1),
    limit: Math.min(250, Math.max(5, parseInt(query.limit, 10) || 25))
  };
}
```

---

### 2. Complete Financial Route Catalog

```mermaid
graph LR
    subgraph POS ["POS Core"]
        R_CO["POST /api/customers/check-out"]
        R_ORD["POST /api/customers/:id/orders"]
        R_DISC["POST /api/customers/:id/discount"]
    end
    
    subgraph Invoicing ["Invoicing & Payments"]
        R_INV["GET /api/financial/invoices"]
        R_PAY["POST /api/financial/invoices/:id/pay"]
        R_VOID["POST /api/financial/invoices/:id/void"]
        R_PAYLIST["GET /api/financial/payments"]
    end

    subgraph Treasury ["Treasury & Cash Drawer"]
        R_DRAWER["GET /api/financial/cash-drawer"]
        R_OPEN["POST /api/financial/cash-drawer/opening"]
        R_MOV["POST /api/financial/cash-drawer/movement"]
        R_ADJ["POST /api/financial/cash-drawer/count-adjust"]
    end

    subgraph Closing ["Daily Closing"]
        R_CLS_PREV["GET /api/financial/daily-closing"]
        R_CLS_SUB["POST /api/financial/daily-closing/close"]
        R_CLS_REOPEN["POST /api/financial/daily-closing/reopen"]
    end

    POS --> Invoicing
    Invoicing --> Treasury
    Treasury --> Closing
```

---

### Group 1: Session Checkout & Order Operations

#### 1.1 Check-Out Customer & Invoice Creation
- **Method / Path**: `POST /api/customers/check-out`
- **Source**: [`server.js#L2726-L2850`](file:///e:/proj/mix%20point/server.js#L2726-L2850)
- **Request Body**:
  ```json
  {
    "id": "CUST-001",
    "discount": 15,
    "paymentMethod": "cash",
    "paidAmount": 85,
    "referenceNumber": "REF-1234",
    "paymentNotes": "سداد كامل عند المغادرة",
    "operator": "admin"
  }
  ```
- **Validation Rules**:
  - `id` is required.
  - Checks concurrency lock (`customerOperationLocks.has(id)`).
  - Validates customer is currently in-space (`cust.inSpace === true`).
- **Business Logic**:
  1. Computes time duration and cost using `calculateDurationAndCost` and `pricing-engine.js`.
  2. Updates session in `sessions` table (status: `completed`).
  3. Creates invoice in `invoices` table (`status: 'unpaid'` or `'paid'`).
  4. Posts `DEBIT` entry in `financial_ledger` (`INVOICE_BILLED`).
  5. If `paymentMethod` is provided and not `'unpaid'`, immediately calls `dbEngine.recordPayment`.
  6. Triggers thermal background printing (GDI) unless `isTest`.
  7. Broadcasts SSE event `customer-updated` (action: `check-out`).
- **Response**: `{ success: true, message: "...", data: customerObj }`

#### 1.2 Add Order to Customer
- **Method / Path**: `POST /api/customers/:id/orders`
- **Source**: [`server.js#L2548-L2603`](file:///e:/proj/mix%20point/server.js#L2548-L2603)
- **Request Body**: `{ "item": "شاي", "price": 15, "quantity": 1 }`
- **Logic**: Appends item to `customers.orders` array and updates customer session `ordersJson`.

#### 1.3 Delete / Cancel Order Item
- **Method / Path**: `DELETE /api/customers/:id/orders/:orderId`
- **Source**: [`server.js#L2605-L2688`](file:///e:/proj/mix%20point/server.js#L2605-L2688)
- **Logic**: Removes item from customer session before checkout.

---

### Group 2: Invoicing & Payment Processing

#### 2.1 Get Invoices List
- **Method / Path**: `GET /api/financial/invoices`
- **Source**: [`server.js#L3170-L3179`](file:///e:/proj/mix%20point/server.js#L3170-L3179)
- **Query Parameters**: `range`, `customDate`, `startDate`, `endDate`, `status`, `paymentMethod`, `search`, `page`, `limit`, `excludeTest`.
- **Database Tables**: `invoices`, `customers`, `sessions`.
- **Response**:
  ```json
  {
    "success": true,
    "data": [ /* invoice objects */ ],
    "pagination": { "page": 1, "limit": 25, "total": 180, "totalPages": 8 }
  }
  ```

#### 2.2 Record Invoice Payment (Full, Partial, or Split)
- **Method / Path**: `POST /api/financial/invoices/:id/pay`
- **Source**: [`server.js#L3664-L3708`](file:///e:/proj/mix%20point/server.js#L3664-L3708)
- **Underlying Function**: `dbEngine.recordPayment(invoiceId, payload, ...)` in [`db.js#L2354-L2546`](file:///e:/proj/mix%20point/db.js#L2354-L2546)
- **Request Body**:
  ```json
  {
    "amount": 150,
    "paymentMethod": "instapay",
    "referenceNumber": "IPN-998877",
    "notes": "سداد عبر تطبيق انستا باي",
    "operator": "admin",
    "payments": [
      { "amount": 100, "paymentMethod": "cash" },
      { "amount": 50, "paymentMethod": "instapay", "referenceNumber": "IPN-123" }
    ]
  }
  ```
- **Validation**:
  - Invoice must exist and not be voided (`inv.status !== 'voided'`).
  - Total payment cannot exceed remaining balance (`inv.billedAmount - inv.paidAmount`).
  - If `paymentMethod === 'balance'`, customer must possess sufficient balance.
- **Side Effects**:
  - Increments `invoices.paidAmount`, reduces `invoices.outstandingAmount`.
  - Transitions `status` (`paid` or `partial`).
  - Inserts individual records into `invoice_payments`.
  - Inserts `CREDIT` entries into `financial_ledger` (`PAYMENT_RECEIVED`).
  - Emits SSE broadcast `{ type: 'financial-updated', action: 'payment-recorded' }`.

#### 2.3 Void / Cancel Invoice
- **Method / Path**: `POST /api/financial/invoices/:id/void`
- **Source**: [`server.js#L3710-L3737`](file:///e:/proj/mix%20point/server.js#L3710-L3737)
- **Underlying Function**: `dbEngine.voidInvoice(invoiceId, options)` in [`db.js#L2562-L2714`](file:///e:/proj/mix%20point/db.js#L2562-L2714)
- **Request Body**: `{ "reason": "خطأ في تسجيل الجلسة", "allowRefund": true, "refundMethod": "cash", "operator": "admin" }`
- **Validation**:
  - If `paidAmount > 0`, `allowRefund` must be `true`; otherwise operation is rejected with status 400.
- **Side Effects**:
  - Updates `invoices.status = 'voided'`, `outstandingAmount = 0`.
  - Inserts reversing `CREDIT` entry in `financial_ledger` (`VOID`).
  - Inserts `DEBIT` entry in `financial_ledger` (`REFUND_ISSUED`) for each refund component.
  - Updates `invoice_payments.status = 'refunded'`.

---

### Group 3: Financial Summary & Analytics APIs

#### 3.1 Get Financial Executive Summary
- **Method / Path**: `GET /api/financial/summary`
- **Source**: [`server.js#L3763-L3779`](file:///e:/proj/mix%20point/server.js#L3763-L3779)
- **Underlying Function**: `dbEngine.getFinancialSummary(filterOpts)` in [`db.js#L2716-L2910`](file:///e:/proj/mix%20point/db.js#L2716-L2910)
- **Returns**: Total Billed, Total Collected, Net Collected, Cash Revenue, InstaPay Revenue, Other Methods, Total Expenses, Net Revenue, Breakdown by time/wifi/orders.

#### 3.2 Get Complete Dashboard Bundle
- **Method / Path**: `GET /api/financial/dashboard`
- **Source**: [`server.js#L3781-L3801`](file:///e:/proj/mix%20point/server.js#L3781-L3801)
- **Returns**: Combined payload containing `summary`, `categories`, `cashDrawer`, `recentInvoices`, `recentLedger`.

#### 3.3 Get Drinks & Food Analytics
- **Method / Path**: `GET /api/financial/drinks-food`
- **Source**: [`server.js#L3825-L3834`](file:///e:/proj/mix%20point/server.js#L3825-L3834)
- **Returns**: Drinks revenue, food revenue, quantity sold, product sales ranking, cancelled orders.

---

### Group 4: Operational Expenses APIs

#### 4.1 Get Expenses List
- **Method / Path**: `GET /api/financial/expenses`
- **Source**: [`server.js#L3836-L3844`](file:///e:/proj/mix%20point/server.js#L3836-L3844)

#### 4.2 Create New Expense
- **Method / Path**: `POST /api/financial/expenses`
- **Source**: [`server.js#L3846-L3859`](file:///e:/proj/mix%20point/server.js#L3846-L3859)
- **Request Body**:
  ```json
  {
    "title": "شراء أدوات نظافة",
    "amount": 45,
    "category": "supplies",
    "paymentMethod": "cash",
    "paidFromDrawer": 1,
    "operator": "admin"
  }
  ```
- **Side Effects**: Inserts into `expenses`, posts `DEBIT` to `financial_ledger` (`EXPENSE_RECORDED`), creates `CASH_EXPENSE` op in `cash_drawer_ops` if paid from drawer.

#### 4.3 Cancel Expense
- **Method / Path**: `DELETE /api/financial/expenses/:id`
- **Source**: [`server.js#L3861-L3874`](file:///e:/proj/mix%20point/server.js#L3861-L3874)

---

### Group 5: Treasury & Cash Drawer APIs

#### 5.1 Get Cash Drawer State & Complete Treasury Movements
- **Method / Path**: `GET /api/financial/cash-drawer`
- **Source**: [`server.js#L3878-L3886`](file:///e:/proj/mix%20point/server.js#L3878-L3886)
- **Underlying Function**: `dbEngine.getCashDrawerState(filters)` in [`db.js#L3850-L4220`](file:///e:/proj/mix%20point/db.js#L3850-L4220)
- **Response**:
  ```json
  {
    "success": true,
    "data": {
      "physicalCashBalance": 1060,
      "instapayBalance": 245,
      "totalTreasuryFunds": 1305,
      "treasuryBreakdown": {
        "physicalCash": 1060,
        "instapay": 245,
        "bankTransfer": 0,
        "card": 0,
        "vodafoneCash": 0,
        "otherDigital": 0,
        "totalDigitalFunds": 245,
        "totalTreasuryFunds": 1305
      },
      "openingCashBalance": 0,
      "cashPaymentsReceived": 990,
      "otherCashIn": 415,
      "cashWithdrawals": 345,
      "cashExpenses": 0,
      "expectedCashBalance": 1060,
      "movements": [ /* 15 chronological unified movements */ ]
    }
  }
  ```

#### 5.2 Set Opening Cash Balance
- **Method / Path**: `POST /api/financial/cash-drawer/opening`
- **Source**: [`server.js#L3888-L3902`](file:///e:/proj/mix%20point/server.js#L3888-L3902)
- **Body**: `{ "amount": 500, "operator": "admin", "reason": "رصيد افتتاح الوردية" }`

#### 5.3 Record Cash Movement (Cash In / Cash Out)
- **Method / Path**: `POST /api/financial/cash-drawer/movement`
- **Source**: [`server.js#L3904-L3919`](file:///e:/proj/mix%20point/server.js#L3904-L3919)
- **Body**: `{ "type": "CASH_IN", "amount": 170, "reason": "توريد رصيد سابق", "operator": "admin" }`

#### 5.4 Manual Cash Counting & Auditable Adjustment
- **Method / Path**: `POST /api/financial/cash-drawer/count-adjust`
- **Source**: [`server.js#L3921-L3936`](file:///e:/proj/mix%20point/server.js#L3921-L3936)
- **Body**: `{ "actualCountedCash": 1060, "reason": "جرد مطابق", "operator": "admin" }`

---

### Group 6: Daily Financial Closing APIs

#### 6.1 Get Daily Closing Preview
- **Method / Path**: `GET /api/financial/daily-closing`
- **Source**: [`server.js#L3938-L3952`](file:///e:/proj/mix%20point/server.js#L3938-L3952)
- **Query Parameter**: `businessDate=YYYY-MM-DD`

#### 6.2 Submit Daily Financial Closing
- **Method / Path**: `POST /api/financial/daily-closing/close`
- **Source**: [`server.js#L3954-L3967`](file:///e:/proj/mix%20point/server.js#L3954-L3967)
- **Validation**: Blocks duplicate closings for the same business date if status is already `closed`. Requires actual counted cash.

#### 6.3 Reopen Daily Closing for Adjustments
- **Method / Path**: `POST /api/financial/daily-closing/reopen`
- **Source**: [`server.js#L3969-L3983`](file:///e:/proj/mix%20point/server.js#L3969-L3983)
- **Validation**: Requires `reason` and `operator`.

---

### 3. Route Inventory & Dead Code Audit

| Route Pattern | Method | Status | Notes |
| :--- | :---: | :---: | :--- |
| `/api/financial/transactions/:id/details` | `GET` | **Active** | Powers `#finTransactionDetailsModal`. |
| `/api/financial/charts` | `GET` | **Active** | Feeds time-series data to chart container. |
| `/api/financial/categories` | `GET` | **Active** | Legacy alias mapped to `getRevenueCategoriesBreakdown`. |
| `/api/admin/test-data/*` | `ALL` | **Active** | Test isolation and cleanup controller. |
| `/api/admin/integrity-check` | `GET` | **Active** | Validates SQLite foreign keys and database balance. |

---

### Cross-Reference Index
- [Frontend Architecture](01_FRONTEND_ARCHITECTURE.md)
- [Database Schema & ER Relationships](03_DATABASE_SCHEMA.md)
- [Treasury & Reconciliation Lifecycle](06_TREASURY_AND_RECONCILIATION.md)

