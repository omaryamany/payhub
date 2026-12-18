import { Logger } from '@nestjs/common';
import { join } from 'node:path';
import { hashSecret } from './common/auth/passwords';
import type { CryptoService } from './common/crypto/crypto.service';
import type { Database } from './common/db/database';
import type { LedgerService } from './modules/ledger/ledger.service';
import { seedDemo } from './demo-seed';
import { seedDemoCatalog } from './demo-catalog';
import { seedMarketCatalog } from './market-catalog';
import { env, isDemo } from './config/env';
import { ensureDbSetup, runMigrations } from './db-setup';

/**
 * تجهيز أول تشغيل (اختياري، بمتغيرات بيئة):
 *  - DB_AUTO_SETUP=true            → إنشاء الجداول لو القاعدة فاضية
 *  - BOOTSTRAP_ADMIN_EMAIL/PASSWORD → أول مدير SUPER_ADMIN لو مفيش ولا مدير
 *    (كلمة السر دي مؤقتة: أول دخول بيجبره يفعّل 2FA ويغيّرها). امسح المتغيرين بعد أول دخول.
 */
export async function firstRunSetup(
  database: Database,
  sqlDir = join(__dirname, '..', '..', 'database'),
  demo?: { crypto: CryptoService; ledger: LedgerService },
) {
  const e = env();
  const log = new Logger('Bootstrap');
  if (e.DB_AUTO_SETUP === 'true') {
    if (await ensureDbSetup(sqlDir)) log.warn('Database schema installed');
    const applied = await runMigrations(sqlDir);
    if (applied.length) log.warn(`Migrations applied: ${applied.join(', ')}`);
  }

  if (e.BOOTSTRAP_ADMIN_EMAIL && e.BOOTSTRAP_ADMIN_PASSWORD) {
    const any = await database.db.selectFrom('admin_users').select('id').limit(1).executeTakeFirst();
    if (!any) {
      const role = await database.db.selectFrom('roles').select('id').where('code', '=', 'SUPER_ADMIN').executeTakeFirstOrThrow();
      await database.db.insertInto('admin_users').values({
        email: e.BOOTSTRAP_ADMIN_EMAIL.toLowerCase(), full_name: 'المدير', role_id: role.id,
        password_hash: await hashSecret(e.BOOTSTRAP_ADMIN_PASSWORD), status: 'ACTIVE', must_change_password: true,
        totp_enabled: false, totp_secret_enc: null, totp_last_step: null, last_login_ip: null, allowed_ips: null,
      }).execute();
      log.warn(`First admin created: ${e.BOOTSTRAP_ADMIN_EMAIL} (must set up 2FA and change password on first login)`);
    }
  }

  // الديمو بس: محل تجريبي جاهز بتاريخ عمليات (مرة واحدة)
  if (isDemo() && demo) {
    try {
      await seedDemo(database, demo.crypto, demo.ledger);
    } catch (err) {
      log.error(`Demo seed failed: ${(err as Error).message}`);
    }
    try {
      await seedDemoCatalog(database);
    } catch (err) {
      log.error(`Demo catalog seed failed: ${(err as Error).message}`);
    }
  }

  // خدمات السوق المصري (مرة واحدة، كلها موقوفة لحد ما تتربط بمزود) — بعد الديمو عشان ما نغطّيش على كتالوجه
  try {
    await seedMarketCatalog(database);
  } catch (err) {
    log.error(`Market catalog seed failed: ${(err as Error).message}`);
  }
}
