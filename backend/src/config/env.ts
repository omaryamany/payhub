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
  PORT: z.coerce.number().int().default(3000),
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

  SIGNATURE_MAX_SKEW_SEC: z.coerce.number().int().default(300),
  SMS_DRIVER: z.enum(['console', 'http']).default('console'),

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
  if (e.NODE_ENV === 'production') {
    if (e.DB_SSL !== 'true') throw new Error('DB_SSL must be true in production');
    if (e.SMS_DRIVER === 'console') throw new Error('SMS_DRIVER=console is not allowed in production');
    if (!e.ADMIN_ORIGIN.startsWith('https://')) throw new Error('ADMIN_ORIGIN must be https in production');
  }
  cached = e;
  return e;
}

export const isProd = () => env().NODE_ENV === 'production';
