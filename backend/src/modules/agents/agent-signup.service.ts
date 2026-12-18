import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { CryptoService } from '../../common/crypto/crypto.service';
import { Database } from '../../common/db/database';
import { AppError, Errors } from '../../common/errors/errors';
import type { RequestMeta } from '../../common/http/request-meta';
import { SmsService } from '../sms/sms.service';
import { DOC_FIELD, decodeUpload } from './agent-controls.service';
import { AgentsService } from './agents.service';

/** محافظات مصر (نفس القايمة اللي في التطبيق) */
export const EGYPT_GOVERNORATES = [
  'القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة',
  'كفر الشيخ', 'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس', 'الفيوم', 'بني سويف', 'المنيا', 'أسيوط',
  'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'البحر الأحمر', 'الوادي الجديد', 'مطروح', 'شمال سيناء', 'جنوب سيناء',
] as const;

const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
/** بعد تأكيد الرقم: قدامه نص ساعة يكمّل البيانات */
const TOKEN_TTL_MS = 30 * 60_000;
const RESEND_AFTER_MS = 60_000;
const MAX_CODES_PER_HOUR = 3;
/** سقف عام لكل الأرقام: يمنع حد يستنزف رصيد الرسائل بأرقام عشوائية */
const MAX_CODES_GLOBAL_PER_HOUR = 300;

/** حدود البداية للتاجر الجديد — الموظف بيعدّلها وقت المراجعة (نفس الافتراضي في اللوحة) */
const DEFAULT_DAILY_LIMIT = 5_000_000; // 50,000 ج
const DEFAULT_PER_TXN_LIMIT = 1_000_000; // 10,000 ج

/** صورة البطاقة (كل وش لوحده) — التطبيق بيصغّرها قبل الرفع لحوالي 300-600 كيلو */
export const MAX_ID_IMAGE_BYTES = 2 * 1024 * 1024;

export interface SignupDetails {
  signupToken: string;
  phone: string;
  shopName: string;
  ownerName: string;
  nationalId: string;
  governorate: string;
  city: string;
  address?: string;
  /** صورة البطاقة الوش والضهر (base64) — صور بس */
  idFront: string;
  idBack: string;
}

/**
 * تسجيل التاجر بنفسه من التطبيق:
 *  1) start: كود 6 أرقام على رقمه (واتساب عن طريق SMSala)
 *  2) verify: الكود صح → توكن مؤقت (نص ساعة) مربوط بالرقم
 *  3) complete: بيانات المحل + التوكن → تاجر PENDING_KYC (created_by = null)
 * بعدها موظف يراجع ويوافق من اللوحة، وكلمة السر المؤقتة بتروح للتاجر لوحدها.
 */
@Injectable()
export class AgentSignupService {
  private readonly log = new Logger('AgentSignup');

  constructor(
    private readonly database: Database,
    private readonly crypto: CryptoService,
    private readonly sms: SmsService,
    private readonly agents: AgentsService,
    private readonly audit: AuditService,
  ) {}

  private phoneHash(phone: string) {
    return this.crypto.blindIndex(phone, 'agents.phone');
  }

  private codeHash(phoneHash: Buffer, code: string) {
    return this.crypto.sha256(`signup:${phoneHash.toString('hex')}:${code}`);
  }

  private async assertPhoneFree(phoneHash: Buffer) {
    const exists = await this.database.db.selectFrom('agents').select('id').where('phone_hash', '=', phoneHash).executeTakeFirst();
    if (exists) throw Errors.conflict('PHONE_EXISTS', 'الرقم ده متسجل عندنا بالفعل — سجّل دخول بيه');
  }

  async start(phone: string, meta: RequestMeta) {
    const ph = this.phoneHash(phone);
    await this.assertPhoneFree(ph);

    const recent = await this.database.db.selectFrom('agent_signup_challenges').select(['created_at'])
      .where('phone_hash', '=', ph).where('created_at', '>', new Date(Date.now() - 3_600_000))
      .orderBy('id', 'desc').execute();
    if (recent.length >= MAX_CODES_PER_HOUR) {
      throw new AppError(429, 'TOO_MANY_CODES', 'طلبت أكواد كتير — استنى ساعة وجرّب تاني');
    }
    if (recent[0] && Date.now() - recent[0].created_at.getTime() < RESEND_AFTER_MS) {
      throw new AppError(429, 'WAIT_BEFORE_RESEND', 'استنى دقيقة قبل ما تطلب كود تاني');
    }

    const total = await this.database.db.selectFrom('agent_signup_challenges').select((eb) => eb.fn.countAll<number>().as('n'))
      .where('created_at', '>', new Date(Date.now() - 3_600_000)).executeTakeFirstOrThrow();
    if (Number(total.n) >= MAX_CODES_GLOBAL_PER_HOUR) {
      this.log.warn('signup code cap reached');
      throw new AppError(429, 'SIGNUP_BUSY', 'التسجيل عليه ضغط دلوقتي — جرّب كمان شوية');
    }

    const code = this.crypto.numericCode(6);
    const r = await this.database.db.insertInto('agent_signup_challenges').values({
      phone_hash: ph, code_hash: this.codeHash(ph, code), expires_at: new Date(Date.now() + CODE_TTL_MS),
    }).executeTakeFirstOrThrow();
    // رقم واحد بس في الرسالة: SMSala بيوصّلها واتساب بقالب بياخد الكود لوحده
    await this.sms.send(phone, `كود تأكيد التسجيل في PayHub: ${code}\nلا تشاركه مع أي حد.`, 'OTP');
    this.log.log({ challengeId: Number(r.insertId), requestId: meta.requestId }, 'signup code sent');
    return { challengeId: Number(r.insertId), expiresInSec: CODE_TTL_MS / 1000, resendAfterSec: RESEND_AFTER_MS / 1000 };
  }

  async verify(challengeId: number, phone: string, code: string) {
    const ph = this.phoneHash(phone);
    const invalid = () => new AppError(401, 'INVALID_OTP', 'الكود غير صحيح أو انتهى');
    const result = await this.database.tx(async (trx) => {
      const ch = await trx.selectFrom('agent_signup_challenges').selectAll().where('id', '=', challengeId).forUpdate().executeTakeFirst();
      if (!ch || !this.crypto.safeEqual(ch.phone_hash, ph) || ch.verified_at || ch.consumed_at
        || ch.expires_at.getTime() < Date.now() || ch.attempts >= MAX_ATTEMPTS) return null;
      if (!this.crypto.safeEqual(this.codeHash(ph, code), ch.code_hash)) {
        await trx.updateTable('agent_signup_challenges').set((eb) => ({ attempts: eb('attempts', '+', 1) })).where('id', '=', ch.id).execute();
        return null;
      }
      const token = this.crypto.randomToken(32);
      await trx.updateTable('agent_signup_challenges')
        .set({ verified_at: new Date(), token_hash: this.crypto.sha256(token) }).where('id', '=', ch.id).execute();
      return token;
    });
    if (!result) throw invalid();
    return { signupToken: result, expiresInSec: TOKEN_TTL_MS / 1000 };
  }

  async complete(d: SignupDetails, meta: RequestMeta) {
    const ph = this.phoneHash(d.phone);
    const tokenHash = this.crypto.sha256(d.signupToken);
    const expired = () => new AppError(401, 'SIGNUP_EXPIRED', 'مهلة التسجيل خلصت — أكّد رقمك تاني');

    const ch = await this.database.db.selectFrom('agent_signup_challenges').selectAll().where('token_hash', '=', tokenHash).executeTakeFirst();
    if (!ch || !ch.verified_at || ch.consumed_at || !this.crypto.safeEqual(ch.phone_hash, ph)
      || Date.now() - ch.verified_at.getTime() > TOKEN_TTL_MS) throw expired();
    await this.assertPhoneFree(ph);
    // الصور بتتفحص قبل أي حاجة: صورة بايظة ما تعملش حساب ناقص
    const images = [
      { kind: 'NATIONAL_ID_FRONT' as const, name: 'بطاقة-وش.jpg', ...decodeUpload(d.idFront, { maxBytes: MAX_ID_IMAGE_BYTES, imagesOnly: true, label: 'صورة وش البطاقة' }) },
      { kind: 'NATIONAL_ID_BACK' as const, name: 'بطاقة-ضهر.jpg', ...decodeUpload(d.idBack, { maxBytes: MAX_ID_IMAGE_BYTES, imagesOnly: true, label: 'صورة ضهر البطاقة' }) },
    ];
    if (this.crypto.sha256(images[0].bytes).equals(this.crypto.sha256(images[1].bytes))) {
      throw Errors.badRequest('SAME_ID_IMAGE', 'صورة الوش والضهر نفس الصورة — صوّر ضهر البطاقة');
    }

    const tier = await this.database.db.selectFrom('commission_tiers').select('id')
      .orderBy((eb) => eb.case().when('code', '=', 'STANDARD').then(0).else(1).end()).orderBy('id').executeTakeFirst();
    if (!tier) throw new Error('No commission tier configured');

    const r = await this.agents.create(null, {
      shopName: d.shopName, ownerName: d.ownerName, nationalId: d.nationalId, phone: d.phone,
      governorate: d.governorate, city: d.city, address: d.address || undefined,
      tierId: tier.id, dailyLimit: DEFAULT_DAILY_LIMIT, perTxnLimit: DEFAULT_PER_TXN_LIMIT,
    }, meta, async (trx, agentId) => {
      // التوكن يتستخدم مرة واحدة بس — ولو اتنين بعتوا في نفس اللحظة واحد بس يعدي
      const u = await trx.updateTable('agent_signup_challenges').set({ consumed_at: new Date(), agent_id: agentId })
        .where('id', '=', ch.id).where('consumed_at', 'is', null).executeTakeFirst();
      if (Number(u.numUpdatedRows) !== 1) throw expired();
      // صور البطاقة بتتخزن مشفرة مع الحساب في نفس المعاملة (uploaded_by = null → التاجر نفسه)
      for (const img of images) {
        const doc = await trx.insertInto('agent_documents').values({
          agent_id: agentId, kind: img.kind, file_name: img.name.replace('.jpg', img.mime === 'image/png' ? '.png' : img.mime === 'image/webp' ? '.webp' : '.jpg'),
          mime: img.mime, size_bytes: img.bytes.length, sha256: this.crypto.sha256(img.bytes),
          content_enc: this.crypto.encryptBytes(img.bytes, DOC_FIELD), uploaded_by: null,
        }).executeTakeFirstOrThrow();
        await this.audit.log({ actorType: 'AGENT', actorId: agentId, action: 'agent.document_upload', targetType: 'agent', targetId: agentId, meta,
          data: { documentId: Number(doc.insertId), kind: img.kind, mime: img.mime, size: img.bytes.length, source: 'SIGNUP' } }, trx);
      }
    });
    return { status: 'PENDING_KYC' as const, code: r.code };
  }
}
