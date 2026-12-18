/**
 * نقطة التشغيل للاستضافة (Hostinger Node.js App أو أي سيرفر):
 * بيشغّل الـ API على /api ولوحة الإدارة على نفس الدومين.
 * الإعدادات: من متغيرات البيئة في لوحة الاستضافة، أو من ملف backend/.env لو موجود.
 */
const path = require('node:path');

try {
  process.loadEnvFile(path.join(__dirname, 'backend', '.env'));
} catch {
  /* مفيش ملف — الإعدادات من متغيرات البيئة */
}
process.env.NODE_ENV ||= 'production';
process.env.ADMIN_STATIC_DIR ||= path.join(__dirname, 'admin', 'dist');
process.env.AGENT_WEB_DIR ||= path.join(__dirname, 'agent_web');
process.env.DOWNLOADS_DIR ||= path.join(__dirname, 'downloads');

const { createApp, listenTarget } = require('./backend/dist/main');
const { env } = require('./backend/dist/config/env');

createApp()
  .then((app) => {
    const target = listenTarget(env().PORT);
    return typeof target === 'number' ? app.listen(target, '0.0.0.0') : app.listen(target);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
