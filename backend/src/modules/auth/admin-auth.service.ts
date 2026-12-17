import { Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import { env } from '../../config/env';
import { AuditService } from '../../common/audit/audit.service';
import { assertStrongPassword, hashSecret, verifySecret } from '../../common/auth/passwords';
import { TokensService } from '../../common/auth/tokens.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database } from '../../common/db/database';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
authenticator.options = { window: 1, step: 30 };

/**
 * دخول الإدارة:
 *   1) بريد + كلمة سر
 *   2) لو الموظف مفعّل التحقق الثنائي: كود Google Authenticator (TOTP) → جلسة
 *      لو مش مفعّله: الجلسة بتتعمل على طول بعد كلمة السر
 * التحقق الثنائي اختياري لكل موظف (يفعّله أو يوقفه من "حسابي")،
 * إلا لو ADMIN_2FA_REQUIRED=true فبيبقى إلزامي على الكل زي الأول.
 */
export const twoFactorRequired = () => env().ADMIN_2FA_REQUIRED === 'true';

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly database: Database,
    private readonly tokens: TokensService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  async login(email: string, password: string, meta: RequestMeta) {
    const user = await this.database.db.selectFrom('admin_users').selectAll()
      .where('email', '=', email.trim().toLowerCase()).executeTakeFirst();

    if (user?.locked_until && user.locked_until.getTime() > Date.now()) throw Errors.locked(user.locked_until);
    const ok = await verifySecret(user?.password_hash, password);
    if (!user || !ok || user.status !== 'ACTIVE') {
      if (user) await this.registerFailure(user.id, user.failed_logins, meta, 'password');
      throw Errors.invalidCredentials();
    }

    if (!user.totp_enabled && !twoFactorRequired()) {
      // التحقق الثنائي مش مفعّل للموظف ده ومش إلزامي → جلسة على طول
      return { next: 'DONE' as const, ...(await this.openSession(user.id, Boolean(user.must_change_password), meta, 'admin.login')) };
    }
    if (!user.totp_enabled) {
      // إلزامي ولسه ما اتفعّلش: إعداده لأول مرة
      const secret = authenticator.generateSecret(20);
      await this.database.db.updateTable('admin_users')
        .set({ totp_secret_enc: this.crypto.encrypt(secret, 'admin.totp') }).where('id', '=', user.id).execute();
      return {
        next: 'TOTP_SETUP' as const,
        mfaToken: this.tokens.signMfa({ typ: 'mfa_setup', sub: user.id }),
        otpauthUrl: authenticator.keyuri(user.email, env().TOTP_ISSUER, secret),
        secret, // للإدخال اليدوي في التطبيق لو الكاميرا مش شغالة
      };
    }
    return { next: 'TOTP' as const, mfaToken: this.tokens.signMfa({ typ: 'mfa', sub: user.id }) };
  }

  async verifyTotp(mfaToken: string, code: string, setup: boolean, meta: RequestMeta) {
    const claims = this.tokens.verifyMfa(mfaToken, setup ? 'mfa_setup' : 'mfa');
    const id = Number(claims.sub);
    const user = await this.database.db.selectFrom('admin_users').selectAll().where('id', '=', id).executeTakeFirst();
    if (!user || user.status !== 'ACTIVE' || !user.totp_secret_enc) throw Errors.unauthorized();
    if (user.locked_until && user.locked_until.getTime() > Date.now()) throw Errors.locked(user.locked_until);
    if (setup === user.totp_enabled) throw Errors.unauthorized();

    const secret = this.crypto.decrypt(user.totp_secret_enc, 'admin.totp');
    const delta = /^[0-9]{6}$/.test(code) ? authenticator.checkDelta(code, secret) : null;
    const step = Math.floor(Date.now() / 30_000) + (delta ?? 0);
    // منع إعادة استخدام نفس الكود (لو حد شافه أو اعترضه)
    if (delta === null || (user.totp_last_step != null && step <= Number(user.totp_last_step))) {
      await this.registerFailure(user.id, user.failed_logins, meta, 'totp');
      throw new AppError(401, 'INVALID_TOTP', 'كود التحقق غير صحيح');
    }

    await this.database.db.updateTable('admin_users').set({ totp_enabled: true, totp_last_step: step }).where('id', '=', id).execute();
    return this.openSession(id, Boolean(user.must_change_password), meta, setup ? 'admin.totp_enabled' : 'admin.login');
  }

  private async openSession(id: number, mustChangePassword: boolean, meta: RequestMeta, action: string) {
    await this.database.db.updateTable('admin_users')
      .set({ failed_logins: 0, locked_until: null, last_login_at: new Date(), last_login_ip: meta.ip })
      .where('id', '=', id).execute();
    const session = await this.tokens.createSession({ subjectType: 'ADMIN', subjectId: id, meta });
    await this.audit.log({ actorType: 'ADMIN', actorId: id, action, meta });
    return {
      accessToken: this.tokens.signAdmin({ sub: String(id), sid: session.sessionId, pwc: mustChangePassword }),
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.expiresAt,
      mustChangePassword,
    };
  }

  // ================================================================ التحقق الثنائي من "حسابي"
  /** خطوة 1: سر جديد يتمسح بالتطبيق (ما بيتفعّلش غير لما يتأكد بكود صحيح) */
  async startTwoFactor(adminId: number) {
    const u = await this.database.db.selectFrom('admin_users').select(['email', 'totp_enabled']).where('id', '=', adminId).executeTakeFirstOrThrow();
    if (u.totp_enabled) throw Errors.conflict('TWO_FACTOR_ALREADY_ON', 'التحقق الثنائي مفعّل بالفعل');
    const secret = authenticator.generateSecret(20);
    await this.database.db.updateTable('admin_users')
      .set({ totp_secret_enc: this.crypto.encrypt(secret, 'admin.totp'), totp_last_step: null }).where('id', '=', adminId).execute();
    return { otpauthUrl: authenticator.keyuri(u.email, env().TOTP_ISSUER, secret), secret };
  }

  /** خطوة 2: أول كود صحيح من التطبيق بيفعّل التحقق */
  async enableTwoFactor(adminId: number, code: string, meta: RequestMeta) {
    const u = await this.database.db.selectFrom('admin_users').select(['totp_enabled', 'totp_secret_enc', 'failed_logins']).where('id', '=', adminId).executeTakeFirstOrThrow();
    if (u.totp_enabled) throw Errors.conflict('TWO_FACTOR_ALREADY_ON', 'التحقق الثنائي مفعّل بالفعل');
    if (!u.totp_secret_enc) throw Errors.badRequest('TWO_FACTOR_NOT_STARTED', 'ابدأ إعداد التحقق الأول');
    const step = this.checkCode(u.totp_secret_enc, code, null);
    if (step === null) {
      await this.registerFailure(adminId, u.failed_logins, meta, 'totp_enable');
      throw new AppError(400, 'INVALID_TOTP', 'كود التحقق غير صحيح');
    }
    await this.database.db.updateTable('admin_users').set({ totp_enabled: true, totp_last_step: step }).where('id', '=', adminId).execute();
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'admin.totp_enabled', meta });
  }

  /** إيقاف التحقق: محتاج كلمة السر + كود حالي (عشان لو حد لقى الجهاز مفتوح ما يقدرش يوقفه) */
  async disableTwoFactor(adminId: number, password: string, code: string, meta: RequestMeta) {
    if (twoFactorRequired()) throw new AppError(403, 'TWO_FACTOR_REQUIRED', 'التحقق الثنائي إلزامي في النظام ده ومينفعش يتوقف');
    const u = await this.database.db.selectFrom('admin_users').select(['password_hash', 'totp_enabled', 'totp_secret_enc', 'totp_last_step', 'failed_logins'])
      .where('id', '=', adminId).executeTakeFirstOrThrow();
    if (!u.totp_enabled || !u.totp_secret_enc) throw Errors.conflict('TWO_FACTOR_ALREADY_OFF', 'التحقق الثنائي مش مفعّل');
    const okPassword = await verifySecret(u.password_hash, password);
    const step = okPassword ? this.checkCode(u.totp_secret_enc, code, u.totp_last_step) : null;
    if (!okPassword || step === null) {
      await this.registerFailure(adminId, u.failed_logins, meta, 'totp_disable');
      throw new AppError(400, 'INVALID_CREDENTIALS', 'كلمة السر أو الكود غير صحيح');
    }
    await this.database.db.updateTable('admin_users').set({ totp_enabled: false, totp_secret_enc: null, totp_last_step: null }).where('id', '=', adminId).execute();
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'admin.totp_disabled', meta });
  }

  /** بيرجع رقم الخطوة لو الكود صحيح ومش مستخدم قبل كده، وإلا null */
  private checkCode(secretEnc: Buffer, code: string, lastStep: number | bigint | null) {
    const secret = this.crypto.decrypt(secretEnc, 'admin.totp');
    const delta = /^[0-9]{6}$/.test(code) ? authenticator.checkDelta(code, secret) : null;
    if (delta === null) return null;
    const step = Math.floor(Date.now() / 30_000) + delta;
    return lastStep != null && step <= Number(lastStep) ? null : step;
  }

  async refresh(refreshToken: string, meta: RequestMeta) {
    const r = await this.tokens.rotate('ADMIN', refreshToken, meta);
    const user = await this.database.db.selectFrom('admin_users').select(['status', 'must_change_password'])
      .where('id', '=', r.subjectId).executeTakeFirst();
    if (!user || user.status !== 'ACTIVE') throw Errors.unauthorized();
    return {
      accessToken: this.tokens.signAdmin({ sub: String(r.subjectId), sid: r.sessionId, pwc: Boolean(user.must_change_password) }),
      refreshToken: r.refreshToken,
      refreshExpiresAt: r.expiresAt,
    };
  }

  async logout(sessionId: number, adminId: number, meta: RequestMeta) {
    await this.tokens.revokeSessionFamily(sessionId, 'LOGOUT');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'admin.logout', meta });
  }

  async changePassword(adminId: number, current: string, next: string, meta: RequestMeta) {
    const u = await this.database.db.selectFrom('admin_users').select(['password_hash', 'email'])
      .where('id', '=', adminId).executeTakeFirstOrThrow();
    if (!(await verifySecret(u.password_hash, current))) throw Errors.invalidCredentials();
    if (current === next) throw Errors.badRequest('SAME_PASSWORD', 'اختار كلمة سر جديدة مختلفة');
    assertStrongPassword(next, { minLength: 12, forbidden: [u.email.split('@')[0]!] });
    await this.database.db.updateTable('admin_users')
      .set({ password_hash: await hashSecret(next), must_change_password: false, password_changed_at: new Date() })
      .where('id', '=', adminId).execute();
    // تغيير كلمة السر = خروج من كل الأجهزة
    await this.tokens.revokeAll('ADMIN', adminId, 'PASSWORD_CHANGED');
    await this.audit.log({ actorType: 'ADMIN', actorId: adminId, action: 'admin.password_changed', meta });
  }

  async me(adminId: number, perms: Set<string>) {
    const u = await this.database.db
      .selectFrom('admin_users as u').innerJoin('roles as r', 'r.id', 'u.role_id')
      .select(['u.id', 'u.email', 'u.full_name', 'u.must_change_password', 'u.totp_enabled', 'r.code as role', 'r.name_ar as role_name'])
      .where('u.id', '=', adminId).executeTakeFirstOrThrow();
    return {
      ...u, must_change_password: Boolean(u.must_change_password), totp_enabled: Boolean(u.totp_enabled),
      two_factor_required: twoFactorRequired(), permissions: [...perms].sort(),
    };
  }

  private async registerFailure(id: number, failed: number, meta: RequestMeta, stage: string) {
    const n = failed + 1;
    const lock = n >= MAX_FAILED;
    await this.database.db.updateTable('admin_users')
      .set({ failed_logins: lock ? 0 : n, locked_until: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null })
      .where('id', '=', id).execute();
    await this.audit.log({ actorType: 'ADMIN', actorId: id, action: lock ? 'admin.locked' : 'admin.login_failed', meta, data: { stage } });
  }
}
