import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import { hashSecret } from '../../common/auth/passwords';
import { TokensService } from '../../common/auth/tokens.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database, isDuplicateKey, type Trx } from '../../common/db/database';
import type { AgentStatus } from '../../common/db/types';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { agentWalletCode, LedgerService } from '../ledger/ledger.service';
import { SmsService } from '../sms/sms.service';

export interface CreateAgentInput {
  shopName: string;
  ownerName: string;
  nationalId: string;
  phone: string;
  governorate: string;
  city: string;
  address?: string;
  commercialRegister?: string;
  tierId: number;
  dailyLimit: number;
  perTxnLimit: number;
}

/** التحقق من الرقم القومي المصري: 14 رقم، القرن + تاريخ ميلاد صحيح */
export function isValidEgyptianNationalId(id: string): boolean {
  if (!/^[23][0-9]{13}$/.test(id)) return false;
  const century = id[0] === '2' ? 1900 : 2000;
  const y = century + Number(id.slice(1, 3));
  const m = Number(id.slice(3, 5));
  const d = Number(id.slice(5, 7));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && dt.getTime() < Date.now();
}

/**
 * كلمة سر مؤقتة: 8 أرقام بس (أول رقم مش صفر).
 * SMSala بيوصّل رسائلنا لمصر واتساب بقالب تحقق ثابت بياخد "الكود" بس من النص —
 * حروف مع أرقام كانت هتوصل ناقصة أو غلط. مؤقتة ولازم تتغير أول دخول، والدخول عليه حد محاولات.
 * لازم الرسالة يبقى فيها الرقم ده لوحده (من غير أي أرقام تانية).
 */
function tempPassword(): string {
  let s = String(1 + randomInt(9));
  for (let i = 0; i < 7; i++) s += randomInt(10);
  return s;
}

@Injectable()
export class AgentsService {
  constructor(
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly tokens: TokensService,
    private readonly sms: SmsService,
  ) {}

  async list(q: { search?: string; status?: AgentStatus; page: number; pageSize: number }) {
    let query = this.database.db
      .selectFrom('agents as a')
      .innerJoin('commission_tiers as t', 't.id', 'a.tier_id')
      .leftJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'a.id').on('la.owner_type', '=', 'AGENT'));
    if (q.status) query = query.where('a.status', '=', q.status);
    if (q.search) {
      const s = q.search.trim();
      if (/^01[0125][0-9]{8}$/.test(s)) query = query.where('a.phone_hash', '=', this.crypto.blindIndex(s, 'agents.phone'));
      else if (/^[0-9]{14}$/.test(s)) query = query.where('a.national_id_hash', '=', this.crypto.blindIndex(s, 'agents.national_id'));
      else if (/^[0-9]{8}$/.test(s)) query = query.where('a.code', '=', s);
      else query = query.where('a.shop_name', 'like', `%${s.replace(/[%_\\]/g, '\\$&')}%`);
    }
    const [rows, total] = await Promise.all([
      query
        .select([
          'a.id', 'a.code', 'a.shop_name', 'a.phone_last4', 'a.governorate', 'a.city', 'a.status',
          't.name_ar as tier', 'la.balance', 'a.created_at', 'a.signup_source',
        ])
        .orderBy('a.id', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
      query.select((eb) => eb.fn.countAll<number>().as('c')).executeTakeFirstOrThrow(),
    ]);
    return { items: rows.map((r) => ({ ...r, balance: Number(r.balance ?? 0) })), total: Number(total.c) };
  }

  async get(id: number) {
    const a = await this.database.db
      .selectFrom('agents as a')
      .innerJoin('commission_tiers as t', 't.id', 'a.tier_id')
      .leftJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'a.id').on('la.owner_type', '=', 'AGENT'))
      .leftJoin('admin_users as kr', 'kr.id', 'a.kyc_reviewed_by')
      .leftJoin('admin_users as cb', 'cb.id', 'a.created_by')
      .select([
        'a.id', 'a.code', 'a.shop_name', 'a.phone_last4', 'a.governorate', 'a.city', 'a.status', 'a.tier_id',
        't.name_ar as tier', 'la.balance', 'la.overdraft_limit', 'a.daily_limit', 'a.per_txn_limit', 'a.max_devices',
        'a.kyc_reviewed_at', 'kr.full_name as kyc_reviewed_by', 'cb.full_name as created_by', 'a.created_by as created_by_id', 'a.signup_source',
        'a.created_at', 'a.locked_until', 'a.pin_locked_until',
      ])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a) throw Errors.notFound('AGENT');
    const devices = await this.database.db.selectFrom('agent_devices')
      .select(['id', 'model', 'os_version', 'app_version', 'status', 'approved_at', 'revoked_at', 'revoked_reason', 'last_seen_at', 'last_ip', 'created_at'])
      .where('agent_id', '=', id).orderBy('id', 'desc').execute();
    const [docs, blocked, custom, pendingCredit] = await Promise.all([
      this.database.db.selectFrom('agent_documents').select((eb) => eb.fn.countAll<number>().as('n')).where('agent_id', '=', id).where('deleted_at', 'is', null).executeTakeFirstOrThrow(),
      this.database.db.selectFrom('agent_service_overrides').select((eb) => eb.fn.countAll<number>().as('n')).where('agent_id', '=', id).where('is_blocked', '=', true).executeTakeFirstOrThrow(),
      this.database.db.selectFrom('agent_service_overrides').select((eb) => eb.fn.countAll<number>().as('n')).where('agent_id', '=', id).where('agent_bp', 'is not', null).executeTakeFirstOrThrow(),
      this.database.db.selectFrom('agent_credit_changes').select(['id', 'new_limit', 'requested_by']).where('agent_id', '=', id).where('status', '=', 'PENDING').executeTakeFirst(),
    ]);
    const balance = Number(a.balance ?? 0);
    const creditLimit = Number(a.overdraft_limit ?? 0);
    const { overdraft_limit: _ol, ...rest } = a;
    return {
      ...rest, balance, credit_limit: creditLimit, available: balance + creditLimit,
      daily_limit: Number(a.daily_limit), per_txn_limit: Number(a.per_txn_limit), devices,
      counts: { documents: Number(docs.n), blockedServices: Number(blocked.n), customCommissions: Number(custom.n) },
      pending_credit: pendingCredit ? { id: pendingCredit.id, new_limit: Number(pendingCredit.new_limit), requested_by: pendingCredit.requested_by } : null,
    };
  }

  /**
   * إضافة وكيل (حالته PENDING_KYC لحد ما موظف تاني يراجعه).
   * adminId = null يعني التاجر سجّل نفسه من التطبيق؛ onCreated بيتنفذ جوه نفس الـ transaction.
   */
  async create(adminId: number | null, input: CreateAgentInput, meta: RequestMeta,
    onCreated?: (trx: Trx, id: number) => Promise<void>) {
    if (!isValidEgyptianNationalId(input.nationalId)) throw Errors.badRequest('INVALID_NATIONAL_ID', 'الرقم القومي غير صحيح');
    if (input.perTxnLimit > input.dailyLimit) throw Errors.badRequest('INVALID_LIMITS', 'حد العملية لازم يكون أقل من أو يساوي الحد اليومي');
    const c = this.crypto;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = String(randomInt(10_000_000, 100_000_000));
      try {
        return await this.database.tx(async (trx) => {
          const r = await trx.insertInto('agents').values({
            code,
            shop_name: input.shopName,
            owner_name_enc: c.encrypt(input.ownerName, 'agents.owner_name'),
            national_id_enc: c.encrypt(input.nationalId, 'agents.national_id'),
            national_id_hash: c.blindIndex(input.nationalId, 'agents.national_id'),
            phone_enc: c.encrypt(input.phone, 'agents.phone'),
            phone_hash: c.blindIndex(input.phone, 'agents.phone'),
            phone_last4: input.phone.slice(-4),
            address_enc: input.address ? c.encrypt(input.address, 'agents.address') : null,
            commercial_reg_enc: input.commercialRegister ? c.encrypt(input.commercialRegister, 'agents.commercial_reg') : null,
            governorate: input.governorate,
            city: input.city,
            tier_id: input.tierId,
            daily_limit: input.dailyLimit,
            per_txn_limit: input.perTxnLimit,
            status: 'PENDING_KYC',
            created_by: adminId,
            signup_source: adminId == null ? 'SELF' : 'ADMIN',
          }).executeTakeFirstOrThrow();
          const id = Number(r.insertId);
          await this.ledger.createAgentWallet(trx, id, input.shopName);
          await this.audit.log(adminId == null
            ? { actorType: 'AGENT', actorId: id, action: 'agent.self_signup', targetType: 'agent', targetId: id, meta }
            : { actorType: 'ADMIN', actorId: adminId, action: 'agent.create', targetType: 'agent', targetId: id, meta }, trx);
          if (onCreated) await onCreated(trx, id);
          return { id, code };
        });
      } catch (e) {
        if (!isDuplicateKey(e)) throw e;
        const msg = String((e as Error).message);
        if (msg.includes('phone_hash')) throw Errors.conflict('PHONE_EXISTS', 'رقم الموبايل ده متسجل لوكيل تاني');
        if (msg.includes('national_id_hash')) throw Errors.conflict('NATIONAL_ID_EXISTS', 'الرقم القومي ده متسجل لوكيل تاني');
        // تكرار في الكود العشوائي → نجرب تاني
      }
    }
    throw new Error('Could not allocate agent code');
  }

  /** مراجعة KYC: اللي سجّل الوكيل ما ينفعش يوافق عليه (Maker-Checker) */
  async approveKyc(adminId: number, id: number, meta: RequestMeta) {
    const { phone, password } = await this.database.tx(async (trx) => {
      const a = await trx.selectFrom('agents').select(['status', 'created_by', 'phone_enc']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!a) throw Errors.notFound('AGENT');
      if (a.status !== 'PENDING_KYC') throw Errors.conflict('NOT_PENDING', 'الوكيل مش في انتظار المراجعة');
      if (a.created_by === adminId) throw Errors.makerChecker();
      const pw = tempPassword();
      await trx.updateTable('agents').set({
        status: 'ACTIVE', kyc_reviewed_by: adminId, kyc_reviewed_at: new Date(), password_hash: await hashSecret(pw), must_change_password: true,
      }).where('id', '=', id).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.kyc_approve', targetType: 'agent', targetId: id, meta }, trx);
      return { phone: this.crypto.decrypt(a.phone_enc, 'agents.phone'), password: pw };
    });
    // كلمة السر المؤقتة بتروح SMS للوكيل مباشرة — ما بتظهرش للموظف
    // لو الرسالة ما اتبعتتش: الحساب اتفعل خلاص، والموظف يبعت كلمة سر جديدة من "إعادة تعيين الدخول"
    try {
      await this.sms.send(phone, `تم تفعيل حسابك. كلمة السر المؤقتة: ${password}\nغيّرها أول ما تدخل.`, 'PASSWORD');
      return { status: 'ACTIVE', smsSent: true };
    } catch {
      return { status: 'ACTIVE', smsSent: false };
    }
  }

  async update(adminId: number, id: number, patch: { status?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED'; tierId?: number; dailyLimit?: number; perTxnLimit?: number; maxDevices?: number }, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const a = await trx.selectFrom('agents').select(['status', 'daily_limit', 'per_txn_limit']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!a) throw Errors.notFound('AGENT');
      if (patch.status && a.status === 'PENDING_KYC' && patch.status === 'ACTIVE') {
        throw Errors.badRequest('KYC_REQUIRED', 'لازم مراجعة KYC الأول');
      }
      if (patch.status && a.status === 'CLOSED') throw Errors.conflict('CLOSED', 'الحساب مقفول نهائيًا');
      if (patch.status === 'CLOSED') {
        const bal = await this.ledger.balance(trx, agentWalletCode(id));
        if (bal !== 0) throw Errors.conflict('BALANCE_NOT_ZERO', 'لازم رصيد المحفظة يكون صفر قبل قفل الحساب');
        // الحساب المقفول مالوش آجل، وأي طلب آجل مفتوح بيتلغي
        await trx.updateTable('ledger_accounts').set({ overdraft_limit: 0 }).where('code', '=', agentWalletCode(id)).execute();
        await trx.updateTable('agent_credit_changes').set({ status: 'CANCELLED', decided_by: adminId, decided_at: new Date(), decision_note: 'الحساب اتقفل' })
          .where('agent_id', '=', id).where('status', '=', 'PENDING').execute();
      }
      const daily = patch.dailyLimit ?? Number(a.daily_limit);
      const per = patch.perTxnLimit ?? Number(a.per_txn_limit);
      if (per > daily) throw Errors.badRequest('INVALID_LIMITS', 'حد العملية لازم يكون أقل من أو يساوي الحد اليومي');
      await trx.updateTable('agents').set({
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.tierId ? { tier_id: patch.tierId } : {}),
        ...(patch.maxDevices ? { max_devices: patch.maxDevices } : {}),
        daily_limit: daily,
        per_txn_limit: per,
      }).where('id', '=', id).execute();
      if (patch.status && patch.status !== 'ACTIVE') {
        await trx.updateTable('sessions').set({ revoked_at: new Date(), revoke_reason: `AGENT_${patch.status}` })
          .where('subject_type', '=', 'AGENT').where('subject_id', '=', id).where('revoked_at', 'is', null).execute();
      }
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.update', targetType: 'agent', targetId: id, meta, data: { ...patch } }, trx);
      return { ok: true };
    });
  }

  /** عرض البيانات الشخصية كاملة: صلاحية خاصة + سبب إلزامي + تسجيل في الـ audit */
  async revealPii(adminId: number, id: number, reason: string, meta: RequestMeta) {
    const a = await this.database.db.selectFrom('agents')
      .select(['owner_name_enc', 'national_id_enc', 'phone_enc', 'address_enc', 'commercial_reg_enc'])
      .where('id', '=', id).executeTakeFirst();
    if (!a) throw Errors.notFound('AGENT');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.pii_viewed', targetType: 'agent', targetId: id, meta, data: { reason } });
    const c = this.crypto;
    return {
      ownerName: c.decrypt(a.owner_name_enc, 'agents.owner_name'),
      nationalId: c.decrypt(a.national_id_enc, 'agents.national_id'),
      phone: c.decrypt(a.phone_enc, 'agents.phone'),
      address: a.address_enc ? c.decrypt(a.address_enc, 'agents.address') : null,
      commercialRegister: a.commercial_reg_enc ? c.decrypt(a.commercial_reg_enc, 'agents.commercial_reg') : null,
    };
  }

  async revokeDevice(adminId: number, deviceId: number, reason: string, meta: RequestMeta) {
    await this.database.tx(async (trx) => {
      const d = await trx.selectFrom('agent_devices').select(['agent_id', 'status']).where('id', '=', deviceId).executeTakeFirst();
      if (!d) throw Errors.notFound('DEVICE');
      await trx.updateTable('agent_devices').set({ status: 'REVOKED', revoked_at: new Date(), revoked_reason: reason.slice(0, 255) })
        .where('id', '=', deviceId).execute();
      await trx.updateTable('sessions').set({ revoked_at: new Date(), revoke_reason: 'DEVICE_REVOKED' })
        .where('device_id', '=', deviceId).where('revoked_at', 'is', null).execute();
      await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'device.revoke', targetType: 'device', targetId: deviceId, meta, data: { agentId: d.agent_id, reason } }, trx);
    });
  }

  /** إعادة تعيين: كلمة سر مؤقتة جديدة (لازم يغيّرها أول دخول) + خروج من كل الأجهزة */
  async resetCredentials(adminId: number, id: number, meta: RequestMeta) {
    const pw = tempPassword();
    const a = await this.database.db.selectFrom('agents').select(['phone_enc', 'status']).where('id', '=', id).executeTakeFirst();
    if (!a) throw Errors.notFound('AGENT');
    if (a.status !== 'ACTIVE') throw Errors.conflict('NOT_ACTIVE', 'الوكيل غير مفعل');
    await this.database.db.updateTable('agents').set({
      password_hash: await hashSecret(pw), must_change_password: true, failed_logins: 0, locked_until: null,
    }).where('id', '=', id).execute();
    await this.tokens.revokeAll('AGENT', id, 'CREDENTIALS_RESET');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'agent.credentials_reset', targetType: 'agent', targetId: id, meta });
    await this.sms.send(this.crypto.decrypt(a.phone_enc, 'agents.phone'), `كلمة السر المؤقتة الجديدة: ${pw}`, 'PASSWORD');
  }

  tiers() {
    return this.database.db.selectFrom('commission_tiers').select(['id', 'code', 'name_ar']).orderBy('id').execute();
  }
}
