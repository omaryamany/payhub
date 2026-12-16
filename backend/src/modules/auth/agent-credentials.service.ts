import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { verifySecret } from '../../common/auth/passwords';
import { Database } from '../../common/db/database';
import { AppError } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 30;

@Injectable()
export class AgentCredentialsService {
  constructor(private readonly database: Database, private readonly audit: AuditService) {}

  /** التحقق من الرقم السري للعمليات المالية، مع قفل بعد 5 محاولات غلط */
  async verifyPin(agentId: number, pin: string, meta: RequestMeta): Promise<void> {
    const a = await this.database.db
      .selectFrom('agents').select(['pin_hash', 'pin_failed', 'pin_locked_until'])
      .where('id', '=', agentId).executeTakeFirstOrThrow();

    if (a.pin_locked_until && a.pin_locked_until.getTime() > Date.now()) {
      throw new AppError(423, 'PIN_LOCKED', 'الرقم السري مقفول مؤقتًا بسبب محاولات غلط', { until: a.pin_locked_until });
    }
    if (!a.pin_hash) throw new AppError(403, 'SETUP_REQUIRED', 'لازم تعمل رقم سري الأول');

    const ok = await verifySecret(a.pin_hash, pin);
    if (ok) {
      if (a.pin_failed > 0) {
        await this.database.db.updateTable('agents').set({ pin_failed: 0, pin_locked_until: null }).where('id', '=', agentId).execute();
      }
      return;
    }

    const failed = a.pin_failed + 1;
    const lock = failed >= MAX_PIN_ATTEMPTS;
    await this.database.db
      .updateTable('agents')
      .set({ pin_failed: lock ? 0 : failed, pin_locked_until: lock ? new Date(Date.now() + PIN_LOCK_MINUTES * 60_000) : null })
      .where('id', '=', agentId)
      .execute();
    await this.audit.log({ actorType: 'AGENT', actorId: agentId, action: lock ? 'agent.pin_locked' : 'agent.pin_failed', meta });
    throw new AppError(401, 'WRONG_PIN', 'الرقم السري غير صحيح', { remaining: lock ? 0 : MAX_PIN_ATTEMPTS - failed });
  }
}
