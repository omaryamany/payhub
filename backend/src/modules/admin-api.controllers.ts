import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import { AuditService } from '../common/audit/audit.service';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../common/auth/guards';
import { CryptoService } from '../common/crypto/crypto.service';
import { Database } from '../common/db/database';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { AdminsService } from './admins/admins.service';
import { AgentsService } from './agents/agents.service';
import { CatalogService } from './catalog/catalog.service';
import { DashboardService } from './dashboard/dashboard.service';
import { LedgerService } from './ledger/ledger.service';
import { PaymentsService } from './payments/payments.service';
import { ProvidersService } from './providers/providers.service';
import { TopupsService } from './topups/topups.service';

// ---------------------------------------------------------------- schemas
const money = z.number().int().positive().max(100_000_000_00); // بالقرش
const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const reason = z.string().trim().min(5).max(255);

const AgentsQuery = z.object({ search: z.string().max(80).optional(), status: z.enum(['PENDING_KYC', 'ACTIVE', 'SUSPENDED', 'CLOSED']).optional(), ...page }).strict();
const CreateAgent = z.object({
  shopName: z.string().trim().min(2).max(150),
  ownerName: z.string().trim().min(5).max(150),
  nationalId: z.string().regex(/^[0-9]{14}$/),
  phone: z.string().regex(/^01[0125][0-9]{8}$/),
  governorate: z.string().trim().min(2).max(60),
  city: z.string().trim().min(2).max(80),
  address: z.string().trim().max(300).optional(),
  commercialRegister: z.string().trim().max(60).optional(),
  tierId: z.number().int().positive(),
  dailyLimit: money,
  perTxnLimit: money,
}).strict();
const UpdateAgent = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']).optional(),
  tierId: z.number().int().positive().optional(),
  dailyLimit: money.optional(),
  perTxnLimit: money.optional(),
  maxDevices: z.number().int().min(1).max(5).optional(),
}).strict();
const ReasonBody = z.object({ reason }).strict();

const TopupsQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(), agentId: z.coerce.number().int().optional(), ...page }).strict();
const CreateTopup = z.object({
  agentId: z.number().int().positive(), amount: money,
  method: z.enum(['BANK_TRANSFER', 'INSTAPAY', 'CASH_DEPOSIT', 'COLLECTOR']),
  externalRef: z.string().trim().min(3).max(80), notes: z.string().max(255).optional(),
  receipt: z.object({ contentBase64: z.string().min(100).max(4_200_000), fileName: z.string().max(160).optional() }).strict().optional(),
}).strict();
const DecisionBody = z.object({ note: z.string().max(255).optional() }).strict();

const FundingBody = z.object({ amount: money, externalRef: z.string().trim().min(3).max(80), notes: z.string().max(255).optional() }).strict();
const ProviderStatus = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }).strict();
const ProviderCreds = z.object({
  config: z.record(z.string().max(64), z.string().max(2048)),
  remove: z.array(z.string().max(64)).max(50).optional(),
}).strict();

const UpdateService = z.object({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(), minAmount: money.optional(), maxAmount: money.optional(),
}).strict();
const TierCommission = z.object({ tierId: z.number().int().positive(), agentBp: z.number().int().min(0).max(2000), agentFixed: z.number().int().min(0).max(100_000) }).strict();

const TxQuery = z.object({
  status: z.enum(['HELD', 'SENT', 'SUCCESS', 'FAILED', 'UNKNOWN', 'MANUAL_REVIEW', 'REVERSED']).optional(),
  agentId: z.coerce.number().int().optional(),
  ref: z.string().max(20).optional(),
  account: z.string().max(40).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  ...page,
}).strict();
const ResolveBody = z.object({ outcome: z.enum(['SUCCESS', 'FAILED']), providerRef: z.string().max(80).optional(), note: reason }).strict();

const AuditQuery = z.object({ action: z.string().max(60).optional(), actorType: z.enum(['SYSTEM', 'ADMIN', 'AGENT']).optional(), actorId: z.coerce.number().int().optional(), ...page }).strict();
const CreateAdmin = z.object({ email: z.string().email().max(190), fullName: z.string().trim().min(3).max(120), roleId: z.number().int().positive() }).strict();
const UpdateAdmin = z.object({ roleId: z.number().int().positive().optional(), status: z.enum(['ACTIVE', 'DISABLED']).optional() }).strict();

// ---------------------------------------------------------------- controllers
@Controller('admin/dashboard')
@AdminAuth()
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}
  @Get() @Perm('dashboard.view')
  summary() { return this.dashboard.summary(); }
}

@Controller('admin/agents')
@AdminAuth()
export class AdminAgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get() @Perm('agents.view')
  list(@Query(new ZodPipe(AgentsQuery)) q: z.infer<typeof AgentsQuery>) { return this.agents.list(q); }

  @Get('tiers') @Perm('agents.view')
  tiers() { return this.agents.tiers(); }

  @Get(':id') @Perm('agents.view')
  get(@Param('id', ParseIntPipe) id: number) { return this.agents.get(id); }

  @Post() @Perm('agents.create')
  create(@Body(new ZodPipe(CreateAgent)) b: z.infer<typeof CreateAgent>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.agents.create(a.id, b, m);
  }

  @Patch(':id') @Perm('agents.update')
  update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateAgent)) b: z.infer<typeof UpdateAgent>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.agents.update(a.id, id, b, m);
  }

  @Post(':id/kyc-approve') @HttpCode(200) @Perm('agents.kyc')
  approve(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.agents.approveKyc(a.id, id, m);
  }

  @Post(':id/reveal') @HttpCode(200) @Perm('agents.view_pii')
  reveal(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.agents.revealPii(a.id, id, b.reason, m);
  }

  @Post(':id/reset-credentials') @HttpCode(204) @Perm('agents.update')
  async reset(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.agents.resetCredentials(a.id, id, m);
  }

  @Post('devices/:deviceId/revoke') @HttpCode(204) @Perm('devices.manage')
  async revoke(@Param('deviceId', ParseIntPipe) id: number, @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.agents.revokeDevice(a.id, id, b.reason, m);
  }
}

@Controller('admin/topups')
@AdminAuth()
export class AdminTopupsController {
  constructor(private readonly topups: TopupsService) {}

  @Get() @Perm('topups.view')
  list(@Query(new ZodPipe(TopupsQuery)) q: z.infer<typeof TopupsQuery>) { return this.topups.list(q); }

  @Post() @Perm('topups.request')
  create(@Body(new ZodPipe(CreateTopup)) b: z.infer<typeof CreateTopup>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.topups.request('ADMIN', a.id, b, m);
  }

  /** إيصال الإيداع اللي التاجر رفقه — بيتفتح جوه اللوحة وبيتسجل مين شافه */
  @Get(':id/receipt') @Perm('topups.view')
  async receipt(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res() res: Response) {
    const r = await this.topups.readReceipt(id, { type: 'ADMIN', id: a.id, meta: m });
    const ext = r.mime === 'application/pdf' ? 'pdf' : r.mime.split('/')[1];
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Content-Length', String(r.bytes.length));
    res.setHeader('Content-Disposition', `inline; filename="receipt-${id}.${ext}"; filename*=UTF-8''${encodeURIComponent(r.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.end(r.bytes);
  }

  @Post(':id/approve') @HttpCode(200) @Perm('topups.approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecisionBody)) b: z.infer<typeof DecisionBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.topups.decide(a.id, id, true, b.note, m);
  }

  @Post(':id/reject') @HttpCode(200) @Perm('topups.approve')
  reject(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecisionBody)) b: z.infer<typeof DecisionBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.topups.decide(a.id, id, false, b.note, m);
  }
}

@Controller('admin/providers')
@AdminAuth()
export class AdminProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Get() @Perm('providers.view')
  list() { return this.providers.list(); }

  @Patch(':id/status') @Perm('providers.manage')
  async status(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ProviderStatus)) b: z.infer<typeof ProviderStatus>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.providers.setStatus(a.id, id, b.status, m);
    return { ok: true };
  }

  @Put(':id/credentials') @HttpCode(204) @Perm('providers.manage')
  async creds(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ProviderCreds)) b: z.infer<typeof ProviderCreds>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.providers.setCredentials(a.id, id, b, m);
  }

  @Get('fundings') @Perm('providers.view')
  fundings(@Query('status') status?: 'PENDING' | 'APPROVED' | 'REJECTED') {
    if (status && !['PENDING', 'APPROVED', 'REJECTED'].includes(status)) throw Errors.badRequest('INVALID_STATUS', 'حالة غير صحيحة');
    return this.providers.listFundings(status);
  }

  @Post(':id/fundings') @Perm('providers.fund_request')
  fund(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(FundingBody)) b: z.infer<typeof FundingBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.providers.requestFunding(a.id, id, b, m);
  }

  @Post('fundings/:id/approve') @HttpCode(200) @Perm('providers.fund_approve')
  approve(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.providers.decideFunding(a.id, id, true, m);
  }

  @Post('fundings/:id/reject') @HttpCode(200) @Perm('providers.fund_approve')
  reject(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.providers.decideFunding(a.id, id, false, m);
  }
}

@Controller('admin/services')
@AdminAuth()
export class AdminServicesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get() @Perm('services.view')
  list() { return this.catalog.adminList(); }

  @Patch(':id') @Perm('services.manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateService)) b: z.infer<typeof UpdateService>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.updateService(a.id, id, b, m);
    return { ok: true };
  }

  @Put(':id/tier-commission') @Perm('services.manage')
  async tier(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(TierCommission)) b: z.infer<typeof TierCommission>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.setTierCommission(a.id, id, b.tierId, b.agentBp, b.agentFixed, m);
    return { ok: true };
  }
}

@Controller('admin/transactions')
@AdminAuth()
export class AdminTransactionsController {
  constructor(private readonly database: Database, private readonly crypto: CryptoService, private readonly payments: PaymentsService) {}

  @Get() @Perm('transactions.view')
  async list(@Query(new ZodPipe(TxQuery)) q: z.infer<typeof TxQuery>) {
    let query = this.database.db.selectFrom('transactions as t')
      .innerJoin('agents as a', 'a.id', 't.agent_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .innerJoin('providers as p', 'p.id', 't.provider_id')
      .leftJoin('service_products as sp', 'sp.id', 't.product_id');
    if (q.status) query = query.where('t.status', '=', q.status);
    if (q.agentId) query = query.where('t.agent_id', '=', q.agentId);
    if (q.ref) query = query.where('t.public_ref', '=', q.ref.toUpperCase());
    if (q.account) query = query.where('t.billing_account_hash', '=', this.crypto.blindIndex(q.account, 'billing_account'));
    if (q.from) query = query.where('t.created_at', '>=', q.from);
    if (q.to) query = query.where('t.created_at', '<', q.to);
    const [items, total] = await Promise.all([
      query.select([
        't.id', 't.public_ref', 't.status', 't.amount', 't.customer_fee', 't.provider_commission', 't.agent_commission',
        't.billing_account_masked', 't.provider_ref', 't.created_at', 't.completed_at',
        'a.id as agent_id', 'a.code as agent_code', 'a.shop_name', 's.name_ar as service', 'p.name as provider', 'sp.name_ar as product',
      ]).orderBy('t.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return {
      items: items.map((i) => ({
        ...i, amount: Number(i.amount), customer_fee: Number(i.customer_fee),
        provider_commission: Number(i.provider_commission), agent_commission: Number(i.agent_commission),
      })),
      total: Number(total.c),
    };
  }

  @Get(':id') @Perm('transactions.view')
  async get(@Param('id', ParseIntPipe) id: number) {
    const t = await this.database.db.selectFrom('transactions as t')
      .innerJoin('agents as a', 'a.id', 't.agent_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .innerJoin('providers as p', 'p.id', 't.provider_id')
      .leftJoin('service_products as sp', 'sp.id', 't.product_id')
      .select([
        't.id', 't.public_ref', 't.status', 't.amount', 't.customer_fee', 't.provider_commission', 't.agent_commission',
        't.billing_account_masked', 't.provider_ref', 't.provider_code', 't.provider_message', 't.inquiry_ref', 't.status_checks',
        't.next_check_at', 't.created_at', 't.completed_at', 't.device_id', 't.receipt_enc',
        'a.id as agent_id', 'a.code as agent_code', 'a.shop_name', 's.name_ar as service', 's.kind as service_kind', 'p.name as provider',
        'sp.name_ar as product', 'sp.code as product_code',
      ]).where('t.id', '=', id).executeTakeFirst();
    if (!t) throw Errors.notFound('TRANSACTION');
    const { receipt_enc, ...tx } = t;
    // الموظف بيشوف بيانات الإيصال مخفية (آخر 4 أرقام بس) — الرقم السري الكامل للتاجر صاحب العملية بس
    const receipt = this.payments.readReceipt(receipt_enc);
    const receiptMasked = receipt
      ? Object.fromEntries(Object.entries(receipt).map(([k, v]) => [k, v.length > 4 ? `${'•'.repeat(Math.min(v.length - 4, 10))}${v.slice(-4)}` : v]))
      : null;
    const [disputes, riskEvents] = await Promise.all([
      this.database.db.selectFrom('disputes').select(['id', 'status', 'reason', 'created_at']).where('transaction_id', '=', id).orderBy('id', 'desc').execute(),
      this.database.db.selectFrom('risk_events').select(['id', 'rule_code', 'action', 'detail', 'reviewed_at']).where('transaction_id', '=', id).execute(),
    ]);
    const [events, entries] = await Promise.all([
      this.database.db.selectFrom('transaction_events').selectAll().where('transaction_id', '=', id).orderBy('id').execute(),
      this.database.db.selectFrom('journal_entries as e').innerJoin('journal_lines as l', 'l.entry_id', 'e.id')
        .innerJoin('ledger_accounts as la', 'la.id', 'l.account_id')
        .select(['e.id as entry_id', 'e.entry_type', 'e.created_at', 'la.code as account', 'la.name as account_name', 'l.direction', 'l.amount'])
        .where('e.reference_type', '=', 'transaction').where('e.reference_id', '=', id).orderBy('l.id').execute(),
    ]);
    return {
      ...tx, amount: Number(t.amount), customer_fee: Number(t.customer_fee), provider_commission: Number(t.provider_commission),
      agent_commission: Number(t.agent_commission), events, ledger: entries.map((e) => ({ ...e, amount: Number(e.amount) })),
      receipt: receiptMasked, disputes, riskEvents,
    };
  }

  @Post(':id/resolve') @HttpCode(200) @Perm('transactions.resolve')
  resolve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ResolveBody)) b: z.infer<typeof ResolveBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.payments.resolveManually(a.id, id, b.outcome, b.providerRef, b.note, m);
  }
}

@Controller('admin/ledger')
@AdminAuth()
export class AdminLedgerController {
  constructor(private readonly database: Database, private readonly ledger: LedgerService) {}

  @Get('accounts') @Perm('ledger.view')
  async accounts() {
    const rows = await this.database.db.selectFrom('ledger_accounts')
      .select(['id', 'code', 'name', 'type', 'normal_side', 'owner_type', 'balance', 'updated_at'])
      .where('owner_type', '!=', 'AGENT').orderBy('id').execute();
    const agentsTotal = await this.database.db.selectFrom('ledger_accounts')
      .select((eb) => [eb.fn.coalesce(eb.fn.sum<number>('balance'), sql<number>`0`).as('total'), eb.fn.countAll<number>().as('count')])
      .where('owner_type', '=', 'AGENT').executeTakeFirstOrThrow();
    return {
      accounts: rows.map((r) => ({ ...r, balance: Number(r.balance) })),
      agentWallets: { total: Number(agentsTotal.total), count: Number(agentsTotal.count) },
      trialBalance: await this.ledger.trialBalance(),
    };
  }

  @Get('agents/:agentId/statement') @Perm('ledger.view')
  async statement(@Param('agentId', ParseIntPipe) agentId: number, @Query('before') before?: string) {
    return agentStatement(this.database, agentId, before ? Number(before) : undefined);
  }
}

@Controller('admin/audit')
@AdminAuth()
export class AdminAuditController {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  @Get() @Perm('audit.view')
  async list(@Query(new ZodPipe(AuditQuery)) q: z.infer<typeof AuditQuery>) {
    let query = this.database.db.selectFrom('audit_logs as l').leftJoin('admin_users as u', (j) => j.onRef('u.id', '=', 'l.actor_id').on('l.actor_type', '=', 'ADMIN'));
    if (q.action) query = query.where('l.action', 'like', `${q.action.replace(/[%_\\]/g, '\\$&')}%`);
    if (q.actorType) query = query.where('l.actor_type', '=', q.actorType);
    if (q.actorId) query = query.where('l.actor_id', '=', q.actorId);
    const items = await query
      .select(['l.id', 'l.actor_type', 'l.actor_id', 'u.full_name as actor_name', 'l.action', 'l.target_type', 'l.target_id', 'l.ip', 'l.metadata', 'l.created_at'])
      .orderBy('l.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute();
    return { items };
  }

  @Get('verify') @Perm('audit.view')
  verify() { return this.audit.verifyChain(); }
}

@Controller('admin/admins')
@AdminAuth()
export class AdminUsersController {
  constructor(private readonly admins: AdminsService) {}

  @Get() @Perm('admins.manage')
  list() { return this.admins.list(); }

  @Get('roles') @Perm('admins.manage')
  roles() { return this.admins.roles(); }

  @Post() @Perm('admins.manage')
  create(@Body(new ZodPipe(CreateAdmin)) b: z.infer<typeof CreateAdmin>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.admins.create(a.id, b, m);
  }

  @Patch(':id') @Perm('admins.manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateAdmin)) b: z.infer<typeof UpdateAdmin>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.admins.update(a.id, id, b, m);
    return { ok: true };
  }

  @Post(':id/reset-2fa') @HttpCode(204) @Perm('admins.manage')
  async reset2fa(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.admins.resetTwoFactor(a.id, id, m);
  }
}

/** كشف حساب محفظة التاجر (pagination بالـ cursor) */
export async function agentStatement(database: Database, agentId: number, beforeId?: number) {
  let q = database.db.selectFrom('journal_lines as l')
    .innerJoin('ledger_accounts as la', 'la.id', 'l.account_id')
    .innerJoin('journal_entries as e', 'e.id', 'l.entry_id')
    .select(['l.id', 'e.entry_type', 'e.description', 'l.direction', 'l.amount', 'l.balance_after', 'l.created_at'])
    .where('la.owner_type', '=', 'AGENT').where('la.owner_id', '=', agentId);
  if (beforeId) q = q.where('l.id', '<', beforeId);
  const rows = await q.orderBy('l.id', 'desc').limit(50).execute();
  return {
    items: rows.map((r) => ({
      id: r.id, type: r.entry_type, description: r.description,
      amount: r.direction === 'C' ? Number(r.amount) : -Number(r.amount), // + داخل للمحفظة، - خارج
      balanceAfter: Number(r.balance_after), at: r.created_at,
    })),
    nextBefore: rows.length === 50 ? rows[rows.length - 1]!.id : null,
  };
}
