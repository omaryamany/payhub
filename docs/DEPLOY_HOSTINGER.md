# نسخة تجريبية على Hostinger

التشغيل كتطبيق Node.js واحد: الـ API على `/api` ولوحة الإدارة على نفس الدومين.
اتجرّب على MySQL 8.4 و MariaDB 11.4 (كل الاختبارات نجحت على الاتنين).

> ⚠️ **نسخة تجريبية فقط — ممنوع فلوس حقيقية.** الـ SMS بيظهر في لوحة الإدارة (صفحة "رسائل SMS التجريبية")
> بدل ما يتبعت، والمزود وهمي (MOCK).

## 0) المتطلبات
- خطة استضافة بتقبل Node.js builds. **اتجربت فعليًا على خطة Premium** (ديسمبر 2026): الـ build والتشغيل
  وقاعدة البيانات اشتغلوا، و31 اختبار شامل على الموقع الحي نجحوا.
- النشر اتعمل كله بـ Hostinger API (رفع أرشيف + build + متغيرات البيئة + `databases/setup`) من غير SSH.
  ترتيب مهم: حط متغيرات التطبيق الأول، وبعدين `databases/setup` — هو بيضيف `DB_*` بكلمة سر محدش بيشوفها،
  وأي "replace" للمتغيرات بعد كده لازم يعيد إرسال `DB_PASSWORD` وإلا هيتمسح.
- Node.js 20.12 أو أحدث (يفضّل 22).

## 1) قاعدة البيانات
hPanel ← Databases ← Management ← أنشئ قاعدة + مستخدم + كلمة سر قوية. احتفظ بالاسم الكامل
(بيبقى بالشكل `u123456789_payhub`) واسم المستخدم. الـ host = `localhost`.

## 2) التطبيق من GitHub
hPanel ← Add website ← Node.js Apps ← Import from GitHub ← اختار الـ repository `payhub` والفرع `main`:

| الإعداد | القيمة |
|---|---|
| Node version | 22 |
| Root directory | `/` |
| Build command | `npm run build` |
| Start command / Entry file | `npm start` / `server.js` |

## 3) متغيرات البيئة (Environment variables)
| المتغير | القيمة |
|---|---|
| `NODE_ENV` | `production` |
| `DEMO_MODE` | `true` |
| `SMS_DRIVER` | `console` |
| `TRUST_PROXY` | `1` |
| `ADMIN_ORIGIN` | `https://<الدومين>` |
| `DB_HOST` / `DB_PORT` | `localhost` / `3306` |
| `DB_NAME` / `DB_USER` / `DB_PASSWORD` | من خطوة 1 |
| `DATA_KEYS` / `DATA_KEY_ACTIVE` / `BLIND_INDEX_KEY` / `JWT_ADMIN_SECRET` / `JWT_AGENT_SECRET` | من `npm run gen-keys` (قيم جديدة لكل بيئة — ما تستخدمش مفاتيح التطوير) |

> لو اللوحة ما فيهاش متغيرات بيئة: اعمل ملف `backend/.env` بنفس القيم من File Manager (صلاحيات 600).
> **احفظ `DATA_KEYS` و `BLIND_INDEX_KEY` في مكان آمن** — لو ضاعوا، البيانات الشخصية المشفرة مش هتتقري تاني.

## 4) تجهيز القاعدة وأول مدير
**تلقائي (من غير SSH):** ضيف المتغيرات دي، وأول تشغيل هيعمل الجداول وأول مدير:
`DB_AUTO_SETUP=true` و `BOOTSTRAP_ADMIN_EMAIL=<إيميلك>` و `BOOTSTRAP_ADMIN_PASSWORD=<16 حرف أو أكتر>`.
المدير بيتعمل بس لو مفيش ولا مدير، وأول دخول بيجبرك تغيّر كلمة السر (ولو `ADMIN_2FA_REQUIRED=true` كمان تفعّل 2FA). امسح المتغيرين بعدها.

**أو يدوي (من SSH):**
```bash
ssh -p <PORT> <USER>@<IP>          # من hPanel ← Advanced ← SSH Access
cd <مجلد التطبيق>                   # المسار اللي ظاهر في إعدادات Node.js App
npm run db:setup
npm run create-admin -- you@example.com "اسمك"     # بيطبع كلمة سر مؤقتة مرة واحدة
```
لو `db:setup` طبع تحذير إن الـ triggers ما اتعملتش: عادي للنسخة التجريبية (معناه الحماية من تعديل القيود
من التطبيق بس مش من قاعدة البيانات كمان). في الإنتاج لازم قاعدة تسمح بالـ triggers.

بعدها افتح `https://<الدومين>/` ← ادخل بكلمة السر المؤقتة ← غيّر كلمة السر ← فعّل كود التحقق من "حسابي" (مستحسن جدًا للمدير).

## 5) تطبيق الموبايل (APK تجريبي)
GitHub ← Actions ← **Agent app APK** ← Run workflow ← `https://<الدومين>/api` ← نزّل الـ APK من Artifacts.

## تحديثات بعد كده
أي push على `main` ← Redeploy من hPanel (أو تلقائي لو مفعّل). تعديلات قاعدة البيانات هتبقى migrations منفصلة.
