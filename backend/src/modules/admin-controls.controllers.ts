import { Body, Controller, Get, Headers, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../common/auth/guards';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { AgentControlsService, MAX_DOCUMENT_BYTES } from './agents/agent-controls.service';
import { AnnouncementsService } from './agents/announcements.service';
import { ProviderHealthService } from './providers/provider-health.service';

// ---------------------------------------------------------------- schemas
const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const reason = z.string().trim().min(5).max(255);
const commission = z.object({ bp: z.number().int().min(0).max(2000), fixed: z.number().int().min(0).max(100_000) }).strict();

const ServiceAccess = z.object({
  items: z.array(z.object({
    serviceId: z.number().int().positive(),
    blocked: z.boolean(),
    commission: commission.nullable(),
    note: z.string().trim().max(255).optional(),
  }).strict()).min(1).max(300),
}).strict();

const DOC_KINDS = ['NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'COMMERCIAL_REGISTER', 'TAX_CARD', 'SHOP_PHOTO', 'CONTRACT', 'OTHER'] as const;
const UploadDocument = z.object({
  kind: z.enum(DOC_KINDS),
  fileName: z.string().trim().min(1).max(200),
  // الحد الدقيق (3 ميجا بعد فك الترميز) بيتفحص في الخدمة عشان يرجع 413 برسالة واضحة — ده سقف أمان بس
  contentBase64: z.string().min(8).max(Math.ceil((MAX_DOCUMENT_BYTES * 4) / 3) * 2),
}).strict();

const CreditRequest = z.object({ newLimit: z.number().int().min(0).max(10_000_000_00), reason }).strict();
const CreditQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(), agentId: z.coerce.number().int().positive().optional(), ...page }).strict();
const Decision = z.object({ note: z.string().trim().max(255).optional() }).strict();

const Bulk = z.discriminatedUnion('action', [
  z.object({ action: z.literal('SUSPEND'), ids: z.array(z.number().int().positive()).min(1).max(200), reason }).strict(),
  z.object({ action: z.literal('ACTIVATE'), ids: z.array(z.number().int().positive()).min(1).max(200), reason }).strict(),
  z.object({ action: z.literal('SET_TIER'), ids: z.array(z.number().int().positive()).min(1).max(200), tierId: z.number().int().positive(), reason }).strict(),
]);

const tierCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]+$/, 'حروف إنجليزي كبيرة وأرقام و _ بس').min(2).max(30);
const CreateTier = z.object({ code: tierCode, nameAr: z.string().trim().min(2).max(60), copyFromTierId: z.number().int().positive().optional() }).strict();
const RenameTier = z.object({ nameAr: z.string().trim().min(2).max(60) }).strict();

const isoDate = z.coerce.date();
const AnnouncementBase = {
  title: z.string().trim().min(3).max(120),
  body: z.string().trim().min(3).max(2000),
  level: z.enum(['INFO', 'WARNING', 'PROMO']),
  audience: z.enum(['ALL', 'TIER', 'GOVERNORATE', 'AGENTS']),
  tierId: z.number().int().positive().nullable().optional(),
  governorate: z.string().trim().min(2).max(60).nullable().optional(),
  agentCodes: z.array(z.string().trim().max(20)).max(500).optional(),
  startsAt: isoDate.nullable().optional(),
  endsAt: isoDate.nullable().optional(),
};
const CreateAnnouncement = z.object({ ...AnnouncementBase, level: AnnouncementBase.level.default('INFO'), audience: AnnouncementBase.audience.default('ALL') }).strict();
const UpdateAnnouncement = z.object({
  title: AnnouncementBase.title.optional(), body: AnnouncementBase.body.optional(), level: AnnouncementBase.level.optional(),
  startsAt: AnnouncementBase.startsAt, endsAt: AnnouncementBase.endsAt,
  isActive: z.boolean().optional(),
}).strict().refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'مفيش أي تعديل' });
const AnnouncementsQuery = z.object({ state: z.enum(['LIVE', 'SCHEDULED', 'ENDED', 'OFF']).optional(), ...page }).strict();

// ---------------------------------------------------------------- الوكلاء
@Controller('admin/agents')
@AdminAuth()
export class AdminAgentControlsController {
  constructor(private readonly controls: AgentControlsService) {}

  @Post('bulk') @HttpCode(200) @Perm('agents.update')
  bulk(@Body(new ZodPipe(Bulk)) b: z.infer<typeof Bulk>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    const op = b.action === 'SET_TIER' ? { action: b.action, tierId: b.tierId } : { action: b.action };
    return this.controls.bulk(a.id, b.ids, op, b.reason, m);
  }

  // ---------- الخدمات والعمولات الخاصة
  @Get(':id/services') @Perm('agents.view')
  async services(@Param('id', ParseIntPipe) id: number) {
    return { items: await this.controls.services(id) };
  }

  @Put(':id/services') @Perm('agents.services')
  setServices(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ServiceAccess)) b: z.infer<typeof ServiceAccess>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.setServiceAccess(a.id, id, b.items, m);
  }

  // ---------- المستندات
  @Get(':id/documents') @Perm('agents.view')
  documents(@Param('id', ParseIntPipe) id: number) {
    return this.controls.listDocuments(id);
  }

  @Post(':id/documents') @Perm('agents.documents')
  upload(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UploadDocument)) b: z.infer<typeof UploadDocument>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.uploadDocument(a.id, id, b, m);
  }

  /** فتح المستند = بيانات شخصية → محتاج صلاحية عرض البيانات الشخصية وبيتسجل */
  @Get(':id/documents/:docId') @Perm('agents.view_pii')
  async download(@Param('id', ParseIntPipe) id: number, @Param('docId', ParseIntPipe) docId: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res() res: Response) {
    const d = await this.controls.readDocument(a.id, id, docId, m);
    const ext = d.mime === 'application/pdf' ? 'pdf' : d.mime.split('/')[1];
    res.setHeader('Content-Type', d.mime);
    res.setHeader('Content-Length', String(d.bytes.length));
    // اسم الملف الأصلي بالعربي مسموح عن طريق filename* — والاسم البديل ASCII آمن
    res.setHeader('Content-Disposition', `inline; filename="document-${docId}.${ext}"; filename*=UTF-8''${encodeURIComponent(d.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.end(d.bytes);
  }

  @Post(':id/documents/:docId/delete') @HttpCode(204) @Perm('agents.documents')
  async deleteDocument(@Param('id', ParseIntPipe) id: number, @Param('docId', ParseIntPipe) docId: number, @Body(new ZodPipe(z.object({ reason }).strict())) b: { reason: string }, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.controls.deleteDocument(a.id, id, docId, b.reason, m);
  }

  // ---------- الآجل
  @Get(':id/credit') @Perm('agents.view')
  credit(@Param('id', ParseIntPipe) id: number) {
    return this.controls.creditInfo(id);
  }

  @Post(':id/credit') @Perm('credit.request')
  requestCredit(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(CreditRequest)) b: z.infer<typeof CreditRequest>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.requestCreditChange(a.id, id, b.newLimit, b.reason, m);
  }
}

@Controller('admin/credit-requests')
@AdminAuth()
export class AdminCreditController {
  constructor(private readonly controls: AgentControlsService) {}

  @Get() @Perm('agents.view')
  list(@Query(new ZodPipe(CreditQuery)) q: z.infer<typeof CreditQuery>) {
    return this.controls.listCreditChanges(q);
  }

  @Post(':id/approve') @HttpCode(200) @Perm('credit.approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(Decision)) b: z.infer<typeof Decision>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.decideCreditChange(a.id, id, true, b.note, m);
  }

  @Post(':id/reject') @HttpCode(200) @Perm('credit.approve')
  reject(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(Decision)) b: z.infer<typeof Decision>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.decideCreditChange(a.id, id, false, b.note, m);
  }

  @Post(':id/cancel') @HttpCode(204) @Perm('credit.request')
  async cancel(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.controls.cancelCreditChange(a.id, id, m);
  }
}

@Controller('admin/tiers')
@AdminAuth()
export class AdminTiersController {
  constructor(private readonly controls: AgentControlsService) {}

  @Get() @Perm('agents.view')
  async list() { return { items: await this.controls.tiers() }; }

  @Post() @Perm('tiers.manage')
  create(@Body(new ZodPipe(CreateTier)) b: z.infer<typeof CreateTier>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.controls.createTier(a.id, b, m);
  }

  @Patch(':id') @Perm('tiers.manage')
  async rename(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RenameTier)) b: z.infer<typeof RenameTier>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.controls.renameTier(a.id, id, b.nameAr, m);
    return { ok: true };
  }
}

@Controller('admin/announcements')
@AdminAuth()
export class AdminAnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get() @Perm('announcements.manage')
  list(@Query(new ZodPipe(AnnouncementsQuery)) q: z.infer<typeof AnnouncementsQuery>) {
    return this.announcements.list(q);
  }

  @Get(':id') @Perm('announcements.manage')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.announcements.get(id);
  }

  @Post() @Perm('announcements.manage')
  create(@Body(new ZodPipe(CreateAnnouncement)) b: z.infer<typeof CreateAnnouncement>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.announcements.create(a.id, b, m);
  }

  @Patch(':id') @Perm('announcements.manage')
  async update(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateAnnouncement)) b: z.infer<typeof UpdateAnnouncement>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.announcements.update(a.id, id, b, m);
    return { ok: true };
  }
}

// ---------------------------------------------------------------- المزودين
@Controller('admin/provider-admin')
@AdminAuth()
export class AdminProviderHealthController {
  constructor(private readonly health: ProviderHealthService) {}

  @Get(':id') @Perm('providers.view')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.health.detail(id);
  }

  @Post(':id/test') @HttpCode(200) @Perm('providers.manage')
  test(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.health.test(a.id, id, m);
  }

  @Post(':id/sync-balance') @HttpCode(200) @Perm('providers.view')
  sync(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal) {
    return this.health.syncBalance(id, { type: 'ADMIN', id: a.id });
  }

  @Post(':id/circuit/reset') @HttpCode(204) @Perm('providers.manage')
  async reset(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.health.resetCircuit(a.id, id, m);
  }
}

/**
 * إشعارات المزودين — من غير تسجيل دخول، والحماية كلها في التحقق من التوقيع (جوه الـ adapter).
 * معفي من حد الطلبات العام عشان المزود ممكن يبعت دفعة إشعارات مرة واحدة.
 */
@Controller('provider-callbacks')
@SkipThrottle()
export class ProviderCallbacksController {
  constructor(private readonly health: ProviderHealthService) {}

  @Post(':code') @HttpCode(200)
  receive(@Param('code') code: string, @Headers() headers: Record<string, string | undefined>, @Req() req: Request & { rawBody?: Buffer }) {
    if (!/^[A-Z0-9_]{2,30}$/.test(code)) throw Errors.notFound('PROVIDER');
    return this.health.handleCallback(code, headers, req.rawBody);
  }
}
