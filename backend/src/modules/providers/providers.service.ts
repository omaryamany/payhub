import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { LedgerService, providerFloatCode, SYS } from '../ledger/ledger.service';
import { MockAdapter } from './adapters/mock.adapter';
import type { ProviderAdapter, ProviderContext } from './adapters/provider-adapter';

export interface ProviderSettingsPatch {
  name?: string;
  timeoutMs?: number;
  lowFloatAlert?: number;
  circuit?: { enabled?: boolean; windowMin?: number; minSample?: number; errorPct?: number; cooldownSec?: number };
}

export interface RouteCandidate {
  providerId: number;
  providerCode: string;
  adapter: ProviderAdapter;
  ctx: ProviderContext;
  providerServiceCode: string;
  commissionBp: number;
  commissionFixed: number;
}

@Injectable()
export class ProvidersService {
  // سجل الـ adapters المتاحة. لإضافة مزود: سجّل الـ adapter هنا + سطر في جدول providers
  private readonly adapters = new Map<string, ProviderAdapter>([['mock', new MockAdapter()]]);

  constructor(
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  adapterFor(name: string): ProviderAdapter {
    const a = this.adapters.get(name);
    if (!a) throw new Error(`No adapter registered: ${name}`);
    return a;
  }

  contextFor(p: { config_enc: Buffer | null; timeout_ms: number }): ProviderContext {
    const config = p.config_enc ? JSON.parse(this.crypto.decrypt(p.config_enc, 'providers.config')) : {};
    return { config, timeoutMs: p.timeout_ms };
  }

  async getProviderRuntime(providerId: number) {
    const p = await this.database.db.selectFrom('providers').selectAll().where('id', '=', providerId).executeTakeFirstOrThrow();
    return { provider: p, adapter: this.adapterFor(p.adapter), ctx: this.contextFor(p) };
  }

  /**
   * التوجيه: المزودين اللي بيقدموا الخدمة، مرتبين بالأولوية،
   * بشرط المزود شغال، ورصيده المقدم يكفي تكلفة العملية،
   * وقاطع الدائرة بتاعه مش مفتوح (يعني مش بيعمل timeouts كتير دلوقتي).
   */
  async route(serviceId: number, amount: number): Promise<RouteCandidate[]> {
    const rows = await this.database.db
      .selectFrom('provider_services as ps')
      .innerJoin('providers as p', 'p.id', 'ps.provider_id')
      .innerJoin('ledger_accounts as la', (j) =>
        j.onRef('la.owner_id', '=', 'p.id').on('la.owner_type', '=', 'PROVIDER'))
      .select([
        'p.id', 'p.code', 'p.adapter', 'p.config_enc', 'p.timeout_ms', 'la.balance',
        'ps.provider_service_code', 'ps.commission_bp', 'ps.commission_fixed',
      ])
      .where('ps.service_id', '=', serviceId)
      .where('ps.status', '=', 'ACTIVE')
      .where('p.status', '=', 'ACTIVE')
      .where((eb) => eb.or([eb('p.circuit_open_until', 'is', null), eb('p.circuit_open_until', '<=', new Date())]))
      .orderBy('ps.priority')
      .execute();
    return rows
      .filter((r) => Number(r.balance) >= amount)
      .map((r) => ({
        providerId: r.id,
        providerCode: r.code,
        adapter: this.adapterFor(r.adapter),
        ctx: this.contextFor(r),
        providerServiceCode: r.provider_service_code,
        commissionBp: r.commission_bp,
        commissionFixed: Number(r.commission_fixed),
      }));
  }

  // ------------------------------------------------------------------ admin
  async list() {
    const rows = await this.database.db
      .selectFrom('providers as p')
      .leftJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'p.id').on('la.owner_type', '=', 'PROVIDER'))
      .select(['p.id', 'p.code', 'p.name', 'p.adapter', 'p.status', 'p.timeout_ms', 'p.low_float_alert', 'la.balance',
        'p.circuit_enabled', 'p.circuit_open_until', 'p.reported_balance', 'p.reported_balance_at', 'p.last_test_at', 'p.last_test_ok'])
      .select(sql<number>`p.config_enc IS NOT NULL`.as('has_credentials'))
      .orderBy('p.id')
      .execute();
    const now = new Date();
    return rows.map((r) => ({
      ...r,
      circuit_enabled: Boolean(r.circuit_enabled),
      circuitOpen: r.circuit_open_until != null && r.circuit_open_until > now,
      reported_balance: r.reported_balance == null ? null : Number(r.reported_balance),
      last_test_ok: r.last_test_ok == null ? null : Boolean(r.last_test_ok),
      adapterLabel: this.adapters.get(r.adapter)?.label ?? r.adapter,
      has_credentials: Boolean(Number(r.has_credentials)),
      low_float_alert: Number(r.low_float_alert),
      floatBalance: Number(r.balance ?? 0),
      lowFloat: Number(r.balance ?? 0) < Number(r.low_float_alert),
    }));
  }

  /** الـ adapters المسجلة في الكود — المزود الجديد لازم يستخدم واحد منهم */
  adapterNames() { return [...this.adapters.keys()]; }

  /** وصف كل adapter: بيانات الربط المطلوبة وإيه اللي بيدعمه — الواجهة بتبني الفورم منه */
  adapterInfo() {
    return [...this.adapters.values()].map((a) => this.describe(a));
  }

  describe(a: ProviderAdapter) {
    return {
      name: a.name, label: a.label, fields: a.configFields,
      supports: { test: !!a.testConnection, balance: !!a.balance, statement: !!a.statement, callback: !!a.parseCallback },
    };
  }

  async create(adminId: number, input: { code: string; name: string; adapter: string; timeoutMs: number; lowFloatAlert: number }, meta: RequestMeta) {
    if (!this.adapters.has(input.adapter)) throw Errors.badRequest('UNKNOWN_ADAPTER', 'نوع الربط ده مش متاح في النظام');
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx.insertInto('providers').values({
          code: input.code, name: input.name, adapter: input.adapter, config_enc: null,
          // المزود الجديد بيبدأ موقوف لحد ما بيانات الربط تتسجل ويتجرب
          status: 'DISABLED', timeout_ms: input.timeoutMs, low_float_alert: input.lowFloatAlert,
        }).executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.ledger.createProviderFloat(trx, id, input.name);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.create', targetType: 'provider', targetId: id, meta, data: { code: input.code, adapter: input.adapter } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_CODE', 'كود المزود مستخدم قبل كده');
      throw e;
    }
  }

  async updateSettings(adminId: number, id: number, p: ProviderSettingsPatch, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const exists = await trx.selectFrom('providers').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!exists) throw Errors.notFound('PROVIDER');
      const c = p.circuit;
      await trx.updateTable('providers').set({
        ...(p.name != null ? { name: p.name } : {}),
        ...(p.timeoutMs != null ? { timeout_ms: p.timeoutMs } : {}),
        ...(p.lowFloatAlert != null ? { low_float_alert: p.lowFloatAlert, low_float_alerted_at: null } : {}),
        ...(c?.enabled != null ? { circuit_enabled: c.enabled } : {}),
        // إيقاف القاطع بيقفل الدائرة فورًا
        ...(c?.enabled === false ? { circuit_open_until: null, circuit_since: new Date() } : {}),
        ...(c?.windowMin != null ? { circuit_window_min: c.windowMin } : {}),
        ...(c?.minSample != null ? { circuit_min_sample: c.minSample } : {}),
        ...(c?.errorPct != null ? { circuit_error_pct: c.errorPct } : {}),
        ...(c?.cooldownSec != null ? { circuit_cooldown_sec: c.cooldownSec } : {}),
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.update', targetType: 'provider', targetId: id, meta, data: { ...p } }, trx);
    });
  }

  async setStatus(adminId: number, id: number, status: 'ACTIVE' | 'DISABLED', meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const r = await trx.updateTable('providers').set({ status }).where('id', '=', id).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('PROVIDER');
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.status', targetType: 'provider', targetId: id, meta, data: { status } }, trx);
    });
  }

  /**
   * بيانات دخول المزود بتتخزن مشفرة، وما بترجعش للواجهة أبدًا.
   * دمج مش استبدال: الحقل الفاضي = سيب القيمة القديمة، و remove = امسح الحقل.
   * أي مفتاح مش من حقول الـ adapter بيترفض، والحقول المطلوبة لازم تبقى موجودة بعد الدمج.
   */
  async setCredentials(adminId: number, id: number, input: { config: Record<string, string>; remove?: string[] }, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const p = await trx.selectFrom('providers').select(['adapter', 'config_enc', 'timeout_ms']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw Errors.notFound('PROVIDER');
      const fields = this.adapterFor(p.adapter).configFields;
      const allowed = new Set(fields.map((f) => f.key));
      const unknown = [...Object.keys(input.config), ...(input.remove ?? [])].filter((k) => !allowed.has(k));
      if (unknown.length) throw Errors.badRequest('UNKNOWN_CONFIG_KEYS', 'حقول مش معروفة لنوع الربط ده', { keys: unknown });

      const current = this.contextFor(p).config;
      const next: Record<string, string> = { ...current };
      const changed: string[] = [];
      for (const [k, v] of Object.entries(input.config)) {
        if (v.trim() === '') continue;
        if (next[k] !== v) changed.push(k);
        next[k] = v;
      }
      for (const k of input.remove ?? []) {
        if (k in next) { delete next[k]; changed.push(k); }
      }
      const missing = fields.filter((f) => f.required && !next[f.key]).map((f) => f.key);
      if (missing.length) throw Errors.badRequest('MISSING_CONFIG_KEYS', 'فيه حقول مطلوبة ناقصة', { keys: missing });

      const enc = Object.keys(next).length ? this.crypto.encrypt(JSON.stringify(next), 'providers.config') : null;
      await trx.updateTable('providers').set({ config_enc: enc }).where('id', '=', id).execute();
      await trx.insertInto('provider_events').values({
        provider_id: id, kind: 'CONFIG', ok: true, actor_type: 'ADMIN', actor_id: adminId,
        message: changed.length ? `اتغير: ${changed.join('، ')}`.slice(0, 255) : 'من غير تغيير',
      }).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider.credentials_updated', targetType: 'provider', targetId: id, meta, data: { changed, keys: Object.keys(next) } }, trx);
    });
  }

  listFundings(status?: 'PENDING' | 'APPROVED' | 'REJECTED') {
    let q = this.database.db
      .selectFrom('provider_fundings as f')
      .innerJoin('providers as p', 'p.id', 'f.provider_id')
      .innerJoin('admin_users as r', 'r.id', 'f.requested_by')
      .leftJoin('admin_users as d', 'd.id', 'f.decided_by')
      .select([
        'f.id', 'f.provider_id', 'p.name as provider_name', 'f.amount', 'f.external_ref', 'f.notes', 'f.status',
        'r.full_name as requested_by_name', 'd.full_name as decided_by_name', 'f.decided_at', 'f.created_at',
      ])
      .orderBy('f.id', 'desc')
      .limit(200);
    if (status) q = q.where('f.status', '=', status);
    return q.execute();
  }

  async requestFunding(adminId: number, providerId: number, body: { amount: number; externalRef: string; notes?: string }, meta: RequestMeta) {
    try {
      return await this.database.tx(async (trx) => {
        const r = await trx
          .insertInto('provider_fundings')
          .values({ provider_id: providerId, amount: body.amount, external_ref: body.externalRef, notes: body.notes ?? null, requested_by: adminId, status: 'PENDING' })
          .executeTakeFirstOrThrow();
        const id = Number(r.insertId);
        await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'provider_funding.request', targetType: 'provider_funding', targetId: id, meta, data: { providerId, amount: body.amount } }, trx);
        return { id };
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('DUPLICATE_REFERENCE', 'رقم المرجع ده متسجل قبل كده');
      throw e;
    }
  }

  /** Maker-Checker: اللي طلب التمويل ما ينفعش يوافق عليه */
  async decideFunding(adminId: number, id: number, approve: boolean, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const f = await trx.selectFrom('provider_fundings').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!f) throw Errors.notFound('FUNDING');
      if (f.status !== 'PENDING') throw Errors.conflict('ALREADY_DECIDED', 'الطلب اتاخد فيه قرار قبل كده');
      if (f.requested_by === adminId) throw Errors.makerChecker();

      await trx.updateTable('provider_fundings')
        .set({ status: approve ? 'APPROVED' : 'REJECTED', decided_by: adminId, decided_at: new Date() })
        .where('id', '=', id).execute();

      if (approve) {
        await this.ledger.post(trx, {
          type: 'PROVIDER_FUNDING', referenceType: 'provider_funding', referenceId: id,
          description: `تمويل رصيد مزود - ${f.external_ref}`, actorType: 'ADMIN', actorId: adminId,
          lines: [
            { accountId: await this.ledger.accountId(trx, providerFloatCode(f.provider_id)), direction: 'D', amount: Number(f.amount) },
            { accountId: await this.ledger.accountId(trx, SYS.BANK), direction: 'C', amount: Number(f.amount) },
          ],
        });
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: approve ? 'provider_funding.approve' : 'provider_funding.reject', targetType: 'provider_funding', targetId: id, meta, data: { amount: Number(f.amount) } }, trx);
      return { id, status: approve ? 'APPROVED' : 'REJECTED' };
    });
  }
}
