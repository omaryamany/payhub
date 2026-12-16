import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database, isDuplicateKey, type Executor } from '../../common/db/database';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

export interface ServicePatch {
  status?: 'ACTIVE' | 'DISABLED'; minAmount?: number; maxAmount?: number; customerFee?: number;
  nameAr?: string; nameEn?: string; inputLabelAr?: string; inputRegex?: string; sortOrder?: number; requiresInquiry?: boolean; categoryId?: number;
}
export interface NewService {
  code: string; categoryId: number; nameAr: string; nameEn: string; kind: 'TOPUP' | 'BILL' | 'VOUCHER'; requiresInquiry: boolean;
  inputLabelAr: string; inputRegex: string; minAmount: number; maxAmount: number; customerFee: number; sortOrder: number;
}
export interface RouteInput {
  providerId: number; providerServiceCode: string; commissionBp: number; commissionFixed: number; priority: number; status: 'ACTIVE' | 'DISABLED';
}

/**
 * صيغة رقم الحساب/التليفون بيكتبها موظف، وبتتنفذ على السيرفر وفي التطبيق،
 * فلازم تبقى بسيطة ومقفولة: تبدأ بـ ^ وتنتهي بـ $، حروف محدودة،
 * ومن غير تكرار متداخل زي (a+)+ اللي ممكن يعلّق السيرفر (ReDoS).
 */
export function assertSafeRegex(re: string) {
  const bad = (m: string) => { throw Errors.badRequest('INVALID_REGEX', m); };
  if (re.length > 120) bad('الصيغة طويلة جدًا');
  if (!re.startsWith('^') || !re.endsWith('$')) bad('الصيغة لازم تبدأ بـ ^ وتنتهي بـ $');
  if (!/^[\^$[\]0-9A-Za-z\-{},|()?\\d]+$/.test(re)) bad('الصيغة فيها رموز غير مسموحة');
  if (/\)[+*{?]/.test(re) || /[+*]/.test(re)) bad('ممنوع + و * والتكرار على مجموعات — استخدم {min,max}');
  try { new RegExp(re); } catch { bad('الصيغة غير صحيحة'); }
}

@Injectable()
export class CatalogService {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  /** قائمة الخدمات لتطبيق الوكيل، مع عمولته حسب شريحته */
  async forAgent(agentId: number) {
    const rows = await this.database.db
      .selectFrom('services as s')
      .innerJoin('service_categories as c', 'c.id', 's.category_id')
      .innerJoin('agents as a', (j) => j.on('a.id', '=', agentId))
      .leftJoin('tier_commissions as tc', (j) => j.onRef('tc.service_id', '=', 's.id').onRef('tc.tier_id', '=', 'a.tier_id'))
      .select([
        'c.id as category_id', 'c.code as category_code', 'c.name_ar as category_name', 'c.icon', 'c.sort_order as csort',
        's.code', 's.name_ar', 's.kind', 's.requires_inquiry', 's.input_label_ar', 's.input_regex', 's.min_amount', 's.max_amount',
        's.customer_fee', 's.sort_order', 'tc.agent_bp', 'tc.agent_fixed',
      ])
      .where('s.status', '=', 'ACTIVE')
      .where('c.is_active', '=', true)
      .where((eb) => eb.exists(
        eb.selectFrom('provider_services as ps').innerJoin('providers as p', 'p.id', 'ps.provider_id')
          .select('ps.id').whereRef('ps.service_id', '=', 's.id').where('ps.status', '=', 'ACTIVE').where('p.status', '=', 'ACTIVE'),
      ))
      .orderBy('c.sort_order').orderBy('s.sort_order')
      .execute();

    const cats = new Map<number, { code: string; name: string; icon: string | null; services: unknown[] }>();
    for (const r of rows) {
      if (!cats.has(r.category_id)) cats.set(r.category_id, { code: r.category_code, name: r.category_name, icon: r.icon, services: [] });
      cats.get(r.category_id)!.services.push({
        code: r.code, name: r.name_ar, kind: r.kind, requiresInquiry: Boolean(r.requires_inquiry),
        inputLabel: r.input_label_ar, inputRegex: r.input_regex, minAmount: Number(r.min_amount), maxAmount: Number(r.max_amount),
        fee: Number(r.customer_fee), commission: { bp: r.agent_bp ?? 0, fixed: Number(r.agent_fixed ?? 0) },
      });
    }
    return { items: [...cats.values()] };
  }

  // ------------------------------------------------------------------ admin
  async adminList() {
    const [services, mappings, tiers] = await Promise.all([
      this.database.db.selectFrom('services as s').innerJoin('service_categories as c', 'c.id', 's.category_id')
        .select(['s.id', 's.code', 's.name_ar', 's.name_en', 's.kind', 's.requires_inquiry', 's.input_label_ar', 's.input_regex', 's.min_amount', 's.max_amount',
          's.customer_fee', 's.status', 's.sort_order', 's.category_id', 'c.name_ar as category'])
        .orderBy('c.sort_order').orderBy('s.sort_order').execute(),
      this.database.db.selectFrom('provider_services as ps').innerJoin('providers as p', 'p.id', 'ps.provider_id')
        .select(['ps.id', 'ps.service_id', 'ps.provider_id', 'p.name as provider', 'ps.provider_service_code', 'ps.commission_bp', 'ps.commission_fixed', 'ps.priority', 'ps.status'])
        .orderBy('ps.priority').execute(),
      this.database.db.selectFrom('tier_commissions as tc').innerJoin('commission_tiers as t', 't.id', 'tc.tier_id')
        .select(['tc.tier_id', 't.name_ar as tier', 'tc.service_id', 'tc.agent_bp', 'tc.agent_fixed']).execute(),
    ]);
    return services.map((s) => ({
      ...s,
      min_amount: Number(s.min_amount), max_amount: Number(s.max_amount), customer_fee: Number(s.customer_fee),
      requires_inquiry: Boolean(s.requires_inquiry),
      providers: mappings.filter((m) => m.service_id === s.id).map((m) => ({ ...m, commission_fixed: Number(m.commission_fixed) })),
      tiers: tiers.filter((t) => t.service_id === s.id).map((t) => ({ ...t, agent_fixed: Number(t.agent_fixed) })),
    }));
  }

  async updateService(adminId: number, id: number, patch: ServicePatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const s = await trx.selectFrom('services').select(['min_amount', 'max_amount']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!s) throw Errors.notFound('SERVICE');
      const min = patch.minAmount ?? Number(s.min_amount);
      const max = patch.maxAmount ?? Number(s.max_amount);
      if (min <= 0 || min > max) throw Errors.badRequest('INVALID_RANGE', 'الحد الأدنى لازم يكون أقل من الحد الأقصى');
      if (patch.inputRegex != null) assertSafeRegex(patch.inputRegex);
      if (patch.categoryId != null) await this.assertCategory(trx, patch.categoryId);
      await trx.updateTable('services').set({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.customerFee != null ? { customer_fee: patch.customerFee } : {}),
        ...(patch.nameAr != null ? { name_ar: patch.nameAr } : {}),
        ...(patch.nameEn != null ? { name_en: patch.nameEn } : {}),
        ...(patch.inputLabelAr != null ? { input_label_ar: patch.inputLabelAr } : {}),
        ...(patch.inputRegex != null ? { input_regex: patch.inputRegex } : {}),
        ...(patch.sortOrder != null ? { sort_order: patch.sortOrder } : {}),
        ...(patch.requiresInquiry != null ? { requires_inquiry: patch.requiresInquiry } : {}),
        ...(patch.categoryId != null ? { category_id: patch.categoryId } : {}),
        min_amount: min, max_amount: max,
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.update', targetType: 'service', targetId: id, meta, data: { ...patch } }, trx);
    });
  }

  async createService(adminId: number, input: NewService, meta: RequestMeta) {
    assertSafeRegex(input.inputRegex);
    if (input.minAmount > input.maxAmount) throw Errors.badRequest('INVALID_RANGE', 'الحد الأدنى لازم يكون أقل من الحد الأقصى');
    try {
      return await this.database.tx(async (trx) => {
        await this.assertCategory(trx, input.categoryId);
        const r = await trx.insertInto('services').values({
          code: input.code, category_id: input.categoryId, name_ar: input.nameAr, name_en: input.nameEn, kind: input.kind,
          requires_inquiry: input.requiresInquiry, input_label_ar: input.inputLabelAr, input_regex: input.inputRegex,
          min_amount: input.minAmount, max_amount: input.maxAmount, customer_fee: input.customerFee,
          // الخدمة الجديدة بتبدأ موقوفة لحد ما يتضاف لها مزود وعمولات
          status: 'DISABLED', sort_order: input.sortOrder,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.create', targetType: 'service', targetId: id, meta, data: { code: input.code } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود الخدمة مستخدم قبل كده');
      throw e;
    }
  }

  // --------------------------------------------------------------- categories
  async listCategories() {
    const rows = await this.database.db.selectFrom('service_categories as c')
      .select(['c.id', 'c.code', 'c.name_ar', 'c.name_en', 'c.icon', 'c.sort_order', 'c.is_active'])
      .select((eb) => eb.selectFrom('services as s').whereRef('s.category_id', '=', 'c.id').select(eb.fn.countAll<number>().as('n')).as('services'))
      .orderBy('c.sort_order').execute();
    return rows.map((r) => ({ ...r, is_active: Boolean(r.is_active), services: Number(r.services ?? 0) }));
  }

  async createCategory(adminId: number, input: { code: string; nameAr: string; nameEn: string; icon?: string; sortOrder: number }, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx.insertInto('service_categories').values({
          code: input.code, name_ar: input.nameAr, name_en: input.nameEn, icon: input.icon ?? null, sort_order: input.sortOrder, is_active: true,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'category.create', targetType: 'category', targetId: id, meta, data: { code: input.code } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود القسم مستخدم قبل كده');
      throw e;
    }
  }

  async updateCategory(adminId: number, id: number, p: { nameAr?: string; nameEn?: string; icon?: string | null; sortOrder?: number; isActive?: boolean }, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const exists = await trx.selectFrom('service_categories').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!exists) throw Errors.notFound('CATEGORY');
      await trx.updateTable('service_categories').set({
        ...(p.nameAr != null ? { name_ar: p.nameAr } : {}),
        ...(p.nameEn != null ? { name_en: p.nameEn } : {}),
        ...(p.icon !== undefined ? { icon: p.icon } : {}),
        ...(p.sortOrder != null ? { sort_order: p.sortOrder } : {}),
        ...(p.isActive != null ? { is_active: p.isActive } : {}),
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'category.update', targetType: 'category', targetId: id, meta, data: { ...p } }, trx);
    });
  }

  // ------------------------------------------------------------------ routing
  /**
   * ربط خدمة بمزود (أو تعديل الربط): كود الخدمة عند المزود + عمولتنا + الأولوية.
   * ممنوع عمولة المزود تبقى أقل من عمولة أي شريحة وكلاء على الخدمة (خسارة في كل عملية).
   */
  async upsertRoute(adminId: number, serviceId: number, input: RouteInput, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const [svc, prov] = await Promise.all([
        trx.selectFrom('services').select('id').where('id', '=', serviceId).executeTakeFirst(),
        trx.selectFrom('providers').select('id').where('id', '=', input.providerId).executeTakeFirst(),
      ]);
      if (!svc) throw Errors.notFound('SERVICE');
      if (!prov) throw Errors.notFound('PROVIDER');
      if (input.status === 'ACTIVE') {
        const tiers = await trx.selectFrom('tier_commissions').select(['agent_bp', 'agent_fixed']).where('service_id', '=', serviceId).execute();
        if (tiers.some((t) => t.agent_bp > input.commissionBp || Number(t.agent_fixed) > input.commissionFixed)) {
          throw Errors.badRequest('COMMISSION_TOO_LOW', 'عمولة المزود أقل من عمولة شريحة وكلاء على الخدمة دي — عدّل عمولات الشرائح الأول');
        }
      }
      const values = {
        provider_service_code: input.providerServiceCode, commission_bp: input.commissionBp,
        commission_fixed: input.commissionFixed, priority: input.priority, status: input.status,
      };
      await trx.insertInto('provider_services').values({ provider_id: input.providerId, service_id: serviceId, ...values })
        .onDuplicateKeyUpdate(values).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.route_upsert', targetType: 'service', targetId: serviceId, meta, data: { ...input } }, trx);
    });
  }

  private async assertCategory(ex: Executor, id: number) {
    const c = await ex.selectFrom('service_categories').select('id').where('id', '=', id).executeTakeFirst();
    if (!c) throw Errors.notFound('CATEGORY');
  }

  /**
   * تعديل عمولة الوكيل لشريحة: ممنوع تبقى أعلى من عمولة أي مزود للخدمة
   * (وإلا الشركة تخسر في كل عملية).
   */
  async setTierCommission(adminId: number, serviceId: number, tierId: number, agentBp: number, agentFixed: number, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const providers = await trx.selectFrom('provider_services').select(['commission_bp', 'commission_fixed'])
        .where('service_id', '=', serviceId).where('status', '=', 'ACTIVE').execute();
      const tooHigh = providers.some((p) => agentBp > p.commission_bp || agentFixed > Number(p.commission_fixed));
      if (tooHigh) throw Errors.badRequest('COMMISSION_TOO_HIGH', 'عمولة الوكيل أعلى من عمولة المزود');
      await trx.insertInto('tier_commissions').values({ tier_id: tierId, service_id: serviceId, agent_bp: agentBp, agent_fixed: agentFixed })
        .onDuplicateKeyUpdate({ agent_bp: agentBp, agent_fixed: agentFixed }).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'commission.tier_update', targetType: 'service', targetId: serviceId, meta, data: { tierId, agentBp, agentFixed } }, trx);
    });
  }
}
