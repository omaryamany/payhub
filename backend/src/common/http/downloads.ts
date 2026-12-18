import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type express from 'express';
import helmet from 'helmet';

/**
 * صفحة تحميل تطبيق التاجر (APK) على /download.
 * الملفات مش في git: بتتحط في فولدر downloads/ جوه ملف النشر.
 *   downloads/payhub-merchant-arm64.apk  ← الأساسي (أي موبايل حديث)
 *   downloads/payhub-merchant.apk        ← نسخة شاملة للموبايلات القديمة
 *   downloads/meta.json                  ← {"version":"0.1.0"} (اختياري)
 */
const FILES = [
  { name: 'payhub-merchant-arm64.apk', label: 'تحميل التطبيق', note: 'لأي موبايل أندرويد حديث', primary: true },
  { name: 'payhub-merchant.apk', label: 'النسخة الشاملة', note: 'لو الأولى ما اتثبتتش (الموبايلات القديمة)', primary: false },
];

interface Entry { name: string; label: string; note: string; primary: boolean; size: number; sha256: string; path: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} ميجا`;

function sha256File(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function serveDownloads(app: NestExpressApplication, dir: string) {
  const entries: Entry[] = FILES.filter((f) => existsSync(join(dir, f.name))).map((f) => {
    const path = join(dir, f.name);
    return { ...f, path, size: statSync(path).size, sha256: sha256File(path) };
  });
  if (!entries.length) return;
  let version = '';
  try {
    version = String((JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { version?: string }).version ?? '');
  } catch { /* اختياري */ }

  const secure = helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], styleSrc: ["'unsafe-inline'"], imgSrc: ['data:'], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"] },
    },
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
    referrerPolicy: { policy: 'no-referrer' },
  });

  const page = renderPage(entries, version);
  const byName = new Map(entries.map((e) => [e.name, e]));

  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path !== '/download' && !req.path.startsWith('/download/')) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    secure(req, res, () => {
      if (req.path === '/download' || req.path === '/download/') {
        res.setHeader('Cache-Control', 'no-cache');
        res.type('html').send(page);
        return;
      }
      const f = byName.get(req.path.slice('/download/'.length));
      if (!f) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
      res.setHeader('Content-Length', String(f.size));
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', `"${f.sha256.slice(0, 32)}"`);
      if (req.headers['if-none-match'] === `"${f.sha256.slice(0, 32)}"`) {
        res.status(304).end();
        return;
      }
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(f.path).pipe(res);
    });
  });
}

function renderPage(entries: Entry[], version: string) {
  const buttons = entries.map((e) => `
      <a class="btn${e.primary ? '' : ' alt'}" href="/download/${esc(e.name)}" download>
        <b>${esc(e.label)}</b><span>${esc(e.note)} · ${mb(e.size)}</span>
      </a>`).join('');
  const hashes = entries.map((e) => `<div><code>${esc(e.name)}</code><br><code dir="ltr">${e.sha256}</code></div>`).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>تحميل تطبيق PayHub للتجار</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:#eef2f8;color:#14213a}
header{background:linear-gradient(135deg,#0b1f3a,#1757ac);color:#fff;padding:36px 20px 56px;text-align:center}
.logo{width:64px;height:64px;border-radius:18px;background:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:36px;color:#1757ac}
h1{margin:14px 0 6px;font-size:24px}header p{margin:0;opacity:.85}
main{max-width:460px;margin:-32px auto 32px;padding:0 16px}
.card{background:#fff;border-radius:18px;padding:20px;box-shadow:0 6px 24px rgba(11,31,58,.08);margin-bottom:14px}
.btn{display:block;text-decoration:none;background:#1757ac;color:#fff;border-radius:14px;padding:14px 16px;margin-bottom:10px;text-align:center}
.btn b{display:block;font-size:18px}.btn span{font-size:13px;opacity:.85}
.btn.alt{background:#eef2f8;color:#1757ac}
ol{padding-inline-start:20px;margin:0;line-height:1.9}h2{font-size:16px;margin:0 0 10px}
.hash{font-size:11.5px;color:#5b6b82;word-break:break-all}.hash div{margin-top:8px}
footer{text-align:center;color:#5b6b82;font-size:12.5px;padding-bottom:28px}
</style></head><body>
<header><div class="logo">⚡</div><h1>تطبيق PayHub للتجار</h1><p>اشحن وادفع فواتير عملائك من موبايلك${version ? ` · إصدار ${esc(version)}` : ''}</p></header>
<main>
  <div class="card">${buttons}</div>
  <div class="card"><h2>طريقة التثبيت</h2><ol>
    <li>اضغط "تحميل التطبيق" واستنى التحميل يخلص.</li>
    <li>افتح الملف من الإشعارات أو من "التنزيلات".</li>
    <li>لو ظهرت رسالة إن التثبيت من المصدر ده مش مسموح، اضغط "الإعدادات" وفعّل "السماح من هذا المصدر"، وارجع ثبّت.</li>
    <li>افتح التطبيق: لو محلك جديد اضغط "سجّل محل جديد"، ولو عندك حساب ادخل برقمك وكلمة السر.</li>
  </ol></div>
  <div class="card hash"><h2>بصمة الملفات (SHA-256)</h2>${hashes}</div>
</main>
<footer>ما تحمّلش التطبيق غير من الصفحة دي · PayHub</footer>
</body></html>`;
}
