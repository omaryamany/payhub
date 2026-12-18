import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database, isDuplicateKey, type Executor } from '../../common/db/database';
import { AppError, Errors } from '../../common/errors/errors';
import { sniffDocumentType } from '../agents/agent-controls.service';
import type { RequestMeta } from '../../common/http/request-meta';
import { loadFeeLines, type FeeLine } from './fees';

export type Pricing = 'RANGE' | 'PRODUCTS';
export interface ServicePatch {
  status?: 'ACTIVE' | 'DISABLED'; minAmount?: number; maxAmount?: number;
  nameAr?: string; nameEn?: string; descriptionAr?: string | null; inputLabelAr?: string; inputRegex?: string; sortOrder?: number;
  requiresInquiry?: boolean; categoryId?: number; pricing?: Pricing;
}
export interface NewService {
  code: string; categoryId: number; nameAr: string; nameEn: string; descriptionAr?: string; kind: 'TOPUP' | 'BILL' | 'VOUCHER';
  pricing: Pricing; requiresInquiry: boolean; inputLabelAr: string; inputRegex: string; minAmount?: number; maxAmount?: number;
  sortOrder: number;
}
export interface RouteInput {
  providerId: number; providerServiceCode: string; commissionBp: number; commissionFixed: number; priority: number; status: 'ACTIVE' | 'DISABLED';
}
export interface CategoryInput { code: string; parentId?: number | null; nameAr: string; nameEn: string; descriptionAr?: string; icon?: string; sortOrder: number }
export interface CategoryPatch { parentId?: number | null; nameAr?: string; nameEn?: string; descriptionAr?: string | null; icon?: string | null; sortOrder?: number; isActive?: boolean }
export interface ProductInput { code: string; nameAr: string; nameEn: string; descriptionAr?: string; price: number; sortOrder: number }
export interface ProductPatch { nameAr?: string; nameEn?: string; descriptionAr?: string | null; price?: number; sortOrder?: number; status?: 'ACTIVE' | 'DISABLED' }

/** أقصى عمق للكتالوج: قسم ← قسم فرعي ← قسم فرعي تاني */
export const MAX_CATEGORY_DEPTH = 3;
/** حدود المبلغ لخدمات الفئات الثابتة: السعر بييجي من الفئة، والحد الفعلي هو حد الوكيل للعملية */
const PRODUCTS_RANGE = { min: 1, max: 100_000_000 };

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

function assertPricingRules(kind: string, pricing: Pricing, requiresInquiry: boolean) {
  if (kind === 'VOUCHER' && pricing !== 'PRODUCTS') {
    throw Errors.badRequest('VOUCHER_NEEDS_PRODUCTS', 'الكروت لازم تتباع بفئات ثابتة (اختار "فئات ثابتة")');
  }
  if (pricing === 'PRODUCTS' && requiresInquiry) {
    throw Errors.badRequest('PRODUCTS_NO_INQUIRY', 'خدمة الفئات الثابتة ما ينفعش يبقى ليها استعلام — الاستعلام للفواتير بس');
  }
}

/** اللوجو: صورة PNG / JPG / WEBP بس (SVG ممنوع — ممكن يبقى فيه سكريبت)، لحد 256 كيلو */
export const MAX_LOGO_BYTES = 256 * 1024;
export type LogoOwner = 'CATEGORY' | 'SERVICE';

interface CatRow { id: number; parent_id: number | null; code: string; name_ar: string; icon: string | null; description_ar: string | null; sort_order: number; is_active: boolean }

@Injectable()
export class CatalogService {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  // ================================================================ agent
  /**
   * كتالوج تطبيق الوكيل:
   *  - items: الأقسام اللي فيها خدمات (قايمة مسطحة بترتيب الشجرة — متوافقة مع الإصدارات القديمة)
   *  - tree:  نفس الأقسام كشجرة (قسم ← أقسام فرعية) للتصفح
   * الخدمة بتظهر لو هي شغالة، وكل الأقسام اللي فوقها شغالة، وليها مزود شغال،
   * ولو بفئات ثابتة: لازم يبقى ليها فئة واحدة شغالة على الأقل.
   */
  async forAgent(agentId: number) {
    const db = this.database.db;
    const [cats, rows, products, logos] = await Promise.all([
      db.selectFrom('service_categories')
        .select(['id', 'parent_id', 'code', 'name_ar', 'icon', 'description_ar', 'sort_order', 'is_active'])
        .orderBy('sort_order').orderBy('id').execute(),
      db.selectFrom('services as s')
        .innerJoin('agents as a', (j) => j.on('a.id', '=', agentId))
        .leftJoin('tier_commissions as tc', (j) => j.onRef('tc.service_id', '=', 's.id').onRef('tc.tier_id', '=', 'a.tier_id'))
        .leftJoin('agent_service_overrides as o', (j) => j.onRef('o.service_id', '=', 's.id').on('o.agent_id', '=', agentId))
        .select([
          's.id', 's.category_id', 's.code', 's.name_ar', 's.description_ar', 's.kind', 's.pricing', 's.requires_inquiry', 's.input_label_ar',
          's.input_regex', 's.min_amount', 's.max_amount', 's.customer_fee', 's.sort_order', 'tc.agent_bp', 'tc.agent_fixed',
          'o.agent_bp as custom_bp', 'o.agent_fixed as custom_fixed',
        ])
        .where('s.status', '=', 'ACTIVE')
        // الخدمات المقفولة على الوكيل ده ما بتظهرلوش أصلًا
        .where((eb) => eb.or([eb('o.is_blocked', 'is', null), eb('o.is_blocked', '=', false)]))
        .where((eb) => eb.exists(
          eb.selectFrom('provider_services as ps').innerJoin('providers as p', 'p.id', 'ps.provider_id')
            .select('ps.id').whereRef('ps.service_id', '=', 's.id').where('ps.status', '=', 'ACTIVE').where('p.status', '=', 'ACTIVE'),
        ))
        .orderBy('s.sort_order').orderBy('s.id')
        .execute(),
      db.selectFrom('service_products').select(['service_id', 'code', 'name_ar', 'description_ar', 'price'])
        .where('status', '=', 'ACTIVE').orderBy('sort_order').orderBy('price').execute(),
      this.logoMap(),
    ]);
    const fees = await loadFeeLines(db, rows.map((r) => r.id));

    const byId = new Map(cats.map((c) => [c.id, { ...c, is_active: Boolean(c.is_active) } as CatRow]));
    const visible = (id: number): boolean => {
      for (let c = byId.get(id), n = 0; c && n <= MAX_CATEGORY_DEPTH; c = c.parent_id ? byId.get(c.parent_id) : undefined, n++) {
        if (!c.is_active) return false;
      }
      return true;
    };
    const productsBy = new Map<number, { code: string; name: string; description: string | null; price: number }[]>();
    for (const p of products) {
      if (!productsBy.has(p.service_id)) productsBy.set(p.service_id, []);
      productsBy.get(p.service_id)!.push({ code: p.code, name: p.name_ar, description: p.description_ar, price: Number(p.price) });
    }

    const servicesBy = new Map<number, unknown[]>();
    for (const r of rows) {
      if (!visible(r.category_id)) continue;
      const prods = r.pricing === 'PRODUCTS' ? productsBy.get(r.id) ?? [] : undefined;
      if (prods && prods.length === 0) continue;
      if (!servicesBy.has(r.category_id)) servicesBy.set(r.category_id, []);
      servicesBy.get(r.category_id)!.push({
        code: r.code, name: r.name_ar, description: r.description_ar, kind: r.kind, pricing: r.pricing, logo: logos.get(`SERVICE:${r.id}`) ?? null,
        requiresInquiry: Boolean(r.requires_inquiry), inputLabel: r.input_label_ar, inputRegex: r.input_regex,
        minAmount: Number(r.min_amount), maxAmount: Number(r.max_amount),
        // الرسوم على العميل بنودها (نسبة و/أو ثابت) — التطبيق بيحسب بنفس معادلة computeFees
        fees: fees.get(r.id) ?? [],
        // للإصدارات القديمة من التطبيق: الجزء الثابت بس
        fee: (fees.get(r.id) ?? []).reduce((t, f) => t + f.fixed, 0),
        commission: r.custom_bp != null
          ? { bp: r.custom_bp, fixed: Number(r.custom_fixed ?? 0) }
          : { bp: r.agent_bp ?? 0, fixed: Number(r.agent_fixed ?? 0) },
        ...(prods ? { products: prods } : {}),
      });
    }

    type Node = { code: string; name: string; icon: string | null; logo: string | null; description: string | null; parent: string | null; services: unknown[]; children: Node[] };
    const childrenOf = (parentId: number | null) => cats.filter((c) => c.parent_id === parentId);
    const build = (c: (typeof cats)[number], depth: number): Node | null => {
      if (!c.is_active || depth > MAX_CATEGORY_DEPTH) return null;
      const children = childrenOf(c.id).map((x) => build(x, depth + 1)).filter((x): x is Node => !!x);
      const services = servicesBy.get(c.id) ?? [];
      if (!services.length && !children.length) return null;
      const parent = c.parent_id ? byId.get(c.parent_id)?.code ?? null : null;
      return { code: c.code, name: c.name_ar, icon: c.icon, logo: logos.get(`CATEGORY:${c.id}`) ?? null, description: c.description_ar, parent, services, children };
    };
    const tree = childrenOf(null).map((c) => build(c, 1)).filter((x): x is Node => !!x);
    const items: Omit<Node, 'children'>[] = [];
    const flatten = (n: Node) => {
      if (n.services.length) items.push({ code: n.code, name: n.name, icon: n.icon, logo: n.logo, description: n.description, parent: n.parent, services: n.services });
      n.children.forEach(flatten);
    };
    tree.forEach(flatten);
    return { items, tree };
  }

  // ================================================================ admin: services
  async adminList() {
    const db = this.database.db;
    const [services, mappings, tiers, products, providerCodes] = await Promise.all([
      db.selectFrom('services as s').innerJoin('service_categories as c', 'c.id', 's.category_id')
        .select(['s.id', 's.code', 's.name_ar', 's.name_en', 's.description_ar', 's.kind', 's.pricing', 's.requires_inquiry', 's.input_label_ar',
          's.input_regex', 's.min_amount', 's.max_amount', 's.customer_fee', 's.status', 's.sort_order', 's.category_id', 'c.name_ar as category'])
        .orderBy('c.sort_order').orderBy('s.sort_order').orderBy('s.id').execute(),
      db.selectFrom('provider_services as ps').innerJoin('providers as p', 'p.id', 'ps.provider_id')
        .select(['ps.id', 'ps.service_id', 'ps.provider_id', 'p.name as provider', 'ps.provider_service_code', 'ps.commission_bp', 'ps.commission_fixed', 'ps.priority', 'ps.status'])
        .orderBy('ps.priority').execute(),
      db.selectFrom('tier_commissions as tc').innerJoin('commission_tiers as t', 't.id', 'tc.tier_id')
        .select(['tc.tier_id', 't.name_ar as tier', 'tc.service_id', 'tc.agent_bp', 'tc.agent_fixed']).execute(),
      db.selectFrom('service_products').selectAll().orderBy('sort_order').orderBy('price').execute(),
      db.selectFrom('provider_products').selectAll().execute(),
    ]);
    const logos = await this.logoMap();
    const feeRows = await db.selectFrom('service_fees').select(['id', 'service_id', 'name_ar', 'kind', 'fee_bp', 'fee_fixed', 'sort_order'])
      .where('is_active', '=', true).orderBy('sort_order').orderBy('id').execute();
    // عدد مرات بيع كل فئة آخر 30 يوم — بيساعد في ترتيب الفئات
    const sold = await db.selectFrom('transactions').select(['product_id']).select((eb) => eb.fn.countAll<number>().as('n'))
      .where('product_id', 'is not', null).where('status', '=', 'SUCCESS').where('created_at', '>=', new Date(Date.now() - 30 * 86_400_000))
      .groupBy('product_id').execute();
    const soldBy = new Map(sold.map((s) => [s.product_id, Number(s.n)]));
    return services.map((s) => ({
      ...s,
      min_amount: Number(s.min_amount), max_amount: Number(s.max_amount), customer_fee: Number(s.customer_fee),
      requires_inquiry: Boolean(s.requires_inquiry),
      logo: logos.get(`SERVICE:${s.id}`) ?? null,
      providers: mappings.filter((m) => m.service_id === s.id).map((m) => ({ ...m, commission_fixed: Number(m.commission_fixed) })),
      tiers: tiers.filter((t) => t.service_id === s.id).map((t) => ({ ...t, agent_fixed: Number(t.agent_fixed) })),
      fees: feeRows.filter((f) => f.service_id === s.id).map((f) => ({ id: f.id, name_ar: f.name_ar, kind: f.kind, fee_bp: f.fee_bp, fee_fixed: Number(f.fee_fixed) })),
      products: products.filter((p) => p.service_id === s.id).map((p) => ({
        id: p.id, code: p.code, name_ar: p.name_ar, name_en: p.name_en, description_ar: p.description_ar, price: Number(p.price),
        status: p.status, sort_order: p.sort_order, sold30d: soldBy.get(p.id) ?? 0,
        providerCodes: providerCodes.filter((c) => c.product_id === p.id && c.provider_product_code)
          .map((c) => ({ providerId: c.provider_id, code: c.provider_product_code! })),
      })),
    }));
  }

  async updateService(adminId: number, id: number, patch: ServicePatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const s = await trx.selectFrom('services').select(['min_amount', 'max_amount', 'kind', 'pricing', 'requires_inquiry'])
        .where('id', '=', id).forUpdate().executeTakeFirst();
      if (!s) throw Errors.notFound('SERVICE');
      const pricing = patch.pricing ?? s.pricing;
      assertPricingRules(s.kind, pricing, patch.requiresInquiry ?? Boolean(s.requires_inquiry));
      const range = pricing === 'PRODUCTS' && patch.pricing === 'PRODUCTS' && s.pricing !== 'PRODUCTS'
        ? PRODUCTS_RANGE
        : { min: patch.minAmount ?? Number(s.min_amount), max: patch.maxAmount ?? Number(s.max_amount) };
      if (range.min <= 0 || range.min > range.max) throw Errors.badRequest('INVALID_RANGE', 'الحد الأدنى لازم يكون أقل من الحد الأقصى');
      if (patch.inputRegex != null) assertSafeRegex(patch.inputRegex);
      if (patch.categoryId != null) await this.assertCategory(trx, patch.categoryId);
      await trx.updateTable('services').set({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.nameAr != null ? { name_ar: patch.nameAr } : {}),
        ...(patch.nameEn != null ? { name_en: patch.nameEn } : {}),
        ...(patch.descriptionAr !== undefined ? { description_ar: patch.descriptionAr || null } : {}),
        ...(patch.inputLabelAr != null ? { input_label_ar: patch.inputLabelAr } : {}),
        ...(patch.inputRegex != null ? { input_regex: patch.inputRegex } : {}),
        ...(patch.sortOrder != null ? { sort_order: patch.sortOrder } : {}),
        ...(patch.requiresInquiry != null ? { requires_inquiry: patch.requiresInquiry } : {}),
        ...(patch.categoryId != null ? { category_id: patch.categoryId } : {}),
        ...(patch.pricing ? { pricing: patch.pricing } : {}),
        min_amount: range.min, max_amount: range.max,
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.update', targetType: 'service', targetId: id, meta, data: { ...patch } }, trx);
    });
  }

  async createService(adminId: number, input: NewService, meta: RequestMeta) {
    assertSafeRegex(input.inputRegex);
    assertPricingRules(input.kind, input.pricing, input.requiresInquiry);
    const range = input.pricing === 'PRODUCTS'
      ? PRODUCTS_RANGE
      : { min: input.minAmount ?? 0, max: input.maxAmount ?? 0 };
    if (range.min <= 0 || range.min > range.max) throw Errors.badRequest('INVALID_RANGE', 'الحد الأدنى لازم يكون أقل من الحد الأقصى');
    try {
      return await this.database.tx(async (trx) => {
        await this.assertCategory(trx, input.categoryId);
        const r = await trx.insertInto('services').values({
          code: input.code, category_id: input.categoryId, name_ar: input.nameAr, name_en: input.nameEn,
          description_ar: input.descriptionAr || null, kind: input.kind, pricing: input.pricing,
          requires_inquiry: input.requiresInquiry, input_label_ar: input.inputLabelAr, input_regex: input.inputRegex,
          min_amount: range.min, max_amount: range.max, customer_fee: 0,
          // الخدمة الجديدة بتبدأ موقوفة لحد ما يتضاف لها مزود وعمولات (وفئات لو بفئات ثابتة)
          status: 'DISABLED', sort_order: input.sortOrder,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.create', targetType: 'service', targetId: id, meta, data: { code: input.code, pricing: input.pricing } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود الخدمة مستخدم قبل كده');
      throw e;
    }
  }

  // ================================================================ admin: الرسوم على العميل
  /**
   * بنود الرسوم على العميل لخدمة (بتستبدل البنود الحالية كلها).
   * البند القديم ما بيتمسحش: بيتقفل (is_active = 0) والعمليات القديمة محتفظة بالرسوم اللي اتحسبت وقتها.
   */
  async setFees(adminId: number, serviceId: number, lines: FeeLine[], meta: RequestMeta) {
    for (const l of lines) {
      if (l.bp <= 0 && l.fixed <= 0) throw Errors.badRequest('INVALID_FEE', `البند "${l.name}" قيمته صفر`);
    }
    await this.database.tx(async (trx) => {
      const s = await trx.selectFrom('services').select('id').where('id', '=', serviceId).forUpdate().executeTakeFirst();
      if (!s) throw Errors.notFound('SERVICE');
      await trx.updateTable('service_fees').set({ is_active: false }).where('service_id', '=', serviceId).where('is_active', '=', true).execute();
      for (const [i, l] of lines.entries()) {
        await trx.insertInto('service_fees').values({
          service_id: serviceId, name_ar: l.name, kind: l.kind, fee_bp: l.bp, fee_fixed: l.fixed, sort_order: (i + 1) * 10, created_by: adminId,
        }).execute();
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.fees_update', targetType: 'service', targetId: serviceId, meta, data: { lines } }, trx);
    });
  }

  // ================================================================ admin: الترتيب بالسحب
  /**
   * ترتيب جديد لأقسام نفس الأب، أو خدمات نفس القسم، أو فئات نفس الخدمة.
   * الترتيب بيتحفظ 10، 20، 30… (عشان أي إضافة يدوية بعدين تتحط في النص).
   */
  async reorder(adminId: number, type: 'categories' | 'services' | 'products', ids: number[], meta: RequestMeta) {
    if (new Set(ids).size !== ids.length) throw Errors.badRequest('DUPLICATE_IDS', 'فيه عناصر متكررة');
    await this.database.tx(async (trx) => {
      const rows: { id: number; grp: number | null }[] =
        type === 'categories'
          ? await trx.selectFrom('service_categories').select(['id', 'parent_id as grp']).where('id', 'in', ids).forUpdate().execute()
          : type === 'services'
            ? await trx.selectFrom('services').select(['id', 'category_id as grp']).where('id', 'in', ids).forUpdate().execute()
            : await trx.selectFrom('service_products').select(['id', 'service_id as grp']).where('id', 'in', ids).forUpdate().execute();
      if (rows.length !== ids.length) throw Errors.notFound(type === 'categories' ? 'CATEGORY' : type === 'services' ? 'SERVICE' : 'PRODUCT');
      if (new Set(rows.map((r) => r.grp ?? 0)).size !== 1) {
        throw Errors.badRequest('MIXED_GROUPS', 'الترتيب لازم يكون جوه نفس القسم');
      }
      for (const [i, id] of ids.entries()) {
        const sort = (i + 1) * 10;
        if (type === 'categories') await trx.updateTable('service_categories').set({ sort_order: sort }).where('id', '=', id).execute();
        else if (type === 'services') await trx.updateTable('services').set({ sort_order: sort }).where('id', '=', id).execute();
        else await trx.updateTable('service_products').set({ sort_order: sort }).where('id', '=', id).execute();
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'catalog.reorder', targetType: type, meta, data: { ids } }, trx);
    });
  }

  // ================================================================ admin: products (الفئات)
  async createProduct(adminId: number, serviceId: number, input: ProductInput, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        const s = await trx.selectFrom('services').select(['id', 'pricing']).where('id', '=', serviceId).executeTakeFirst();
        if (!s) throw Errors.notFound('SERVICE');
        if (s.pricing !== 'PRODUCTS') throw Errors.badRequest('SERVICE_NOT_PRODUCTS', 'الخدمة دي بمبلغ مفتوح — غيّر طريقة التسعير لـ "فئات ثابتة" الأول');
        const r = await trx.insertInto('service_products').values({
          service_id: serviceId, code: input.code, name_ar: input.nameAr, name_en: input.nameEn, description_ar: input.descriptionAr || null,
          price: input.price, status: 'ACTIVE', sort_order: input.sortOrder,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'product.create', targetType: 'product', targetId: id, meta, data: { serviceId, code: input.code, price: input.price } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود الفئة مستخدم قبل كده في نفس الخدمة');
      throw e;
    }
  }

  async updateProduct(adminId: number, id: number, p: ProductPatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const exists = await trx.selectFrom('service_products').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!exists) throw Errors.notFound('PRODUCT');
      await trx.updateTable('service_products').set({
        ...(p.nameAr != null ? { name_ar: p.nameAr } : {}),
        ...(p.nameEn != null ? { name_en: p.nameEn } : {}),
        ...(p.descriptionAr !== undefined ? { description_ar: p.descriptionAr || null } : {}),
        ...(p.price != null ? { price: p.price } : {}),
        ...(p.sortOrder != null ? { sort_order: p.sortOrder } : {}),
        ...(p.status ? { status: p.status } : {}),
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'product.update', targetType: 'product', targetId: id, meta, data: { ...p } }, trx);
    });
  }

  /** كود الفئة عند مزود معين (null = نفس كود الفئة عندنا) */
  async setProviderProductCode(adminId: number, productId: number, providerId: number, code: string | null, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const p = await trx.selectFrom('service_products').select(['service_id']).where('id', '=', productId).executeTakeFirst();
      if (!p) throw Errors.notFound('PRODUCT');
      const route = await trx.selectFrom('provider_services').select('id').where('service_id', '=', p.service_id).where('provider_id', '=', providerId).executeTakeFirst();
      if (!route) throw Errors.badRequest('NOT_ROUTED', 'المزود ده مش مربوط بالخدمة');
      await trx.insertInto('provider_products').values({ provider_id: providerId, product_id: productId, provider_product_code: code })
        .onDuplicateKeyUpdate({ provider_product_code: code }).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'product.provider_code', targetType: 'product', targetId: productId, meta, data: { providerId, code } }, trx);
    });
  }

  // ================================================================ اللوجوهات
  /** "CATEGORY:12" → بصمة اللوجو الحالي (hex) — الرابط: /api/catalog-logos/<hex> */
  private async logoMap(): Promise<Map<string, string>> {
    const rows = await this.database.db.selectFrom('catalog_logos').select(['owner_type', 'owner_id', 'sha256'])
      .where('is_active', '=', true).execute();
    return new Map(rows.map((r) => [`${r.owner_type}:${r.owner_id}`, Buffer.from(r.sha256).toString('hex')]));
  }

  async setLogo(adminId: number, owner: LogoOwner, ownerId: number, contentBase64: string, meta: RequestMeta) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64) || contentBase64.length % 4 !== 0) throw Errors.badRequest('INVALID_FILE', 'الصورة مش مقروءة');
    const bytes = Buffer.from(contentBase64, 'base64');
    if (bytes.length === 0) throw Errors.badRequest('INVALID_FILE', 'الصورة فاضية');
    if (bytes.length > MAX_LOGO_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'أقصى حجم للوجو 256 كيلوبايت');
    const mime = sniffDocumentType(bytes);
    if (!mime || mime === 'application/pdf') throw Errors.badRequest('UNSUPPORTED_FILE', 'اللوجو لازم يكون صورة PNG أو JPG أو WEBP');
    const sha = createHash('sha256').update(bytes).digest();
    await this.database.tx(async (trx) => {
      const table = owner === 'CATEGORY' ? 'service_categories' : 'services';
      const exists = await trx.selectFrom(table).select('id').where('id', '=', ownerId).forUpdate().executeTakeFirst();
      if (!exists) throw Errors.notFound(owner === 'CATEGORY' ? 'CATEGORY' : 'SERVICE');
      await trx.updateTable('catalog_logos').set({ is_active: false })
        .where('owner_type', '=', owner).where('owner_id', '=', ownerId).where('is_active', '=', true).execute();
      await trx.insertInto('catalog_logos').values({
        owner_type: owner, owner_id: ownerId, mime, size_bytes: bytes.length, sha256: sha, content: bytes, is_active: true, created_by: adminId,
      }).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'catalog.logo_set', targetType: owner.toLowerCase(), targetId: ownerId, meta, data: { mime, size: bytes.length } }, trx);
    });
    return { logo: sha.toString('hex') };
  }

  async removeLogo(adminId: number, owner: LogoOwner, ownerId: number, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const r = await trx.updateTable('catalog_logos').set({ is_active: false })
        .where('owner_type', '=', owner).where('owner_id', '=', ownerId).where('is_active', '=', true).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('LOGO');
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'catalog.logo_removed', targetType: owner.toLowerCase(), targetId: ownerId, meta }, trx);
    });
  }

  /** الصورة بالبصمة — اللوجوهات عامة (مش بيانات سرية)، والرابط ثابت لأن البصمة بتتغير مع الصورة */
  async readLogo(hex: string) {
    if (!/^[0-9a-f]{64}$/.test(hex)) return null;
    return this.database.db.selectFrom('catalog_logos').select(['mime', 'content'])
      .where('sha256', '=', Buffer.from(hex, 'hex')).orderBy('id', 'desc').limit(1).executeTakeFirst();
  }

  // ================================================================ admin: categories (شجرة)
  async listCategories() {
    const db = this.database.db;
    const [rows, direct, logos] = await Promise.all([
      db.selectFrom('service_categories')
        .select(['id', 'parent_id', 'code', 'name_ar', 'name_en', 'description_ar', 'icon', 'sort_order', 'is_active'])
        .orderBy('sort_order').orderBy('id').execute(),
      db.selectFrom('services').select(['category_id', 'status']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy(['category_id', 'status']).execute(),
      this.logoMap(),
    ]);
    const count = (id: number, active?: boolean) => direct.filter((d) => d.category_id === id && (active == null || (d.status === 'ACTIVE') === active))
      .reduce((s, d) => s + Number(d.n), 0);
    return rows.map((r) => ({
      ...r, is_active: Boolean(r.is_active), services: count(r.id), activeServices: count(r.id, true), logo: logos.get(`CATEGORY:${r.id}`) ?? null,
    }));
  }

  async createCategory(adminId: number, input: CategoryInput, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        if (input.parentId != null) await this.assertParent(trx, null, input.parentId);
        const r = await trx.insertInto('service_categories').values({
          code: input.code, parent_id: input.parentId ?? null, name_ar: input.nameAr, name_en: input.nameEn,
          description_ar: input.descriptionAr || null, icon: input.icon ?? null, sort_order: input.sortOrder, is_active: true,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'category.create', targetType: 'category', targetId: id, meta, data: { code: input.code, parentId: input.parentId ?? null } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود القسم مستخدم قبل كده');
      throw e;
    }
  }

  async updateCategory(adminId: number, id: number, p: CategoryPatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const exists = await trx.selectFrom('service_categories').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!exists) throw Errors.notFound('CATEGORY');
      if (p.parentId != null) await this.assertParent(trx, id, p.parentId);
      await trx.updateTable('service_categories').set({
        ...(p.parentId !== undefined ? { parent_id: p.parentId } : {}),
        ...(p.nameAr != null ? { name_ar: p.nameAr } : {}),
        ...(p.nameEn != null ? { name_en: p.nameEn } : {}),
        ...(p.descriptionAr !== undefined ? { description_ar: p.descriptionAr || null } : {}),
        ...(p.icon !== undefined ? { icon: p.icon } : {}),
        ...(p.sortOrder != null ? { sort_order: p.sortOrder } : {}),
        ...(p.isActive != null ? { is_active: p.isActive } : {}),
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'category.update', targetType: 'category', targetId: id, meta, data: { ...p } }, trx);
    });
  }

  /**
   * قسم أب صالح: موجود، مش القسم نفسه ولا واحد من أولاده (عشان ما يحصلش لف)،
   * والعمق بعد النقل ما يزيدش عن MAX_CATEGORY_DEPTH.
   */
  private async assertParent(ex: Executor, selfId: number | null, parentId: number) {
    const all = await ex.selectFrom('service_categories').select(['id', 'parent_id']).execute();
    const parentOf = new Map(all.map((c) => [c.id, c.parent_id]));
    if (!parentOf.has(parentId)) throw Errors.notFound('CATEGORY');
    // عمق الأب من فوق
    let depth = 1;
    for (let cur: number | null | undefined = parentId; cur != null; cur = parentOf.get(cur)) {
      if (cur === selfId) throw Errors.badRequest('CATEGORY_CYCLE', 'ما ينفعش القسم يبقى جوه نفسه أو جوه قسم من أقسامه الفرعية');
      if (depth > MAX_CATEGORY_DEPTH + 1) break;
      depth++;
    }
    // ارتفاع القسم اللي بيتنقل (هو وأولاده)
    const height = (id: number): number => 1 + Math.max(0, ...all.filter((c) => c.parent_id === id).map((c) => height(c.id)));
    const total = (depth - 1) + (selfId != null ? height(selfId) : 1);
    if (total > MAX_CATEGORY_DEPTH) {
      throw Errors.badRequest('CATEGORY_TOO_DEEP', `أقصى عمق للكتالوج ${MAX_CATEGORY_DEPTH} مستويات (قسم ← فرعي ← فرعي)`);
    }
  }

  // ================================================================ routing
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
        const custom = await trx.selectFrom('agent_service_overrides').select(['agent_bp', 'agent_fixed'])
          .where('service_id', '=', serviceId).where('agent_bp', 'is not', null).execute();
        if (custom.some((t) => t.agent_bp! > input.commissionBp || Number(t.agent_fixed) > input.commissionFixed)) {
          throw Errors.badRequest('COMMISSION_TOO_LOW', 'عمولة المزود أقل من عمولة خاصة لوكيل على الخدمة دي — عدّل العمولات الخاصة الأول');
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
