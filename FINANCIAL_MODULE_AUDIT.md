# تقرير التدقيق المالي الشامل والتحليل المعماري لنظام MIX POINT POS
## Financial Command Center Complete Architectural Audit & Technical Investigation

**تاريخ التدقيق:** 10 نوفمبر 2026  
**النظام:** MIX POINT Point-of-Sale & Financial Command Center  
**فريق التدقيق:** Principal Software Architect, Senior Financial Systems Engineer, Database Architect & QA  
**حالة التدقيق:** تدقيق شامل لقاعدة البيانات الحقيقية والكود البرمجي (Complete Code & Data Traceability)  

---

## 1. الملخص التنفيذي (Executive Summary)

تم إجراء فحص هندسي ومحاسبي شامل لجميع مكونات النظام المالي في MIX POINT POS، بما يشمل محرك قاعدة البيانات SQLite (`db.js`)، ومسارات الخادم وتوزيع الصلاحيات (`server.js`)، ومحرك التسعير واحتساب الجلسات (`pricing-engine.js`)، وواجهة المستخدم وجداول البيانات والأزرار التفاعلية (`public/app.js` و `public/index.html` وملفات الـ CSS).

### أبرز نتائج التدقيق:
1. **قاعدة البيانات:** تحتوي قاعدة البيانات الإنتاجية الحالية على **182 فاتورة مسجلة**، و **90 عملية سداد**، و **317 قيداً دفترياً محاسبياً**، و **15 عملية حركة نقدية بالخزنة**، و **1 سجل إغلاق يومي**. جميع السجلات التاريخية سليمة تماماً ومحفوظة بنسبة 100%.
2. **كشف سر الفرق المالي (EGP 560 vs EGP 0.00):** تم تتبع الحركة بدقة حتى مستوى السجل والمللي ثانية؛ العملية ناتجة عن فاتورة رقم `#REC-4214` صدرت اليوم بقيمة 560 جنيه وتم تحصيلها نقداً، ثم قام المسؤول بإلغائها (Void) بعد 10 دقائق بسبب "بل غلط". هذا السلوك محاسبياً صحيح في القيود (تم تسجيل Refund و Void)، ولكنه تسبب في لبس للمستخدم في الواجهة القديمة لأن الكارت الرئيسي كان يعرض إجمالي التحصيل الخام (Gross Collected = 560) كقيمة أولية بدون توضيح فوري للخصم المرتجع (-560)، بينما يعرض الإيراد (Total Revenue) بصفر لأن الفاتورة ملغاة!
3. **خلل إيهام الربط البنكي (Digital Reconciliation Auto-Confirmation):** كشف التدقيق أن شاشة مطابقة المدفوعات الرقمية الحالية تضع تلقائياً قيمة `confirmedAmount = expected` وحالة `status = 'reconciled'` في حالة عدم وجود إدخال يدوي مسبق، مما يعطي انطباعاً خادعاً بوجود ربط آلي مع البنوك أو إنستا باي، وهو ما يخالف قواعد النزاهة المالية.
4. **خلط رصيد العميل بالمدفوعات الإلكترونية:** إدراج رصيد العميل الداخلي (`balance`) ضمن طرق الدفع في المطابقة الرقمية تحت بند "طرق أخرى"، في حين أن رصيد العميل هو التزام داخلي دفتري وليس حساباً بنكياً أو سيولة نقدية.
5. **الازدحام البصري وضعف التسلسل الهرمي (UX Overcrowding):** تراكم البطاقات الإحصائية والتحليلات وجداول الفواتير والخزنة والمشروبات في شاشة واحدة أو تحت 9 تابات متداخلة، مع خطوط صغيرة وتباين غير كافٍ.

---

## 2. التحقيق الجنائي التفصيلي في فرق التحصيل (560 EGP Discrepancy Investigation)

### أ. تتبع السجل التاريخي للحركة في قاعدة البيانات
بتاريخ اليوم **10 نوفمبر 2026**، تم تتبع العمليات التالية:

1. **الساعة 10:43:05 UTC:**
   - تم تسجيل مغادرة للعميل: **احمد الاحمدي (`CUST-0101`)**.
   - أنشأ النظام فاتورة رقم **`INV-20261110-5436-5177` (إيصال `#REC-4214`)** بقيمة **560.00 جنيه** نظير مدة جلسة 14 ساعة و13 دقيقة.
   - تم تسجيل سداد فوري نقدي: `invoice_payments` بسجل رقم `PAY-20261110-MWAKAF6K1CS7` بمبلغ **560.00 جنيه** وحالة `status = 'paid'`.
   - تم إنشاء قيد مدين بالدفتر العام: `TXN-20261110-4075-5177` نوع `INVOICE_BILLED` اتجاه `DEBIT` بمبلغ 560 جنيه.
   - تم إنشاء قيد دائن بالدفتر العام: `TXN-20261110-6414-5180` نوع `PAYMENT_RECEIVED` اتجاه `CREDIT` بمبلغ 560 جنيه كاش.

2. **الساعة 10:53:04 UTC (بعد 10 دقائق بالضبط):**
   - قام الموظف بإلغاء الفاتورة بالكامل (Void Invoice) وسجل سبب الإلغاء: **"بل غلط"**.
   - قام محرك المعاملات المحاسبية (`voidInvoice`) بما يلي:
     - تحديث الفاتورة: `invoices.status = 'voided'`, `voidReason = 'بل غلط'`, `voidedAt = 2026-11-10T10:53:04.027Z`.
     - تحديث سجل الدفع: `invoice_payments.status = 'refunded'`.
     - إنشاء قيد استرداد دفتري: `TXN-20261110-6068-4027` نوع `REFUND_ISSUED` اتجاه `DEBIT` بمبلغ 560 جنيه (طريقة دفع cash).
     - إنشاء قيد عكس الفاتورة: `TXN-20261110-6357-4027` نوع `VOID` اتجاه `CREDIT` بمبلغ 560 جنيه.

### ب. كيف انعكست هذه العملية على معادلات الواجهة؟
| المفهوم المالي | الاستعلام في الكود (`db.js`) | القيمة الناتجة | كيف ظهرت في الواجهة القديمة؟ | سبب اللبس والغموض |
| :--- | :--- | :--- | :--- | :--- |
| **إجمالي الإيرادات (Total Revenue)** | `SELECT SUM(billedAmount) FROM invoices WHERE status != 'voided'` | **0.00 EGP** | ظهرت `0.00 EGP` كإجمالي الإيرادات | الفاتورة أصبحت `voided` فاستبعدت تماماً من الإيراد الاستحقاقي. |
| **إجمالي التحصيل الخام (Gross Collected)** | `SELECT SUM(amount) FROM financial_ledger WHERE transactionType = 'PAYMENT_RECEIVED'` | **560.00 EGP** | ظهرت `560.00 EGP` كإجمالي المحصل في الكارت | الكارت كان يعرض التحصيل الإجمالي قبل خصم المرتجعات! |
| **إجمالي المرتجعات (Total Refunds)** | `SELECT SUM(amount) FROM financial_ledger WHERE transactionType = 'REFUND_ISSUED'` | **560.00 EGP** | ظهرت ككتابة فرعية صغيرة جداً في الأسفل | لم تكن بارزة، فظن المستخدم أن هناك 560 تم تحصيلها ولم تدخل الإيراد! |
| **صافي التحصيل (Net Collected)** | `grossCollected - totalRefunds = 560 - 560` | **0.00 EGP** | لم تكن هي الرقم الرئيسي البارز | تم إظهار `0.00 EGP` في بطاقة صافي الإيرادات، مما زاد التناقض الظاهري. |
| **رصيد الخزنة الفعلي (Cash Balance)** | `Opening (0) + CashIn (560) - Refunds (560) = 0` | **0.00 EGP** | ظهرت الخزنة بـ `0.00 EGP` | المستخدم رأى تحصيل 560 وخزنة صفر وإيراد صفر! |

### ج. الحكم الهندسي النهائي (Engineering Verdict)
* **الحسابات والقيود في قاعدة البيانات صحيحة 100% رياضياً ومحاسبياً.**
* **الخلل هو خلل في بنية عرض المعلومات (UX & Labeling Defect):**
  1. لا يجوز إبراز التحصيل الإجمالي الخام (Gross) برقم ضخم وإخفاء المرتجعات في نص فرعي رمادي صغير.
  2. يجب أن يكون الرقم الأساسي هو **صافي المحصل الفعلي (Net Collected)**.
  3. في حال وجود فواتير ملغاة أو مرتجعات لنفس اليوم، يجب إظهار شريط شفافية: `المحصل الإجمالي (560) - المرتجعات والملغيات (560) = صافي التحصيل (0.00)`.

---

## 3. مصفوفة تتبع المؤشرات المالية الشاملة (Full Financial Traceability Matrix)

لضمان الدقة المطلقة، يوضح الجدول التالي مصدر وطريقة حساب وتأثير كل مؤشر مالي في النظام:

| المؤشر المالي | جدول المصدر (Source Table) | أعمدة المصدر (Source Columns) | معادلة الاحتساب (Calculation Formula) | شروط الفلترة وتاريخ الأعمال | هل يتأثر بالمرتجع والإلغاء؟ | نوع المؤشر (محسوب أم يدوي) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **إجمالي المفوتر (Total Billed / Revenue)** | `invoices` | `billedAmount`, `status` | `SUM(billedAmount)` | `status NOT IN ('voided', 'void') AND isTest = 0 AND createdAt BETWEEN start AND end` | نعم، يستبعد الفواتير الملغاة تماماً | محسوب آلياً |
| **إجمالي التحصيل الخام (Gross Collected)** | `financial_ledger` | `amount`, `transactionType`, `status` | `SUM(amount) WHERE transactionType = 'PAYMENT_RECEIVED'` | `status = 'posted' AND isTest = 0 AND createdAt BETWEEN start AND end` | لا يتأثر (يمثل كل ما دخل الخزينة/الحساب) | محسوب آلياً |
| **إجمالي المرتجعات (Total Refunds)** | `financial_ledger` | `amount`, `transactionType`, `status` | `SUM(amount) WHERE transactionType = 'REFUND_ISSUED'` | `status = 'posted' AND isTest = 0 AND createdAt BETWEEN start AND end` | نعم (يمثل المبالغ المستردة) | محسوب آلياً |
| **صافي التحصيل الفعلي (Net Collected)** | `financial_ledger` | `amount`, `transactionType` | `Gross Collected - Total Refunds` | نفس فلترة القيود الدفترية | نعم بالكامل | محسوب آلياً |
| **إيرادات الكاش (Cash Revenue)** | `financial_ledger` | `amount`, `paymentMethod`, `transactionType` | `SUM(PAYMENT_RECEIVED[cash]) - SUM(REFUND_ISSUED[cash])` | `paymentMethod = 'cash' AND status = 'posted'` | نعم بالخصم الفوري | محسوب آلياً |
| **إيرادات إنستا باي (InstaPay Revenue)** | `financial_ledger` | `amount`, `paymentMethod`, `transactionType` | `SUM(PAYMENT_RECEIVED[instapay]) - SUM(REFUND_ISSUED[instapay])` | `paymentMethod = 'instapay' AND status = 'posted'` | نعم بالخصم | محسوب آلياً |
| **تحويلات بنكية (Bank Transfer)** | `financial_ledger` | `amount`, `paymentMethod`, `transactionType` | `SUM(PAYMENT_RECEIVED[bank_transfer]) - SUM(REFUND_ISSUED[bank_transfer])` | `paymentMethod = 'bank_transfer' AND status = 'posted'` | نعم بالخصم | محسوب آلياً |
| **بطاقات بنكية (Cards / POS)** | `financial_ledger` | `amount`, `paymentMethod`, `transactionType` | `SUM(PAYMENT_RECEIVED[card]) - SUM(REFUND_ISSUED[card])` | `paymentMethod = 'card' AND status = 'posted'` | نعم بالخصم | محسوب آلياً |
| **محافظ إلكترونية (Digital Wallets)** | `financial_ledger` | `amount`, `paymentMethod`, `transactionType` | `SUM(PAYMENT_RECEIVED[vodafone_cash]) - SUM(REFUND_ISSUED[vodafone_cash])` | `paymentMethod = 'vodafone_cash' AND status = 'posted'` | نعم بالخصم | محسوب آلياً |
| **فواتير مستحقة (Outstanding Invoices)** | `invoices` | `billedAmount`, `paidAmount`, `outstandingAmount`, `status` | `SUM(billedAmount - paidAmount)` | `status NOT IN ('voided', 'void') AND (billedAmount - paidAmount) > 0.009` | نعم، يستبعد الملغاة | محسوب آلياً |
| **فواتير ملغاة (Voided Invoices)** | `invoices` | `billedAmount`, `status` | `SUM(billedAmount)` | `status IN ('voided', 'void')` | يمثل الفواتير الملغاة فقط | محسوب آلياً |
| **المصروفات التشغيلية (Total Expenses)** | `expenses` | `amount`, `status`, `paymentMethod`, `paidFromDrawer` | `SUM(amount)` | `status = 'active' AND isTest = 0 AND expenseDate BETWEEN start AND end` | نعم (المصروف الملغي يستبعد فوراً) | مدخل يدوياً ومحسوب إجمالياً |
| **مصروفات الخزنة النقدية (Cash Expenses)** | `expenses` | `amount`, `paidFromDrawer`, `paymentMethod` | `SUM(amount) WHERE paymentMethod = 'cash' AND paidFromDrawer = 1` | `status = 'active' AND isTest = 0` | نعم (يستبعد الملغي) | مدخل يدوياً |
| **صافي الدخل التشغيلي (Net Operating Income)** | مركب | متعدد | `Net Collected - Total Expenses` | نفس الفترة الزمنية | نعم بكل المتغيرات | محسوب آلياً |
| **رصيد الخزنة الدفتري المتوقع (Expected Cash)** | مركب (`cash_drawer_ops` + `financial_ledger` + `expenses`) | متعدد | `OpeningCash + CashPayments + OtherCashIn - CashRefunds - CashOut - CashExpenses + Adjustments` | تاريخ الأعمال المحدد (`businessDate`) | نعم بجميع الحركات النقدية | محسوب آلياً |
| **الرصيد الفعلي للخزنة (Counted Cash)** | `cash_drawer_ops` / `daily_closings` | `actualCountedCash` | قيمة الجرد الفعلي المدخلة باليد | تاريخ الإغلاق أو الجرد | لا يتأثر | مدخل يدوياً |
| **فرق الخزنة (Cash Variance)** | مركب | `actualCountedCash`, `expectedCashBalance` | `Actual Counted Cash - Expected Cash Balance` | تاريخ الجرد | نعم (يعكس أي تغيير في المتوقع) | محسوب آلياً |
| **إجمالي السيولة المالية (Total Treasury Funds)** | مركب | متعدد | `Physical Cash Drawer + InstaPay Balance + Bank Balance + Cards Balance + Wallets Balance` | تاريخ الأعمال المحدد | نعم بالحركات النقدية والرقمية | محسوب آلياً |

---

## 4. العيوب الهندسية والمخاطر المكتشفة (Confirmed Architectural Issues & Risks)

### العيب الأول: إيهام التأكيد الآلي للمدفوعات الرقمية (Auto-Confirmation Flaw)
* **الموقع:** `db.js` الأسطر 5032-5068.
* **المشكلة:**
  ```javascript
  confirmedAmount: getSavedDig('instapay')?.confirmedAmount ?? (pm.instapay?.net || 0),
  status: getSavedDig('instapay')?.status ?? ((pm.instapay?.net || 0) > 0 ? 'reconciled' : 'recorded')
  ```
  عند فتح شاشة مطابقة المدفوعات الرقمية أو معاينة الإغلاق اليومي، يفترض النظام تلقائياً أن المبلغ المؤكد بالبنك مطابق للمبلغ المتوقع، ويمنح العملية علامة خضراء `reconciled` دون أن يتدخل المستخدم أو يؤكد وصول المبلغ في الحساب البنكي!
* **الأثر والمخاطرة:** خطر جسيم؛ إذا قام الكاشير بتسجيل تحويل إنستا باي وهمي لم يصل البنك، سيعتبره النظام مطابقاً تلقائياً ويغلق اليومية بدون تنبيه المالك بوجود فرق!
* **الحل المطلوب:** فصل حالة "المسجل بالنظام (Expected)" عن "المؤكد بنكياً (Confirmed)"، وإلزام الموظف بمراجعة كشف الحساب وتأكيد المبلغ يدوياً أو إثبات فرق (Variance) مع ذكر السبب.

### العيب الثاني: خلط رصيد العميل بالحسابات النقدية الرقمية (Customer Balance Confusion)
* **الموقع:** `db.js` السطر 5072 في كائن المطابقة الرقمية `other`.
* **المشكلة:** يتم جمع `pm.balance?.gross` ضمن المبالغ الرقمية المتوقعة في الخزينة الرقمية.
* **المخاطرة:** رصيد العميل هو التزام مسبق الدفع (Liability/Internal Credit)، والدفع منه لا يضخ أموالاً جديدة في حساب بنكي أو خزنة يومية. جمعه ضمن سيولة اليومية الرقمية يؤدي إلى تضخيم السيولة المتاحة.
* **الحل المطلوب:** عزل رصيد العميل تماماً كطريقة دفع دفترية داخلية (`Internal Ledger Deduction`)، ولا يدخل في المطابقة الرقمية البنكية ولا في رصيد الخزنة النقدية.

### العيب الثالث: تجزئة الشاشات والازدحام المفرط في الواجهة (UI/UX Fragmentation)
* **الموقع:** `public/index.html` الأسطر 875-1980 و `public/app.js`.
* **المشكلة:**
  - وجود 9 أزرار تنقل في شريط فرعي طويل (`finModuleNav`) بعضها مكرر ومربك (مثل وجود تابة مستقلة للمشروبات `drinks_food` بجانب الإيرادات وبجانب التحليلات).
  - وجود جداول ضخمة أسفل البطاقات تسبب التمرير اللانهائي (Infinite Scroll).
  - صغر حجم الخطوط في الجداول والبطاقات، وعدم وضوح الفروق بين المصطلحات (إيرادات مفوترة vs مقبوضات نقدية vs سيولة خزانة).
* **الحل المطلوب:** إعادة هيكلة المركز المالي بالكامل إلى **8 أقسام معيارية مستقلة ذات تسلسل هرمي واضح ومريح للعين**.

---

## 5. خطة إعادة الهيكلة والتوزيع المعماري الجديد (Target Architecture)

سيتم تنظيم المركز المالي في **8 أقسام رئيسية مستقلة ومنسقة بدقة**:

```mermaid
flowchart TD
    FCC["💼 مركز العمليات المالية الشامل (Financial Command Center)"]
    
    FCC --> M1["1. 📊 نظرة عامة والملخص التنفيذي (Financial Overview)"]
    FCC --> M2["2. 🧾 الإيرادات والمدفوعات (Revenue & Payments)"]
    FCC --> M3["3. 🏦 إدارة الخزنة والسيولة (Treasury Management)"]
    FCC --> M4["4. 💸 إدارة المصروفات (Expenses Management)"]
    FCC --> M5["5. ⚖️ مطابقة النقدية والمدفوعات (Financial Reconciliation)"]
    FCC --> M6["6. 🔒 الإغلاق المالي اليومي (Daily Financial Closing)"]
    FCC --> M7["7. 🏛️ دفتر الأستاذ العام (General Ledger)"]
    FCC --> M8["8. 📈 التحليلات المالية المتقدمة (Financial Analytics)"]
    
    M5 --> M5A["💵 مطابقة الخزنة النقدية (Physical Cash)"]
    M5 --> M5B["⚡ مطابقة المدفوعات الرقمية (Digital Accounts)"]
    
    M6 --> S1["الخطوة 1: تدقيق الإيرادات والتحصيل"]
    M6 --> S2["الخطوة 2: مطابقة الخزنة النقدية"]
    M6 --> S3["الخطوة 3: مطابقة الحسابات الرقمية"]
    M6 --> S4["الخطوة 4: مراجعة المصروفات والمرتجعات"]
    M6 --> S5["الخطوة 5: تسوية الفروقات والملاحظات"]
    M6 --> S6["الخطوة 6: الاعتماد والإغلاق النهائي"]
```

---

## 6. ميثاق القواعد المالية الصارمة (Strict Financial Commandments)

1. **رصيد العميل ليس نقداً فيزيائياً:** رصيد العميل التزام دفتري، ولا يضاف لرصيد درج النقدية.
2. **عزل السيولة الرقمية عن درج الكاش:** أموال إنستا باي والتحويلات البنكية لا تدخل في حساب كاش الدرج.
3. **عكس القيود دون حذف السجلات:** أي عملية إلغاء تسجل بقيد عكسي (`Reversal`)، ولا يحذف أي سجل مالي من قاعدة البيانات مطلقاً.
4. **تعدد وسائل الدفع في الفاتورة الواحدة:** كل جزء من الفاتورة المجزأة يتبع حسابه المالي وطريقة دفعه المستقلة.
5. **المطابقة الرقمية تتطلب اعتماداً بشرياً:** لا يوجد افتراض آلي بأن المبلغ وصل البنك؛ التأكيد يتطلب تدخلاً صريحاً من المسؤول.
6. **حماية السجلات التاريخية المقفلة:** اليوم المقفل لا يعدل بأثر رجعي، وإعادة فتحه تتطلب سبباً موثقاً بالدفتر وسجل تدقيق.
7. **الشفافية الكاملة بين الإيراد الاستحقاقي والتحصيل النقدي:** توضيح الفارق دائماً بين الفواتير المصدرة (Billed) والمبالغ المقبوضة فعلياً (Collected).

