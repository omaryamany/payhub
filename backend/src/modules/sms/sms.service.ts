import { Controller, Get, Global, Injectable, Logger, Module } from '@nestjs/common';
import { AdminAuth, Perm } from '../../common/auth/guards';
import { env, isDemo } from '../../config/env';

/**
 * إرسال رسائل SMS.
 * - console: للتطوير/النسخة التجريبية بس (بيطبع الرسالة في اللوج) — ممنوع في الإنتاج الحقيقي (env.ts)
 * - http: اربطه بمزود الرسائل اللي هتتعاقد معاه
 *
 * في النسخة التجريبية (DEMO_MODE=true) آخر الرسائل بتتحفظ في الذاكرة بس لمدة 15 دقيقة
 * وبتظهر في لوحة الإدارة، عشان تقدر تجرب التطبيق من غير مزود SMS.
 */
const OUTBOX_TTL_MS = 15 * 60_000;

@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');
  private outbox: { to: string; text: string; at: Date }[] = [];

  async send(phone: string, text: string): Promise<void> {
    if (env().SMS_DRIVER === 'console') {
      const masked = `${phone.slice(0, 3)}****${phone.slice(-3)}`;
      this.log.warn(`[DEV SMS] to ${masked}: ${text}`);
      if (isDemo()) this.outbox = [{ to: masked, text, at: new Date() }, ...this.recent()].slice(0, 20);
      return;
    }
    // TODO: ربط مزود SMS حقيقي (بعقد) — POST لـ API المزود بمفتاح من الـ env
    throw new Error('SMS http driver not configured');
  }

  recent() {
    const cutoff = Date.now() - OUTBOX_TTL_MS;
    return this.outbox.filter((m) => m.at.getTime() > cutoff);
  }
}

@Controller('admin/demo')
@AdminAuth()
export class DemoSmsController {
  constructor(private readonly sms: SmsService) {}

  @Get('sms')
  @Perm('agents.kyc')
  list() {
    return { enabled: isDemo(), items: isDemo() ? this.sms.recent() : [] };
  }
}

@Global()
@Module({ providers: [SmsService], controllers: [DemoSmsController], exports: [SmsService] })
export class SmsModule {}
