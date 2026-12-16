import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database } from '../../common/db/database';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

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
        .select(['s.id', 's.code', 's.name_ar', 's.kind', 's.requires_inquiry', 's.min_amount', 's.max_amount', 's.customer_fee', 's.status', 'c.name_ar as category'])
        .orderBy('c.sort_order').orderBy('s.sort_order').execute(),
      this.database.db.selectFrom('provider_services as ps').innerJoin('providers as p', 'p.id', 'ps.provider_id')
        .select(['ps.id', 'ps.service_id', 'p.name as provider', 'ps.provider_service_code', 'ps.commission_bp', 'ps.commission_fixed', 'ps.priority', 'ps.status'])
        .execute(),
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

  async updateService(adminId: number, id: number, patch: { status?: 'ACTIVE' | 'DISABLED'; minAmount?: number; maxAmount?: number; customerFee?: number }, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const s = await trx.selectFrom('services').select(['min_amount', 'max_amount']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!s) throw Errors.notFound('SERVICE');
      const min = patch.minAmount ?? Number(s.min_amount);
      const max = patch.maxAmount ?? Number(s.max_amount);
      if (min <= 0 || min > max) throw Errors.badRequest('INVALID_RANGE', 'الحد الأدنى لازم يكون أقل من الحد الأقصى');
      await trx.updateTable('services').set({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.customerFee != null ? { customer_fee: patch.customerFee } : {}),
        min_amount: min, max_amount: max,
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'service.update', targetType: 'service', targetId: id, meta, data: { ...patch } }, trx);
    });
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
