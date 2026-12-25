# 📘 Complete Project Documentation: MIX POINT Reception POS & Automation System

> **Document Version:** 3.0.0 (Comprehensive Financial Architecture & POS Reference)  
> **Source Repository:** `e:\proj\mix point`  
> **Operating Environment:** Windows 10/11 x64, Node.js v20+ (using native `node:sqlite`), Microsoft Edge / Chromium Kiosk  
> **Target Audience:** AI Assistant Engineers, System Architects, Financial Engineers, Technical Auditors  
> **Last Updated:** November 2026  

---

## Table of Contents
1. [A. Project Overview](#a-project-overview)
2. [B. Actual Technology Stack](#b-actual-technology-stack)
3. [C. Complete Project Directory Structure](#c-complete-project-directory-structure)
4. [D. Architecture and Data Flow](#d-architecture-and-data-flow)
5. [E. Financial Architecture & Treasury Management](#e-financial-architecture--treasury-management)
6. [F. Transaction Safety, Idempotency & Concurrency](#f-transaction-safety-idempotency--concurrency)
7. [G. POS Checkout & Pricing Engine](#g-pos-checkout--pricing-engine)
8. [H. Database Schema & Data Models](#h-database-schema--data-models)
9. [I. Backend API Reference](#i-backend-api-reference)
10. [J. Frontend UI/UX Design System](#j-frontend-uiux-design-system)
11. [K. Hardware Integration & Silent Printing](#k-hardware-integration--silent-printing)
12. [L. WhatsApp Automation & Microservice](#l-whatsapp-automation--microservice)
13. [M. Testing, Verification & Auditing](#m-testing-verification--auditing)

---

## A. Project Overview

### Project Name & Purpose
The **MIX POINT Reception POS & Financial Command Center** is a high-reliability, offline-first point-of-sale, customer session attendance, Wi-Fi hotspot quota provisioning, automated customer messaging, and full-stack financial treasury management platform built for **MIX POINT Co-Working Space**.

### Primary Business Objectives
1. **Frictionless Reception Flow:** Sub-second member check-in and check-out via laser/image USB barcode scanners (HID Keyboard Wedge), eliminating reception queues.
2. **Accurate Duration & Multi-Item Billing:** Automated calculation of customer stay durations down to 20-minute billing intervals with minimum initial fees, pro-rated subsequent time, mid-session consumable orders (drinks/snacks), and pre-checkout discounts.
3. **Dual Treasury Reconciliation:** Segregation of **Physical Cash Drawer** from **Digital Payment Channels** (InstaPay, Bank Wire Transfers, Credit/Debit Cards, Digital Wallets) while aggregating dynamic **Total Treasury Funds**.
4. **Append-Only General Ledger:** Full financial traceability where every business event (invoicing, payments, deposits, withdrawals, expenses, customer balance adjustments) writes immutable journal entries with calculated running balances.
5. **Silent Thermal Printing:** Native ESC/POS and Windows GDI thermal printing for 80mm receipts without dialogue prompts or Arabic text corruption.
6. **Digital Pass Provisioning:** Code 128 barcodes generated upon member registration with automated WhatsApp delivery.

---

## B. Actual Technology Stack

- **Runtime:** Node.js (v20+ with native `node:sqlite` `DatabaseSync`)
- **Backend Framework:** Express.js 4.x
- **Database Engine:** SQLite 3 in WAL (Write-Ahead Logging) mode, synchronous execution
- **Frontend Architecture:** Vanilla ES6+ SPA, HTML5, CSS3 Custom Properties (No heavy frontend framework dependencies)
- **Design System:** Dark-first Charcoal (`#070b14`, `#0d1322`, `#121a2d`) with **`#00DBFF` Neon Cyan** accents, Cairo and Tajawal Arabic typography, subtle ambient glows, and responsive layout
- **Hardware Integration:** USB Barcode / 2D QR Scanner, 80mm ESC/POS Thermal Receipt Printers
- **External Services:** WhatsApp Service on Port 4000 (Baileys/Puppeteer based)

---

## C. Complete Project Directory Structure

```text
mix point/
├── server.js                        # Primary Express Application & REST/SSE APIs
├── db.js                            # SQLite Database Layer, Migrations, Transactions
├── pricing-engine.js                # Core Billing Calculations (20-min blocks, caps)
├── package.json                     # Node.js project manifest & scripts
├── data/                            # Production Data Directory
│   ├── mixpoint.db                  # Primary SQLite production database
│   ├── customers.json               # Read-model mirror backup
│   └── wifi_codes.json              # Available WiFi voucher inventory
├── public/                          # Frontend Static Assets
│   ├── index.html                   # Master Single-Page Application DOM
│   ├── style.css                    # Design System (Neon Cyan #00DBFF, Dark RTL)
│   ├── app.js                       # Reception POS Logic, SSE Listeners, Scanner Handler
│   └── js/financial-dashboard.js    # Financial Command Center UI, Charts, and Closing Module
├── scripts/                         # Maintenance, Backup, and Diagnostics Utilities
│   ├── backup-production.js         # VACUUM INTO backup generator
│   └── setup-test-db.js             # Isolated sandbox cloning harness
├── tests/                           # Automated Verification Suites
│   ├── test_financial_refactor_suite.js
│   ├── test_payment_reconciliation_suite.js
│   ├── test_invoices_ledger_suite.js
│   ├── test_financial_dashboard_suite.js
│   └── test_pricing_engine_suite.js
├── FINANCIAL_SYSTEM_DOCUMENTATION/  # 14-Volume Technical Architecture Specifications
└── backups/                         # Timestamped, immutable production backups
```

---

## D. Architecture and Data Flow

```mermaid
flowchart TD
    Hardware[USB Barcode Scanner] -->|HID Keyboard Wedge| Client[Browser: public/app.js]
    Client -->|HTTP REST / Idempotency-Key| API[Express: server.js]
    API -->|SSE Events| Client
    API -->|executeTransaction| DB[(SQLite: data/mixpoint.db)]
    DB -->|afterCommitQueue| JSON[Mirror: data/customers.json]
    API -->|HTTP REST| WA[WhatsApp Service: Port 4000]
    API -->|Windows GDI / ESC-POS| Printer[80mm Thermal Receipt Printer]
```

1. **Hardware Ingestion:** Scanner enters Code 128 / QR payload into the focused DOM element.
2. **REST Execution:** Frontend calls the Express endpoint with an optional `Idempotency-Key`.
3. **Transaction Execution:** `db.js` executes the logic inside a re-entrant `SAVEPOINT` transaction.
4. **Post-Commit Side Effects:** External operations (JSON sync, audit webhooks) trigger only after SQLite commits.
5. **Real-Time Notification:** Server-Sent Events (SSE) push live state updates to all connected browser clients.

---

## E. Financial Architecture & Treasury Management

### 1. The Dual Reconciliation Model
The system enforces strict segregation between physical cash and digital balances:

```text
┌────────────────────────────────────────────────────────┐
│               TOTAL TREASURY FUNDS                     │
│               Total = Cash + Digital                   │
└──────────────────────────┬─────────────────────────────┘
                           │
             ┌─────────────┴─────────────┐
             ▼                           ▼
┌─────────────────────────┐ ┌─────────────────────────────┐
│  PHYSICAL CASH DRAWER   │ │       DIGITAL ACCOUNTS      │
│  • Opening Cash         │ │  • InstaPay                 │
│  • + Cash Payments      │ │  • Bank Wire Transfers      │
│  • + Cash Deposits      │ │  • Credit/Debit Cards       │
│  • - Cash Withdrawals   │ │  • Digital Wallets          │
│  • - Cash Expenses      │ └─────────────────────────────┘
│  • - Cash Refunds       │
└─────────────────────────┘
```

### 2. General Ledger (`financial_ledger`)
The general ledger is an **append-only journal** containing all economic events:
- **Columns:** `id`, `bdate`, `entryType`, `transactionType`, `direction` (`IN` / `OUT` / `NEUTRAL`), `amount`, `paymentMethod`, `balanceAfter`, `referenceId`, `description`, `createdAt`.
- **Direction Rules:**
  - `IN`: Cash payments, InstaPay payments, bank deposits, manual cash deposits.
  - `OUT`: Cash withdrawals, operational expenses, customer refunds.
  - `NEUTRAL`: Non-cash settlement reclassifications (e.g. balance deduction for invoice payment).
- **Running Balances:** Recorded via `balanceAfter` at the moment of insertion to allow instant chronological reconciliation.

### 3. Customer Balances (`customer_balance_ledger`)
Customer prepayments and credit balances are tracked with strict safeguards:
- **Non-Negative Guard:** Customer balances are strictly clamped (`balance = Math.max(0, balance)`).
- **Audit Logging:** Every balance modification records a `CUSTOMER_BALANCE_ADJUSTED` audit log and posts a `CUSTOMER_BALANCE_ADJUSTMENT` record into `financial_ledger`.

### 4. Daily Financial Closing (`/api/finance/daily-closing`)
At the end of each business day:
1. System queries all financial movements filtered by `bdate = today`.
2. Calculates expected cash in drawer:
   $$\text{Expected Cash} = \text{Opening Cash} + \text{Cash In} - \text{Cash Out}$$
3. Operator enters actual physical cash counted.
4. Computes cash discrepancy:
   $$\text{Variance} = \text{Actual Cash Counted} - \text{Expected Cash}$$
5. Verifies digital breakdown per method (InstaPay, Bank, Card, Wallets).
6. Archives closing snapshot and prints a physical financial closing receipt.

---

## F. Transaction Safety, Idempotency & Concurrency

### 1. Re-entrant Transactions with `SAVEPOINT`
SQLite transactions are wrapped in `executeTransaction(fn)`:
```javascript
executeTransaction((db) => {
  // Nested calls use SAVEPOINT sp_1, sp_2...
  // Automatically rolled back on error, committed on return
});
```

### 2. Deferred Side-Effects (`afterCommit`)
To prevent data desynchronization, file writes (like `customers.json` mirrors) and SSE broadcasts are placed in a queue that runs strictly after the outermost transaction commits:
```javascript
afterCommit(() => {
  syncCustomersJson();
  broadcastSSE('CHECKOUT_COMPLETED', payload);
});
```

### 3. Idempotency Middleware
All mutating financial endpoints intercept `Idempotency-Key` or `x-idempotency-key`:
- Look up existing key in `idempotency_keys` table.
- If present, returns the cached status code and payload immediately without re-executing transactions.
- If new, executes the endpoint, stores the result, and returns the response.

---

## G. POS Checkout & Pricing Engine

### 1. 20-Minute Billing Increments
The `pricing-engine.js` bills customer stays based on the following rules:
- **First Hour:** Fixed minimum base rate according to the member's plan or room type.
- **Subsequent Time:** Billed in 20-minute chunks (1/3 of the hourly rate).
- **Daily Rate Cap:** Maximum billable amount per calendar day per room.
- **Grace Period:** Configurable grace period (default 5 minutes) before the next 20-minute interval triggers.

### 2. Atomic Checkout Flow
When a customer checks out (`POST /api/checkout`):
1. Compute stay duration and time cost.
2. Calculate drink/food orders total.
3. Compute extra Wi-Fi voucher charges.
4. Apply pre-authorized discounts.
5. Deduct customer prepaid balance (if applicable).
6. Create invoice record in `invoices`.
7. Record payment in `invoice_payments`.
8. Record ledger entry in `financial_ledger`.
9. Update customer session status to `completed`.
10. Trigger silent thermal receipt print and send WhatsApp invoice summary.

---

## H. Database Schema & Data Models

### Primary Tables
- **`customers`:** Member profile, phone, plan, NFC/Barcode ID, `balance`, `loyaltyPoints`, `isTest`.
- **`customer_sessions`:** Active & completed attendance sessions (`checkIn`, `checkOut`, `durationMinutes`, `cost`).
- **`invoices`:** Billed invoices (`invoiceNumber`, `totalAmount`, `discountAmount`, `paidAmount`, `paymentStatus`).
- **`invoice_payments`:** Atomic payment records (`amount`, `paymentMethod`, `referenceNumber`, `paymentDate`).
- **`financial_ledger`:** Unified financial transaction journal.
- **`expenses`:** Operational overhead disbursements (`amount`, `category`, `paymentMethod`, `approvedBy`).
- **`treasury_movements`:** Manual cash deposits, owner withdrawals, drawer adjustments.
- **`daily_closings`:** Daily financial reconciliation snapshots.
- **`idempotency_keys`:** Cached API responses for request deduplication.
- **`audit_logs`:** System security and modification audit trail.

---

## I. Backend API Reference

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/customers` | `GET`, `POST` | List members / Register new member |
| `/api/customers/:id` | `GET`, `PUT`, `DELETE` | Member details / Update / Delete |
| `/api/customers/:id/balance` | `POST` | Traceable balance recharge or deduction |
| `/api/checkin` | `POST` | Check in customer via Barcode/ID |
| `/api/checkout` | `POST` | Complete session, create invoice, process payment |
| `/api/orders` | `GET`, `POST` | Add consumable items to active session |
| `/api/invoices` | `GET` | Filtered invoice query |
| `/api/invoices/:id/pay` | `POST` | Post payment against outstanding invoice |
| `/api/financial/summary` | `GET` | Financial KPIs (Revenue, Collected, Net, Outstanding) |
| `/api/treasury/summary` | `GET` | Dual reconciliation balances (Cash vs. Digital) |
| `/api/treasury/movement` | `POST` | Record manual cash deposit or withdrawal |
| `/api/expenses` | `GET`, `POST` | View and record operational expenses |
| `/api/finance/daily-closing` | `GET`, `POST` | Review closing numbers / Commit daily closing |

---

## J. Frontend UI/UX Design System

- **Color Palette:**
  - Background Primary: Deep Midnight Charcoal (`#070b14`)
  - Background Surface: Dark Navy Card (`#0d1322`)
  - Accent Color: **Neon Baby-Blue / Cyan (`#00DBFF`)**
  - Ambient Glow: `0 0 16px rgba(0, 219, 255, 0.25)`
  - Status Indicators: Emerald Green (`#00e676`), Warning Amber (`#ffab00`), Danger Red (`#ff5252`)
- **Typography:**
  - Arabic Primary: `Cairo`, `Tajawal`, sans-serif
  - Numbers & Currency: Monospace tabular numerals (`JetBrains Mono`, `Consolas`)
- **Layout:**
  - Tabbed sub-navigation in the Financial Command Center (Overview, General Ledger, Invoices, Cash Drawer, Daily Closing).
  - Responsive KPI cards displaying amounts in Egyptian Pounds (`EGP`).

---

## K. Hardware Integration & Silent Printing

- **Scanner Input:** Global window keypress listener with 35ms debounce detection distinguishes human keystrokes from instant hardware barcode bursts.
- **Thermal Printing:** 
  - Windows GDI printing via PowerShell / native spooler.
  - ESC/POS direct binary stream support.
  - Receipt generation format: 80mm roll width, UTF-8/Arabic page code mapping, clean border separators.

---

## L. WhatsApp Automation & Microservice

- Standalone service operating on port 4000.
- Automatic QR pairing interface for WhatsApp Web session.
- Automatic message dispatch on events: `on_register` (barcode card), `on_checkin` (welcome text), `on_checkout` (invoice receipt).
- Resilient queue with retry backoff and failure logging in `whatsapp-service/data/failed_messages.json`.

---

## M. Testing, Verification & Auditing

- **Isolated Test Harness:** `scripts/setup-test-db.js` clones verified backups into sandboxed temporary environments without mutating production `data/mixpoint.db`.
- **Automated Test Coverage:**
  - Financial calculations and pricing engine: 100% pass.
  - Multi-method payment reconciliation: 100% pass.
  - Atomic invoice and general ledger integrity: 100% pass.
  - Re-entrant transactions and idempotency deduplication: 100% pass.
