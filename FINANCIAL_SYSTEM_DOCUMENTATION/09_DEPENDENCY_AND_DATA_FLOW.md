# MIX POINT POS — System Dependencies & End-to-End Data Flow

> **Document ID:** `09_DEPENDENCY_AND_DATA_FLOW`  
> **Classification:** Technical Architecture / Systems Engineering  
> **Target Audience:** Systems Architects, Senior Full-Stack Engineers, DevOps Engineers  
> **Status:** Fully Audited & Grounded in Live Source Code  
> **Primary Source Files:**  
> - [`server.js`](file:///e:/proj/mix%20point/server.js)  
> - [`db.js`](file:///e:/proj/mix%20point/db.js)  
> - [`public/app.js`](file:///e:/proj/mix%20point/public/app.js)  
> - [`public/index.html`](file:///e:/proj/mix%20point/public/index.html)

---

## 1. High-Level System Architecture Diagram

```mermaid
flowchart TD
    subgraph ClientLayer["Client Layer (Browser Runtime)"]
        UI["SPA Interface (index.html)"]
        AppController["Frontend Controller (app.js)"]
        SSEListener["SSE Real-time Listener (EventSource)"]
        UI --> AppController
        AppController -.-> SSEListener
    end

    subgraph ServerLayer["Application Server Layer (Node.js & Express)"]
        HTTPServer["HTTP Server (server.js - Port 3000)"]
        StaticServe["Static Middleware (express.static)"]
        AuthLock["Concurrency Mutex (customerOperationLocks)"]
        APIRouter["Financial & POS REST API Routes"]
        SSEBroadcaster["Real-time Event Broadcaster (/api/events)"]
        
        HTTPServer --> StaticServe
        HTTPServer --> APIRouter
        HTTPServer --> SSEBroadcaster
        APIRouter --> AuthLock
    end

    subgraph DataAccessLayer["Data Access & Business Logic (db.js)"]
        DBEngine["Database Engine Class (dbEngine)"]
        TxManager["Atomic Transaction Manager (executeTransaction)"]
        PricingEngine["Dynamic Tiered Pricing Engine"]
        SummaryEngine["Financial Aggregations & Reconciliations"]
        NormEngine["Tender Normalization Engine"]
        AuditLogger["System & Financial Audit Logger"]

        DBEngine --> TxManager
        DBEngine --> PricingEngine
        DBEngine --> SummaryEngine
        DBEngine --> NormEngine
        DBEngine --> AuditLogger
    end

    subgraph StorageLayer["Persistence Storage Engine (SQLite 3.x WAL)"]
        NativeSQLite["node:sqlite Binding (DatabaseSync)"]
        WALFile["WAL Journal File (mixpoint.db-wal)"]
        DBFile["Primary Database File (data/mixpoint.db)"]
        NativeSQLite --> DBFile
        NativeSQLite --> WALFile
    end

    AppController ==>|AJAX JSON Requests| APIRouter
    SSEBroadcaster -.->|Real-time Events| SSEListener
    APIRouter ==> DBEngine
    TxManager ==> NativeSQLite
```

---

## 2. Complete Payment Lifecycle Flowchart

```mermaid
flowchart TD
    Start([Payment Triggered: Checkout or Invoice Modal]) --> FormInput["Capture Payment Method, Amount, Ref Number & Operator"]
    FormInput --> ValidateInput{"Valid Amount > 0 and <= Remaining Debt?"}
    
    ValidateInput -- "No" --> RejectInput["Return 400 Bad Request to UI"]
    ValidateInput -- "Yes" --> CheckTender{"Is Payment Multi-Tender / Split?"}

    CheckTender -- "Yes" --> ValidateSplit{"Sum of Split Parts == Invoice Remainder?"}
    ValidateSplit -- "No" --> RejectSplit["Return Validation Error"]
    ValidateSplit -- "Yes" --> NormSplit["Normalize Each Component Method"]

    CheckTender -- "No" --> NormSingle["Normalize Tender via normalizePaymentMethod()"]
    
    NormSplit --> BeginTx["Execute Atomic SQLite Transaction"]
    NormSingle --> BeginTx

    BeginTx --> CheckBalance{"Is Method == 'balance'?"}
    CheckBalance -- "Yes" --> DeductCustBalance["Verify & Deduct Customer Balance in DB"]
    CheckBalance -- "No" --> PostLedger
    DeductCustBalance --> PostLedger["INSERT INTO financial_ledger (direction: CREDIT)"]

    PostLedger --> PostPayment["INSERT INTO invoice_payments (amount, method, bDate)"]
    PostPayment --> UpdateInvoice["UPDATE invoices (paidAmount, outstandingAmount, status)"]
    
    UpdateInvoice --> RouteFunds{"Tender Classification?"}
    RouteFunds -- "Cash" --> IncDrawer["Increases Physical Cash Drawer Expected Balance"]
    RouteFunds -- "Digital (InstaPay, Bank, Card, Wallets)" --> IncDigital["Increases Digital Accounts Balance; Drawer Untouched"]

    IncDrawer --> UpdateTreasury["Increases Total Treasury Funds"]
    IncDigital --> UpdateTreasury

    UpdateTreasury --> CommitTx["COMMIT Transaction"]
    CommitTx --> AuditLog["Log Audit Entry (PAYMENT_RECEIVED)"]
    AuditLog --> SSEPush["Broadcast SSE Event (financial-update)"]
    SSEPush --> UIRefresh["UI Re-renders KPI Strip & Tables"]
    UIRefresh --> End([Payment Flow Complete])
```

---

## 3. Cash Drawer & Treasury Data Flow

```mermaid
flowchart LR
    subgraph PhysicalCashFlow["Physical Cash Drawer Operations"]
        OB["Opening Cash Float (OPENING_BALANCE)"]
        CP["Cash Invoice Collections (PAYMENT_RECEIVED)"]
        MD["Manual Deposits (CASH_IN)"]
        MW["Manual Withdrawals (CASH_OUT)"]
        CE["Cash Operational Expenses (CASH_EXPENSE)"]
        CR["Cash Customer Refunds (REFUND_ISSUED)"]
        CA["Audit Adjustments (CASH_ADJUSTMENT)"]

        OB --> DrawerCalc
        CP --> DrawerCalc
        MD --> DrawerCalc
        MW --> DrawerCalc
        CE --> DrawerCalc
        CR --> DrawerCalc
        CA --> DrawerCalc

        DrawerCalc["Drawer Formula Engine"] --> DrawerBalance["Physical Cash Drawer Balance"]
    end

    subgraph DigitalLiquidityFlow["Digital Liquidity & Bank Accounts"]
        IP["InstaPay Collections (IPN)"]
        BW["Bank Wire Collections"]
        CPOS["Card POS Settlements"]
        MC["Mobile Wallets (Vodafone Cash)"]
        DE["Digital Operational Expenses"]
        DR["Digital Customer Refunds"]

        IP --> DigCalc
        BW --> DigCalc
        CPOS --> DigCalc
        MC --> DigCalc
        DE --> DigCalc
        DR --> DigCalc

        DigCalc["Digital Reconciliation Engine"] --> DigBalance["Total Digital Funds"]
    end

    subgraph UnifiedTreasury["Unified Enterprise Treasury"]
        DrawerBalance ==> TreasurySum["Treasury Aggregation Engine"]
        DigBalance ==> TreasurySum
        TreasurySum ==> TotalTreasury["TOTAL AVAILABLE TREASURY FUNDS"]
        TotalTreasury -.-> AuditTrail["Chronological Treasury Audit Trail"]
    end
```

---

## 4. Daily Financial Closing Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor CashierManager as Manager / Cashier
    participant UI as Daily Closing Tab (app.js)
    participant Server as Express Server (server.js)
    participant DB as SQLite Engine (db.js)
    participant ClosingsTable as daily_closings Table
    participant OpsTable as cash_drawer_ops Table

    CashierManager->>UI: Select Business Date & Open Closing Tab
    UI->>Server: GET /api/financial/daily-closing?businessDate=YYYY-MM-DD
    Server->>DB: getDailyClosingPreview(businessDate)
    
    activate DB
    DB->>DB: getCashDrawerState(businessDate)
    DB->>DB: getFinancialSummary(businessDate)
    DB->>DB: Reconcile Digital Accounts (InstaPay, Bank, Card)
    DB->>ClosingsTable: Check existing status (open vs closed vs reopened)
    DB-->>Server: Preview Payload (Totals, Expected Cash, Digital Grid)
    deactivate DB

    Server-->>UI: 200 OK (Render Preview Cards & Form)
    CashierManager->>UI: Enter Actual Counted Cash & Confirm Digital Totals
    UI->>UI: Live calculate Variance = Actual - Expected

    alt Variance != 0 and Reason is Empty
        UI-->>CashierManager: Display Error: "Reason is mandatory for discrepancy"
    else Inputs are Valid
        CashierManager->>UI: Click "Confirm & Submit Daily Closing"
        UI->>Server: POST /api/financial/daily-closing/close
        Server->>DB: submitDailyClosing(payload, operator)
        
        activate DB
        Note over DB: Begin SQLite Transaction
        
        alt Variance != 0 and recordAdjustment == true
            DB->>OpsTable: INSERT CASH_ADJUSTMENT operation
            DB->>DB: Post compensatory entry to financial_ledger
        end
        
        DB->>DB: Build snapshotJson & digitalReconciliationJson
        DB->>ClosingsTable: INSERT / UPDATE daily_closings (status = 'closed')
        DB->>DB: logAudit(DAILY_CLOSING_CLOSED)
        Note over DB: Commit Transaction
        deactivate DB

        Server-->>UI: 200 OK (Closing Confirmed)
        UI-->>CashierManager: Display Success, Lock Editing, Show Thermal Print
    end
```

---

## 5. Component Dependency & Module Coupling Diagram

```mermaid
flowchart TD
    subgraph Frontend["Frontend Client Modules"]
        HTML["public/index.html (Single Page App Container)"]
        CSS["public/style.css (Tailwind & Custom CSS)"]
        App["public/app.js (8,100 Lines Monolithic Controller)"]
        
        HTML --> CSS
        HTML --> App
    end

    subgraph BackendMonolith["Backend Monolith (server.js)"]
        ServerCore["server.js (4,461 Lines HTTP / REST Router)"]
        CustomerRoutes["Customer & Session Routes"]
        FinancialRoutes["Financial & Invoice Routes (33 Endpoints)"]
        PricingRoutes["Dynamic Pricing Tier Routes"]
        AdminRoutes["Admin, Backup & Health Routes"]

        ServerCore --> CustomerRoutes
        ServerCore --> FinancialRoutes
        ServerCore --> PricingRoutes
        ServerCore --> AdminRoutes
    end

    subgraph DatabaseMonolith["Database Engine (db.js)"]
        DBCore["db.js (6,874 Lines SQLite Manager)"]
        TxModule["Transaction Manager"]
        FinancialEngine["Financial Calculations & Summaries"]
        DrawerEngine["Cash Drawer & Treasury Balances"]
        ClosingEngine["Daily Closing & Snapshot Engine"]
        LedgerEngine["General Ledger Journal Engine"]

        DBCore --> TxModule
        DBCore --> FinancialEngine
        DBCore --> DrawerEngine
        DBCore --> ClosingEngine
        DBCore --> LedgerEngine
    end

    App ==>|33 Financial Endpoints| FinancialRoutes
    App ==>|Session Operations| CustomerRoutes
    FinancialRoutes ==> FinancialEngine
    FinancialRoutes ==> DrawerEngine
    FinancialRoutes ==> ClosingEngine
    FinancialRoutes ==> LedgerEngine
    CustomerRoutes ==> LedgerEngine
```

---

## 6. Coupling Bottlenecks & Architectural Friction Points

From the dependency analysis, three major architectural bottlenecks are identified:

1. **Extreme Monolithic Files:**
   - [`db.js`](file:///e:/proj/mix%20point/db.js) (6,874 lines) and [`server.js`](file:///e:/proj/mix%20point/server.js) (4,461 lines) combine table schema, migration logic, session calculation, dynamic pricing, drawer operations, daily closing, and audit logging into single files.
   - Any refactoring risks unintended regressions due to tightly shared state and helper functions.
2. **Synchronous Main-Thread SQLite Binding:**
   - `node:sqlite` (`DatabaseSync`) executes synchronously on Node's event loop. While fast for read operations in a local single-store setup, heavy aggregations across hundreds of thousands of rows will block HTTP request serving for all connected terminals.
3. **Implicit Dual-Writing Between Modules:**
   - An expense write updates both `financial_ledger` and `cash_drawer_ops` separately before writing to `expenses`. While wrapped in transactions, this cross-table duplication increases schema rigidity.

