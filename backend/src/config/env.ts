import { z } from 'zod';

/**
 * كل الإعدادات بتتقري من متغيرات البيئة وبتتراجع هنا.
 * لو أي قيمة ناقصة أو ضعيفة، السيرفر يرفض يشتغل (Fail fast).
 */
const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // رقم بورت أو مسار socket (بعض الاستضافات بتدّي مسار)
  PORT: z.string().default('3000'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string(),
  DB_PASSWORD: z.string(),
  DB_NAME: z.string().default('payhub'),
  DB_SSL: z.enum(['true', 'false']).default('false'),
  DB_SSL_CA: z.string().optional(),
  DB_POOL_SIZE: z.coerce.number().int().default(20),

  // مفاتيح تشفير البيانات الشخصية. الصيغة: "1:<base64>,2:<base64>"
  DATA_KEYS: z.string(),
  DATA_KEY_ACTIVE: z.coerce.number().int().min(1).max(255),
  // مفتاح HMAC للبحث (blind index) — منفصل عن مفاتيح التشفير
  BLIND_INDEX_KEY: base64Key32,

  JWT_ADMIN_SECRET: z.string().min(48),
  JWT_AGENT_SECRET: z.string().min(48),
  ADMIN_ACCESS_TTL_SEC: z.coerce.number().int().default(600),
  AGENT_ACCESS_TTL_SEC: z.coerce.number().int().default(900),
  ADMIN_REFRESH_TTL_SEC: z.coerce.number().int().default(8 * 3600),
  AGENT_REFRESH_TTL_SEC: z.coerce.number().int().default(30 * 24 * 3600),

  ADMIN_ORIGIN: z.string().url(),
  TOTP_ISSUER: z.string().default('PayHub'),
  // التحقق الثنائي (Google Authenticator) لموظفي الإدارة: اختياري لكل موظف افتراضيًا.
  // true = إلزامي على الكل (أي حد مش مفعّله هيتطلب منه يفعّله أول ما يدخل).
  ADMIN_2FA_REQUIRED: z.enum(['true', 'false']).default('false'),

  SIGNATURE_MAX_SKEW_SEC: z.coerce.number().int().default(300),
  // console = في اللوج بس (تطوير/تجريبي) — smsala = مزود حقيقي
  SMS_DRIVER: z.enum(['console', 'smsala']).default('console'),
  SMSALA_API_TOKEN: z.string().min(10).max(500).optional(),
  // اسم المرسل (Sender ID) المعتمد من SMSala — حروف إنجليزي/أرقام لحد 11
  SMSALA_SENDER_ID: z.string().regex(/^[A-Za-z0-9 .\-]{2,11}$/).optional(),
  SMSALA_BASE_URL: z.string().url().default('https://api2.smsala.com'),
  SMSALA_TIMEOUT_MS: z.coerce.number().int().min(2000).max(60_000).default(10_000),
  // الدومين العام اللي المزود يبعت عليه تقارير الوصول (لو فاضي: ADMIN_ORIGIN)
  PUBLIC_BASE_URL: z.string().url().optional(),

  // مسار ملفات لوحة الإدارة المبنية (admin/dist) — لو متحدد السيرفر بيخدمها من نفس الدومين
  ADMIN_STATIC_DIR: z.string().optional(),
  AGENT_WEB_DIR: z.string().optional(),
  DOWNLOADS_DIR: z.string().optional(),
  // نسخة تجريبية (Staging): بيسمح بـ SMS في اللوج بدل مزود حقيقي. ممنوع مع فلوس حقيقية.
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
  // تثبيت القاعدة تلقائيًا عند أول تشغيل (للاستضافات اللي مفيهاش terminal سهل)
  DB_AUTO_SETUP: z.enum(['true', 'false']).default('false'),
  // أول مدير: بيتعمل بس لو مفيش ولا مدير في القاعدة. لازم يغيّر كلمة السر ويفعّل 2FA أول دخول.
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(16).optional(),

  // نتيجة "مش موجودة" من المزود بتتحسب فشل نهائي بس بعد المدة دي من إرسال العملية
  NOT_FOUND_FAIL_AFTER_SEC: z.coerce.number().int().default(180),
  STATUS_CHECK_MAX: z.coerce.number().int().default(12),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // لا نطبع القيم نفسها، أسماء المتغيرات بس
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n  ${issues.join('\n  ')}`);
  }
  const e = parsed.data;
  if (e.SMS_DRIVER === 'smsala' && (!e.SMSALA_API_TOKEN || !e.SMSALA_SENDER_ID)) {
    throw new Error('SMS_DRIVER=smsala needs SMSALA_API_TOKEN and SMSALA_SENDER_ID');
  }
  if (e.NODE_ENV === 'production') {
    // TLS إجباري لأي قاعدة بيانات على الشبكة؛ نفس الجهاز (localhost) الاتصال ما بيخرجش منه
    if (e.DB_SSL !== 'true' && !isLocalHost(e.DB_HOST)) throw new Error('DB_SSL must be true in production (unless DB_HOST is localhost)');
    // مزود الرسائل بقى بيتظبط من لوحة الإدارة — التحقق إنه مش في وضع console بيحصل وقت الإرسال (SmsService)
    if (!e.ADMIN_ORIGIN.startsWith('https://')) throw new Error('ADMIN_ORIGIN must be https in production');
  }
  cached = e;
  return e;
}

export const isLocalHost = (h: string) => ['localhost', '127.0.0.1', '::1'].includes(h);
export const isDemo = () => env().DEMO_MODE === 'true';
export const isProd = () => env().NODE_ENV === 'production';
