import type { Executor } from '../../common/db/database';

/** بند رسوم على العميل: نسبة من المبلغ (basis points) و/أو مبلغ ثابت بالقرش */
export interface FeeLine {
  name: string;
  kind: 'TAX' | 'FEE';
  bp: number;
  fixed: number;
}

export interface FeeResult {
  /** إجمالي الرسوم اللي بتتضاف على المبلغ */
  total: number;
  /** جزء الضريبة من الإجمالي (بيتقيد مستحق توريد مش إيراد) */
  tax: number;
  lines: { name: string; kind: 'TAX' | 'FEE'; amount: number }[];
}

/**
 * الرسوم على مبلغ معين. كل بند بيتحسب لوحده وبيتقرّب لأقرب قرش (نص قرش يتقرّب لفوق).
 * نفس المعادلة بالظبط في تطبيق التاجر (عشان المبلغ اللي بيشوفه قبل الدفع = اللي بيتخصم).
 */
export function computeFees(amount: number, lines: FeeLine[]): FeeResult {
  const out: FeeResult = { total: 0, tax: 0, lines: [] };
  for (const l of lines) {
    const value = Math.floor((amount * l.bp + 5_000) / 10_000) + l.fixed;
    if (value <= 0) continue;
    out.total += value;
    if (l.kind === 'TAX') out.tax += value;
    out.lines.push({ name: l.name, kind: l.kind, amount: value });
  }
  return out;
}

/** بنود الرسوم الشغالة لخدمة (أو لكذا خدمة) بترتيبها */
export async function loadFeeLines(ex: Executor, serviceIds: number[]): Promise<Map<number, FeeLine[]>> {
  const map = new Map<number, FeeLine[]>();
  if (!serviceIds.length) return map;
  const rows = await ex.selectFrom('service_fees').select(['service_id', 'name_ar', 'kind', 'fee_bp', 'fee_fixed'])
    .where('service_id', 'in', serviceIds).where('is_active', '=', true).orderBy('sort_order').orderBy('id').execute();
  for (const r of rows) {
    if (!map.has(r.service_id)) map.set(r.service_id, []);
    map.get(r.service_id)!.push({ name: r.name_ar, kind: r.kind, bp: r.fee_bp, fixed: Number(r.fee_fixed) });
  }
  return map;
}
