# 🌐 REST & SSE API Documentation: MIX POINT POS

> **Base URL:** `http://localhost:3000`  
> **Protocol:** HTTP/1.1 REST & Server-Sent Events (SSE)  
> **Data Format:** JSON (`application/json; charset=utf-8`)  
> **Authentication:** Localhost Session / POS Operator  
> **Last Updated:** November 2026  

---

## 📌 Standard Headers

| Header | Description | Required |
| :--- | :--- | :--- |
| `Content-Type` | `application/json` | Required for `POST`, `PUT` |
| `Idempotency-Key` / `x-idempotency-key` | Client-generated UUID string to guarantee exactly-once execution for financial operations. | Optional (Recommended for financial endpoints) |

---

## 👥 Customer Lifecycle Endpoints

### 1. Get All Customers
- **Route:** `GET /api/customers`
- **Query Parameters:**
  - `status` (optional): Filter by `'inside'`, `'outside'`, or `'all'` (default `'all'`).
  - `search` (optional): Filter by name or phone substring.
- **Response `200 OK`:**
```json
[
  {
    "id": "CUST-0001",
    "name": "أحمد محمود",
    "phone": "01012345678",
    "status": "outside",
    "plan": "standard",
    "hourlyRate": 30.0,
    "balance": 150.0,
    "loyaltyPoints": 45,
    "pendingDiscount": 0.0,
    "pendingDiscountReason": null,
    "isTest": 0
  }
]
```

### 2. Register New Customer
- **Route:** `POST /api/customers`
- **Request Body:**
```json
{
  "name": "محمد علي",
  "phone": "01123456789",
  "plan": "standard",
  "hourlyRate": 35.0,
  "initialBalance": 100.0
}
```
- **Response `201 Created`:**
```json
{
  "success": true,
  "customer": {
    "id": "CUST-0118",
    "name": "محمد علي",
    "phone": "01123456789",
    "status": "outside",
    "balance": 100.0
  },
  "message": "تم تسجيل العميل بنجاح"
}
```

### 3. Adjust Customer Balance
- **Route:** `POST /api/customers/:id/balance`
- **Request Body:**
```json
{
  "action": "recharge",
  "amount": 50.0,
  "paymentMethod": "Cash",
  "notes": "شحن رصيد نقدي"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "previousBalance": 100.0,
  "newBalance": 150.0,
  "message": "تم تحديث الرصيد بنجاح"
}
```

---

## ⏱️ Attendance & Check-In / Check-Out

### 1. Customer Check-In
- **Route:** `POST /api/checkin`
- **Request Body:**
```json
{
  "customerId": "CUST-0001",
  "room": "shared",
  "hourlyRate": 30.0
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "session": {
    "id": "SES-20261109-001",
    "customerId": "CUST-0001",
    "checkIn": "2026-11-09T14:30:00.000Z",
    "status": "active"
  },
  "message": "تم تسجيل دخول العميل بنجاح"
}
```

### 2. Customer Check-Out & Invoicing (Atomic)
- **Route:** `POST /api/checkout`
- **Headers:** `Idempotency-Key: <UUID>`
- **Request Body:**
```json
{
  "customerId": "CUST-0001",
  "paymentMethod": "Cash",
  "discountAmount": 10.0,
  "discountReason": "خصم ولاء",
  "paidAmount": 65.0,
  "notes": "تم الدفع كاش"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "invoice": {
    "id": "INV-20261109-001",
    "invoiceNumber": "INV-20261109-001",
    "subtotal": 75.0,
    "discountAmount": 10.0,
    "totalAmount": 65.0,
    "paidAmount": 65.0,
    "paymentStatus": "paid"
  },
  "message": "تم تسجيل الخروج وإصدار الفاتورة بنجاح"
}
```

---

## 🧾 Invoices & Payments

### 1. Query Invoices
- **Route:** `GET /api/financial/invoices`
- **Query Parameters:** `status` (`'all'`, `'paid'`, `'unpaid'`, `'void'`), `bdate`, `customerId`.
- **Response `200 OK`:** Returns array of matching invoices with paid amounts and customer details.

### 2. Pay Invoice
- **Route:** `POST /api/financial/invoices/:id/pay`
- **Headers:** `Idempotency-Key: <UUID>`
- **Request Body:**
```json
{
  "amount": 65.0,
  "paymentMethod": "InstaPay",
  "referenceNumber": "INSTA-883921",
  "notes": "دفع إلكتروني عبر تطبيق إنستا باي"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "invoiceId": "INV-20261109-001",
  "paymentStatus": "paid",
  "paidAmount": 65.0,
  "remainingBalance": 0.0
}
```

---

## 🏦 Treasury & Cash Management

### 1. Get Treasury Balances (Dual Reconciliation)
- **Route:** `GET /api/treasury/summary`
- **Query Parameters:** `bdate` (optional, default: today)
- **Response `200 OK`:**
```json
{
  "bdate": "2026-11-09",
  "physicalCash": {
    "opening": 0.0,
    "collected": 990.0,
    "deposits": 415.0,
    "withdrawals": 345.0,
    "expenses": 0.0,
    "refunds": 0.0,
    "balance": 1060.0
  },
  "digitalAccounts": {
    "instapay": 245.0,
    "bank": 0.0,
    "card": 0.0,
    "wallets": 0.0,
    "totalDigital": 245.0
  },
  "totalTreasury": 1305.0
}
```

### 2. Record Treasury Movement (Deposit / Withdrawal)
- **Route:** `POST /api/financial/cash-drawer/movement`
- **Headers:** `Idempotency-Key: <UUID>`
- **Request Body:**
```json
{
  "type": "CASH_IN",
  "amount": 200.0,
  "category": "تغذية خزنة",
  "reason": "إيداع عهدة إضافية من الإدارة",
  "operator": "كاشير الاستقبال",
  "businessDate": "2026-11-09"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "operationId": "CSH-20261109-XXXX",
  "ledgerId": "TXN-20261109-XXXX",
  "message": "تم تسجيل الإيداع النقدي بالخزنة بنجاح"
}
```

### 3. Cancel Treasury Movement (Reversal)
- **Route:** `POST /api/financial/cash-drawer/movement/:id/cancel` (or `DELETE /api/financial/cash-drawer/movement/:id`)
- **Headers:** `Idempotency-Key: <UUID>`
- **Request Body:**
```json
{
  "reason": "تم تسجيل التوريد بالخطأ أثناء المراجعة",
  "operator": "مشرف الخزنة",
  "pin": "1234"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "message": "تم إلغاء المعاملة #CSH-XXXX بنجاح وتسجيل عملية عكسية برقم #CSH-YYYY",
  "cancelledOpId": "CSH-XXXX",
  "reversalOpId": "CSH-YYYY",
  "data": {
    "expectedCashBalance": 1060.0
  }
}
```

---

## 📉 Operational Expenses

### 1. Record Expense
- **Route:** `POST /api/expenses`
- **Request Body:**
```json
{
  "amount": 85.0,
  "category": "Buffet",
  "paymentMethod": "Cash",
  "description": "شراء بن وسكر للبوفيه",
  "paidTo": "سوبر ماركت النور",
  "approvedBy": "المدير المسؤول"
}
```
- **Response `201 Created`:**
```json
{
  "success": true,
  "expenseId": "EXP-20261109-001",
  "message": "تم تسجيل المصروف بنجاح"
}
```

---

## 📅 Daily Financial Closing

### 1. Get Closing Preview
- **Route:** `GET /api/finance/daily-closing?bdate=YYYY-MM-DD`
- **Response `200 OK`:**
```json
{
  "bdate": "2026-11-09",
  "openingCash": 0.0,
  "cashCollected": 990.0,
  "cashDeposits": 415.0,
  "cashWithdrawals": 345.0,
  "cashExpenses": 0.0,
  "cashRefunds": 0.0,
  "expectedCash": 1060.0,
  "digitalBreakdown": {
    "instapay": 245.0,
    "bank": 0.0,
    "card": 0.0,
    "wallets": 0.0
  },
  "totalTreasury": 1305.0,
  "alreadyClosed": false
}
```

### 2. Commit Daily Closing
- **Route:** `POST /api/finance/daily-closing`
- **Headers:** `Idempotency-Key: <UUID>`
- **Request Body:**
```json
{
  "bdate": "2026-11-09",
  "actualCash": 1060.0,
  "closedBy": "أحمد محمود",
  "notes": "الدرج متطابق تماماً بدون عجز أو زيادة"
}
```
- **Response `200 OK`:**
```json
{
  "success": true,
  "closingId": "DC-20261109-001",
  "cashDifference": 0.0,
  "status": "BALANCED",
  "message": "تم إغلاق الحسابات اليومية بنجاح"
}
```

---

## ⚡ Server-Sent Events (SSE)

### Subscribe to Live Events
- **Route:** `GET /api/events`
- **Stream Format:** `text/event-stream`
- **Events Emitted:**
  - `check-in`: Customer arrived.
  - `check-out`: Customer departed & invoice created.
  - `order-added`: F&B order added to session.
  - `invoice-paid`: Invoice payment received.
  - `treasury-updated`: Balance change in cash drawer or digital accounts.
  - `daily-closing-committed`: Day closed.

