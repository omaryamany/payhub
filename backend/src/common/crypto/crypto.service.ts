import { Global, Injectable, Module } from '@nestjs/common';
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey,
  randomBytes, randomInt, timingSafeEqual, verify as cryptoVerify,
} from 'node:crypto';
import { env } from '../../config/env';

/**
 * تشفير البيانات الشخصية (Field-level encryption):
 *  - AES-256-GCM (تشفير + تحقق من السلامة)
 *  - الصيغة: [keyId:1][iv:12][tag:16][ciphertext]
 *  - AAD = اسم الحقل، فمينفعش حد ينقل قيمة مشفرة من عمود لعمود تاني
 *  - دعم تدوير المفاتيح: كل قيمة شايلة رقم المفتاح اللي اتشفرت بيه
 *
 * في الإنتاج يُفضل المفاتيح تيجي من KMS / Vault مش من ملف .env.
 */
@Injectable()
export class CryptoService {
  private readonly keys = new Map<number, Buffer>();
  private readonly activeKeyId: number;
  private readonly blindKey: Buffer;

  constructor() {
    const e = env();
    for (const part of e.DATA_KEYS.split(',')) {
      const [idStr, b64] = part.trim().split(':');
      const id = Number(idStr);
      const key = Buffer.from(b64 ?? '', 'base64');
      if (!Number.isInteger(id) || id < 1 || id > 255 || key.length !== 32) {
        throw new Error('DATA_KEYS: each key must be "<1-255>:<32 bytes base64>"');
      }
      this.keys.set(id, key);
    }
    if (!this.keys.has(e.DATA_KEY_ACTIVE)) throw new Error('DATA_KEY_ACTIVE not found in DATA_KEYS');
    this.activeKeyId = e.DATA_KEY_ACTIVE;
    this.blindKey = Buffer.from(e.BLIND_INDEX_KEY, 'base64');
  }

  encrypt(plaintext: string, field: string): Buffer {
    return this.encryptBytes(Buffer.from(plaintext, 'utf8'), field);
  }

  decrypt(blob: Buffer, field: string): string {
    return this.decryptBytes(blob, field).toString('utf8');
  }

  /** نفس التشفير للملفات (مستندات KYC) — من غير تحويل لنص */
  encryptBytes(data: Buffer, field: string): Buffer {
    const key = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(field, 'utf8'));
    const ct = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([Buffer.from([this.activeKeyId]), iv, cipher.getAuthTag(), ct]);
  }

  decryptBytes(blob: Buffer, field: string): Buffer {
    const keyId = blob[0]!;
    const key = this.keys.get(keyId);
    if (!key) throw new Error(`Unknown data key id ${keyId}`);
    const iv = blob.subarray(1, 13);
    const tag = blob.subarray(13, 29);
    const ct = blob.subarray(29);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(field, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  /** فهرس أعمى للبحث: نفس القيمة = نفس الهاش، من غير ما نخزن القيمة نفسها */
  blindIndex(value: string, field: string): Buffer {
    return createHmac('sha256', this.blindKey).update(`${field}\u0000${value}`).digest();
  }

  sha256(data: string | Buffer): Buffer {
    return createHash('sha256').update(data).digest();
  }

  randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  /** كود رقمي عشوائي آمن (OTP) */
  numericCode(digits = 6): string {
    let s = '';
    for (let i = 0; i < digits; i++) s += randomInt(0, 10).toString();
    return s;
  }

  safeEqual(a: Buffer, b: Buffer): boolean {
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** التحقق من توقيع Ed25519 من جهاز الوكيل */
  verifyEd25519(publicKeyB64url: string, message: Buffer, signatureB64: string): boolean {
    try {
      const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyB64url }, format: 'jwk' });
      return cryptoVerify(null, message, key, Buffer.from(signatureB64, 'base64'));
    } catch {
      return false;
    }
  }

  isValidEd25519PublicKey(publicKeyB64url: string): boolean {
    try {
      if (Buffer.from(publicKeyB64url, 'base64url').length !== 32) return false;
      createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyB64url }, format: 'jwk' });
      return true;
    } catch {
      return false;
    }
  }
}

@Global()
@Module({ providers: [CryptoService], exports: [CryptoService] })
export class CryptoModule {}

/** إخفاء جزء من القيمة للعرض: 0101234567 → 010****567 */
export function mask(value: string, keepStart = 3, keepEnd = 3): string {
  if (value.length <= keepStart + keepEnd) return '*'.repeat(value.length);
  return value.slice(0, keepStart) + '*'.repeat(value.length - keepStart - keepEnd) + value.slice(-keepEnd);
}
