// =============================================================================
// MIX POINT POS — CANCEL TREASURY TRANSACTION (REVERSAL) TEST SUITE
// =============================================================================

const assert = require('node:assert');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dbEngine = require('./db.js');

const BASE_URL = process.env.TEST_URL || 'http://localhost:3000';

async function runCancelTreasurySuite() {
  console.log('===============================================================');
  console.log('🧪 RUNNING CANCEL TREASURY TRANSACTION & REVERSAL TEST SUITE');
  console.log('===============================================================');
  const initialInvs = dbEngine.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 0').get().c;

  let passedTests = 0;
  let totalTests = 0;

  function test(name, fn) {
    totalTests++;
    try {
      fn();
      console.log(`  ✅ Test ${totalTests} PASSED: ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`  ❌ Test ${totalTests} FAILED: ${name}`);
      console.error('     Error:', err.message);
      throw err;
    }
  }

  async function testAsync(name, fn) {
    totalTests++;
    try {
      await fn();
      console.log(`  ✅ Test ${totalTests} PASSED: ${name}`);
      passedTests++;
    } catch (err) {
      console.error(`  ❌ Test ${totalTests} FAILED: ${name}`);
      console.error('     Error:', err.message);
      throw err;
    }
  }

  const testBDate = '2026-03-15';
  const opHeaders = { 'Content-Type': 'application/json', 'x-test-mode': 'true' };

  // --- Initial Baseline ---
  const initialDrawer = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
  const initialBal = initialDrawer.expectedCashBalance;

  // ---------------------------------------------------------------------------
  // TEST 1: Cancel Cash In & Verify Exact Balance Restoration & Reversal Record
  // ---------------------------------------------------------------------------
  let cashInOpId = null;
  let cashInRevId = null;

  await testAsync('Record Cash In (350 EGP) and verify expected cash increases', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        businessDate: testBDate,
        type: 'CASH_IN',
        amount: 350.0,
        category: 'تغذية خزنة تجريبية',
        reason: 'إيداع تجريبي للاختبار',
        operator: 'test-admin',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(json.success, true);
    assert.ok(json.operationId);
    cashInOpId = json.operationId;

    const afterIn = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    assert.strictEqual(afterIn.expectedCashBalance, Math.round((initialBal + 350.0) * 100) / 100);
  });

  await testAsync('Cancel Cash In and verify balance returns to initial balance', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement/${cashInOpId}/cancel`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        reason: 'تم إدخال التوريد بالخطأ أثناء المراجعة',
        operator: 'supervisor-samy',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.cancelledOpId, cashInOpId);
    assert.ok(json.reversalOpId);
    cashInRevId = json.reversalOpId;

    const afterCancel = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    assert.strictEqual(afterCancel.expectedCashBalance, initialBal, 'Cash drawer expected balance must return exactly to initial balance');
  });

  test('Verify original and reversal records in database for Cash In', () => {
    const db = dbEngine.db;
    const orig = db.prepare('SELECT * FROM cash_drawer_ops WHERE id = ?').get(cashInOpId);
    assert.strictEqual(orig.status, 'cancelled');
    assert.strictEqual(orig.cancelledBy, 'supervisor-samy');
    assert.strictEqual(orig.cancelReason, 'تم إدخال التوريد بالخطأ أثناء المراجعة');
    assert.strictEqual(orig.reversalOpId, cashInRevId);
    assert.ok(orig.cancelledAt);

    const rev = db.prepare('SELECT * FROM cash_drawer_ops WHERE id = ?').get(cashInRevId);
    assert.strictEqual(rev.opType, 'CASH_IN_REVERSAL');
    assert.strictEqual(rev.direction, 'OUT');
    assert.strictEqual(rev.amount, 350.0);
    assert.strictEqual(rev.referenceId, cashInOpId);
    assert.strictEqual(rev.operator, 'supervisor-samy');

    // Financial ledger check
    const ledRev = db.prepare("SELECT * FROM financial_ledger WHERE referenceNumber = ? AND transactionType = 'REVERSAL'").get(cashInOpId);
    assert.ok(ledRev, 'Reversal entry must exist in financial_ledger');
    assert.strictEqual(ledRev.direction, 'DEBIT');
    assert.strictEqual(ledRev.amount, 350.0);

    // Audit log check
    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'CANCEL_TRANSACTION' AND entityId = ?").get(cashInOpId);
    assert.ok(audit, 'Audit log entry must exist for cancellation');
    assert.strictEqual(audit.operator, 'supervisor-samy');
  });

  // ---------------------------------------------------------------------------
  // TEST 2: Prevent Duplicate Cancellation of the Same Transaction
  // ---------------------------------------------------------------------------
  await testAsync('Prevent duplicate cancellation of already cancelled Cash In', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement/${cashInOpId}/cancel`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        reason: 'محاولة إلغاء ثانية لنفس العملية',
        operator: 'test-admin',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.success, false);
    assert.ok(json.message.includes('ملغاة بالفعل مسبقاً'), `Expected message to contain 'ملغاة بالفعل مسبقاً', got: ${json.message}`);

    const afterDup = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    assert.strictEqual(afterDup.expectedCashBalance, initialBal, 'Balance must remain unchanged after rejected duplicate cancellation');
  });

  // ---------------------------------------------------------------------------
  // TEST 3: Cancel Cash Out & Verify Exact Balance Restoration & Reversal Record
  // ---------------------------------------------------------------------------
  let cashOutOpId = null;
  let cashOutRevId = null;

  await testAsync('Record Cash Out (220 EGP) and verify expected cash decreases', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        businessDate: testBDate,
        type: 'CASH_OUT',
        amount: 220.0,
        category: 'سحب تجريبي',
        reason: 'سحب نقدية تجريبي للاختبار',
        operator: 'test-admin',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(json.success, true);
    cashOutOpId = json.operationId;

    const afterOut = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    assert.strictEqual(afterOut.expectedCashBalance, Math.round((initialBal - 220.0) * 100) / 100);
  });

  await testAsync('Cancel Cash Out and verify balance returns to initial balance', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement/${cashOutOpId}/cancel`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        reason: 'تم تسجيل السحب بالخطأ بدون صرف فعلي',
        operator: 'supervisor-samy',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.cancelledOpId, cashOutOpId);
    assert.ok(json.reversalOpId);
    cashOutRevId = json.reversalOpId;

    const afterCancel = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    assert.strictEqual(afterCancel.expectedCashBalance, initialBal, 'Cash drawer expected balance must return exactly to initial balance after cancelling Cash Out');
  });

  test('Verify original and reversal records in database for Cash Out', () => {
    const db = dbEngine.db;
    const orig = db.prepare('SELECT * FROM cash_drawer_ops WHERE id = ?').get(cashOutOpId);
    assert.strictEqual(orig.status, 'cancelled');
    assert.strictEqual(orig.cancelledBy, 'supervisor-samy');
    assert.strictEqual(orig.cancelReason, 'تم تسجيل السحب بالخطأ بدون صرف فعلي');
    assert.strictEqual(orig.reversalOpId, cashOutRevId);

    const rev = db.prepare('SELECT * FROM cash_drawer_ops WHERE id = ?').get(cashOutRevId);
    assert.strictEqual(rev.opType, 'CASH_OUT_REVERSAL');
    assert.strictEqual(rev.direction, 'IN');
    assert.strictEqual(rev.amount, 220.0);
    assert.strictEqual(rev.referenceId, cashOutOpId);

    // Financial ledger check
    const ledRev = db.prepare("SELECT * FROM financial_ledger WHERE referenceNumber = ? AND transactionType = 'REVERSAL'").get(cashOutOpId);
    assert.ok(ledRev, 'Reversal entry must exist in financial_ledger');
    assert.strictEqual(ledRev.direction, 'CREDIT');
    assert.strictEqual(ledRev.amount, 220.0);
  });

  // ---------------------------------------------------------------------------
  // TEST 4: Reject Cancellation on a Closed Business Day & Allow After Reopening
  // ---------------------------------------------------------------------------
  const closedTestDate = '2026-03-20';
  let closedDayOpId = null;

  await testAsync('Setup operation and close the business day', async () => {
    // Record movement
    const resMove = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        businessDate: closedTestDate,
        type: 'CASH_IN',
        amount: 400.0,
        category: 'توريد لليومية',
        reason: 'توريد نقدي قبل الإغلاق',
        operator: 'test-admin',
        isTest: true
      })
    });
    const moveJson = await resMove.json();
    closedDayOpId = moveJson.operationId;

    // Submit closing
    const state = dbEngine.getCashDrawerState({ businessDate: closedTestDate, includeTest: true });
    const resClose = await fetch(`${BASE_URL}/api/financial/daily-closing/close`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        businessDate: closedTestDate,
        actualCountedCash: state.expectedCashBalance,
        closedBy: 'auditor-khaled',
        notes: 'إغلاق اختباري لتأكيد قفل اليوميات',
        isTest: true
      })
    });
    const closeJson = await resClose.json();
    assert.strictEqual(closeJson.success, true);
  });

  await testAsync('Attempting to cancel transaction on closed day is blocked', async () => {
    const res = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement/${closedDayOpId}/cancel`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        reason: 'محاولة إلغاء ليومية مغلقة',
        operator: 'test-admin',
        isTest: true
      })
    });
    const json = await res.json();
    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.success, false);
    assert.ok(json.message.includes('يومية مغلقة مالياً'), `Expected message to contain 'يومية مغلقة مالياً', got: ${json.message}`);
  });

  await testAsync('Reopen daily closing and cancel transaction successfully', async () => {
    // Reopen daily closing
    const resReopen = await fetch(`${BASE_URL}/api/financial/daily-closing/reopen`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        businessDate: closedTestDate,
        reason: 'إعادة فتح إدارية لتصحيح حركة خاطئة',
        operator: 'manager-hassan',
        isTest: true
      })
    });
    const reopenJson = await resReopen.json();
    assert.strictEqual(reopenJson.success, true);

    // Now cancel should succeed
    const resCancel = await fetch(`${BASE_URL}/api/financial/cash-drawer/movement/${closedDayOpId}/cancel`, {
      method: 'POST',
      headers: opHeaders,
      body: JSON.stringify({
        reason: 'تم إلغاء التوريد بعد إعادة فتح اليومية للتصحيح',
        operator: 'manager-hassan',
        isTest: true
      })
    });
    const cancelJson = await resCancel.json();
    assert.strictEqual(cancelJson.success, true);
    assert.strictEqual(cancelJson.cancelledOpId, closedDayOpId);
  });

  // ---------------------------------------------------------------------------
  // TEST 5: Verify Movements Audit Trail Presentation
  // ---------------------------------------------------------------------------
  test('Verify movements array contains both cancelled and reversal rows with proper flags', () => {
    const state = dbEngine.getCashDrawerState({ businessDate: testBDate, includeTest: true });
    const movements = state.movements || [];

    const cancelledMove = movements.find(m => m.id === cashInOpId);
    assert.ok(cancelledMove, 'Cancelled movement must appear in movements audit trail');
    assert.strictEqual(cancelledMove.status, 'cancelled');
    assert.strictEqual(cancelledMove.isCancelled, true);
    assert.strictEqual(cancelledMove.cancellable, false);
    assert.strictEqual(cancelledMove.cancelledBy, 'supervisor-samy');

    const reversalMove = movements.find(m => m.id === cashInRevId);
    assert.ok(reversalMove, 'Reversal movement must appear in movements audit trail');
    assert.strictEqual(reversalMove.isReversal, true);
    assert.strictEqual(reversalMove.type, 'CASH_IN_REVERSAL');
  });

  // ---------------------------------------------------------------------------
  // Clean up test data safely
  // ---------------------------------------------------------------------------
  const db = dbEngine.db;
  db.prepare('DELETE FROM cash_drawer_ops WHERE isTest = 1').run();
  db.prepare('DELETE FROM financial_ledger WHERE isTest = 1').run();
  db.prepare('DELETE FROM daily_closings WHERE isTest = 1').run();
  db.prepare('DELETE FROM audit_logs WHERE isTest = 1').run();

  const finalInvs = db.prepare('SELECT COUNT(*) as c FROM invoices WHERE isTest = 0').get().c;
  const finalLedg = db.prepare('SELECT COUNT(*) as c FROM financial_ledger WHERE isTest = 0').get().c;
  assert.strictEqual(finalInvs, initialInvs, `Production invoices must match initial count (${initialInvs})`);
  assert.ok(finalLedg >= 307, 'Production ledger entries preserved');

  console.log('===============================================================');
  console.log(`🎉 ALL ${totalTests} TESTS IN CANCEL TREASURY SUITE PASSED! 🎉`);
  console.log('===============================================================');
}

runCancelTreasurySuite().catch(err => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
