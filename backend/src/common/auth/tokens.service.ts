import { Global, Injectable, Module } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../crypto/crypto.service';
import { Database } from '../db/database';
import type { SubjectType } from '../db/types';
import { Errors } from '../errors/errors';
import type { RequestMeta } from '../http/request-meta';

export interface AdminClaims { typ: 'admin'; sub: string; sid: number; pwc: boolean }
export interface AgentClaims { typ: 'agent'; sub: string; sid: number; did: number; setup: boolean }
export interface MfaClaims { typ: 'mfa' | 'mfa_setup'; sub: string }

const ISS = 'payhub';

/**
 * - Access token قصير العمر (دقايق) — JWT HS256 بمفتاح منفصل للإدارة وللوكلاء.
 * - Refresh token عشوائي، بيتخزن منه SHA-256 بس، وبيتغير مع كل استخدام (rotation).
 *   لو توكن قديم اتستخدم تاني = غالبًا اتسرق → بنلغي كل الجلسات من نفس العيلة.
 */
@Injectable()
export class TokensService {
  constructor(
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  signAdmin(c: Omit<AdminClaims, 'typ'>) {
    return jwt.sign({ ...c, typ: 'admin' }, env().JWT_ADMIN_SECRET, {
      algorithm: 'HS256', expiresIn: env().ADMIN_ACCESS_TTL_SEC, issuer: ISS, audience: 'admin',
    });
  }

  signAgent(c: Omit<AgentClaims, 'typ'>) {
    return jwt.sign({ ...c, typ: 'agent' }, env().JWT_AGENT_SECRET, {
      algorithm: 'HS256', expiresIn: env().AGENT_ACCESS_TTL_SEC, issuer: ISS, audience: 'agent',
    });
  }

  /** توكن مؤقت (5 دقايق) بين خطوة كلمة السر وخطوة كود التحقق الثنائي */
  signMfa(c: Omit<MfaClaims, 'sub'> & { sub: number }) {
    return jwt.sign({ typ: c.typ, sub: String(c.sub) }, env().JWT_ADMIN_SECRET, {
      algorithm: 'HS256', expiresIn: 300, issuer: ISS, audience: 'admin-mfa',
    });
  }

  verifyAdmin(token: string): AdminClaims {
    return this.verify<AdminClaims>(token, env().JWT_ADMIN_SECRET, 'admin', 'admin');
  }
  verifyAgent(token: string): AgentClaims {
    return this.verify<AgentClaims>(token, env().JWT_AGENT_SECRET, 'agent', 'agent');
  }
  verifyMfa(token: string, typ: MfaClaims['typ']): MfaClaims {
    const c = this.verify<MfaClaims>(token, env().JWT_ADMIN_SECRET, 'admin-mfa', typ);
    return c;
  }

  private verify<T extends { typ: string }>(token: string, secret: string, aud: string, typ: string): T {
    try {
      const c = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: ISS, audience: aud }) as unknown as T;
      if (c.typ !== typ) throw new Error('wrong typ');
      return c;
    } catch {
      throw Errors.unauthorized();
    }
  }

  async createSession(p: {
    subjectType: SubjectType; subjectId: number; deviceId?: number | null; meta: RequestMeta; familyId?: string;
  }): Promise<{ sessionId: number; refreshToken: string; expiresAt: Date }> {
    const refreshToken = this.crypto.randomToken(32);
    const ttl = p.subjectType === 'ADMIN' ? env().ADMIN_REFRESH_TTL_SEC : env().AGENT_REFRESH_TTL_SEC;
    const expiresAt = new Date(Date.now() + ttl * 1000);
    const res = await this.database.db
      .insertInto('sessions')
      .values({
        subject_type: p.subjectType,
        subject_id: p.subjectId,
        device_id: p.deviceId ?? null,
        family_id: p.familyId ?? randomUUID(),
        token_hash: this.crypto.sha256(refreshToken),
        ip: p.meta.ip,
        user_agent: p.meta.userAgent,
        expires_at: expiresAt,
      })
      .executeTakeFirstOrThrow();
    return { sessionId: Number(res.insertId), refreshToken, expiresAt };
  }

  /** تدوير refresh token مع كشف إعادة الاستخدام */
  async rotate(subjectType: SubjectType, refreshToken: string, meta: RequestMeta) {
    const hash = this.crypto.sha256(refreshToken);
    const s = await this.database.db
      .selectFrom('sessions')
      .selectAll()
      .where('token_hash', '=', hash)
      .where('subject_type', '=', subjectType)
      .executeTakeFirst();
    if (!s) throw Errors.unauthorized();

    if (s.rotated_at || s.revoked_at) {
      if (s.rotated_at && !s.revoked_at) {
        // توكن اتستخدم قبل كده: احتمال سرقة → إلغاء كل العيلة
        await this.database.db
          .updateTable('sessions')
          .set({ revoked_at: new Date(), revoke_reason: 'REFRESH_REUSE' })
          .where('family_id', '=', s.family_id)
          .where('revoked_at', 'is', null)
          .execute();
        await this.audit.log({
          actorType: subjectType, actorId: s.subject_id, action: 'session.refresh_reuse_detected',
          targetType: 'session_family', targetId: s.family_id, meta,
        });
      }
      throw Errors.unauthorized();
    }
    if (s.expires_at.getTime() < Date.now()) throw Errors.unauthorized();

    // تحديث شرطي: لو طلبين في نفس اللحظة، واحد بس ينجح
    const upd = await this.database.db
      .updateTable('sessions')
      .set({ rotated_at: new Date() })
      .where('id', '=', s.id)
      .where('rotated_at', 'is', null)
      .executeTakeFirst();
    if (Number(upd.numUpdatedRows) !== 1) throw Errors.unauthorized();

    const next = await this.createSession({
      subjectType, subjectId: s.subject_id, deviceId: s.device_id, meta, familyId: s.family_id,
    });
    return { ...next, subjectId: s.subject_id, deviceId: s.device_id };
  }

  async isSessionActive(sessionId: number, subjectType: SubjectType, subjectId: number): Promise<boolean> {
    const s = await this.database.db
      .selectFrom('sessions')
      .select(['revoked_at', 'expires_at', 'subject_id', 'subject_type', 'family_id'])
      .where('id', '=', sessionId)
      .executeTakeFirst();
    if (!s || s.revoked_at || s.subject_type !== subjectType || s.subject_id !== subjectId) return false;
    // جلسة اتعمل لها rotate بتفضل صالحة لحد ما الـ access token بتاعها يخلص؛
    // لكن لو العيلة كلها اتلغت (سرقة) بنرفض فورًا
    const revokedFamily = await this.database.db
      .selectFrom('sessions')
      .select('id')
      .where('family_id', '=', s.family_id)
      .where('revoke_reason', '=', 'REFRESH_REUSE')
      .limit(1)
      .executeTakeFirst();
    return !revokedFamily;
  }

  async revokeSessionFamily(sessionId: number, reason: string) {
    const s = await this.database.db.selectFrom('sessions').select('family_id').where('id', '=', sessionId).executeTakeFirst();
    if (!s) return;
    await this.database.db
      .updateTable('sessions')
      .set({ revoked_at: new Date(), revoke_reason: reason })
      .where('family_id', '=', s.family_id)
      .where('revoked_at', 'is', null)
      .execute();
  }

  async revokeAll(subjectType: SubjectType, subjectId: number, reason: string) {
    await this.database.db
      .updateTable('sessions')
      .set({ revoked_at: new Date(), revoke_reason: reason })
      .where('subject_type', '=', subjectType)
      .where('subject_id', '=', subjectId)
      .where('revoked_at', 'is', null)
      .execute();
  }
}

@Global()
@Module({ providers: [TokensService], exports: [TokensService] })
export class TokensModule {}
