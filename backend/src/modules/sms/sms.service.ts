import { Body, Controller, Get, Global, HttpCode, Injectable, Logger, Module, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit/audit.service';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../../common/auth/guards';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database } from '../../common/db/database';
import type { SmsStatus } from '../../common/db/types';
import { AppError, Errors, ZodPipe } from '../../common/errors/errors';
import { Meta, type RequestMeta } from '../../common/http/request-meta';
import { env, isDemo } from '../../config/env';
import { mapDlrStatus, smsParts, SmsalaClient, toInternational, type SmsalaMessageType } from './smsala.client';

/**
 * إرسال رسائل SMS.
 * - console: للتطوير/النسخة التجريبية بس (بيطبع الرسالة في اللوج) — ممنوع في الإنتاج الحقيقي (env.ts)
 * - smsala: مزود حقيقي. كل رسالة بتتسجل (من غير نصها) وحالة وصولها بتتحدث من تقرير المزود.
 *
 * في النسخة التجريبية (DEMO_MODE=true) مع console: آخر الرسائل بتتحفظ في الذاكرة 15 دقيقة
 * وبتظهر في لوحة الإدارة، عشان تقدر تجرب التطبيق من غير مزود SMS.
 */
const OUTBOX_TTL_MS = 15 * 60_000;

export type SmsPurpose = 'OTP' | 'PASSWORD' | 'TEST' | 'NOTICE';
const TYPE_FOR: Record<SmsPurpose, SmsalaMessageType> = { OTP: 'OTP', PASSWORD: 'TRANSACTIONAL', TEST: 'TRANSACTIONAL', NOTICE: 'TRANSACTIONAL' };

export const maskPhone = (phone: string) => `${phone.slice(0, 3)}****${phone.slice(-3)}`;

@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');
  private outbox: { to: string; text: string; at: Date }[] = [];
  private client: SmsalaClient | null = null;

  constructor(private readonly database: Database, private readonly crypto: CryptoService) {}

  private smsala(): SmsalaClient {
    if (!this.client) {
      const e = env();
      this.client = new SmsalaClient({ baseUrl: e.SMSALA_BASE_URL, apiToken: e.SMSALA_API_TOKEN!, senderId: e.SMSALA_SENDER_ID!, timeoutMs: e.SMSALA_TIMEOUT_MS });
    }
    return this.client;
  }

  /** للاختبارات: ربط عميل SMSala وهمي */
  useClient(client: SmsalaClient) { this.client = client; }

  /** توقيع رابط تقرير الوصول لكل رسالة — من غيره أي حد يقدر يغير حالة الرسائل */
  callbackSig(id: number): string {
    return this.crypto.blindIndex(String(id), 'sms.callback').toString('hex').slice(0, 40);
  }

  callbackUrl(id: number): string {
    const base = (env().PUBLIC_BASE_URL ?? env().ADMIN_ORIGIN).replace(/\/+$/, '');
    return `${base}/api/sms-callbacks/smsala/${id}/${this.callbackSig(id)}`;
  }

  /**
   * إرسال رسالة. بيرمي AppError(502, SMS_FAILED) لو المزود رفض أو ما ردش —
   * عشان اللي بينادي يعرف إن الرسالة ما وصلتش (مثلاً كود التفعيل).
   */
  async send(phone: string, text: string, purpose: SmsPurpose = 'NOTICE'): Promise<void> {
    if (env().SMS_DRIVER === 'console') {
      const masked = maskPhone(phone);
      this.log.warn(`[DEV SMS] to ${masked}: ${text}`);
      if (isDemo()) this.outbox = [{ to: masked, text, at: new Date() }, ...this.recent()].slice(0, 20);
      return;
    }
    await this.sendSmsala(phone, text, purpose);
  }

  private async sendSmsala(phone: string, text: string, purpose: SmsPurpose) {
    let intl: string;
    try {
      intl = toInternational(phone);
    } catch {
      throw Errors.badRequest('INVALID_PHONE', 'رقم الموبايل غير صحيح');
    }
    const ins = await this.database.db.insertInto('sms_messages').values({
      provider: 'smsala', purpose, phone_masked: maskPhone(phone), phone_hash: this.crypto.blindIndex(intl, 'sms.phone'),
      status: 'SENDING', parts: smsParts(text),
    }).executeTakeFirstOrThrow();
    const id = Number(ins.insertId);
    const r = await this.smsala().send(phone, text, { type: TYPE_FOR[purpose], reference: String(id), callbackUrl: this.callbackUrl(id) });
    await this.database.db.updateTable('sms_messages').set({
      status: r.ok ? 'SUBMITTED' : 'FAILED', provider_msg_id: r.messageId, error: r.error?.slice(0, 255) ?? null,
      latency_ms: r.latencyMs, parts: r.parts,
    }).where('id', '=', id).execute();
    if (!r.ok) {
      this.log.error({ smsId: id, purpose, error: r.error }, 'SMS send failed');
      throw new AppError(502, 'SMS_FAILED', 'تعذر إرسال الرسالة دلوقتي، حاول تاني بعد شوية');
    }
    this.log.log({ smsId: id, purpose, providerMsgId: r.messageId, ms: r.latencyMs }, 'SMS submitted');
  }

  recent() {
    const cutoff = Date.now() - OUTBOX_TTL_MS;
    return this.outbox.filter((m) => m.at.getTime() > cutoff);
  }

  // ------------------------------------------------------------------ تقارير الوصول
  async handleCallback(id: number, sig: string, body: Record<string, unknown>) {
    const expected = Buffer.from(this.callbackSig(id));
    const given = Buffer.from(String(sig));
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw Errors.notFound('SMS');
    const msg = await this.database.db.selectFrom('sms_messages').select(['id', 'provider_msg_id', 'status']).where('id', '=', id).executeTakeFirst();
    if (!msg) throw Errors.notFound('SMS');
    // لو المزود بعت رقم رسالة لازم يطابق اللي اتسجل
    const pid = body.messageId ?? body.MessageId;
    if (pid != null && msg.provider_msg_id && String(pid) !== msg.provider_msg_id) throw Errors.notFound('SMS');
    const status = mapDlrStatus(body.dlrStatus ?? body.DlrStatus);
    // حالة نهائية ما بترجعش لورا (تقرير متأخر "في الطريق" بعد "وصلت")
    if (status === 'UNKNOWN' || (status === 'SUBMITTED' && msg.status !== 'SENDING')) return { ok: true, updated: false };
    await this.database.db.updateTable('sms_messages').set({ status, ...(status === 'DELIVERED' ? { error: null } : {}) }).where('id', '=', id).execute();
    return { ok: true, updated: true };
  }

  async refreshStatus(id: number) {
    const msg = await this.database.db.selectFrom('sms_messages').select(['provider_msg_id', 'provider']).where('id', '=', id).executeTakeFirst();
    if (!msg) throw Errors.notFound('SMS');
    if (!msg.provider_msg_id || msg.provider !== 'smsala' || env().SMS_DRIVER !== 'smsala') throw Errors.badRequest('NO_PROVIDER_ID', 'الرسالة دي مالهاش رقم عند المزود');
    let status;
    try {
      status = await this.smsala().status(msg.provider_msg_id);
    } catch {
      throw new AppError(502, 'PROVIDER_UNREACHABLE', 'SMSala ما ردش — حاول تاني');
    }
    if (status !== 'UNKNOWN') await this.database.db.updateTable('sms_messages').set({ status }).where('id', '=', id).execute();
    return { status };
  }

  // ------------------------------------------------------------------ لوحة الإدارة
  async overview(q: { status?: string; page: number; pageSize: number }) {
    const e = env();
    const db = this.database.db;
    let list = db.selectFrom('sms_messages');
    if (q.status) list = list.where('status', '=', q.status as SmsStatus);
    const since = new Date(Date.now() - 86_400_000);
    const [items, total, stats] = await Promise.all([
      list.select(['id', 'provider', 'purpose', 'phone_masked', 'status', 'provider_msg_id', 'error', 'parts', 'latency_ms', 'created_at', 'updated_at'])
        .orderBy('id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      list.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
      db.selectFrom('sms_messages').select(['status']).select((eb) => eb.fn.countAll<number>().as('n'))
        .where('created_at', '>=', since).groupBy('status').execute(),
    ]);
    const s24 = Object.fromEntries(stats.map((s) => [s.status, Number(s.n)])) as Record<string, number>;
    const sent = Object.values(s24).reduce((a, b) => a + b, 0);
    return {
      config: {
        driver: e.SMS_DRIVER,
        provider: e.SMS_DRIVER === 'smsala' ? 'SMSala' : 'وضع التطوير (اللوج)',
        senderId: e.SMS_DRIVER === 'smsala' ? e.SMSALA_SENDER_ID ?? null : null,
        tokenConfigured: Boolean(e.SMSALA_API_TOKEN),
        baseUrl: e.SMS_DRIVER === 'smsala' ? e.SMSALA_BASE_URL : null,
        callbackBase: `${(e.PUBLIC_BASE_URL ?? e.ADMIN_ORIGIN).replace(/\/+$/, '')}/api/sms-callbacks/smsala`,
        demo: isDemo(),
      },
      last24h: {
        total: sent, byStatus: s24,
        deliveryRate: sent ? (s24.DELIVERED ?? 0) / sent : null,
        failed: (s24.FAILED ?? 0) + (s24.UNDELIVERED ?? 0) + (s24.REJECTED ?? 0) + (s24.EXPIRED ?? 0),
      },
      items: items.map((i) => ({ ...i, parts: i.parts ?? null })),
      total: Number(total.n),
    };
  }
}

const PhoneBody = z.object({ phone: z.string().regex(/^01[0125][0-9]{8}$/, 'رقم موبايل مصري') }).strict();
const SmsQuery = z.object({
  status: z.enum(['SENDING', 'SUBMITTED', 'FAILED', 'DELIVERED', 'UNDELIVERED', 'EXPIRED', 'REJECTED', 'UNKNOWN']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

@Controller('admin/demo')
@AdminAuth()
export class DemoSmsController {
  constructor(private readonly sms: SmsService) {}

  @Get('sms')
  @Perm('agents.kyc')
  list() {
    return { enabled: isDemo(), items: isDemo() ? this.sms.recent() : [] };
  }
}

@Controller('admin/sms')
@AdminAuth()
export class AdminSmsController {
  constructor(private readonly sms: SmsService, private readonly audit: AuditService) {}

  @Get() @Perm('sms.view')
  overview(@Query(new ZodPipe(SmsQuery)) q: z.infer<typeof SmsQuery>) {
    return this.sms.overview(q);
  }

  /** رسالة تجريبية لرقم الموظف — للتأكد إن الربط شغال */
  @Post('test') @HttpCode(200) @Perm('sms.manage')
  async test(@Body(new ZodPipe(PhoneBody)) b: z.infer<typeof PhoneBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    const at = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    let ok = true;
    let error: string | null = null;
    try {
      await this.sms.send(b.phone, `PayHub: رسالة تجريبية للتأكد من ربط الرسائل (${at})`, 'TEST');
    } catch (e) {
      ok = false;
      error = e instanceof AppError ? e.messageAr : 'خطأ غير معروف';
    }
    await this.audit.log({ actorType: 'ADMIN', actorId: a.id, action: 'sms.test', meta: m, data: { to: maskPhone(b.phone), ok } });
    return { ok, error };
  }

  @Post(':id/refresh') @HttpCode(200) @Perm('sms.view')
  refresh(@Param('id', ParseIntPipe) id: number) {
    return this.sms.refreshStatus(id);
  }
}

/** تقارير الوصول من SMSala — الرابط نفسه متوقّع لكل رسالة (من غير تسجيل دخول) */
@Controller('sms-callbacks')
@SkipThrottle()
export class SmsCallbacksController {
  constructor(private readonly sms: SmsService) {}

  @Post('smsala/:id/:sig') @HttpCode(200)
  receive(@Param('id', ParseIntPipe) id: number, @Param('sig') sig: string, @Body() body: unknown) {
    const b = Array.isArray(body) ? body[0] : body;
    return this.sms.handleCallback(id, sig, (b && typeof b === 'object' ? b : {}) as Record<string, unknown>);
  }

  /** بعض الإعدادات عند المزود بتبعت GET بالـ query */
  @Get('smsala/:id/:sig')
  receiveGet(@Param('id', ParseIntPipe) id: number, @Param('sig') sig: string, @Query() q: Record<string, unknown>) {
    return this.sms.handleCallback(id, sig, q);
  }
}

@Global()
@Module({
  providers: [SmsService],
  controllers: [DemoSmsController, AdminSmsController, SmsCallbacksController],
  exports: [SmsService],
})
export class SmsModule {}
