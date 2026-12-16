import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import type { Decision, SubjectType, WalletTopupsTable } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { agentWalletCode, LedgerService, SYS } from '../ledger/ledger.service';

export interface TopupInput {
  agentId: number;
  amount: number;
  method: WalletTopupsTable['method'];
  externalRef: string;
  notes?: string;
}

/**
 * شحن محافظ الوكلاء:
 *  - الطلب بييجي من الوكيل (من التطبيق بعد ما يحوّل) أو من موظف
 *  - الموافقة من موظف المالية، وممنوع نفس الموظف يطلب ويوافق (Maker-Checker)
 *  - رقم مرجع التحويل unique لكل طريقة دفع: نفس التحويل ما يتشحنش مرتين
 */
@Injectable()
export class TopupsService {
  constructor(
    private readonly database: Database,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  async request(byType: SubjectType, byId: number, input: TopupInput, meta: RequestMeta) {
    const agent = await this.database.db.selectFrom('agents').select(['status']).where('id', '=', input.agentId).executeTakeFirst();
    if (!agent) throw Errors.notFound('AGENT');
    if (agent.status !== 'ACTIVE') throw Errors.conflict('AGENT_NOT_ACTIVE', 'الوكيل غير مفعل');
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx.insertInto('wallet_topups').values({
          agent_id: input.agentId, amount: input.amount, method: input.method, external_ref: input.externalRef.trim(),
          notes: input.notes ?? null, requested_by_type: byType, requested_by_id: byId, status: 'PENDING',
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: byType, actorId: byId, action: 'topup.request', targetType: 'wallet_topup', targetId: id, meta, data: { agentId: input.agentId, amount: input.amount, method: input.method } }, trx);
        return { id, status: 'PENDING' as const };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_REFERENCE', 'رقم مرجع التحويل ده متسجل قبل كده');
      throw e;
    }
  }

  async decide(adminId: number, id: number, approve: boolean, note: string | undefined, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const t = await trx.selectFrom('wallet_topups').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!t) throw Errors.notFound('TOPUP');
      if (t.status !== 'PENDING') throw Errors.conflict('ALREADY_DECIDED', 'الطلب اتاخد فيه قرار قبل كده');
      if (t.requested_by_type === 'ADMIN' && t.requested_by_id === adminId) throw Errors.makerChecker();

      await trx.updateTable('wallet_topups').set({
        status: approve ? 'APPROVED' : 'REJECTED', decided_by: adminId, decided_at: new Date(), decision_note: note ?? null,
      }).where('id', '=', id).execute();

      if (approve) {
        await this.ledger.post(trx, {
          type: 'AGENT_TOPUP', referenceType: 'wallet_topup', referenceId: id,
          description: `شحن محفظة - ${t.method} - ${t.external_ref}`, actorType: 'ADMIN', actorId: adminId,
          lines: [
            { accountId: await this.ledger.accountId(trx, SYS.BANK), direction: 'D', amount: Number(t.amount) },
            { accountId: await this.ledger.accountId(trx, agentWalletCode(t.agent_id)), direction: 'C', amount: Number(t.amount) },
          ],
        });
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: approve ? 'topup.approve' : 'topup.reject', targetType: 'wallet_topup', targetId: id, meta, data: { amount: Number(t.amount), agentId: t.agent_id } }, trx);
      return { id, status: approve ? 'APPROVED' : 'REJECTED' };
    });
  }

  async list(q: { status?: Decision; agentId?: number; page: number; pageSize: number }) {
    let query = this.database.db
      .selectFrom('wallet_topups as w')
      .innerJoin('agents as a', 'a.id', 'w.agent_id')
      .leftJoin('admin_users as d', 'd.id', 'w.decided_by');
    if (q.status) query = query.where('w.status', '=', q.status);
    if (q.agentId) query = query.where('w.agent_id', '=', q.agentId);
    const [items, total] = await Promise.all([
      query.select([
        'w.id', 'w.agent_id', 'a.code as agent_code', 'a.shop_name', 'w.amount', 'w.method', 'w.external_ref', 'w.notes',
        'w.status', 'w.requested_by_type', 'w.requested_by_id', 'd.full_name as decided_by_name', 'w.decided_at', 'w.decision_note', 'w.created_at',
      ]).orderBy('w.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return { items: items.map((i) => ({ ...i, amount: Number(i.amount) })), total: Number(total.c) };
  }
}
