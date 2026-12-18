import { Body, Controller, Get, Headers, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AgentAuth, CurrentAgent, Signed, type AgentPrincipal } from '../common/auth/guards';
import { Database } from '../common/db/database';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { agentStatement } from './admin-api.controllers';
import { CatalogService } from './catalog/catalog.service';
import { agentWalletCode, LedgerService } from './ledger/ledger.service';
import { COUNTED, PaymentsService, toView } from './payments/payments.service';
import { sql } from 'kysely';
import { cairoDayStartUtc } from '../common/time';
import { TopupsService } from './topups/topups.service';
import { DisputesService } from './disputes/disputes.service';
import { DisputeReason } from './ops-api.controllers';
import { AnnouncementsService } from './agents/announcements.service';
import { FavoritesService } from './agents/favorites.service';

const InquiryBody = z.object({ serviceCode: z.string().max(50), billingAccount: z.string().min(3).max(40) }).strict();
const PayBody = z.object({
  serviceCode: z.string().max(50),
  billingAccount: z.string().min(3).max(40),
  // مطلوب للمبلغ المفتوح والفواتير — في الكروت والباقات السعر بييجي من الفئة
  amount: z.number().int().positive().max(100_000_000).optional(),
  productCode: z.string().max(50).optional(),
  // الرقم السري اتلغى — الإصدارات القديمة من التطبيق لسه بتبعته، فبيتقبل ويتجاهل
  pin: z.string().max(10).optional(),
  inquiryToken: z.string().max(2048).optional(),
}).strict();
const AgentDispute = z.object({ ref: z.string().trim().regex(/^TX[A-Za-z0-9]{14}$/), reason: DisputeReason, description: z.string().trim().min(5).max(500) }).strict();
const FavoriteBody = z.object({
  serviceCode: z.string().max(50),
  account: z.string().trim().min(3).max(40),
  label: z.string().trim().max(40).optional(),
}).strict();
const FavoriteLabel = z.object({ label: z.string().trim().max(40).nullable() }).strict();
const RecentQuery = z.object({ service: z.string().max(50) }).strict();
const TopupRequest = z.object({
  amount: z.number().int().positive().max(100_000_000),
  method: z.enum(['BANK_TRANSFER', 'INSTAPAY', 'CASH_DEPOSIT']),
  externalRef: z.string().trim().min(3).max(80),
  notes: z.string().max(255).optional(),
  // صورة إيصال الإيداع/التحويل (base64 لحد 3 ميجا) — إجبارية من التطبيق (الخدمة بتتأكد)
  receipt: z.object({ contentBase64: z.string().min(100).max(4_200_000), fileName: z.string().max(160).optional() }).strict().optional(),
}).strict();

@Controller('agent/v1')
@AgentAuth()
export class AgentApiController {
  constructor(
    private readonly database: Database,
    private readonly ledger: LedgerService,
    private readonly catalog: CatalogService,
    private readonly payments: PaymentsService,
    private readonly topups: TopupsService,
    private readonly disputes: DisputesService,
    private readonly announcements: AnnouncementsService,
    private readonly favorites: FavoritesService,
  ) {}

  @Get('me')
  async me(@CurrentAgent() agent: AgentPrincipal) {
    const a = await this.database.db.selectFrom('agents as a').innerJoin('commission_tiers as t', 't.id', 'a.tier_id')
      .select(['a.code', 'a.shop_name', 'a.phone_last4', 'a.governorate', 'a.city', 'a.daily_limit', 'a.per_txn_limit', 't.name_ar as tier'])
      .where('a.id', '=', agent.id).executeTakeFirstOrThrow();
    const w = await this.database.db.selectFrom('ledger_accounts').select(['balance', 'overdraft_limit'])
      .where('code', '=', agentWalletCode(agent.id)).executeTakeFirstOrThrow();
    const balance = Number(w.balance);
    const creditLimit = Number(w.overdraft_limit);
    return {
      ...a,
      daily_limit: Number(a.daily_limit),
      per_txn_limit: Number(a.per_txn_limit),
      balance,
      // الآجل: المتاح للبيع = الرصيد + حد الآجل (الرصيد ممكن يبقى بالسالب لحد الحد ده)
      credit_limit: creditLimit,
      available: balance + creditLimit,
    };
  }

  @Get('announcements')
  announcementsList(@CurrentAgent() agent: AgentPrincipal) {
    return this.announcements.forAgent(agent.id);
  }

  // ---------- المفضلة وآخر الأرقام
  @Get('favorites')
  favoritesList(@CurrentAgent() agent: AgentPrincipal) {
    return this.favorites.list(agent.id);
  }

  @Post('favorites') @Throttle({ default: { limit: 30, ttl: 60_000 } })
  favoriteAdd(@Body(new ZodPipe(FavoriteBody)) b: z.infer<typeof FavoriteBody>, @CurrentAgent() agent: AgentPrincipal) {
    return this.favorites.add(agent.id, b);
  }

  @Post('favorites/:id/rename') @HttpCode(204)
  async favoriteRename(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(FavoriteLabel)) b: z.infer<typeof FavoriteLabel>, @CurrentAgent() agent: AgentPrincipal) {
    await this.favorites.rename(agent.id, id, b.label);
  }

  @Post('favorites/:id/delete') @HttpCode(204)
  async favoriteDelete(@Param('id', ParseIntPipe) id: number, @CurrentAgent() agent: AgentPrincipal) {
    await this.favorites.remove(agent.id, id);
  }

  @Get('recent-accounts')
  recentAccounts(@Query(new ZodPipe(RecentQuery)) q: z.infer<typeof RecentQuery>, @CurrentAgent() agent: AgentPrincipal) {
    return this.favorites.recent(agent.id, q.service);
  }

  @Post('announcements/:id/read') @HttpCode(204)
  async announcementRead(@Param('id', ParseIntPipe) id: number, @CurrentAgent() agent: AgentPrincipal) {
    await this.announcements.markRead(agent.id, id);
  }

  /**
   * ملخص الشاشة الرئيسية: مبيعات وعمولة النهارده، الحد اليومي المتبقي،
   * عمولة الشهر، آخر 7 أيام، والخدمات الأكتر استخدامًا (اختصارات سريعة)
   */
  @Get('summary')
  async summary(@CurrentAgent() agent: AgentPrincipal) {
    const db = this.database.db;
    const dayStart = cairoDayStartUtc();
    const weekStart = new Date(dayStart.getTime() - 6 * 86_400_000);
    const cairo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' });
    const monthStart = cairoDayStartUtc(new Date(`${cairo.format(new Date()).slice(0, 8)}01T12:00:00Z`));
    const ok = sql<number>`t.status = 'SUCCESS'`;
    const counted = sql<number>`t.status IN (${sql.join(COUNTED.map((s) => sql.lit(s)))})`;

    const [limits, today, month, hours, top] = await Promise.all([
      db.selectFrom('agents').select(['daily_limit', 'per_txn_limit']).where('id', '=', agent.id).executeTakeFirstOrThrow(),
      db.selectFrom('transactions as t').where('t.agent_id', '=', agent.id).where('t.created_at', '>=', dayStart).select([
        sql<number>`COUNT(*)`.as('count'),
        sql<number>`COALESCE(SUM(${ok}),0)`.as('success'),
        sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.amount END),0)`.as('amount'),
        sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.agent_commission END),0)`.as('commission'),
        sql<number>`COALESCE(SUM(CASE WHEN ${counted} THEN t.amount + t.customer_fee END),0)`.as('used'),
      ]).executeTakeFirstOrThrow(),
      db.selectFrom('transactions as t').where('t.agent_id', '=', agent.id).where('t.created_at', '>=', monthStart).where('t.status', '=', 'SUCCESS').select([
        sql<number>`COUNT(*)`.as('count'), sql<number>`COALESCE(SUM(t.amount),0)`.as('amount'), sql<number>`COALESCE(SUM(t.agent_commission),0)`.as('commission'),
      ]).executeTakeFirstOrThrow(),
      // بالساعة UTC وبعدين يوم القاهرة في الكود
      db.selectFrom('transactions as t').where('t.agent_id', '=', agent.id).where('t.created_at', '>=', weekStart).where('t.status', '=', 'SUCCESS')
        .select([sql<string>`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`.as('h'), sql<number>`COUNT(*)`.as('count'), sql<number>`SUM(t.amount)`.as('amount'), sql<number>`SUM(t.agent_commission)`.as('commission')])
        .groupBy(sql`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`).execute(),
      db.selectFrom('transactions as t').innerJoin('services as s', 's.id', 't.service_id')
        .where('t.agent_id', '=', agent.id).where('t.created_at', '>=', new Date(Date.now() - 30 * 86_400_000)).where('s.status', '=', 'ACTIVE')
        .select(['s.code', sql<number>`COUNT(*)`.as('n')]).groupBy('s.code').orderBy(sql`COUNT(*)`, 'desc').limit(4).execute(),
    ]);

    const week = new Map<string, { day: string; count: number; amount: number; commission: number }>();
    for (let i = 6; i >= 0; i--) {
      const d = cairo.format(new Date(Date.now() - i * 86_400_000));
      week.set(d, { day: d, count: 0, amount: 0, commission: 0 });
    }
    for (const h of hours) {
      const w = week.get(cairo.format(new Date(h.h)));
      if (w) { w.count += Number(h.count); w.amount += Number(h.amount); w.commission += Number(h.commission); }
    }
    const used = Number(today.used);
    return {
      today: { count: Number(today.count), success: Number(today.success), amount: Number(today.amount), commission: Number(today.commission) },
      limits: { daily: Number(limits.daily_limit), perTxn: Number(limits.per_txn_limit), usedToday: used, remainingToday: Math.max(0, Number(limits.daily_limit) - used) },
      month: { count: Number(month.count), amount: Number(month.amount), commission: Number(month.commission) },
      week: [...week.values()],
      topServices: top.map((t) => t.code),
    };
  }

  @Get('catalog')
  catalogList(@CurrentAgent() agent: AgentPrincipal) {
    return this.catalog.forAgent(agent.id);
  }

  @Post('inquiry')
  @HttpCode(200)
  @Signed()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  inquiry(@Body(new ZodPipe(InquiryBody)) b: z.infer<typeof InquiryBody>, @CurrentAgent() agent: AgentPrincipal) {
    return this.payments.inquire(agent, b.serviceCode, b.billingAccount);
  }

  @Post('payments')
  @HttpCode(200)
  @Signed()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  pay(
    @Body(new ZodPipe(PayBody)) b: z.infer<typeof PayBody>,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentAgent() agent: AgentPrincipal,
    @Meta() meta: RequestMeta,
  ) {
    return this.payments.pay(agent, key ?? '', b, meta);
  }

  @Get('payments')
  async history(@CurrentAgent() agent: AgentPrincipal, @Query('before') before?: string, @Query('status') status?: string) {
    let q = this.database.db.selectFrom('transactions as t').innerJoin('services as s', 's.id', 't.service_id')
      .select([
        't.id', 't.public_ref', 't.status', 't.amount', 't.customer_fee', 't.agent_commission', 't.billing_account_masked',
        't.provider_ref', 't.created_at', 't.completed_at', 's.code as service_code', 's.name_ar as service_name',
      ])
      .where('t.agent_id', '=', agent.id);
    if (before && /^[0-9]+$/.test(before)) q = q.where('t.id', '<', Number(before));
    if (status === 'SUCCESS' || status === 'FAILED') q = q.where('t.status', 'in', status === 'FAILED' ? ['FAILED', 'REVERSED'] : ['SUCCESS']);
    if (status === 'PENDING') q = q.where('t.status', 'in', ['HELD', 'SENT', 'UNKNOWN', 'MANUAL_REVIEW']);
    const rows = await q.orderBy('t.id', 'desc').limit(30).execute();
    return { items: rows.map(toView), nextBefore: rows.length === 30 ? rows[rows.length - 1]!.id : null };
  }

  @Get('payments/:ref')
  async one(@Param('ref') ref: string, @CurrentAgent() agent: AgentPrincipal) {
    if (!/^TX[A-Z0-9]{14}$/.test(ref)) throw Errors.notFound('TRANSACTION');
    // التاجر يشوف عملياته هو بس
    const t = await this.database.db.selectFrom('transactions').select(['id']).where('public_ref', '=', ref).where('agent_id', '=', agent.id).executeTakeFirst();
    if (!t) throw Errors.notFound('TRANSACTION');
    return this.payments.view(t.id);
  }

  @Get('wallet/statement')
  statement(@CurrentAgent() agent: AgentPrincipal, @Query('before') before?: string) {
    return agentStatement(this.database, agent.id, before && /^[0-9]+$/.test(before) ? Number(before) : undefined);
  }

  /** شكوى على عملية ناجحة (العميل ما استلمش، رقم غلط...) */
  @Post('disputes')
  @Signed()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  openDispute(@Body(new ZodPipe(AgentDispute)) b: z.infer<typeof AgentDispute>, @CurrentAgent() agent: AgentPrincipal, @Meta() meta: RequestMeta) {
    return this.disputes.open({ type: 'AGENT', id: agent.id }, b, meta);
  }

  @Get('disputes')
  disputeList(@CurrentAgent() agent: AgentPrincipal) {
    return this.disputes.forAgent(agent.id);
  }

  @Post('topup-requests')
  @Signed()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  topup(@Body(new ZodPipe(TopupRequest)) b: z.infer<typeof TopupRequest>, @CurrentAgent() agent: AgentPrincipal, @Meta() meta: RequestMeta) {
    return this.topups.request('AGENT', agent.id, { ...b, agentId: agent.id }, meta);
  }

  @Get('topup-requests')
  async topupList(@CurrentAgent() agent: AgentPrincipal) {
    const r = await this.topups.list({ agentId: agent.id, page: 1, pageSize: 30 });
    // من غير أسماء الموظفين أو بيانات داخلية
    return {
      items: r.items.map((i) => ({
        id: i.id, amount: i.amount, method: i.method, externalRef: i.external_ref, status: i.status,
        note: i.decision_note, createdAt: i.created_at, decidedAt: i.decided_at, hasReceipt: i.has_receipt,
      })),
    };
  }
}
