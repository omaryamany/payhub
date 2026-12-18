/**
 * ربط SMSala (https://www.smsala.com/en/developers/sms-api)
 *   إرسال:  POST {base}/SendSmsV2         — جسم JSON array، عنصر لكل مستلم
 *   الحالة: POST {base}/Dlr/GetDetails    — { apiToken, messageId }
 *   تقرير الوصول بيتبعت على callBackUrl لما الحالة تتعرف
 *
 * قواعد: التوكن ونص الرسالة ممنوع يظهروا في أي لوج أو رسالة خطأ.
 */
export interface SmsalaConfig {
  baseUrl: string;
  apiToken: string;
  senderId: string;
  timeoutMs: number;
}

export type SmsalaMessageType = 'PROMO' | 'TRANSACTIONAL' | 'OTP';
const MESSAGE_TYPE: Record<SmsalaMessageType, string> = { PROMO: '1', TRANSACTIONAL: '2', OTP: '3' };
/**
 * الترميز: دايمًا 1 — حتى للعربي. SMSala بيحوّل العربي بنفسه.
 * اتجرب على الحساب الحقيقي (2026-12-18): ترميز 8 الشبكة رفضته ("No Error" كود 1)،
 * وترميز 1 بيوصّل العربي تمام (نفس اللي شغال في ميزان برو على نفس الحساب واسم المرسل).
 */
const ENCODING = '1';

export interface SmsalaSendResult {
  ok: boolean;
  messageId: string | null;
  /** سبب الفشل بالكلام (من غير أي بيانات سرية) */
  error: string | null;
  parts: number;
  latencyMs: number;
}

export type DlrStatus = 'DELIVERED' | 'UNDELIVERED' | 'EXPIRED' | 'REJECTED' | 'SUBMITTED' | 'UNKNOWN';

/** حالة تقرير الوصول من SMSala (نص أو رقم) لحالتنا */
export function mapDlrStatus(v: unknown): DlrStatus {
  const s = String(v ?? '').trim().toLowerCase();
  switch (s) {
    case 'delivered': case '2': return 'DELIVERED';
    case 'undeliverable': case 'undelivered': case '5': return 'UNDELIVERED';
    case 'expired': case '3': return 'EXPIRED';
    case 'rejected': case '8': case 'deleted': case '4': return 'REJECTED';
    case 'enroute': case '1': case 'accepted': case '6': case 'submitted': return 'SUBMITTED';
    default: return 'UNKNOWN';
  }
}

/**
 * JSON.parse بيقرّب أي رقم أكبر من 2^53 (رقم الرسالة عند SMSala 19 رقم: 2026121808005718473 بيبقى ...718500).
 * فبنحوّل أي رقم صحيح من 16 رقم أو أكتر لنص قبل القراية عشان يفضل زي ما هو.
 */
export function parseJsonExact(text: string): unknown {
  return JSON.parse(text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
}

/** الحقول اللي SMSala ممكن يحط فيها سبب عدم الوصول (الأسماء بتختلف بين التقرير والاستعلام) */
const REASON_KEYS = ['ErrorDescription', 'errorDescription', 'ErrorMessage', 'errorMessage', 'DlrDescription', 'dlrDescription',
  'Description', 'description', 'Reason', 'reason', 'Remarks', 'remarks', 'StatusDescription', 'statusDescription'];
const CODE_KEYS = ['ErrorCode', 'errorCode', 'DlrErrorCode', 'dlrErrorCode'];

/**
 * سبب عدم الوصول من رد SMSala — نص قصير آمن للعرض:
 * من غير رموز تحكم، والأرقام الطويلة (زي رقم الموبايل) متخبية، وبحد أقصى 200 حرف.
 */
export function dlrReason(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const o = item as Record<string, unknown>;
  const pick = (keys: string[]) => {
    for (const k of keys) {
      const v = o[k];
      if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return String(v).trim();
    }
    return '';
  };
  const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\d{7,}/g, (d) => `${d.slice(0, 3)}****${d.slice(-2)}`).trim();
  const text = clean(pick(REASON_KEYS));
  const code = clean(pick(CODE_KEYS));
  // "Delivered" أو "Success" مش سبب
  if (/^(delivered|success|message submitted|ok)$/i.test(text) && !code) return null;
  const out = [text, code && code !== '0' && !text.includes(code) ? `(كود ${code})` : ''].filter(Boolean).join(' ');
  return out ? out.slice(0, 200) : null;
}

/** رقم مصري محلي (01xxxxxxxxx) → دولي من غير + (201xxxxxxxxx) زي ما SMSala طالب */
export function toInternational(phone: string): string {
  const d = phone.replace(/[^0-9]/g, '');
  if (/^01[0125][0-9]{8}$/.test(d)) return `2${d}`;
  if (/^201[0125][0-9]{8}$/.test(d)) return d;
  if (/^00[1-9][0-9]{6,14}$/.test(d)) return d.slice(2);
  if (/^[1-9][0-9]{7,14}$/.test(d)) return d;
  throw new Error('Invalid phone number for SMS');
}

const isAscii = (t: string) => /^[\x20-\x7E\r\n]*$/.test(t);

/** عدد أجزاء الرسالة (بيأثر على التكلفة) */
export function smsParts(text: string): number {
  if (isAscii(text)) return text.length <= 160 ? 1 : Math.ceil(text.length / 153);
  const units = [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return units <= 70 ? 1 : Math.ceil(units / 67);
}

export class SmsalaClient {
  constructor(private readonly cfg: SmsalaConfig, private readonly fetchImpl: typeof fetch = fetch) {}

  /** body ممكن يبقى JSON جاهز (نص) عشان نبعت أرقام كبيرة من غير تقريب */
  private async post(path: string, body: unknown): Promise<unknown> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    try {
      const r = await this.fetchImpl(`${this.cfg.baseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        signal: ac.signal,
      });
      const text = await r.text();
      if (!r.ok) throw new SmsalaError(`HTTP ${r.status}`);
      try {
        return parseJsonExact(text);
      } catch {
        throw new SmsalaError('رد مش مفهوم من SMSala');
      }
    } catch (e) {
      if (e instanceof SmsalaError) throw e;
      throw new SmsalaError(ac.signal.aborted ? `SMSala ما ردش خلال ${this.cfg.timeoutMs / 1000} ثانية` : 'تعذر الاتصال بـ SMSala');
    } finally {
      clearTimeout(timer);
    }
  }

  async send(phone: string, text: string, opts: { type: SmsalaMessageType; reference: string; callbackUrl?: string }): Promise<SmsalaSendResult> {
    const started = Date.now();
    const parts = smsParts(text);
    const payload = [{
      apiToken: this.cfg.apiToken,
      messageType: MESSAGE_TYPE[opts.type],
      messageEncoding: ENCODING,
      destinationAddress: toInternational(phone),
      sourceAddress: this.cfg.senderId,
      messageText: text,
      userReferenceId: opts.reference,
      ...(opts.callbackUrl ? { callBackUrl: opts.callbackUrl } : {}),
    }];
    try {
      const res = await this.post('/SendSmsV2', payload);
      const item = (Array.isArray(res) ? res[0] : res) as Record<string, unknown> | undefined;
      const status = String(item?.Status ?? item?.status ?? '');
      const op = Number(item?.OperationCode ?? item?.operationCode ?? -1);
      const id = item?.MessageId ?? item?.messageId;
      const remarks = String(item?.Remarks ?? item?.remarks ?? '').slice(0, 200);
      const ok = status.toLowerCase() === 'success' && op === 0;
      return {
        ok, parts, latencyMs: Date.now() - started,
        messageId: id == null || id === '' ? null : String(id).slice(0, 64),
        error: ok ? null : remarks || `رفض من SMSala (كود ${Number.isFinite(op) ? op : '?'})`,
      };
    } catch (e) {
      return { ok: false, messageId: null, parts, latencyMs: Date.now() - started, error: e instanceof Error ? e.message : 'خطأ غير معروف' };
    }
  }

  /** حالة الوصول لرسالة (لو تقرير الوصول اتأخر) */
  async status(messageId: string): Promise<{ status: DlrStatus; reason: string | null; raw: string | null }> {
    if (!/^\d{1,25}$/.test(messageId)) throw new SmsalaError('رقم رسالة غير صالح');
    // الرقم بيتبعت زي ما هو (رقم JSON) من غير ما يعدي على Number()
    const body = `{"apiToken":${JSON.stringify(this.cfg.apiToken)},"messageId":${messageId}}`;
    const res = await this.post('/Dlr/GetDetails', body) as {
      IsSuccess?: boolean; ReturnData?: Record<string, unknown>[] | Record<string, unknown>; ReturnMessage?: unknown; Message?: unknown;
    };
    if (!res?.IsSuccess) {
      const why = dlrReason({ Remarks: res?.ReturnMessage ?? res?.Message });
      throw new SmsalaError(why ? `SMSala رفض الاستعلام: ${why}` : 'SMSala رفض الاستعلام');
    }
    const item = Array.isArray(res.ReturnData) ? res.ReturnData[0] : res.ReturnData;
    const raw = item?.DlrStatus ?? item?.dlrStatus;
    return { status: mapDlrStatus(raw), reason: dlrReason(item), raw: raw == null ? null : String(raw).slice(0, 40) };
  }
}

export class SmsalaError extends Error {}
