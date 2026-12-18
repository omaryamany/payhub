import { Body, Controller, Get, Global, HttpCode, Injectable, Logger, Module, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit/audit.service';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../../common/auth/guards';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database } from '../../common/db/database';
import type { SmsStatus } from '../../common/db/types';
import { AppError, Errors, ZodPipe } from '../../common/errors/errors';
import { Meta, type RequestMeta } from '../../common/http/request-meta';
import { env, isDemo, isProd } from '../../config/env';
import { dlrReason, mapDlrStatus, parseJsonExact, SmsalaError, smsParts, SmsalaClient, toInternational, type SmsalaMessageType } from './smsala.client';

/**
 * إرسال رسائل SMS. المزود وإعداداته بتتظبط من لوحة الإدارة (جدول sms_settings، والتوكن متشفر)؛
 * لو مفيش إعدادات متسجلة بيستخدم متغيرات البيئة كقيم احتياطية.
 * - console: للتطوير/النسخة التجريبية بس (بيطبع الرسالة في اللوج) — ممنوع في الإنتاج الحقيقي
 * - smsala: مزود حقيقي. كل رسالة بتتسجل (من غير نصها) وحالة وصولها بتتحدث من تقرير المزود.
 *
 * في النسخة التجريبية (DEMO_MODE=true) مع console: آخر الرسائل بتتحفظ في الذاكرة 15 دقيقة
 * وبتظهر في لوحة الإدارة، عشان تقدر تجرب التطبيق من غير مزود SMS.
 */
const OUTBOX_TTL_MS = 15 * 60_000;

export type SmsPurpose = 'OTP' | 'PASSWORD' | 'TEST' | 'NOTICE';
/** شرح عام لما SMSala ما يبعتش سبب */
const DLR_HINT: Record<'UNDELIVERED' | 'EXPIRED' | 'REJECTED', string> = {
  REJECTED: 'الشبكة رفضت الرسالة — غالبًا اسم المرسل مش متسجل لمصر عند SMSala، أو الرصيد خلص',
  UNDELIVERED: 'ما وصلتش للموبايل — اتأكد إن الرقم شغال ومفيهوش حظر رسائل، وإن اسم المرسل متسجل لمصر',
  EXPIRED: 'انتهت مهلتها من غير ما توصل — غالبًا الموبايل مقفول أو خارج التغطية',
};

/**
 * كل رسائلنا بتتبعت كنوع 3 (OTP): اسم المرسل متوافق عليه لمصر على المسار ده،
 * ورسالة اتبعتت كنوع 2 (TRANSACTIONAL) الشبكة رفضتها. نفس اللي شغال في ميزان برو.
 */
const TYPE_FOR: Record<SmsPurpose, SmsalaMessageType> = { OTP: 'OTP', PASSWORD: 'OTP', TEST: 'OTP', NOTICE: 'OTP' };

/** عنوان SMSala لازم يكون https وعلى دومين smsala.com — عشان التوكن ما يتبعتش لأي سيرفر تاني */
export const SMSALA_URL = /^https:\/\/([a-z0-9-]+\.)*smsala\.com\/?$/i;
export const SENDER_ID = /^[A-Za-z0-9 .\-]{2,11}$/;
const CONFIG_TTL_MS = 30_000;

export interface SmsConfig {
  driver: 'console' | 'smsala';
  senderId: string | null;
  baseUrl: string;
  token: string | null;
  tokenLast4: string | null;
  source: 'panel' | 'env';
  updatedBy: string | null;
  updatedAt: Date | null;
}

export interface SmsSettingsInput {
  driver: 'console' | 'smsala';
  senderId?: string | null;
  baseUrl?: string;
  /** فاضي/مش مبعوت = سيب التوكن الحالي */
  apiToken?: string;
}

export const maskPhone = (phone: string) => `${phone.slice(0, 3)}****${phone.slice(-3)}`;

@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');
  private outbox: { to: string; text: string; at: Date }[] = [];
  private client: { key: string; c: SmsalaClient } | null = null;
  private testClient: SmsalaClient | null = null;
  private cached: { at: number; cfg: SmsConfig } | null = null;

  constructor(private readonly database: Database, private readonly crypto: CryptoService) {}

  /** الإعدادات الفعّالة: من اللوحة لو متسجلة، وإلا من متغيرات البيئة. متخزنة 30 ثانية. */
  async config(): Promise<SmsConfig> {
    if (this.cached && Date.now() - this.cached.at < CONFIG_TTL_MS) return this.cached.cfg;
    const row = await this.database.db.selectFrom('sms_settings as s').leftJoin('admin_users as u', 'u.id', 's.updated_by')
      .select(['s.driver', 's.sender_id', 's.base_url', 's.token_enc', 's.token_last4', 's.updated_at', 'u.full_name'])
      .where('s.id', '=', 1).executeTakeFirst();
    const e = env();
    const cfg: SmsConfig = row
      ? {
        driver: row.driver, senderId: row.sender_id, baseUrl: row.base_url,
        token: row.token_enc ? this.crypto.decrypt(Buffer.from(row.token_enc), 'sms_settings.token') : null,
        tokenLast4: row.token_last4, source: 'panel', updatedBy: row.full_name ?? null, updatedAt: row.updated_at,
      }
      : {
        driver: e.SMS_DRIVER, senderId: e.SMSALA_SENDER_ID ?? null, baseUrl: e.SMSALA_BASE_URL,
        token: e.SMSALA_API_TOKEN ?? null, tokenLast4: e.SMSALA_API_TOKEN ? e.SMSALA_API_TOKEN.slice(-4) : null,
        source: 'env', updatedBy: null, updatedAt: null,
      };
    this.cached = { at: Date.now(), cfg };
    return cfg;
  }

  private smsala(cfg: SmsConfig): SmsalaClient {
    if (this.testClient) return this.testClient;
    if (!cfg.token || !cfg.senderId) throw new AppError(503, 'SMS_NOT_CONFIGURED', 'مزود الرسائل مش متظبط — كمّل الإعدادات من صفحة الرسائل');
    // العميل بيتعمل من جديد لو الإعدادات اتغيرت (التوكن/المرسل/العنوان)
    const key = this.crypto.sha256(Buffer.from(`${cfg.baseUrl}|${cfg.senderId}|${cfg.token}`)).toString('hex');
    if (this.client?.key !== key) {
      this.client = { key, c: new SmsalaClient({ baseUrl: cfg.baseUrl, apiToken: cfg.token, senderId: cfg.senderId, timeoutMs: env().SMSALA_TIMEOUT_MS }) };
    }
    return this.client.c;
  }

  /** للاختبارات: ربط عميل SMSala وهمي */
  useClient(client: SmsalaClient | null) { this.testClient = client; }

  /** حفظ الإعدادات من لوحة الإدارة — التوكن الفاضي = سيب الحالي */
  async saveSettings(adminId: number, input: SmsSettingsInput) {
    const current = await this.database.db.selectFrom('sms_settings').select(['token_enc', 'token_last4']).where('id', '=', 1).executeTakeFirst();
    const e = env();
    const senderId = input.senderId?.trim() || null;
    const baseUrl = (input.baseUrl?.trim() || e.SMSALA_BASE_URL).replace(/\/+$/, '');
    const newToken = input.apiToken?.trim() || null;
    if (senderId && !SENDER_ID.test(senderId)) throw Errors.badRequest('INVALID_SENDER_ID', 'اسم المرسل: حروف إنجليزي وأرقام من 2 لـ 11');
    if (!SMSALA_URL.test(baseUrl)) throw Errors.badRequest('INVALID_BASE_URL', 'عنوان الـ API لازم يكون https على دومين smsala.com');
    if (newToken && (newToken.length < 10 || newToken.length > 500 || /\s/.test(newToken))) throw Errors.badRequest('INVALID_TOKEN', 'التوكن شكله مش صحيح');
    const tokenEnc = newToken ? this.crypto.encrypt(newToken, 'sms_settings.token') : current?.token_enc ? Buffer.from(current.token_enc) : null;
    const tokenLast4 = newToken ? newToken.slice(-4) : current?.token_last4 ?? null;
    if (input.driver === 'smsala' && (!senderId || !tokenEnc)) {
      throw Errors.badRequest('SMS_INCOMPLETE', 'عشان تشغّل SMSala لازم التوكن واسم المرسل');
    }
    if (input.driver === 'console' && isProd() && !isDemo()) {
      throw Errors.badRequest('CONSOLE_NOT_ALLOWED', 'وضع التطوير ممنوع في التشغيل الحقيقي — الرسائل لازم تتبعت فعلًا');
    }
    const values = { driver: input.driver, sender_id: senderId, base_url: baseUrl, token_enc: tokenEnc, token_last4: tokenLast4, updated_by: adminId };
    await this.database.db.insertInto('sms_settings').values({ id: 1, ...values })
      .onDuplicateKeyUpdate(values).execute();
    this.cached = null;
    this.client = null;
    return { tokenChanged: !!newToken };
  }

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
    const cfg = await this.config();
    if (cfg.driver === 'console') {
      if (isProd() && !isDemo()) {
        this.log.error('SMS provider not configured — message NOT sent');
        throw new AppError(503, 'SMS_NOT_CONFIGURED', 'مزود الرسائل مش متظبط — كمّل الإعدادات من صفحة الرسائل');
      }
      const masked = maskPhone(phone);
      this.log.warn(`[DEV SMS] to ${masked}: ${text}`);
      if (isDemo()) this.outbox = [{ to: masked, text, at: new Date() }, ...this.recent()].slice(0, 20);
      return;
    }
    await this.sendSmsala(phone, text, purpose, cfg);
  }

  private async sendSmsala(phone: string, text: string, purpose: SmsPurpose, cfg?: SmsConfig) {
    const client = this.smsala(cfg ?? await this.config());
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
    const r = await client.send(phone, text, { type: TYPE_FOR[purpose], reference: String(id), callbackUrl: this.callbackUrl(id) });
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
    this.log.log({ smsId: id, dlr: String(body.dlrStatus ?? body.DlrStatus ?? '').slice(0, 40), status }, 'SMS delivery report');
    // حالة نهائية ما بترجعش لورا (تقرير متأخر "في الطريق" بعد "وصلت")
    if (status === 'UNKNOWN' || (status === 'SUBMITTED' && msg.status !== 'SENDING')) return { ok: true, updated: false };
    await this.saveDlr(id, status, dlrReason(body));
    return { ok: true, updated: true };
  }

  async refreshStatus(id: number) {
    const msg = await this.database.db.selectFrom('sms_messages').select(['provider_msg_id', 'provider']).where('id', '=', id).executeTakeFirst();
    if (!msg) throw Errors.notFound('SMS');
    const cfg = await this.config();
    if (!msg.provider_msg_id || msg.provider !== 'smsala' || cfg.driver !== 'smsala') throw Errors.badRequest('NO_PROVIDER_ID', 'الرسالة دي مالهاش رقم عند المزود');
    let r;
    try {
      r = await this.smsala(cfg).status(msg.provider_msg_id);
    } catch (e) {
      // رسالة SMSala نفسها (من غير التوكن) — عشان المراجع يعرف المشكلة
      throw new AppError(502, 'PROVIDER_ERROR', e instanceof SmsalaError ? e.message : 'SMSala ما ردش — حاول تاني');
    }
    this.log.log({ smsId: id, dlr: r.raw, status: r.status }, 'SMS status refreshed');
    const error = r.status === 'UNKNOWN' ? null : await this.saveDlr(id, r.status, r.reason);
    return { status: r.status, raw: r.raw, error };
  }

  /**
   * يحفظ حالة الوصول ومعاها السبب لو الرسالة ما وصلتش.
   * لو SMSala ما بعتش سبب بنكتب شرح عام للحالة عشان اللي بيراجع يعرف يبدأ منين.
   */
  private async saveDlr(id: number, status: SmsStatus, reason: string | null): Promise<string | null> {
    const failed = status === 'UNDELIVERED' || status === 'EXPIRED' || status === 'REJECTED';
    const error = status === 'DELIVERED' ? null : failed ? (reason ? `سبب SMSala: ${reason}` : DLR_HINT[status]) : undefined;
    await this.database.db.updateTable('sms_messages')
      .set({ status, ...(error !== undefined ? { error: error?.slice(0, 255) ?? null } : {}) })
      .where('id', '=', id).execute();
    return error ?? null;
  }

  // ------------------------------------------------------------------ لوحة الإدارة
  async overview(q: { status?: string; page: number; pageSize: number }) {
    const e = env();
    const cfg = await this.config();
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
      // التوكن نفسه عمره ما بيطلع — آخر 4 حروف بس للتعرّف عليه
      config: {
        driver: cfg.driver,
        provider: cfg.driver === 'smsala' ? 'SMSala' : 'وضع التطوير (اللوج)',
        senderId: cfg.senderId,
        tokenConfigured: Boolean(cfg.token),
        tokenLast4: cfg.tokenLast4,
        baseUrl: cfg.baseUrl,
        source: cfg.source,
        updatedBy: cfg.updatedBy,
        updatedAt: cfg.updatedAt,
        consoleAllowed: !isProd() || isDemo(),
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

const SmsSettingsBody = z.object({
  driver: z.enum(['console', 'smsala']),
  senderId: z.string().trim().max(11).nullable().optional(),
  baseUrl: z.string().trim().max(120).optional(),
  apiToken: z.string().max(500).optional(),
}).strict();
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
  @Put('settings') @Perm('sms.manage')
  async saveSettings(@Body(new ZodPipe(SmsSettingsBody)) b: z.infer<typeof SmsSettingsBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    const r = await this.sms.saveSettings(a.id, b);
    // التوكن ما بيتسجلش — بس إنه اتغير
    await this.audit.log({
      actorType: 'ADMIN', actorId: a.id, action: 'sms.settings_updated', meta: m,
      data: { driver: b.driver, senderId: b.senderId ?? null, baseUrl: b.baseUrl ?? null, tokenChanged: r.tokenChanged },
    });
    return { ok: true };
  }

  @Post('test') @HttpCode(200) @Perm('sms.manage')
  async test(@Body(new ZodPipe(PhoneBody)) b: z.infer<typeof PhoneBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    // شكل رسالة كود تحقق (زي ميزان برو على نفس الحساب): رسائل نوع OTP في مصر لازم يكون فيها كود.
    // الكود عشوائي ومش بيتخزن ولا بيتستخدم في أي حاجة.
    const code = String(randomInt(100000, 1000000));
    let ok = true;
    let error: string | null = null;
    try {
      await this.sms.send(b.phone, `كود التحقق التجريبي في PayHub هو: ${code}\nهذه رسالة اختبار فقط.`, 'TEST');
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
  receive(@Param('id', ParseIntPipe) id: number, @Param('sig') sig: string, @Body() raw: unknown) {
    // الجسم بيوصل نص (شوف main.ts) عشان رقم الرسالة الكبير ما يتقرّبش
    let body = raw;
    if (typeof raw === 'string') {
      try { body = raw.trim() ? parseJsonExact(raw) : {}; } catch { body = {}; }
    }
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
