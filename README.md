# PayHub — منصة الشحن ودفع الفواتير الإلكتروني

نظام كامل لشركة شحن ودفع فواتير بنظام **الوكلاء** (محلات/منافذ): الوكيل بيشحن محفظته عند الشركة،
وبيعمل عمليات شحن رصيد ودفع فواتير لعملائه من تطبيق الموبايل، والشركة بتنفذها عن طريق مزودين
(فوري / أمان / ممكن / … **بعقد رسمي و API رسمي**) وبتاخد عمولة.

| الجزء | التقنية | المكان |
|---|---|---|
| قاعدة البيانات | MySQL 8.4 | `database/` |
| الـ API | NestJS 11 + TypeScript + Kysely | `backend/` |
| لوحة الإدارة | React 19 + Vite (عربي RTL) | `admin/` |
| تطبيق الوكيل | Flutter (Android / iOS) | `agent_app/` |

- **المعمارية والقيود المحاسبية:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **الحماية والخصوصية:** [`docs/SECURITY.md`](docs/SECURITY.md)
- **نسخة تجريبية على Hostinger:** [`docs/DEPLOY_HOSTINGER.md`](docs/DEPLOY_HOSTINGER.md)

---

## التشغيل على جهاز التطوير

المتطلبات: Node 22+، Docker، Flutter 3.38+ (للتطبيق).

> **على Windows:** أوامر `npm` كلها بتشتغل من PowerShell عادي. سكريبتات `.sh`
> (`reset-dev-db.sh` و `build_web.sh`) شغّلها من **Git Bash**، و`cp` بدلها `Copy-Item` في PowerShell.

```bash
# 1) قاعدة البيانات
docker compose up -d mysql
./database/reset-dev-db.sh           # ينشئ الجداول + البيانات الأساسية + مستخدم payhub_app (تطوير فقط!)

# 2) الـ API
cd backend
npm ci
cp .env.example .env
npm run cli -- gen-keys              # انسخ الناتج لـ .env (مفاتيح التشفير و JWT)
#   وحط DB_PASSWORD=devpass_payhub_app (كلمة سر التطوير من reset-dev-db.sh)
npm run cli -- create-admin owner@example.com "اسم المدير"   # بيطبع كلمة سر مؤقتة
npm run dev                          # http://127.0.0.1:3000/api/health
npm test                             # اختبارات end-to-end على قاعدة بيانات حقيقية

# 3) لوحة الإدارة
cd ../admin
npm ci
npm run dev                          # http://localhost:5173
```

أول دخول للوحة: الإيميل + كلمة السر المؤقتة ← تغيير كلمة السر.
كود التحقق (Authenticator من Google / Microsoft) اختياري: كل موظف يفعّله أو يوقفه من "حسابي".
عشان تخليه إلزامي على الكل: `ADMIN_2FA_REQUIRED=true` (يُنصح بيه في التشغيل الفعلي).

```bash
# 4) تطبيق الوكيل (محاكي Android — 10.0.2.2 هو جهازك)
cd ../agent_app
flutter pub get
flutter run --dart-define=API_BASE=http://10.0.2.2:3000/api
flutter test
```

دورة الوكيل: الإدارة تضيف الوكيل ← موظف تاني يوافق على الـ KYC (مبدأ الأربع عيون) ← كلمة سر مؤقتة بـ SMS
← الوكيل يدخل ← كود OTP لتسجيل الجهاز ← يغيّر كلمة السر ويعمل PIN ← يطلب شحن محفظته ← المالية توافق ← يبدأ يبيع.

> في التطوير الـ SMS بيتطبع في لوج السيرفر (`SMS_DRIVER=console`). السيرفر بيرفض يشتغل بالإعداد ده في الإنتاج.

### نسخة الويب من تطبيق الوكيل + تاجر تجريبي
```bash
cd agent_app && tool/build_web.sh        # → ../agent_web (السيرفر بيعرضها على /app)
cd ../backend && node --env-file=.env -r ts-node/register/transpile-only src/cli.ts seed-demo
```
`seed-demo` (أو تشغيل السيرفر بـ `DEMO_MODE=true`) بيعمل تاجر تجريبي "سوبر ماركت النور" فيه أسبوعين عمليات
وطلبات شحن وخدمات إضافية — مرة واحدة بس، وما بيشتغلش خالص من غير وضع التجربة. بيانات الدخول في `backend/src/demo-seed.ts`.

### المزود التجريبي (MOCK)
لحد ما يتوقّع عقد مع مزود حقيقي، فيه مزود وهمي لاختبار كل الحالات حسب آخر رقم في رقم العميل:
`9` ← فشل، `8` ← نتيجة غير معروفة ثم نجاح عند الاستعلام، `7` ← غير معروفة ثم "غير موجودة" (فشل واسترداد)، غير كده ← نجاح.

---

## الإنتاج — قبل الإطلاق

```bash
# الـ API
cd backend && npm ci && npm run build && NODE_ENV=production node dist/main.js
# اللوحة: ملفات ثابتة تتخدم من نفس الدومين (أو CDN) ورا HTTPS
cd admin && npm ci && npm run build      # → admin/dist
# التطبيق: مع الـ obfuscation و Certificate Pinning
flutter build appbundle --release --obfuscate --split-debug-info=build/symbols \
  --dart-define=API_BASE=https://api.YOUR-DOMAIN/api \
  --dart-define=CERT_PINS=<sha256 للشهادة الحالية>,<sha256 للشهادة الاحتياطية>
```

قائمة لازم تخلص قبل أي فلوس حقيقية:
1. ترخيص البنك المركزي / الشراكة مع جهة مرخّصة، وعقود المزودين (فوري/أمان/…) — **ممنوع** أي ربط من غير API رسمي وعقد.
2. كتابة Adapter المزود الحقيقي (`backend/src/modules/providers/adapters/http-provider.template.ts`).
3. ربط مزود SMS حقيقي، ومفاتيح التشفير في KMS / Vault بدل `.env`.
4. `DB_SSL=true` + `database/users.sql` (مستخدمين بأقل صلاحيات و `REQUIRE SSL`)، ونسخ احتياطي مشفّر.
5. اختبار اختراق (Penetration Test) من جهة مستقلة، و WAF قدام الـ API.
6. التسوية اليومية (Reconciliation) مع ملفات المزودين — الجداول جاهزة، والتنفيذ حسب صيغة ملف كل مزود.
