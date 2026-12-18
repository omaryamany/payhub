import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import type { DocumentKind } from '../../common/db/types';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { agentWalletCode } from '../ledger/ledger.service';
import { AgentsService } from './agents.service';

export interface ServiceAccessInput {
  serviceId: number;
  blocked: boolean;
  /** null = يرجع لعمولة الشريحة */
  commission: { bp: number; fixed: number } | null;
  note?: string;
}

export type BulkAction = { action: 'SUSPEND' | 'ACTIVATE' } | { action: 'SET_TIER'; tierId: number };

/** أقصى حجم للمستند الواحد بعد فك الـ base64 */
export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
const MAX_DOCUMENTS_PER_AGENT = 30;
/** اسم الحقل في التشفير — نفسه لأي مستند تاجر مهما كان مين رفعه */
export const DOC_FIELD = 'agent_documents.content';

/**
 * نوع الملف بيتحدد من أول بايتات فيه، مش من الاسم ولا من اللي المتصفح بيقوله —
 * عشان ملف تنفيذي متغير اسمه لـ .jpg ما يتخزنش ويتفتح بعدين.
 */
export function sniffDocumentType(buf: Buffer): 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/**
 * فك ملف مرفوع base64 والتأكد منه: مقروء، مش فاضي، في حدود الحجم، ونوعه من محتواه.
 * imagesOnly = صور بس (بطاقة، إيصال إيداع) من غير PDF.
 */
export function decodeUpload(base64: string, opts: { maxBytes: number; imagesOnly?: boolean; label?: string }) {
  const label = opts.label ?? 'الملف';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) throw Errors.badRequest('INVALID_FILE', `${label} مش مقروء`);
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) throw Errors.badRequest('INVALID_FILE', `${label} فاضي`);
  if (bytes.length > opts.maxBytes) {
    throw new AppError(413, 'FILE_TOO_LARGE', `${label} أكبر من ${Math.round(opts.maxBytes / 1024 / 1024)} ميجا — صغّره وجرّب تاني`);
  }
  const mime = sniffDocumentType(bytes);
  if (!mime || (opts.imagesOnly && mime === 'application/pdf')) {
    throw Errors.badRequest('UNSUPPORTED_FILE', opts.imagesOnly ? `${label} لازم يبقى صورة (JPG / PNG / WEBP)` : 'الملفات المسموحة: صور (JPG / PNG / WEBP) أو PDF');
  }
  return { bytes, mime };
}

/** اسم ملف آمن للتخزين والعرض: من غير مسارات ولا رموز تحكم */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().slice(0, 150);
  return clean || 'file';
}

const creditInUse = (used: number) =>
  new AppError(409, 'CREDIT_IN_USE', 'التاجر مستخدم من الآجل أكتر من الحد الجديد — لازم يسدد الأول', { used });

@Injectable()
export class AgentControlsService {
  constructor(
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly agents: AgentsService,
  ) {}

  private async assertAgent(agentId: number) {
    const a = await this.database.db.selectFrom('agents').select(['id', 'status', 'tier_id']).where('id', '=', agentId).executeTakeFirst();
    if (!a) throw Errors.notFound('AGENT');
    return a;
  }

  // ================================================================ الخدمات والعمولات لكل تاجر
  /**
   * كل خدمات الكتالوج من وجهة نظر تاجر واحد:
   * عمولة شريحته، العمولة الخاصة بيه (لو فيه)، وهل الخدمة مقفولة عليه،
   * وأقل عمولة مزود (السقف اللي عمولة التاجر ما تعدّيهوش).
   */
  async services(agentId: number) {
    const agent = await this.assertAgent(agentId);
    const db = this.database.db;
    const [services, overrides, ceilings] = await Promise.all([
      db.selectFrom('services as s').innerJoin('service_categories as c', 'c.id', 's.category_id')
        .leftJoin('tier_commissions as tc', (j) => j.onRef('tc.service_id', '=', 's.id').on('tc.tier_id', '=', agent.tier_id))
        .select(['s.id', 's.code', 's.name_ar', 's.kind', 's.status', 'c.id as category_id', 'c.name_ar as category', 'tc.agent_bp', 'tc.agent_fixed'])
        .orderBy('c.sort_order').orderBy('s.sort_order').orderBy('s.id').execute(),
      db.selectFrom('agent_service_overrides as o').leftJoin('admin_users as u', 'u.id', 'o.updated_by')
        .select(['o.service_id', 'o.is_blocked', 'o.agent_bp', 'o.agent_fixed', 'o.note', 'o.updated_at', 'u.full_name as updated_by'])
        .where('o.agent_id', '=', agentId).execute(),
      db.selectFrom('provider_services').select(['service_id'])
        .select((eb) => [eb.fn.min<number>('commission_bp').as('bp'), eb.fn.min<number>('commission_fixed').as('fixed')])
        .where('status', '=', 'ACTIVE').groupBy('service_id').execute(),
    ]);
    const ov = new Map(overrides.map((o) => [o.service_id, o]));
    const cap = new Map(ceilings.map((c) => [c.service_id, { bp: Number(c.bp), fixed: Number(c.fixed) }]));
    return services.map((s) => {
      const o = ov.get(s.id);
      return {
        id: s.id, code: s.code, name_ar: s.name_ar, kind: s.kind, status: s.status, category_id: s.category_id, category: s.category,
        tierCommission: s.agent_bp == null ? null : { bp: s.agent_bp, fixed: Number(s.agent_fixed) },
        blocked: Boolean(o?.is_blocked),
        customCommission: o && o.agent_bp != null ? { bp: o.agent_bp, fixed: Number(o.agent_fixed) } : null,
        note: o?.note ?? null, updatedBy: o?.updated_by ?? null, updatedAt: o?.updated_at ?? null,
        ceiling: cap.get(s.id) ?? null,
      };
    });
  }

  /** تعديل صلاحيات/عمولات عدة خدمات مرة واحدة (مثلاً قفل قسم كامل) — كله أو ولا حاجة */
  async setServiceAccess(adminId: number, agentId: number, items: ServiceAccessInput[], meta: RequestMeta) {
    const agent = await this.assertAgent(agentId);
    if (agent.status === 'CLOSED') throw Errors.conflict('CLOSED', 'الحساب مقفول نهائيًا');
    const ids = [...new Set(items.map((i) => i.serviceId))];
    if (ids.length !== items.length) throw Errors.badRequest('DUPLICATE_SERVICE', 'نفس الخدمة متكررة في الطلب');

    await this.database.tx(async (trx) => {
      const found = await trx.selectFrom('services').select('id').where('id', 'in', ids).execute();
      if (found.length !== ids.length) throw Errors.notFound('SERVICE');
      const routes = await trx.selectFrom('provider_services').select(['service_id', 'commission_bp', 'commission_fixed'])
        .where('service_id', 'in', ids).where('status', '=', 'ACTIVE').execute();

      for (const it of items) {
        if (it.commission) {
          // نفس قاعدة عمولة الشريحة: عمولة التاجر ما تعدّيش عمولة أي مزود شغال للخدمة
          const tooHigh = routes.filter((r) => r.service_id === it.serviceId)
            .some((r) => it.commission!.bp > r.commission_bp || it.commission!.fixed > Number(r.commission_fixed));
          if (tooHigh) throw Errors.badRequest('COMMISSION_TOO_HIGH', 'العمولة الخاصة أعلى من عمولة المزود للخدمة', { serviceId: it.serviceId });
        }
        // مش مقفولة ومن غير عمولة خاصة = صف محايد (رجوع للشريحة). مستخدم التطبيق ما عندوش صلاحية DELETE
        const row = {
          is_blocked: it.blocked,
          agent_bp: it.commission?.bp ?? null,
          agent_fixed: it.commission?.fixed ?? null,
          note: it.note?.trim() || null,
          updated_by: adminId,
        };
        await trx.insertInto('agent_service_overrides').values({ agent_id: agentId, service_id: it.serviceId, ...row })
          .onDuplicateKeyUpdate(row).execute();
      }
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: 'agent.services_update', targetType: 'agent', targetId: agentId, meta,
        data: { items: items.map((i) => ({ serviceId: i.serviceId, blocked: i.blocked, commission: i.commission })) },
      }, trx);
    });
    return { ok: true };
  }

  // ================================================================ مستندات KYC
  async listDocuments(agentId: number) {
    await this.assertAgent(agentId);
    const rows = await this.database.db.selectFrom('agent_documents as d')
      .leftJoin('admin_users as u', 'u.id', 'd.uploaded_by')
      .leftJoin('admin_users as x', 'x.id', 'd.deleted_by')
      .select(['d.id', 'd.kind', 'd.file_name', 'd.mime', 'd.size_bytes', 'd.created_at', 'u.full_name as uploaded_by',
        'd.deleted_at', 'x.full_name as deleted_by', 'd.delete_reason'])
      .where('d.agent_id', '=', agentId).orderBy('d.id', 'desc').execute();
    // من غير موظف = التاجر رفعه بنفسه من التطبيق وقت التسجيل
    return { items: rows.map((r) => ({ ...r, uploaded_by: r.uploaded_by ?? 'التاجر (من التطبيق)', by_agent: r.uploaded_by == null, deleted: r.deleted_at != null })) };
  }

  async uploadDocument(adminId: number, agentId: number, input: { kind: DocumentKind; fileName: string; contentBase64: string }, meta: RequestMeta) {
    const agent = await this.assertAgent(agentId);
    if (agent.status === 'CLOSED') throw Errors.conflict('CLOSED', 'الحساب مقفول نهائيًا');
    const { bytes, mime } = decodeUpload(input.contentBase64, { maxBytes: MAX_DOCUMENT_BYTES });

    return this.database.tx(async (trx) => {
      // قفل صف التاجر عشان العدّ يبقى مظبوط لو اترفع ملفين في نفس اللحظة
      await trx.selectFrom('agents').select('id').where('id', '=', agentId).forUpdate().executeTakeFirstOrThrow();
      const c = await trx.selectFrom('agent_documents').select((eb) => eb.fn.countAll<number>().as('n'))
        .where('agent_id', '=', agentId).where('deleted_at', 'is', null).executeTakeFirstOrThrow();
      if (Number(c.n) >= MAX_DOCUMENTS_PER_AGENT) throw Errors.conflict('TOO_MANY_DOCUMENTS', `أقصى عدد مستندات للتاجر ${MAX_DOCUMENTS_PER_AGENT}`);
      const r = await trx.insertInto('agent_documents').values({
        agent_id: agentId, kind: input.kind, file_name: safeFileName(input.fileName), mime, size_bytes: bytes.length,
        sha256: this.crypto.sha256(bytes), content_enc: this.crypto.encryptBytes(bytes, DOC_FIELD), uploaded_by: adminId,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.document_upload', targetType: 'agent', targetId: agentId, meta, data: { documentId: id, kind: input.kind, mime, size: bytes.length } }, trx);
      return { id, mime, size: bytes.length };
    });
  }

  /** فتح المستند = عرض بيانات شخصية → بيتسجل في سجل التدقيق باسم الموظف */
  async readDocument(adminId: number, agentId: number, docId: number, meta: RequestMeta) {
    const d = await this.database.db.selectFrom('agent_documents').select(['id', 'agent_id', 'file_name', 'mime', 'content_enc', 'deleted_at', 'sha256'])
      .where('id', '=', docId).where('agent_id', '=', agentId).executeTakeFirst();
    if (!d || d.deleted_at) throw Errors.notFound('DOCUMENT');
    const bytes = this.crypto.decryptBytes(d.content_enc, DOC_FIELD);
    if (!this.crypto.sha256(bytes).equals(d.sha256)) throw new Error(`Document ${docId} integrity check failed`);
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.document_viewed', targetType: 'agent', targetId: agentId, meta, data: { documentId: docId } });
    return { fileName: d.file_name, mime: d.mime, bytes };
  }

  async deleteDocument(adminId: number, agentId: number, docId: number, reason: string, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const r = await trx.updateTable('agent_documents')
        .set({ deleted_at: new Date(), deleted_by: adminId, delete_reason: reason.slice(0, 255), content_enc: Buffer.alloc(0) })
        .where('id', '=', docId).where('agent_id', '=', agentId).where('deleted_at', 'is', null).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('DOCUMENT');
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.document_delete', targetType: 'agent', targetId: agentId, meta, data: { documentId: docId, reason } }, trx);
    });
  }

  // ================================================================ الآجل (حد السحب على المكشوف)
  async creditInfo(agentId: number) {
    const db = this.database.db;
    const [wallet, pending] = await Promise.all([
      db.selectFrom('ledger_accounts').select(['balance', 'overdraft_limit']).where('code', '=', agentWalletCode(agentId)).executeTakeFirst(),
      db.selectFrom('agent_credit_changes').select(['id', 'new_limit', 'requested_by', 'created_at']).where('agent_id', '=', agentId).where('status', '=', 'PENDING').executeTakeFirst(),
    ]);
    const balance = Number(wallet?.balance ?? 0);
    const limit = Number(wallet?.overdraft_limit ?? 0);
    return {
      limit, balance, available: balance + limit, used: Math.max(0, -balance),
      pending: pending ? { id: pending.id, newLimit: Number(pending.new_limit), requestedBy: pending.requested_by, at: pending.created_at } : null,
    };
  }

  listCreditChanges(q: { status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'; agentId?: number; page: number; pageSize: number }) {
    let query = this.database.db.selectFrom('agent_credit_changes as c')
      .innerJoin('agents as a', 'a.id', 'c.agent_id')
      .innerJoin('admin_users as r', 'r.id', 'c.requested_by')
      .leftJoin('admin_users as d', 'd.id', 'c.decided_by')
      .leftJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'a.id').on('la.owner_type', '=', 'AGENT'));
    if (q.status) query = query.where('c.status', '=', q.status);
    if (q.agentId) query = query.where('c.agent_id', '=', q.agentId);
    return Promise.all([
      query.select(['c.id', 'c.agent_id', 'a.code as agent_code', 'a.shop_name', 'c.old_limit', 'c.new_limit', 'c.reason', 'c.status',
        'c.requested_by', 'r.full_name as requested_by_name', 'd.full_name as decided_by_name', 'c.decided_at', 'c.decision_note', 'c.created_at', 'la.balance'])
        .orderBy('c.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]).then(([items, total]) => ({
      items: items.map((i) => ({ ...i, old_limit: Number(i.old_limit), new_limit: Number(i.new_limit), balance: Number(i.balance ?? 0) })),
      total: Number(total.n),
    }));
  }

  async requestCreditChange(adminId: number, agentId: number, newLimit: number, reason: string, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        const a = await trx.selectFrom('agents').select(['status']).where('id', '=', agentId).forUpdate().executeTakeFirst();
        if (!a) throw Errors.notFound('AGENT');
        if (a.status !== 'ACTIVE' && a.status !== 'SUSPENDED') throw Errors.conflict('NOT_ACTIVE', 'الآجل للتجار المفعّلين بس');
        const pending = await trx.selectFrom('agent_credit_changes').select('id').where('agent_id', '=', agentId).where('status', '=', 'PENDING').executeTakeFirst();
        if (pending) throw Errors.conflict('CREDIT_PENDING', 'فيه طلب تغيير آجل مستني موافقة لنفس التاجر');
        const w = await trx.selectFrom('ledger_accounts').select(['overdraft_limit', 'balance']).where('code', '=', agentWalletCode(agentId)).executeTakeFirstOrThrow();
        const oldLimit = Number(w.overdraft_limit);
        if (oldLimit === newLimit) throw Errors.badRequest('NO_CHANGE', 'الحد الجديد زي الحالي');
        if (Number(w.balance) + newLimit < 0) throw creditInUse(-Number(w.balance));
        const r = await trx.insertInto('agent_credit_changes').values({
          agent_id: agentId, old_limit: oldLimit, new_limit: newLimit, reason: reason.trim(), requested_by: adminId,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'credit.request', targetType: 'agent', targetId: agentId, meta, data: { requestId: id, oldLimit, newLimit } }, trx);
        return { id, status: 'PENDING' as const };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('CREDIT_PENDING', 'فيه طلب تغيير آجل مستني موافقة لنفس التاجر');
      throw e;
    }
  }

  /** Maker-Checker: اللي طلب تغيير الحد ما ينفعش يوافق عليه */
  async decideCreditChange(adminId: number, id: number, approve: boolean, note: string | undefined, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const c = await trx.selectFrom('agent_credit_changes').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!c) throw Errors.notFound('CREDIT_REQUEST');
      if (c.status !== 'PENDING') throw Errors.conflict('ALREADY_DECIDED', 'الطلب اتاخد فيه قرار قبل كده');
      if (c.requested_by === adminId) throw Errors.makerChecker();

      if (approve) {
        const a = await trx.selectFrom('agents').select('status').where('id', '=', c.agent_id).forUpdate().executeTakeFirstOrThrow();
        if (a.status === 'CLOSED' || a.status === 'PENDING_KYC') throw Errors.conflict('NOT_ACTIVE', 'التاجر مش مفعّل');
        const w = await trx.selectFrom('ledger_accounts').select(['id', 'overdraft_limit', 'balance']).where('code', '=', agentWalletCode(c.agent_id)).forUpdate().executeTakeFirstOrThrow();
        // الحد اتغير من وقت الطلب؟ يبقى الطلب مبني على بيانات قديمة
        if (Number(w.overdraft_limit) !== Number(c.old_limit)) throw Errors.conflict('STALE_REQUEST', 'حد الآجل اتغير بعد الطلب ده — اعمل طلب جديد');
        // التاجر ممكن يكون استخدم من الآجل بعد الطلب: الحد الجديد ما ينفعش يبقى أقل من المستخدم
        if (Number(w.balance) + Number(c.new_limit) < 0) throw creditInUse(-Number(w.balance));
        await trx.updateTable('ledger_accounts').set({ overdraft_limit: Number(c.new_limit) }).where('id', '=', w.id).execute();
      }
      await trx.updateTable('agent_credit_changes')
        .set({ status: approve ? 'APPROVED' : 'REJECTED', decided_by: adminId, decided_at: new Date(), decision_note: note?.trim() || null })
        .where('id', '=', id).execute();
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: approve ? 'credit.approve' : 'credit.reject', targetType: 'agent', targetId: c.agent_id, meta,
        data: { requestId: id, oldLimit: Number(c.old_limit), newLimit: Number(c.new_limit), note: note ?? null },
      }, trx);
      return { id, status: approve ? 'APPROVED' : 'REJECTED' };
    });
  }

  /** صاحب الطلب بس يقدر يلغيه طالما لسه ما اتاخدش فيه قرار */
  async cancelCreditChange(adminId: number, id: number, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const c = await trx.selectFrom('agent_credit_changes').select(['status', 'requested_by', 'agent_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!c) throw Errors.notFound('CREDIT_REQUEST');
      if (c.status !== 'PENDING') throw Errors.conflict('ALREADY_DECIDED', 'الطلب اتاخد فيه قرار قبل كده');
      if (c.requested_by !== adminId) throw Errors.forbidden();
      await trx.updateTable('agent_credit_changes').set({ status: 'CANCELLED', decided_by: adminId, decided_at: new Date() }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'credit.cancel', targetType: 'agent', targetId: c.agent_id, meta, data: { requestId: id } }, trx);
    });
  }

  // ================================================================ إجراءات جماعية
  /**
   * إيقاف / تفعيل / تغيير شريحة لمجموعة تجار. كل تاجر بيتنفذ لوحده (وبيتسجل لوحده)،
   * والنتيجة بتقول مين اتنفذ ومين لأ وليه — تاجر واحد فيه مشكلة ما يوقفش الباقي.
   */
  async bulk(adminId: number, agentIds: number[], op: BulkAction, reason: string, meta: RequestMeta) {
    const ids = [...new Set(agentIds)];
    if (op.action === 'SET_TIER') {
      const t = await this.database.db.selectFrom('commission_tiers').select('id').where('id', '=', op.tierId).executeTakeFirst();
      if (!t) throw Errors.notFound('TIER');
    }
    const current = await this.database.db.selectFrom('agents').select(['id', 'status', 'tier_id']).where('id', 'in', ids).execute();
    const byId = new Map(current.map((a) => [a.id, a]));
    const results: { id: number; ok: boolean; code?: string; message?: string }[] = [];
    for (const id of ids) {
      const a = byId.get(id);
      if (!a) { results.push({ id, ok: false, code: 'NOT_FOUND', message: 'التاجر مش موجود' }); continue; }
      // اللي حالته أصلًا زي المطلوب بيتعدّى من غير ما يتسجل تعديل فاضي
      if ((op.action === 'SUSPEND' && a.status === 'SUSPENDED') || (op.action === 'ACTIVATE' && a.status === 'ACTIVE')
        || (op.action === 'SET_TIER' && a.tier_id === op.tierId)) {
        results.push({ id, ok: true, code: 'UNCHANGED' });
        continue;
      }
      if (op.action === 'ACTIVATE' && a.status !== 'SUSPENDED') {
        results.push({ id, ok: false, code: 'NOT_SUSPENDED', message: 'التفعيل الجماعي للتجار الموقوفين بس' });
        continue;
      }
      try {
        const patch = op.action === 'SET_TIER' ? { tierId: op.tierId } : { status: op.action === 'SUSPEND' ? 'SUSPENDED' as const : 'ACTIVE' as const };
        await this.agents.update(adminId, id, patch, meta);
        results.push({ id, ok: true });
      } catch (e) {
        if (e instanceof AppError) results.push({ id, ok: false, code: e.code, message: e.messageAr });
        else throw e;
      }
    }
    await this.audit.log({
      actorType: 'ADMIN', actorId: adminId, action: 'agent.bulk', meta,
      data: { ...op, reason, total: ids.length, done: results.filter((r) => r.ok).length },
    });
    return { results, done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
  }

  // ================================================================ الشرائح
  async tiers() {
    const db = this.database.db;
    const [tiers, counts, comms] = await Promise.all([
      db.selectFrom('commission_tiers').select(['id', 'code', 'name_ar', 'created_at']).orderBy('id').execute(),
      db.selectFrom('agents').select(['tier_id']).select((eb) => eb.fn.countAll<number>().as('n')).where('status', '!=', 'CLOSED').groupBy('tier_id').execute(),
      db.selectFrom('tier_commissions').select(['tier_id']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy('tier_id').execute(),
    ]);
    const agentsBy = new Map(counts.map((c) => [c.tier_id, Number(c.n)]));
    const commsBy = new Map(comms.map((c) => [c.tier_id, Number(c.n)]));
    return tiers.map((t) => ({ ...t, agents: agentsBy.get(t.id) ?? 0, services: commsBy.get(t.id) ?? 0 }));
  }

  /** شريحة جديدة — ممكن تبدأ بنسخة من عمولات شريحة موجودة بدل ما تبدأ فاضية */
  async createTier(adminId: number, input: { code: string; nameAr: string; copyFromTierId?: number }, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        if (input.copyFromTierId) {
          const src = await trx.selectFrom('commission_tiers').select('id').where('id', '=', input.copyFromTierId).executeTakeFirst();
          if (!src) throw Errors.notFound('TIER');
        }
        const r = await trx.insertInto('commission_tiers').values({ code: input.code, name_ar: input.nameAr }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        let copied = 0;
        if (input.copyFromTierId) {
          const res = await sql`INSERT INTO tier_commissions (tier_id, service_id, agent_bp, agent_fixed)
            SELECT ${id}, service_id, agent_bp, agent_fixed FROM tier_commissions WHERE tier_id = ${input.copyFromTierId}`.execute(trx);
          copied = Number(res.numAffectedRows ?? 0);
        }
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'tier.create', targetType: 'tier', targetId: id, meta, data: { code: input.code, copyFrom: input.copyFromTierId ?? null, copied } }, trx);
        return { id, copied };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود الشريحة مستخدم قبل كده');
      throw e;
    }
  }

  async renameTier(adminId: number, id: number, nameAr: string, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const r = await trx.updateTable('commission_tiers').set({ name_ar: nameAr }).where('id', '=', id).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) {
        const exists = await trx.selectFrom('commission_tiers').select('id').where('id', '=', id).executeTakeFirst();
        if (!exists) throw Errors.notFound('TIER');
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'tier.rename', targetType: 'tier', targetId: id, meta, data: { nameAr } }, trx);
    });
  }
}
