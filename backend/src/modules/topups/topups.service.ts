import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import type { Decision, SubjectType, WalletTopupsTable } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { decodeUpload, safeFileName } from '../agents/agent-controls.service';
import { agentWalletCode, LedgerService, SYS } from '../ledger/ledger.service';

/** صورة إيصال الإيداع/التحويل (بعد فك الـ base64) */
export const MAX_RECEIPT_BYTES = 3 * 1024 * 1024;
const RECEIPT_FIELD = 'wallet_topup_receipts.content';

export interface TopupInput {
  agentId: number;
  amount: number;
  method: WalletTopupsTable['method'];
  externalRef: string;
  notes?: string;
  /** صورة إيصال الإيداع (صورة أو PDF) — من التطبيق إجباري، من اللوحة اختياري */
  receipt?: { contentBase64: string; fileName?: string };
}

/**
 * شحن محافظ التجار:
 *  - الطلب بييجي من التاجر (من التطبيق بعد ما يحوّل) أو من موظف
 *  - الموافقة من موظف المالية، وممنوع نفس الموظف يطلب ويوافق (Maker-Checker)
 *  - رقم مرجع التحويل unique لكل طريقة دفع: نفس التحويل ما يتشحنش مرتين
 */
@Injectable()
export class TopupsService {
  constructor(
    private readonly database: Database,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
  ) {}

  async request(byType: SubjectType, byId: number, input: TopupInput, meta: RequestMeta) {
    const agent = await this.database.db.selectFrom('agents').select(['status']).where('id', '=', input.agentId).executeTakeFirst();
    if (!agent) throw Errors.notFound('AGENT');
    if (agent.status !== 'ACTIVE') throw Errors.conflict('AGENT_NOT_ACTIVE', 'التاجر غير مفعل');
    if (byType === 'AGENT' && !input.receipt) throw Errors.badRequest('RECEIPT_REQUIRED', 'ارفق صورة إيصال الإيداع أو التحويل');
    const receipt = input.receipt ? decodeUpload(input.receipt.contentBase64, { maxBytes: MAX_RECEIPT_BYTES, label: 'إيصال الإيداع' }) : null;
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx.insertInto('wallet_topups').values({
          agent_id: input.agentId, amount: input.amount, method: input.method, external_ref: input.externalRef.trim(),
          notes: input.notes ?? null, requested_by_type: byType, requested_by_id: byId, status: 'PENDING',
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        if (receipt) {
          const ext = receipt.mime === 'application/pdf' ? 'pdf' : receipt.mime.split('/')[1];
          await trx.insertInto('wallet_topup_receipts').values({
            topup_id: id, file_name: safeFileName(input.receipt?.fileName || `receipt-${id}.${ext}`), mime: receipt.mime,
            size_bytes: receipt.bytes.length, sha256: this.crypto.sha256(receipt.bytes), content_enc: this.crypto.encryptBytes(receipt.bytes, RECEIPT_FIELD),
          }).execute();
        }
        await this.audit.log({ actorType: byType, actorId: byId, action: 'topup.request', targetType: 'wallet_topup', targetId: id, meta,
          data: { agentId: input.agentId, amount: input.amount, method: input.method, receipt: receipt ? { mime: receipt.mime, size: receipt.bytes.length } : null } }, trx);
        return { id, status: 'PENDING' as const, hasReceipt: !!receipt };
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
      .leftJoin('admin_users as d', 'd.id', 'w.decided_by')
      .leftJoin('wallet_topup_receipts as rc', 'rc.topup_id', 'w.id');
    if (q.status) query = query.where('w.status', '=', q.status);
    if (q.agentId) query = query.where('w.agent_id', '=', q.agentId);
    const [items, total] = await Promise.all([
      query.select([
        'w.id', 'w.agent_id', 'a.code as agent_code', 'a.shop_name', 'w.amount', 'w.method', 'w.external_ref', 'w.notes',
        'w.status', 'w.requested_by_type', 'w.requested_by_id', 'd.full_name as decided_by_name', 'w.decided_at', 'w.decision_note', 'w.created_at',
        'rc.mime as receipt_mime',
      ]).orderBy('w.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return { items: items.map(({ receipt_mime, ...i }) => ({ ...i, amount: Number(i.amount), has_receipt: receipt_mime != null, receipt_mime })), total: Number(total.c) };
  }

  /** فتح إيصال الإيداع (للموظف أو للتاجر صاحب الطلب) — الموظف بيتسجل في سجل التدقيق */
  async readReceipt(topupId: number, viewer: { type: 'ADMIN'; id: number; meta: RequestMeta } | { type: 'AGENT'; agentId: number }) {
    const r = await this.database.db.selectFrom('wallet_topup_receipts as rc').innerJoin('wallet_topups as w', 'w.id', 'rc.topup_id')
      .select(['rc.file_name', 'rc.mime', 'rc.content_enc', 'rc.sha256', 'w.agent_id'])
      .where('rc.topup_id', '=', topupId).executeTakeFirst();
    if (!r || (viewer.type === 'AGENT' && r.agent_id !== viewer.agentId)) throw Errors.notFound('RECEIPT');
    const bytes = this.crypto.decryptBytes(r.content_enc, RECEIPT_FIELD);
    if (!this.crypto.sha256(bytes).equals(r.sha256)) throw new Error(`Topup receipt ${topupId} integrity check failed`);
    if (viewer.type === 'ADMIN') {
      await this.audit.log({ actorType: 'ADMIN', actorId: viewer.id, action: 'topup.receipt_viewed', targetType: 'wallet_topup', targetId: topupId, meta: viewer.meta, data: { agentId: r.agent_id } });
    }
    return { fileName: r.file_name, mime: r.mime, bytes };
  }
}
