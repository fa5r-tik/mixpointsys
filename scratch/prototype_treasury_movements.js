const db = require('../db.js');
const rawDb = db.db;
const today = db.toLocalBusinessDate(new Date());

const isExcludeTest = true;
const bounds = db.resolveFinancialDateFilter({ range: 'customDate', customDate: today });
const startIso = bounds.startDate;
const endIso = bounds.endDate;

// 1. Drawer ops
let opWhere = "WHERE status = 'active'";
const opParams = [];
if (isExcludeTest) opWhere += ' AND isTest = 0';
opWhere += ' AND businessDate = ?';
opParams.push(today);
const drawerOps = rawDb.prepare(`SELECT * FROM cash_drawer_ops ${opWhere} ORDER BY createdAt ASC`).all(...opParams);

// 2. Cash ledger
let ledWhere = "WHERE l.status = 'posted' AND l.paymentMethod = 'cash'";
const ledParams = [];
if (isExcludeTest) ledWhere += ' AND l.isTest = 0';
if (startIso) { ledWhere += ' AND l.createdAt >= ?'; ledParams.push(startIso); }
if (endIso) { ledWhere += ' AND l.createdAt <= ?'; ledParams.push(endIso); }

const cashLedgerRows = rawDb.prepare(`
  SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
  FROM financial_ledger l
  LEFT JOIN customers c ON l.customerId = c.id
  LEFT JOIN invoices i ON l.invoiceId = i.id
  ${ledWhere}
  ORDER BY l.createdAt ASC
`).all(...ledParams);

// 3. Non-cash ledger
let nonCashWhere = "WHERE l.status = 'posted' AND (l.paymentMethod IS NULL OR l.paymentMethod != 'cash')";
const nonCashParams = [];
if (isExcludeTest) nonCashWhere += ' AND l.isTest = 0';
if (startIso) { nonCashWhere += ' AND l.createdAt >= ?'; nonCashParams.push(startIso); }
if (endIso) { nonCashWhere += ' AND l.createdAt <= ?'; nonCashParams.push(endIso); }

const nonCashLedgerRows = rawDb.prepare(`
  SELECT l.*, COALESCE(c.name, 'عميل') as customerName, COALESCE(i.invoiceNumber, l.invoiceId) as invoiceNumber
  FROM financial_ledger l
  LEFT JOIN customers c ON l.customerId = c.id
  LEFT JOIN invoices i ON l.invoiceId = i.id
  ${nonCashWhere}
  ORDER BY l.createdAt ASC
`).all(...nonCashParams);

// 4. Expenses
let expWhere = "WHERE status = 'active'";
const expParams = [];
if (isExcludeTest) expWhere += ' AND isTest = 0';
if (startIso) { expWhere += ' AND expenseDate >= ?'; expParams.push(startIso); }
if (endIso) { expWhere += ' AND expenseDate <= ?'; expParams.push(endIso); }
const expenseRows = rawDb.prepare(`SELECT * FROM expenses ${expWhere} ORDER BY expenseDate ASC`).all(...expParams);

// Collect all raw movements
const allMovements = [];

// Opening entries
const openingEntries = drawerOps.filter(o => o.opType === 'OPENING_BALANCE');
const latestOpeningEntry = openingEntries.length > 0 ? openingEntries[openingEntries.length - 1] : null;
const openingCashBalance = latestOpeningEntry ? (Number(latestOpeningEntry.amount) || 0) : 0;

for (const op of drawerOps) {
  if (op.opType === 'CASH_EXPENSE') continue;
  allMovements.push({
    id: op.id,
    type: op.opType,
    direction: op.direction,
    amount: Math.round((Number(op.amount) || 0) * 100) / 100,
    category: op.category || op.opType,
    paymentMethod: 'cash',
    accountKey: 'cash',
    accountLabel: '💵 الخزنة النقدية (Physical Cash)',
    reason: op.reason || op.notes || (op.opType === 'CASH_IN' ? 'توريد نقدية إضافي' : 'سحب نقدية'),
    operator: op.operator,
    timestamp: op.createdAt,
    businessDate: op.businessDate,
    referenceNumber: op.referenceId || op.id
  });
}

for (const r of cashLedgerRows) {
  if (r.transactionType === 'PAYMENT_RECEIVED' || r.transactionType === 'REFUND_ISSUED') {
    allMovements.push({
      id: r.id,
      type: r.transactionType === 'PAYMENT_RECEIVED' ? 'CASH_PAYMENT' : 'CASH_REFUND',
      direction: r.transactionType === 'PAYMENT_RECEIVED' ? 'IN' : 'OUT',
      amount: Math.round((Number(r.amount) || 0) * 100) / 100,
      category: r.transactionType === 'PAYMENT_RECEIVED' ? 'تحصيل فواتير نقداً' : 'استرداد نقدي',
      paymentMethod: 'cash',
      accountKey: 'cash',
      accountLabel: '💵 الخزنة النقدية (Physical Cash)',
      reason: r.description || `فاتورة #${r.invoiceNumber} (${r.customerName})`,
      operator: r.operator || 'local-system',
      timestamp: r.createdAt,
      businessDate: r.businessDate || today,
      referenceNumber: r.referenceNumber || r.invoiceNumber,
      invoiceId: r.invoiceId,
      invoiceNumber: r.invoiceNumber,
      customerName: r.customerName
    });
  }
}

for (const r of nonCashLedgerRows) {
  if (r.transactionType === 'PAYMENT_RECEIVED' || r.transactionType === 'REFUND_ISSUED') {
    const m = db.normalizePaymentMethod(r.paymentMethod);
    if (m === 'cash') continue;
    let accKey = m;
    let accLbl = '⚡ حساب إنستا باي (InstaPay)';
    if (m === 'bank_transfer') accLbl = '🏛️ الحساب البنكي (Bank)';
    else if (m === 'card') accLbl = '💳 تسويات البطاقات (Card POS)';
    else if (m === 'vodafone_cash') accLbl = '📱 محفظة إلكترونية (Digital Wallet)';
    else if (m === 'balance') accLbl = '🪙 رصيد العميل (Customer Balance)';
    else if (m === 'other' || m === 'unclassified') accLbl = '🌐 حسابات أخرى (Other Accounts)';

    allMovements.push({
      id: r.id,
      type: r.transactionType === 'PAYMENT_RECEIVED' ? (m === 'instapay' ? 'INSTAPAY_PAYMENT' : 'DIGITAL_PAYMENT') : 'DIGITAL_REFUND',
      direction: r.transactionType === 'PAYMENT_RECEIVED' ? 'IN' : 'OUT',
      amount: Math.round((Number(r.amount) || 0) * 100) / 100,
      category: r.transactionType === 'PAYMENT_RECEIVED' ? `تحصيل إلكتروني (${accLbl})` : `استرداد إلكتروني (${accLbl})`,
      paymentMethod: m,
      accountKey: accKey,
      accountLabel: accLbl,
      reason: r.description || `فاتورة #${r.invoiceNumber} (${r.customerName})`,
      operator: r.operator || 'local-system',
      timestamp: r.createdAt,
      businessDate: r.businessDate || today,
      referenceNumber: r.referenceNumber || r.invoiceNumber,
      invoiceId: r.invoiceId,
      invoiceNumber: r.invoiceNumber,
      customerName: r.customerName
    });
  }
}

for (const exp of expenseRows) {
  const isCash = exp.paymentMethod === 'cash' && exp.paidFromDrawer == 1;
  const m = db.normalizePaymentMethod(exp.paymentMethod || 'cash');
  allMovements.push({
    id: exp.id,
    type: isCash ? 'CASH_EXPENSE' : 'DIGITAL_EXPENSE',
    direction: 'OUT',
    amount: Math.round((Number(exp.amount) || 0) * 100) / 100,
    category: exp.category,
    paymentMethod: m,
    accountKey: isCash ? 'cash' : (m === 'instapay' ? 'instapay' : 'other'),
    accountLabel: isCash ? '💵 الخزنة النقدية (Physical Cash)' : (m === 'instapay' ? '⚡ حساب إنستا باي (InstaPay)' : '🌐 حسابات أخرى'),
    reason: `مصروف: ${exp.title}`,
    operator: exp.operator,
    timestamp: exp.expenseDate,
    businessDate: exp.businessDate
  });
}

// Sort chronological (ascending) to compute running balances
allMovements.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

const runningAccountBalances = {
  cash: openingCashBalance,
  instapay: 0,
  bank_transfer: 0,
  vodafone_cash: 0,
  card: 0,
  balance: 0,
  other: 0,
  unclassified: 0
};
let runningTreasuryTotal = openingCashBalance;

for (const m of allMovements) {
  const acc = runningAccountBalances.hasOwnProperty(m.accountKey) ? m.accountKey : 'other';
  const prevAccBal = runningAccountBalances[acc];
  const prevTreasury = runningTreasuryTotal;
  const amt = m.amount;

  let newAccBal = prevAccBal;
  let newTreasury = prevTreasury;

  if (m.type === 'CASH_ADJUSTMENT') {
    newAccBal = prevAccBal + amt;
    newTreasury = prevTreasury + amt;
  } else if (m.direction === 'IN') {
    newAccBal = prevAccBal + amt;
    newTreasury = prevTreasury + amt;
  } else if (m.direction === 'OUT') {
    newAccBal = prevAccBal - amt;
    newTreasury = prevTreasury - amt;
  }

  m.accountPreviousBalance = Math.round(prevAccBal * 100) / 100;
  m.accountNewBalance = Math.round(newAccBal * 100) / 100;
  m.treasuryPreviousBalance = Math.round(prevTreasury * 100) / 100;
  m.treasuryNewBalance = Math.round(newTreasury * 100) / 100;
  m.previousBalance = m.accountPreviousBalance;
  m.newBalance = m.accountNewBalance;

  runningAccountBalances[acc] = m.accountNewBalance;
  runningTreasuryTotal = m.treasuryNewBalance;
}

console.log('Final Account Balances:', runningAccountBalances);
console.log('Final Total Treasury Total:', runningTreasuryTotal);
console.log('Physical Cash:', runningAccountBalances.cash, 'InstaPay:', runningAccountBalances.instapay);

// Print all movements
console.table(allMovements.map(m => ({
  time: m.timestamp.slice(11, 19),
  type: m.type,
  method: m.paymentMethod,
  acc: m.accountKey,
  dir: m.direction,
  amt: m.amount,
  accNew: m.accountNewBalance,
  trNew: m.treasuryNewBalance,
  desc: m.reason.slice(0, 30)
})));

