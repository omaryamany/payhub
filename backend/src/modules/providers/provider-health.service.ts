import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { sql } from 'kysely';
import { env } from '../../config/env';
import { AuditService } from '../../common/audit/audit.service';
import { Database } from '../../common/db/database';
import type { ProviderEventKind } from '../../common/db/types';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { providerFloatCode } from '../ledger/ledger.service';
import { PaymentsService } from '../payments/payments.service';
import { withTimeout } from './adapters/provider-adapter';
import { ProvidersService } from './providers.service';

/** تنبيه الرصيد المنخفض ما يتكررش أكتر من مرة كل 6 ساعات لنفس المزود */
const LOW_FLOAT_REPEAT_MS = 6 * 3_600_000;

type Actor = { type: 'SYSTEM' | 'ADMIN' | 'PROVIDER'; id: number | null };

/**
 * جاهزية المزودين:
 *  - صحة كل مزود (نسبة النجاح / الردود المش مفهومة / زمن الرد) آخر ساعة و24 ساعة
 *  - اختبار الاتصال ومزامنة الرصيد الحقيقي عند المزود
 *  - قاطع الدائرة: مزود بيعمل timeouts كتير بيتشال من التوجيه مؤقتًا
 *  - تنبيه رصيد منخفض
 *  - استقبال إشعارات المزود (callbacks) الموقعة
 */
@Injectable()
export class ProviderHealthService {
  private readonly log = new Logger(ProviderHealthService.name);
  private running = { circuit: false, float: false, balance: false };

  constructor(
    private readonly database: Database,
    private readonly providers: ProvidersService,
    private readonly payments: PaymentsService,
    private readonly audit: AuditService,
  ) {}

  private event(providerId: number, kind: ProviderEventKind, ok: boolean, message: string | null, actor: Actor = { type: 'SYSTEM', id: null }) {
    return this.database.db.insertInto('provider_events').values({
      provider_id: providerId, kind, ok, message: message?.slice(0, 255) ?? null, actor_type: actor.type, actor_id: actor.id,
    }).execute();
  }

  // ================================================================ تفاصيل المزود
  async detail(id: number) {
    const db = this.database.db;
    const p = await db.selectFrom('providers').selectAll().where('id', '=', id).executeTakeFirst();
    if (!p) throw Errors.notFound('PROVIDER');
    const now = new Date();
    const [float, events, routes, h1, h24, series] = await Promise.all([
      db.selectFrom('ledger_accounts').select('balance').where('code', '=', providerFloatCode(id)).executeTakeFirst(),
      db.selectFrom('provider_events as e').leftJoin('admin_users as u', (j) => j.onRef('u.id', '=', 'e.actor_id').on('e.actor_type', '=', 'ADMIN'))
        .select(['e.id', 'e.kind', 'e.ok', 'e.message', 'e.actor_type', 'u.full_name as actor', 'e.created_at'])
        .where('e.provider_id', '=', id).orderBy('e.id', 'desc').limit(50).execute(),
      db.selectFrom('provider_services as ps').innerJoin('services as s', 's.id', 'ps.service_id')
        .select(['ps.id', 's.id as service_id', 's.code', 's.name_ar', 's.status as service_status', 'ps.provider_service_code',
          'ps.commission_bp', 'ps.commission_fixed', 'ps.priority', 'ps.status'])
        .where('ps.provider_id', '=', id).orderBy('s.sort_order').orderBy('s.id').execute(),
      this.stats(id, new Date(now.getTime() - 3_600_000)),
      this.stats(id, new Date(now.getTime() - 86_400_000)),
      this.hourly(id, new Date(now.getTime() - 86_400_000)),
    ]);

    const adapter = this.providers.adapterFor(p.adapter);
    const config = this.providers.contextFor(p).config;
    const floatBalance = Number(float?.balance ?? 0);
    const reported = p.reported_balance == null ? null : Number(p.reported_balance);
    return {
      id: p.id, code: p.code, name: p.name, status: p.status, timeout_ms: p.timeout_ms, low_float_alert: Number(p.low_float_alert),
      created_at: p.created_at, updated_at: p.updated_at,
      adapter: this.providers.describe(adapter),
      // أسماء الحقول المتسجلة بس — القيم السرية ما بتطلعش، والمش سرية بتطلع عشان الموظف يراجعها
      credentials: adapter.configFields.map((f) => ({
        key: f.key, label: f.label, secret: f.secret, required: f.required, hint: f.hint ?? null,
        configured: config[f.key] != null && config[f.key] !== '',
        value: f.secret ? null : config[f.key] ?? null,
      })),
      float: {
        balance: floatBalance, lowAlert: Number(p.low_float_alert), low: floatBalance < Number(p.low_float_alert),
        reported, reportedAt: p.reported_balance_at, difference: reported == null ? null : reported - floatBalance,
      },
      lastTest: p.last_test_at ? { at: p.last_test_at, ok: Boolean(p.last_test_ok), message: p.last_test_message } : null,
      circuit: {
        enabled: Boolean(p.circuit_enabled), windowMin: p.circuit_window_min, minSample: p.circuit_min_sample,
        errorPct: p.circuit_error_pct, cooldownSec: p.circuit_cooldown_sec,
        open: p.circuit_open_until != null && p.circuit_open_until > now, openUntil: p.circuit_open_until, since: p.circuit_since,
      },
      health: { h1, h24, series },
      routes: routes.map((r) => ({ ...r, commission_fixed: Number(r.commission_fixed) })),
      events: events.map((e) => ({ ...e, ok: Boolean(e.ok) })),
      callbackPath: `/api/provider-callbacks/${p.code}`,
    };
  }

  /** إحصائيات الإرسال من وقت معين: النتيجة الأولى من المزود وزمن الرد */
  async stats(providerId: number, since: Date) {
    const base = this.database.db.selectFrom('transactions')
      .where('provider_id', '=', providerId).where('created_at', '>=', since).where('send_outcome', 'is not', null);
    const r = await base.select([
      sql<number>`COUNT(*)`.as('total'),
      sql<number>`COALESCE(SUM(send_outcome = 'SUCCESS'),0)`.as('success'),
      sql<number>`COALESCE(SUM(send_outcome = 'FAILED'),0)`.as('failed'),
      sql<number>`COALESCE(SUM(send_outcome = 'UNKNOWN'),0)`.as('unknown'),
      sql<number>`AVG(provider_latency_ms)`.as('avg'),
      sql<number>`MAX(provider_latency_ms)`.as('max'),
    ]).executeTakeFirstOrThrow();
    const total = Number(r.total);
    let p95: number | null = null;
    if (total > 0) {
      const off = Math.min(total - 1, Math.floor(total * 0.95));
      const row = await base.select('provider_latency_ms').where('provider_latency_ms', 'is not', null)
        .orderBy('provider_latency_ms').limit(1).offset(off).executeTakeFirst();
      p95 = row?.provider_latency_ms ?? null;
    }
    const unknown = Number(r.unknown);
    return {
      total, success: Number(r.success), failed: Number(r.failed), unknown,
      successRate: total ? Number(r.success) / total : null,
      unknownRate: total ? unknown / total : null,
      latency: { avg: r.avg == null ? null : Math.round(Number(r.avg)), max: r.max == null ? null : Number(r.max), p95 },
    };
  }

  /** عدد العمليات والردود المش مفهومة بالساعة (UTC) آخر 24 ساعة — للرسم */
  private async hourly(providerId: number, since: Date) {
    const bucket = sql<string>`DATE_FORMAT(created_at, '%Y-%m-%dT%H:00:00Z')`;
    const rows = await this.database.db.selectFrom('transactions')
      .select([bucket.as('hour'), sql<number>`COUNT(*)`.as('total'), sql<number>`COALESCE(SUM(send_outcome = 'UNKNOWN'),0)`.as('unknown'),
        sql<number>`COALESCE(SUM(send_outcome = 'FAILED'),0)`.as('failed'), sql<number>`AVG(provider_latency_ms)`.as('avg')])
      .where('provider_id', '=', providerId).where('created_at', '>=', since).where('send_outcome', 'is not', null)
      .groupBy(bucket).orderBy(bucket).execute();
    return rows.map((r) => ({ hour: r.hour, total: Number(r.total), unknown: Number(r.unknown), failed: Number(r.failed), avgLatency: r.avg == null ? null : Math.round(Number(r.avg)) }));
  }

  // ================================================================ اختبار الاتصال
  async test(adminId: number, id: number, meta: RequestMeta) {
    const { provider, adapter, ctx } = await this.runtime(id);
    const started = Date.now();
    let ok: boolean;
    let message: string;
    try {
      if (adapter.testConnection) {
        const r = await withTimeout(ctx.timeoutMs, () => adapter.testConnection!(ctx));
        ok = r.ok; message = r.message ?? (r.ok ? 'متصل' : 'فشل الاتصال');
      } else if (adapter.balance) {
        const b = await withTimeout(ctx.timeoutMs, () => adapter.balance!(ctx));
        ok = true; message = `متصل — الرصيد عند المزود ${(b / 100).toFixed(2)} ج.م`;
      } else {
        throw Errors.badRequest('TEST_NOT_SUPPORTED', 'نوع الربط ده ما بيدعمش اختبار الاتصال');
      }
    } catch (e) {
      if (e instanceof AppError) throw e;
      ok = false;
      message = e instanceof Error && e.message === 'Provider timeout' ? `المزود ما ردش خلال ${ctx.timeoutMs / 1000} ثانية` : 'خطأ في الاتصال بالمزود';
      this.log.warn({ providerId: id, err: e instanceof Error ? e.message : String(e) }, 'Provider connection test failed');
    }
    const latencyMs = Date.now() - started;
    const text = `${message} (${latencyMs}ms)`.slice(0, 255);
    await this.database.db.updateTable('providers').set({ last_test_at: new Date(), last_test_ok: ok, last_test_message: text }).where('id', '=', id).execute();
    await this.event(id, 'TEST', ok, text, { type: 'ADMIN', id: adminId });
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.test', targetType: 'provider', targetId: id, meta, data: { ok, latencyMs, code: provider.code } });
    return { ok, message, latencyMs };
  }

  // ================================================================ رصيد المزود
  /** نسأل المزود عن رصيدنا الحقيقي عنده ونقارنه بالرصيد في دفاترنا */
  async syncBalance(id: number, actor: Actor) {
    const { adapter, ctx } = await this.runtime(id);
    if (!adapter.balance) throw Errors.badRequest('BALANCE_NOT_SUPPORTED', 'نوع الربط ده ما بيدعمش قراءة الرصيد');
    let reported: number;
    try {
      reported = Math.round(await withTimeout(ctx.timeoutMs, () => adapter.balance!(ctx)));
      if (!Number.isSafeInteger(reported)) throw new Error('invalid balance');
    } catch (e) {
      await this.event(id, 'BALANCE', false, 'تعذر قراءة الرصيد من المزود', actor);
      this.log.warn({ providerId: id, err: e instanceof Error ? e.message : String(e) }, 'Provider balance sync failed');
      throw new AppError(502, 'PROVIDER_UNREACHABLE', 'المزود ما ردش — حاول تاني');
    }
    await this.database.db.updateTable('providers').set({ reported_balance: reported, reported_balance_at: new Date() }).where('id', '=', id).execute();
    const ours = Number((await this.database.db.selectFrom('ledger_accounts').select('balance').where('code', '=', providerFloatCode(id)).executeTakeFirstOrThrow()).balance);
    const diff = reported - ours;
    await this.event(id, 'BALANCE', diff === 0, `عند المزود ${(reported / 100).toFixed(2)} — عندنا ${(ours / 100).toFixed(2)}${diff ? ` — فرق ${(diff / 100).toFixed(2)}` : ''}`, actor);
    return { reported, ours, difference: diff };
  }

  async resetCircuit(adminId: number, id: number, meta: RequestMeta) {
    const r = await this.database.db.updateTable('providers').set({ circuit_open_until: null, circuit_since: new Date() })
      .where('id', '=', id).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('PROVIDER');
    await this.event(id, 'CIRCUIT_CLOSE', true, 'اتقفل يدويًا — المزود رجع للتوجيه', { type: 'ADMIN', id: adminId });
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.circuit_reset', targetType: 'provider', targetId: id, meta });
  }

  private async runtime(id: number) {
    const p = await this.database.db.selectFrom('providers').select('id').where('id', '=', id).executeTakeFirst();
    if (!p) throw Errors.notFound('PROVIDER');
    return this.providers.getProviderRuntime(id);
  }

  // ================================================================ قاطع الدائرة
  /**
   * لكل مزود شغال: لو نسبة الردود المش مفهومة (UNKNOWN) في آخر N دقيقة عدّت الحد
   * (وعدد العمليات كفاية عشان الحكم يبقى عادل) → نشيله من التوجيه لمدة التهدئة.
   * بعد التهدئة بيرجع، والحساب بيبدأ من جديد من لحظة رجوعه (مش بالعمليات القديمة).
   */
  async evaluateCircuits(now = new Date()) {
    const list = await this.database.db.selectFrom('providers')
      .select(['id', 'name', 'circuit_window_min', 'circuit_min_sample', 'circuit_error_pct', 'circuit_cooldown_sec', 'circuit_open_until', 'circuit_since'])
      .where('status', '=', 'ACTIVE').where('circuit_enabled', '=', true).execute();
    const changes: { providerId: number; action: 'OPEN' | 'CLOSE' }[] = [];
    for (const p of list) {
      if (p.circuit_open_until) {
        if (p.circuit_open_until > now) continue;
        await this.database.db.updateTable('providers').set({ circuit_open_until: null, circuit_since: now })
          .where('id', '=', p.id).where('circuit_open_until', '=', p.circuit_open_until).execute();
        await this.event(p.id, 'CIRCUIT_CLOSE', true, 'انتهت فترة التهدئة — المزود رجع للتوجيه');
        changes.push({ providerId: p.id, action: 'CLOSE' });
        continue;
      }
      const windowStart = new Date(now.getTime() - p.circuit_window_min * 60_000);
      const since = p.circuit_since && p.circuit_since > windowStart ? p.circuit_since : windowStart;
      const r = await this.database.db.selectFrom('transactions')
        .select([sql<number>`COUNT(*)`.as('total'), sql<number>`COALESCE(SUM(send_outcome = 'UNKNOWN'),0)`.as('unknown')])
        .where('provider_id', '=', p.id).where('created_at', '>=', since).where('send_outcome', 'is not', null)
        .executeTakeFirstOrThrow();
      const total = Number(r.total);
      const unknown = Number(r.unknown);
      if (total < p.circuit_min_sample || unknown * 100 < p.circuit_error_pct * total) continue;
      const until = new Date(now.getTime() + p.circuit_cooldown_sec * 1000);
      const res = await this.database.db.updateTable('providers').set({ circuit_open_until: until })
        .where('id', '=', p.id).where('circuit_open_until', 'is', null).executeTakeFirst();
      if (Number(res.numUpdatedRows) === 0) continue;
      const pct = Math.round((unknown * 100) / total);
      await this.event(p.id, 'CIRCUIT_OPEN', false, `${unknown} من ${total} عملية من غير رد واضح (${pct}%) — اتشال من التوجيه ${Math.round(p.circuit_cooldown_sec / 60)} دقيقة`);
      await this.audit.log({ actorType: 'SYSTEM', actorId: null, action: 'provider.circuit_open', targetType: 'provider', targetId: p.id, data: { total, unknown, until } });
      this.log.warn({ providerId: p.id, total, unknown }, 'Provider circuit opened');
      changes.push({ providerId: p.id, action: 'OPEN' });
    }
    return changes;
  }

  // ================================================================ تنبيه الرصيد المنخفض
  async checkLowFloat(now = new Date()) {
    const rows = await this.database.db.selectFrom('providers as p')
      .innerJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'p.id').on('la.owner_type', '=', 'PROVIDER'))
      .select(['p.id', 'p.low_float_alert', 'p.low_float_alerted_at', 'la.balance'])
      .where('p.status', '=', 'ACTIVE').where('p.low_float_alert', '>', 0).execute();
    const alerted: number[] = [];
    for (const r of rows) {
      const bal = Number(r.balance);
      const limit = Number(r.low_float_alert);
      if (bal < limit) {
        if (r.low_float_alerted_at && now.getTime() - r.low_float_alerted_at.getTime() < LOW_FLOAT_REPEAT_MS) continue;
        await this.database.db.updateTable('providers').set({ low_float_alerted_at: now }).where('id', '=', r.id).execute();
        await this.event(r.id, 'LOW_FLOAT', false, `الرصيد ${(bal / 100).toFixed(2)} أقل من حد التنبيه ${(limit / 100).toFixed(2)} — محتاج تمويل`);
        alerted.push(r.id);
      } else if (r.low_float_alerted_at) {
        await this.database.db.updateTable('providers').set({ low_float_alerted_at: null }).where('id', '=', r.id).execute();
        await this.event(r.id, 'FLOAT_OK', true, `الرصيد رجع فوق حد التنبيه (${(bal / 100).toFixed(2)})`);
      }
    }
    return alerted;
  }

  // ================================================================ إشعارات المزود
  /**
   * إشعار من المزود بنتيجة عملية (بدل ما نستنى الاستعلام الدوري).
   * أي طلب توقيعه مش سليم بيترفض ويتسجل — والعملية لازم تكون متبعتة لنفس المزود.
   */
  async handleCallback(code: string, headers: Record<string, string | undefined>, rawBody: Buffer | undefined) {
    const p = await this.database.db.selectFrom('providers').select(['id']).where('code', '=', code).executeTakeFirst();
    if (!p) throw Errors.notFound('PROVIDER');
    const { adapter, ctx } = await this.providers.getProviderRuntime(p.id);
    if (!adapter.parseCallback) throw Errors.notFound('PROVIDER');
    if (!rawBody?.length) throw Errors.badRequest('EMPTY_BODY', 'empty body');

    const parsed = adapter.parseCallback(ctx, headers, rawBody);
    if (!parsed.ok) {
      await this.event(p.id, 'CALLBACK_REJECTED', false, parsed.reason, { type: 'PROVIDER', id: null });
      throw new AppError(401, 'INVALID_SIGNATURE', 'invalid signature');
    }
    const r = parsed.result;
    const tx = await this.database.db.selectFrom('transactions').select(['id', 'provider_id', 'status'])
      .where('public_ref', '=', r.publicRef).executeTakeFirst();
    if (!tx || tx.provider_id !== p.id) {
      await this.event(p.id, 'CALLBACK_REJECTED', false, `مرجع مش معروف للمزود ده: ${r.publicRef}`, { type: 'PROVIDER', id: null });
      throw Errors.notFound('TRANSACTION');
    }
    const changed = await this.payments.finalize(tx.id, r.outcome, {
      providerRef: r.providerRef, code: r.code, message: r.message, receiptData: r.receiptData,
    }, 'SYSTEM', null, 'إشعار من المزود');
    await this.event(p.id, 'CALLBACK', true, `${r.publicRef} ← ${r.outcome}${changed ? '' : ' (كانت منتهية قبلها)'}`, { type: 'PROVIDER', id: null });
    return { ok: true, applied: changed };
  }

  // ================================================================ المهام الدورية
  @Interval(60_000)
  async circuitJob() {
    if (this.running.circuit || env().NODE_ENV === 'test') return;
    this.running.circuit = true;
    try { await this.evaluateCircuits(); } catch (e) { this.log.error(e, 'Circuit job failed'); } finally { this.running.circuit = false; }
  }

  @Interval(300_000)
  async lowFloatJob() {
    if (this.running.float || env().NODE_ENV === 'test') return;
    this.running.float = true;
    try { await this.checkLowFloat(); } catch (e) { this.log.error(e, 'Low float job failed'); } finally { this.running.float = false; }
  }

  @Interval(900_000)
  async balanceJob() {
    if (this.running.balance || env().NODE_ENV === 'test') return;
    this.running.balance = true;
    try {
      const list = await this.database.db.selectFrom('providers').select(['id', 'adapter']).where('status', '=', 'ACTIVE').execute();
      for (const p of list) {
        if (!this.providers.adapterFor(p.adapter).balance) continue;
        await this.syncBalance(p.id, { type: 'SYSTEM', id: null }).catch(() => undefined);
      }
    } catch (e) {
      this.log.error(e, 'Balance sync job failed');
    } finally {
      this.running.balance = false;
    }
  }
}
