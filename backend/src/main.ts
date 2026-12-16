import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { env } from './config/env';

export async function createApp() {
  const e = env(); // يفشل فورًا لو الإعدادات ناقصة
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true, // مطلوب للتحقق من توقيع طلبات الوكلاء
    bodyParser: true,
  });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api');
  app.set('trust proxy', e.TRUST_PROXY); // عدد الـ proxies قدام السيرفر (عشان IP الحقيقي)
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '32kb' });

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

if (require.main === module) {
  createApp()
    .then((app) => app.listen(env().PORT, '0.0.0.0'))
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
