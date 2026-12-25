# 🗺️ PROJECT_FILE_MAP.md: Searchable Codebase Index & Architecture Matrix

> **System Name:** MIX POINT Reception POS & Automation System  
> **Repository Path:** `e:\proj\mix point`  
> **Target Audience:** AI Assistant Engineers, System Developers, Code Reviewers  
> **Last Verified:** October 2026 (Engineering Master Audit)  

---

## 1. Feature-to-File Matrix

| Major System Feature | Frontend UI Files | Backend Route Files | Database / Model Engine | Automation / Hooks / Scripts |
| :--- | :--- | :--- | :--- | :--- |
| **Customer Registration & Barcode Creation** | `public/index.html` (modal), `public/app.js` (`submitAddUser`) | `server.js` (`POST /api/customers`) | `db.js` (`createCustomer`, `saveCustomer`, `getNextAvailableCustomerId`) | `bwip-js` (Code 128 generator), `public/barcodes/*.png` |
| **Customer Editing & Balance Updates** | `public/index.html` (modal), `public/app.js` (`submitEditUser`) | `server.js` (`POST /api/customers/:id/update`, `PUT /api/customers/:id`) | `db.js` (`saveCustomer`, `syncCustomersJson`) | `server.js` (`broadcastCustomerUpdate`) |
| **Customer Deletion & ID Reuse Safety** | `public/index.html` (modal), `public/app.js` (`executeDeleteCustomer`) | `server.js` (`DELETE /api/customers/:id`) | `db.js` (`deleteCustomer`, `getNextAvailableCustomerId`) | `test_customer_deletion_reuse_suite.js` |
| **Attendance Check-In (Scanner & Manual)** | `public/index.html` (`btnToggleCheckIn`), `public/app.js` (`performQrSearch`) | `server.js` (`POST /api/background-scan`, `POST /api/customers/check-in`) | `db.js` (`checkInCustomer`, `createActiveSession`) | `scanner-hook.cs`, `scanner-hook.ps1`, `server.js` (`claimNextWifiCode`) |
| **Attendance Check-Out & Calculations** | `public/index.html` (`checkOutModal`), `public/app.js` (`confirmModalCheckOut`) | `server.js` (`POST /api/customers/check-out`, `POST /api/background-scan`) | `db.js` (`checkOutCustomer`, `closeSessionAndCreateInvoice`) | `server.js` (`calculateDurationAndCost`, `printThermalReceiptDirect`) |
| **Pre-Checkout Scanner Discount** | `public/index.html` (`customerDiscountModal`, `custCheckoutDiscountBox`), `public/app.js` (`saveCustomerDiscountModal`, `saveCardPendingDiscount`) | `server.js` (`POST /api/customers/:id/discount`, `POST /api/background-scan`) | `db.js` (`customers.pendingDiscount`, `syncCustomersJson`) | `test_full_suite.js` (Test Group 4B) |
| **Mid-Session Orders & Consumption** | `public/index.html` (`addOrderModal`), `public/app.js` (`submitAddOrder`) | `server.js` (`POST /api/customers/:id/orders`) | `db.js` (`addCustomerOrder`) | `test_orders_indicator_suite.js` |
| **Order Cancellation & Recalculation** | `public/index.html` (`cancelOrderModal`), `public/app.js` (`executeCancelOrder`) | `server.js` (`DELETE /api/customers/:id/orders/:orderId`) | `db.js` (`cancelCustomerOrder`) | `test_cancel_order_suite.js` |
| **Wi-Fi Hotspot Allocation & Printing** | `public/index.html` (`guestWifiModal`), `public/app.js` (`confirmIssueGuestWifi`) | `server.js` (`POST /api/wifi/codes`, `POST /api/wifi/issue-guest`, `POST /api/wifi/reprint`) | `db.js` (`wifi_vouchers` table, `syncWifiCodesJson`) | `data/wifi_codes.json`, `server.js` (`printWifiVoucherReceiptDirect`) |
| **Thermal Receipt Redesign & Hourly Breakdown** | `public/index.html` (`#rcptPricingBreakdownBox`, `#printableReceipt`), `public/app.js` (`showReceiptModal`, `previewHistoricalReceiptModal`, `reprintInvoiceThermal`), `public/style.css` | `server.js` (`generateModernReceiptHtml`, `printThermalReceiptDirect`, `GET /api/financial/invoices/:id/receipt-data`, `POST /api/financial/invoices/:id/print`) | `pricing-engine.js` (`formatClearArabicDuration`, `formatArabicHourOrdinal`, `formatBreakdownRowDescription`), `db.js` (`pricingBreakdownJson`) | `launcher.js` (Edge `--kiosk-printing`), `test_receipt_redesign_suite.js` |
| **WhatsApp Direct & Event Messaging** | `public/app.js` (`sendActiveCustomerWhatsapp`, `sendWhatsappById`) | `server.js` (`POST /api/customers/:id/send-whatsapp`, `dispatchCustomerEventWhatsApp`) | `db.js` (phone lookup) | `whatsapp-service/server.js` (`POST /api/send`, `POST /api/send-template`) |
| **WhatsApp Visual Template Dashboard** | `whatsapp-service/dashboard.html` | `whatsapp-service/server.js` (`/api/templates`, `/api/send-template`, `/api/qr-image`) | `whatsapp-service/data/message_templates.json` | `whatsapp-service/data/direct_send_once_log.json` |
| **Double-Entry Financial Ledger & Invoicing** | `public/index.html` (tab), `public/app.js` (`loadFinancialLedger`, `submitRecordPayment`, `submitVoidInvoice`) | `server.js` (`GET /api/financial/invoices`, `POST /api/financial/invoices/:id/pay`, `POST /api/financial/invoices/:id/void`) | `db.js` (`financial_ledger`, `invoices`, `recordInvoicePayment`, `voidInvoice`) | `test_full_suite.js` (Test Group 4) |
| **Customer Lifetime History & Analytics** | `public/index.html` (tab), `public/app.js` (`loadSelectedCustomerHistory`, `renderCustomerHistory`) | `server.js` (`GET /api/customers/:id/history`) | `db.js` (`getCustomerHistory`) | `test_full_suite.js` (Test Group 2) |
| **Business Overview Analytics & Charts** | `public/index.html` (tab), `public/app.js` (`loadAnalyticsDashboard`, `renderAnalyticsData`) | `server.js` (`GET /api/analytics/overview`, `charts`, `products`, `customers`, `diagnostics`) | `db.js` (`getBusinessAnalytics`, `getAnalyticsCharts`) | `test_full_suite.js` (Test Group 3) |
| **Append-Only Audit Logging** | `public/index.html` (tab), `public/app.js` (`loadAuditLogs`) | `server.js` (`GET /api/audit-logs`) | `db.js` (`audit_logs` table, `logAudit`, `getAuditLogs`) | `test_master_audit_suite.js` |
| **Safe Test Data Sandbox & Cleanup** | `public/index.html` (modal), `public/app.js` (`generateIsolatedTestData`, `executeSafeTestCleanup`) | `server.js` (`POST /api/admin/test-data/generate`, `GET preview`, `POST cleanup`) | `db.js` (`generateSampleTestData`, `cleanupTestData`, `data/backups/`) | `test_full_suite.js` (Test Group 6) |
| **System Orchestration & Clean Shutdown** | Batch launchers (`start-all.bat`, `stop-all.bat`) | `launcher.js` (Supervisor) | N/A (`data/mixpoint-launcher.lock`) | `stop-all.ps1`, `whatsapp-service/.wwebjs_auth/service.lock` |
| **Universal Progressive 20-Min Billing** | `public/index.html` (tab & modals), `public/app.js` (`loadPricingModule`, `calculateLiveSessionCost`) | `server.js` (`/api/pricing/*`, `calculateDurationAndCost`) | `pricing-engine.js` (`calculateFullSessionCost`, `calculateProgressiveStayCost`), `db.js` (`sessions`, `invoices`) | `test_twenty_minute_increments_suite.js`, `test_pricing_engine_suite.js` |
| **Global Base Rate & Temporary Stay Override** | `public/index.html` (`#globalDefaultRate`), `public/app.js` (`updateGlobalRate`) | `server.js` (`GET/POST /api/settings/global-rate`) | `db.js` (`getGlobalHourlyRate`, `setGlobalHourlyRate`), `data/settings.json` | `test_global_rate_and_temporary_override_suite.js` |
| **Multi-Screen Responsive & Layout Audit** | `public/style.css`, `public/index.html`, `public/app.js` | `server.js` (`/api/health`, `/api/whatsapp/status`) | `db.js` (Roster, Invoices, Analytics) | `verify_responsive.js`, `scratch/audit_all_ui.js` |

---

## 2. API-to-Handler Map

### A. POS Reception Server (`server.js` - Port 3000)

| HTTP Method | Route Endpoint | Source Line | Primary Handler Function | Description & Side Effects |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/favicon.ico` | Line 269 | Anonymous handler | Returns inline SVG favicon (HTTP 200) |
| `GET` | `/api/events` | Line 277 | Anonymous SSE handler | Subscribes client to Server-Sent Events stream |
| `GET` | `/api/wifi/codes` | Line 1233 | Anonymous handler | Returns total, used, and remaining Wi-Fi voucher stats |
| `POST` | `/api/wifi/codes` | Line 1240 | Anonymous handler | Bulk-imports plain Wi-Fi voucher codes |
| `POST` | `/api/wifi/issue-guest` | Line 1425 | Anonymous handler | Allocates a Wi-Fi code for a guest and prints receipt |
| `POST` | `/api/wifi/reprint` | Line 1467 | Anonymous handler | Reprints an existing voucher receipt and increments count |
| `GET` | `/api/health` | Line 1482 | Anonymous handler | Returns `{ status: 'OK', uptime, time }` |
| `GET` | `/api/customers` | Line 1491 | Anonymous handler | Returns list of all active non-archived customers |
| `POST` | `/api/customers` | Line 1518 | Anonymous handler | Registers a customer, creates barcode image, sends WhatsApp |
| `PUT` | `/api/customers/:id` | Line 1602 | `handleCustomerUpdate` | Updates customer details via PUT |
| `POST` | `/api/customers/:id/update` | Line 1605 | `handleCustomerUpdate` | Updates customer details via POST |
| `POST` | `/api/customers/:id/send-whatsapp`| Line 1660 | Anonymous handler | Dispatches welcome message and barcode image via WhatsApp API |
| `GET` | `/api/whatsapp/status` | Line 1702 | Anonymous handler | Queries WhatsApp microservice `/api/status` on Port 4000 |
| `DELETE`| `/api/customers/:id` | Line 1714 | Anonymous handler | Deletes customer, frees ID, verifies customer is not inside |
| `GET` | `/api/customers/qr/:qrCode` | Line 1773 | Anonymous handler | Resolves customer by barcode / QR string |
| `POST` | `/api/customers/check-in` | Line 1808 | Anonymous handler | Checks in customer, allocates Wi-Fi code, prints thermal ticket |
| `POST` | `/api/customers/:id/orders` | Line 1886 | Anonymous handler | Appends an item to customer's active orders array |
| `DELETE`| `/api/customers/:id/orders/:orderId` | Line 1943 | Anonymous handler | Cancels an order, logs audit reason, recalculates subtotal |
| `POST` | `/api/customers/:id/discount` | Line 2028 | Anonymous handler | Sets or clears `pendingDiscount` for scanner auto-application |
| `POST` | `/api/customers/check-out` | Line 2064 | Anonymous handler | Checks out customer, applies discount, creates invoice, prints receipt |
| `POST` | `/api/customers/print-barcode` | Line 2181 | Anonymous handler | Prints a customer's personal barcode pass |
| `POST` | `/api/test-print-receipt` | Line 2197 | Anonymous handler | Sends a test receipt to the thermal printer |
| `GET` | `/preview` | Line 2219 | Anonymous handler | Serves `public/preview.html` receipt previewer |
| `POST` | `/api/background-scan` | Line 2224 | Anonymous handler | Intercepts USB hardware scanner, auto-toggles check-in / check-out |
| `GET` | `/api/customers/:id/history` | Line 2387 | Anonymous handler | Retrieves customer visits, lifetime metrics, and invoices |
| `GET` | `/api/analytics/overview` | Line 2401 | Anonymous handler | Computes revenue, visits, average stay, and occupancy |
| `GET` | `/api/analytics/charts` | Line 2418 | Anonymous handler | Computes 24-hour histogram and 7-day revenue charts |
| `GET` | `/api/analytics/products` | Line 2430 | Anonymous handler | Computes top ordered consumables and revenue contribution |
| `GET` | `/api/analytics/customers` | Line 2442 | Anonymous handler | Computes top frequent visitors and highest spenders |
| `GET` | `/api/analytics/diagnostics` | Line 2454 | Anonymous handler | Runs data consistency and integrity diagnostics |
| `GET` | `/api/financial/invoices` | Line 2464 | Anonymous handler | Lists invoices with optional customer/status filters |
| `GET` | `/api/financial/invoices/:id` | Line 2475 | Anonymous handler | Retrieves full invoice details with ledger entries |
| `GET` | `/api/financial/invoices/:id/receipt-data` | Line 2486 | Anonymous handler | Returns full receipt payload for historical invoice reprint with saved breakdown |
| `POST` | `/api/financial/invoices/:id/print` | Line 2552 | Anonymous handler | Direct thermal print for historical invoice preserving original pricing breakdown |
| `POST` | `/api/financial/invoices/:id/pay` | Line 2645 | Anonymous handler | Records full or partial invoice payment |
| `POST` | `/api/financial/invoices/:id/void` | Line 2658 | Anonymous handler | Voids an invoice and posts ledger reversal entry |
| `GET` | `/api/financial/ledger` | Line 2672 | Anonymous handler | Returns financial ledger transactions |
| `GET` | `/api/financial/summary` | Line 2682 | Anonymous handler | Computes billed, paid, and outstanding balances |
| `GET` | `/api/audit-logs` | Line 2694 | Anonymous handler | Returns system audit trail records |
| `GET` | `/api/system-logs` | Line 2704 | Anonymous handler | Returns system error logs |
| `POST` | `/api/admin/test-data/generate` | Line 2714 | Anonymous handler | Generates isolated test customers and sessions |
| `GET` | `/api/admin/test-data/preview` | Line 2739 | Anonymous handler | Returns count of active test records |
| `POST` | `/api/admin/test-data/cleanup` | Line 2748 | Anonymous handler | Creates SQLite backup and purges all test records |
| `POST` | `/api/admin/customers/archive` | Line 2762 | Anonymous handler | Archives customer records safely |
| `POST` | `/api/admin/backup` | Line 2773 | Anonymous handler | Creates an instant timestamped SQLite database backup |
| `GET` | `/api/admin/integrity-check` | Line 2787 | Anonymous handler | Runs SQLite `PRAGMA integrity_check` |
| `GET` | `/api/pricing/active` | Line 2801 | Anonymous handler | Returns the currently active immutable pricing version and tiers |
| `GET` | `/api/pricing/schedules` | Line 2814 | Anonymous handler | Returns all pricing schedules with their version counts |
| `GET` | `/api/pricing/schedules/:id` | Line 2827 | Anonymous handler | Returns full details of a pricing schedule with all immutable versions |
| `POST` | `/api/pricing/schedules` | Line 2843 | Anonymous handler | Creates a new draft pricing schedule with multi-tiered hourly rates |
| `PUT` | `/api/pricing/schedules/:id` | Line 2877 | Anonymous handler | Updates a pricing schedule (creates a new version if active/used) |
| `DELETE`| `/api/pricing/schedules/:id` | Line 2904 | Anonymous handler | Deletes an unreferenced draft pricing schedule |
| `POST` | `/api/pricing/preview` | Line 2919 | Anonymous handler | Calculates live pricing benchmarks (30m, 1h, 2h, etc.) for preview |
| `POST` | `/api/pricing/activate` | Line 2961 | Anonymous handler | Immediately activates a pricing version with Mode A or Mode B |
| `POST` | `/api/pricing/schedule-activation` | Line 3005 | Anonymous handler | Schedules a future pricing activation in persistent storage |
| `POST` | `/api/pricing/cancel-activation` | Line 3045 | Anonymous handler | Cancels a pending scheduled pricing activation |
| `GET` | `/api/pricing/activations` | Line 3066 | Anonymous handler | Retrieves persistent activation history and pending schedule queue |
| `GET` | `/api/pricing/session/:sessionId` | Line 3080 | Anonymous handler | Returns the exact pricing version and progressive breakdown for a session |

---

### B. WhatsApp Automation Microservice (`whatsapp-service/server.js` - Port 4000)

| HTTP Method | Route Endpoint | Source Line | Primary Handler Function | Description & Side Effects |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/status` | Line 370 | `getStatusPayload` | Returns `{ ready, state, lastQr, uptime }` |
| `GET` | `/status` | Line 374 | `getStatusPayload` | Alias for `/api/status` |
| `POST` | `/api/send` | Line 398 | Anonymous handler | Sends text and optional media to a WhatsApp number |
| `GET` | `/api/qr-image` | Line 486 | Anonymous handler | Renders `lastQr` as a base64 PNG data URL |
| `GET` | `/api/templates` | Line 503 | Anonymous handler | Loads all message templates from disk |
| `POST` | `/api/templates` | Line 508 | Anonymous handler | Creates a new template with media/sendOnce settings |
| `PUT` | `/api/templates/:id` | Line 536 | Anonymous handler | Updates an existing message template |
| `POST` | `/api/templates/:id/reset-log`| Line 558 | Anonymous handler | Clears the `sentLog` array for a `sendOnce` template |
| `DELETE`| `/api/templates/:id` | Line 572 | Anonymous handler | Deletes a message template from disk |
| `POST` | `/api/send-template` | Line 586 | Anonymous handler | Dispatches active templates for a trigger event |
| `POST` | `/api/logout` | Line 681 | Anonymous handler | Destroys session, restarts client |
| `POST` | `/api/reconnect` | Line 703 | Anonymous handler | Destroys client and attempts fresh reconnection |
| `GET` | `/dashboard` | Line 722 | Anonymous handler | Serves `whatsapp-service/dashboard.html` |
| `GET` | `/` | Line 725 | Anonymous handler | Alias serving `whatsapp-service/dashboard.html` |
| `ALL` | `/api/shutdown` | Line 761 | `gracefulShutdown` | Gracefully closes WhatsApp client browser and exits cleanly |

---

## 3. UI Selector-to-Event-Handler Map (`public/index.html` & `public/app.js`)

| DOM Element / Selector | Element Type | HTML Event Trigger | JS Handler (`public/app.js`) | Functional Description |
| :--- | :--- | :--- | :--- | :--- |
| `#qrInput` | `<input>` | `input` / `keydown` | `handleManualScanInput` | Main cashier barcode search input; captures keyboard scanner |
| `#btnToggleCheckIn` | `<button>` | `click` | `handleToggleCheckIn` | Toggles check-in or manual check-out for selected customer |
| `#btnSaveCardPendingDiscount`| `<button>`| `click` | `saveCardPendingDiscount` | Persists customer discount from card view to scanner engine |
| `#custCheckoutDiscountInput` | `<input>` | `input` | `handleCardDiscountChange` | Live calculation of net balance after discount in card view |
| `#btnOpenOrderAction` | `<button>` | `click` | `openAddOrderModal` | Opens order placement modal for active customer |
| `#btnCustHistory` | `<button>` | `click` | `viewCurrentCustomerHistory` | Switches to History tab for currently selected customer |
| `#btnSendWhatsappCard` | `<button>` | `click` | `sendActiveCustomerWhatsapp` | Manually sends welcome message and barcode via WhatsApp |
| `#btnConfirmCheckOut` | `<button>` | `click` | `confirmModalCheckOut` | Confirms manual check-out modal, calculates fees, prints ticket |
| `#btnSaveCustomerDiscountModal`| `<button>`| `click` | `saveCustomerDiscountModal` | Saves discount from dedicated modal directly to SQLite/scanner |
| `.btn-discount-roster` | `<button>` | `click` | `openCustomerDiscountModal` | Opens pre-checkout discount modal from table row or card |
| `.btn-order-roster` | `<button>` | `click` | `openAddOrderModal` | Opens order modal directly from table row or mobile card |
| `.btn-quick-inout` | `<button>` | `click` | `quickToggleInSpace` | Quick check-in / check-out toggle directly from table |
| `#btnSubmitAddOrder` | `<button>` | `click` | `submitAddOrder` | Submits mid-session order (tea, coffee, snack) to backend |
| `#btnConfirmCancelOrder`| `<button>`| `click` | `executeCancelOrder` | Submits item cancellation with reason to backend |
| `#btnConfirmAddUser` | `<button>` | `click` | `submitAddUser` | Submits new customer registration form |
| `#btnConfirmEditUser` | `<button>` | `click` | `submitEditUser` | Submits edited customer data (name, phone, rate) |
| `#btnConfirmDelete` | `<button>` | `click` | `executeDeleteCustomer` | Confirms customer deletion, freeing ID for future reuse |
| `#btnConfirmIssueWifi` | `<button>` | `click` | `confirmIssueGuestWifi` | Allocates next voucher and triggers silent GDI thermal printing |
| `.main-nav-tab` | `<button>` | `click` | `switchMainTab` | Switches between POS, History, Analytics, Ledger, and Tools tabs |
| `#btnTriggerBackup` | `<button>` | `click` | `triggerInstantBackup` | Creates instant timestamped SQLite backup in `data/backups/` |
| `#btnSafeCleanupTest` | `<button>` | `click` | `openCleanupConfirmModal` | Opens confirmation modal to safely purge sample test data |

---

## 4. Function-to-Caller Dependency Map

### Critical Functions in `db.js`
- **`saveCustomer(cust, isNew, operator)` (L851):**
  - *Called by:* `server.js` (`POST /api/customers`, `POST /api/customers/:id/update`, `POST /api/customers/:id/discount`, `POST /api/background-scan`, `check-in`, `check-out`).
  - *Calls:* SQLite prepared statements `INSERT INTO customers` / `UPDATE customers`, `syncCustomersJson()`, `logAudit()`.
- **`createActiveSession(cust, checkInTimestamp, hourlyRate, wifiCode, operator)` (L1080):**
  - *Called by:* `server.js` (`POST /api/customers/check-in`, `POST /api/background-scan` check-in branch).
  - *Calls:* SQLite `INSERT INTO sessions`, `logAudit()`.
- **`closeSessionAndCreateInvoice(cust, checkOutTimestamp, checkoutSummary, operator)` (L1118):**
  - *Called by:* `server.js` (`POST /api/customers/check-out`, `POST /api/background-scan` check-out branch).
  - *Calls:* SQLite `UPDATE sessions`, `INSERT INTO invoices`, `INSERT INTO financial_ledger`, `logAudit()`.
- **`getNextAvailableCustomerId()` (L772):**
  - *Called by:* `server.js` (`POST /api/customers`).
  - *Calls:* SQLite queries finding the lowest unused numeric suffix (`CUST-XXXX`).
- **`deleteCustomer(id, operator)` (L925):**
  - *Called by:* `server.js` (`DELETE /api/customers/:id`).
  - *Calls:* SQLite `DELETE FROM customers WHERE id = ?`, `syncCustomersJson()`, `logAudit()`.
- **`cleanupTestData(operator)` (L2370):**
  - *Called by:* `server.js` (`POST /api/admin/test-data/cleanup`), `test_full_suite.js`.
  - *Calls:* `createInstantBackup()`, SQLite `DELETE FROM ... WHERE isTest = 1`, `syncCustomersJson()`.

### Critical Functions in `server.js`
- **`calculateDurationAndCost(...)` (L385):**
  - *Called by:* `server.js` (`POST /api/customers/check-out`, `POST /api/background-scan` check-out branch).
  - *Routes to:* `pricingEngine.calculateFullSessionCost(...)`.
- **`printThermalReceiptDirect(...)` (L946):**
  - *Called by:* `server.js` (`POST /api/customers/check-out`, `POST /api/background-scan` check-out branch).
  - *Calls:* `generateModernReceiptHtml()`, `enqueuePrintJob()`.
- **`enqueuePrintJob(jobName, htmlContent, onCompleteMsg)` (L893):**
  - *Called by:* `printThermalReceiptDirect`, `printCheckInThermalReceiptDirect`, `printWifiVoucherReceiptDirect`.
  - *Mechanism:* Serialized chained Promise queue with isolated `EdgeSilentPOS_${jobId}` profiles.
- **`dispatchCustomerEventWhatsApp(phone, triggerType, customerData)` (L239):**
  - *Called by:* `server.js` (registration, check-in, check-out).
  - *Dispatches:* HTTP POST to `http://localhost:4000/api/send-template`.

---

## 5. Data-File-to-Reader/Writer Map

| Data File Path | Format / Engine | Writing Modules & Functions | Reading Modules & Functions | Risk / Concurrency Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| `data/mixpoint.db` | SQLite 3 (WAL Mode) | `db.js` (All mutation functions using prepared transactions) | `db.js` (All query functions), `server.js` | ACID compliant; WAL mode supports concurrent readers without blocking writes. |
| `data/customers.json` | JSON Flat-File | `db.js` (`syncCustomersJson`), `server.js` (`saveCustomers`) | `server.js` (`getCustomers`), `db.js` | Written atomically via temporary file (`.tmp`) before renaming to prevent corruption. |
| `data/wifi_codes.json` | JSON Flat-File | `db.js` (`syncWifiCodesJson`), `server.js` (`saveWifiCodes`, `claimNextWifiCode`) | `server.js` (`getWifiCodes`), `db.js` | Auto-created if missing; synced with `wifi_vouchers` SQLite table. |
| `whatsapp-service/data/message_templates.json` | JSON Flat-File | `whatsapp-service/server.js` (`saveTemplatesToDisk`) | `whatsapp-service/server.js` (`loadTemplatesFromDisk`) | Synchronous writes on template CRUD operations. |
| `whatsapp-service/data/direct_send_once_log.json` | JSON Array Flat-File | `whatsapp-service/server.js` (`recordDirectSendOnce`) | `whatsapp-service/server.js` (`getDirectSendOnceLog`) | Tracks normalized phone numbers that received direct messages. |
| `data/mixpoint-launcher.lock` | Lock File | `launcher.js` (`writeFileSync`) | `launcher.js` (`checkExistingLauncher`) | Cleaned up on process shutdown; stores launcher PID. |
| `whatsapp-service/.wwebjs_auth/service.lock` | Lock File | `whatsapp-service/server.js` (`acquireServiceLock`) | `whatsapp-service/server.js` (`releaseServiceLock`) | Enforces single instance of WhatsApp Puppeteer browser. |
| `data/backups/mixpoint_backup_*.db` | SQLite Backup File | `db.js` (`createInstantBackup`) | Manual recovery / Admin download | Timestamped snapshot generated before test data purges. |
