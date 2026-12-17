import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  CallbackParse, ConfigField, InquiryResult, PayRequest, PayResult, ProviderAdapter, ProviderContext, StatusResult,
} from './provider-adapter';

/** أقصى فرق مسموح بين وقت الإشعار ووقت السيرفر (ضد إعادة إرسال إشعار قديم) */
export const CALLBACK_MAX_SKEW_SEC = 300;

/** توقيع إشعار المزود التجريبي: HMAC-SHA256(secret, "<timestamp>.<body>") بصيغة hex */
export function mockCallbackSignature(secret: string, timestamp: string, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

/**
 * مزود تجريبي للتطوير والاختبار — بيتصرف حسب آخر رقم في رقم العميل:
 *   ...9  → فشل نهائي (رصيد العميل/الرقم غير صحيح)
 *   ...8  → المزود ما ردش (UNKNOWN) — والاستعلام بعدها بيقول نجحت
 *   ...7  → المزود ما ردش — والاستعلام بيقول مش موجودة (ما وصلتلوش)
 *   غير كده → نجاح
 * الكروت (kind = VOUCHER) بترجع رقم سري ورقم مسلسل في بيانات الإيصال.
 * اختبار الاتصال بيفشل لو مفتاح الـ API = "invalid" (عشان نجرب شكل الفشل).
 * الإشعارات: هيدر x-mock-timestamp (ثواني) + x-mock-signature، وجسم JSON:
 *   { "reference": "<publicRef>", "providerRef": "...", "status": "SUCCESS" | "FAILED", "message": "..." }
 */
export class MockAdapter implements ProviderAdapter {
  readonly name = 'mock';
  readonly label = 'مزود تجريبي (للتطوير والاختبار)';
  readonly configFields: ConfigField[] = [
    { key: 'apiKey', label: 'مفتاح API', secret: true, required: false, hint: 'أي قيمة — "invalid" بتخلي اختبار الاتصال يفشل' },
    { key: 'merchantId', label: 'رقم التاجر عند المزود', secret: false, required: false },
    { key: 'callbackSecret', label: 'سر توقيع الإشعارات', secret: true, required: false, hint: 'من غيره الإشعارات بترفض' },
  ];
  private readonly ledger = new Map<string, { providerRef: string; ok: boolean; receiptData?: Record<string, string> }>();

  async inquire(_ctx: ProviderContext, _service: string, account: string): Promise<InquiryResult> {
    await delay(150);
    if (account.endsWith('9')) return { ok: false, code: 'NO_BILL', message: 'لا توجد فاتورة مستحقة' };
    const h = createHash('sha256').update(account).digest();
    const amountDue = 5000 + (h.readUInt32BE(0) % 50000); // 50 → 550 ج
    return {
      ok: true,
      inquiryRef: `INQ-${randomUUID().slice(0, 8)}`,
      amountDue,
      customerNameMasked: 'م*** أ*** ع***',
      dueDate: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10),
    };
  }

  async pay(_ctx: ProviderContext, req: PayRequest): Promise<PayResult> {
    await delay(200);
    const last = req.billingAccount.slice(-1);
    if (last === '9') return { outcome: 'FAILED', code: 'INVALID_ACCOUNT', message: 'رقم غير صحيح' };
    const providerRef = `MCK${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const receiptData = req.kind === 'VOUCHER' ? voucher() : undefined;
    if (last === '8') {
      this.ledger.set(req.publicRef, { providerRef, ok: true, receiptData });
      return { outcome: 'UNKNOWN', message: 'timeout (simulated)' };
    }
    if (last === '7') return { outcome: 'UNKNOWN', message: 'timeout (simulated, not received)' };
    this.ledger.set(req.publicRef, { providerRef, ok: true, receiptData });
    return { outcome: 'SUCCESS', providerRef, code: '00', message: 'Approved', receiptData };
  }

  async status(_ctx: ProviderContext, publicRef: string): Promise<StatusResult> {
    await delay(100);
    const t = this.ledger.get(publicRef);
    if (!t) return { outcome: 'NOT_FOUND' };
    return { outcome: t.ok ? 'SUCCESS' : 'FAILED', providerRef: t.providerRef, receiptData: t.receiptData };
  }

  async balance(): Promise<number> {
    return 100_000_00;
  }

  async testConnection(ctx: ProviderContext): Promise<{ ok: boolean; message?: string }> {
    await delay(80);
    if (ctx.config.apiKey === 'invalid') return { ok: false, message: 'المزود رفض بيانات الدخول (401)' };
    return { ok: true, message: 'متصل — المزود رد بنجاح' };
  }

  parseCallback(ctx: ProviderContext, headers: Record<string, string | undefined>, rawBody: Buffer): CallbackParse {
    const secret = ctx.config.callbackSecret;
    if (!secret) return { ok: false, reason: 'سر توقيع الإشعارات مش متسجل' };
    const ts = headers['x-mock-timestamp'];
    const sig = headers['x-mock-signature'];
    if (!ts || !sig || !/^[0-9]{9,11}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(sig)) return { ok: false, reason: 'هيدر التوقيع ناقص أو غلط' };
    if (Math.abs(Date.now() / 1000 - Number(ts)) > CALLBACK_MAX_SKEW_SEC) return { ok: false, reason: 'الإشعار قديم أو وقته غلط' };
    const expected = Buffer.from(mockCallbackSignature(secret, ts, rawBody), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(sig, 'hex'))) return { ok: false, reason: 'التوقيع مش مطابق' };
    let body: { reference?: unknown; providerRef?: unknown; status?: unknown; message?: unknown };
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { ok: false, reason: 'جسم الإشعار مش JSON' };
    }
    if (typeof body.reference !== 'string' || !body.reference || (body.status !== 'SUCCESS' && body.status !== 'FAILED')) {
      return { ok: false, reason: 'بيانات الإشعار ناقصة' };
    }
    const known = this.ledger.get(body.reference);
    return {
      ok: true,
      result: {
        publicRef: body.reference, outcome: body.status,
        providerRef: typeof body.providerRef === 'string' ? body.providerRef.slice(0, 64) : known?.providerRef,
        message: typeof body.message === 'string' ? body.message.slice(0, 255) : undefined,
        receiptData: body.status === 'SUCCESS' ? known?.receiptData : undefined,
      },
    };
  }
}

/** كارت تجريبي: رقم سري 14 رقم + رقم مسلسل */
function voucher(): Record<string, string> {
  const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join('');
  return { pin: digits(14), serial: `SN${digits(10)}` };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
