import { createHash, randomInt, randomUUID } from 'node:crypto';
import type {
  InquiryResult, PayRequest, PayResult, ProviderAdapter, ProviderContext, StatusResult,
} from './provider-adapter';

/**
 * مزود تجريبي للتطوير والاختبار — بيتصرف حسب آخر رقم في رقم العميل:
 *   ...9  → فشل نهائي (رصيد العميل/الرقم غير صحيح)
 *   ...8  → المزود ما ردش (UNKNOWN) — والاستعلام بعدها بيقول نجحت
 *   ...7  → المزود ما ردش — والاستعلام بيقول مش موجودة (ما وصلتلوش)
 *   غير كده → نجاح
 * الكروت (kind = VOUCHER) بترجع رقم سري ورقم مسلسل في بيانات الإيصال.
 */
export class MockAdapter implements ProviderAdapter {
  readonly name = 'mock';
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
}

/** كارت تجريبي: رقم سري 14 رقم + رقم مسلسل */
function voucher(): Record<string, string> {
  const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join('');
  return { pin: digits(14), serial: `SN${digits(10)}` };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
