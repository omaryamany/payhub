import {
  ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger, PipeTransform,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError, type ZodType } from 'zod';

/**
 * خطأ معروف بكود ثابت ورسالة عربية للمستخدم.
 * الكود ثابت عشان التطبيق يتصرف على أساسه؛ الرسالة للعرض بس.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly messageAr: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}

export const Errors = {
  unauthorized: () => new AppError(401, 'UNAUTHORIZED', 'لازم تسجل دخول'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'بيانات الدخول غير صحيحة'),
  locked: (until?: Date) =>
    new AppError(423, 'ACCOUNT_LOCKED', 'الحساب مقفول مؤقتًا بسبب محاولات كتير غلط', until ? { until } : undefined),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'ليس لديك صلاحية لهذا الإجراء'),
  notFound: (what = 'RESOURCE') => new AppError(404, `${what}_NOT_FOUND`, 'غير موجود'),
  conflict: (code: string, msg: string) => new AppError(409, code, msg),
  badRequest: (code: string, msg: string, details?: Record<string, unknown>) => new AppError(400, code, msg, details),
  makerChecker: () =>
    new AppError(403, 'MAKER_CHECKER', 'لا يمكن لنفس الشخص إنشاء الطلب والموافقة عليه'),
};

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();

    if (exception instanceof AppError) {
      return res.status(exception.status).json({
        error: { code: exception.code, message: exception.messageAr, ...(exception.details ?? {}) },
      });
    }
    if (exception instanceof ZodError) {
      // بنرجع مكان الخطأ بس، من غير القيمة المرسلة
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'البيانات المرسلة غير صحيحة',
          fields: exception.issues.map((i) => ({ path: i.path.join('.'), code: i.code })),
        },
      });
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code =
        status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 413 ? 'PAYLOAD_TOO_LARGE' : 'HTTP_ERROR';
      const message = status === 429 ? 'محاولات كتير، حاول بعد شوية' : 'طلب غير صالح';
      return res.status(status).json({ error: { code, message } });
    }
    // أخطاء body-parser (طلب أكبر من الحد أو JSON بايظ) بتيجي كـ Error عادي فيه status
    const bp = exception as { type?: string; status?: number };
    if (bp?.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'حجم الطلب أكبر من المسموح' } });
    }
    if (bp?.type === 'entity.parse.failed' || bp?.type === 'encoding.unsupported' || bp?.type === 'charset.unsupported') {
      return res.status(400).json({ error: { code: 'MALFORMED_BODY', message: 'البيانات المرسلة غير صحيحة' } });
    }

    // خطأ غير متوقع: يتسجل كامل في اللوج، والمستخدم ياخد رسالة عامة بس (لا stack trace)
    this.log.error({ err: exception, reqId: req.id, path: req.path }, 'Unhandled error');
    return res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ error: { code: 'INTERNAL_ERROR', message: 'حصل خطأ، حاول تاني', requestId: req.id } });
  }
}

/** تحقق صارم من المدخلات بـ zod: أي حقل زيادة = رفض */
export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    return this.schema.parse(value);
  }
}
