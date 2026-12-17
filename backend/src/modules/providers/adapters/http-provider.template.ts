import type {
  ConfigField, InquiryResult, PayRequest, PayResult, ProviderAdapter, ProviderContext, StatusResult,
} from './provider-adapter';
import { ProviderTimeoutError, withTimeout } from './provider-adapter';

/**
 * قالب لربط مزود حقيقي عن طريق HTTP API.
 * انسخ الملف ده لما توقع العقد وتاخد التوثيق (مثلاً fawry.adapter.ts) وعدّل:
 *   - العناوين والحقول حسب توثيق المزود
 *   - طريقة التوقيع/المصادقة اللي المزود طالبها (HMAC / OAuth / mTLS)
 *   - تحويل أكواد الرد لـ SUCCESS / FAILED / UNKNOWN بحذر
 *
 * ⚠️ أي ربط لازم يكون بعقد رسمي و API رسمي من المزود.
 */
export class HttpProviderTemplate implements ProviderAdapter {
  readonly name = 'http-template';
  readonly label = 'قالب HTTP (مش مسجّل — للنسخ بس)';
  readonly configFields: ConfigField[] = [
    { key: 'baseUrl', label: 'عنوان الـ API', secret: false, required: true, hint: 'https://...' },
    { key: 'apiKey', label: 'مفتاح API', secret: true, required: true },
  ];

  async inquire(ctx: ProviderContext, serviceCode: string, billingAccount: string): Promise<InquiryResult> {
    const res = await this.call(ctx, '/bills/inquiry', { serviceCode, billingAccount });
    if (!res.ok) return { ok: false, code: String(res.body?.code ?? 'ERROR'), message: 'فشل الاستعلام' };
    return {
      ok: true,
      inquiryRef: String(res.body.inquiryRef),
      amountDue: Math.round(Number(res.body.amount) * 100),
      customerNameMasked: String(res.body.customerName ?? ''),
    };
  }

  async pay(ctx: ProviderContext, req: PayRequest): Promise<PayResult> {
    try {
      const res = await this.call(ctx, '/payments', {
        merchantRef: req.publicRef, // مرجعنا: أساسي للاستعلام والتسوية
        serviceCode: req.providerServiceCode,
        billingAccount: req.billingAccount,
        amount: (req.amount / 100).toFixed(2),
        inquiryRef: req.inquiryRef ?? undefined,
      });
      const code = String(res.body?.code ?? '');
      if (res.ok && code === '00') return { outcome: 'SUCCESS', providerRef: String(res.body.reference), code };
      // أكواد فشل نهائي موثقة فقط — أي حاجة تانية UNKNOWN
      const FINAL_FAILURES = new Set(['14', '51', '57']);
      if (FINAL_FAILURES.has(code)) return { outcome: 'FAILED', code, message: String(res.body?.message ?? '') };
      return { outcome: 'UNKNOWN', code, message: 'unexpected response' };
    } catch (e) {
      return { outcome: 'UNKNOWN', message: e instanceof ProviderTimeoutError ? 'timeout' : 'network error' };
    }
  }

  async status(ctx: ProviderContext, publicRef: string): Promise<StatusResult> {
    const res = await this.call(ctx, `/payments/by-merchant-ref/${encodeURIComponent(publicRef)}`, undefined, 'GET');
    if (res.status === 404) return { outcome: 'NOT_FOUND' };
    const st = String(res.body?.status ?? '');
    if (st === 'PAID') return { outcome: 'SUCCESS', providerRef: String(res.body.reference) };
    if (st === 'FAILED') return { outcome: 'FAILED' };
    return { outcome: 'PENDING' };
  }

  private async call(ctx: ProviderContext, path: string, body?: unknown, method = 'POST') {
    return withTimeout(ctx.timeoutMs, async (signal) => {
      const r = await fetch(`${ctx.config.baseUrl}${path}`, {
        method,
        signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ctx.config.apiKey}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let parsed: Record<string, unknown> | null = null;
      try { parsed = JSON.parse(text); } catch { /* رد غير JSON */ }
      return { ok: r.ok, status: r.status, body: (parsed ?? {}) as Record<string, any> };
    });
  }
}
