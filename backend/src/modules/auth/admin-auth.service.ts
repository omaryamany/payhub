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
 * دخول الإدارة على خطوتين (إلزامي):
 *   1) بريد + كلمة سر  → توكن مؤقت للخطوة التانية
 *   2) كود Google Authenticator (TOTP) → جلسة
 * أول دخول: لازم يفعّل التحقق الثنائي، وبعدين يغير كلمة السر المؤقتة.
 */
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

    if (!user.totp_enabled) {
      // إعداد التحقق الثنائي لأول مرة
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

    await this.database.db.updateTable('admin_users')
      .set({
        totp_enabled: true, totp_last_step: step, failed_logins: 0, locked_until: null,
        last_login_at: new Date(), last_login_ip: meta.ip,
      })
      .where('id', '=', id).execute();

    const session = await this.tokens.createSession({ subjectType: 'ADMIN', subjectId: id, meta });
    await this.audit.log({ actorType: 'ADMIN', actorId: id, action: setup ? 'admin.totp_enabled' : 'admin.login', meta });
    return {
      accessToken: this.tokens.signAdmin({ sub: String(id), sid: session.sessionId, pwc: user.must_change_password }),
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.expiresAt,
      mustChangePassword: Boolean(user.must_change_password),
    };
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
      .select(['u.id', 'u.email', 'u.full_name', 'u.must_change_password', 'r.code as role', 'r.name_ar as role_name'])
      .where('u.id', '=', adminId).executeTakeFirstOrThrow();
    return { ...u, must_change_password: Boolean(u.must_change_password), permissions: [...perms].sort() };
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
