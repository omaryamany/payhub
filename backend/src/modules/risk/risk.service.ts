import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { CryptoService, mask } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey, type Executor, type Trx } from '../../common/db/database';
import type { RiskAction, RiskRuleKind } from '../../common/db/types';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

/** العمليات اللي بتتحسب في فحوص السرعة (المرفوضة نهائيًا ما بتتحسبش) */
const LIVE = ['HELD', 'SENT', 'SUCCESS', 'UNKNOWN', 'MANUAL_REVIEW'] as const;

export interface RiskInput {
  agentId: number;
  serviceId: number;
  accountHash: Buffer;
  accountMasked: string;
  amount: number;
}
export interface RiskHit { code: string; action: RiskAction; detail: string }
export interface RiskVerdict { block: RiskHit | null; flags: RiskHit[] }

/** رفض بسبب قاعدة مخاطر — الرسالة للتاجر عامة ومن غير تفاصيل القاعدة */
export class RiskBlockedError extends AppError {
  constructor(readonly hit: RiskHit) {
    super(422, 'RISK_BLOCKED', hit.code === 'DUPLICATE_PAYMENT'
      ? 'نفس العملية دي اتعملت من دقايق. لو عايز تكررها فعلًا استنى شوية وحاول تاني'
      : 'العملية اتوقفت للمراجعة الأمنية. كلم الدعم لو محتاج مساعدة');
  }
}

/**
 * مكافحة الاحتيال قبل حجز أي مبلغ:
 *  - قايمة الأرقام الممنوعة
 *  - قواعد بحدود قابلة للتعديل (سرعة التاجر، سرعة الرقم، إجمالي مبالغ الرقم، التكرار، المبلغ الكبير)
 * بيتنادى جوه transaction الحجز بعد قفل صف التاجر، فعدّاد عمليات التاجر دقيق حتى مع الطلبات المتزامنة.
 */
@Injectable()
export class RiskService {
  constructor(private readonly database: Database, private readonly crypto: CryptoService, private readonly audit: AuditService) {}

  async evaluate(ex: Executor, input: RiskInput): Promise<RiskVerdict> {
    const verdict: RiskVerdict = { block: null, flags: [] };
    const listed = await ex.selectFrom('risk_blocklist').select('id').where('active_hash', '=', input.accountHash).executeTakeFirst();
    if (listed) {
      verdict.block = { code: 'BLOCKLIST', action: 'BLOCK', detail: 'الرقم في قايمة المنع' };
      return verdict;
    }

    const rules = await ex.selectFrom('risk_rules').selectAll().where('is_active', '=', true).orderBy('action').execute();
    for (const r of rules) {
      const hit = await this.check(ex, r.kind, input, r.window_minutes, r.max_count, r.max_amount == null ? null : Number(r.max_amount));
      if (!hit) continue;
      const h: RiskHit = { code: r.code, action: r.action, detail: hit };
      if (r.action === 'BLOCK') { verdict.block = h; return verdict; }
      verdict.flags.push(h);
    }
    return verdict;
  }

  private async check(ex: Executor, kind: RiskRuleKind, i: RiskInput, windowMin: number, maxCount: number | null, maxAmount: number | null): Promise<string | null> {
    const since = new Date(Date.now() - windowMin * 60_000);
    const base = () => ex.selectFrom('transactions').where('created_at', '>=', since).where('status', 'in', [...LIVE]);
    switch (kind) {
      case 'LARGE_AMOUNT':
        return maxAmount != null && i.amount > maxAmount ? `مبلغ ${i.amount / 100} ج أكبر من ${maxAmount / 100} ج` : null;
      case 'DUPLICATE': {
        const r = await base().select((eb) => eb.fn.countAll<number>().as('n'))
          .where('agent_id', '=', i.agentId).where('billing_account_hash', '=', i.accountHash).where('amount', '=', i.amount)
          .executeTakeFirstOrThrow();
        return Number(r.n) >= (maxCount ?? 1) ? `${Number(r.n)} عملية مطابقة خلال ${windowMin} دقيقة` : null;
      }
      case 'AGENT_VELOCITY': {
        const r = await base().select((eb) => eb.fn.countAll<number>().as('n')).where('agent_id', '=', i.agentId).executeTakeFirstOrThrow();
        return maxCount != null && Number(r.n) >= maxCount ? `${Number(r.n)} عملية من التاجر خلال ${windowMin} دقيقة` : null;
      }
      case 'ACCOUNT_VELOCITY': {
        const r = await base().select((eb) => eb.fn.countAll<number>().as('n')).where('billing_account_hash', '=', i.accountHash).executeTakeFirstOrThrow();
        return maxCount != null && Number(r.n) >= maxCount ? `${Number(r.n)} عملية لنفس الرقم خلال ${windowMin} دقيقة` : null;
      }
      case 'ACCOUNT_AMOUNT': {
        const r = await base().select(sql<number>`COALESCE(SUM(amount),0)`.as('total')).where('billing_account_hash', '=', i.accountHash).executeTakeFirstOrThrow();
        const total = Number(r.total) + i.amount;
        return maxAmount != null && total > maxAmount ? `إجمالي ${total / 100} ج لنفس الرقم خلال ${Math.round(windowMin / 60)} ساعة` : null;
      }
    }
  }

  /** تسجيل المنع — بيتنادى برا transaction الحجز (اللي اترجعت) عشان الحدث يتحفظ */
  async recordBlock(input: RiskInput, hit: RiskHit) {
    await this.database.db.insertInto('risk_events').values({
      rule_code: hit.code, action: 'BLOCK', agent_id: input.agentId, service_id: input.serviceId, transaction_id: null,
      account_masked: input.accountMasked, amount: input.amount, detail: hit.detail.slice(0, 255),
    }).execute();
    await this.audit.log({ actorType: 'AGENT', actorId: input.agentId, action: 'risk.blocked', targetType: 'agent', targetId: input.agentId, data: { rule: hit.code, amount: input.amount } });
  }

  /** تسجيل التنبيهات — جوه نفس transaction العملية */
  async recordFlags(trx: Trx, input: RiskInput, txId: number, flags: RiskHit[]) {
    for (const f of flags) {
      await trx.insertInto('risk_events').values({
        rule_code: f.code, action: 'FLAG', agent_id: input.agentId, service_id: input.serviceId, transaction_id: txId,
        account_masked: input.accountMasked, amount: input.amount, detail: f.detail.slice(0, 255),
      }).execute();
    }
  }

  // ================================================================ admin
  async rules() {
    const rows = await this.database.db.selectFrom('risk_rules as r').leftJoin('admin_users as u', 'u.id', 'r.updated_by')
      .select(['r.id', 'r.code', 'r.kind', 'r.name_ar', 'r.window_minutes', 'r.max_count', 'r.max_amount', 'r.action', 'r.is_active', 'r.updated_at', 'u.full_name as updated_by_name'])
      .orderBy('r.id').execute();
    const since = new Date(Date.now() - 7 * 86_400_000);
    const hits = await this.database.db.selectFrom('risk_events').select(['rule_code', 'action']).select((eb) => eb.fn.countAll<number>().as('n'))
      .where('created_at', '>=', since).groupBy(['rule_code', 'action']).execute();
    return rows.map((r) => ({
      ...r, is_active: Boolean(r.is_active), max_amount: r.max_amount == null ? null : Number(r.max_amount),
      hits7d: hits.filter((h) => h.rule_code === r.code).reduce((s, h) => s + Number(h.n), 0),
    }));
  }

  async updateRule(adminId: number, id: number, p: { windowMinutes?: number; maxCount?: number | null; maxAmount?: number | null; action?: RiskAction; isActive?: boolean }, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const r = await trx.selectFrom('risk_rules').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw Errors.notFound('RULE');
      const maxCount = p.maxCount !== undefined ? p.maxCount : r.max_count;
      const maxAmount = p.maxAmount !== undefined ? p.maxAmount : r.max_amount;
      const needsCount = ['DUPLICATE', 'AGENT_VELOCITY', 'ACCOUNT_VELOCITY'].includes(r.kind);
      if (needsCount && !maxCount) throw Errors.badRequest('INVALID_RULE', 'القاعدة دي محتاجة عدد عمليات');
      if (!needsCount && !maxAmount) throw Errors.badRequest('INVALID_RULE', 'القاعدة دي محتاجة مبلغ');
      const window = p.windowMinutes ?? r.window_minutes;
      if (r.kind !== 'LARGE_AMOUNT' && window < 1) throw Errors.badRequest('INVALID_RULE', 'المدة لازم تبقى دقيقة على الأقل');
      await trx.updateTable('risk_rules').set({
        window_minutes: window, max_count: maxCount, max_amount: maxAmount,
        ...(p.action ? { action: p.action } : {}), ...(p.isActive != null ? { is_active: p.isActive } : {}), updated_by: adminId,
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'risk.rule_update', targetType: 'risk_rule', targetId: id, meta, data: { code: r.code, ...p } }, trx);
    });
  }

  async events(q: { status?: 'OPEN' | 'REVIEWED'; action?: RiskAction; page: number; pageSize: number }) {
    let query = this.database.db.selectFrom('risk_events as e')
      .innerJoin('agents as a', 'a.id', 'e.agent_id')
      .innerJoin('services as s', 's.id', 'e.service_id')
      .leftJoin('transactions as t', 't.id', 'e.transaction_id')
      .leftJoin('admin_users as u', 'u.id', 'e.reviewed_by');
    if (q.status === 'OPEN') query = query.where('e.reviewed_at', 'is', null);
    if (q.status === 'REVIEWED') query = query.where('e.reviewed_at', 'is not', null);
    if (q.action) query = query.where('e.action', '=', q.action);
    const [items, total] = await Promise.all([
      query.select([
        'e.id', 'e.rule_code', 'e.action', 'e.account_masked', 'e.amount', 'e.detail', 'e.created_at', 'e.reviewed_at', 'e.review_note',
        'e.transaction_id', 't.public_ref', 't.status as tx_status', 'a.id as agent_id', 'a.code as agent_code', 'a.shop_name',
        's.name_ar as service', 'u.full_name as reviewed_by_name',
      ]).orderBy('e.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return { items: items.map((i) => ({ ...i, amount: Number(i.amount) })), total: Number(total.c) };
  }

  async review(adminId: number, id: number, note: string, meta: RequestMeta) {
    const r = await this.database.db.updateTable('risk_events').set({ reviewed_by: adminId, reviewed_at: new Date(), review_note: note })
      .where('id', '=', id).where('reviewed_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.conflict('ALREADY_REVIEWED', 'الحدث ده اتراجع قبل كده أو مش موجود');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'risk.event_review', targetType: 'risk_event', targetId: id, meta });
  }

  async blocklist() {
    const rows = await this.database.db.selectFrom('risk_blocklist as b').innerJoin('admin_users as u', 'u.id', 'b.created_by')
      .select(['b.id', 'b.account_masked', 'b.reason', 'b.created_at', 'u.full_name as created_by_name'])
      .where('b.removed_at', 'is', null).orderBy('b.id', 'desc').limit(500).execute();
    return { items: rows };
  }

  async block(adminId: number, account: string, reason: string, meta: RequestMeta) {
    const hash = this.crypto.blindIndex(account, 'billing_account');
    try {
      const r = await this.database.db.insertInto('risk_blocklist').values({
        account_hash: hash, account_masked: mask(account), reason, created_by: adminId,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'risk.block_account', targetType: 'risk_blocklist', targetId: id, meta, data: { masked: mask(account) } });
      return { id };
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('ALREADY_BLOCKED', 'الرقم ده ممنوع بالفعل');
      throw e;
    }
  }

  async unblock(adminId: number, id: number, reason: string, meta: RequestMeta) {
    const r = await this.database.db.updateTable('risk_blocklist').set({ removed_at: new Date(), removed_by: adminId, removed_reason: reason })
      .where('id', '=', id).where('removed_at', 'is', null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('BLOCK');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'risk.unblock_account', targetType: 'risk_blocklist', targetId: id, meta, data: { reason } });
  }

  async openCount() {
    const r = await this.database.db.selectFrom('risk_events').select((eb) => eb.fn.countAll<number>().as('n'))
      .where('reviewed_at', 'is', null).where('created_at', '>=', new Date(Date.now() - 7 * 86_400_000)).executeTakeFirstOrThrow();
    return Number(r.n);
  }
}
