# PayHub — دليل الشغل لـ Claude

> الملف ده بيتقري تلقائي في أي جلسة Claude Code في المشروع. هو "نقطة التسليم" بين الحسابات/الجلسات.

## قواعد التعامل مع صاحب المشروع
- **الرد دايمًا بالعربي المصري** — كل رسالة، حتى التقارير الطويلة وأسئلة الموافقة.
- **commit / push / نشر على هوستنجر: بعد موافقة صريحة بس** في نفس المحادثة.
- **ما تطبعش أي قيمة سرية** (`backend/.env` متجاهل في git — اذكر أسماء المفاتيح بس). كلمة سر المالك في `BOOTSTRAP_ADMIN_PASSWORD` جوه `backend/.env`: اشاور عليها، ما تطبعهاش.
- ما تعدّلش حساب المدير الأساسي `owner@payhub.local`. لمراجعة الواجهة محليًا استخدم `design.review@test.local`.
- الموزعين متأجلين. التسمية في كل الواجهات "تاجر/تجار" (مش وكيل) — الكود الداخلي لسه `agent`.
- ما تعملش build محلي للوحة (`vite build`) — البناء بيحصل على هوستنجر.
- قبل كتابة أي رسم بياني: حمّل مهارة `dataviz`.

## المشروع
منصة شحن رصيد ودفع فواتير للوكلاء (محلات). الريبو: https://github.com/omaryamany/payhub (فرع `main`).
- `backend/` — NestJS 11 + Kysely + MySQL (محليًا MySQL 8.4، على هوستنجر MariaDB). التحقق بـ zod عن طريق `ZodPipe`.
- `admin/` — لوحة الإدارة: React 19 + Vite + react-router 7، عربي RTL، تصميم "Ink & Lime".
- `database/schema.sql` + `database/migrations/NNN_name.sql` (بتتطبق تلقائي عند التشغيل لو `DB_AUTO_SETUP=true`).
- `server.js` في الجذر = نقطة التشغيل على هوستنجر (API على `/api` + اللوحة على نفس الدومين).
- تفاصيل أكتر: `docs/ARCHITECTURE.md`، `docs/SECURITY.md`، `docs/DEPLOY_HOSTINGER.md`.

## قواعد في الكود لازم تتحترم
- الفلوس بالقرش (integers)، العمولات بالـ basis points. دفتر قيود مزدوج (`LedgerService.post`)، والرصيد + حد الآجل ما يقلش عن صفر.
- أي حركة فلوس = Maker-Checker (موظف يطلب وموظف تاني يوافق).
- `audit_logs` سلسلة hash — أي إجراء إداري مهم يتسجل (`AuditService.log`، العمود اسمه `metadata`).
- الصلاحيات بـ `@Perm('...')`، وبتتضاف للأدوار في الـ migration بنمط `INSERT IGNORE ... JOIN (SELECT 'ROLE' AS c,'perm' AS p UNION ALL ...)`.
- **مستخدم قاعدة البيانات `payhub_app` ما عندوش DELETE** (غير على `request_nonces` و`otp_challenges`) — ممنوع `deleteFrom` على أي جدول تاني؛ استخدم حالة/soft delete/صف "محايد".
- البيانات الحساسة متشفرة بـ `CryptoService.encrypt/encryptBytes` (AES-256-GCM) مع اسم الحقل.
- إعدادات مزود الرسائل (SMSala) بتتحفظ من اللوحة في جدول `sms_settings` (التوكن متشفر) — متغيرات البيئة احتياطي بس.

## التشغيل المحلي (ويندوز)
- MySQL: `Set-Location "$env:USERPROFILE\payhub-mysql"; & 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysqld.exe' "--defaults-file=$env:USERPROFILE\payhub-mysql\my.ini"` (في الخلفية)
- الـ migrations محليًا لازم بمستخدم root:
  `Set-Location backend; $env:DB_USER='root'; $env:DB_PASSWORD='rootdev'; npm run -s cli -- db-migrate; Remove-Item Env:DB_USER; Remove-Item Env:DB_PASSWORD`
- الباك إند: `cd backend; npm run dev` (بورت 3000). اللوحة: `cd admin; $env:VITE_DEMO='true'; npx vite --port 5173`.
- فحص الأنواع: `cd backend; npx tsc --noEmit -p tsconfig.json` و `cd admin; npx tsc -b`.

## الاختبارات
- `cd backend; npm test` (node test runner على `backend/test/e2e.test.ts`) — آخر نتيجة: **48/48** (+ تطبيق التاجر: `flutter test` 7/7).
- **أوقف سيرفر التطوير قبل الاختبارات** (بيشارك نفس القاعدة).
- البيانات بتفضل في القاعدة بين التشغيلات → الاختبار لازم ينضّف وراه (`t.after`) ويكون قابل للتكرار.
- اختبار `refresh token rotation...` بيقتل جلسة الجهاز — أي اختبار جديد بيستخدم الجهاز يتحط **قبله**.
- الاختبارات بتستبدل `sms.send` بصندوق وهمي (`smsBox`)؛ عشان تنادي الحقيقية: `SmsService.prototype.send.call(sms, ...)`.

## النشر على هوستنجر (بعد الموافقة بس)
الموقع: https://agile-seagreen-woodcock-45.hostingersite.com
1. `git archive --format=zip -o <scratchpad>/app.zip HEAD`
2. `hosting_files_generate-upload-url` (domain الموقع) → رفع TUS لـ `app.zip` (POST ثم PATCH).
3. `hosting_nodejs_start-build`: node 22، `app_type: other`، `build_script: build`، `entry_file: server.js`، `package_manager: npm`، `source_type: archive`، `archive_path: app.zip` + رسالة.
4. تابع بـ `hosting_get-deployment` لحد `completed`، واتأكد من `hosting_nodejs_runtime-logs` (سطر "Migrations applied") و `/api/health`.
- تعديل متغيرات البيئة على هوستنجر = **استبدال كامل** والقيم بتظهر مخفية — ما تنسخش قيم مخفية أبدًا.
- البناء بيمسح `public_html` → أي ملفات مرفوعة لازم تتخزن في القاعدة (زي مستندات KYC).

## الحالة الحالية (آخر تحديث: 2026-12-18)
- آخر commit منشور: `f4f1439` (تطبيق التاجر 0.2.0، صور البطاقة، إيصال الإيداع، "تاجر" بدل "وكيل") — قبله `22c646c` (إلغاء الـ PIN، رسوم العميل بالبنود، الترتيب بالسحب، خدمات السوق، اللوحة على الموبايل + PWA) — قبله `30dcb68` (تسجيل التاجر من التطبيق + صفحة تحميل الـ APK على `/download` + أيقونة التطبيق) — قبله `51f026c` (كلمة سر مؤقتة 8 أرقام)، و `5a8e3e0` (المفضلة وآخر الأرقام واللوجوهات وتطبيق التاجر)، و `94429e6` (إعدادات SMS من اللوحة)، و`ba986bb` (تحكم التجار، صحة المزودين، نظرة عامة للتقارير، SMSala).
- خلص: الكتالوج والقسائم، المخاطر، الشكاوى، المطابقة، 2FA اختياري للإدارة، تحكم التجار (خدمات/عمولات خاصة، مستندات KYC، الآجل، إجراءات جماعية، شرائح، إعلانات)، صفحة تفاصيل المزود (اختبار، مزامنة رصيد، قاطع دائرة، صحة 24 ساعة، إشعارات موقّعة)، نظرة عامة في التقارير، ربط SMSala + إعداداته من اللوحة.
- SMSala: اسم المرسل `AlaTech` متوافق عليه لمصر. لازم `messageType=3` و`messageEncoding=1` (حتى للعربي) زي ميزان برو (`D:\Mezan Pro\supabase\functions\phone-auth`) — ترميز 8 ونوع 2 الشبكة رفضتهم. رقم الرسالة عند SMSala 19 رقم: ممنوع `Number()`/`JSON.parse` العادي (استخدم `parseJsonExact`).
  - **نوع 3 لمصر بيوصل واتساب** من حساب SMSala ("Africala") بقالب تحقق إنجليزي ثابت: بياخد الكود (الأرقام) بس من النص والباقي بيترمي، ورسالة من غير كود بتترفض. عشان كده كلمة السر المؤقتة للتاجر 8 أرقام، وأي رسالة لازم يبقى فيها رقم واحد بس. اسم PayHub في الرسالة محتاج SMS حقيقي لمصر (Transactional) أو حساب واتساب خاص — الاتنين من دعم SMSala (صاحب المشروع لسه ما قررش).
- ملاحظات مفتوحة:
  - عدّاد "تسويات المحافظ" في القايمة الجانبية لسه ما بيحسبش طلبات الآجل المستنية.
  - سؤال قديم ما اتردش عليه: تفعيل `ADMIN_2FA_REQUIRED=true` على هوستنجر — سيبه زي ما هو لحد ما يقرر.
  - قاعدة البيانات المحلية فيها بواقي من الاختبارات (شرائح/أقسام/إعلانات) — عادي ومش بتأثر على هوستنجر.
- الخطوات الجاية المقترحة: تطبيق التاجر (Flutter) يعرض الإعلانات والآجل، ربط مزود دفع حقيقي (adapter جديد على نمط `http-provider.template.ts`).
- مرجع تصميم تطبيق التاجر (فكرة وترتيب بس، مش نسخ شكل): كاش مصر — هيدر فيه اسم المحل والرصيد + بحث، شبكة أقسام ← شركات بلوجوهات، شريط سفلي (الخدمات/السجل/المفضلة/الإشعارات/الإعدادات/المتجر).
  - اتعمل (مش متعمله commit لسه): المفضلة (`/agent/v1/favorites`)، آخر الأرقام (`/agent/v1/recent-accounts`)، لوجوهات الأقسام/الخدمات في القاعدة (`catalog_logos` + `GET /api/catalog-logos/:sha` + رفع من صفحة الكتالوج)، migration 009. ناقص: ملخص مكسب التاجر اليوم/الشهر، وعرض PIN الكارت في الإيصال.
  - تشغيل تطبيق التاجر محليًا: مسار المشروع العربي بيكسر Flutter → انسخ `agent_app` لفولدر بمسار إنجليزي وشغّل `flutter run -d web-server --web-port 8090 --dart-define=DEMO=true` (وضع العرض ببيانات وهمية من `demo_backend.dart`).
- **تسجيل التاجر بنفسه من التطبيق** (migration 010، `agent-signup.service.ts`، `AgentSignupController` في `auth.controllers.ts`): `POST /agent/v1/signup/start` (كود 6 أرقام واتساب) ← `verify` (توكن نص ساعة) ← `complete` (بيانات المحل) → وكيل `PENDING_KYC` بـ `created_by=NULL` و`signup_source='SELF'` بحدود افتراضية (50 ألف/10 آلاف ج) وشريحة STANDARD. الدخول قبل الموافقة بيرجع `SIGNUP_PENDING`. الموافقة من اللوحة زي أي وكيل (بتبعت كلمة السر المؤقتة). اللوحة بتعلّم الوكيل بشارة "من التطبيق".
- **بناء APK** (من النسخة الإنجليزية `agent_run`): لازم `JAVA_TOOL_OPTIONS="-Djdk.net.unixdomain.tmpdir=C:/Android/tmp -Djava.io.tmpdir=C:/Android/tmp"` (مسار الـ temp فيه مسافة وبيكسر Gradle) ثم `flutter build apk --release --obfuscate --split-debug-info=build/symbols --dart-define=API_BASE=https://agile-seagreen-woodcock-45.hostingersite.com/api`. الـ APK بيتنسخ لـ `dist/` (متجاهل في git).
  - **صفحة التحميل** `/download` (`backend/src/common/http/downloads.ts`): بتقرا من فولدر `downloads/` (متجاهل في git): `payhub-merchant-arm64.apk` + `payhub-merchant.apk` + `meta.json`. وقت النشر لازم تتضاف لملف `app.zip` بعد `git archive` (`zip -r app.zip downloads`)، وإلا الصفحة مش هتظهر. التوقيع لسه بمفتاح الـ debug — قبل Play Store لازم keystore حقيقي.
- **شغل migration 011 (منشور على هوستنجر 2026-12-18 — اتضاف هناك 52 خدمة سوق جديدة، كلها موقوفة):**
  - **الـ PIN اتلغى نهائي:** الدفع من غير رقم سري، وأول دخول = تغيير كلمة السر المؤقتة بس (عمود `agents.must_change_password`). التطبيقات القديمة لسه بتبعت `pin` وبيتقبل ويتجاهل.
  - **الرسوم على العميل بالبنود** (`service_fees`، `modules/catalog/fees.ts`): كل بند نسبة و/أو ثابت، نوعه TAX (بيتقيد في `SYS:TAX_PAYABLE`) أو FEE (إيراد). العملية بتحفظ `fee_tax` و`fee_breakdown`. من اللوحة: كارت الخدمة ← "+ رسوم أو ضريبة". `services.customer_fee` بقى صفر ومش مستخدم.
  - **الترتيب بالسحب:** `POST /admin/catalog/reorder` + في اللوحة سحب على الكمبيوتر وزرار "ترتيب" بيظهر أسهم ↑↓ (للموبايل).
  - **خدمات السوق المصري** (`backend/src/market-catalog.ts`): حوالي 75 خدمة بتتضاف مرة واحدة (`catalog_seed_runs`)، **كلها موقوفة ومن غير مزود** لحد ما الموظف يربطها. فئات الكروت/الفكة أمثلة لازم تتراجع مع المزود.
  - **اللوحة على الموبايل:** شريط علوي + قايمة درج، والنوافذ بتطلع من تحت. **تتثبت كتطبيق (PWA):** `admin/public/manifest.webmanifest` + `sw.js` (ما بيخزنش أي `/api` أبدًا) + زرار "تثبيت التطبيق" (أندرويد/كروم) أو خطوات سفاري للآيفون. الـ service worker بيتسجل في الإنتاج بس.
  - تطبيق التاجر اتظبط على كل ده في 0.2.0 (شوف تحت).
- **شغل migration 012 (منشور على هوستنجر 2026-12-18 — التطبيق 0.1.0 القديم ما ينفعش يسجل تاجر جديد أو يطلب شحن، لازم التحديث لـ 0.2.0):**
  - **صور بطاقة التاجر في التسجيل:** `signup/complete` بقى لازم فيه `idFront`/`idBack` (صور بس، 2 ميجا لكل واحدة، ممنوع نفس الصورة) ← بتتحفظ متشفرة في `agent_documents` (NATIONAL_ID_FRONT/BACK) بـ `uploaded_by=NULL` = "التاجر (من التطبيق)". `decodeUpload` في `agent-controls.service.ts` هو فحص الملفات المشترك.
  - **إيصال الإيداع:** طلب الشحن من التطبيق لازم معاه `receipt` (صورة أو PDF، 3 ميجا) ← جدول `wallet_topup_receipts` متشفر. اللوحة: زرار "إيصال الإيداع" في طلبات الشحن (`GET /admin/topups/:id/receipt`، المشاهدة بتتسجل في الـ audit). الموظف يقدر يرفق إيصال اختياري من صفحة التاجر.
  - الـ body الكبير: `main.ts` فيه parsers بحدود أكبر للمسارات دي بس (لازم `verify` يحط `req.rawBody` عشان التوقيع).
  - **تطبيق التاجر 0.2.0:** هيدر ثابت (اسم المحل + الرصيد + الإشعارات + البحث) وشريط سفلي عائم (الخدمات/السجل/المفضلة/المحفظة/حسابي)؛ الرئيسية خدمات بس؛ التقارير في "حسابي ← التقارير"؛ صفحة إشعارات (`/agent/v1/announcements`)؛ الـ PIN اتشال من التطبيق؛ بنود الرسوم بتتحسب بنفس معادلة السيرفر (`ServiceItem.feeFor`)؛ الأرقام لاتيني في كل حتة؛ خط IBM Plex Sans Arabic (`Plex`). الصور بـ `image_picker` (`screens/image_pick.dart`).
- أفكار مؤجلة (صاحب المشروع قال "قدام"): **متجر مستلزمات** للتجار (مكن، ورق حراري، …) يتدفع من رصيد المحفظة.
  متجر كاش مصر نفسه = سوق بين التجار لبيع/شراء رصيد المحافظ بفرق سعر — ما يتعملش غير بعد مراجعة قانونية/امتثال (تبادل رصيد محافظ بين أفراد).
