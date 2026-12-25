const fs = require('fs');
const path = require('path');

function generateModernReceiptHtml(cust, checkInTimeStr, durationStr, hourlyRate, totalCost) {
  const receiptNo = 'REC-' + Math.floor(1000 + Math.random() * 9000);
  const todayStr = new Date().toLocaleDateString('ar-EG');
  const nowStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : 25;
  const cost = Number(totalCost) > 0 ? Number(totalCost) : rate;
  
  // Read local jsbarcode script
  const jsBarcodeJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'jsbarcode.min.js'), 'utf8');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>Receipt ${receiptNo}</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 72mm;
      max-width: 72mm;
      margin: 0 auto;
      padding: 3mm 4mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: 11px;
      line-height: 1.35;
      direction: rtl;
      text-align: center;
    }
    .header h1 {
      font-size: 18px;
      font-weight: 900;
      letter-spacing: 1px;
      margin-bottom: 2px;
    }
    .header p {
      font-size: 9.5px;
      color: #333;
    }
    .divider {
      border-top: 1px dashed #000;
      margin: 5px 0;
    }
    .divider-double {
      border-top: 2px solid #000;
      margin: 6px 0;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 2px 0;
      font-size: 11px;
    }
    .row .label {
      color: #333;
      font-weight: 600;
    }
    .row .val {
      font-weight: 800;
      color: #000;
    }
    .badge-checkout {
      display: inline-block;
      padding: 1px 6px;
      border: 1px solid #000;
      border-radius: 4px;
      font-size: 9.5px;
      font-weight: 800;
    }
    .total-box {
      border: 1.5px dashed #000;
      background: #f7f7f7;
      padding: 6px 8px;
      margin: 6px 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 900;
    }
    .total-box .total-num {
      font-size: 14px;
      font-weight: 900;
    }
    .barcode-box {
      margin: 8px 0 4px 0;
      text-align: center;
    }
    .barcode-box svg {
      max-width: 100%;
      height: 40px;
    }
    .footer {
      font-size: 9.5px;
      color: #444;
      margin-top: 4px;
      line-height: 1.3;
    }
  </style>
</head>
<body>

  <div class="header">
    <h1>MIX POINT</h1>
    <p>Co-Working Space</p>
    <p>Branch: Main Reception Desk</p>
  </div>

  <div class="divider-double"></div>

  <div class="row">
    <span class="label">رقم الإيصال:</span>
    <span class="val">${receiptNo}</span>
  </div>
  <div class="row">
    <span class="label">التاريخ:</span>
    <span class="val">${todayStr}</span>
  </div>
  <div class="row">
    <span class="label">نوع العملية:</span>
    <span class="val"><span class="badge-checkout">تسجيل مغادرة (Check-Out)</span></span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">اسم العميل:</span>
    <span class="val">${cust.name}</span>
  </div>
  <div class="row">
    <span class="label">كود العميل:</span>
    <span class="val">${cust.id}</span>
  </div>
  <div class="row">
    <span class="label">رقم الهاتف:</span>
    <span class="val">${cust.phone || '-'}</span>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="label">وقت الدخول:</span>
    <span class="val">${checkInTimeStr || '10:00 AM'}</span>
  </div>
  <div class="row">
    <span class="label">وقت المغادرة:</span>
    <span class="val">${nowStr}</span>
  </div>
  <div class="row">
    <span class="label">مدة التواجد:</span>
    <span class="val">${durationStr || '1 ساعة'}</span>
  </div>
  <div class="row">
    <span class="label">سعر الساعة:</span>
    <span class="val">EGP ${rate} / ساعة</span>
  </div>

  <div class="total-box">
    <span>إجمالي الحساب المستحق:</span>
    <span class="total-num">EGP ${cost.toFixed(2)}</span>
  </div>

  <div class="row">
    <span class="label">الرصيد المتبقي بالحساب:</span>
    <span class="val">EGP ${cust.balance || 0}</span>
  </div>

  <div class="divider"></div>

  <div class="barcode-box">
    <svg id="barcodeSvg"></svg>
  </div>

  <div class="divider-double"></div>

  <div class="footer">
    <p>شكراً لزيارتكم MIX POINT!</p>
    <p>نتمنى لكم يوماً سعيداً ومثمراً</p>
  </div>

  <script>
    ${jsBarcodeJs}
    
    window.addEventListener('load', () => {
      try {
        if (window.JsBarcode) {
          JsBarcode('#barcodeSvg', '${receiptNo}', {
            format: 'CODE128',
            width: 1.5,
            height: 38,
            displayValue: true,
            fontSize: 11,
            font: 'monospace',
            margin: 2
          });
        }
      } catch (e) {}

      setTimeout(() => {
        window.print();
        setTimeout(() => {
          window.close();
        }, 1500);
      }, 250);
    });
  </script>
</body>
</html>`;
}

const dummyCust = { name: 'Nesmaa', id: 'CUST-0007', phone: '01108698317', balance: 0 };
const html = generateModernReceiptHtml(dummyCust, '١٢:٠٠ م', '2 ساعة و 30 دقيقة', 35, 87.5);
fs.writeFileSync(path.join(__dirname, 'test_rendered_receipt.html'), html, 'utf8');
console.log('Test modern receipt generated successfully! Size:', html.length, 'bytes');
