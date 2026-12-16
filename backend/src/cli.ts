/**
 * أوامر إدارية من السيرفر نفسه (مش من الإنترنت):
 *   npm run cli -- create-admin <email> "<الاسم>" [roleCode=SUPER_ADMIN]
 *   npm run cli -- gen-keys        (يولد مفاتيح جديدة لملف .env)
 *   npm run cli -- verify-audit    (يتأكد إن سجل التدقيق ما اتلعبش فيه)
 *   npm run cli -- db-setup        (ينشئ الجداول والبيانات الأساسية على قاعدة فاضية)
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  // لو اتشغل بـ node مباشرة (من غير --env-file) نقرا backend/.env لو موجود
  if (!process.env.DB_USER) {
    try { process.loadEnvFile(join(__dirname, '..', '.env')); } catch { /* الإعدادات من متغيرات البيئة */ }
  }

  if (cmd === 'db-migrate') {
    const { runMigrations } = await import('./db-setup');
    const applied = await runMigrations(args[0] ?? join(__dirname, '..', '..', 'database'));
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Up to date');
    return;
  }

  if (cmd === 'db-setup') {
    const { dbSetup } = await import('./db-setup');
    const dir = args[0] ?? join(__dirname, '..', '..', 'database');
    await dbSetup(dir);
    const { runMigrations } = await import('./db-setup');
    await runMigrations(dir);
    console.log('Database ready. Next: create-admin <email> "<name>"');
    return;
  }

  if (cmd === 'gen-keys') {
    const k = () => randomBytes(32).toString('base64');
    console.log(`DATA_KEYS=1:${k()}\nDATA_KEY_ACTIVE=1\nBLIND_INDEX_KEY=${k()}`);
    console.log(`JWT_ADMIN_SECRET=${randomBytes(48).toString('base64url')}`);
    console.log(`JWT_AGENT_SECRET=${randomBytes(48).toString('base64url')}`);
    return;
  }

  const { Database } = await import('./common/db/database');
  const database = new Database();
  try {
    if (cmd === 'create-admin') {
      const [email, fullName, roleCode = 'SUPER_ADMIN'] = args;
      if (!email || !fullName) throw new Error('usage: create-admin <email> "<full name>" [roleCode]');
      const { hashSecret } = await import('./common/auth/passwords');
      const role = await database.db.selectFrom('roles').select('id').where('code', '=', roleCode).executeTakeFirstOrThrow();
      const temp = randomBytes(12).toString('base64url') + '7x';
      await database.db.insertInto('admin_users').values({
        email: email.toLowerCase(), full_name: fullName, role_id: role.id, password_hash: await hashSecret(temp),
        status: 'ACTIVE', must_change_password: true, totp_enabled: false, totp_secret_enc: null, totp_last_step: null,
        last_login_ip: null, allowed_ips: null,
      }).execute();
      console.log(`Admin created: ${email}\nTemporary password (shown once): ${temp}`);
      console.log('On first login you must set up 2FA (Google Authenticator) and change the password.');
    } else if (cmd === 'seed-demo') {
      // بيانات تجريبية للعرض (محل تجريبي بتاريخ عمليات) — للبيئات التجريبية بس
      const { CryptoService } = await import('./common/crypto/crypto.service');
      const { LedgerService } = await import('./modules/ledger/ledger.service');
      const { seedDemo, DEMO_SHOP } = await import('./demo-seed');
      const created = await seedDemo(database, new CryptoService(), new LedgerService(database));
      console.log(created ? `Demo shop ready: phone ${DEMO_SHOP.phone}` : 'Demo data already exists (or no admin yet) — nothing changed');
    } else if (cmd === 'verify-audit') {
      const { AuditService } = await import('./common/audit/audit.service');
      console.log(await new AuditService(database).verifyChain());
    } else {
      throw new Error('commands: db-setup | db-migrate | create-admin | gen-keys | verify-audit | seed-demo');
    }
  } finally {
    await database.db.destroy();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
