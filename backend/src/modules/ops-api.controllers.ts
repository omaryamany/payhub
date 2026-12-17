import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AdminAuth, CurrentAdmin, Perm, type AdminPrincipal } from '../common/auth/guards';
import { Errors, ZodPipe } from '../common/errors/errors';
import { Meta, type RequestMeta } from '../common/http/request-meta';
import { DisputesService } from './disputes/disputes.service';
import { ReconciliationService } from './reconciliation/reconciliation.service';
import { RiskService } from './risk/risk.service';

const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const note = z.string().trim().min(5).max(255);
const money = z.number().int().positive().max(100_000_000_00);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---------------------------------------------------------------- المخاطر
const RiskEventsQuery = z.object({ status: z.enum(['OPEN', 'REVIEWED']).optional(), action: z.enum(['BLOCK', 'FLAG']).optional(), ...page }).strict();
const UpdateRule = z.object({
  windowMinutes: z.number().int().min(0).max(43_200).optional(),
  maxCount: z.number().int().min(1).max(10_000).nullable().optional(),
  maxAmount: money.nullable().optional(),
  action: z.enum(['BLOCK', 'FLAG']).optional(),
  isActive: z.boolean().optional(),
}).strict().refine((o) => Object.values(o).some((v) => v !== undefined), { message: 'مفيش أي تعديل' });
const BlockBody = z.object({ account: z.string().trim().regex(/^[0-9A-Za-z-]{3,40}$/), reason: note }).strict();
const ReasonBody = z.object({ reason: note }).strict();
const NoteBody = z.object({ note }).strict();

@Controller('admin/risk')
@AdminAuth()
export class AdminRiskController {
  constructor(private readonly risk: RiskService) {}

  @Get('rules') @Perm('risk.view')
  rules() { return this.risk.rules(); }

  @Patch('rules/:id') @Perm('risk.manage')
  async updateRule(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(UpdateRule)) b: z.infer<typeof UpdateRule>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    await this.risk.updateRule(a.id, id, b, m);
    return { ok: true };
  }

  @Get('events') @Perm('risk.view')
  events(@Query(new ZodPipe(RiskEventsQuery)) q: z.infer<typeof RiskEventsQuery>) { return this.risk.events(q); }

  @Post('events/:id/review') @HttpCode(204) @Perm('risk.manage')
  review(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(NoteBody)) b: z.infer<typeof NoteBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.risk.review(a.id, id, b.note, m);
  }

  @Get('blocklist') @Perm('risk.view')
  blocklist() { return this.risk.blocklist(); }

  @Post('blocklist') @Perm('risk.manage')
  block(@Body(new ZodPipe(BlockBody)) b: z.infer<typeof BlockBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.risk.block(a.id, b.account, b.reason, m);
  }

  @Post('blocklist/:id/remove') @HttpCode(204) @Perm('risk.manage')
  unblock(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.risk.unblock(a.id, id, b.reason, m);
  }
}

// ---------------------------------------------------------------- الشكاوى
export const DisputeReason = z.enum(['NOT_RECEIVED', 'WRONG_ACCOUNT', 'WRONG_AMOUNT', 'DUPLICATE', 'OTHER']);
const DisputesQuery = z.object({
  status: z.enum(['ACTIVE', 'OPEN', 'INVESTIGATING', 'REFUND_PENDING', 'RESOLVED', 'REJECTED']).optional(),
  agentId: z.coerce.number().int().optional(), mine: z.enum(['1']).optional(), ...page,
}).strict();
const OpenDispute = z.object({ ref: z.string().trim().regex(/^TX[A-Za-z0-9]{14}$/), reason: DisputeReason, description: z.string().trim().min(5).max(500) }).strict();
const ResolveDispute = z.object({
  outcome: z.enum(['REFUND', 'NO_ACTION', 'REJECT']), note, amount: money.optional(),
}).strict();
const DisputeNote = z.object({ note: z.string().trim().min(2).max(500) }).strict();

@Controller('admin/disputes')
@AdminAuth()
export class AdminDisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Get() @Perm('disputes.view')
  list(@Query(new ZodPipe(DisputesQuery)) q: z.infer<typeof DisputesQuery>, @CurrentAdmin() a: AdminPrincipal) {
    return this.disputes.list({ ...q, assignedTo: q.mine ? a.id : undefined });
  }

  @Get(':id') @Perm('disputes.view')
  get(@Param('id', ParseIntPipe) id: number) { return this.disputes.get(id); }

  @Post() @Perm('disputes.manage')
  open(@Body(new ZodPipe(OpenDispute)) b: z.infer<typeof OpenDispute>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.disputes.open({ type: 'ADMIN', id: a.id }, b, m);
  }

  @Post(':id/take') @HttpCode(204) @Perm('disputes.manage')
  take(@Param('id', ParseIntPipe) id: number, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.disputes.take(a.id, id, m);
  }

  @Post(':id/notes') @HttpCode(204) @Perm('disputes.manage')
  note(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DisputeNote)) b: z.infer<typeof DisputeNote>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.disputes.note({ type: 'ADMIN', id: a.id }, id, b.note, m);
  }

  /** رد المبلغ = طلب تسوية محفظة، فمحتاج كمان صلاحية adjustments.request */
  @Post(':id/resolve') @HttpCode(200) @Perm('disputes.manage')
  resolve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ResolveDispute)) b: z.infer<typeof ResolveDispute>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    if (b.outcome === 'REFUND' && !a.perms.has('adjustments.request')) {
      throw Errors.forbidden();
    }
    return this.disputes.resolve(a.id, id, b, m);
  }
}

// ---------------------------------------------------------------- التسوية مع المزودين
const ReconQuery = z.object({ providerId: z.coerce.number().int().optional(), ...page }).strict();
const RunBody = z.object({
  providerId: z.number().int().positive(), date,
  csv: z.string().min(10).max(12_000_000).optional(), fileName: z.string().trim().max(160).optional(),
}).strict();
const ExportQuery = z.object({ providerId: z.coerce.number().int().positive(), date }).strict();

@Controller('admin/reconciliation')
@AdminAuth()
export class AdminReconciliationController {
  constructor(private readonly recon: ReconciliationService) {}

  @Get('runs') @Perm('reconciliation.view')
  list(@Query(new ZodPipe(ReconQuery)) q: z.infer<typeof ReconQuery>) { return this.recon.list(q); }

  @Get('runs/:id') @Perm('reconciliation.view')
  get(@Param('id', ParseIntPipe) id: number) { return this.recon.get(id); }

  @Post('runs') @Perm('reconciliation.run')
  run(@Body(new ZodPipe(RunBody)) b: z.infer<typeof RunBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.recon.run(a.id, b, m);
  }

  @Post('items/:id/resolve') @HttpCode(204) @Perm('reconciliation.run')
  resolve(@Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(NoteBody)) b: z.infer<typeof NoteBody>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta) {
    return this.recon.resolveItem(a.id, id, b.note, m);
  }

  @Get('ours.csv') @Perm('reconciliation.view')
  async ours(@Query(new ZodPipe(ExportQuery)) q: z.infer<typeof ExportQuery>, @CurrentAdmin() a: AdminPrincipal, @Meta() m: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const f = await this.recon.exportOurs(a.id, q.providerId, q.date, m);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    return f.body;
  }
}
