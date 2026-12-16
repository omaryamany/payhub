import { Global, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { CompiledQuery, Kysely, MysqlDialect, Transaction } from 'kysely';
import { readFileSync } from 'node:fs';
import { createPool } from 'mysql2';
import { env, isLocalHost } from '../../config/env';
import type { DB } from './types';

export type Db = Kysely<DB>;
export type Trx = Transaction<DB>;
/** أي دالة بتقبل إما الاتصال العادي أو transaction جارية */
export type Executor = Db | Trx;

@Injectable()
export class Database implements OnModuleDestroy {
  readonly db: Db;

  constructor() {
    const e = env();
    this.db = new Kysely<DB>({
      dialect: new MysqlDialect({
        pool: createPool({
          host: e.DB_HOST,
          port: e.DB_PORT,
          user: e.DB_USER,
          password: e.DB_PASSWORD,
          database: e.DB_NAME,
          connectionLimit: e.DB_POOL_SIZE,
          timezone: 'Z',
          dateStrings: false,
          supportBigNumbers: true,
          bigNumberStrings: false,
          decimalNumbers: true,
          charset: 'utf8mb4',
          // الإنتاج: TLS إلزامي مع التحقق من شهادة السيرفر (DB_SSL_CA = مسار شهادة الـ CA)
          ssl: e.DB_SSL === 'true'
            ? { rejectUnauthorized: true, ...(e.DB_SSL_CA ? { ca: readFileSync(e.DB_SSL_CA, 'utf8') } : {}) }
            : undefined,
          // بدون TLS: للتطوير، أو لقاعدة على نفس الجهاز (env.ts بيمنع غير كده في الإنتاج)
          allowPublicKeyRetrieval: e.DB_SSL !== 'true' && (e.NODE_ENV !== 'production' || isLocalHost(e.DB_HOST)),
          // نفس الإعدادات لكل اتصال: UTC وعزل REPEATABLE READ (الافتراضي في InnoDB)
          // multipleStatements مقفولة (الافتراضي) — حماية إضافية ضد SQL injection
        }),
        // كل اتصال بالـ UTC — CURRENT_TIMESTAMP والتواريخ اللي بنبعتها لازم يبقوا نفس المرجع
        // مهما كان توقيت سيرفر MySQL (مهم على الاستضافات المشتركة)
        onCreateConnection: async (conn) => { await conn.executeQuery(CompiledQuery.raw("SET time_zone = '+00:00'")); },
      }),
    });
  }

  /** تنفيذ داخل transaction؛ أي استثناء = rollback كامل */
  tx<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(fn);
  }

  async onModuleDestroy() {
    await this.db.destroy();
  }
}

@Global()
@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}

/** MySQL error code للتكرار على unique key */
export function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ER_DUP_ENTRY';
}
