import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Database } from '../../common/db/database';
import type { ReconIssue, TxStatus } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { cairoDayStartUtc } from '../../common/time';
import { withTimeout, type StatementRow } from '../providers/adapters/provider-adapter';
import { ProvidersService } from '../providers/providers.service';
import { toCsv } from '../reports/reports.service';

const MAX_ROWS = 200_000;
const HEADERS = {
  reference: ['reference', 'ref', 'our_ref', 'client_ref', 'merchant_ref', 'المرجع'],
  providerRef: ['provider_ref', 'provider_reference', 'trx_id', 'transaction_id', 'مرجع المزود'],
  amount: ['amount', 'value', 'المبلغ'],
  status: ['status', 'state', 'الحالة'],
};
const SUCCESS_WORDS = new Set(['SUCCESS', 'SUCCEEDED', 'OK', 'APPROVED', 'COMPLETED', '00', 'ناجحة', 'نجحت']);
const FAILED_WORDS = new Set(['FAILED', 'FAIL', 'REJECTED', 'DECLINED', 'REVERSED', 'CANCELLED', 'فاشلة', 'فشلت']);

/** بداية ونهاية يوم القاهرة (YYYY-MM-DD) بالـ UTC */
function cairoDay(date: string) {
  const start = cairoDayStartUtc(new Date(`${date}T12:00:00Z`));
  return { start, end: cairoDayStartUtc(new Date(start.getTime() + 36 * 3_600_000)) };
}

/** CSV بسيط: فواصل، علامات تنصيص، وسطور ويندوز */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/**
 * يحوّل كشف المزود لسطور موحدة. الأعمدة المطلوبة: المرجع أو مرجع المزود، المبلغ (بالجنيه)، الحالة.
 * أي سطر مش مفهوم بيوقف التسوية برسالة فيها رقم السطر — ما بنتجاهلش سطور في الفلوس.
 */
export function parseStatement(csv: string): StatementRow[] {
  const rows = parseCsv(csv);
  if (rows.length < 2) throw Errors.badRequest('EMPTY_STATEMENT', 'الكشف فاضي');
  if (rows.length - 1 > MAX_ROWS) throw Errors.badRequest('STATEMENT_TOO_LARGE', `الكشف أكبر من ${MAX_ROWS} سطر`);
  const head = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (names: string[]) => head.findIndex((h) => names.includes(h));
  const idx = { reference: col(HEADERS.reference), providerRef: col(HEADERS.providerRef), amount: col(HEADERS.amount), status: col(HEADERS.status) };
  if (idx.amount < 0 || idx.status < 0 || (idx.reference < 0 && idx.providerRef < 0)) {
    throw Errors.badRequest('BAD_HEADER', 'أول سطر لازم يبقى أسماء الأعمدة: reference, provider_ref, amount, status');
  }
  return rows.slice(1).map((r, n) => {
    const line = n + 2;
    const get = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
    const amountText = get(idx.amount).replace(/[,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(amountText)) throw Errors.badRequest('BAD_ROW', `سطر ${line}: المبلغ "${get(idx.amount)}" مش رقم صحيح`);
    const [whole, frac = ''] = amountText.split('.');
    const amount = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
    const st = get(idx.status).toUpperCase();
    const status = SUCCESS_WORDS.has(st) ? 'SUCCESS' : FAILED_WORDS.has(st) ? 'FAILED' : null;
    if (!status) throw Errors.badRequest('BAD_ROW', `سطر ${line}: الحالة "${get(idx.status)}" مش مفهومة (SUCCESS أو FAILED)`);
    const reference = get(idx.reference).toUpperCase() || null;
    const providerRef = get(idx.providerRef) || null;
    if (!reference && !providerRef) throw Errors.badRequest('BAD_ROW', `سطر ${line}: مفيش مرجع`);
    return { reference, providerRef, amount, status };
  });
}

interface OurTx { id: number; public_ref: string; provider_ref: string | null; amount: number; status: TxStatus }
interface Item {
  transaction_id: number | null; public_ref: string | null; provider_ref: string | null; issue: ReconIssue;
  our_amount: number | null; provider_amount: number | null; our_status: string | null; provider_status: string | null;
}

/** المقارنة نفسها (من غير داتابيز) — عشان تبقى قابلة للاختبار لوحدها */
export function reconcile(ours: OurTx[], theirs: StatementRow[]) {
  const byRef = new Map(ours.map((t) => [t.public_ref, t]));
  const byProviderRef = new Map(ours.filter((t) => t.provider_ref).map((t) => [t.provider_ref!, t]));
  const seen = new Set<number>();
  const items: Item[] = [];
  let matched = 0;
  const providerSuccess = theirs.filter((r) => r.status === 'SUCCESS');

  for (const row of theirs) {
    const t = (row.reference && byRef.get(row.reference)) || (row.providerRef && byProviderRef.get(row.providerRef)) || undefined;
    if (t) seen.add(t.id);
    const base = {
      transaction_id: t?.id ?? null, public_ref: t?.public_ref ?? row.reference, provider_ref: row.providerRef ?? t?.provider_ref ?? null,
      our_amount: t ? t.amount : null, provider_amount: row.amount, our_status: t?.status ?? null, provider_status: row.status,
    };
    if (row.status === 'SUCCESS') {
      if (!t) items.push({ ...base, issue: 'MISSING_AT_US' });
      else if (t.status !== 'SUCCESS') items.push({ ...base, issue: 'STATUS_MISMATCH' });
      else if (t.amount !== row.amount) items.push({ ...base, issue: 'AMOUNT_MISMATCH' });
      else matched++;
    } else if (t?.status === 'SUCCESS') {
      // المزود بيقول فشلت واحنا اعتبرناها ناجحة وخصمنا من الوكيل
      items.push({ ...base, issue: 'STATUS_MISMATCH' });
    }
    // فاشلة عند الطرفين أو فاشلة عند المزود ومش عندنا: مفيش فلوس اتحركت، فمش بتتعد مطابقة ولا فرق
  }
  for (const t of ours) {
    if (t.status === 'SUCCESS' && !seen.has(t.id)) {
      items.push({
        transaction_id: t.id, public_ref: t.public_ref, provider_ref: t.provider_ref, issue: 'MISSING_AT_PROVIDER',
        our_amount: t.amount, provider_amount: null, our_status: t.status, provider_status: null,
      });
    }
  }
  const ourSuccess = ours.filter((t) => t.status === 'SUCCESS');
  return {
    items, matched,
    ourCount: ourSuccess.length, ourTotal: ourSuccess.reduce((s, t) => s + t.amount, 0),
    providerCount: providerSuccess.length, providerTotal: providerSuccess.reduce((s, r) => s + r.amount, 0),
  };
}

/**
 * التسوية اليومية مع كل مزود: عملياتنا في يوم (بتوقيت القاهرة) قصاد كشف المزود لنفس اليوم.
 * أي اختلاف بيتسجل كبند لازم موظف يقفله بملاحظة — والتصحيح الفعلي (لو فيه فلوس)
 * بيتم من الأدوات الموجودة: حل العملية يدويًا، أو تسوية محفظة بموافقة موظف تاني.
 */
@Injectable()
export class ReconciliationService {
  constructor(private readonly database: Database, private readonly providers: ProvidersService, private readonly audit: AuditService) {}

  private async ours(providerId: number, date: string): Promise<OurTx[]> {
    const { start, end } = cairoDay(date);
    const rows = await this.database.db.selectFrom('transactions')
      .select(['id', 'public_ref', 'provider_ref', 'amount', 'status'])
      .where('provider_id', '=', providerId).where('created_at', '>=', start).where('created_at', '<', end).execute();
    return rows.map((r) => ({ ...r, id: Number(r.id), amount: Number(r.amount) }));
  }

  async run(adminId: number, input: { providerId: number; date: string; csv?: string; fileName?: string }, meta: RequestMeta) {
    const provider = await this.database.db.selectFrom('providers').select(['id', 'name']).where('id', '=', input.providerId).executeTakeFirst();
    if (!provider) throw Errors.notFound('PROVIDER');
    if (input.date >= new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date())) {
      throw Errors.badRequest('DAY_NOT_CLOSED', 'التسوية بتتعمل على يوم خلص — اختار يوم قبل النهارده');
    }

    let rows: StatementRow[];
    let source: 'UPLOAD' | 'PROVIDER_API' = 'UPLOAD';
    if (input.csv) {
      rows = parseStatement(input.csv);
    } else {
      const { adapter, ctx } = await this.providers.getProviderRuntime(input.providerId);
      if (!adapter.statement) throw Errors.badRequest('STATEMENT_REQUIRED', 'المزود ده ما بيوفرش كشف بالـ API — ارفع ملف الكشف');
      rows = await withTimeout(Math.max(ctx.timeoutMs, 30_000), () => adapter.statement!(ctx, input.date));
      source = 'PROVIDER_API';
    }

    const result = reconcile(await this.ours(input.providerId, input.date), rows);
    return this.database.tx(async (trx) => {
      const r = await trx.insertInto('reconciliation_runs').values({
        provider_id: input.providerId, business_date: input.date, status: result.items.length ? 'MISMATCHES' : 'MATCHED',
        source, file_name: input.fileName?.slice(0, 160) ?? null,
        our_count: result.ourCount, our_total: result.ourTotal, provider_count: result.providerCount, provider_total: result.providerTotal,
        matched_count: result.matched, mismatch_count: result.items.length, created_by: adminId, finished_at: new Date(),
      }).executeTakeFirstOrThrow();
      const runId = Number(r.insertId);
      for (let i = 0; i < result.items.length; i += 500) {
        await trx.insertInto('reconciliation_items').values(result.items.slice(i, i + 500).map((it) => ({ ...it, run_id: runId, resolved: false }))).execute();
      }
      await this.audit.log({
        actorType: 'ADMIN', actorId: adminId, action: 'reconciliation.run', targetType: 'reconciliation_run', targetId: runId, meta,
        data: { providerId: input.providerId, date: input.date, source, rows: rows.length, mismatches: result.items.length },
      }, trx);
      return { id: runId, status: result.items.length ? 'MISMATCHES' : 'MATCHED', mismatches: result.items.length, matched: result.matched };
    });
  }

  async list(q: { providerId?: number; page: number; pageSize: number }) {
    let query = this.database.db.selectFrom('reconciliation_runs as r').innerJoin('providers as p', 'p.id', 'r.provider_id')
      .leftJoin('admin_users as u', 'u.id', 'r.created_by');
    if (q.providerId) query = query.where('r.provider_id', '=', q.providerId);
    const [items, total] = await Promise.all([
      query.select([
        'r.id', 'r.provider_id', 'p.name as provider', 'r.business_date', 'r.status', 'r.source', 'r.file_name', 'r.our_count', 'r.our_total',
        'r.provider_count', 'r.provider_total', 'r.matched_count', 'r.mismatch_count', 'r.started_at', 'u.full_name as created_by_name',
      ]).select((eb) => eb.selectFrom('reconciliation_items as i').whereRef('i.run_id', '=', 'r.id').where('i.resolved', '=', false)
        .select(eb.fn.countAll<number>().as('n')).as('open_items'))
        .orderBy('r.id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return {
      items: items.map((i) => ({
        ...i, business_date: fmtDate(i.business_date), our_total: Number(i.our_total), provider_total: Number(i.provider_total), open_items: Number(i.open_items ?? 0),
      })),
      total: Number(total.c),
    };
  }

  async get(id: number) {
    const run = await this.database.db.selectFrom('reconciliation_runs as r').innerJoin('providers as p', 'p.id', 'r.provider_id')
      .leftJoin('admin_users as u', 'u.id', 'r.created_by')
      .select(['r.id', 'r.provider_id', 'p.name as provider', 'r.business_date', 'r.status', 'r.source', 'r.file_name', 'r.our_count', 'r.our_total',
        'r.provider_count', 'r.provider_total', 'r.matched_count', 'r.mismatch_count', 'r.started_at', 'u.full_name as created_by_name'])
      .where('r.id', '=', id).executeTakeFirst();
    if (!run) throw Errors.notFound('RECONCILIATION');
    const items = await this.database.db.selectFrom('reconciliation_items as i').leftJoin('admin_users as u', 'u.id', 'i.resolved_by')
      .leftJoin('transactions as t', 't.id', 'i.transaction_id')
      .select(['i.id', 'i.transaction_id', 'i.public_ref', 'i.provider_ref', 'i.issue', 'i.our_amount', 'i.provider_amount', 'i.our_status',
        'i.provider_status', 'i.resolved', 'i.resolved_at', 'i.resolution_note', 'u.full_name as resolved_by_name', 't.status as current_status'])
      .where('i.run_id', '=', id).orderBy('i.resolved').orderBy('i.id').limit(5000).execute();
    return {
      ...run, business_date: fmtDate(run.business_date), our_total: Number(run.our_total), provider_total: Number(run.provider_total),
      items: items.map((i) => ({
        ...i, resolved: Boolean(i.resolved),
        our_amount: i.our_amount == null ? null : Number(i.our_amount), provider_amount: i.provider_amount == null ? null : Number(i.provider_amount),
      })),
    };
  }

  async resolveItem(adminId: number, itemId: number, note: string, meta: RequestMeta) {
    const r = await this.database.db.updateTable('reconciliation_items')
      .set({ resolved: true, resolved_by: adminId, resolved_at: new Date(), resolution_note: note })
      .where('id', '=', itemId).where('resolved', '=', false).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.conflict('ALREADY_RESOLVED', 'البند ده اتقفل قبل كده أو مش موجود');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'reconciliation.item_resolve', targetType: 'reconciliation_item', targetId: itemId, meta });
  }

  /** كشفنا لنفس اليوم بنفس صيغة الملف — للمراجعة أو لإرساله للمزود */
  async exportOurs(adminId: number, providerId: number, date: string, meta: RequestMeta) {
    const rows = await this.ours(providerId, date);
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'report.export', targetType: 'provider', targetId: providerId, meta, data: { kind: 'reconciliation', date } });
    const final = rows.filter((r) => r.status === 'SUCCESS' || r.status === 'FAILED');
    return {
      filename: `payhub-${providerId}-${date}.csv`,
      body: toCsv(['reference', 'provider_ref', 'amount', 'status'], final.map((r) => [r.public_ref, r.provider_ref ?? '', (r.amount / 100).toFixed(2), r.status])),
    };
  }

  async openItemsCount() {
    const r = await this.database.db.selectFrom('reconciliation_items').select((eb) => eb.fn.countAll<number>().as('n'))
      .where('resolved', '=', false).executeTakeFirstOrThrow();
    return Number(r.n);
  }
}

function fmtDate(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  // DATE بيرجع منتصف الليل بتوقيت السيرفر (UTC في الاتصال)
  return d.toISOString().slice(0, 10);
}
