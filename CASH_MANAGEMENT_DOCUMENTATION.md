# MIX POINT POS — Cash Drawer Management & Daily Financial Closing Documentation

## 1. Cash Drawer Management (`إدارة الخزنة النقدية`)

The Cash Drawer module tracks the exact physical cash inside the MIX POINT reception drawer and isolates physical cash movements from electronic payments (`InstaPay`, `Vodafone Cash`, `Card`, `Customer Balance`).

### 1.1 Expected Cash Balance Formula

Implemented in [`getCashDrawerState`](file:///e:/proj/mix%20point/db.js#L3712-L3959):

$$\text{Expected Cash Balance} = \text{Opening Cash Balance} + \text{Cash Payments Received} + \text{Other Cash In} - \text{Cash Refunds} - \text{Cash Withdrawals} - \text{Cash Expenses} + \text{Audited Cash Adjustments}$$

Where:
1. **Opening Cash Balance (`الرصيد الافتتاحي`):** Entered by the administrator via `POST /api/financial/cash-drawer/opening` (`setOpeningCashBalance`).
2. **Cash Payments Received (`مبيعات الكاش المحصلة`):** Sum of `PAYMENT_RECEIVED` ledger entries where `paymentMethod = 'cash'` (includes the cash portion of split payments; strictly excludes `instapay` and other non-cash methods).
3. **Other Cash In (`توريد نقدية إضافية`):** Sum of active `CASH_IN` operations in `cash_drawer_ops` (e.g., adding change/petty cash to the drawer).
4. **Cash Refunds (`المرتجعات النقدية`):** Sum of `REFUND_ISSUED` ledger entries where `paymentMethod = 'cash'`.
5. **Cash Withdrawals (`سحوبات نقدية من الخزنة`):** Sum of active `CASH_OUT` operations in `cash_drawer_ops` (e.g., owner cash sweep or safe drop).
6. **Cash Expenses (`مصروفات نقدية من الدرج`):** Sum of active expenses in `expenses` where `paymentMethod = 'cash'` and `paidFromDrawer = 1`. Non-cash expenses (e.g., paid via InstaPay) do not reduce the physical cash drawer balance.

---

## 2. Manual Cash Counting & Auditable Adjustments (`الجرد الفعلي والتسويات`)

Implemented in [`recordCashCountAndAdjustment`](file:///e:/proj/mix%20point/db.js#L4089-L4215):

- **No Arbitrary Direct Editing:** The calculated expected cash balance cannot be overwritten arbitrarily.
- **Variance Calculation:**
  $$\text{Variance (الفرق)} = \text{Actual Counted Cash (النقدية الفعلية المعدودة)} - \text{Expected Cash Balance (الرصيد المتوقع)}$$
- **Mandatory Explanation on Variance:** If $\text{Variance} \neq 0$, the backend rejects any adjustment request that does not provide a clear explanation (`reason`).
- **Full Audit Trail:** Every manual count adjustment records:
  - `previousBalance` (Expected balance before adjustment)
  - `adjustmentAmount` (Signed variance: positive for surplus, negative for shortage)
  - `newBalance` (Reconciled balance matching actual counted cash)
  - `reason` (Mandatory explanation)
  - `operator` (User responsible)
  - `timestamp` (ISO-8601 timestamp)
  - Corresponding `CASH_ADJUSTMENT` entry in both `cash_drawer_ops`, `financial_ledger`, and `audit_logs`.

---

## 3. Daily Financial Closing Workflow (`إغلاق يومية الخزنة`)

Implemented in [`getDailyClosingPreview`](file:///e:/proj/mix%20point/db.js#L4218-L4289), [`submitDailyClosing`](file:///e:/proj/mix%20point/db.js#L4291-L4585), and [`reopenDailyClosing`](file:///e:/proj/mix%20point/db.js#L4587-L4658):

### 3.1 Step-by-Step Closing Procedure
1. **Select Business Date:** Choose the target business day (`YYYY-MM-DD`).
2. **Automated Financial Review:** The system displays live reconciled figures for that business date:
   - Total Billed Revenue & Total Collected Payments
   - Net Cash Revenue vs. InstaPay Revenue vs. Other Payment Methods
   - Session Revenue vs. Drinks & Food Revenue vs. Additional Services
   - Operational Expenses & Cash Drawer Withdrawals
   - Expected Cash Balance in Drawer
3. **Enter Actual Counted Cash:** The administrator enters the physical cash counted in the drawer.
4. **Variance Verification:** The UI and backend compute the exact variance (`Actual Counted Cash - Expected Cash Balance`). If a variance exists, a reason is required.
5. **Confirm Daily Closing:** Generates and persists an immutable closing record (`CLS-YYYYMMDD-...`) in `daily_closings` with a full JSON snapshot (`snapshotJson`) of all category, payment, product, and drawer metrics, and enables one-click printing of the Daily Closing Report.

### 3.2 Duplicate Closing Prevention & Authorized Reopening
- **Duplicate Prevention:** Once a business date has `status = 'closed'`, any subsequent attempt to close the same date is blocked (`400 Bad Request`).
- **Authorized Reopening (`إعادة فتح اليومية للتصحيح`):** If an authorized administrator needs to amend or re-reconcile a closed day, they must invoke `POST /api/financial/daily-closing/reopen` with:
  - `businessDate` / `closingId`
  - `reopenedBy` (Operator identity)
  - `reason` (Mandatory explanation for reopening)
- All reopening events are appended to `reopenHistoryJson` on the `daily_closings` record and logged in `audit_logs` (`DAILY_CLOSING_REOPENED`).
- **Late-Arriving Transactions:** Closing a business day never blocks legitimate late-arriving POS checkouts or payments; any transaction recorded after `closedAt` is explicitly surfaced in `lateTransactionsAfterClosing` and accounted for in its actual timestamp period.

