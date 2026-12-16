import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AgentAuth, CurrentAgent, Signed, type AgentPrincipal } from '../common/auth/guards';
import { Database } from '../common/db/database';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { agentStatement } from './admin-api.controllers';
import { CatalogService } from './catalog/catalog.service';
import { agentWalletCode, LedgerService } from './ledger/ledger.service';
import { PaymentsService, toView } from './payments/payments.service';
import { TopupsService } from './topups/topups.service';

const InquiryBody = z.object({ serviceCode: z.string().max(50), billingAccount: z.string().min(3).max(40) }).strict();
const PayBody = z.object({
  serviceCode: z.string().max(50),
  billingAccount: z.string().min(3).max(40),
  amount: z.number().int().positive().max(100_000_000),
  pin: z.string().regex(/^[0-9]{6}$/),
  inquiryToken: z.string().max(2048).optional(),
}).strict();
const TopupRequest = z.object({
  amount: z.number().int().positive().max(100_000_000),
  method: z.enum(['BANK_TRANSFER', 'INSTAPAY', 'CASH_DEPOSIT']),
  externalRef: z.string().trim().min(3).max(80),
  notes: z.string().max(255).optional(),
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
  ) {}

  @Get('me')
  async me(@CurrentAgent() agent: AgentPrincipal) {
    const a = await this.database.db.selectFrom('agents as a').innerJoin('commission_tiers as t', 't.id', 'a.tier_id')
      .select(['a.code', 'a.shop_name', 'a.phone_last4', 'a.governorate', 'a.city', 'a.daily_limit', 'a.per_txn_limit', 't.name_ar as tier'])
      .where('a.id', '=', agent.id).executeTakeFirstOrThrow();
    return {
      ...a,
      daily_limit: Number(a.daily_limit),
      per_txn_limit: Number(a.per_txn_limit),
      balance: await this.ledger.balance(this.database.db, agentWalletCode(agent.id)),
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
  async history(@CurrentAgent() agent: AgentPrincipal, @Query('before') before?: string) {
    let q = this.database.db.selectFrom('transactions as t').innerJoin('services as s', 's.id', 't.service_id')
      .select([
        't.id', 't.public_ref', 't.status', 't.amount', 't.customer_fee', 't.agent_commission', 't.billing_account_masked',
        't.provider_ref', 't.created_at', 't.completed_at', 's.code as service_code', 's.name_ar as service_name',
      ])
      .where('t.agent_id', '=', agent.id);
    if (before && /^[0-9]+$/.test(before)) q = q.where('t.id', '<', Number(before));
    const rows = await q.orderBy('t.id', 'desc').limit(30).execute();
    return { items: rows.map(toView), nextBefore: rows.length === 30 ? rows[rows.length - 1]!.id : null };
  }

  @Get('payments/:ref')
  async one(@Param('ref') ref: string, @CurrentAgent() agent: AgentPrincipal) {
    if (!/^TX[A-Z0-9]{14}$/.test(ref)) throw Errors.notFound('TRANSACTION');
    // الوكيل يشوف عملياته هو بس
    const t = await this.database.db.selectFrom('transactions').select(['id']).where('public_ref', '=', ref).where('agent_id', '=', agent.id).executeTakeFirst();
    if (!t) throw Errors.notFound('TRANSACTION');
    return this.payments.view(t.id);
  }

  @Get('wallet/statement')
  statement(@CurrentAgent() agent: AgentPrincipal, @Query('before') before?: string) {
    return agentStatement(this.database, agent.id, before && /^[0-9]+$/.test(before) ? Number(before) : undefined);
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
        note: i.decision_note, createdAt: i.created_at, decidedAt: i.decided_at,
      })),
    };
  }
}
