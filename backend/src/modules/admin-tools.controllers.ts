import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../common/audit/audit.service';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../common/auth/guards';
import { TokensService } from '../common/auth/tokens.service';
import { Database } from '../common/db/database';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { AdjustmentsService } from './adjustments/adjustments.service';
import { CatalogService } from './catalog/catalog.service';
import { ProvidersService } from './providers/providers.service';
import { GROUP_BY, ReportsService } from './reports/reports.service';

// ---------------------------------------------------------------- schemas
const money = z.number().int().positive().max(100_000_000_00);
const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const code = (max: number) => z.string().trim().toUpperCase().regex(/^[A-Z0-9_]+$/, 'حروف إنجليزي كبيرة وأرقام و _ بس').min(2).max(max);
const nonEmpty = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).strict().refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'مفيش أي تعديل' });

const AdjQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(), agentId: z.coerce.number().int().optional(), ...page }).strict();
const CreateAdj = z.object({
  agentId: z.number().int().positive(),
  direction: z.enum(['CREDIT', 'DEBIT']),
  amount: money,
  reason: z.string().trim().min(10).max(255),
  transactionRef: z.string().trim().max(20).optional(),
}).strict();
const DecisionBody = z.object({ note: z.string().max(255).optional() }).strict();

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ReportQuery = z.object({ from: date, to: date, groupBy: z.enum(GROUP_BY).default('day') }).strict();
const TxExportQuery = z.object({
  from: date, to: date,
  status: z.enum(['HELD', 'SENT', 'SUCCESS', 'FAILED', 'UNKNOWN', 'MANUAL_REVIEW', 'REVERSED']).optional(),
}).strict();
const RangeQuery = z.object({ from: date, to: date }).strict();

const regex = z.string().trim().min(3).max(120);
const description = z.string().trim().max(255);
const icon = z.string().trim().regex(/^[a-z0-9_]+$/).max(60);
const sortOrder = z.number().int().min(0).max(9999);
const CreateCategory = z.object({
  code: code(40), parentId: z.number().int().positive().nullable().optional(),
  nameAr: z.string().trim().min(2).max(100), nameEn: z.string().trim().min(2).max(100),
  descriptionAr: description.optional(), icon: icon.optional(), sortOrder: sortOrder.default(100),
}).strict();
const LogoOwnerParam = z.enum(['categories', 'services']);
const LogoBody = z.object({ contentBase64: z.string().min(8).max(400_000) }).strict();
const UpdateCategory = nonEmpty({
  parentId: z.number().int().positive().nullable().optional(),
  nameAr: z.string().trim().min(2).max(100).optional(), nameEn: z.string().trim().min(2).max(100).optional(),
  descriptionAr: description.nullable().optional(), icon: icon.nullable().optional(), sortOrder: sortOrder.optional(),
  isActive: z.boolean().optional(),
});
const CreateService = z.object({
  code: code(50), categoryId: z.number().int().positive(),
  nameAr: z.string().trim().min(2).max(150), nameEn: z.string().trim().min(2).max(150), descriptionAr: description.optional(),
  kind: z.enum(['TOPUP', 'BILL', 'VOUCHER']), pricing: z.enum(['RANGE', 'PRODUCTS']).default('RANGE'), requiresInquiry: z.boolean(),
  inputLabelAr: z.string().trim().min(2).max(100), inputRegex: regex,
  minAmount: money.optional(), maxAmount: money.optional(),
  sortOrder: sortOrder.default(100),
}).strict().refine((b) => b.pricing === 'PRODUCTS' || (b.minAmount != null && b.maxAmount != null), { message: 'الحد الأدنى والأقصى مطلوبين للمبلغ المفتوح', path: ['minAmount'] });
const UpdateService = nonEmpty({
  status: z.enum(['ACTIVE', 'DISABLED']).optional(), minAmount: money.optional(), maxAmount: money.optional(),
  nameAr: z.string().trim().min(2).max(150).optional(), nameEn: z.string().trim().min(2).max(150).optional(),
  descriptionAr: description.nullable().optional(), pricing: z.enum(['RANGE', 'PRODUCTS']).optional(),
  inputLabelAr: z.string().trim().min(2).max(100).optional(), inputRegex: regex.optional(),
  sortOrder: sortOrder.optional(), requiresInquiry: z.boolean().optional(),
  categoryId: z.number().int().positive().optional(),
});
const CreateProduct = z.object({
  code: code(50), nameAr: z.string().trim().min(2).max(120), nameEn: z.string().trim().min(2).max(120),
  descriptionAr: description.optional(), price: money, sortOrder: sortOrder.default(100),
}).strict();
const UpdateProduct = nonEmpty({
  nameAr: z.string().trim().min(2).max(120).optional(), nameEn: z.string().trim().min(2).max(120).optional(),
  descriptionAr: description.nullable().optional(), price: money.optional(), sortOrder: sortOrder.optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
// الرسوم على العميل: لحد 8 بنود، النسبة لحد 50% والثابت لحد 10,000 ج
const FeesBody = z.object({
  fees: z.array(z.object({
    name: z.string().trim().min(2).max(60),
    kind: z.enum(['TAX', 'FEE']),
    bp: z.number().int().min(0).max(5000),
    fixed: z.number().int().min(0).max(1_000_000),
  }).strict()).max(8),
}).strict();
const ReorderBody = z.object({
  type: z.enum(['categories', 'services', 'products']),
  ids: z.array(z.number().int().positive()).min(1).max(300),
}).strict();
const ProviderProductCode = z.object({ providerId: z.number().int().positive(), code: z.string().trim().max(80).nullable() }).strict();
const RouteBody = z.object({
  providerId: z.number().int().positive(),
  providerServiceCode: z.string().trim().min(1).max(80),
  commissionBp: z.number().int().min(0).max(2000),          // حد أقصى 20%
  commissionFixed: z.number().int().min(0).max(100_000),
  priority: z.number().int().min(1).max(999).default(100),
  status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE'),
}).strict();

const CreateProvider = z.object({
  code: code(30), name: z.string().trim().min(2).max(100), adapter: z.string().trim().min(2).max(40),
  timeoutMs: z.number().int().min(1000).max(60_000).default(15_000), lowFloatAlert: z.number().int().min(0).max(100_000_000_00).default(0),
}).strict();
const UpdateProvider = nonEmpty({
  name: z.string().trim().min(2).max(100).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
  lowFloatAlert: z.number().int().min(0).max(100_000_000_00).optional(),
  // قاطع الدائرة: يشيل المزود من التوجيه مؤقتًا لو الردود المش مفهومة كترت
  circuit: z.object({
    enabled: z.boolean().optional(),
    windowMin: z.number().int().min(1).max(1440).optional(),
    minSample: z.number().int().min(1).max(10_000).optional(),
    errorPct: z.number().int().min(1).max(100).optional(),
    cooldownSec: z.number().int().min(30).max(86_400).optional(),
  }).strict().optional(),
});

function sendCsv(res: Response, f: { filename: string; body: string }) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'no-store');
  return f.body;
}

// ---------------------------------------------------------------- controllers
@Controller('admin/adjustments')
@AdminAuth()
export class AdminAdjustmentsController {
  constructor(private readonly adjustments: AdjustmentsService) {}

  @Get() @Perm('adjustments.request')
  list(@Query(new ZodPipe(AdjQuery)) q: z.infer<typeof AdjQuery>) { return this.adjustments.list(q); }

  @Post() @Perm('adjustments.request')
  create(@Body(new ZodPipe(CreateAdj)) b: z.infer<typeof CreateAdj>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.adjustments.request(a.id, b, m);
  }

  @Post(':id/approve') @HttpCode(200) @Perm('adjustments.approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecisionBody)) b: z.infer<typeof DecisionBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.adjustments.decide(a.id, id, true, b.note, m);
  }

  @Post(':id/reject') @HttpCode(200) @Perm('adjustments.approve')
  reject(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DecisionBody)) b: z.infer<typeof DecisionBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.adjustments.decide(a.id, id, false, b.note, m);
  }
}

@Controller('admin/reports')
@AdminAuth()
export class AdminReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary') @Perm('reports.view')
  summary(@Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>) {
    return this.reports.summary({ from: q.from, to: q.to }, q.groupBy);
  }

  @Get('overview') @Perm('reports.view')
  overview(@Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>) {
    return this.reports.overview({ from: q.from, to: q.to });
  }

  @Get('summary.csv') @Perm('reports.export')
  async summaryCsv(@Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return sendCsv(res, await this.reports.summaryCsv(a.id, { from: q.from, to: q.to }, q.groupBy, m));
  }

  @Get('transactions.csv') @Perm('reports.export')
  async txCsv(@Query(new ZodPipe(TxExportQuery)) q: z.infer<typeof TxExportQuery>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return sendCsv(res, await this.reports.transactionsCsv(a.id, { from: q.from, to: q.to }, q.status, m));
  }

  @Get('agents/:agentId/statement.csv') @Perm('reports.export')
  async statementCsv(@Param('agentId', ParseIntPipe) agentId: number, @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return sendCsv(res, await this.reports.statementCsv(a.id, agentId, q, m));
  }
}

@Controller('admin/catalog')
@AdminAuth()
export class AdminCatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('categories') @Perm('services.view')
  categories() { return this.catalog.listCategories(); }

  @Post('categories') @Perm('services.manage')
  createCategory(@Body(new ZodPipe(CreateCategory)) b: z.infer<typeof CreateCategory>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.catalog.createCategory(a.id, b, m);
  }

  @Patch('categories/:id') @Perm('services.manage')
  async updateCategory(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateCategory)) b: z.infer<typeof UpdateCategory>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.updateCategory(a.id, id, b, m);
    return { ok: true };
  }

  @Post('services') @Perm('services.manage')
  createService(@Body(new ZodPipe(CreateService)) b: z.infer<typeof CreateService>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.catalog.createService(a.id, b, m);
  }

  @Patch('services/:id') @Perm('services.manage')
  async updateService(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateService)) b: z.infer<typeof UpdateService>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.updateService(a.id, id, b, m);
    return { ok: true };
  }

  @Put('services/:id/routes') @Perm('services.manage')
  async route(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RouteBody)) b: z.infer<typeof RouteBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.upsertRoute(a.id, id, b, m);
    return { ok: true };
  }

  // ---- الفئات الثابتة (كروت / باقات)
  @Post('services/:id/products') @Perm('services.manage')
  createProduct(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(CreateProduct)) b: z.infer<typeof CreateProduct>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.catalog.createProduct(a.id, id, b, m);
  }

  @Patch('products/:id') @Perm('services.manage')
  async updateProduct(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateProduct)) b: z.infer<typeof UpdateProduct>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.updateProduct(a.id, id, b, m);
    return { ok: true };
  }

  // ---- اللوجوهات (صورة base64 — الحجم متحدد في main.ts)
  @Post(':owner/:id/logo') @Perm('services.manage')
  setLogo(@Param('owner', new ZodPipe(LogoOwnerParam)) owner: z.infer<typeof LogoOwnerParam>, @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(LogoBody)) b: z.infer<typeof LogoBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.catalog.setLogo(a.id, owner === 'categories' ? 'CATEGORY' : 'SERVICE', id, b.contentBase64, m);
  }

  @Post(':owner/:id/logo/remove') @HttpCode(204) @Perm('services.manage')
  async removeLogo(@Param('owner', new ZodPipe(LogoOwnerParam)) owner: z.infer<typeof LogoOwnerParam>, @Param('id', ParseIntPipe) id: number,
    @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.removeLogo(a.id, owner === 'categories' ? 'CATEGORY' : 'SERVICE', id, m);
  }

  @Put('services/:id/fees') @Perm('services.manage')
  async fees(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(FeesBody)) b: z.infer<typeof FeesBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.setFees(a.id, id, b.fees, m);
    return { ok: true };
  }

  @Post('reorder') @HttpCode(204) @Perm('services.manage')
  async reorder(@Body(new ZodPipe(ReorderBody)) b: z.infer<typeof ReorderBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.reorder(a.id, b.type, b.ids, m);
  }

  @Put('products/:id/provider-code') @Perm('services.manage')
  async productCode(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ProviderProductCode)) b: z.infer<typeof ProviderProductCode>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.catalog.setProviderProductCode(a.id, id, b.providerId, b.code || null, m);
    return { ok: true };
  }
}

@Controller('admin/provider-admin')
@AdminAuth()
export class AdminProviderSetupController {
  constructor(private readonly providers: ProvidersService) {}

  @Get('adapters') @Perm('providers.view')
  adapters() { return { items: this.providers.adapterNames(), details: this.providers.adapterInfo() }; }

  @Post() @Perm('providers.manage')
  create(@Body(new ZodPipe(CreateProvider)) b: z.infer<typeof CreateProvider>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.providers.create(a.id, b, m);
  }

  @Patch(':id') @Perm('providers.manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateProvider)) b: z.infer<typeof UpdateProvider>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.providers.updateSettings(a.id, id, b, m);
    return { ok: true };
  }
}

/** جلسات الموظف نفسه: يشوف هو داخل من فين ويقفل أي جهاز مش بتاعه */
@Controller('admin/me/sessions')
@AdminAuth()
export class AdminMySessionsController {
  constructor(private readonly database: Database, private readonly tokens: TokensService, private readonly audit: AuditService) {}

  private async myFamily(a: AdminPrincipal) {
    const s = await this.database.db.selectFrom('sessions').select('family_id').where('id', '=', a.sessionId).executeTakeFirst();
    return s?.family_id;
  }

  @Get()
  async list(@CurrentAdmin() a: AdminPrincipal) {
    const current = await this.myFamily(a);
    const rows = await this.database.db.selectFrom('sessions')
      .select(['id', 'family_id', 'ip', 'user_agent', 'created_at', 'expires_at'])
      .where('subject_type', '=', 'ADMIN').where('subject_id', '=', a.id)
      .where('revoked_at', 'is', null).where('rotated_at', 'is', null).where('expires_at', '>', new Date())
      .orderBy('id', 'desc').limit(50).execute();
    // أول دخول للعيلة = وقت تسجيل الدخول الحقيقي
    const families = [...new Set(rows.map((r) => r.family_id))];
    const firsts = families.length
      ? await this.database.db.selectFrom('sessions').select(['family_id']).select((eb) => eb.fn.min('created_at').as('started'))
        .where('family_id', 'in', families).groupBy('family_id').execute()
      : [];
    const started = new Map(firsts.map((f) => [f.family_id, f.started]));
    return {
      items: rows.map((r) => ({
        id: r.id, ip: r.ip, userAgent: r.user_agent, lastActive: r.created_at, startedAt: started.get(r.family_id) ?? r.created_at,
        expiresAt: r.expires_at, current: r.family_id === current,
      })),
    };
  }

  @Post(':id/revoke') @HttpCode(204)
  async revoke(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    const s = await this.database.db.selectFrom('sessions').select(['subject_type', 'subject_id']).where('id', '=', id).executeTakeFirst();
    if (!s || s.subject_type !== 'ADMIN' || s.subject_id !== a.id) throw Errors.notFound('SESSION');
    await this.tokens.revokeSessionFamily(id, 'USER_REVOKED');
    await this.audit.log({ actorType: 'ADMIN', actorId: a.id, action: 'admin.session_revoked', targetType: 'session', targetId: id, meta: m });
  }

  @Post('revoke-others') @HttpCode(204)
  async revokeOthers(@CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    const current = await this.myFamily(a);
    if (!current) throw Errors.unauthorized();
    await this.database.db.updateTable('sessions').set({ revoked_at: new Date(), revoke_reason: 'USER_REVOKED_OTHERS' })
      .where('subject_type', '=', 'ADMIN').where('subject_id', '=', a.id)
      .where('family_id', '!=', current).where('revoked_at', 'is', null).execute();
    await this.audit.log({ actorType: 'ADMIN', actorId: a.id, action: 'admin.sessions_revoked_others', meta: m });
  }
}


/** لوجوهات الكتالوج — عامة (من غير تسجيل دخول) وبتتخزن في الكاش سنة لأن الرابط بالبصمة */
@Controller('catalog-logos')
export class CatalogLogosController {
  constructor(private readonly catalog: CatalogService) {}

  @Get(':sha')
  async logo(@Param('sha') sha: string, @Res() res: Response) {
    const l = await this.catalog.readLogo(sha);
    if (!l) throw Errors.notFound('LOGO');
    res.setHeader('Content-Type', l.mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(Buffer.from(l.content));
  }
}
