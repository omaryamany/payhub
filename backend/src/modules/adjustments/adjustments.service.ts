import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database } from '../../common/db/database';
import type { Decision } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { syncDisputeOnAdjustment } from '../disputes/dispute-sync';
import { agentWalletCode, LedgerService, SYS } from '../ledger/ledger.service';

export interface AdjustmentInput {
  agentId: number;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  reason: string;
  transactionRef?: string;
}

/**
 * تسويات المحافظ اليدوية (تصحيح خطأ، تعويض، استرداد...):
 *  - موظف يطلب، وموظف تاني لازم يوافق (Maker-Checker) — نفس الشخص ممنوع
 *  - القيد بيتعمل مقابل حساب SYS:ADJUSTMENTS عشان الدفتر يفضل متزن ويبان أثرها
 *  - الخصم ما ينفعش يخلي المحفظة بالسالب (الدفتر بيرفض)
 */
@Injectable()
export class AdjustmentsService {
  constructor(
    private readonly database: Database,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async request(adminId: number, input: AdjustmentInput, meta: RequestMeta) {
    const agent = await this.database.db.selectFrom('agents').select(['id', 'status']).where('id', '=', input.agentId).executeTakeFirst();
    if (!agent) throw Errors.notFound('AGENT');
    if (agent.status === 'CLOSED') throw Errors.conflict('AGENT_CLOSED', 'حساب التاجر مقفول');

    let transactionId: number | null = null;
    if (input.transactionRef) {
      const t = await this.database.db.selectFrom('transactions').select(['id', 'agent_id'])
        .where('public_ref', '=', input.transactionRef.trim().toUpperCase()).executeTakeFirst();
      if (!t) throw Errors.notFound('TRANSACTION');
      if (t.agent_id !== input.agentId) throw Errors.badRequest('TX_AGENT_MISMATCH', 'العملية دي مش بتاعة التاجر ده');
      transactionId = Number(t.id);
    }

    return this.database.tx(async (trx) => {
      const r = await trx.insertInto('wallet_adjustments').values({
        agent_id: input.agentId, direction: input.direction, amount: input.amount, reason: input.reason,
        transaction_id: transactionId, status: 'PENDING', requested_by: adminId,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: 'adjustment.request', targetType: 'wallet_adjustment', targetId: id, meta,
        data: { agentId: input.agentId, direction: input.direction, amount: input.amount, transactionId },
      }, trx);
      return { id, status: 'PENDING' as const };
    });
  }

  async decide(adminId: number, id: number, approve: boolean, note: string | undefined, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const a = await trx.selectFrom('wallet_adjustments').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!a) throw Errors.notFound('ADJUSTMENT');
      if (a.status !== 'PENDING') throw Errors.conflict('ALREADY_DECIDED', 'الطلب اتاخد فيه قرار قبل كده');
      if (a.requested_by === adminId) throw Errors.makerChecker();

      await trx.updateTable('wallet_adjustments').set({
        status: approve ? 'APPROVED' : 'REJECTED', decided_by: adminId, decided_at: new Date(), decision_note: note ?? null,
      }).where('id', '=', id).execute();

      if (approve) {
        const amount = Number(a.amount);
        const wallet = await this.ledger.accountId(trx, agentWalletCode(a.agent_id));
        const adj = await this.ledger.accountId(trx, SYS.ADJUSTMENTS);
        // CREDIT: المحفظة (التزام) بتزيد = دائن؛ والمقابل مدين على حساب التسويات
        const lines = a.direction === 'CREDIT'
          ? [{ accountId: adj, direction: 'D' as const, amount }, { accountId: wallet, direction: 'C' as const, amount }]
          : [{ accountId: wallet, direction: 'D' as const, amount }, { accountId: adj, direction: 'C' as const, amount }];
        await this.ledger.post(trx, {
          type: 'ADJUSTMENT', referenceType: 'wallet_adjustment', referenceId: id,
          description: `تسوية ${a.direction === 'CREDIT' ? 'إضافة' : 'خصم'} - ${a.reason}`.slice(0, 255),
          actorType: 'ADMIN', actorId: adminId, lines,
        });
      }
      // لو التسوية دي رد مبلغ لشكوى: الشكوى تتقفل أو ترجع للتحقيق في نفس الـ transaction
      await syncDisputeOnAdjustment(trx, id, approve, adminId);
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: approve ? 'adjustment.approve' : 'adjustment.reject',
        targetType: 'wallet_adjustment', targetId: id, meta, data: { agentId: a.agent_id, direction: a.direction, amount: Number(a.amount) },
      }, trx);
      return { id, status: approve ? 'APPROVED' : 'REJECTED' };
    });
  }

  async list(q: { status?: Decision; agentId?: number; page: number; pageSize: number }) {
    let query = this.database.db
      .selectFrom('wallet_adjustments as w')
      .innerJoin('agents as a', 'a.id', 'w.agent_id')
      .innerJoin('admin_users as r', 'r.id', 'w.requested_by')
      .leftJoin('admin_users as d', 'd.id', 'w.decided_by')
      .leftJoin('transactions as t', 't.id', 'w.transaction_id')
      .leftJoin('disputes as dp', 'dp.adjustment_id', 'w.id');
    if (q.status) query = query.where('w.status', '=', q.status);
    if (q.agentId) query = query.where('w.agent_id', '=', q.agentId);
    const [items, total] = await Promise.all([
      query.select([
        'w.id', 'w.agent_id', 'a.code as agent_code', 'a.shop_name', 'w.direction', 'w.amount', 'w.reason', 't.public_ref as transaction_ref',
        'w.status', 'w.requested_by', 'r.full_name as requested_by_name', 'd.full_name as decided_by_name', 'w.decided_at', 'w.decision_note', 'w.created_at', 'dp.id as dispute_id',
      ]).orderBy('w.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return { items: items.map((i) => ({ ...i, amount: Number(i.amount) })), total: Number(total.c) };
  }
}
