import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { firstRunSetup } from './bootstrap';
import { serveDownloads } from './common/http/downloads';
import { CryptoService } from './common/crypto/crypto.service';
import { Database } from './common/db/database';
import { LedgerService } from './modules/ledger/ledger.service';
import { env } from './config/env';

export async function createApp() {
  const e = env(); // يفشل فورًا لو الإعدادات ناقصة
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true, // مطلوب للتحقق من توقيع طلبات التجار
    bodyParser: true,
  });
  app.useLogger(app.get(Logger));
  await firstRunSetup(app.get(Database), undefined, { crypto: app.get(CryptoService), ledger: app.get(LedgerService) });
  app.setGlobalPrefix('api');
  app.set('trust proxy', e.TRUST_PROXY); // عدد الـ proxies قدام السيرفر (عشان IP الحقيقي)
  app.disable('x-powered-by');
  // كشف المزود للتسوية بس هو اللي مسموح يبقى كبير (لحد 200 ألف سطر) — باقي الـ API حده 32kb
  app.use('/api/admin/reconciliation/runs', express.json({ limit: '12mb' }));
  // رفع مستندات التاجر (لحد 3 ميجا للملف — بعد base64 حوالي 4 ميجا)
  const documentsJson = express.json({ limit: '5mb' });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.method === 'POST' && /^\/api\/admin\/agents\/\d+\/documents\/?$/.test(req.path) ? documentsJson(req, res, next) : next());
  // من تطبيق التاجر: صور البطاقة وقت التسجيل (صورتين لحد 2 ميجا) + إيصال الإيداع مع طلب الشحن (لحد 3 ميجا).
  // طلب الشحن موقّع بمفتاح الجهاز → لازم نحتفظ بالجسم الخام عشان التحقق من التوقيع.
  const agentUploadJson = express.json({
    limit: '7mb',
    verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => { req.rawBody = buf; },
  });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.method === 'POST' && /^\/api\/agent\/v1\/(signup\/complete|topup-requests)\/?$/.test(req.path) ? agentUploadJson(req, res, next) : next());
  // إيصال الإيداع لما الموظف يسجل طلب شحن من اللوحة
  const topupJson = express.json({ limit: '5mb' });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.method === 'POST' && /^\/api\/admin\/topups\/?$/.test(req.path) ? topupJson(req, res, next) : next());
  // لوجوهات الكتالوج (لحد 256 كيلو للصورة)
  const logoJson = express.json({ limit: '400kb' });
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.method === 'POST' && /^\/api\/admin\/catalog\/(categories|services)\/\d+\/logo\/?$/.test(req.path) ? logoJson(req, res, next) : next());
  // تقارير وصول SMSala: نقرا الجسم نص ونفكه بنفسنا عشان رقم الرسالة (19 رقم) ما يتقرّبش
  app.use('/api/sms-callbacks', express.text({ type: ['application/json', 'text/*'], limit: '16kb' }));
  app.useBodyParser('json', { limit: '32kb' });

  // لوحة الإدارة من نفس الدومين (لو ADMIN_STATIC_DIR متحدد): نفس الأصل = الكوكي SameSite=Strict يشتغل ومفيش CORS
  // نسخة الويب من تطبيق التجار تحت /app (للتجربة من المتصفح) — لازم قبل اللوحة عشان الـ SPA fallback بتاعها
  // صفحة تحميل تطبيق التاجر (APK) على /download — قبل اللوحة عشان الـ SPA fallback
  if (e.DOWNLOADS_DIR && existsSync(resolve(e.DOWNLOADS_DIR))) serveDownloads(app, resolve(e.DOWNLOADS_DIR));
  if (e.AGENT_WEB_DIR && existsSync(join(resolve(e.AGENT_WEB_DIR), 'index.html'))) serveAgentWeb(app, resolve(e.AGENT_WEB_DIR));
  if (e.ADMIN_STATIC_DIR) serveAdmin(app, resolve(e.ADMIN_STATIC_DIR));

  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  app.use(cookieParser());
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store'); // ممنوع أي بيانات مالية تتخزن في كاش
    next();
  });

  // CORS: لوحة الإدارة بس. تطبيق الموبايل مش محتاج CORS.
  app.enableCors({
    origin: [e.ADMIN_ORIGIN],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT'],
    allowedHeaders: ['content-type', 'authorization', 'x-requested-with', 'x-request-id'],
    maxAge: 600,
  });
  app.enableShutdownHooks();
  return app;
}

/** ملفات اللوحة المبنية + SPA fallback، بـ CSP خاصة بيها. أي مسار تحت /api بيعدّي للـ API. */
function serveAdmin(app: NestExpressApplication, dir: string) {
  if (!existsSync(join(dir, 'index.html'))) throw new Error(`ADMIN_STATIC_DIR has no index.html: ${dir}`);
  const secure = helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"], connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
    referrerPolicy: { policy: 'no-referrer' },
  });
  const assets = express.static(dir, {
    index: false,
    dotfiles: 'ignore',
    setHeaders: (res, path) => res.setHeader('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store'),
  });
  const indexFile = join(dir, 'index.html');
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    secure(req, res, () =>
      assets(req, res, () => {
        if (req.path.startsWith('/assets/')) return next(); // ملف ناقص = 404 مش الصفحة الرئيسية
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(indexFile);
      }),
    );
  });
}

/**
 * تطبيق التجار (Flutter Web) على /app بـ CSP خاصة بيه:
 * Flutter بيحتاج 'wasm-unsafe-eval' عشان محرك الرسم (CanvasKit)، ومفيش أي سكريبت من برة الدومين.
 */
function serveAgentWeb(app: NestExpressApplication, dir: string) {
  const secure = helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'", "'wasm-unsafe-eval'"], styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'], fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
        connectSrc: ["'self'", 'https://fonts.gstatic.com'], workerSrc: ["'self'", 'blob:'], manifestSrc: ["'self'"],
        objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'none'"], frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
    referrerPolicy: { policy: 'no-referrer' },
  });
  const assets = express.static(dir, {
    index: false,
    dotfiles: 'ignore',
    // أسماء ملفات Flutter مش متغيرة مع كل نسخة → المتصفح يتأكد من السيرفر كل مرة (ETag)
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  });
  const indexFile = join(dir, 'index.html');
  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path !== '/app' && !req.path.startsWith('/app/')) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/app') return res.redirect(301, '/app/');
    secure(req, res, () => {
      req.url = req.url.slice('/app'.length) || '/';
      assets(req, res, () => {
        if (/\.[a-z0-9]+$/i.test(req.path)) {
          res.status(404).end();
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(indexFile);
      });
    });
  });
}

/** PORT ممكن يبقى رقم أو مسار socket (حسب الاستضافة) */
export const listenTarget = (port: string) => (/^[0-9]+$/.test(port) ? Number(port) : port);

if (require.main === module) {
  createApp()
    .then((app) => {
      const target = listenTarget(env().PORT);
      return typeof target === 'number' ? app.listen(target, '0.0.0.0') : app.listen(target);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
