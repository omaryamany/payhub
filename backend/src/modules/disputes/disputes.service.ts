import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database, isDuplicateKey, type Executor } from '../../common/db/database';
import type { ActorType, DisputeReason, DisputeStatus } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { AdjustmentsService } from '../adjustments/adjustments.service';

/** أقصى مدة لفتح شكوى على عملية */
export const DISPUTE_WINDOW_DAYS = 30;
const OPEN: DisputeStatus[] = ['OPEN', 'INVESTIGATING', 'REFUND_PENDING'];

export const REASON_AR: Record<DisputeReason, string> = {
  NOT_RECEIVED: 'العميل ما استلمش', WRONG_ACCOUNT: 'رقم غلط', WRONG_AMOUNT: 'مبلغ غلط', DUPLICATE: 'عملية مكررة', OTHER: 'سبب تاني',
};

/**
 * الشكاوى على العمليات الناجحة:
 *  - الوكيل (من التطبيق) أو الموظف (نيابة عنه) بيفتحها
 *  - موظف بيستلمها ويحقق، ويقفلها: رد مبلغ / من غير إجراء / رفض
 *  - رد المبلغ = طلب تسوية محفظة بموافقة موظف تاني (Maker-Checker). أول ما يتوافق عليه
 *    الشكوى بتتقفل تلقائي، ولو اترفض بترجع "تحت التحقيق"
 */
@Injectable()
export class DisputesService {
  constructor(
    private readonly database: Database,
    private readonly adjustments: AdjustmentsService,
    private readonly audit: AuditService,
  ) {}

  async open(
    by: { type: 'AGENT' | 'ADMIN'; id: number },
    input: { ref: string; reason: DisputeReason; description: string; agentId?: number },
    meta: RequestMeta,
  ) {
    const tx = await this.database.db.selectFrom('transactions').select(['id', 'agent_id', 'status', 'created_at'])
      .where('public_ref', '=', input.ref.trim().toUpperCase()).executeTakeFirst();
    // الوكيل يفتح على عملياته هو بس — ونفس الرد لو العملية مش بتاعته (ما نكشفش وجودها)
    if (!tx || (by.type === 'AGENT' && tx.agent_id !== by.id)) throw Errors.notFound('TRANSACTION');
    if (tx.status !== 'SUCCESS') {
      throw Errors.badRequest('DISPUTE_NOT_ALLOWED', tx.status === 'FAILED'
        ? 'العملية دي فشلت والمبلغ رجع للمحفظة تلقائي'
        : 'العملية لسه بتتراجع مع المزود — استنى نتيجتها');
    }
    if (Date.now() - tx.created_at.getTime() > DISPUTE_WINDOW_DAYS * 86_400_000) {
      throw Errors.badRequest('DISPUTE_EXPIRED', `الشكوى لازم تتفتح خلال ${DISPUTE_WINDOW_DAYS} يوم من العملية`);
    }
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx.insertInto('disputes').values({
          transaction_id: tx.id, agent_id: tx.agent_id, reason: input.reason, description: input.description,
          opened_by_type: by.type, opened_by_id: by.id,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.event(trx, id, by.type, by.id, 'OPENED', `${REASON_AR[input.reason]} — ${input.description}`);
        await this.audit.log({ actorType: by.type, actorId: by.id, action: 'dispute.open', targetType: 'dispute', targetId: id, meta, data: { transactionId: Number(tx.id), reason: input.reason } }, trx);
        return { id, status: 'OPEN' as const };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DISPUTE_EXISTS', 'فيه شكوى مفتوحة على العملية دي بالفعل');
      throw e;
    }
  }

  async list(q: { status?: DisputeStatus | 'ACTIVE'; agentId?: number; assignedTo?: number; page: number; pageSize: number }) {
    let query = this.database.db.selectFrom('disputes as d')
      .innerJoin('transactions as t', 't.id', 'd.transaction_id')
      .innerJoin('agents as a', 'a.id', 'd.agent_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .leftJoin('admin_users as u', 'u.id', 'd.assigned_to');
    if (q.status === 'ACTIVE') query = query.where('d.status', 'in', OPEN);
    else if (q.status) query = query.where('d.status', '=', q.status);
    if (q.agentId) query = query.where('d.agent_id', '=', q.agentId);
    if (q.assignedTo) query = query.where('d.assigned_to', '=', q.assignedTo);
    const [items, total, counts] = await Promise.all([
      query.select([
        'd.id', 'd.reason', 'd.description', 'd.status', 'd.outcome', 'd.opened_by_type', 'd.created_at', 'd.updated_at', 'd.resolved_at',
        't.id as transaction_id', 't.public_ref', 't.amount', 't.billing_account_masked', 's.name_ar as service',
        'a.id as agent_id', 'a.code as agent_code', 'a.shop_name', 'u.full_name as assigned_to_name',
      ]).orderBy('d.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
      this.database.db.selectFrom('disputes').select(['status']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy('status').execute(),
    ]);
    return {
      items: items.map((i) => ({ ...i, amount: Number(i.amount) })),
      total: Number(total.c),
      counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    };
  }

  async get(id: number) {
    const d = await this.database.db.selectFrom('disputes as d')
      .innerJoin('transactions as t', 't.id', 'd.transaction_id')
      .innerJoin('agents as a', 'a.id', 'd.agent_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .innerJoin('providers as p', 'p.id', 't.provider_id')
      .leftJoin('service_products as sp', 'sp.id', 't.product_id')
      .leftJoin('admin_users as u', 'u.id', 'd.assigned_to')
      .leftJoin('wallet_adjustments as w', 'w.id', 'd.adjustment_id')
      .select([
        'd.id', 'd.reason', 'd.description', 'd.status', 'd.outcome', 'd.opened_by_type', 'd.opened_by_id', 'd.assigned_to',
        'd.resolution_note', 'd.created_at', 'd.updated_at', 'd.resolved_at', 'd.adjustment_id', 'w.status as adjustment_status', 'w.amount as adjustment_amount',
        't.id as transaction_id', 't.public_ref', 't.status as tx_status', 't.amount', 't.customer_fee', 't.billing_account_masked',
        't.provider_ref', 't.created_at as tx_created_at', 's.name_ar as service', 'sp.name_ar as product', 'p.name as provider',
        'a.id as agent_id', 'a.code as agent_code', 'a.shop_name', 'u.full_name as assigned_to_name',
      ]).where('d.id', '=', id).executeTakeFirst();
    if (!d) throw Errors.notFound('DISPUTE');
    const events = await this.database.db.selectFrom('dispute_events as e')
      .leftJoin('admin_users as u', (j) => j.onRef('u.id', '=', 'e.actor_id').on('e.actor_type', '=', 'ADMIN'))
      .select(['e.id', 'e.actor_type', 'e.actor_id', 'e.action', 'e.note', 'e.created_at', 'u.full_name as actor_name'])
      .where('e.dispute_id', '=', id).orderBy('e.id').execute();
    return {
      ...d, amount: Number(d.amount), customer_fee: Number(d.customer_fee),
      adjustment_amount: d.adjustment_amount == null ? null : Number(d.adjustment_amount), events,
    };
  }

  /** الموظف بيستلم الشكوى ويبدأ يحقق */
  async take(adminId: number, id: number, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const d = await this.lock(trx, id);
      if (!['OPEN', 'INVESTIGATING'].includes(d.status)) throw Errors.conflict('DISPUTE_CLOSED', 'الشكوى مقفولة أو مستنية موافقة');
      await trx.updateTable('disputes').set({ status: 'INVESTIGATING', assigned_to: adminId }).where('id', '=', id).execute();
      await this.event(trx, id, 'ADMIN', adminId, 'ASSIGNED', null);
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'dispute.take', targetType: 'dispute', targetId: id, meta }, trx);
    });
  }

  async note(actor: { type: ActorType; id: number }, id: number, note: string, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      await this.lock(trx, id);
      await this.event(trx, id, actor.type, actor.id, 'NOTE', note);
      await this.audit.log({ actorType: actor.type, actorId: actor.id, action: 'dispute.note', targetType: 'dispute', targetId: id, meta }, trx);
    });
  }

  /**
   * قفل الشكوى:
   *  REFUND    → طلب تسوية CREDIT للوكيل (بالمبلغ المحدد، بحد أقصى المبلغ + الرسوم) — بيستنى موافقة موظف تاني
   *  NO_ACTION → اتحلت من غير فلوس (مثلًا الرصيد وصل فعلًا بعد التأكد من المزود)
   *  REJECT    → الشكوى مرفوضة
   */
  async resolve(adminId: number, id: number, input: { outcome: 'REFUND' | 'NO_ACTION' | 'REJECT'; note: string; amount?: number }, meta: RequestMeta) {
    const d = await this.database.db.selectFrom('disputes as d').innerJoin('transactions as t', 't.id', 'd.transaction_id')
      .select(['d.status', 'd.agent_id', 't.public_ref', 't.amount', 't.customer_fee']).where('d.id', '=', id).executeTakeFirst();
    if (!d) throw Errors.notFound('DISPUTE');
    if (!['OPEN', 'INVESTIGATING'].includes(d.status)) throw Errors.conflict('DISPUTE_CLOSED', 'الشكوى مقفولة أو مستنية موافقة');

    if (input.outcome === 'REFUND') {
      const max = Number(d.amount) + Number(d.customer_fee);
      const amount = input.amount ?? max;
      if (amount <= 0 || amount > max) throw Errors.badRequest('INVALID_AMOUNT', 'مبلغ الرد لازم يبقى أكبر من صفر ومش أكبر من مبلغ العملية');
      // طلب التسوية بيتسجل الأول (بالـ audit بتاعه)، وبعدين نربطه بالشكوى
      const adj = await this.adjustments.request(adminId, {
        agentId: d.agent_id, direction: 'CREDIT', amount, reason: `رد مبلغ - شكوى #${id} - ${input.note}`.slice(0, 255), transactionRef: d.public_ref,
      }, meta);
      await this.database.tx(async (trx) => {
        const cur = await this.lock(trx, id);
        if (!['OPEN', 'INVESTIGATING'].includes(cur.status)) throw Errors.conflict('DISPUTE_CLOSED', 'الشكوى اتقفلت من موظف تاني');
        await trx.updateTable('disputes').set({
          status: 'REFUND_PENDING', adjustment_id: adj.id, assigned_to: cur.assigned_to ?? adminId, resolution_note: input.note,
        }).where('id', '=', id).execute();
        await this.event(trx, id, 'ADMIN', adminId, 'REFUND_REQUESTED', `${(amount / 100).toFixed(2)} ج — ${input.note}`);
      });
      return { id, status: 'REFUND_PENDING' as const, adjustmentId: adj.id };
    }

    const status: DisputeStatus = input.outcome === 'REJECT' ? 'REJECTED' : 'RESOLVED';
    await this.database.tx(async (trx) => {
      const cur = await this.lock(trx, id);
      if (!['OPEN', 'INVESTIGATING'].includes(cur.status)) throw Errors.conflict('DISPUTE_CLOSED', 'الشكوى اتقفلت من موظف تاني');
      await trx.updateTable('disputes').set({
        status, outcome: input.outcome === 'NO_ACTION' ? 'NO_ACTION' : null, resolution_note: input.note,
        resolved_at: new Date(), assigned_to: cur.assigned_to ?? adminId,
      }).where('id', '=', id).execute();
      await this.event(trx, id, 'ADMIN', adminId, status, input.note);
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'dispute.resolve', targetType: 'dispute', targetId: id, meta, data: { outcome: input.outcome } }, trx);
    });
    return { id, status };
  }

  // ================================================================ agent
  async forAgent(agentId: number) {
    const rows = await this.database.db.selectFrom('disputes as d').innerJoin('transactions as t', 't.id', 'd.transaction_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .select(['d.id', 'd.reason', 'd.description', 'd.status', 'd.outcome', 'd.resolution_note', 'd.created_at', 'd.resolved_at',
        't.public_ref', 't.amount', 's.name_ar as service'])
      .where('d.agent_id', '=', agentId).orderBy('d.id', 'desc').limit(50).execute();
    return {
      items: rows.map((r) => ({
        id: r.id, ref: r.public_ref, service: r.service, amount: Number(r.amount), reason: r.reason, description: r.description,
        // الوكيل بيشوف 3 حالات بس
        status: r.status === 'RESOLVED' ? 'RESOLVED' : r.status === 'REJECTED' ? 'REJECTED' : 'IN_PROGRESS',
        refunded: r.outcome === 'REFUND', note: r.status === 'RESOLVED' || r.status === 'REJECTED' ? r.resolution_note : null,
        createdAt: r.created_at, resolvedAt: r.resolved_at,
      })),
    };
  }

  async activeCount() {
    const r = await this.database.db.selectFrom('disputes').select((eb) => eb.fn.countAll<number>().as('n'))
      .where('status', 'in', ['OPEN', 'INVESTIGATING']).executeTakeFirstOrThrow();
    return Number(r.n);
  }

  private async lock(trx: Executor, id: number) {
    const d = await trx.selectFrom('disputes').select(['id', 'status', 'assigned_to']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!d) throw Errors.notFound('DISPUTE');
    return d;
  }

  private async event(ex: Executor, disputeId: number, actorType: ActorType, actorId: number | null, action: string, note: string | null) {
    await ex.insertInto('dispute_events').values({ dispute_id: disputeId, actor_type: actorType, actor_id: actorId, action, note: note?.slice(0, 500) ?? null }).execute();
  }
}
