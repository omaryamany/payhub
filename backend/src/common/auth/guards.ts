import {
  CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata, UseGuards, applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { env } from '../../config/env';
import { CryptoService } from '../crypto/crypto.service';
import { Database, isDuplicateKey } from '../db/database';
import { AppError, Errors } from '../errors/errors';
import { TokensService } from './tokens.service';

export interface AdminPrincipal { id: number; roleId: number; sessionId: number; perms: Set<string>; email: string }
export interface AgentPrincipal { id: number; deviceId: number; sessionId: number; deviceUid: string; setup: boolean }

type Req = Request & { admin?: AdminPrincipal; agent?: AgentPrincipal; rawBody?: Buffer };

const PERMS_KEY = 'perms';
const ALLOW_PWC_KEY = 'allowPwc';
const ALLOW_SETUP_KEY = 'allowSetup';
const SIGNED_KEY = 'signed';

function bearer(req: Request): string {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) throw Errors.unauthorized();
  return h.slice(7);
}

// كاش صغير للصلاحيات (30 ثانية) عشان ما نسألش الداتابيز كل طلب
const permCache = new Map<number, { perms: Set<string>; at: number }>();
export function clearPermissionCache() { permCache.clear(); }

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly tokens: TokensService,
    private readonly database: Database,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Req>();
    const claims = this.tokens.verifyAdmin(bearer(req));
    const adminId = Number(claims.sub);

    const admin = await this.database.db
      .selectFrom('admin_users')
      .select(['id', 'email', 'role_id', 'status', 'allowed_ips'])
      .where('id', '=', adminId)
      .executeTakeFirst();
    if (!admin || admin.status !== 'ACTIVE') throw Errors.unauthorized();
    if (!(await this.tokens.isSessionActive(claims.sid, 'ADMIN', adminId))) throw Errors.unauthorized();

    const allowed = admin.allowed_ips as string[] | null;
    if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(req.ip ?? '')) {
      throw new AppError(403, 'IP_NOT_ALLOWED', 'غير مسموح بالدخول من هذا العنوان');
    }

    const handlers = [ctx.getHandler(), ctx.getClass()];
    if (claims.pwc && !this.reflector.getAllAndOverride<boolean>(ALLOW_PWC_KEY, handlers)) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'لازم تغير كلمة السر الأول');
    }

    let cached = permCache.get(admin.role_id);
    if (!cached || Date.now() - cached.at > 30_000) {
      const rows = await this.database.db
        .selectFrom('role_permissions').select('permission').where('role_id', '=', admin.role_id).execute();
      cached = { perms: new Set(rows.map((r) => r.permission)), at: Date.now() };
      permCache.set(admin.role_id, cached);
    }

    const required = this.reflector.getAllAndOverride<string[]>(PERMS_KEY, handlers) ?? [];
    if (!required.every((p) => cached!.perms.has(p))) throw Errors.forbidden();

    req.admin = { id: admin.id, email: admin.email, roleId: admin.role_id, sessionId: claims.sid, perms: cached.perms };
    return true;
  }
}

@Injectable()
export class AgentGuard implements CanActivate {
  constructor(
    private readonly tokens: TokensService,
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Req>();
    const claims = this.tokens.verifyAgent(bearer(req));
    const agentId = Number(claims.sub);

    const row = await this.database.db
      .selectFrom('agents as a')
      .innerJoin('agent_devices as d', 'd.agent_id', 'a.id')
      .select(['a.id', 'a.status', 'd.id as device_id', 'd.status as device_status', 'd.device_uid', 'd.public_key'])
      .where('a.id', '=', agentId)
      .where('d.id', '=', claims.did)
      .executeTakeFirst();
    if (!row || row.status !== 'ACTIVE' || row.device_status !== 'ACTIVE') throw Errors.unauthorized();
    if (!(await this.tokens.isSessionActive(claims.sid, 'AGENT', agentId))) throw Errors.unauthorized();

    // التوكن مربوط بجهاز: لازم الهيدر يطابق الجهاز اللي اتعمل له التوكن
    if (req.headers['x-device-id'] !== row.device_uid) throw Errors.unauthorized();

    const handlers = [ctx.getHandler(), ctx.getClass()];
    if (claims.setup && !this.reflector.getAllAndOverride<boolean>(ALLOW_SETUP_KEY, handlers)) {
      throw new AppError(403, 'SETUP_REQUIRED', 'لازم تكمل إعداد الحساب الأول');
    }

    if (this.reflector.getAllAndOverride<boolean>(SIGNED_KEY, handlers)) {
      await this.verifySignature(req, row.device_id, row.public_key);
    }

    req.agent = { id: agentId, deviceId: row.device_id, sessionId: claims.sid, deviceUid: row.device_uid, setup: claims.setup };
    // آخر ظهور للجهاز (بدون انتظار)
    void this.database.db
      .updateTable('agent_devices')
      .set({ last_seen_at: new Date(), last_ip: req.ip ?? null })
      .where('id', '=', row.device_id)
      .execute()
      .catch(() => undefined);
    return true;
  }

  /**
   * التوقيع = Ed25519( METHOD \n PATH \n TIMESTAMP \n NONCE \n SHA256(body) )
   * - الوقت لازم يكون قريب من وقت السيرفر (±5 دقايق)
   * - الـ nonce ما يتكررش أبدًا → منع إعادة إرسال نفس الطلب (Replay)
   */
  private async verifySignature(req: Req, deviceId: number, publicKey: string) {
    const ts = String(req.headers['x-timestamp'] ?? '');
    const nonce = String(req.headers['x-nonce'] ?? '');
    const sig = String(req.headers['x-signature'] ?? '');
    const bad = () => new AppError(401, 'BAD_SIGNATURE', 'الطلب غير موقع بشكل صحيح');

    if (!/^[0-9]{13}$/.test(ts) || !/^[0-9a-f-]{36}$/i.test(nonce) || !sig) throw bad();
    const skew = Math.abs(Date.now() - Number(ts));
    if (skew > env().SIGNATURE_MAX_SKEW_SEC * 1000) {
      throw new AppError(401, 'CLOCK_SKEW', 'وقت الجهاز غير مضبوط');
    }
    const bodyHash = createHash('sha256').update(req.rawBody ?? Buffer.alloc(0)).digest('hex');
    const path = req.originalUrl.split('?')[0];
    const message = Buffer.from(`${req.method}\n${path}\n${ts}\n${nonce.toLowerCase()}\n${bodyHash}`, 'utf8');
    if (!this.crypto.verifyEd25519(publicKey, message, sig)) throw bad();

    try {
      await this.database.db
        .insertInto('request_nonces')
        .values({
          nonce: nonce.toLowerCase(),
          device_id: deviceId,
          expires_at: new Date(Date.now() + 2 * env().SIGNATURE_MAX_SKEW_SEC * 1000),
        })
        .execute();
    } catch (e) {
      if (isDuplicateKey(e)) throw new AppError(401, 'REPLAY_DETECTED', 'تم رفض الطلب المكرر');
      throw e;
    }
  }
}

/** صلاحيات مطلوبة لنقطة في لوحة الإدارة */
export const Perm = (...perms: string[]) => SetMetadata(PERMS_KEY, perms);
export const AllowPasswordChange = () => SetMetadata(ALLOW_PWC_KEY, true);
export const AllowSetup = () => SetMetadata(ALLOW_SETUP_KEY, true);
/** الطلب لازم يكون موقّع من جهاز الوكيل */
export const Signed = () => SetMetadata(SIGNED_KEY, true);

export const AdminAuth = () => applyDecorators(UseGuards(AdminGuard));
export const AgentAuth = () => applyDecorators(UseGuards(AgentGuard));

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const a = ctx.switchToHttp().getRequest<Req>().admin;
  if (!a) throw Errors.unauthorized();
  return a;
});
export const CurrentAgent = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const a = ctx.switchToHttp().getRequest<Req>().agent;
  if (!a) throw Errors.unauthorized();
  return a;
});
