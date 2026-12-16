import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { env } from '../../config/env';

/**
 * إرسال رسائل SMS.
 * - console: للتطوير فقط (بيطبع الرسالة في اللوج) — ممنوع في الإنتاج (env.ts بيرفضه)
 * - http: اربطه بمزود الرسائل اللي هتتعاقد معاه
 */
@Injectable()
export class SmsService {
  private readonly log = new Logger('SMS');

  async send(phone: string, text: string): Promise<void> {
    if (env().SMS_DRIVER === 'console') {
      this.log.warn(`[DEV SMS] to ${phone.slice(0, 3)}****${phone.slice(-3)}: ${text}`);
      return;
    }
    // TODO: ربط مزود SMS حقيقي (بعقد) — POST لـ API المزود بمفتاح من الـ env
    throw new Error('SMS http driver not configured');
  }
}

@Global()
@Module({ providers: [SmsService], exports: [SmsService] })
export class SmsModule {}
