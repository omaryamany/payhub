/**
 * `npm run build` للمشروع كله (Hostinger أو أي سيرفر، Linux أو Windows):
 * بيسطّب الـ dependencies ويبني لوحة الإدارة والـ API.
 * VITE_DEMO افتراضيًا true (صفحة رسائل SMS التجريبية في اللوحة) — حط VITE_DEMO=false للإنتاج.
 */
const { execSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const env = { ...process.env, VITE_DEMO: process.env.VITE_DEMO || 'true' };

const steps = [
  'npm ci --prefix backend --include=dev',
  'npm ci --prefix admin --include=dev',
  'npm run build --prefix admin',
  'npm run build --prefix backend',
];

for (const cmd of steps) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd: root, env, stdio: 'inherit' });
}
