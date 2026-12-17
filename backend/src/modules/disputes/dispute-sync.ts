import type { Executor } from '../../common/db/database';

/**
 * بعد قرار طلب تسوية مربوط بشكوى (رد مبلغ):
 *  موافقة → الشكوى تتقفل "اتحلت برد المبلغ" — رفض → ترجع "تحت التحقيق"
 * ملف منفصل عشان AdjustmentsService يستخدمه من غير اعتماد دائري على DisputesService.
 */
export async function syncDisputeOnAdjustment(trx: Executor, adjustmentId: number, approved: boolean, adminId: number) {
  const d = await trx.selectFrom('disputes').select(['id']).where('adjustment_id', '=', adjustmentId).where('status', '=', 'REFUND_PENDING')
    .forUpdate().executeTakeFirst();
  if (!d) return;
  await trx.updateTable('disputes').set(approved
    ? { status: 'RESOLVED', outcome: 'REFUND', resolved_at: new Date() }
    : { status: 'INVESTIGATING', adjustment_id: null }).where('id', '=', d.id).execute();
  await trx.insertInto('dispute_events').values({
    dispute_id: d.id, actor_type: 'ADMIN', actor_id: adminId, action: approved ? 'REFUND_APPROVED' : 'REFUND_REJECTED', note: null,
  }).execute();
}
