/**
 * الواجهة الموحدة لأي مزود (فوري، أمان، مصاري، ...).
 * كل مزود جديد = class واحد بينفذ الواجهة دي، وباقي النظام ما يعرفش أي تفاصيل عنه.
 *
 * قواعد مهمة لأي Adapter:
 *  1) ممنوع يرجع FAILED إلا لو المزود أكد إن العملية فشلت نهائيًا.
 *     أي timeout أو خطأ شبكة أو رد مش مفهوم = UNKNOWN (والنظام يستعلم بعدين).
 *  2) لازم يبعت reference بتاعنا (publicRef) للمزود عشان نقدر نستعلم بيه.
 *  3) ممنوع يسجل بيانات الدخول أو البيانات الشخصية في اللوج.
 */
export type PayOutcome = 'SUCCESS' | 'FAILED' | 'UNKNOWN';
export type StatusOutcome = 'SUCCESS' | 'FAILED' | 'PENDING' | 'NOT_FOUND';

export interface PayRequest {
  publicRef: string;
  providerServiceCode: string;
  billingAccount: string;
  amount: number; // بالقرش
  inquiryRef?: string | null;
}

export interface PayResult {
  outcome: PayOutcome;
  providerRef?: string;
  code?: string;
  message?: string;
  /** بيانات تظهر في إيصال العميل (مثلاً كود شحن كارت) */
  receiptData?: Record<string, string>;
}

export interface InquiryResult {
  ok: boolean;
  inquiryRef?: string;
  amountDue?: number;
  customerNameMasked?: string;
  dueDate?: string;
  code?: string;
  message?: string;
}

export interface StatusResult {
  outcome: StatusOutcome;
  providerRef?: string;
  code?: string;
  message?: string;
}

export interface ProviderContext {
  /** بيانات الدخول بعد فك التشفير (من providers.config_enc) */
  config: Record<string, string>;
  timeoutMs: number;
}

export interface ProviderAdapter {
  readonly name: string;
  inquire(ctx: ProviderContext, serviceCode: string, billingAccount: string): Promise<InquiryResult>;
  pay(ctx: ProviderContext, req: PayRequest): Promise<PayResult>;
  status(ctx: ProviderContext, publicRef: string, providerRef?: string | null): Promise<StatusResult>;
  /** رصيدنا الحقيقي عند المزود (للتسوية والتنبيه) */
  balance?(ctx: ProviderContext): Promise<number>;
}

export class ProviderTimeoutError extends Error {
  constructor() {
    super('Provider timeout');
  }
}

/** يلف أي نداء للمزود بحد أقصى للوقت */
export async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    return await Promise.race([
      fn(ac.signal),
      new Promise<T>((_, reject) => ac.signal.addEventListener('abort', () => reject(new ProviderTimeoutError()))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
