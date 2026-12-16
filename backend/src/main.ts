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
import { Database } from './common/db/database';
import { env } from './config/env';

export async function createApp() {
  const e = env(); // يفشل فورًا لو الإعدادات ناقصة
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true, // مطلوب للتحقق من توقيع طلبات الوكلاء
    bodyParser: true,
  });
  app.useLogger(app.get(Logger));
  await firstRunSetup(app.get(Database));
  app.setGlobalPrefix('api');
  app.set('trust proxy', e.TRUST_PROXY); // عدد الـ proxies قدام السيرفر (عشان IP الحقيقي)
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '32kb' });

  // لوحة الإدارة من نفس الدومين (لو ADMIN_STATIC_DIR متحدد): نفس الأصل = الكوكي SameSite=Strict يشتغل ومفيش CORS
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
