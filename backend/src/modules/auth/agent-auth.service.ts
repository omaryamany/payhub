import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { assertStrongPassword, assertStrongPin, hashSecret, verifySecret } from '../../common/auth/passwords';
import { TokensService } from '../../common/auth/tokens.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database } from '../../common/db/database';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { SmsService } from '../sms/sms.service';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const OTP_TTL_SEC = 300;
const OTP_MAX_ATTEMPTS = 5;

export interface DeviceInfo {
  deviceUid: string;
  publicKey: string;
  model?: string;
  osVersion?: string;
  appVersion?: string;
}

/**
 * دخول الوكيل (تطبيق الموبايل):
 *  - جهاز معروف ومفعّل + نفس المفتاح العام → دخول مباشر
 *  - جهاز جديد → كود OTP على موبايل الوكيل المسجل → تفعيل الجهاز
 *    (ولو عدد الأجهزة وصل للحد، الجهاز القديم بيتلغي تلقائيًا ويتسجل في الـ audit)
 *  - أول دخول بكلمة السر المؤقتة → لازم يغير كلمة السر ويعمل PIN
 */
@Injectable()
export class AgentAuthService {
  constructor(
    private readonly database: Database,
    private readonly tokens: TokensService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly sms: SmsService,
  ) {}

  async login(phone: string, password: string, device: DeviceInfo, meta: RequestMeta) {
    if (!this.crypto.isValidEd25519PublicKey(device.publicKey)) {
      throw Errors.badRequest('INVALID_DEVICE_KEY', 'مفتاح الجهاز غير صالح');
    }
    const agent = await this.database.db.selectFrom('agents').selectAll()
      .where('phone_hash', '=', this.crypto.blindIndex(phone, 'agents.phone')).executeTakeFirst();

    if (agent?.locked_until && agent.locked_until.getTime() > Date.now()) throw Errors.locked(agent.locked_until);
    // تاجر سجّل من التطبيق ولسه ما اتراجعش: مالوش كلمة سر لسه
    if (agent && agent.status === 'PENDING_KYC' && !agent.password_hash) {
      throw new AppError(403, 'SIGNUP_PENDING', 'طلب تسجيلك لسه تحت المراجعة — أول ما يتوافق عليه هيوصلك واتساب بكلمة السر');
    }
    const ok = await verifySecret(agent?.password_hash, password);
    if (!agent || !ok) {
      if (agent) await this.registerFailure(agent.id, agent.failed_logins, meta);
      throw Errors.invalidCredentials();
    }
    if (agent.status !== 'ACTIVE') {
      throw new AppError(403, 'AGENT_NOT_ACTIVE', 'الحساب غير مفعل، تواصل مع الدعم');
    }
    if (agent.failed_logins > 0) {
      await this.database.db.updateTable('agents').set({ failed_logins: 0 }).where('id', '=', agent.id).execute();
    }

    const existing = await this.database.db.selectFrom('agent_devices').selectAll()
      .where('agent_id', '=', agent.id).where('device_uid', '=', device.deviceUid).executeTakeFirst();

    if (existing?.status === 'ACTIVE' && existing.public_key === device.publicKey) {
      return this.issue(agent.id, existing.id, !agent.pin_hash, meta);
    }
    if (existing?.status === 'REVOKED') {
      throw new AppError(403, 'DEVICE_REVOKED', 'الجهاز ده موقوف، تواصل مع الدعم');
    }

    // جهاز جديد (أو نفس الجهاز بمفتاح جديد بعد إعادة تثبيت): نبعت OTP
    let deviceId: number;
    if (existing) {
      await this.database.db.updateTable('agent_devices')
        .set({ public_key: device.publicKey, status: 'PENDING', model: device.model ?? null, os_version: device.osVersion ?? null, app_version: device.appVersion ?? null })
        .where('id', '=', existing.id).execute();
      deviceId = existing.id;
    } else {
      const r = await this.database.db.insertInto('agent_devices').values({
        agent_id: agent.id, device_uid: device.deviceUid, public_key: device.publicKey, status: 'PENDING',
        model: device.model ?? null, os_version: device.osVersion ?? null, app_version: device.appVersion ?? null,
      }).executeTakeFirstOrThrow();
      deviceId = Number(r.insertId);
    }

    const code = this.crypto.numericCode(6);
    const ch = await this.database.db.insertInto('otp_challenges').values({
      subject_type: 'AGENT', subject_id: agent.id, purpose: 'DEVICE_BINDING',
      code_hash: this.crypto.sha256(`${agent.id}:${code}`),
      context: JSON.stringify({ deviceId }),
      expires_at: new Date(Date.now() + OTP_TTL_SEC * 1000),
    }).executeTakeFirstOrThrow();

    await this.sms.send(phone, `كود تفعيل الجهاز: ${code}\nلا تشاركه مع أي حد. صالح 5 دقايق.`, 'OTP');
    await this.audit.log({ actorType: 'AGENT', actorId: agent.id, action: 'agent.device_otp_sent', targetType: 'device', targetId: deviceId, meta });
    return { next: 'OTP' as const, challengeId: Number(ch.insertId), phoneHint: `*******${agent.phone_last4}` };
  }

  async verifyOtp(challengeId: number, code: string, deviceUid: string, meta: RequestMeta) {
    return this.database.tx(async (trx) => {
      const ch = await trx.selectFrom('otp_challenges').selectAll().where('id', '=', challengeId).forUpdate().executeTakeFirst();
      const invalid = () => new AppError(401, 'INVALID_OTP', 'الكود غير صحيح أو انتهى');
      if (!ch || ch.purpose !== 'DEVICE_BINDING' || ch.consumed_at || ch.expires_at.getTime() < Date.now()) throw invalid();
      if (ch.attempts >= OTP_MAX_ATTEMPTS) throw invalid();

      const ctx = ch.context as { deviceId: number };
      const device = await trx.selectFrom('agent_devices').selectAll().where('id', '=', ctx.deviceId).executeTakeFirst();
      if (!device || device.device_uid !== deviceUid || device.agent_id !== ch.subject_id) throw invalid();

      if (!this.crypto.safeEqual(this.crypto.sha256(`${ch.subject_id}:${code}`), ch.code_hash)) {
        await trx.updateTable('otp_challenges').set((eb) => ({ attempts: eb('attempts', '+', 1) })).where('id', '=', ch.id).execute();
        return { failed: true as const };
      }
      await trx.updateTable('otp_challenges').set({ consumed_at: new Date() }).where('id', '=', ch.id).execute();

      const agent = await trx.selectFrom('agents').select(['id', 'max_devices', 'pin_hash', 'status'])
        .where('id', '=', ch.subject_id).forUpdate().executeTakeFirstOrThrow();
      if (agent.status !== 'ACTIVE') throw Errors.forbidden();

      // لو وصلنا للحد: نلغي أقدم الأجهزة المفعلة
      const active = await trx.selectFrom('agent_devices').select(['id']).where('agent_id', '=', agent.id)
        .where('status', '=', 'ACTIVE').orderBy('approved_at').execute();
      const toRevoke = active.slice(0, Math.max(0, active.length - agent.max_devices + 1));
      for (const d of toRevoke) {
        await trx.updateTable('agent_devices').set({ status: 'REVOKED', revoked_at: new Date(), revoked_reason: 'replaced by new device' })
          .where('id', '=', d.id).execute();
        await trx.updateTable('sessions').set({ revoked_at: new Date(), revoke_reason: 'DEVICE_REPLACED' })
          .where('device_id', '=', d.id).where('revoked_at', 'is', null).execute();
      }
      await trx.updateTable('agent_devices').set({ status: 'ACTIVE', approved_at: new Date() }).where('id', '=', device.id).execute();
      await this.audit.log({
        actorType: 'AGENT', actorId: agent.id, action: 'agent.device_bound', targetType: 'device', targetId: device.id, meta,
        data: { revokedDevices: toRevoke.map((d) => d.id) },
      }, trx);
      return { agentId: agent.id, deviceId: device.id, needsSetup: !agent.pin_hash };
    }).then(async (r) => {
      if ('failed' in r) throw new AppError(401, 'INVALID_OTP', 'الكود غير صحيح أو انتهى');
      return this.issue(r.agentId, r.deviceId, r.needsSetup, meta);
    });
  }

  /** أول دخول: كلمة سر جديدة + PIN */
  async completeSetup(agentId: number, newPassword: string, pin: string, sessionId: number, deviceId: number, meta: RequestMeta) {
    const a = await this.database.db.selectFrom('agents').select(['pin_hash', 'shop_name']).where('id', '=', agentId).executeTakeFirstOrThrow();
    if (a.pin_hash) throw Errors.conflict('ALREADY_SETUP', 'الحساب متجهز بالفعل');
    assertStrongPassword(newPassword, { minLength: 8 });
    assertStrongPin(pin);
    await this.database.db.updateTable('agents')
      .set({ password_hash: await hashSecret(newPassword), pin_hash: await hashSecret(pin), pin_failed: 0 })
      .where('id', '=', agentId).execute();
    await this.tokens.revokeSessionFamily(sessionId, 'SETUP_COMPLETED');
    await this.audit.log({ actorType: 'AGENT', actorId: agentId, action: 'agent.setup_completed', meta });
    return this.issue(agentId, deviceId, false, meta);
  }

  async changePin(agentId: number, currentPin: string, newPin: string, meta: RequestMeta) {
    const a = await this.database.db.selectFrom('agents').select(['pin_hash']).where('id', '=', agentId).executeTakeFirstOrThrow();
    if (!(await verifySecret(a.pin_hash, currentPin))) throw new AppError(401, 'WRONG_PIN', 'الرقم السري الحالي غير صحيح');
    assertStrongPin(newPin);
    await this.database.db.updateTable('agents').set({ pin_hash: await hashSecret(newPin), pin_failed: 0 }).where('id', '=', agentId).execute();
    await this.audit.log({ actorType: 'AGENT', actorId: agentId, action: 'agent.pin_changed', meta });
  }

  async refresh(refreshToken: string, deviceUid: string, meta: RequestMeta) {
    const r = await this.tokens.rotate('AGENT', refreshToken, meta);
    const row = await this.database.db.selectFrom('agents as a').innerJoin('agent_devices as d', 'd.agent_id', 'a.id')
      .select(['a.status', 'a.pin_hash', 'd.status as dstatus', 'd.device_uid'])
      .where('a.id', '=', r.subjectId).where('d.id', '=', r.deviceId!).executeTakeFirst();
    if (!row || row.status !== 'ACTIVE' || row.dstatus !== 'ACTIVE' || row.device_uid !== deviceUid) {
      await this.tokens.revokeSessionFamily(r.sessionId, 'INVALID_DEVICE');
      throw Errors.unauthorized();
    }
    return {
      accessToken: this.tokens.signAgent({ sub: String(r.subjectId), sid: r.sessionId, did: r.deviceId!, setup: !row.pin_hash }),
      refreshToken: r.refreshToken,
    };
  }

  async logout(sessionId: number) {
    await this.tokens.revokeSessionFamily(sessionId, 'LOGOUT');
  }

  private async issue(agentId: number, deviceId: number, setup: boolean, meta: RequestMeta) {
    const s = await this.tokens.createSession({ subjectType: 'AGENT', subjectId: agentId, deviceId, meta });
    await this.audit.log({ actorType: 'AGENT', actorId: agentId, action: 'agent.login', targetType: 'device', targetId: deviceId, meta });
    return {
      next: setup ? ('SETUP' as const) : ('HOME' as const),
      accessToken: this.tokens.signAgent({ sub: String(agentId), sid: s.sessionId, did: deviceId, setup }),
      refreshToken: s.refreshToken,
    };
  }

  private async registerFailure(id: number, failed: number, meta: RequestMeta) {
    const n = failed + 1;
    const lock = n >= MAX_FAILED;
    await this.database.db.updateTable('agents')
      .set({ failed_logins: lock ? 0 : n, locked_until: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null })
      .where('id', '=', id).execute();
    await this.audit.log({ actorType: 'AGENT', actorId: id, action: lock ? 'agent.locked' : 'agent.login_failed', meta });
  }
}
