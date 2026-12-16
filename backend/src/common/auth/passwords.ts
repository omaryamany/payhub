import * as argon2 from 'argon2';
import { Errors } from '../errors/errors';

// إعدادات OWASP الموصى بها لـ argon2id
const OPTS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashSecret = (plain: string) => argon2.hash(plain, OPTS);

let dummyHash: Promise<string> | undefined;
/**
 * التحقق من كلمة السر. لو المستخدم مش موجود بنعمل تحقق وهمي بنفس التكلفة
 * عشان وقت الاستجابة ما يكشفش إذا كان الحساب موجود ولا لأ.
 */
export async function verifySecret(hash: string | null | undefined, plain: string): Promise<boolean> {
  if (!hash) {
    dummyHash ??= argon2.hash('dummy-password-for-timing', OPTS);
    await argon2.verify(await dummyHash, plain).catch(() => false);
    return false;
  }
  return argon2.verify(hash, plain).catch(() => false);
}

const COMMON = new Set(['password', 'password123', '123456789', 'qwerty123', 'admin123', 'payhub123']);

export function assertStrongPassword(pw: string, opts: { minLength: number; forbidden?: string[] }) {
  const lower = pw.toLowerCase();
  const ok =
    pw.length >= opts.minLength &&
    pw.length <= 128 &&
    /[A-Za-z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    !COMMON.has(lower) &&
    !(opts.forbidden ?? []).some((f) => f && f.length >= 4 && lower.includes(f.toLowerCase()));
  if (!ok) {
    throw Errors.badRequest(
      'WEAK_PASSWORD',
      `كلمة السر لازم تكون ${opts.minLength} حروف على الأقل، فيها حروف وأرقام، وما يكونش فيها اسمك أو بريدك ومتكونش سهلة التخمين`,
    );
  }
}

/** PIN من 6 أرقام، ممنوع المتكرر (111111) أو المتسلسل (123456 / 654321) */
export function assertStrongPin(pin: string) {
  if (!/^[0-9]{6}$/.test(pin)) throw Errors.badRequest('INVALID_PIN', 'الرقم السري لازم يكون 6 أرقام');
  const d = pin.split('').map(Number);
  const allSame = d.every((x) => x === d[0]);
  const asc = d.every((x, i) => i === 0 || x === (d[i - 1]! + 1) % 10);
  const desc = d.every((x, i) => i === 0 || x === (d[i - 1]! + 9) % 10);
  if (allSame || asc || desc) throw Errors.badRequest('WEAK_PIN', 'الرقم السري سهل التخمين، اختار رقم تاني');
}
