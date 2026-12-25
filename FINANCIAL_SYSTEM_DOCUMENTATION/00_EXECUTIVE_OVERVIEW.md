# 00 — Executive Overview & System Architecture

## MIX POINT POS — Financial Management Module Technical Reverse Engineering

---

### 1. Document Control & Mission Statement

| Property | Specification |
| :--- | :--- |
| **Project Name** | MIX POINT Co-Working Space Reception POS & Financial Command Center |
| **Document Version** | 1.0.0 (Reverse Engineering & Architectural Reference) |
| **Status** | Authoritative System Documentation (Read-Only Audit) |
| **Target Audience** | Senior Software Architects, Financial Systems Engineers, Full-Stack Developers |
| **Purpose** | Comprehensive reverse engineering and complete documentation of the financial system to guide upcoming structural refactoring and optimization. |
| **Source Repositories** | `e:\proj\mix point` |
| **Audit Date** | November 2026 |

> [!IMPORTANT]
> **Zero Code Modification Directive:** This documentation represents an exhaustive, read-only reverse engineering analysis of the live system. Every formula, database column, endpoint, and UI element documented herein has been extracted directly from the actual codebase and verified against the running SQLite database and Node.js server.

---

### 2. High-Level System Architecture

MIX POINT POS is a specialized on-premise Point of Sale and Co-Working Space management application. The Financial Management subsystem controls customer session billing, drinks and food cafeteria sales, Wi-Fi card revenue, operational expenses, multi-channel payment reconciliation (Cash, InstaPay, Bank Transfer, Wallets, Cards), cash drawer tracking, and daily accounting closing.

```mermaid
flowchart TB
    subgraph ClientLayer ["Client Presentation Layer (Browser SPA)"]
        UI_POS["POS Reception & Checkout Modal\npublic/index.html & app.js"]
        UI_FIN["Financial Command Center\n(#financialsTabContent - 9 Navigation Tabs)"]
        UI_DRAWER["Treasury & Cash Drawer Management\n(#finSecCashDrawer)"]
        UI_CLOSING["Daily Financial Closing\n(#finSecDailyClosing)"]
        UI_LEDGER["Invoices & General Ledger Tables\n(#finSecTransactions)"]
    end

    subgraph TransportLayer ["Network & Real-time Layer"]
        HTTP["RESTful HTTP API / JSON\nExpress 4.19.2 (port 3000)"]
        SSE["Server-Sent Events (SSE)\nGET /api/events"]
    end

    subgraph ServerLayer ["Backend Application Layer"]
        SRV["API Gateway & Controllers\nserver.js"]
        PRICING["Dynamic Tiered Pricing Engine\npricing-engine.js"]
        DB_ENGINE["Relational Financial Engine\ndb.js (6,874 lines)"]
    end

    subgraph DataLayer ["Persistence Layer (SQLite WAL)"]
        SQLITE["SQLite Database (WAL Mode)\ndata/mixpoint.db via node:sqlite DatabaseSync"]
        TBL_INV["invoices & invoice_payments"]
        TBL_SESS["sessions & customers"]
        TBL_LEDGER["financial_ledger (Append-Only)"]
        TBL_DRAWER["cash_drawer_ops"]
        TBL_CLOSING["daily_closings"]
        TBL_EXP["expenses"]
        JSON_SYNC["Legacy JSON Mirrors\ndata/customers.json & wifi_codes.json"]
    end

    ClientLayer <--> TransportLayer
    TransportLayer <--> ServerLayer
    ServerLayer <--> DataLayer
```

---

### 3. Core Financial Capabilities & Modules

The financial system is divided into eight primary functional domains:

1. **Session & Hourly Billing Engine (`pricing-engine.js` & `db.js`)**:
   - Manages dynamic pricing schedules (`pricing_schedules`), versioned tiers (`pricing_versions`, `pricing_tiers`), and scheduled activations (`pricing_activations`).
   - Calculates time charges based on exact minute increments, rounded to 1 decimal place, with minimum charges and post-final-tier policies.
   - Computes Wi-Fi card fees (first card complimentary, additional cards billed at 15 EGP).

2. **Food & Beverage (Cafeteria) Revenue (`getDrinksAndFoodAnalytics`)**:
   - Integrates product catalog pricing with session checkout orders.
   - Automatically classifies items into hot drinks, cold drinks, water, and food/snacks using heuristic keyword matching.
   - Tracks cancelled/voided orders and calculates collected vs. outstanding order revenue using invoice collection ratios.

3. **Invoicing & Payment Processing (`invoices` & `invoice_payments`)**:
   - Generates unique invoice numbers (format: `REC-XXXX`).
   - Distinguishes billed amounts from collected amounts.
   - Supports atomic split payments across multiple payment methods (`cash`, `instapay`, `bank_transfer`, `card`, `vodafone_cash`, `balance`).
   - Handles customer account balance deductions and refunds.

4. **Multi-Account Treasury Management (`getCashDrawerState`)**:
   - Maintains strict separation between **Physical Cash** and **Digital Balances**.
   - Calculates **Physical Cash Drawer Balance** from cash-only inflows, outflows, expenses, and auditable adjustments.
   - Tracks digital accounts: InstaPay (IPN), Bank Transfers, Electronic Wallets, and Card POS settlements.
   - Aggregates **Total Available Treasury Funds** as the sum of physical cash and all reconciled digital accounts.

5. **Treasury Audit Trail & Movement Log (`cash_drawer_ops` & `financial_ledger`)**:
   - Unifies all cash operations, sales collections, refunds, and operational expenses into a single chronological stream.
   - Dynamically calculates running account balances and running total treasury balances for every transaction.
   - Provides instant client-side filtering by financial account and transaction direction.

6. **Operational Expense Tracking (`expenses`)**:
   - Categorizes business expenditures (supplies, maintenance, cafeteria stock, utilities, salaries, other).
   - Distinguishes expenses paid directly from the physical drawer (`paidFromDrawer = 1`) from external or electronic expenses.
   - Generates debit entries in the general ledger upon posting.

7. **Daily Financial Closing & Authorized Reopening (`daily_closings`)**:
   - Three-step wizard: Revenue review, physical cash drawer reconciliation, and digital payment account verification.
   - Validates physical cash variance and mandates explanatory notes for discrepancies.
   - Freezes the business day snapshot in JSON and blocks duplicate closings.
   - Implements an authorized reopening protocol requiring administrator credentials and reason logging.

8. **General Ledger & Financial Reporting (`financial_ledger` & `getFinancialSummary`)**:
   - Provides a transaction journal recording double-entry-aligned `DEBIT` and `CREDIT` movements.
   - Powers the executive KPI strip and interactive trend charts.
   - Supports 9 date filter presets (`today`, `yesterday`, `thisWeek`, `thisMonth`, `last7days`, `last30days`, `lastMonth`, `customDate`, `customRange`).

---

### 4. Current Database State & Integrity Baseline

As of the audit baseline (business date `2026-11-09`), the SQLite database (`data/mixpoint.db`) exhibits zero corruption and clean test data isolation:

| Database Entity | Production Count | Test Count (`isTest = 1`) | Status |
| :--- | :---: | :---: | :--- |
| `invoices` | **180** | 0 | 100% Intact |
| `financial_ledger` | **303** | 0 | 100% Intact |
| `invoice_payments` | **88** | 0 | 100% Intact |
| `cash_drawer_ops` | **5** | 0 | 100% Intact |
| `expenses` | **1** | 0 | 100% Intact |
| `daily_closings` | **0** | 0 | Ready for first closing |
| `sessions` | **180** | 0 | 100% Intact |
| `customers` | **162** | 0 | 100% Intact |

---

### 5. Verified Key Financial Metrics (Live System Snapshot)

For the operating business day `2026-11-09`, the centralized financial engine computes the following authoritative figures:

- **Total Revenue (Billed)**: `1,235.00 EGP`
- **Total Collected (Gross)**: `1,235.00 EGP`
- **Cash Revenue**: `990.00 EGP` (9 cash transactions)
- **InstaPay Revenue**: `245.00 EGP` (2 transactions: 150 EGP + 95 EGP)
- **Other Payment Methods**: `0.00 EGP`
- **Total Outstanding**: `0.00 EGP`
- **Total Operational Expenses**: `0.00 EGP`
- **Net Revenue**: `1,235.00 EGP`
- **Physical Cash Drawer Balance**: `1,060.00 EGP` ($0\text{ opening} + 990\text{ sales} + 415\text{ cash in} - 345\text{ cash out}$)
- **InstaPay Account Balance**: `245.00 EGP`
- **Total Available Treasury Funds**: `1,305.00 EGP` ($1,060\text{ cash} + 245\text{ instapay}$)

---

### 6. Architectural Observations & Restructuring Readiness

1. **Monolithic Architecture**: The core logic is concentrated in two major files: [`db.js`](file:///e:/proj/mix%20point/db.js) (6,874 lines) and [`server.js`](file:///e:/proj/mix%20point/server.js) (4,461 lines). While functionally robust, modularization into domain services (`InvoicingService`, `TreasuryService`, `LedgerService`, `ClosingService`) will greatly improve maintainability.
2. **Single-File Frontend**: The UI resides in [`public/index.html`](file:///e:/proj/mix%20point/public/index.html) (4,148 lines) and [`public/app.js`](file:///e:/proj/mix%20point/public/app.js) (8,100 lines). Componentization will eliminate UI code duplication.
3. **Transaction Safety**: Financial writes are guarded by `BEGIN IMMEDIATE` / `COMMIT` transactions in SQLite, guaranteeing ACID consistency.
4. **Test Isolation**: A comprehensive testing harness (`isTest = 1`) allows automated integration tests to run without contaminating production ledgers.

---

### Cross-Reference Index
- [Frontend Architecture & Component Breakdown](01_FRONTEND_ARCHITECTURE.md)
- [Backend API Reference & Route Catalog](02_BACKEND_API_REFERENCE.md)
- [Database Schema & ER Relationships](03_DATABASE_SCHEMA.md)
- [Comprehensive Financial Calculations & Formulas](04_FINANCIAL_CALCULATIONS.md)

