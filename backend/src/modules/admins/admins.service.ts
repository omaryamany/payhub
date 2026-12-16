import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import { clearPermissionCache } from '../../common/auth/guards';
import { hashSecret } from '../../common/auth/passwords';
import { TokensService } from '../../common/auth/tokens.service';
import { Database, isDuplicateKey } from '../../common/db/database';
import { Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

@Injectable()
export class AdminsService {
  constructor(private readonly database: Database, private readonly audit: AuditService, private readonly tokens: TokensService) {}

  list() {
    return this.database.db.selectFrom('admin_users as u').innerJoin('roles as r', 'r.id', 'u.role_id')
      .select(['u.id', 'u.email', 'u.full_name', 'u.status', 'u.totp_enabled', 'u.last_login_at', 'u.last_login_ip', 'r.code as role', 'r.name_ar as role_name', 'u.role_id', 'u.created_at'])
      .orderBy('u.id').execute();
  }

  roles() {
    return this.database.db.selectFrom('roles').select(['id', 'code', 'name_ar']).orderBy('id').execute();
  }

  /** كلمة السر المؤقتة بتظهر مرة واحدة بس للمدير اللي عمل الحساب، والموظف لازم يغيرها ويفعّل 2FA */
  async create(byId: number, input: { email: string; fullName: string; roleId: number }, meta: RequestMeta) {
    const temp = randomBytes(12).toString('base64url') + '9a';
    try {
      const r = await this.database.db.insertInto('admin_users').values({
        email: input.email.trim().toLowerCase(), full_name: input.fullName, role_id: input.roleId,
        password_hash: await hashSecret(temp), status: 'ACTIVE', must_change_password: true, totp_enabled: false,
        totp_secret_enc: null, totp_last_step: null, last_login_ip: null, allowed_ips: null,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      await this.audit.log({ actorType: 'ADMIN', actorId: byId, action: 'admin.create', targetType: 'admin', targetId: id, meta, data: { roleId: input.roleId } });
      return { id, temporaryPassword: temp };
    } catch (e) {
      if (isDuplicateKey(e)) throw Errors.conflict('EMAIL_EXISTS', 'البريد ده مستخدم');
      throw e;
    }
  }

  async update(byId: number, id: number, patch: { roleId?: number; status?: 'ACTIVE' | 'DISABLED' }, meta: RequestMeta) {
    if (id === byId) throw Errors.badRequest('SELF_EDIT', 'ما ينفعش تعدل صلاحياتك أو حالتك بنفسك');
    const r = await this.database.db.updateTable('admin_users').set({
      ...(patch.roleId ? { role_id: patch.roleId } : {}),
      ...(patch.status ? { status: patch.status } : {}),
    }).where('id', '=', id).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw Errors.notFound('ADMIN');
    if (patch.status === 'DISABLED' || patch.roleId) await this.tokens.revokeAll('ADMIN', id, 'ADMIN_UPDATED');
    clearPermissionCache();
    await this.audit.log({ actorType: 'ADMIN', actorId: byId, action: 'admin.update', targetType: 'admin', targetId: id, meta, data: { ...patch } });
  }

  async resetTwoFactor(byId: number, id: number, meta: RequestMeta) {
    if (id === byId) throw Errors.badRequest('SELF_EDIT', 'اطلب من مدير تاني');
    await this.database.db.updateTable('admin_users').set({ totp_enabled: false, totp_secret_enc: null, totp_last_step: null })
      .where('id', '=', id).execute();
    await this.tokens.revokeAll('ADMIN', id, '2FA_RESET');
    await this.audit.log({ actorType: 'ADMIN', actorId: byId, action: 'admin.2fa_reset', targetType: 'admin', targetId: id, meta });
  }
}
