import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { Database } from '../../common/db/database';
import type { TxStatus } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { cairoDayStartUtc } from '../../common/time';

export const GROUP_BY = ['service', 'provider', 'agent', 'day', 'category', 'governorate', 'tier', 'hour'] as const;
export type GroupBy = (typeof GROUP_BY)[number];
export interface Range { from: string; to: string } // YYYY-MM-DD بتوقيت القاهرة، شامل الطرفين

export interface ReportRow {
  key: string;
  label: string;
  count: number;
  success: number;
  failed: number;
  pending: number;
  amount: number;            // مجموع مبالغ العمليات الناجحة
  fees: number;              // رسوم العملاء (إيراد)
  providerCommission: number;
  agentCommission: number;
  net: number;               // صافي ربح الشركة = عمولة المزود + الرسوم − عمولة الوكيل
}

const MAX_DAYS = 93;
const MAX_EXPORT_ROWS = 50_000;

/** تحويل نطاق أيام القاهرة لحدود UTC، مع منع النطاقات الكبيرة اللي تتقل الداتابيز */
export function rangeToUtc(r: Range) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(r.from) || !re.test(r.to)) throw Errors.badRequest('INVALID_DATE', 'التاريخ لازم يكون YYYY-MM-DD');
  const f = new Date(`${r.from}T12:00:00Z`);
  const t = new Date(`${r.to}T12:00:00Z`);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw Errors.badRequest('INVALID_DATE', 'تاريخ غير صحيح');
  const days = Math.round((t.getTime() - f.getTime()) / 86_400_000) + 1;
  if (days < 1) throw Errors.badRequest('INVALID_RANGE', 'تاريخ البداية بعد تاريخ النهاية');
  if (days > MAX_DAYS) throw Errors.badRequest('RANGE_TOO_LARGE', `أقصى مدة للتقرير ${MAX_DAYS} يوم`);
  return { fromUtc: cairoDayStartUtc(f), toUtc: cairoDayStartUtc(new Date(t.getTime() + 86_400_000)), days };
}

const cairoDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
/** ساعة اليوم ويوم الأسبوع بتوقيت القاهرة (0 = الأحد) */
const cairoHourFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function cairoHourOf(d: Date) {
  const parts = cairoHourFmt.formatToParts(d);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const weekday = WEEKDAYS.indexOf(parts.find((p) => p.type === 'weekday')?.value ?? 'Sun');
  return { hour, weekday };
}

/** يزوّد/ينقص أيام على تاريخ YYYY-MM-DD */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
const cairoDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/**
 * CSV آمن للفتح في Excel:
 *  - BOM عشان العربي يظهر صح
 *  - أي نص بيبدأ بـ = + - @ أو tab بيتسبق بـ ' (منع CSV/Formula injection)
 *  - الأرقام بتفضل أرقام (السالب مسموح لأنه number مش نص)
 */
export function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const cell = (v: string | number | null | undefined) => {
    if (v == null) return '';
    if (typeof v === 'number') return String(v);
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

const egp = (piasters: number) => Math.round(piasters) / 100;

@Injectable()
export class ReportsService {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  async summary(range: Range, groupBy: GroupBy) {
    const { fromUtc, toUtc } = rangeToUtc(range);
    const ok = sql<number>`t.status = 'SUCCESS'`;
    const agg = [
      sql<number>`COUNT(*)`.as('count'),
      sql<number>`SUM(${ok})`.as('success'),
      sql<number>`SUM(t.status IN ('FAILED','REVERSED'))`.as('failed'),
      sql<number>`SUM(t.status IN ('HELD','SENT','UNKNOWN','MANUAL_REVIEW'))`.as('pending'),
      sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.amount END),0)`.as('amount'),
      sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.customer_fee END),0)`.as('fees'),
      sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.provider_commission END),0)`.as('pc'),
      sql<number>`COALESCE(SUM(CASE WHEN ${ok} THEN t.agent_commission END),0)`.as('ac'),
    ] as const;

    const base = this.database.db.selectFrom('transactions as t')
      .where('t.created_at', '>=', fromUtc).where('t.created_at', '<', toUtc);

    type Raw = { key: string | number; label: string; count: number; success: number; failed: number; pending: number; amount: number; fees: number; pc: number; ac: number };
    let raw: Raw[];
    if (groupBy === 'service') {
      raw = await base.innerJoin('services as s', 's.id', 't.service_id')
        .select(['s.code as key', 's.name_ar as label', ...agg]).groupBy(['s.id', 's.code', 's.name_ar']).execute() as Raw[];
    } else if (groupBy === 'provider') {
      raw = await base.innerJoin('providers as p', 'p.id', 't.provider_id')
        .select(['p.code as key', 'p.name as label', ...agg]).groupBy(['p.id', 'p.code', 'p.name']).execute() as Raw[];
    } else if (groupBy === 'agent') {
      raw = await base.innerJoin('agents as a', 'a.id', 't.agent_id')
        .select(['a.code as key', 'a.shop_name as label', ...agg]).groupBy(['a.id', 'a.code', 'a.shop_name']).execute() as Raw[];
    } else if (groupBy === 'category') {
      raw = await base.innerJoin('services as s', 's.id', 't.service_id').innerJoin('service_categories as c', 'c.id', 's.category_id')
        .select(['c.code as key', 'c.name_ar as label', ...agg]).groupBy(['c.id', 'c.code', 'c.name_ar']).execute() as Raw[];
    } else if (groupBy === 'governorate') {
      raw = await base.innerJoin('agents as a', 'a.id', 't.agent_id')
        .select(['a.governorate as key', 'a.governorate as label', ...agg]).groupBy('a.governorate').execute() as Raw[];
    } else if (groupBy === 'tier') {
      raw = await base.innerJoin('agents as a', 'a.id', 't.agent_id').innerJoin('commission_tiers as ct', 'ct.id', 'a.tier_id')
        .select(['ct.code as key', 'ct.name_ar as label', ...agg]).groupBy(['ct.id', 'ct.code', 'ct.name_ar']).execute() as Raw[];
    } else {
      // تجميع بالساعة UTC وبعدين نحوّل لتوقيت القاهرة في الكود — صح حتى مع التوقيت الصيفي
      const hours = await base.select([sql<string>`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`.as('key'), sql<string>`''`.as('label'), ...agg])
        .groupBy(sql`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`).execute() as Raw[];
      const buckets = new Map<string, Raw>();
      for (const h of hours) {
        const at = new Date(String(h.key));
        const k = groupBy === 'day' ? cairoDate.format(at) : String(cairoHourOf(at).hour).padStart(2, '0');
        const cur = buckets.get(k) ?? { key: k, label: groupBy === 'day' ? k : `${k}:00`, count: 0, success: 0, failed: 0, pending: 0, amount: 0, fees: 0, pc: 0, ac: 0 };
        for (const f of ['count', 'success', 'failed', 'pending', 'amount', 'fees', 'pc', 'ac'] as const) cur[f] = Number(cur[f]) + Number(h[f]);
        buckets.set(k, cur);
      }
      raw = [...buckets.values()].sort((a, b) => String(a.key).localeCompare(String(b.key)));
    }

    const rows: ReportRow[] = raw.map((r) => {
      const pc = Number(r.pc); const ac = Number(r.ac); const fees = Number(r.fees);
      return {
        key: String(r.key), label: r.label, count: Number(r.count), success: Number(r.success), failed: Number(r.failed),
        pending: Number(r.pending), amount: Number(r.amount), fees, providerCommission: pc, agentCommission: ac, net: pc + fees - ac,
      };
    });
    if (groupBy !== 'day' && groupBy !== 'hour') rows.sort((a, b) => b.amount - a.amount);

    const totals = rows.reduce((t, r) => {
      for (const k of ['count', 'success', 'failed', 'pending', 'amount', 'fees', 'providerCommission', 'agentCommission', 'net'] as const) t[k] += r[k];
      return t;
    }, { count: 0, success: 0, failed: 0, pending: 0, amount: 0, fees: 0, providerCommission: 0, agentCommission: 0, net: 0 });

    return { from: range.from, to: range.to, groupBy, rows, totals };
  }

  /**
   * نظرة عامة للإدارة على فترة:
   *  - الإجماليات مقارنة بالفترة اللي قبلها بنفس الطول
   *  - منحنى يومي (أيام من غير عمليات بتظهر صفر)
   *  - الأقسام، وأكتر الوكلاء بيعًا
   *  - خريطة يوم الأسبوع × الساعة (توقيت القاهرة) — وقت الذروة
   *  - نشاط الوكلاء: مين باع، مين جديد، ومين مفعّل وما باعش خالص
   */
  async overview(range: Range) {
    const { fromUtc, toUtc, days } = rangeToUtc(range);
    const prev: Range = { from: addDays(range.from, -days), to: addDays(range.from, -1) };
    const db = this.database.db;

    const [cur, before, byCategory, byAgent, hourly, agentsNow, activeIds, newAgents] = await Promise.all([
      this.summary(range, 'day'),
      this.summary(prev, 'day'),
      this.summary(range, 'category'),
      this.summary(range, 'agent'),
      db.selectFrom('transactions as t')
        .select([sql<string>`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`.as('h'), sql<number>`COUNT(*)`.as('count'),
          sql<number>`COALESCE(SUM(CASE WHEN t.status = 'SUCCESS' THEN t.amount END),0)`.as('amount')])
        .where('t.created_at', '>=', fromUtc).where('t.created_at', '<', toUtc)
        .groupBy(sql`DATE_FORMAT(t.created_at, '%Y-%m-%dT%H:00:00Z')`).execute(),
      db.selectFrom('agents').select(['status']).select((eb) => eb.fn.countAll<number>().as('n')).groupBy('status').execute(),
      db.selectFrom('transactions').select('agent_id').distinct()
        .where('created_at', '>=', fromUtc).where('created_at', '<', toUtc).where('status', '=', 'SUCCESS').execute(),
      db.selectFrom('agents').select((eb) => eb.fn.countAll<number>().as('n')).where('created_at', '>=', fromUtc).where('created_at', '<', toUtc).executeTakeFirstOrThrow(),
    ]);

    // منحنى يومي كامل من غير فجوات
    const byDay = new Map(cur.rows.map((r) => [r.key, r]));
    const series = Array.from({ length: days }, (_, i) => {
      const d = addDays(range.from, i);
      const r = byDay.get(d);
      return { date: d, count: r?.count ?? 0, success: r?.success ?? 0, failed: r?.failed ?? 0, amount: r?.amount ?? 0, net: r?.net ?? 0 };
    });

    const heatmap = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ count: 0, amount: 0 })));
    for (const h of hourly) {
      const { weekday, hour } = cairoHourOf(new Date(String(h.h)));
      heatmap[weekday]![hour]!.count += Number(h.count);
      heatmap[weekday]![hour]!.amount += Number(h.amount);
    }

    const active = new Set(activeIds.map((a) => a.agent_id));
    const statusCount = Object.fromEntries(agentsNow.map((a) => [a.status, Number(a.n)])) as Record<string, number>;
    // وكلاء مفعّلين ما باعوش في الفترة: آخر عملية ناجحة ليهم ورصيدهم — الأقرب توقفًا الأول
    const inactive = await db.selectFrom('agents as a')
      .leftJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'a.id').on('la.owner_type', '=', 'AGENT'))
      .select(['a.id', 'a.code', 'a.shop_name', 'a.governorate', 'a.created_at', 'la.balance'])
      .select((eb) => eb.selectFrom('transactions as t').select((x) => x.fn.max('t.created_at').as('m'))
        .whereRef('t.agent_id', '=', 'a.id').where('t.status', '=', 'SUCCESS').as('last_tx'))
      .where('a.status', '=', 'ACTIVE')
      .where((eb) => eb.not(eb.exists(eb.selectFrom('transactions as t2').select(sql`1`.as('x'))
        .whereRef('t2.agent_id', '=', 'a.id').where('t2.status', '=', 'SUCCESS')
        .where('t2.created_at', '>=', fromUtc).where('t2.created_at', '<', toUtc))))
      .orderBy(sql`last_tx IS NULL`).orderBy('last_tx', 'desc').orderBy('a.id', 'desc')
      .limit(50).execute();

    const pct = (a: number, b: number) => (b === 0 ? null : (a - b) / b);
    return {
      from: range.from, to: range.to, days, previous: prev,
      totals: cur.totals, previousTotals: before.totals,
      change: {
        count: pct(cur.totals.count, before.totals.count), amount: pct(cur.totals.amount, before.totals.amount),
        net: pct(cur.totals.net, before.totals.net), success: pct(cur.totals.success, before.totals.success),
      },
      successRate: cur.totals.count ? cur.totals.success / cur.totals.count : null,
      series,
      byCategory: byCategory.rows,
      topAgents: byAgent.rows.slice(0, 10),
      heatmap,
      agents: {
        total: Object.values(statusCount).reduce((a, b) => a + b, 0),
        byStatus: statusCount,
        activeInPeriod: active.size,
        newInPeriod: Number(newAgents.n),
        inactive: inactive.map((a) => ({
          id: a.id, code: a.code, shop_name: a.shop_name, governorate: a.governorate, created_at: a.created_at,
          balance: Number(a.balance ?? 0), last_tx: a.last_tx ?? null,
        })),
      },
    };
  }

  async summaryCsv(adminId: number, range: Range, groupBy: GroupBy, meta: RequestMeta) {
    const s = await this.summary(range, groupBy);
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'report.export', meta, data: { kind: 'summary', ...range, groupBy, rows: s.rows.length } });
    const headers = ['الكود', 'الاسم', 'عدد العمليات', 'ناجحة', 'فاشلة', 'معلقة', 'المبلغ (ج.م)', 'الرسوم', 'عمولة المزود', 'عمولة الوكيل', 'صافي الربح'];
    const line = (r: Omit<ReportRow, 'key' | 'label'> & { key: string; label: string }) =>
      [r.key, r.label, r.count, r.success, r.failed, r.pending, egp(r.amount), egp(r.fees), egp(r.providerCommission), egp(r.agentCommission), egp(r.net)];
    return {
      filename: `report-${groupBy}-${range.from}_${range.to}.csv`,
      body: toCsv(headers, [...s.rows.map(line), line({ ...s.totals, key: 'الإجمالي', label: '' })]),
    };
  }

  /** تصدير العمليات تفصيليًا (رقم الحساب بيطلع مخفي زي ما هو متخزن) */
  async transactionsCsv(adminId: number, range: Range, status: TxStatus | undefined, meta: RequestMeta) {
    const { fromUtc, toUtc } = rangeToUtc(range);
    let q = this.database.db.selectFrom('transactions as t')
      .innerJoin('agents as a', 'a.id', 't.agent_id')
      .innerJoin('services as s', 's.id', 't.service_id')
      .innerJoin('providers as p', 'p.id', 't.provider_id')
      .select(['t.public_ref', 't.created_at', 't.completed_at', 't.status', 'a.code as agent_code', 'a.shop_name', 's.name_ar as service',
        'p.name as provider', 't.billing_account_masked', 't.amount', 't.customer_fee', 't.provider_commission', 't.agent_commission', 't.provider_ref'])
      .where('t.created_at', '>=', fromUtc).where('t.created_at', '<', toUtc);
    if (status) q = q.where('t.status', '=', status);
    const rows = await q.orderBy('t.id').limit(MAX_EXPORT_ROWS + 1).execute();
    if (rows.length > MAX_EXPORT_ROWS) throw Errors.badRequest('TOO_MANY_ROWS', `النتيجة أكبر من ${MAX_EXPORT_ROWS} عملية، صغّر المدة`);
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'report.export', meta, data: { kind: 'transactions', ...range, status: status ?? null, rows: rows.length } });
    const fmt = (d: Date | null) => (d ? cairoDateTime.format(new Date(d)).replace(',', '') : '');
    return {
      filename: `transactions-${range.from}_${range.to}.csv`,
      body: toCsv(
        ['المرجع', 'التاريخ', 'وقت الإتمام', 'الحالة', 'كود الوكيل', 'المحل', 'الخدمة', 'المزود', 'الحساب', 'المبلغ', 'الرسوم', 'عمولة المزود', 'عمولة الوكيل', 'مرجع المزود'],
        rows.map((r) => [r.public_ref, fmt(r.created_at), fmt(r.completed_at), r.status, r.agent_code, r.shop_name, r.service, r.provider,
          r.billing_account_masked, egp(Number(r.amount)), egp(Number(r.customer_fee)), egp(Number(r.provider_commission)), egp(Number(r.agent_commission)), r.provider_ref]),
      ),
    };
  }

  /** كشف حساب وكيل لفترة */
  async statementCsv(adminId: number, agentId: number, range: Range, meta: RequestMeta) {
    const { fromUtc, toUtc } = rangeToUtc(range);
    const agent = await this.database.db.selectFrom('agents').select(['code']).where('id', '=', agentId).executeTakeFirst();
    if (!agent) throw Errors.notFound('AGENT');
    const rows = await this.database.db.selectFrom('journal_lines as l')
      .innerJoin('ledger_accounts as la', 'la.id', 'l.account_id')
      .innerJoin('journal_entries as e', 'e.id', 'l.entry_id')
      .select(['l.id', 'e.entry_type', 'e.description', 'l.direction', 'l.amount', 'l.balance_after', 'l.created_at'])
      .where('la.owner_type', '=', 'AGENT').where('la.owner_id', '=', agentId)
      .where('l.created_at', '>=', fromUtc).where('l.created_at', '<', toUtc)
      .orderBy('l.id').limit(MAX_EXPORT_ROWS).execute();
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'report.export', targetType: 'agent', targetId: agentId, meta, data: { kind: 'statement', ...range, rows: rows.length } });
    return {
      filename: `statement-${agent.code}-${range.from}_${range.to}.csv`,
      body: toCsv(['#', 'التاريخ', 'النوع', 'البيان', 'مدين (خارج)', 'دائن (داخل)', 'الرصيد بعد'],
        rows.map((r) => [r.id, cairoDateTime.format(new Date(r.created_at)).replace(',', ''), r.entry_type, r.description,
          r.direction === 'D' ? egp(Number(r.amount)) : null, r.direction === 'C' ? egp(Number(r.amount)) : null, egp(Number(r.balance_after))])),
    };
  }
}
