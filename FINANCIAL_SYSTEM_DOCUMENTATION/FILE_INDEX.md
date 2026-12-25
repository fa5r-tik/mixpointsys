# MIX POINT POS — Financial System Documentation Master Index

> **Directory:** `FINANCIAL_SYSTEM_DOCUMENTATION/`  
> **Status:** Complete (14 Technical Volumes)  
> **Audited System Version:** MIX POINT POS 2.0 (Production Build)  
> **Engine:** Node.js (v24.x) / Express / SQLite (`node:sqlite`)  
> **Database File:** `data/mixpoint.db` (180 Production Invoices, 303 Ledger Entries, 88 Payments, Clean State)

---

## 1. Master Table of Contents

The complete documentation suite consists of 14 technical volumes covering every layer of the MIX POINT POS Financial Management module:

| Volume | File Name | Primary Scope | Primary Audience |
| :---: | :--- | :--- | :--- |
| **00** | [`00_EXECUTIVE_OVERVIEW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/00_EXECUTIVE_OVERVIEW.md) | High-level system context, architecture, baseline database state, and modularization readiness. | Executives, CTO, Architects |
| **01** | [`01_FRONTEND_ARCHITECTURE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/01_FRONTEND_ARCHITECTURE.md) | Frontend component hierarchy, state variables, 7 KPI cards, 9 tabs, modals, and SSE real-time feed. | Frontend Developers, UI Designers |
| **02** | [`02_BACKEND_API_REFERENCE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/02_BACKEND_API_REFERENCE.md) | Complete REST API catalog: 33 financial endpoints with schemas, parameters, and controllers. | Backend Developers, API Consumers |
| **03** | [`03_DATABASE_SCHEMA.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/03_DATABASE_SCHEMA.md) | Schema definitions, types, foreign keys, 36 indexes, migrations pattern, and Mermaid ER diagram. | Database Engineers, DBA |
| **04** | [`04_FINANCIAL_CALCULATIONS.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/04_FINANCIAL_CALCULATIONS.md) | Mathematical formulas (KaTeX), date boundary arithmetic, and rounding rules for 23+ metrics. | Financial Auditors, Backend Engineers |
| **05** | [`05_PAYMENT_METHODS_FLOW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/05_PAYMENT_METHODS_FLOW.md) | Tender lifecycle: Cash, InstaPay, Bank, Cards, Wallets, Balance, and Split Payment processing. | Payment Engineers, Integrators |
| **06** | [`06_TREASURY_AND_RECONCILIATION.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/06_TREASURY_AND_RECONCILIATION.md) | Two-tier treasury model, cash counting, variance resolution, and daily closing protocol. | Treasury Officers, Controllers |
| **07** | [`07_GENERAL_LEDGER.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/07_GENERAL_LEDGER.md) | Journal architecture, 8 transaction types, DEBIT/CREDIT semantics, and double-entry migration. | Accounting Engineers, Auditors |
| **08** | [`08_UI_UX_INVENTORY.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/08_UI_UX_INVENTORY.md) | DOM inventory: 151 IDs, 7 KPI cards, 9 tabs, 5 modals, form validation, and UX audit. | UI/UX Designers, Frontend Devs |
| **09** | [`09_DEPENDENCY_AND_DATA_FLOW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/09_DEPENDENCY_AND_DATA_FLOW.md) | 5 system Mermaid diagrams: Architecture, Payment Flow, Treasury Flow, Closing Flow, Coupling. | Systems Architects, DevOps |
| **10** | [`10_BUGS_AND_TECHNICAL_DEBT.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/10_BUGS_AND_TECHNICAL_DEBT.md) | Technical debt audit, duplicated logic, synchronous SQLite risks, security gaps, and RBAC lack. | Lead Architects, Security Officers |
| **11** | [`11_TESTING_AND_COVERAGE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/11_TESTING_AND_COVERAGE.md) | Test suites review: 212 assertions, `isTest` isolation, headless browser testing, and coverage gaps. | QA Engineers, Test Specialists |
| **12** | [`12_REFACTORING_RECOMMENDATIONS.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/12_REFACTORING_RECOMMENDATIONS.md) | 5-phase actionable refactoring roadmap: domain decomposition, double-entry, and ES modules. | Engineering Leads, CTO |
| **INDEX**| [`FILE_INDEX.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/FILE_INDEX.md) | Master directory index, role-based reading guides, and cross-reference catalog. | All Readers |

---

## 2. Role-Based Reading Guides

### 2.1. For Backend & Database Architects (Refactoring Focus)
Recommended Reading Order:
1. [`00_EXECUTIVE_OVERVIEW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/00_EXECUTIVE_OVERVIEW.md): Understand the business domain and current baseline.
2. [`03_DATABASE_SCHEMA.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/03_DATABASE_SCHEMA.md): Master the table schema, indexes, and constraints.
3. [`02_BACKEND_API_REFERENCE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/02_BACKEND_API_REFERENCE.md): Audit the 33 API routes and parameters.
4. [`10_BUGS_AND_TECHNICAL_DEBT.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/10_BUGS_AND_TECHNICAL_DEBT.md): Understand coupling bottlenecks and performance risks.
5. [`12_REFACTORING_RECOMMENDATIONS.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/12_REFACTORING_RECOMMENDATIONS.md): Follow the proposed 5-phase domain-driven modularization plan.

---

### 2.2. For Financial Controllers & Auditors
Recommended Reading Order:
1. [`04_FINANCIAL_CALCULATIONS.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/04_FINANCIAL_CALCULATIONS.md): Verify exact mathematical formulas for Billed vs. Collected vs. Net.
2. [`06_TREASURY_AND_RECONCILIATION.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/06_TREASURY_AND_RECONCILIATION.md): Understand how Physical Cash Drawer is segregated from Digital Funds (InstaPay/Bank/Cards).
3. [`05_PAYMENT_METHODS_FLOW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/05_PAYMENT_METHODS_FLOW.md): Trace multi-tender split payments and voiding/refund rules.
4. [`07_GENERAL_LEDGER.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/07_GENERAL_LEDGER.md): Review transaction types and DEBIT/CREDIT direction conventions.

---

### 2.3. For Frontend & UI/UX Engineers
Recommended Reading Order:
1. [`01_FRONTEND_ARCHITECTURE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/01_FRONTEND_ARCHITECTURE.md): Review component tree and global filter state.
2. [`08_UI_UX_INVENTORY.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/08_UI_UX_INVENTORY.md): Consult exact DOM IDs, event handlers, and modal parameters.
3. [`02_BACKEND_API_REFERENCE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/02_BACKEND_API_REFERENCE.md): Check request/response payloads for AJAX integration.
4. [`09_DEPENDENCY_AND_DATA_FLOW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/09_DEPENDENCY_AND_DATA_FLOW.md): View Mermaid sequence diagrams for payment and closing workflows.

---

### 2.4. For QA Engineers & Test Automation Specialists
Recommended Reading Order:
1. [`11_TESTING_AND_COVERAGE.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/11_TESTING_AND_COVERAGE.md): Master the 212 existing assertions and headless puppeteer scripts.
2. [`04_FINANCIAL_CALCULATIONS.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/04_FINANCIAL_CALCULATIONS.md): Build edge-case assertions for date boundary math and rounding tolerances.
3. [`05_PAYMENT_METHODS_FLOW.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/05_PAYMENT_METHODS_FLOW.md): Construct test matrices for multi-part split payments.
4. [`10_BUGS_AND_TECHNICAL_DEBT.md`](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/10_BUGS_AND_TECHNICAL_DEBT.md): Build negative regression tests for known race-condition and input gaps.

---

## 3. Key Architectural Constants & Cross-References

| Concept / Metric | Technical Value | Reference Location |
| :--- | :--- | :--- |
| **Base Currency** | Egyptian Pound (EGP) | [04_FINANCIAL_CALCULATIONS.md](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/04_FINANCIAL_CALCULATIONS.md) |
| **Week Start Day** | Saturday (Egypt Standard: `(dow + 1) % 7`) | [04_FINANCIAL_CALCULATIONS.md#21](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/04_FINANCIAL_CALCULATIONS.md#21) |
| **Epsilon Debt Tolerance** | $0.009\text{ EGP}$ / $0.001\text{ EGP}$ | [db.js#L2755](file:///e:/proj/mix%20point/db.js#L2755) |
| **Database File** | `data/mixpoint.db` (WAL Mode) | [03_DATABASE_SCHEMA.md#1](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/03_DATABASE_SCHEMA.md#1) |
| **Test Flag Column** | `isTest INTEGER DEFAULT 0` | [03_DATABASE_SCHEMA.md#6](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/03_DATABASE_SCHEMA.md#6) |
| **Physical Drawer Bal.** | $1,060.00\text{ EGP}$ (Baseline state) | [06_TREASURY_AND_RECONCILIATION.md#1](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/06_TREASURY_AND_RECONCILIATION.md#1) |
| **Digital Funds (IPN)** | $245.00\text{ EGP}$ (Baseline state) | [06_TREASURY_AND_RECONCILIATION.md#1](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/06_TREASURY_AND_RECONCILIATION.md#1) |
| **Total Treasury Funds** | $1,305.00\text{ EGP}$ (Baseline state) | [06_TREASURY_AND_RECONCILIATION.md#1](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/06_TREASURY_AND_RECONCILIATION.md#1) |
| **Active Production Invoices** | 180 Invoices (\$1,235.00 EGP) | [00_EXECUTIVE_OVERVIEW.md#4](file:///e:/proj/mix%20point/FINANCIAL_SYSTEM_DOCUMENTATION/00_EXECUTIVE_OVERVIEW.md#4) |

