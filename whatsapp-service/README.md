# 📲 WhatsApp Web API Service

خدمة مصغرة (Microservice) مبنية باستخدام **Node.js** و **Express** ومكتبة **whatsapp-web.js** لإرسال رسائل WhatsApp برمجياً عبر API بسيط.

---

## 🌟 المميزات
- **رقم WhatsApp واحد فقط** بسيط ومباشر للتجربة.
- **ظهور كود QR في الـ Terminal** عند أول تشغيل للمشروع لتسجيل الدخول بهاتفك.
- **حفظ الجلسة تلقائياً (`LocalAuth`):** تُحفظ بيانات الدخول داخل مجلد `.wwebjs_auth` حتى لا تضطر لمسح الـ QR في كل مرة تشغل فيها السيرفر.
- **إرسال الرسائل عبر API:** `POST /api/send` بالصيغة المطلوبة تماماً.
- **معرفة حالة الاتصال:** `GET /api/status` يرجع `connected` أو `disconnected`.
- **معالجة تلقائية لأرقام الهواتف:** يحول أرقام مصر المحلية مثل `010xxxxxxxx` إلى الصيغة الدولية `2010xxxxxxxx` تلقائياً ويحذف المسافات وعلامة `+`.
- دعم إرسال الصور (مثل صور الباركود مستقبلاً) اختيارياً.

---

## 🚀 طريقة التثبيت والتشغيل

### 1. تثبيت الحزم (إذا لم تكن مثبتة):
افتح التيرمينال داخل مجلد `whatsapp-service`:
```bash
npm install
```

### 2. إعداد ملف البيئة `.env`:
الملف موجود ومضبوط افتراضياً على المنفذ `4000`:
```env
PORT=4000
```

### 3. تشغيل المشروع:
```bash
npm start
```
أو:
```bash
node server.js
```

---

## 📲 تسجيل الدخول لأول مرة
1. عند تشغيل المشروع لأول مرة، سيظهر لك **كود QR مرسوم في الـ Terminal**.
2. افتح تطبيق WhatsApp على هاتفك > **الأجهزة المرتبطة (Linked Devices)** > **ربط جهاز (Link a Device)**.
3. امسح الـ QR الظاهر في التيرمينال بكاميرا الهاتف.
4. ستظهر رسالة:
   ```text
   ✅ [WhatsApp] Session Authenticated Successfully!
   🚀 [WhatsApp] Client is READY! You can now send messages via API.
   ```
5. **في المرات القادمة:** لن تحتاج لمسح الـ QR أبداً، سيتم استرجاع الجلسة المحفوظة تلقائياً!

---

## 📡 واجهات الـ API

### 1️⃣ فحص حالة الاتصال (Status)
- **Method:** `GET`
- **URL:** `http://localhost:4000/api/status`
- **Response (عند الاتصال):**
  ```json
  {
    "status": "connected"
  }
  ```
- **Response (قبل مسح الـ QR أو في حالة الانقطاع):**
  ```json
  {
    "status": "disconnected"
  }
  ```

---

### 2️⃣ إرسال رسالة (Send Message)
- **Method:** `POST`
- **URL:** `http://localhost:4000/api/send`
- **Headers:** `Content-Type: application/json`
- **Body:**
  ```json
  {
    "phone": "2010XXXXXXXX",
    "message": "Hello from WhatsApp API"
  }
  ```

#### مثال باستخدام cURL:
```bash
curl -X POST http://localhost:4000/api/send \
  -H "Content-Type: application/json" \
  -d '{"phone": "201012345678", "message": "أهلاً بك في MIX POINT!"}'
```

#### مثال باستخدام PowerShell:
```powershell
Invoke-RestMethod -Uri "http://localhost:4000/api/send" -Method Post -ContentType "application/json" -Body '{"phone":"201012345678","message":"أهلاً بك في MIX POINT!"}'
```

#### الاستجابة الناجحة:
```json
{
  "success": true,
  "message": "Message sent successfully",
  "phone": "201012345678"
}
```

---

## 💡 إرسال صور / باركود العميل (اختياري مستقبلاً)
إذا أردت إرسال صورة الباركود للعميل مع رسالة ترحيبية، يدعم الـ API إرسال صورة بصيغة Base64 اختيارياً:
```json
{
  "phone": "2010XXXXXXXX",
  "message": "أهلاً بك، كارت الدخول الخاص بك مرفق",
  "mediaBase64": "iVBORw0KGgoAAAANSUhEUg...",
  "mediaMimeType": "image/png",
  "mediaFilename": "barcode.png"
}
```

---

## 📁 هيكل المشروع
```text
whatsapp-service/
├── .env                  # متغيرات البيئة (المنفذ PORT=4000)
├── .env.example          # نموذج الإعدادات
├── .wwebjs_auth/         # مجلد حفظ جلسة الواتساب تلقائياً (LocalAuth)
├── package.json          # الحزم والتبعيات
├── README.md             # دليل التشغيل والاستخدام
└── server.js             # كود السيرفر و WhatsApp Web Client
```
