import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { sql } from 'kysely';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { env } from '../../config/env';
import { AuditService } from '../../common/audit/audit.service';
import type { AgentPrincipal } from '../../common/auth/guards';
import { CryptoService, mask } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey, type Trx } from '../../common/db/database';
import type { ActorType, Transaction, TxStatus } from '../../common/db/types';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { cairoDayStartUtc } from '../../common/time';
import { computeFees, loadFeeLines } from '../catalog/fees';
import { agentWalletCode, LedgerService, providerFloatCode, SYS } from '../ledger/ledger.service';
import { withTimeout, type PayResult } from '../providers/adapters/provider-adapter';
import { ProvidersService } from '../providers/providers.service';
import { RiskBlockedError, RiskService, type RiskInput } from '../risk/risk.service';

export interface PayInput {
  serviceCode: string;
  billingAccount: string;
  /** للمبلغ المفتوح والفواتير. في خدمات الفئات الثابتة اختياري (لو اتبعت لازم يساوي سعر الفئة) */
  amount?: number;
  /** كود الفئة (كارت/باقة) — مطلوب في خدمات الفئات الثابتة بس */
  productCode?: string;
  inquiryToken?: string;
}

const FINAL: TxStatus[] = ['SUCCESS', 'FAILED', 'REVERSED'];
/** العمليات اللي بتتحسب في الحد اليومي */
export const COUNTED: TxStatus[] = ['HELD', 'SENT', 'SUCCESS', 'UNKNOWN', 'MANUAL_REVIEW'];

export function commissionOf(amount: number, bp: number, fixed: number): number {
  return Math.floor((amount * bp) / 10_000) + fixed;
}

/** مرجع عام للعملية: حروف وأرقام بدون حروف ملتبسة (O/0, I/1) */
function newPublicRef(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(14);
  let s = 'TX';
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Payments');
  private checking = false;

  constructor(
    private readonly database: Database,
    private readonly ledger: LedgerService,
    private readonly providers: ProvidersService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly risk: RiskService,
  ) {}

  // ================================================================ inquiry
  async inquire(agent: AgentPrincipal, serviceCode: string, billingAccount: string) {
    const service = await this.loadService(serviceCode);
    this.validateAccount(service, billingAccount);
    if (!service.requires_inquiry) throw Errors.badRequest('INQUIRY_NOT_SUPPORTED', 'الخدمة دي مش محتاجة استعلام');
    await this.agentAccess(agent.id, service.id);

    const candidates = await this.providers.route(service.id, 0);
    if (!candidates.length) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'الخدمة غير متاحة حاليًا');

    // الاستعلام مش بيحرك فلوس، فلو المزود الأول ما ردش بنجرب اللي بعده (أقصى 3)
    let route = candidates[0]!;
    let res: Awaited<ReturnType<typeof route.adapter.inquire>> = { ok: false, code: 'TIMEOUT' };
    for (const c of candidates.slice(0, 3)) {
      route = c;
      res = await withTimeout(c.ctx.timeoutMs, () => c.adapter.inquire(c.ctx, c.providerServiceCode, billingAccount))
        .catch(() => ({ ok: false as const, code: 'TIMEOUT', message: undefined }));
      if (res.ok || res.code !== 'TIMEOUT') break;
    }
    if (!res.ok || !res.amountDue) {
      throw Errors.badRequest('INQUIRY_FAILED', res.message ?? 'تعذر الاستعلام، حاول تاني', { providerCode: res.code });
    }

    // توكن موقّع بيربط الدفع بنتيجة الاستعلام (نفس المزود، نفس الرقم، نفس المبلغ)
    const inquiryToken = jwt.sign(
      {
        aid: agent.id, sid: service.id, pid: route.providerId, ref: res.inquiryRef ?? null,
        amt: res.amountDue, bah: this.crypto.blindIndex(billingAccount, 'billing_account').toString('base64'),
      },
      env().JWT_AGENT_SECRET,
      { algorithm: 'HS256', expiresIn: 600, audience: 'inquiry', issuer: 'payhub' },
    );
    const fees = computeFees(res.amountDue, (await loadFeeLines(this.database.db, [service.id])).get(service.id) ?? []);
    return {
      amountDue: res.amountDue,
      customerName: res.customerNameMasked ?? null,
      dueDate: res.dueDate ?? null,
      fee: fees.total,
      feeLines: fees.lines,
      inquiryToken,
    };
  }

  // ================================================================ pay
  async pay(agent: AgentPrincipal, idempotencyKey: string, input: PayInput, meta: RequestMeta) {
    if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) {
      throw Errors.badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (UUID) مطلوب');
    }
    const service = await this.loadService(input.serviceCode);
    this.validateAccount(service, input.billingAccount);
    const access = await this.agentAccess(agent.id, service.id);

    // ---------- الفئة والمبلغ
    let product: { id: number; code: string; price: number } | null = null;
    if (service.pricing === 'PRODUCTS') {
      if (!input.productCode) throw Errors.badRequest('PRODUCT_REQUIRED', 'اختار الفئة الأول');
      const p = await this.database.db.selectFrom('service_products').select(['id', 'code', 'price', 'status'])
        .where('service_id', '=', service.id).where('code', '=', input.productCode).executeTakeFirst();
      if (!p || p.status !== 'ACTIVE') throw Errors.notFound('PRODUCT');
      product = { id: p.id, code: p.code, price: Number(p.price) };
      if (input.amount != null && input.amount !== product.price) {
        throw Errors.badRequest('AMOUNT_MISMATCH', 'المبلغ لازم يساوي سعر الفئة', { price: product.price });
      }
    } else if (input.productCode) {
      throw Errors.badRequest('PRODUCT_NOT_SUPPORTED', 'الخدمة دي بمبلغ مفتوح ومفيهاش فئات');
    } else if (input.amount == null) {
      throw Errors.badRequest('AMOUNT_REQUIRED', 'اكتب المبلغ');
    }
    const amount = product ? product.price : input.amount!;

    // الصيغة القديمة للهاش من غير فئة — عشان مفاتيح العمليات القديمة تفضل صالحة
    const requestHash = this.crypto.sha256(product
      ? `${service.id}|${input.billingAccount}|${amount}|${product.code}`
      : `${service.id}|${input.billingAccount}|${amount}`);
    const existing = await this.findByIdempotency(agent.id, idempotencyKey);
    if (existing) {
      if (!existing.request_hash.equals(requestHash)) {
        throw Errors.conflict('IDEMPOTENCY_MISMATCH', 'نفس مفتاح العملية اتستخدم لطلب مختلف');
      }
      return this.view(existing.id);
    }

    // استعلام مطلوب؟ نتأكد من التوكن ونلزم نفس المزود والمبلغ
    let forcedProviderId: number | null = null;
    let inquiryRef: string | null = null;
    if (service.requires_inquiry) {
      const inq = this.verifyInquiryToken(input.inquiryToken, agent.id, service.id, input.billingAccount);
      if (inq.amt !== amount) throw Errors.badRequest('AMOUNT_MISMATCH', 'المبلغ لازم يساوي المبلغ المستحق');
      forcedProviderId = inq.pid;
      inquiryRef = inq.ref;
    } else if (!product && (amount < Number(service.min_amount) || amount > Number(service.max_amount))) {
      throw Errors.badRequest('AMOUNT_OUT_OF_RANGE', 'المبلغ خارج الحدود المسموحة', {
        min: Number(service.min_amount), max: Number(service.max_amount),
      });
    }

    // الرسوم على العميل (ضرايب ورسوم خدمة) بتتحسب من بنود الخدمة وقت العملية وبتتحفظ معاها
    const fees = computeFees(amount, (await loadFeeLines(this.database.db, [service.id])).get(service.id) ?? []);
    const fee = fees.total;
    const candidates = await this.providers.route(service.id, amount);
    const route = forcedProviderId ? candidates.find((c) => c.providerId === forcedProviderId) : candidates[0];
    if (!route) throw new AppError(503, 'SERVICE_UNAVAILABLE', 'الخدمة غير متاحة حاليًا، حاول بعد شوية');

    // العمولة الخاصة بالوكيل (لو متسجلة) بتغلب عمولة شريحته
    const tierCommission = access.custom ?? await this.database.db
      .selectFrom('tier_commissions as tc')
      .innerJoin('agents as a', 'a.tier_id', 'tc.tier_id')
      .select(['tc.agent_bp', 'tc.agent_fixed'])
      .where('a.id', '=', agent.id)
      .where('tc.service_id', '=', service.id)
      .executeTakeFirst()
      .then((t) => t && { bp: t.agent_bp, fixed: Number(t.agent_fixed) });
    const providerCommission = commissionOf(amount, route.commissionBp, route.commissionFixed);
    const agentCommission = tierCommission ? commissionOf(amount, tierCommission.bp, tierCommission.fixed) : 0;
    if (agentCommission > providerCommission || providerCommission >= amount) {
      // خطأ إعدادات: الشركة هتخسر في كل عملية — نوقف بدل ما نخسر
      this.log.error({ serviceId: service.id, providerId: route.providerId }, 'Agent commission exceeds provider commission');
      throw new AppError(503, 'SERVICE_MISCONFIGURED', 'الخدمة غير متاحة حاليًا');
    }

    // كود الفئة عند المزود (لو مسجّل مختلف عن كودنا)
    let providerProductCode: string | undefined;
    if (product) {
      const pp = await this.database.db.selectFrom('provider_products').select('provider_product_code')
        .where('provider_id', '=', route.providerId).where('product_id', '=', product.id).executeTakeFirst();
      providerProductCode = pp?.provider_product_code ?? product.code;
    }

    const accountHash = this.crypto.blindIndex(input.billingAccount, 'billing_account');
    const riskInput: RiskInput = {
      agentId: agent.id, serviceId: service.id, accountHash, accountMasked: mask(input.billingAccount), amount,
    };

    // ---------- الخطوة 1: فحص المخاطر + حجز المبلغ من محفظة الوكيل (transaction واحدة)
    let txId: number;
    const publicRef = newPublicRef();
    try {
      txId = await this.database.tx(async (trx) => {
        const a = await trx
          .selectFrom('agents').select(['status', 'per_txn_limit', 'daily_limit'])
          .where('id', '=', agent.id).forUpdate().executeTakeFirstOrThrow();
        if (a.status !== 'ACTIVE') throw Errors.forbidden();
        const total = amount + fee;
        if (total > Number(a.per_txn_limit)) {
          throw Errors.badRequest('LIMIT_PER_TXN', 'المبلغ أكبر من الحد المسموح للعملية الواحدة');
        }
        const today = await trx
          .selectFrom('transactions')
          .select((eb) => eb.fn.coalesce(eb.fn.sum<number>(sql`amount + customer_fee`), sql<number>`0`).as('total'))
          .where('agent_id', '=', agent.id)
          .where('created_at', '>=', cairoDayStartUtc())
          .where('status', 'in', COUNTED)
          .executeTakeFirstOrThrow();
        if (Number(today.total) + total > Number(a.daily_limit)) {
          throw Errors.badRequest('LIMIT_DAILY', 'تم تجاوز الحد اليومي');
        }

        // صف الوكيل مقفول هنا، فعدّادات القواعد دقيقة حتى لو جاله طلبين في نفس اللحظة
        const verdict = await this.risk.evaluate(trx, riskInput);
        if (verdict.block) throw new RiskBlockedError(verdict.block);

        const ins = await trx
          .insertInto('transactions')
          .values({
            public_ref: publicRef,
            agent_id: agent.id,
            device_id: agent.deviceId,
            service_id: service.id,
            product_id: product?.id ?? null,
            provider_id: route.providerId,
            idempotency_key: idempotencyKey.toLowerCase(),
            request_hash: requestHash,
            billing_account_enc: this.crypto.encrypt(input.billingAccount, 'billing_account'),
            billing_account_hash: accountHash,
            billing_account_masked: mask(input.billingAccount),
            amount,
            customer_fee: fee,
            fee_tax: fees.tax,
            fee_breakdown: fees.lines.length ? JSON.stringify(fees.lines) : null,
            provider_commission: providerCommission,
            agent_commission: agentCommission,
            status: 'HELD',
            inquiry_ref: inquiryRef,
          })
          .executeTakeFirstOrThrow();
        const id = Number(ins.insertId);

        await this.ledger.post(trx, {
          type: 'PAYMENT_HOLD', referenceType: 'transaction', referenceId: id,
          description: `حجز ${publicRef}`, actorType: 'AGENT', actorId: agent.id,
          lines: [
            { accountId: await this.ledger.accountId(trx, agentWalletCode(agent.id)), direction: 'D', amount: total },
            { accountId: await this.ledger.accountId(trx, SYS.HOLD), direction: 'C', amount: total },
          ],
        });
        await this.event(trx, id, null, 'HELD', 'AGENT', agent.id);
        if (verdict.flags.length) await this.risk.recordFlags(trx, riskInput, id, verdict.flags);
        return id;
      });
    } catch (e) {
      if (e instanceof RiskBlockedError) {
        await this.risk.recordBlock(riskInput, e.hit);
        throw e;
      }
      if (isDuplicateKey(e)) {
        // طلبين بنفس المفتاح في نفس اللحظة: نرجع اللي اتسجل
        const dup = await this.findByIdempotency(agent.id, idempotencyKey);
        if (dup) return this.view(dup.id);
      }
      throw e;
    }

    // ---------- الخطوة 2: إرسال للمزود (برا الـ transaction — ما نمسكش أقفال أثناء نداء شبكة)
    await this.transition(txId, 'HELD', 'SENT');
    let result: PayResult;
    const sentAt = Date.now();
    try {
      result = await withTimeout(route.ctx.timeoutMs, () =>
        route.adapter.pay(route.ctx, {
          publicRef, providerServiceCode: route.providerServiceCode, billingAccount: input.billingAccount,
          amount, inquiryRef, productCode: providerProductCode, kind: service.kind,
        }),
      );
    } catch {
      result = { outcome: 'UNKNOWN', message: 'timeout' };
    }
    // رد المزود الأولاني وزمنه — أساس حساب صحة المزود وقاطع الدائرة
    await this.database.db.updateTable('transactions')
      .set({ send_outcome: result.outcome, provider_latency_ms: Math.min(Date.now() - sentAt, 4_000_000_000) })
      .where('id', '=', txId).execute();

    // ---------- الخطوة 3: إنهاء العملية حسب الرد
    if (result.outcome === 'SUCCESS') {
      await this.finalize(txId, 'SUCCESS', result, 'SYSTEM', null);
    } else if (result.outcome === 'FAILED') {
      await this.finalize(txId, 'FAILED', result, 'SYSTEM', null);
    } else {
      // مش عارفين النتيجة: ممنوع نرجع الفلوس أو نخصمها لحد ما نتأكد من المزود
      await this.database.tx(async (trx) => {
        await trx.updateTable('transactions')
          .set({ status: 'UNKNOWN', provider_message: result.message?.slice(0, 255) ?? null, next_check_at: new Date(Date.now() + 20_000) })
          .where('id', '=', txId).where('status', '=', 'SENT').execute();
        await this.event(trx, txId, 'SENT', 'UNKNOWN', 'SYSTEM', null, result.message);
      });
    }
    return this.view(txId);
  }

  /**
   * إنهاء العملية (نجاح/فشل) — آمنة لو اتنادت أكتر من مرة (idempotent):
   *  نجاح:  HOLD → (رصيد المزود + إيراد العمولة) ثم عمولة الوكيل لمحفظته
   *  فشل:   HOLD → محفظة الوكيل (رجوع المبلغ كامل)
   */
  async finalize(
    txId: number, outcome: 'SUCCESS' | 'FAILED',
    info: { providerRef?: string; code?: string; message?: string; receiptData?: Record<string, string> },
    actorType: ActorType, actorId: number | null, note?: string,
  ): Promise<boolean> {
    return this.database.tx(async (trx) => {
      const tx = await trx.selectFrom('transactions').selectAll().where('id', '=', txId).forUpdate().executeTakeFirstOrThrow();
      if (FINAL.includes(tx.status)) return false;

      const total = Number(tx.amount) + Number(tx.customer_fee);
      const hold = await this.ledger.accountId(trx, SYS.HOLD);
      const wallet = await this.ledger.accountId(trx, agentWalletCode(tx.agent_id));

      if (outcome === 'SUCCESS') {
        const pc = Number(tx.provider_commission);
        const ac = Number(tx.agent_commission);
        await this.ledger.post(trx, {
          type: 'PAYMENT_SETTLE', referenceType: 'transaction', referenceId: tx.id,
          description: `تسوية ${tx.public_ref}`, actorType, actorId,
          lines: [
            { accountId: hold, direction: 'D', amount: total },
            { accountId: await this.ledger.accountId(trx, providerFloatCode(tx.provider_id)), direction: 'C', amount: Number(tx.amount) - pc },
            { accountId: await this.ledger.accountId(trx, SYS.COMMISSION_INCOME), direction: 'C', amount: pc + Number(tx.customer_fee) - Number(tx.fee_tax) },
            // الضريبة المحصّلة من العميل مش إيراد: مستحقة التوريد
            ...(Number(tx.fee_tax) > 0
              ? [{ accountId: await this.ledger.accountId(trx, SYS.TAX_PAYABLE), direction: 'C' as const, amount: Number(tx.fee_tax) }]
              : []),
          ],
        });
        if (ac > 0) {
          await this.ledger.post(trx, {
            type: 'AGENT_COMMISSION', referenceType: 'transaction', referenceId: tx.id,
            description: `عمولة ${tx.public_ref}`, actorType, actorId,
            lines: [
              { accountId: await this.ledger.accountId(trx, SYS.AGENT_COMMISSION_EXPENSE), direction: 'D', amount: ac },
              { accountId: wallet, direction: 'C', amount: ac },
            ],
          });
        }
      } else {
        await this.ledger.post(trx, {
          type: 'PAYMENT_RELEASE', referenceType: 'transaction', referenceId: tx.id,
          description: `استرجاع ${tx.public_ref}`, actorType, actorId,
          lines: [
            { accountId: hold, direction: 'D', amount: total },
            { accountId: wallet, direction: 'C', amount: total },
          ],
        });
      }

      await trx.updateTable('transactions')
        .set({
          status: outcome,
          provider_ref: info.providerRef ?? tx.provider_ref,
          provider_code: info.code?.slice(0, 40) ?? tx.provider_code,
          provider_message: info.message?.slice(0, 255) ?? tx.provider_message,
          ...(outcome === 'SUCCESS' && info.receiptData && Object.keys(info.receiptData).length
            ? { receipt_enc: this.crypto.encrypt(JSON.stringify(info.receiptData).slice(0, 1500), 'transactions.receipt') }
            : {}),
          next_check_at: null,
          completed_at: new Date(),
        })
        .where('id', '=', tx.id)
        .execute();
      await this.event(trx, tx.id, tx.status, outcome, actorType, actorId, note ?? info.message);
      return true;
    });
  }

  // ================================================================ status checker
  /**
   * كل 15 ثانية: نراجع العمليات المعلقة مع المزود.
   * بيستخدم FOR UPDATE SKIP LOCKED + "lease" عشان لو في أكتر من سيرفر، كل عملية تتراجع مرة واحدة.
   */
  @Interval(15_000)
  async checkPending(): Promise<void> {
    if (this.checking || env().NODE_ENV === 'test') return;
    this.checking = true;
    try {
      await this.runStatusChecks();
    } catch (e) {
      this.log.error({ err: e }, 'status check failed');
    } finally {
      this.checking = false;
    }
  }

  async runStatusChecks(limit = 50): Promise<number> {
    const now = new Date();
    const staleBefore = new Date(Date.now() - 120_000);

    // عمليات اتقطعت في النص (السيرفر وقع): SENT قديمة = UNKNOWN، HELD قديمة = ما اتبعتتش → رجوع
    const stuckHeld = await this.database.db.selectFrom('transactions').select('id')
      .where('status', '=', 'HELD').where('updated_at', '<', staleBefore).limit(limit).execute();
    for (const t of stuckHeld) {
      await this.finalize(t.id, 'FAILED', { message: 'not sent (recovered)' }, 'SYSTEM', null);
    }
    await this.database.db.updateTable('transactions')
      .set({ status: 'UNKNOWN', next_check_at: now })
      .where('status', '=', 'SENT').where('updated_at', '<', staleBefore).execute();

    const claimed = await this.database.tx(async (trx) => {
      const rows = await trx.selectFrom('transactions')
        .select(['id'])
        .where('status', '=', 'UNKNOWN')
        .where('next_check_at', '<=', now)
        .orderBy('next_check_at')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
      if (rows.length) {
        await trx.updateTable('transactions')
          .set({ next_check_at: new Date(Date.now() + 60_000) }) // lease
          .where('id', 'in', rows.map((r) => r.id)).execute();
      }
      return rows.map((r) => r.id);
    });

    for (const id of claimed) await this.checkOne(id);
    return claimed.length;
  }

  private async checkOne(id: number) {
    const tx = await this.database.db.selectFrom('transactions').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    if (tx.status !== 'UNKNOWN') return;
    const { adapter, ctx } = await this.providers.getProviderRuntime(tx.provider_id);
    const st = await withTimeout(ctx.timeoutMs, () => adapter.status(ctx, tx.public_ref, tx.provider_ref))
      .catch(() => ({ outcome: 'PENDING' as const, providerRef: undefined, code: undefined, message: 'status timeout' }));

    if (st.outcome === 'SUCCESS') return void (await this.finalize(id, 'SUCCESS', st, 'SYSTEM', null));
    if (st.outcome === 'FAILED') return void (await this.finalize(id, 'FAILED', st, 'SYSTEM', null));

    const age = (Date.now() - tx.created_at.getTime()) / 1000;
    if (st.outcome === 'NOT_FOUND' && age > env().NOT_FOUND_FAIL_AFTER_SEC) {
      // المزود مالقاش العملية بعد مدة كافية = ما وصلتلوش → رجوع المبلغ
      return void (await this.finalize(id, 'FAILED', { message: 'not found at provider' }, 'SYSTEM', null));
    }

    const checks = tx.status_checks + 1;
    if (checks >= env().STATUS_CHECK_MAX) {
      await this.database.tx(async (trx) => {
        await trx.updateTable('transactions')
          .set({ status: 'MANUAL_REVIEW', status_checks: checks, next_check_at: null })
          .where('id', '=', id).where('status', '=', 'UNKNOWN').execute();
        await this.event(trx, id, 'UNKNOWN', 'MANUAL_REVIEW', 'SYSTEM', null, 'max status checks reached');
      });
      return;
    }
    // Backoff: 20ث، 40ث، 80ث ... بحد أقصى 10 دقايق
    const delay = Math.min(20_000 * 2 ** checks, 600_000);
    await this.database.db.updateTable('transactions')
      .set({ status_checks: checks, next_check_at: new Date(Date.now() + delay) })
      .where('id', '=', id).execute();
  }

  @Interval(3_600_000)
  async cleanup() {
    await this.database.db.deleteFrom('request_nonces').where('expires_at', '<', new Date()).execute();
    await this.database.db.deleteFrom('otp_challenges').where('expires_at', '<', new Date(Date.now() - 86_400_000)).execute();
  }

  // ================================================================ admin
  async resolveManually(adminId: number, txId: number, outcome: 'SUCCESS' | 'FAILED', providerRef: string | undefined, note: string, meta: RequestMeta) {
    const tx = await this.database.db.selectFrom('transactions').select(['status']).where('id', '=', txId).executeTakeFirst();
    if (!tx) throw Errors.notFound('TRANSACTION');
    if (!['UNKNOWN', 'MANUAL_REVIEW'].includes(tx.status)) {
      throw Errors.conflict('NOT_RESOLVABLE', 'العملية دي مش معلقة');
    }
    const changed = await this.finalize(txId, outcome, { providerRef, message: 'manual resolution' }, 'ADMIN', adminId, note);
    await this.audit.log({
      actorType: 'ADMIN', actorId: adminId, action: 'transaction.manual_resolve', targetType: 'transaction', targetId: txId, meta,
      data: { outcome, note, providerRef: providerRef ?? null },
    });
    return { changed };
  }

  // ================================================================ helpers
  /** الخدمة مقفولة على الوكيل ده؟ وهل ليه عمولة خاصة فيها؟ */
  private async agentAccess(agentId: number, serviceId: number) {
    const o = await this.database.db.selectFrom('agent_service_overrides').select(['is_blocked', 'agent_bp', 'agent_fixed'])
      .where('agent_id', '=', agentId).where('service_id', '=', serviceId).executeTakeFirst();
    if (o?.is_blocked) throw new AppError(403, 'SERVICE_BLOCKED', 'الخدمة دي مش متاحة لحسابك — كلّم الدعم');
    return { custom: o && o.agent_bp != null ? { bp: o.agent_bp, fixed: Number(o.agent_fixed) } : null };
  }

  private async loadService(code: string) {
    const s = await this.database.db.selectFrom('services').selectAll().where('code', '=', code).executeTakeFirst();
    if (!s || s.status !== 'ACTIVE') throw Errors.notFound('SERVICE');
    return s;
  }

  private validateAccount(service: { input_regex: string; input_label_ar: string }, account: string) {
    if (account.length > 40 || !new RegExp(service.input_regex).test(account)) {
      throw Errors.badRequest('INVALID_ACCOUNT', `${service.input_label_ar} غير صحيح`);
    }
  }

  private verifyInquiryToken(token: string | undefined, agentId: number, serviceId: number, account: string) {
    if (!token) throw Errors.badRequest('INQUIRY_REQUIRED', 'لازم تعمل استعلام عن الفاتورة الأول');
    try {
      const c = jwt.verify(token, env().JWT_AGENT_SECRET, { algorithms: ['HS256'], audience: 'inquiry', issuer: 'payhub' }) as {
        aid: number; sid: number; pid: number; ref: string | null; amt: number; bah: string;
      };
      const bah = this.crypto.blindIndex(account, 'billing_account').toString('base64');
      if (c.aid !== agentId || c.sid !== serviceId || c.bah !== bah) throw new Error('mismatch');
      return c;
    } catch {
      throw Errors.badRequest('INQUIRY_EXPIRED', 'الاستعلام انتهى، اعمل استعلام تاني');
    }
  }

  private findByIdempotency(agentId: number, key: string) {
    return this.database.db.selectFrom('transactions').select(['id', 'request_hash'])
      .where('agent_id', '=', agentId).where('idempotency_key', '=', key.toLowerCase()).executeTakeFirst();
  }

  private async transition(id: number, from: TxStatus, to: TxStatus) {
    await this.database.tx(async (trx) => {
      const r = await trx.updateTable('transactions').set({ status: to }).where('id', '=', id).where('status', '=', from).executeTakeFirst();
      if (Number(r.numUpdatedRows) !== 1) throw new Error(`Invalid transition ${from}→${to} for tx ${id}`);
      await this.event(trx, id, from, to, 'SYSTEM', null);
    });
  }

  private async event(trx: Trx, txId: number, from: string | null, to: string, actorType: ActorType, actorId: number | null, note?: string | null) {
    await trx.insertInto('transaction_events').values({
      transaction_id: txId, from_status: from, to_status: to, note: note?.slice(0, 255) ?? null, actor_type: actorType, actor_id: actorId,
    }).execute();
  }

  /** شكل العملية اللي بيرجع للتطبيق — بدون أي بيانات حساسة */
  async view(txId: number) {
    const t = await this.database.db
      .selectFrom('transactions as t')
      .innerJoin('services as s', 's.id', 't.service_id')
      .innerJoin('agents as a', 'a.id', 't.agent_id')
      .leftJoin('service_products as sp', 'sp.id', 't.product_id')
      .select([
        't.public_ref', 't.status', 't.amount', 't.customer_fee', 't.fee_breakdown', 't.agent_commission', 't.billing_account_masked',
        't.provider_ref', 't.created_at', 't.completed_at', 't.receipt_enc', 's.code as service_code', 's.name_ar as service_name',
        's.kind as service_kind', 'sp.code as product_code', 'sp.name_ar as product_name', 'a.shop_name', 'a.code as agent_code',
      ])
      .where('t.id', '=', txId)
      .executeTakeFirstOrThrow();
    // بيانات الإيصال (الرقم السري للكارت) بتظهر للوكيل صاحب العملية بس — عشان يطبعها للعميل
    return { ...toView(t), receipt: t.status === 'SUCCESS' ? this.readReceipt(t.receipt_enc) : null };
  }

  readReceipt(enc: Buffer | null): Record<string, string> | null {
    if (!enc) return null;
    try {
      return JSON.parse(this.crypto.decrypt(enc, 'transactions.receipt')) as Record<string, string>;
    } catch {
      this.log.error('receipt decrypt failed');
      return null;
    }
  }
}

export function toView(t: {
  public_ref: string; status: TxStatus; amount: number; customer_fee: number; agent_commission: number;
  billing_account_masked: string; provider_ref: string | null; created_at: Date; completed_at: Date | null;
  service_code: string; service_name: string; shop_name?: string; agent_code?: string;
  product_code?: string | null; product_name?: string | null; service_kind?: string; fee_breakdown?: unknown;
}) {
  const pending = ['HELD', 'SENT', 'UNKNOWN', 'MANUAL_REVIEW'].includes(t.status);
  return {
    ref: t.public_ref,
    status: pending ? 'PENDING' : t.status,
    rawStatus: t.status,
    service: { code: t.service_code, name: t.service_name, ...(t.service_kind ? { kind: t.service_kind } : {}) },
    product: t.product_code ? { code: t.product_code, name: t.product_name } : null,
    account: t.billing_account_masked,
    amount: Number(t.amount),
    fee: Number(t.customer_fee),
    feeLines: feeLinesOf(t.fee_breakdown),
    total: Number(t.amount) + Number(t.customer_fee),
    commission: Number(t.agent_commission),
    providerRef: t.provider_ref,
    createdAt: t.created_at,
    completedAt: t.completed_at,
    shop: t.shop_name ? { name: t.shop_name, code: t.agent_code } : undefined,
  };
}

/** بنود الرسوم المحفوظة مع العملية (MySQL بيرجّع JSON متفكوك، وMariaDB بيرجّعه نص) */
function feeLinesOf(raw: unknown): { name: string; kind: string; amount: number }[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v.map((l: { name: string; kind: string; amount: number }) => ({ name: String(l.name), kind: String(l.kind), amount: Number(l.amount) })) : [];
  } catch {
    return [];
  }
}

export type TxRow = Transaction;
