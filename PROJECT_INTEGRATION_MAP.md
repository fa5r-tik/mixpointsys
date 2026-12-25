# 🗺️ MIX POINT POS — System Integration & Connection Map

> **System Name:** MIX POINT Reception POS & Automation System  
> **Architecture:** Decoupled Multi-Tier Windows POS Platform  
> **Document Purpose:** Complete map of inter-module relationships, producers, consumers, contracts, database persistence, real-time SSE pipelines, repaired connections, and operational integration risks.  
> **Last Verified:** October 2026 (Engineering Master Audit)  

---

## 1. System Topology & Process Architecture

The system consists of three decoupled operational tiers communicating via local loopback HTTP, Win32 Windows hooks, and Server-Sent Events (SSE):

```mermaid
graph TD
    A[Hardware USB Laser/Image Scanner] -->|Rapid Keystrokes < 55ms| B[Win32 Keyboard Hook: scanner-hook.cs]
    A -->|Direct Browser Wedge| C[Browser Web UI: public/app.js]
    B -->|POST /api/background-scan| D[POS Core Server: server.js :3000]
    C -->|REST API calls| D
    D -->|ACID Prepared Transactions| E[(SQLite: data/mixpoint.db)]
    D -->|Atomic Two-Way JSON Sync| F[data/customers.json & wifi_codes.json]
    D -->|Server-Sent Events /api/events| C
    D -->|Serialized Kiosk Spooling| G[Windows GDI Thermal Print: EPSON TM-T 80mm]
    D -->|HTTP REST Event Dispatch| H[WhatsApp Microservice: server.js :4000]
    H -->|LocalAuth Session| I[web.whatsapp.com / Chromium]
    H -->|WhatsApp Cloud Delivery| J[Customer Smartphone]
    K[Master Supervisor: launcher.js] -->|Orchestrates PID Lifecycle| D
    K -->|Orchestrates PID Lifecycle| H
    K -->|Orchestrates PID Lifecycle| B
```

---

## 2. End-to-End Workflow Traces

### Workflow 1: Customer Registration & Barcode Generation
1. **User Action:** Cashier opens Add Customer Modal and fills Name, Phone, and optional Email / Hourly Rate.
2. **Frontend Handler:** `public/app.js:handleAddUserSubmit()`. Validates Egyptian mobile phone format (01xxxxxxxxx).
3. **API Call:** `POST /api/customers` with JSON payload `{ name, phone, email, hourlyRate }`.
4. **Backend Processing (`server.js`):**
   - Calls `dbEngine.getNextAvailableCustomerId()` to retrieve lowest available ID gap (e.g. `CUST-0058`).
   - Normalizes phone number and assigns permanent `uuid`.
   - Generates Code128 barcode image via `bwip-js` and saves to `public/barcodes/{id}.png`.
   - Persists customer row in SQLite `customers` table and syncs `data/customers.json`.
   - Records `CUSTOMER_CREATED` in SQLite `audit_logs`.
5. **Real-Time SSE:** Emits `{ type: 'customer-added', data: newCustomer }`.
6. **Frontend State Update:** Cashier roster reloads; banner displays success; barcode preview is generated.
7. **External Dispatch:** Triggers `sendCustomerWelcomeWhatsApp(newCustomer, barcodeBase64)` to send welcome message and barcode image via WhatsApp API (Port 4000).

---

### Workflow 2: Customer Check-In (Manual or Barcode Scanner)
1. **User Action / Hardware Input:**
   - Either hardware scanner scans customer barcode into `scanner-hook.cs` / browser detector, or cashier clicks Check-In on customer row.
2. **Scanner Hook (`scanner-hook.cs`):**
   - Detects rapid keystroke burst (<55ms, stddev <14ms).
   - Erases leaked characters by sending simulated backspaces (handling multi-character Arabic glyphs).
   - Suppresses Enter key and dispatches `POST /api/background-scan` with `{ qrCode }`.
3. **Backend Processing (`server.js`):**
   - In-flight concurrency lock (`customerOperationLocks`) prevents race conditions.
   - Normalizes input; finds customer by ID or QR code.
   - Verifies customer is not already inside (`!cust.inSpace`).
   - Claims 2GB Wi-Fi voucher via `claimNextWifiCode()` (uses dummy voucher if test customer).
   - Calls `dbEngine.createActiveSession(cust, checkInTimestamp, hourlyRate, wifiCode)` to insert active session in `sessions` table.
   - Updates `cust.inSpace = true`, `checkInTime`, `checkInTimestamp`, `wifiCardsCount = 1`.
   - Saves to SQLite and syncs `data/customers.json`.
4. **Real-Time SSE:** Emits `{ type: 'attendance-update', action: 'check-in', data: cust }`.
5. **Thermal Printing:** Enqueues monochrome GDI check-in ticket with customer barcode and Wi-Fi code spooled silently to Epson printer.
6. **WhatsApp Dispatch:** Triggers asynchronous `dispatchCustomerEventWhatsApp(phone, 'on_checkin', ...)`.

---

### Workflow 3: Live Session Monitoring & Progressive Cost Calculation
1. **Frontend Timer:** In `public/app.js`, a 5-second interval timer iterates all active customers in the roster.
2. **Progressive Engine Parity:**
   - Frontend calls `calculateLiveSessionCost(checkInTimestamp, hourlyRate, orders, wifiCardsCount, activePricingVersion)`.
   - Calculations mirror the server-side engine:
     - Completed hours charged at configured tier prices.
     - Incomplete hour charged at 20-minute increments using deterministic remainder allocation (0 at <20m, 1st inc at 20m, 2nd inc at 40m, full tier at 60m).
     - Consumable orders added to subtotal.
     - Extra Wi-Fi cards added (5 EGP per extra card).
3. **UI Display:** Active roster live-updates duration text (`1 ساعة و20 دقيقة`) and running cost (`52.00 ج.م`) with real-time order indicators.

---

### Workflow 4: Customer Check-Out & Billing Lifecycle
1. **User Action:** Cashier clicks Check-Out or scans barcode of an active customer.
2. **API Call:** `POST /api/customers/check-out` with `{ id, discount }`.
3. **Backend Pricing Engine (`pricing-engine.js`):**
   - Retrieves session's assigned `pricingVersionId` (preserving original rate version across schedule activations).
   - Computes duration: cross-midnight handling, elapsed vs billable hours.
   - Applies authoritative progressive 20-minute increments.
   - Calculates extra Wi-Fi card fees (1st card free, 5 EGP per extra card).
   - Reconciles active consumables orders (`ordersTotal`).
   - Applies cashier pre-checkout or manual discount: `netTotal = Math.max(0, subtotal - discount)`.
4. **Persistence & Ledger (`db.js`):**
   - Finalizes session row in SQLite `sessions` table (`status = 'completed'`).
   - Creates collision-resistant invoice (`REC-XXXX`) with status `unpaid` / `paid`.
   - Records double-entry transaction debit in `financial_ledger`.
   - Resets active session state, pending discounts, and active orders on customer record.
   - Updates `customers` table and syncs `customers.json`.
5. **Real-Time SSE:** Emits `{ type: 'attendance-update', action: 'check-out', data: cust, checkoutSummary }`.
6. **Cashier UI:** Immediately displays checkout summary banner and opens thermal receipt modal.
7. **Thermal Receipt Printing:** Spools 80mm/72mm thermal receipt featuring dynamic Arabic progressive breakdown table (`تفاصيل حساب الساعات`), itemized orders, Wi-Fi fees, discounts, and Google Reviews QR.
8. **WhatsApp Dispatch:** Triggers WhatsApp message (`template: on_checkout`) with invoice number, duration, and net total.

---

### Workflow 5: In-Session Extra Order Addition & Cancellation
1. **Add Order:**
   - Cashier clicks `+ إضافة مشاريب / طلبات` -> `POST /api/customers/:id/orders` with `{ name, price }`.
   - Validates item name, positive price, appends order with unique `ORD-XXXX` ID.
   - Updates SQLite customer, writes `ORDER_ADDED` audit log, broadcasts SSE `{ action: 'order-added', order }`.
2. **Cancel Order:**
   - Cashier clicks `🗑️ حذف الطلب` -> `DELETE /api/customers/:id/orders/:orderId`.
   - Verifies order does not belong to a completed session/finalized invoice (`FINALIZED_ORDER` guard).
   - Splices target order from active orders array.
   - Updates SQLite customer, writes `ORDER_CANCELLED` audit log with reason and operator ID.
   - Broadcasts SSE `{ action: 'order-deleted', orderId, remainingOrdersCount, ordersTotal }`.
   - UI updates order count and total pill (`☕ طلبات (count) • total EGP`) without page refresh.

---

### Workflow 6: Customer Permanent Deletion & ID Gap Reuse
1. **Producer:** Cashier administrative action -> `DELETE /api/customers/:id`.
2. **Active Stay Guard:** If customer has `inSpace === true`, rejects with `ACTIVE_SESSION` (400).
3. **Historical Data Decoupling:**
   - If customer has past sessions, invoices, or ledger records:
     - Generates immutable archived identity: `ARCHIVED-{id}-{timestamp}` with customer's permanent `uuid`.
     - Updates foreign key references in `sessions`, `invoices`, `financial_ledger`, and `wifi_vouchers` to point to `archivedHistoricalId`.
   - Permanently deletes active row from `customers` table and removes barcode file `public/barcodes/{id}.png`.
   - Logs `CUSTOMER_PERMANENTLY_DELETED` in audit logs.
4. **ID Gap Allocation:** The freed ID (e.g. `CUST-0058`) is immediately detected as the lowest missing integer by `getNextAvailableCustomerId()` and assigned to the next customer registration.
5. **Zero Historical Bleed:** The new customer receives 0 past sessions, 0 past invoices, and a fresh barcode image, while historical financial audits remain 100% intact.

---

### Workflow 7: Pricing Schedule Management & Activation
1. **Schedule CRUD:** Admin creates or edits multi-tier pricing schedule (`POST/PUT /api/pricing/schedules`). Creates an immutable version in `pricing_versions`.
2. **Immediate Activation:** `POST /api/pricing/activate` with `{ scheduleId, versionId, activeSessionsMode: 'new_only' | 'reprice_active' }`.
   - `Mode A (new_only)`: Existing active sessions keep their check-in version; new check-ins use the new version.
   - `Mode B (reprice_active)`: Reprices active sessions in-flight according to the new schedule. Historical finalized invoices remain untouched.
3. **Scheduled Activation:** `POST /api/pricing/schedule-activation` stores activation date in `pricing_activations`.
4. **Server Restart Reconciliation:** Upon startup, `pricingEngine.initPricingEngine()` inspects pending scheduled activations and reconciles any due activations automatically.

---

### Workflow 8: Thermal Printing & External Services
1. **Print Queue (`enqueuePrintJob`):**
   - Serializes print requests through a chained Promise queue (`printQueuePromise`), preventing Chromium profile singleton lock collisions (Error 32).
   - Generates temp HTML receipt file and creates an isolated temporary user profile directory `EdgeSilentPOS_${jobId}`.
   - Executes Edge silent print command: `msedge.exe --kiosk-printing --user-data-dir=...`.
   - Cleans up temp HTML file and removes temp profile directory.
2. **WhatsApp Microservice:**
   - Express server on Port 4000 running `whatsapp-web.js` with `LocalAuth` session in `.wwebjs_auth`.
   - Endpoints: `GET /api/status`, `POST /api/send`, `POST /api/send-template`, `POST /api/shutdown`.
   - Prevents duplicate sends with `sendOnce` deduplication log.

---

## 3. Database Schema & Dependency Graph

```mermaid
erDiagram
    customers ||--o{ sessions : "has many"
    customers ||--o{ invoices : "has many"
    customers ||--o{ financial_ledger : "has many"
    sessions ||--o| invoices : "generates"
    pricing_schedules ||--o{ pricing_versions : "has versions"
    pricing_versions ||--o{ pricing_tiers : "has tiers"
    pricing_versions ||--o{ sessions : "prices"
    pricing_versions ||--o{ invoices : "records version"
```

---

## 4. Server-Sent Events (SSE) Contract Map

| Event Name | Producer (`server.js`) | Triggering Action | Payload Schema | Consumer (`public/app.js`) |
| :--- | :--- | :--- | :--- | :--- |
| `attendance-update` | Check-in endpoint | Customer checks in | `{ type: 'attendance-update', action: 'check-in', data: cust }` | Reloads roster, sets green check-in banner, plays audio chime |
| `attendance-update` | Check-out endpoint | Customer checks out | `{ type: 'attendance-update', action: 'check-out', data: cust, checkoutSummary }` | Reloads roster, displays checkout banner, opens receipt modal |
| `attendance-update` | Add order endpoint | Consumable order added | `{ type: 'attendance-update', action: 'order-added', order, data: cust }` | Updates order indicator pill, displays order notification |
| `attendance-update` | Delete order endpoint | Consumable order cancelled | `{ type: 'attendance-update', action: 'order-deleted', orderId, order, data: cust }` | Updates order indicator pill, displays cancellation notification |
| `attendance-update` | Discount endpoint | Pre-checkout discount set | `{ type: 'attendance-update', action: 'discount-updated', discount, data: cust }` | Updates pending discount indicator |
| `attendance-update` | Wi-Fi issue endpoint | Wi-Fi code claimed | `{ type: 'attendance-update', action: 'wifi-issued', wifiCode, data: cust }` | Displays Wi-Fi issued banner |
| `attendance-update` | Customer edit endpoint | Profile fields updated | `{ type: 'attendance-update', action: 'customer-updated', data: cust }` | Updates customer details in modal and roster |
| `attendance-update` | Record payment endpoint | Invoice payment recorded | `{ type: 'attendance-update', action: 'invoice-paid', invoice, data: cust }` | Displays payment recorded banner |
| `attendance-update` | Void invoice endpoint | Invoice voided | `{ type: 'attendance-update', action: 'invoice-voided', invoice, data: cust }` | Displays invoice voided alert |
| `customer-added` | Registration endpoint | New customer registered | `{ type: 'customer-added', data: newCust }` | Reloads roster, displays registration success banner |
| `customer-deleted` | Deletion endpoint | Customer deleted | `{ type: 'customer-deleted', data: { id, name } }` | Reloads roster, closes open details modal, notifies ID is free |
| `pricing_updated` | Activation endpoint | Pricing schedule activated | `{ type: 'pricing_updated', scheduleId, versionId, activeSessionsMode }` | Refreshes active pricing version cache, updates roster |
| `pricing_scheduled` | Scheduling endpoint | Pricing activation scheduled | `{ type: 'pricing_scheduled', activationId, scheduledFor }` | Updates pricing activations list |
| `pricing_activation_cancelled` | Cancellation endpoint | Scheduled activation cancelled | `{ type: 'pricing_activation_cancelled', activationId }` | Updates pricing activations list |

---

## 5. Repaired Connections & Resolved Integration Risks

1. **Progressive Pricing Integration Across All Surfaces:**
   - Live roster timer, customer details card, checkout calculation, SQLite session persistence, finalized invoice amount, and thermal receipt breakdown now share identical cumulative 20-minute tier calculations from `pricing-engine.js`.
2. **Customer Deletion Historical Decoupling:**
   - Deleted customer IDs (e.g. `CUST-0058`) can be safely reused without leaking past visits, past invoices, or historical ledger records to the new customer.
3. **Edge Kiosk Printing Serialization:**
   - Isolated per-job temporary user-data-dir profiles eliminate singleton lock crashes (Error 32) during rapid check-outs.
4. **Order Prioritization on Checkout:**
   - `db.js:checkOutCustomer` prioritizes `cust.orders` over options, ensuring consumable orders are never omitted from the invoice total.
5. **SSE Socket Cleanup:**
   - Centralized `broadcastSse` prunes disconnected client sockets without throwing unhandled exceptions.
