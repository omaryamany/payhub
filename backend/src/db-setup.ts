/**
 * تثبيت قاعدة البيانات من database/schema.sql + seed.sql على قاعدة موجودة
 * (مناسب للاستضافات اللي بتدّيك قاعدة جاهزة باسم محدد ومفيش mysql client، زي Hostinger).
 * - بيتجاهل CREATE DATABASE / USE وبيستخدم DB_NAME من الإعدادات
 * - بيفهم DELIMITER (للـ triggers)
 * - لو السيرفر MariaDB قديم ومفيهوش utf8mb4_0900_ai_ci بيستخدم utf8mb4_unicode_ci
 * - بيرفض يشتغل لو القاعدة متثبتة قبل كده (مش هيمسح أي بيانات)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'mysql2/promise';
import { env, isLocalHost } from './config/env';

export function splitSql(text: string): string[] {
  const out: string[] = [];
  let delim = ';';
  let buf = '';
  let i = 0;
  let quote: string | null = null;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote) {
      buf += ch;
      if (ch === '\\' && quote !== '`') { buf += text[i + 1] ?? ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    const atLineStart = i === 0 || text[i - 1] === '\n';
    if (atLineStart && /^DELIMITER\s/i.test(text.slice(i, i + 10))) {
      const end = text.indexOf('\n', i);
      delim = text.slice(i + 10, end === -1 ? undefined : end).trim();
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') { const end = text.indexOf('\n', i); i = end === -1 ? text.length : end; continue; }
    if (ch === '#') { const end = text.indexOf('\n', i); i = end === -1 ? text.length : end; continue; }
    if (ch === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end === -1 ? text.length : end + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; buf += ch; i++; continue; }
    if (text.startsWith(delim, i)) {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
      i += delim.length;
      continue;
    }
    buf += ch;
    i++;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** للتشغيل التلقائي عند الإقلاع: يثبّت القاعدة لو فاضية، ولو متثبتة ما يعملش حاجة */
export async function ensureDbSetup(sqlDir: string): Promise<boolean> {
  try {
    await dbSetup(sqlDir);
    return true;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Database already set up')) return false;
    throw err;
  }
}

async function connect() {
  const e = env();
  const conn = await createConnection({
    host: e.DB_HOST, port: e.DB_PORT, user: e.DB_USER, password: e.DB_PASSWORD, database: e.DB_NAME, charset: 'utf8mb4',
    ssl: e.DB_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
    allowPublicKeyRetrieval: e.DB_SSL !== 'true' && (e.NODE_ENV !== 'production' || isLocalHost(e.DB_HOST)),
  });
  await conn.query("SET time_zone = '+00:00'");
  return conn;
}

/**
 * Migrations: ملفات database/migrations/NNN_name.sql بتتنفذ مرة واحدة بالترتيب،
 * وبتتسجل في schema_migrations. التثبيت الجديد = schema.sql + seed.sql + كل الـ migrations.
 * اكتب كل migration بحيث تنفع تتعاد لو وقفت في النص (IF NOT EXISTS / INSERT IGNORE).
 */
export async function runMigrations(sqlDir: string): Promise<string[]> {
  const dir = join(sqlDir, 'migrations');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort() : [];
  const conn = await connect();
  const applied: string[] = [];
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB`);
    const [rows] = await conn.query('SELECT version FROM schema_migrations');
    const done = new Set((rows as { version: string }[]).map((r) => r.version));
    const [col] = await conn.query("SHOW COLLATION LIKE 'utf8mb4_0900_ai_ci'");
    const collation = (col as unknown[]).length ? 'utf8mb4_0900_ai_ci' : 'utf8mb4_unicode_ci';
    for (const f of files) {
      if (done.has(f)) continue;
      const stmts = splitSql(readFileSync(join(dir, f), 'utf8')).map((s) => s.replaceAll('utf8mb4_0900_ai_ci', collation));
      for (const [n, stmt] of stmts.entries()) {
        try {
          await conn.query(stmt);
        } catch (err) {
          throw new Error(`migration ${f} statement #${n + 1} failed: ${err instanceof Error ? err.message : err}`);
        }
      }
      await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [f]);
      applied.push(f);
    }
  } finally {
    await conn.end();
  }
  return applied;
}

export async function dbSetup(sqlDir: string) {
  const conn = await connect();
  try {
    const [existing] = await conn.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'roles'");
    if ((existing as { n: number }[])[0]!.n > 0) throw new Error('Database already set up (table roles exists). Nothing changed.');

    const [ver] = await conn.query('SELECT VERSION() AS v');
    const [col] = await conn.query("SHOW COLLATION LIKE 'utf8mb4_0900_ai_ci'");
    const collation = (col as unknown[]).length ? 'utf8mb4_0900_ai_ci' : 'utf8mb4_unicode_ci';
    console.log(`Server ${(ver as { v: string }[])[0]!.v}, collation ${collation}`);

    const skipped: string[] = [];
    for (const file of ['schema.sql', 'seed.sql']) {
      const stmts = splitSql(readFileSync(join(sqlDir, file), 'utf8'))
        .filter((s) => !/^(CREATE DATABASE|USE)\s/i.test(s))
        .map((s) => s.replaceAll('utf8mb4_0900_ai_ci', collation));
      for (const [n, stmt] of stmts.entries()) {
        try {
          await conn.query(stmt);
        } catch (err) {
          // استضافة مشتركة مع binary log: إنشاء trigger محتاج SUPER. نكمل بتحذير واضح —
          // الحماية من التعديل بتفضل من التطبيق (مفيش كود بيعدّل القيود)، بس مش على مستوى القاعدة.
          const code = (err as { errno?: number }).errno;
          if (/^CREATE TRIGGER/i.test(stmt) && (code === 1419 || code === 1227 || code === 1142)) {
            skipped.push(stmt.match(/CREATE TRIGGER\s+(\S+)/i)?.[1] ?? '?');
            continue;
          }
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`${file} statement #${n + 1} failed: ${msg}\n---\n${stmt.slice(0, 300)}`);
        }
      }
      console.log(`${file}: ${stmts.length} statements ✓`);
    }
    if (skipped.length) {
      console.warn(`\n⚠️  WARNING: ${skipped.length} append-only triggers were NOT created (the DB user lacks the privilege): ${skipped.join(', ')}`);
      console.warn('   OK for a demo. For production use a DB where triggers can be created (or ask the host to enable log_bin_trust_function_creators).');
    }
  } finally {
    await conn.end();
  }
}
