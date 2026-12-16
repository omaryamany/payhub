import { Global, Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { Database, type Executor } from '../db/database';
import type { ActorType } from '../db/types';
import type { RequestMeta } from '../http/request-meta';

export interface AuditInput {
  actorType: ActorType;
  actorId: number | null;
  action: string;
  targetType?: string;
  targetId?: string | number;
  meta?: RequestMeta;
  /** ممنوع تحط هنا بيانات شخصية (رقم قومي، تليفون كامل، ...) */
  data?: Record<string, unknown>;
}

/**
 * سجل تدقيق غير قابل للتلاعب:
 *  - الجدول append-only (triggers في الداتابيز)
 *  - كل سطر فيه hash = SHA256(prev_hash + محتوى السطر)، فلو حد عدّل أو مسح سطر
 *    بصلاحيات root، السلسلة بتتكسر و GET /audit/verify بيكشفها.
 */
@Injectable()
export class AuditService {
  constructor(private readonly database: Database) {}

  /** لو اتبعتت transaction، السجل بيتكتب جواها (يا الاتنين يتسجلوا يا لأ) */
  async log(input: AuditInput, trx?: Executor): Promise<void> {
    if (trx) return this.write(trx, input);
    await this.database.tx((t) => this.write(t, input));
  }

  private async write(ex: Executor, input: AuditInput) {
    // قفل آخر سطر يمنع فرعين للسلسلة لو في كتابتين في نفس اللحظة
    const last = await ex
      .selectFrom('audit_logs')
      .select(['hash'])
      .orderBy('id', 'desc')
      .limit(1)
      .forUpdate()
      .executeTakeFirst();
    const prevHash = last?.hash ?? Buffer.alloc(32);
    const createdAt = new Date();
    const record = {
      actor_type: input.actorType,
      actor_id: input.actorId,
      action: input.action,
      target_type: input.targetType ?? null,
      target_id: input.targetId != null ? String(input.targetId) : null,
      ip: input.meta?.ip ?? null,
      user_agent: input.meta?.userAgent ?? null,
      metadata: input.data ? JSON.stringify(input.data) : null,
      created_at: createdAt,
    };
    const hash = auditHash(prevHash, record);
    await ex.insertInto('audit_logs').values({ ...record, prev_hash: prevHash, hash }).execute();
  }

  /** يمشي على السلسلة كلها ويتأكد إنها سليمة */
  async verifyChain(): Promise<{ ok: boolean; checked: number; brokenAtId?: number }> {
    const db = this.database.db;
    let lastId = 0;
    let prev: Buffer | null = null;
    let checked = 0;
    for (;;) {
      const rows = await db
        .selectFrom('audit_logs')
        .selectAll()
        .where('id', '>', lastId)
        .orderBy('id')
        .limit(1000)
        .execute();
      if (rows.length === 0) break;
      for (const r of rows) {
        if (prev && !r.prev_hash.equals(prev)) return { ok: false, checked, brokenAtId: r.id };
        if (r.action !== 'system.genesis') {
          const expected = auditHash(r.prev_hash, {
            actor_type: r.actor_type,
            actor_id: r.actor_id,
            action: r.action,
            target_type: r.target_type,
            target_id: r.target_id,
            ip: r.ip,
            user_agent: r.user_agent,
            metadata: r.metadata == null ? null : JSON.stringify(r.metadata),
            created_at: r.created_at,
          });
          if (!expected.equals(r.hash)) return { ok: false, checked, brokenAtId: r.id };
        }
        prev = r.hash;
        lastId = r.id;
        checked++;
      }
    }
    return { ok: true, checked };
  }
}

function auditHash(prev: Buffer, r: Record<string, unknown> & { created_at: Date; metadata: string | null }) {
  // ترتيب ثابت للحقول؛ الـ metadata بتتعمل canonical عشان MySQL JSON بيعيد ترتيب المفاتيح
  const canonical = JSON.stringify([
    r.actor_type, r.actor_id, r.action, r.target_type, r.target_id, r.ip, r.user_agent,
    r.metadata == null ? null : canonicalJson(JSON.parse(r.metadata)),
    // MySQL DATETIME(3): دقة ملي ثانية
    new Date(r.created_at).toISOString(),
  ]);
  return createHash('sha256').update(prev).update(canonical).digest();
}

function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(v as object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}

// للاستخدام في الاستعلامات اللي محتاجة NOW(3)
export const now3 = sql<Date>`NOW(3)`;
