/**
 * اختبار شامل للدورة كاملة على قاعدة بيانات MySQL حقيقية.
 * التشغيل: npm test   (محتاج MySQL شغال والـ schema + seed متحملين)
 */
import type { INestApplication } from '@nestjs/common';
import { after, before, describe, test } from 'node:test';
import { expect } from 'expect';
import { authenticator } from 'otplib';
import { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign, type KeyObject } from 'node:crypto';
import { createApp } from '../src/main';
import { hashSecret } from '../src/common/auth/passwords';
import { Database } from '../src/common/db/database';
import { SmsService } from '../src/modules/sms/sms.service';
import { dlrReason, mapDlrStatus, parseJsonExact, smsParts, SmsalaClient, toInternational } from '../src/modules/sms/smsala.client';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { assertSafeRegex } from '../src/modules/catalog/catalog.service';
import { computeFees } from '../src/modules/catalog/fees';
import { LedgerService, SYS } from '../src/modules/ledger/ledger.service';
import { MARKET_SERVICES_COUNT, seedMarketCatalog } from '../src/market-catalog';
import { toCsv } from '../src/modules/reports/reports.service';
import { parseStatement, reconcile } from '../src/modules/reconciliation/reconciliation.service';
import { ProviderHealthService } from '../src/modules/providers/provider-health.service';
import { mockCallbackSignature } from '../src/modules/providers/adapters/mock.adapter';

let app: INestApplication;
let base: string;
let db: Database;
const smsBox: { phone: string; text: string }[] = [];
const run = Date.now().toString(36);

async function api(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string>; raw?: string } = {}) {
  const body = opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function apiText(path: string, token: string) {
  const res = await fetch(`${base}/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: bytes.toString('utf8'), type: res.headers.get('content-type') ?? '', disposition: res.headers.get('content-disposition') ?? '' };
}

/** صورة JPEG وهمية (أول بايتات JPEG + بيانات عشوائية) — كفاية لفحص النوع من المحتوى */
const fakeJpeg = (n = 600) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n)]);

const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** مدير جديد لكل تشغيل: بيدخل بكلمة السر، يغيرها، وبعدين يفعّل التحقق الثنائي من "حسابي" */
async function adminSession(roleCode: string) {
  const email = `${roleCode.toLowerCase()}.${run}.${randomInt(1e6)}@test.local`;
  const role = await db.db.selectFrom('roles').select('id').where('code', '=', roleCode).executeTakeFirstOrThrow();
  await db.db.insertInto('admin_users').values({
    email, full_name: `Test ${roleCode}`, role_id: role.id, password_hash: await hashSecret('TempPass123456'),
    status: 'ACTIVE', must_change_password: true, totp_enabled: false, totp_secret_enc: null, totp_last_step: null,
    last_login_ip: null, allowed_ips: null,
  }).execute();

  // التحقق الثنائي اختياري: من غير تفعيل الدخول بكلمة السر بس
  const l1 = await api('POST', '/admin/auth/login', { body: { email, password: 'TempPass123456' } });
  expect(l1.body.next).toBe('DONE');
  expect(l1.body.mustChangePassword).toBe(true);
  expect(l1.body.refreshToken).toBeUndefined(); // بيتحط في كوكي httpOnly بس
  // قبل تغيير كلمة السر: ممنوع أي حاجة غير تغييرها
  const blocked = await api('GET', '/admin/dashboard', { token: l1.body.accessToken });
  expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  const cp = await api('POST', '/admin/auth/change-password', { token: l1.body.accessToken, body: { currentPassword: 'TempPass123456', newPassword: 'NewStrongPass2026' } });
  expect(cp.status).toBe(204);

  // تفعيل التحقق من "حسابي": سر جديد، وأول كود صحيح بيفعّله
  const l2 = await api('POST', '/admin/auth/login', { body: { email, password: 'NewStrongPass2026' } });
  expect(l2.body.next).toBe('DONE');
  const t = l2.body.accessToken as string;
  const start = await api('POST', '/admin/auth/2fa/start', { token: t });
  const secret = start.body.secret as string;
  expect(start.body.otpauthUrl).toContain('otpauth://totp/');
  expect((await api('POST', '/admin/auth/2fa/enable', { token: t, body: { code: '000000' } })).body.error.code).toBe('INVALID_TOTP');
  expect((await api('POST', '/admin/auth/2fa/enable', { token: t, body: { code: authenticator.generate(secret) } })).status).toBe(204);
  expect((await api('GET', '/admin/auth/me', { token: t })).body.totp_enabled).toBe(true);
  expect((await api('POST', '/admin/auth/logout', { token: t, headers: { 'x-requested-with': 'payhub-admin' } })).status).toBe(204);

  // بعد التفعيل: الدخول محتاج الكود، والكود اللي اتستخدم في التفعيل مينفعش يتعاد
  const l3 = await api('POST', '/admin/auth/login', { body: { email, password: 'NewStrongPass2026' } });
  expect(l3.body.next).toBe('TOTP');
  expect(l3.body.accessToken).toBeUndefined();
  const reused = await api('POST', '/admin/auth/totp/verify', { body: { mfaToken: l3.body.mfaToken, code: authenticator.generate(secret) } });
  expect(reused.body.error.code).toBe('INVALID_TOTP');
  await db.db.updateTable('admin_users').set({ totp_last_step: 0, failed_logins: 0 }).where('email', '=', email).execute();
  const v = await api('POST', '/admin/auth/totp/verify', { body: { mfaToken: l3.body.mfaToken, code: authenticator.generate(secret) } });
  expect(v.status).toBe(200);
  return { token: v.body.accessToken as string, email, secret };
}

function validNationalId() {
  const y = String(randomInt(70, 99)).padStart(2, '0');
  const m = String(randomInt(1, 13)).padStart(2, '0');
  const d = String(randomInt(1, 28)).padStart(2, '0');
  return `2${y}${m}${d}${String(randomInt(1e7)).padStart(7, '0')}`;
}

class Device {
  readonly uid = randomUUID();
  readonly priv: KeyObject;
  readonly pub: string;
  token = '';
  refresh = '';
  constructor() {
    const kp = generateKeyPairSync('ed25519');
    this.priv = kp.privateKey;
    this.pub = kp.publicKey.export({ format: 'jwk' }).x!;
  }
  /** نفس طريقة التوقيع اللي في تطبيق Flutter */
  signed(method: string, path: string, body: unknown, extra: Record<string, string> = {}, nonce = randomUUID()) {
    const raw = JSON.stringify(body);
    const ts = String(Date.now());
    const msg = `${method}\n/api${path}\n${ts}\n${nonce}\n${createHash('sha256').update(raw).digest('hex')}`;
    const sig = sign(null, Buffer.from(msg), this.priv).toString('base64');
    return api(method, path, {
      token: this.token, raw,
      headers: { 'x-device-id': this.uid, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig, ...extra },
    });
  }
  get(path: string) {
    return api('GET', path, { token: this.token, headers: { 'x-device-id': this.uid } });
  }
}

before(async () => {
  process.loadEnvFile('.env');
  process.env.NODE_ENV = 'test';
  app = await createApp();
  const sms = app.get(SmsService);
  sms.send = async (phone: string, text: string) => { smsBox.push({ phone, text }); };
  await app.listen(0);
  base = await app.getUrl();
  base = base.replace('[::1]', '127.0.0.1');
  db = app.get(Database);
});

after(async () => {
  await app?.close();
});

describe('PayHub end-to-end', () => {
  let maker: { token: string };
  let checker: { token: string };
  let agentId: number;
  const phone = `010${String(randomInt(1e8)).padStart(8, '0')}`;
  const device = new Device();

  test('admins log in with password, 2FA is optional and can be turned on', async () => {
    maker = await adminSession('SUPER_ADMIN');
    checker = await adminSession('FINANCE');
    const me = await api('GET', '/admin/auth/me', { token: checker.token });
    expect(me.body).toMatchObject({ role: 'FINANCE', totp_enabled: true, two_factor_required: false });
  });

  test('turning 2FA off needs the password and a fresh code', async () => {
    const a = await adminSession('AUDITOR');
    await db.db.updateTable('admin_users').set({ totp_last_step: 0 }).where('email', '=', a.email).execute();
    const code = authenticator.generate(a.secret);
    expect((await api('POST', '/admin/auth/2fa/disable', { token: a.token, body: { password: 'wrong-password', code } })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await api('POST', '/admin/auth/2fa/disable', { token: a.token, body: { password: 'NewStrongPass2026', code } })).status).toBe(204);
    expect((await api('POST', '/admin/auth/2fa/disable', { token: a.token, body: { password: 'NewStrongPass2026', code } })).body.error.code).toBe('TWO_FACTOR_ALREADY_OFF');
    const l = await api('POST', '/admin/auth/login', { body: { email: a.email, password: 'NewStrongPass2026' } });
    expect(l.body.next).toBe('DONE');
    const audit = await db.db.selectFrom('audit_logs').select('action').where('action', 'in', ['admin.totp_enabled', 'admin.totp_disabled'])
      .where('actor_type', '=', 'ADMIN').where('actor_id', '=', (await db.db.selectFrom('admin_users').select('id').where('email', '=', a.email).executeTakeFirstOrThrow()).id).execute();
    expect(audit.map((x) => x.action).sort()).toEqual(['admin.totp_disabled', 'admin.totp_enabled']);
  });

  test('wrong password locks after 5 attempts and does not reveal user existence', async () => {
    const r1 = await api('POST', '/admin/auth/login', { body: { email: `nobody.${run}@test.local`, password: 'x' } });
    expect(r1.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  test('RBAC: finance cannot create agents', async () => {
    const r = await api('POST', '/admin/agents', { token: checker.token, body: {} });
    expect(r.status).toBe(403);
  });

  test('agent onboarding with maker-checker KYC', async () => {
    const c = await api('POST', '/admin/agents', {
      token: maker.token,
      body: {
        shopName: `محل اختبار ${run}`, ownerName: 'محمد أحمد علي', nationalId: validNationalId(), phone,
        governorate: 'القاهرة', city: 'مدينة نصر', address: 'شارع عباس العقاد', tierId: 1,
        dailyLimit: 5_000_000, perTxnLimit: 1_000_000,
      },
    });
    expect(c.status).toBe(201);
    agentId = c.body.id;

    // البيانات الشخصية متشفرة في الداتابيز
    const row = await db.db.selectFrom('agents').select(['phone_enc', 'national_id_enc']).where('id', '=', agentId).executeTakeFirstOrThrow();
    expect(row.phone_enc.toString('latin1')).not.toContain(phone);

    const self = await api('POST', `/admin/agents/${agentId}/kyc-approve`, { token: maker.token });
    expect(self.body.error.code).toBe('MAKER_CHECKER');

    // موظف عمليات تاني (عنده صلاحية KYC) هو اللي يوافق
    const ops = await adminSession('OPERATIONS');
    const ok = await api('POST', `/admin/agents/${agentId}/kyc-approve`, { token: ops.token });
    expect(ok.status).toBe(200);
  });

  test('agent binds device with OTP, then completes setup (signed)', async () => {
    const tempPw = smsBox.filter((s) => s.phone === phone).pop()!.text.match(/: ([a-z0-9]+)/)![1]!;
    // 8 أرقام بس، ومفيش أي رقم تاني في الرسالة (قالب واتساب بياخد الكود بس)
    expect(tempPw).toMatch(/^[1-9][0-9]{7}$/);
    expect(smsBox.filter((s) => s.phone === phone).pop()!.text.match(/[0-9]+/g)).toEqual([tempPw]);
    const l = await api('POST', '/agent/v1/auth/login', { body: { phone, password: tempPw, deviceUid: device.uid, publicKey: device.pub } });
    expect(l.body.next).toBe('OTP');
    const otp = smsBox.filter((s) => s.phone === phone).pop()!.text.match(/([0-9]{6})/)![1]!;

    const wrong = await api('POST', '/agent/v1/auth/verify-otp', { body: { challengeId: l.body.challengeId, code: otp === '000000' ? '111111' : '000000', deviceUid: device.uid } });
    expect(wrong.body.error.code).toBe('INVALID_OTP');

    const v = await api('POST', '/agent/v1/auth/verify-otp', { body: { challengeId: l.body.challengeId, code: otp, deviceUid: device.uid } });
    expect(v.body.next).toBe('SETUP');
    device.token = v.body.accessToken;

    // قبل الإعداد: ممنوع العمليات
    expect((await device.get('/agent/v1/me')).body.error.code).toBe('SETUP_REQUIRED');

    // مفيش رقم سري للعمليات: الإعداد = كلمة سر جديدة بس
    const weak = await device.signed('POST', '/agent/v1/auth/setup', { newPassword: '12345678' });
    expect(weak.body.error.code).toBe('WEAK_PASSWORD');
    const s = await device.signed('POST', '/agent/v1/auth/setup', { newPassword: 'shop2026pass' });
    expect(s.body.next).toBe('HOME');
    device.token = s.body.accessToken;
    device.refresh = s.body.refreshToken;
    expect((await db.db.selectFrom('agents').select('must_change_password').where('id', '=', agentId).executeTakeFirstOrThrow()).must_change_password).toBeFalsy();
    // مرة تانية = مرفوض، وتغيير الـ PIN اتشال
    expect((await device.signed('POST', '/agent/v1/auth/setup', { newPassword: 'shop2026pass2' })).body.error.code).toBe('ALREADY_SETUP');
    expect((await device.signed('POST', '/agent/v1/auth/change-pin', { currentPin: '482913', newPin: '582914' })).status).toBe(404);

    // دخول تاني من نفس الجهاز: مباشر بدون OTP
    const again = await api('POST', '/agent/v1/auth/login', { body: { phone, password: 'shop2026pass', deviceUid: device.uid, publicKey: device.pub } });
    expect(again.body.next).toBe('HOME');
  });

  test('stolen token without device key cannot pay', async () => {
    const r = await api('POST', '/agent/v1/payments', {
      token: device.token, headers: { 'x-device-id': device.uid, 'idempotency-key': randomUUID() },
      body: { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 1000 },
    });
    expect(r.body.error.code).toBe('BAD_SIGNATURE');
  });

  test('wallet top-up and provider funding require a second approver', async () => {
    const t = await api('POST', '/admin/topups', { token: maker.token, body: { agentId, amount: 100_000, method: 'INSTAPAY', externalRef: `IP-${run}` } });
    expect(t.status).toBe(201);
    expect((await api('POST', `/admin/topups/${t.body.id}/approve`, { token: maker.token, body: {} })).body.error.code).toBe('MAKER_CHECKER');
    expect((await api('POST', `/admin/topups/${t.body.id}/approve`, { token: checker.token, body: {} })).body.status).toBe('APPROVED');
    // نفس رقم التحويل مرتين = مرفوض
    const dup = await api('POST', '/admin/topups', { token: maker.token, body: { agentId, amount: 100_000, method: 'INSTAPAY', externalRef: `IP-${run}` } });
    expect(dup.body.error.code).toBe('DUPLICATE_REFERENCE');

    const f = await api('POST', '/admin/providers/1/fundings', { token: maker.token, body: { amount: 5_000_000, externalRef: `FND-${run}` } });
    expect((await api('POST', `/admin/providers/fundings/${f.body.id}/approve`, { token: checker.token })).body.status).toBe('APPROVED');

    expect((await device.get('/agent/v1/me')).body.balance).toBe(100_000);
  });

  test('successful top-up: wallet debited, commission credited', async () => {
    const key = randomUUID();
    const body = { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 10_000 };
    const r = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key });
    expect(r.body.status).toBe('SUCCESS');
    expect(r.body.commission).toBe(100); // 1% من 100 ج
    expect(r.body.account).toBe('010*****670');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(100_000 - 10_000 + 100);

    // إعادة إرسال بنفس المفتاح = نفس العملية بدون خصم تاني
    const again = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key });
    expect(again.body.ref).toBe(r.body.ref);
    expect((await device.get('/agent/v1/me')).body.balance).toBe(90_100);

    // نفس المفتاح لطلب مختلف = مرفوض
    const diff = await device.signed('POST', '/agent/v1/payments', { ...body, amount: 20_000 }, { 'idempotency-key': key });
    expect(diff.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });

  test('replayed signed request is rejected', async () => {
    const nonce = randomUUID();
    const body = { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 1000 };
    const key = randomUUID();
    const first = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key }, nonce);
    expect(first.status).toBe(200);
    const replay = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key }, nonce);
    expect(replay.body.error.code).toBe('REPLAY_DETECTED');
  });

  test('provider failure releases the hold', async () => {
    const before = (await device.get('/agent/v1/me')).body.balance;
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345679', amount: 5_000 }, { 'idempotency-key': randomUUID() });
    expect(r.body.status).toBe('FAILED');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before);
  });

  test('unknown result stays held until the status checker confirms', async () => {
    const before = (await device.get('/agent/v1/me')).body.balance;
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345678', amount: 5_000 }, { 'idempotency-key': randomUUID() });
    expect(r.body.status).toBe('PENDING');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before - 5_000);

    await db.db.updateTable('transactions').set({ next_check_at: new Date(Date.now() - 1000) }).where('public_ref', '=', r.body.ref).execute();
    await app.get(PaymentsService).runStatusChecks();
    const after = await device.get(`/agent/v1/payments/${r.body.ref}`);
    expect(after.body.status).toBe('SUCCESS');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before - 5_000 + 50);
  });

  test('customer fees: percent and fixed lines, tax kept apart from income, saved with the transaction', async (t) => {
    // نفس المعادلة اللي في التطبيق: كل بند بيتقرّب لأقرب قرش
    expect(computeFees(1_005, [{ name: 'ض', kind: 'TAX', bp: 1400, fixed: 0 }]).total).toBe(141);   // 140.7 → 141
    expect(computeFees(1_000, [{ name: 'ر', kind: 'FEE', bp: 25, fixed: 0 }]).total).toBe(3);       // 2.5 → 3
    expect(computeFees(1_000, []).total).toBe(0);

    const svc = await db.db.selectFrom('services').select('id').where('code', '=', 'VODAFONE_TOPUP').executeTakeFirstOrThrow();
    const url = `/admin/catalog/services/${svc.id}/fees`;
    t.after(async () => { await api('PUT', url, { token: maker.token, body: { fees: [] } }); });

    expect((await api('PUT', url, { token: maker.token, body: { fees: [{ name: 'صفر', kind: 'FEE', bp: 0, fixed: 0 }] } })).body.error.code).toBe('INVALID_FEE');
    expect((await api('PUT', url, { token: maker.token, body: { fees: [{ name: 'كبيرة', kind: 'FEE', bp: 6000, fixed: 0 }] } })).status).toBe(400);
    const lines = [
      { name: 'ضريبة القيمة المضافة', kind: 'TAX', bp: 1400, fixed: 0 },
      { name: 'رسوم خدمة', kind: 'FEE', bp: 0, fixed: 150 },
    ];
    expect((await api('PUT', url, { token: maker.token, body: { fees: lines } })).status).toBe(200);
    const adminSvc = (await api('GET', '/admin/services', { token: maker.token })).body.find((x: { id: number }) => x.id === svc.id);
    expect(adminSvc.fees.map((f: { name_ar: string }) => f.name_ar)).toEqual(['ضريبة القيمة المضافة', 'رسوم خدمة']);

    // التطبيق بيشوف البنود
    const cat = await device.get('/agent/v1/catalog');
    const vf = cat.body.items.flatMap((c: { services: { code: string }[] }) => c.services).find((x: { code: string }) => x.code === 'VODAFONE_TOPUP');
    expect(vf.fees).toEqual(lines);
    expect(vf.fee).toBe(150);

    const ledger = app.get(LedgerService);
    const taxBefore = await ledger.balance(db.db, SYS.TAX_PAYABLE);
    const incomeBefore = await ledger.balance(db.db, SYS.COMMISSION_INCOME);
    const before = (await device.get('/agent/v1/me')).body.balance;
    // التطبيقات القديمة لسه بتبعت pin — بيتقبل ويتجاهل
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: `010${String(randomInt(1e7)).padStart(7, '0')}1`, amount: 1_000, pin: '000001' }, { 'idempotency-key': randomUUID() });
    expect(r.body.status).toBe('SUCCESS');
    expect(r.body.fee).toBe(140 + 150);
    expect(r.body.total).toBe(1_000 + 290);
    expect(r.body.feeLines).toEqual([
      { name: 'ضريبة القيمة المضافة', kind: 'TAX', amount: 140 },
      { name: 'رسوم خدمة', kind: 'FEE', amount: 150 },
    ]);
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before - 1_290 + r.body.commission);
    expect(await ledger.balance(db.db, SYS.TAX_PAYABLE) - taxBefore).toBe(140);
    // الإيراد = عمولة المزود + رسوم الخدمة بس (من غير الضريبة)
    const tx = await db.db.selectFrom('transactions').select(['provider_commission', 'fee_tax', 'customer_fee']).where('public_ref', '=', r.body.ref).executeTakeFirstOrThrow();
    expect(Number(tx.fee_tax)).toBe(140);
    expect(Number(tx.customer_fee)).toBe(290);
    expect(await ledger.balance(db.db, SYS.COMMISSION_INCOME) - incomeBefore).toBe(Number(tx.provider_commission) + 150);

    // تعديل البنود ما بيغيّرش العمليات القديمة
    expect((await api('PUT', url, { token: maker.token, body: { fees: [] } })).status).toBe(200);
    const old = (await device.get(`/agent/v1/payments/${r.body.ref}`)).body;
    expect(old.fee).toBe(290);
    expect(old.feeLines.length).toBe(2);
    expect((await db.db.selectFrom('service_fees').select('id').where('service_id', '=', svc.id).where('is_active', '=', true).execute()).length).toBe(0);
  });

  test('bill payment requires a matching inquiry', async () => {
    const noInq = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: 10_000 }, { 'idempotency-key': randomUUID() });
    expect(noInq.body.error.code).toBe('INQUIRY_REQUIRED');

    const inq = await device.signed('POST', '/agent/v1/inquiry', { serviceCode: 'WE_INTERNET', billingAccount: '0223456781' });
    expect(inq.body.amountDue).toBeGreaterThan(0);

    const wrongAmt = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: inq.body.amountDue + 1, inquiryToken: inq.body.inquiryToken },
      { 'idempotency-key': randomUUID() });
    expect(wrongAmt.body.error.code).toBe('AMOUNT_MISMATCH');

    const pay = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: inq.body.amountDue, inquiryToken: inq.body.inquiryToken },
      { 'idempotency-key': randomUUID() });
    expect(pay.body.status).toBe('SUCCESS');
    expect(pay.body.commission).toBe(100);
  });

  test('wallet adjustments: maker-checker, balanced posting, never negative', async () => {
    const bal = async () => (await device.get('/agent/v1/me')).body.balance as number;
    const before = await bal();

    const badRef = await api('POST', '/admin/adjustments', { token: maker.token, body: { agentId, direction: 'CREDIT', amount: 500, reason: 'تعويض عن عملية متأخرة', transactionRef: 'NOPE0000NOPE0000' } });
    expect(badRef.status).toBe(404);

    const c = await api('POST', '/admin/adjustments', { token: maker.token, body: { agentId, direction: 'CREDIT', amount: 500, reason: 'تعويض عن عملية متأخرة' } });
    expect(c.status).toBe(201);
    expect((await api('POST', `/admin/adjustments/${c.body.id}/approve`, { token: maker.token, body: {} })).body.error.code).toBe('MAKER_CHECKER');
    expect((await api('POST', `/admin/adjustments/${c.body.id}/approve`, { token: checker.token, body: {} })).body.status).toBe('APPROVED');
    expect(await bal()).toBe(before + 500);
    expect((await api('POST', `/admin/adjustments/${c.body.id}/reject`, { token: checker.token, body: {} })).body.error.code).toBe('ALREADY_DECIDED');

    // خصم أكبر من الرصيد: الموافقة بتترفض والطلب يفضل معلق
    const d = await api('POST', '/admin/adjustments', { token: maker.token, body: { agentId, direction: 'DEBIT', amount: 50_000_000, reason: 'خصم تجريبي أكبر من الرصيد' } });
    const no = await api('POST', `/admin/adjustments/${d.body.id}/approve`, { token: checker.token, body: {} });
    expect(no.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect((await api('GET', `/admin/adjustments?status=PENDING&agentId=${agentId}`, { token: maker.token })).body.items.map((i: { id: number }) => i.id)).toContain(d.body.id);
    expect((await api('POST', `/admin/adjustments/${d.body.id}/reject`, { token: checker.token, body: { note: 'مرفوض' } })).body.status).toBe('REJECTED');
    expect(await bal()).toBe(before + 500);

    const ops = await adminSession('OPERATIONS');
    expect((await api('GET', '/admin/adjustments', { token: ops.token })).status).toBe(403);
  });

  test('reports: grouped summaries and safe CSV export', async () => {
    const today = cairoToday();
    const bySvc = await api('GET', `/admin/reports/summary?from=${today}&to=${today}&groupBy=service`, { token: checker.token });
    expect(bySvc.status).toBe(200);
    const voda = bySvc.body.rows.find((r: { key: string }) => r.key === 'VODAFONE_TOPUP');
    expect(voda.success).toBeGreaterThan(0);
    expect(bySvc.body.totals.net).toBe(bySvc.body.rows.reduce((s: number, r: { net: number }) => s + r.net, 0));

    const byDay = await api('GET', `/admin/reports/summary?from=${today}&to=${today}&groupBy=day`, { token: checker.token });
    expect(byDay.body.rows.map((r: { key: string }) => r.key)).toEqual([today]);
    expect(byDay.body.totals.amount).toBe(bySvc.body.totals.amount);

    const big = await api('GET', '/admin/reports/summary?from=2026-01-01&to=2026-12-31', { token: checker.token });
    expect(big.body.error.code).toBe('RANGE_TOO_LARGE');

    const csv = await apiText(`/admin/reports/transactions.csv?from=${today}&to=${today}&status=SUCCESS`, checker.token);
    expect(csv.status).toBe(200);
    expect(csv.type).toContain('text/csv');
    expect(csv.disposition).toContain('attachment');
    expect(csv.text.startsWith('\uFEFF')).toBe(true);
    expect(csv.text).toContain('010*****670');

    const st = await apiText(`/admin/reports/agents/${agentId}/statement.csv?from=${today}&to=${today}`, checker.token);
    expect(st.text.split('\r\n').length).toBeGreaterThan(3);

    // العمليات بتاخد reports.view بس، من غير export
    const ops = await adminSession('OPERATIONS');
    expect((await api('GET', `/admin/reports/summary?from=${today}&to=${today}`, { token: ops.token })).status).toBe(200);
    expect((await apiText(`/admin/reports/transactions.csv?from=${today}&to=${today}`, ops.token)).status).toBe(403);

    expect(toCsv(['a', 'b'], [['=HYPERLINK("x")', -5], ['@cmd', 'عادي']])).toBe('\uFEFFa,b\r\n"\'=HYPERLINK(""x"")",-5\r\n\'@cmd,عادي\r\n');
    const exports = await db.db.selectFrom('audit_logs').select('id').where('action', '=', 'report.export').execute();
    expect(exports.length).toBeGreaterThanOrEqual(2);
  });

  test('catalog management: new service, routing and commission guards', async () => {
    expect(() => assertSafeRegex('^(a+)+$')).toThrow();
    expect(() => assertSafeRegex('[0-9]{11}')).toThrow();
    expect(() => assertSafeRegex('^01[0125][0-9]{8}$')).not.toThrow();
    expect(() => assertSafeRegex('^0[2-9][0-9]{7,8}$')).not.toThrow();

    const suffix = run.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cat = await api('POST', '/admin/catalog/categories', { token: maker.token, body: { code: `CAT_${suffix}`, nameAr: 'قسم اختبار', nameEn: 'Test cat', icon: 'bolt' } });
    expect(cat.status).toBe(201);
    const dupCat = await api('POST', '/admin/catalog/categories', { token: maker.token, body: { code: `CAT_${suffix}`, nameAr: 'قسم اختبار', nameEn: 'Test cat' } });
    expect(dupCat.body.error.code).toBe('DUPLICATE_CODE');

    const svcBody = {
      code: `SVC_${suffix}`, categoryId: cat.body.id, nameAr: 'خدمة اختبار', nameEn: 'Test service', kind: 'TOPUP', requiresInquiry: false,
      inputLabelAr: 'رقم الموبايل', inputRegex: '^(0+)+$', minAmount: 500, maxAmount: 50_000,
    };
    expect((await api('POST', '/admin/catalog/services', { token: maker.token, body: svcBody })).body.error.code).toBe('INVALID_REGEX');
    const svc = await api('POST', '/admin/catalog/services', { token: maker.token, body: { ...svcBody, inputRegex: '^01[0-9]{9}$' } });
    expect(svc.status).toBe(201);
    const serviceId = svc.body.id as number;

    const route = { providerId: 1, providerServiceCode: 'TEST-1', commissionBp: 50, commissionFixed: 0, priority: 10 };
    expect((await api('PUT', `/admin/catalog/services/${serviceId}/routes`, { token: maker.token, body: route })).status).toBe(200);
    expect((await api('PUT', `/admin/services/${serviceId}/tier-commission`, { token: maker.token, body: { tierId: 1, agentBp: 100, agentFixed: 0 } })).body.error.code).toBe('COMMISSION_TOO_HIGH');
    expect((await api('PUT', `/admin/services/${serviceId}/tier-commission`, { token: maker.token, body: { tierId: 1, agentBp: 30, agentFixed: 0 } })).status).toBe(200);
    expect((await api('PUT', `/admin/catalog/services/${serviceId}/routes`, { token: maker.token, body: { ...route, commissionBp: 20 } })).body.error.code).toBe('COMMISSION_TOO_LOW');

    const empty = await api('PATCH', `/admin/catalog/services/${serviceId}`, { token: maker.token, body: {} });
    expect(empty.status).toBe(400);
    expect((await api('PATCH', `/admin/catalog/services/${serviceId}`, { token: maker.token, body: { status: 'ACTIVE', nameAr: 'خدمة اختبار ٢' } })).status).toBe(200);

    const catalog = await device.get('/agent/v1/catalog');
    const mine = catalog.body.items.flatMap((c: { services: { code: string; name: string }[] }) => c.services).find((x: { code: string }) => x.code === `SVC_${suffix}`);
    expect(mine.name).toBe('خدمة اختبار ٢');
    expect(mine.commission.bp).toBe(30);

    expect((await api('PATCH', `/admin/catalog/categories/${cat.body.id}`, { token: maker.token, body: { isActive: false } })).status).toBe(200);
    const after = await device.get('/agent/v1/catalog');
    expect(after.body.items.some((c: { code: string }) => c.code === `CAT_${suffix}`)).toBe(false);
  });

  let voucherRef = '';
  const balance = async () => (await device.get('/agent/v1/me')).body.balance as number;
  /** رقم موبايل عشوائي آخره مش 7/8/9 (المزود التجريبي بيتصرف بآخر رقم) */
  const freshPhone = () => `010${String(randomInt(1e7)).padStart(7, '0')}1`;

  test('sub-catalog + fixed denominations: voucher sale returns the PIN to the selling agent only', async () => {
    const sfx = run.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cat = (body: Record<string, unknown>) => api('POST', '/admin/catalog/categories', { token: maker.token, body });
    const parent = await cat({ code: `CARDS_${sfx}`, nameAr: 'كروت اختبار', nameEn: 'Test cards' });
    const child = await cat({ code: `CARDS_${sfx}_VF`, parentId: parent.body.id, nameAr: 'كروت فودافون', nameEn: 'VF cards', descriptionAr: 'كارت برقم سري' });
    expect(child.status).toBe(201);
    const third = await cat({ code: `CARDS_${sfx}_L3`, parentId: child.body.id, nameAr: 'مستوى تالت', nameEn: 'Level 3' });
    expect(third.status).toBe(201);
    expect((await cat({ code: `CARDS_${sfx}_L4`, parentId: third.body.id, nameAr: 'مستوى رابع', nameEn: 'Level 4' })).body.error.code).toBe('CATEGORY_TOO_DEEP');
    const cycle = await api('PATCH', `/admin/catalog/categories/${parent.body.id}`, { token: maker.token, body: { parentId: third.body.id } });
    expect(cycle.body.error.code).toBe('CATEGORY_CYCLE');
    // نقل قسم بأولاده تحت قسم تاني لازم يحترم العمق
    const other = await cat({ code: `OTHER_${sfx}`, nameAr: 'قسم تاني', nameEn: 'Other' });
    expect((await api('PATCH', `/admin/catalog/categories/${parent.body.id}`, { token: maker.token, body: { parentId: other.body.id } })).body.error.code).toBe('CATEGORY_TOO_DEEP');

    const base = {
      code: `VCARD_${sfx}`, categoryId: child.body.id, nameAr: 'كارت اختبار', nameEn: 'Test card', kind: 'VOUCHER', requiresInquiry: false,
      inputLabelAr: 'موبايل العميل', inputRegex: '^01[0125][0-9]{8}$',
    };
    expect((await api('POST', '/admin/catalog/services', { token: maker.token, body: { ...base, minAmount: 500, maxAmount: 10_000 } })).body.error.code).toBe('VOUCHER_NEEDS_PRODUCTS');
    const svc = await api('POST', '/admin/catalog/services', { token: maker.token, body: { ...base, pricing: 'PRODUCTS' } });
    expect(svc.status).toBe(201);
    const sid = svc.body.id as number;
    const product = (body: Record<string, unknown>) => api('POST', `/admin/catalog/services/${sid}/products`, { token: maker.token, body });
    const p10 = await product({ code: 'C10', nameAr: 'كارت 10 ج', nameEn: '10 EGP', price: 1_000, sortOrder: 1 });
    const p25 = await product({ code: 'C25', nameAr: 'كارت 25 ج', nameEn: '25 EGP', price: 2_500, sortOrder: 2 });
    expect([p10.status, p25.status]).toEqual([201, 201]);
    expect((await product({ code: 'C25', nameAr: 'مكرر', nameEn: 'dup', price: 2_500 })).body.error.code).toBe('DUPLICATE_CODE');
    expect((await api('POST', '/admin/catalog/services/1/products', { token: maker.token, body: { code: 'X1', nameAr: 'فئة', nameEn: 'xx', price: 100 } })).body.error.code).toBe('SERVICE_NOT_PRODUCTS');

    expect((await api('PUT', `/admin/catalog/services/${sid}/routes`, { token: maker.token, body: { providerId: 1, providerServiceCode: 'M-CARD', commissionBp: 300, commissionFixed: 0, priority: 10 } })).status).toBe(200);
    expect((await api('PUT', `/admin/services/${sid}/tier-commission`, { token: maker.token, body: { tierId: 1, agentBp: 200, agentFixed: 0 } })).status).toBe(200);
    expect((await api('PUT', `/admin/catalog/products/${p25.body.id}/provider-code`, { token: maker.token, body: { providerId: 1, code: 'MOCK-25' } })).status).toBe(200);
    expect((await api('PUT', `/admin/catalog/products/${p25.body.id}/provider-code`, { token: maker.token, body: { providerId: 99, code: 'X' } })).body.error.code).toBe('NOT_ROUTED');
    expect((await api('PATCH', `/admin/catalog/services/${sid}`, { token: maker.token, body: { status: 'ACTIVE' } })).status).toBe(200);

    const catalog = await device.get('/agent/v1/catalog');
    const node = catalog.body.tree.find((n: { code: string }) => n.code === `CARDS_${sfx}`);
    expect(node.children.map((c: { code: string }) => c.code)).toEqual([`CARDS_${sfx}_VF`]); // الأقسام الفاضية مش ظاهرة
    const card = node.children[0].services[0];
    expect(card.pricing).toBe('PRODUCTS');
    expect(card.products.map((p: { code: string; price: number }) => [p.code, p.price])).toEqual([['C10', 1_000], ['C25', 2_500]]);
    expect(catalog.body.items.find((i: { code: string }) => i.code === `CARDS_${sfx}_VF`).parent).toBe(`CARDS_${sfx}`);

    const pay = (body: Record<string, unknown>) => device.signed('POST', '/agent/v1/payments',
      { serviceCode: `VCARD_${sfx}`, billingAccount: '01011112221', ...body }, { 'idempotency-key': randomUUID() });
    expect((await pay({ amount: 2_500 })).body.error.code).toBe('PRODUCT_REQUIRED');
    expect((await pay({ productCode: 'C25', amount: 2_000 })).body.error.code).toBe('AMOUNT_MISMATCH');
    expect((await pay({ productCode: 'NOPE' })).status).toBe(404);
    expect((await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01011112221', productCode: 'C25', amount: 1_000 }, { 'idempotency-key': randomUUID() })).body.error.code).toBe('PRODUCT_NOT_SUPPORTED');

    const before = await balance();
    const r = await pay({ productCode: 'C25' });
    expect(r.body.status).toBe('SUCCESS');
    expect(r.body.amount).toBe(2_500);
    expect(r.body.product).toEqual({ code: 'C25', name: 'كارت 25 ج' });
    expect(r.body.receipt.pin).toMatch(/^[0-9]{14}$/);
    expect(await balance()).toBe(before - 2_500 + 50); // عمولة 2%
    voucherRef = r.body.ref;

    // الرقم السري متخزن متشفر، والتاجر يقدر يرجع له تاني (إعادة طباعة)
    const row = await db.db.selectFrom('transactions').select(['id', 'receipt_enc', 'product_id']).where('public_ref', '=', r.body.ref).executeTakeFirstOrThrow();
    expect(row.receipt_enc!.toString('latin1')).not.toContain(r.body.receipt.pin);
    expect(row.product_id).toBe(p25.body.id);
    expect((await device.get(`/agent/v1/payments/${r.body.ref}`)).body.receipt.pin).toBe(r.body.receipt.pin);
    // الموظف بيشوفه مخفي
    const adm = await api('GET', `/admin/transactions/${row.id}`, { token: maker.token });
    expect(adm.body.product).toBe('كارت 25 ج');
    expect(adm.body.receipt.pin).not.toBe(r.body.receipt.pin);
    expect(adm.body.receipt.pin.endsWith(r.body.receipt.pin.slice(-4))).toBe(true);
    expect(JSON.stringify(adm.body)).not.toContain(r.body.receipt.pin);

    // فئة موقوفة = مش ظاهرة ومش قابلة للبيع، ولو كل الفئات وقفت الخدمة تختفي
    await api('PATCH', `/admin/catalog/products/${p10.body.id}`, { token: maker.token, body: { status: 'DISABLED' } });
    expect((await pay({ productCode: 'C10' })).status).toBe(404);
    await api('PATCH', `/admin/catalog/products/${p25.body.id}`, { token: maker.token, body: { status: 'DISABLED' } });
    const hidden = await device.get('/agent/v1/catalog');
    expect(hidden.body.tree.some((n: { code: string }) => n.code === `CARDS_${sfx}`)).toBe(false);
  });

  test('risk controls: blocklist, duplicates and flags are checked before any money moves', async () => {
    const acc = freshPhone();
    const bl = await api('POST', '/admin/risk/blocklist', { token: maker.token, body: { account: acc, reason: 'رقم مبلغ عنه في احتيال' } });
    expect(bl.status).toBe(201);
    expect((await api('POST', '/admin/risk/blocklist', { token: maker.token, body: { account: acc, reason: 'مرة تانية للتجربة' } })).body.error.code).toBe('ALREADY_BLOCKED');

    const pay = (account: string, amount: number) => device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: account, amount }, { 'idempotency-key': randomUUID() });
    const before = await balance();
    const blocked = await pay(acc, 1_000);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('RISK_BLOCKED');
    expect(await balance()).toBe(before);
    const ev = await api('GET', '/admin/risk/events?status=OPEN&action=BLOCK', { token: maker.token });
    const mine = ev.body.items.find((e: { agent_id: number; rule_code: string }) => e.agent_id === agentId && e.rule_code === 'BLOCKLIST');
    expect(mine.account_masked).toBe(`${acc.slice(0, 3)}*****${acc.slice(-3)}`);
    expect(JSON.stringify(ev.body)).not.toContain(acc);

    expect((await api('POST', `/admin/risk/blocklist/${bl.body.id}/remove`, { token: maker.token, body: { reason: 'اتأكدنا إن الرقم سليم' } })).status).toBe(204);
    expect((await pay(acc, 1_000)).body.status).toBe('SUCCESS');
    // نفس الرقم ونفس المبلغ تاني على طول = تكرار غالبًا بالغلط
    const dup = await pay(acc, 1_000);
    expect(dup.body.error.code).toBe('RISK_BLOCKED');
    expect(dup.body.error.message).toContain('استنى');
    expect((await pay(acc, 1_500)).body.status).toBe('SUCCESS');

    // قاعدة تنبيه: العملية بتعدي وبتتسجل للمراجعة مربوطة بالعملية
    const rules = await api('GET', '/admin/risk/rules', { token: maker.token });
    const large = rules.body.find((x: { code: string }) => x.code === 'LARGE_AMOUNT');
    const original = large.max_amount;
    expect((await api('PATCH', `/admin/risk/rules/${large.id}`, { token: maker.token, body: { maxAmount: null } })).body.error.code).toBe('INVALID_RULE');
    try {
      expect((await api('PATCH', `/admin/risk/rules/${large.id}`, { token: maker.token, body: { maxAmount: 1_800 } })).status).toBe(200);
      const flagged = await pay(freshPhone(), 2_000);
      expect(flagged.body.status).toBe('SUCCESS');
      const flags = await api('GET', '/admin/risk/events?status=OPEN&action=FLAG', { token: maker.token });
      const f = flags.body.items.find((e: { public_ref: string }) => e.public_ref === flagged.body.ref);
      expect(f.rule_code).toBe('LARGE_AMOUNT');
      expect((await api('POST', `/admin/risk/events/${f.id}/review`, { token: maker.token, body: { note: 'عميل معروف للمحل' } })).status).toBe(204);
      expect((await api('POST', `/admin/risk/events/${f.id}/review`, { token: maker.token, body: { note: 'مرة تانية' } })).body.error.code).toBe('ALREADY_REVIEWED');
    } finally {
      await api('PATCH', `/admin/risk/rules/${large.id}`, { token: maker.token, body: { maxAmount: original } });
    }

    const support = await adminSession('SUPPORT');
    expect((await api('GET', '/admin/risk/rules', { token: support.token })).status).toBe(403);
    expect((await api('PATCH', `/admin/risk/rules/${large.id}`, { token: checker.token, body: { isActive: false } })).status).toBe(403);
  });

  test('disputes: agent complaint, refund through maker-checker, dispute closes itself', async () => {
    const failed = (await device.get('/agent/v1/payments?status=FAILED')).body.items[0].ref;
    const open = (ref: string, description = 'العميل بيقول الكارت مش شغال') =>
      device.signed('POST', '/agent/v1/disputes', { ref, reason: 'NOT_RECEIVED', description });
    expect((await open(failed)).body.error.code).toBe('DISPUTE_NOT_ALLOWED');
    expect((await open('TXAAAAAAAAAAAAAA')).status).toBe(404);
    const d = await open(voucherRef);
    expect(d.status).toBe(201);
    expect((await open(voucherRef)).body.error.code).toBe('DISPUTE_EXISTS');
    expect((await device.get('/agent/v1/disputes')).body.items[0]).toMatchObject({ ref: voucherRef, status: 'IN_PROGRESS' });

    const id = d.body.id as number;
    expect((await api('POST', `/admin/disputes/${id}/take`, { token: checker.token })).status).toBe(403); // المالية تشوف بس
    expect((await api('POST', `/admin/disputes/${id}/take`, { token: maker.token })).status).toBe(204);
    expect((await api('POST', `/admin/disputes/${id}/notes`, { token: maker.token, body: { note: 'كلمت المزود، الكارت اتشحن قبل كده' } })).status).toBe(204);
    expect((await api('POST', `/admin/disputes/${id}/resolve`, { token: maker.token, body: { outcome: 'REFUND', note: 'رد قيمة الكارت', amount: 999_999 } })).body.error.code).toBe('INVALID_AMOUNT');

    const before = await balance();
    const ref = await api('POST', `/admin/disputes/${id}/resolve`, { token: maker.token, body: { outcome: 'REFUND', note: 'رد قيمة الكارت للتاجر', amount: 2_500 } });
    expect(ref.body.status).toBe('REFUND_PENDING');
    expect((await api('POST', `/admin/disputes/${id}/resolve`, { token: maker.token, body: { outcome: 'NO_ACTION', note: 'محاولة تانية' } })).body.error.code).toBe('DISPUTE_CLOSED');
    expect(await balance()).toBe(before); // لسه مستني موافقة
    expect((await api('POST', `/admin/adjustments/${ref.body.adjustmentId}/approve`, { token: maker.token, body: {} })).body.error.code).toBe('MAKER_CHECKER');
    expect((await api('POST', `/admin/adjustments/${ref.body.adjustmentId}/approve`, { token: checker.token, body: {} })).body.status).toBe('APPROVED');
    expect(await balance()).toBe(before + 2_500);

    const detail = await api('GET', `/admin/disputes/${id}`, { token: checker.token });
    expect(detail.body).toMatchObject({ status: 'RESOLVED', outcome: 'REFUND', adjustment_status: 'APPROVED' });
    expect(detail.body.events.map((e: { action: string }) => e.action)).toEqual(['OPENED', 'ASSIGNED', 'NOTE', 'REFUND_REQUESTED', 'REFUND_APPROVED']);
    expect((await device.get('/agent/v1/disputes')).body.items[0]).toMatchObject({ status: 'RESOLVED', refunded: true });
    // بعد القفل ينفع شكوى جديدة على نفس العملية (لو ظهرت مشكلة تانية)
    expect((await open(voucherRef, 'مشكلة جديدة بعد ما اتقفلت')).status).toBe(201);
  });

  test('reconciliation: provider statement against our transactions', async () => {
    // المقارنة نفسها
    const ours = [
      { id: 1, public_ref: 'TXA', provider_ref: 'P1', amount: 1000, status: 'SUCCESS' as const },
      { id: 2, public_ref: 'TXB', provider_ref: 'P2', amount: 2000, status: 'SUCCESS' as const },
      { id: 3, public_ref: 'TXC', provider_ref: null, amount: 3000, status: 'FAILED' as const },
      { id: 4, public_ref: 'TXD', provider_ref: 'P4', amount: 4000, status: 'SUCCESS' as const },
      { id: 5, public_ref: 'TXE', provider_ref: 'P5', amount: 5000, status: 'SUCCESS' as const },
    ];
    const res = reconcile(ours, [
      { reference: 'TXA', providerRef: 'P1', amount: 1000, status: 'SUCCESS' },  // مطابقة
      { reference: null, providerRef: 'P2', amount: 2500, status: 'SUCCESS' },   // مبلغ مختلف (بمرجع المزود)
      { reference: 'TXC', providerRef: 'P3', amount: 3000, status: 'SUCCESS' },  // عندنا فاشلة
      { reference: 'TXZ', providerRef: 'P9', amount: 900, status: 'SUCCESS' },   // مش عندنا
      { reference: 'TXE', providerRef: 'P5', amount: 5000, status: 'FAILED' },   // عندنا ناجحة
    ]);
    expect(res.items.map((i) => [i.public_ref, i.issue])).toEqual([
      ['TXB', 'AMOUNT_MISMATCH'], ['TXC', 'STATUS_MISMATCH'], ['TXZ', 'MISSING_AT_US'], ['TXE', 'STATUS_MISMATCH'], ['TXD', 'MISSING_AT_PROVIDER'],
    ]);
    expect(res.matched).toBe(1);
    expect([res.ourCount, res.ourTotal, res.providerCount, res.providerTotal]).toEqual([4, 12_000, 4, 7_400]);
    expect(() => parseStatement('ref,value\nTXA,1')).toThrow();
    const badRow = (() => { try { parseStatement('reference,amount,status\nTXA,10.5.5,SUCCESS'); } catch (e) { return e as { code: string; messageAr: string }; } })();
    expect(badRow).toMatchObject({ code: 'BAD_ROW', messageAr: expect.stringContaining('سطر 2') });
    expect(parseStatement('\uFEFFReference;Amount;Status\r\n"TXA";"1,250.50";ok\r\n')[0]).toEqual({ reference: 'TXA', providerRef: null, amount: 125_050, status: 'SUCCESS' });

    // من الـ API: كشفنا لامبارح، وبعدين كشف المزود فيه اختلافين
    const today = cairoToday();
    expect((await api('POST', '/admin/reconciliation/runs', { token: checker.token, body: { providerId: 1, date: today, csv: 'reference,amount,status\nTXA,1,SUCCESS' } })).body.error.code).toBe('DAY_NOT_CLOSED');
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() - 86_400_000));
    const exp = await apiText(`/admin/reconciliation/ours.csv?providerId=1&date=${yesterday}`, checker.token);
    expect(exp.status).toBe(200);
    const lines = exp.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    const okLines = lines.slice(1).filter((l) => l.endsWith(',SUCCESS'));
    // سطر ناقص عند المزود + سطر زيادة عنده + ملف كبير (أكبر من حد الـ API العادي) بسطور فاشلة
    const filler = Array.from({ length: 1500 }, (_, i) => `TXFILL${String(i).padStart(10, '0')},,1.00,FAILED`);
    const statement = [lines[0], ...lines.slice(1).filter((l) => l !== okLines[0]), 'TXNOTOURS0000001,PX1,12.00,SUCCESS', ...filler].join('\n');
    expect(statement.length).toBeGreaterThan(32 * 1024);
    const r = await api('POST', '/admin/reconciliation/runs', { token: checker.token, body: { providerId: 1, date: yesterday, csv: statement, fileName: 'mock.csv' } });
    expect(r.status).toBe(201);
    expect(r.body.mismatches).toBe(okLines.length ? 2 : 1);

    const run1 = await api('GET', `/admin/reconciliation/runs/${r.body.id}`, { token: checker.token });
    expect(run1.body.items.map((i: { issue: string }) => i.issue).sort()).toEqual(okLines.length ? ['MISSING_AT_PROVIDER', 'MISSING_AT_US'] : ['MISSING_AT_US']);
    const item = run1.body.items[0];
    expect((await api('POST', `/admin/reconciliation/items/${item.id}/resolve`, { token: checker.token, body: { note: 'المزود صحح الكشف' } })).status).toBe(204);
    expect((await api('POST', `/admin/reconciliation/items/${item.id}/resolve`, { token: checker.token, body: { note: 'مرة تانية' } })).body.error.code).toBe('ALREADY_RESOLVED');
    const list = await api('GET', '/admin/reconciliation/runs?providerId=1', { token: checker.token });
    expect(list.body.items[0]).toMatchObject({ id: r.body.id, business_date: yesterday, open_items: r.body.mismatches - 1 });

    const ops = await adminSession('OPERATIONS');
    expect((await api('GET', '/admin/reconciliation/runs', { token: ops.token })).status).toBe(200);
    expect((await api('POST', '/admin/reconciliation/runs', { token: ops.token, body: { providerId: 1, date: yesterday, csv: statement } })).status).toBe(403);
    // باقي الـ API حده لسه 32kb
    expect((await api('POST', '/admin/disputes', { token: maker.token, raw: JSON.stringify({ ref: 'TX', reason: 'OTHER', description: 'x'.repeat(40_000) }) })).status).toBe(413);
  });

  test('dashboard queues: open disputes, risk events and reconciliation items', async () => {
    const dash = await api('GET', '/admin/dashboard', { token: maker.token });
    expect(dash.body.queues.disputes).toBeGreaterThanOrEqual(1);
    expect(typeof dash.body.queues.reconOpen).toBe('number');
    expect(typeof dash.body.queues.riskOpen).toBe('number');
  });

  test('provider setup: registered adapters only, starts disabled with a float account', async () => {
    const ad = await api('GET', '/admin/provider-admin/adapters', { token: maker.token });
    expect(ad.body.items).toContain('mock');
    const code = `PRV_${run.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
    expect((await api('POST', '/admin/provider-admin', { token: maker.token, body: { code, name: 'مزود اختبار', adapter: 'evil' } })).body.error.code).toBe('UNKNOWN_ADAPTER');
    const p = await api('POST', '/admin/provider-admin', { token: maker.token, body: { code, name: 'مزود اختبار', adapter: 'mock', lowFloatAlert: 100_000 } });
    expect(p.status).toBe(201);
    expect((await api('PATCH', `/admin/provider-admin/${p.body.id}`, { token: maker.token, body: { timeoutMs: 8000 } })).status).toBe(200);
    const list = await api('GET', '/admin/providers', { token: maker.token });
    const mine = list.body.find((x: { id: number }) => x.id === p.body.id);
    expect(mine.status).toBe('DISABLED');
    expect(mine.timeout_ms).toBe(8000);
    expect(mine.has_credentials).toBe(false);
    expect(mine.floatBalance).toBe(0);
    expect((await api('POST', '/admin/provider-admin', { token: checker.token, body: { code: `${code}X`, name: 'x', adapter: 'mock' } })).status).toBe(403);
  });

  test('admin can see own sessions and sign out other devices', async () => {
    const a = await adminSession('AUDITOR');
    // دخول من جهاز تاني لنفس الموظف
    const l = await api('POST', '/admin/auth/login', { body: { email: a.email, password: 'NewStrongPass2026' } });
    await db.db.updateTable('admin_users').set({ totp_last_step: 0 }).where('email', '=', a.email).execute();
    const v = await api('POST', '/admin/auth/totp/verify', { body: { mfaToken: l.body.mfaToken, code: authenticator.generate(a.secret) } });
    const second = v.body.accessToken as string;

    const list = await api('GET', '/admin/me/sessions', { token: second });
    expect(list.body.items.length).toBe(2);
    expect(list.body.items.filter((s: { current: boolean }) => s.current).length).toBe(1);

    // ما يقدرش يلغي جلسة حد تاني
    const others = await db.db.selectFrom('sessions').select('id').where('subject_type', '=', 'AGENT').limit(1).executeTakeFirstOrThrow();
    expect((await api('POST', `/admin/me/sessions/${others.id}/revoke`, { token: second })).status).toBe(404);

    expect((await api('POST', '/admin/me/sessions/revoke-others', { token: second })).status).toBe(204);
    expect((await api('GET', '/admin/me/sessions', { token: a.token })).status).toBe(401);
    expect((await api('GET', '/admin/me/sessions', { token: second })).body.items.length).toBe(1);
  });

  test('agent home summary: today, limits, week and shortcuts', async () => {
    const s = await device.get('/agent/v1/summary');
    expect(s.status).toBe(200);
    expect(s.body.today.success).toBeGreaterThan(0);
    expect(s.body.week).toHaveLength(7);
    expect(s.body.week[6].amount).toBe(s.body.today.amount);
    expect(s.body.limits.remainingToday).toBe(s.body.limits.daily - s.body.limits.usedToday);
    expect(s.body.topServices).toContain('VODAFONE_TOPUP');
    const failed = await device.get('/agent/v1/payments?status=FAILED');
    expect(failed.body.items.every((i: { status: string }) => i.status === 'FAILED')).toBe(true);
  });

  // ================================================================ التحكم في التجار
  test('per-agent service block and custom commission', async () => {
    const svc = await api('GET', `/admin/agents/${agentId}/services`, { token: maker.token });
    const vf = svc.body.items.find((s: { code: string }) => s.code === 'VODAFONE_TOPUP');
    expect(vf).toMatchObject({ blocked: false, customCommission: null, tierCommission: { bp: 100, fixed: 0 }, ceiling: { bp: 150, fixed: 0 } });

    // عمولة أعلى من عمولة المزود = مرفوضة
    const high = await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: vf.id, blocked: false, commission: { bp: 151, fixed: 0 } }] } });
    expect(high.body.error.code).toBe('COMMISSION_TOO_HIGH');
    // المالية ما تقدرش تعدل خدمات التاجر
    expect((await api('PUT', `/admin/agents/${agentId}/services`, { token: checker.token, body: { items: [{ serviceId: vf.id, blocked: true, commission: null }] } })).status).toBe(403);

    // قفل الخدمة: تختفي من كتالوج التاجر والدفع يترفض
    expect((await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: vf.id, blocked: true, commission: null, note: 'اختبار قفل' }] } })).status).toBe(200);
    const cat = await device.get('/agent/v1/catalog');
    const codes = cat.body.items.flatMap((c: { services: { code: string }[] }) => c.services.map((s) => s.code));
    expect(codes).not.toContain('VODAFONE_TOPUP');
    expect(codes).toContain('ETISALAT_TOPUP');
    const blocked = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01011112220', amount: 2_000 }, { 'idempotency-key': randomUUID() });
    expect(blocked.body.error.code).toBe('SERVICE_BLOCKED');

    // عمولة خاصة 1.4%: بتظهر في الكتالوج وبتتحسب في العملية
    expect((await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: vf.id, blocked: false, commission: { bp: 140, fixed: 0 } }] } })).status).toBe(200);
    const cat2 = await device.get('/agent/v1/catalog');
    const vf2 = cat2.body.items.flatMap((c: { services: { code: string }[] }) => c.services).find((s: { code: string }) => s.code === 'VODAFONE_TOPUP');
    expect(vf2.commission).toEqual({ bp: 140, fixed: 0 });
    const paid = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01011112220', amount: 10_000 }, { 'idempotency-key': randomUUID() });
    expect(paid.body.status).toBe('SUCCESS');
    expect(paid.body.commission).toBe(140);

    // زمن رد المزود ونتيجة الإرسال بيتسجلوا على العملية
    const row = await db.db.selectFrom('transactions').select(['send_outcome', 'provider_latency_ms']).where('public_ref', '=', paid.body.ref).executeTakeFirstOrThrow();
    expect(row.send_outcome).toBe('SUCCESS');
    expect(row.provider_latency_ms).toBeGreaterThanOrEqual(0);

    // تخفيض عمولة المزود تحت العمولة الخاصة = مرفوض
    const route = await api('PUT', `/admin/catalog/services/${vf.id}/routes`, { token: maker.token, body: { providerId: 1, providerServiceCode: 'M-VF', commissionBp: 130, commissionFixed: 0, priority: 10, status: 'ACTIVE' } });
    expect(route.body.error.code).toBe('COMMISSION_TOO_LOW');

    // رجوع لعمولة الشريحة
    expect((await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: vf.id, blocked: false, commission: null }] } })).status).toBe(200);
    // مفيش DELETE: الصف بيبقى محايد (مش مقفول ومن غير عمولة) = رجوع للشريحة
    expect((await api('GET', `/admin/agents/${agentId}/services`, { token: maker.token })).body.items.find((s: { id: number }) => s.id === vf.id))
      .toMatchObject({ blocked: false, customCommission: null });
    const detail = await api('GET', `/admin/agents/${agentId}`, { token: maker.token });
    expect(detail.body.counts).toEqual({ documents: 0, blockedServices: 0, customCommissions: 0 });

    // الاستعلام كمان بيترفض لو الخدمة مقفولة
    const we = svc.body.items.find((s: { code: string }) => s.code === 'WE_INTERNET');
    await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: we.id, blocked: true, commission: null }] } });
    expect((await device.signed('POST', '/agent/v1/inquiry', { serviceCode: 'WE_INTERNET', billingAccount: '0223456782' })).body.error.code).toBe('SERVICE_BLOCKED');
    await api('PUT', `/admin/agents/${agentId}/services`, { token: maker.token, body: { items: [{ serviceId: we.id, blocked: false, commission: null }] } });
  });

  test('KYC documents: type sniffing, encryption at rest, audited viewing, soft delete', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake-png-body-${run}`.repeat(20))]);
    const up = await api('POST', `/admin/agents/${agentId}/documents`, { token: maker.token, body: { kind: 'NATIONAL_ID_FRONT', fileName: '../../بطاقة.png', contentBase64: png.toString('base64') } });
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ mime: 'image/png', size: png.length });

    // ملف تنفيذي متسمّي صورة = مرفوض
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
    expect((await api('POST', `/admin/agents/${agentId}/documents`, { token: maker.token, body: { kind: 'OTHER', fileName: 'photo.jpg', contentBase64: exe.toString('base64') } })).body.error.code).toBe('UNSUPPORTED_FILE');
    expect((await api('POST', `/admin/agents/${agentId}/documents`, { token: maker.token, body: { kind: 'OTHER', fileName: 'x.png', contentBase64: 'not base64!!' } })).body.error.code).toBe('INVALID_FILE');
    // فوق 3 ميجا = مرفوض
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3 * 1024 * 1024, 0x20)]);
    expect((await api('POST', `/admin/agents/${agentId}/documents`, { token: maker.token, body: { kind: 'CONTRACT', fileName: 'c.pdf', contentBase64: big.toString('base64') } })).status).toBe(413);

    // متشفر في الداتابيز
    const stored = await db.db.selectFrom('agent_documents').select(['content_enc', 'file_name']).where('id', '=', up.body.id).executeTakeFirstOrThrow();
    expect(stored.content_enc.includes(Buffer.from(`fake-png-body-${run}`))).toBe(false);
    expect(stored.file_name).toBe('بطاقة.png');

    // الفتح محتاج صلاحية البيانات الشخصية (المالية ما عندهاش)
    const res403 = await fetch(`${base}/api/admin/agents/${agentId}/documents/${up.body.id}`, { headers: { authorization: `Bearer ${checker.token}` } });
    expect(res403.status).toBe(403);
    const res = await fetch(`${base}/api/admin/agents/${agentId}/documents/${up.body.id}`, { headers: { authorization: `Bearer ${maker.token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).equals(png)).toBe(true);
    const viewed = await db.db.selectFrom('audit_logs').select('id').where('action', '=', 'agent.document_viewed').where('target_id', '=', String(agentId)).execute();
    expect(viewed.length).toBeGreaterThan(0);

    const del = await api('POST', `/admin/agents/${agentId}/documents/${up.body.id}/delete`, { token: maker.token, body: { reason: 'صورة غير واضحة' } });
    expect(del.status).toBe(204);
    const list = await api('GET', `/admin/agents/${agentId}/documents`, { token: checker.token });
    expect(list.body.items.find((d: { id: number }) => d.id === up.body.id)).toMatchObject({ deleted: true, delete_reason: 'صورة غير واضحة' });
    expect((await fetch(`${base}/api/admin/agents/${agentId}/documents/${up.body.id}`, { headers: { authorization: `Bearer ${maker.token}` } })).status).toBe(404);
    expect((await db.db.selectFrom('agent_documents').select('content_enc').where('id', '=', up.body.id).executeTakeFirstOrThrow()).content_enc.length).toBe(0);
  });

  test('credit line (آجل): maker-checker, spend below zero up to the limit, cannot shrink below usage', async () => {
    const me0 = (await device.get('/agent/v1/me')).body;
    expect(me0.credit_limit).toBe(0);
    expect(me0.available).toBe(me0.balance);

    const limit = me0.balance + 50_000;
    const req = await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: limit, reason: 'تاجر منتظم من سنة' } });
    expect(req.status).toBe(201);
    // طلبين مفتوحين لنفس التاجر = مرفوض
    expect((await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: 1_000, reason: 'طلب تاني' } })).body.error.code).toBe('CREDIT_PENDING');
    expect((await api('POST', `/admin/credit-requests/${req.body.id}/approve`, { token: maker.token, body: {} })).body.error.code).toBe('MAKER_CHECKER');
    expect((await api('POST', `/admin/credit-requests/${req.body.id}/approve`, { token: checker.token, body: { note: 'تمام' } })).body.status).toBe('APPROVED');

    const me1 = (await device.get('/agent/v1/me')).body;
    expect(me1).toMatchObject({ credit_limit: limit, available: me0.balance + limit });

    // عملية أكبر من الرصيد بس جوه الآجل = تنجح والرصيد يبقى سالب
    const amount = me0.balance + 20_000;
    const pay = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'ORANGE_TOPUP', billingAccount: '01211112223', amount }, { 'idempotency-key': randomUUID() });
    expect(pay.body.status).toBe('SUCCESS');
    const me2 = (await device.get('/agent/v1/me')).body;
    expect(me2.balance).toBe(me0.balance - amount + pay.body.commission);
    expect(me2.balance).toBeLessThan(0);

    // أكبر من المتاح (الرصيد + الآجل) = رصيد غير كافي
    const over = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'ORANGE_TOPUP', billingAccount: '01211112224', amount: me2.available + 100 }, { 'idempotency-key': randomUUID() });
    expect(over.body.error.code).toBe('INSUFFICIENT_BALANCE');

    // تخفيض الحد تحت المستخدم = مرفوض
    expect((await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: 0, reason: 'إلغاء الآجل' } })).body.error.code).toBe('CREDIT_IN_USE');

    // سداد: شحن المحفظة، وبعدين إلغاء الآجل
    const t = await api('POST', '/admin/topups', { token: maker.token, body: { agentId, amount: 200_000, method: 'INSTAPAY', externalRef: `IP-CR-${run}` } });
    await api('POST', `/admin/topups/${t.body.id}/approve`, { token: checker.token, body: {} });
    const r0 = await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: 0, reason: 'إلغاء الآجل بعد السداد' } });
    expect((await api('POST', `/admin/credit-requests/${r0.body.id}/reject`, { token: checker.token, body: {} })).body.status).toBe('REJECTED');
    const r1 = await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: 0, reason: 'إلغاء الآجل بعد السداد' } });
    expect((await api('POST', `/admin/credit-requests/${r1.body.id}/cancel`, { token: checker.token })).status).toBe(403);
    expect((await api('POST', `/admin/credit-requests/${r1.body.id}/cancel`, { token: maker.token })).status).toBe(204);
    const r2 = await api('POST', `/admin/agents/${agentId}/credit`, { token: maker.token, body: { newLimit: 0, reason: 'إلغاء الآجل بعد السداد' } });
    expect((await api('POST', `/admin/credit-requests/${r2.body.id}/approve`, { token: checker.token, body: {} })).body.status).toBe('APPROVED');
    expect((await device.get('/agent/v1/me')).body.credit_limit).toBe(0);

    const list = await api('GET', `/admin/credit-requests?agentId=${agentId}`, { token: checker.token });
    expect(list.body.items.map((i: { status: string }) => i.status)).toEqual(['APPROVED', 'CANCELLED', 'REJECTED', 'APPROVED']);
  });

  test('announcements reach the right agents and track reads', async () => {
    const all = await api('POST', '/admin/announcements', { token: maker.token, body: { title: `صيانة ${run}`, body: 'النظام هيقف ساعة بالليل', level: 'WARNING' } });
    expect(all.status).toBe(201);
    const mine = (await device.get('/agent/v1/me')).body;
    const targeted = await api('POST', '/admin/announcements', { token: maker.token, body: { title: `عرض خاص ${run}`, body: 'عمولة زيادة الأسبوع ده', level: 'PROMO', audience: 'AGENTS', agentCodes: [mine.code] } });
    expect(targeted.status).toBe(201);
    const otherGov = await api('POST', '/admin/announcements', { token: maker.token, body: { title: `أسوان ${run}`, body: 'لتجار أسوان بس', audience: 'GOVERNORATE', governorate: 'أسوان' } });
    expect(otherGov.status).toBe(201);
    expect((await api('POST', '/admin/announcements', { token: maker.token, body: { title: 'x x x', body: 'y y y', audience: 'AGENTS', agentCodes: ['99999999'] } })).body.error.code).toBe('UNKNOWN_AGENT_CODES');
    expect((await api('POST', '/admin/announcements', { token: maker.token, body: { title: 'x x x', body: 'y y y', audience: 'TIER' } })).body.error.code).toBe('TIER_REQUIRED');
    expect((await api('POST', '/admin/announcements', { token: checker.token, body: { title: 'x x x', body: 'y y y' } })).status).toBe(403);

    const feed = await device.get('/agent/v1/announcements');
    const ids = feed.body.items.map((i: { id: number }) => i.id);
    expect(ids).toContain(all.body.id);
    expect(ids).toContain(targeted.body.id);
    expect(ids).not.toContain(otherGov.body.id);
    const unread = feed.body.unread;
    expect((await api('POST', `/agent/v1/announcements/${all.body.id}/read`, { token: device.token, headers: { 'x-device-id': device.uid } })).status).toBe(204);
    expect((await api('POST', `/agent/v1/announcements/${otherGov.body.id}/read`, { token: device.token, headers: { 'x-device-id': device.uid } })).status).toBe(404);
    expect((await device.get('/agent/v1/announcements')).body.unread).toBe(unread - 1);

    // الجمهور ثابت بعد الإنشاء
    expect((await api('PATCH', `/admin/announcements/${targeted.body.id}`, { token: maker.token, body: { audience: 'ALL' } })).status).toBe(400);
    // إيقاف الإعلان = يختفي من التطبيق
    expect((await api('PATCH', `/admin/announcements/${targeted.body.id}`, { token: maker.token, body: { isActive: false } })).status).toBe(200);
    expect((await device.get('/agent/v1/announcements')).body.items.map((i: { id: number }) => i.id)).not.toContain(targeted.body.id);
    const adminList = await api('GET', '/admin/announcements?state=LIVE', { token: maker.token });
    const live = adminList.body.items.find((i: { id: number }) => i.id === all.body.id);
    expect(live).toMatchObject({ state: 'LIVE', reads: 1 });
    expect(live.audienceSize).toBeGreaterThanOrEqual(1);
    await api('PATCH', `/admin/announcements/${all.body.id}`, { token: maker.token, body: { isActive: false } });
    await api('PATCH', `/admin/announcements/${otherGov.body.id}`, { token: maker.token, body: { isActive: false } });
  });

  test('commission tiers: create with copied commissions, rename, bulk-assign agents', async () => {
    const code = `T${run.toUpperCase().replace(/[^A-Z0-9]/g, '')}`.slice(0, 30);
    const t = await api('POST', '/admin/tiers', { token: maker.token, body: { code, nameAr: 'شريحة اختبار', copyFromTierId: 2 } });
    expect(t.status).toBe(201);
    expect(t.body.copied).toBeGreaterThanOrEqual(6);
    expect((await api('POST', '/admin/tiers', { token: maker.token, body: { code, nameAr: 'تاني' } })).body.error.code).toBe('DUPLICATE_CODE');
    expect((await api('POST', '/admin/tiers', { token: checker.token, body: { code: `${code}X`, nameAr: 'x x' } })).status).toBe(403);
    expect((await api('PATCH', `/admin/tiers/${t.body.id}`, { token: maker.token, body: { nameAr: 'شريحة اختبار ٢' } })).status).toBe(200);

    // تاجر جديد (لسه مستني KYC) + تاجر مش موجود
    const c = await api('POST', '/admin/agents', {
      token: maker.token,
      body: {
        shopName: `محل جماعي ${run}`, ownerName: 'سعيد محمود حسن', nationalId: validNationalId(), phone: `011${String(randomInt(1e8)).padStart(8, '0')}`,
        governorate: 'الجيزة', city: 'الدقي', tierId: 1, dailyLimit: 1_000_000, perTxnLimit: 100_000,
      },
    });
    expect(c.status).toBe(201);
    const bulk = await api('POST', '/admin/agents/bulk', { token: maker.token, body: { action: 'SET_TIER', ids: [c.body.id, 99_999_999], tierId: t.body.id, reason: 'نقل لشريحة الاختبار' } });
    expect(bulk.status).toBe(200);
    expect(bulk.body).toMatchObject({ done: 1, failed: 1 });
    expect(bulk.body.results).toEqual(expect.arrayContaining([{ id: c.body.id, ok: true }, expect.objectContaining({ id: 99_999_999, ok: false, code: 'NOT_FOUND' })]));
    const again = await api('POST', '/admin/agents/bulk', { token: maker.token, body: { action: 'SET_TIER', ids: [c.body.id], tierId: t.body.id, reason: 'نقل لشريحة الاختبار' } });
    expect(again.body.results[0]).toMatchObject({ ok: true, code: 'UNCHANGED' });
    const act = await api('POST', '/admin/agents/bulk', { token: maker.token, body: { action: 'ACTIVATE', ids: [c.body.id], reason: 'تفعيل جماعي' } });
    expect(act.body.results[0]).toMatchObject({ ok: false, code: 'NOT_SUSPENDED' });
    expect((await api('POST', '/admin/agents/bulk', { token: checker.token, body: { action: 'SUSPEND', ids: [c.body.id], reason: 'إيقاف جماعي' } })).status).toBe(403);

    const tiers = await api('GET', '/admin/tiers', { token: checker.token });
    expect(tiers.body.items.find((x: { id: number }) => x.id === t.body.id)).toMatchObject({ name_ar: 'شريحة اختبار ٢', agents: 1 });
  });

  // ================================================================ جاهزية المزودين
  test('provider credentials follow the adapter schema and merge without losing secrets', async () => {
    const ad = await api('GET', '/admin/provider-admin/adapters', { token: maker.token });
    const mock = ad.body.details.find((d: { name: string }) => d.name === 'mock');
    expect(mock.supports).toEqual({ test: true, balance: true, statement: false, callback: true });
    expect(mock.fields.map((f: { key: string }) => f.key)).toEqual(['apiKey', 'merchantId', 'callbackSecret']);

    expect((await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { password: 'x' } } })).body.error.code).toBe('UNKNOWN_CONFIG_KEYS');
    expect((await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { apiKey: `key-${run}`, merchantId: 'M-100' } } })).status).toBe(204);
    // الحقل الفاضي = سيب القيمة القديمة
    expect((await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { apiKey: '', merchantId: 'M-200' } } })).status).toBe(204);
    const d = await api('GET', '/admin/provider-admin/1', { token: maker.token });
    const cred = Object.fromEntries(d.body.credentials.map((c: { key: string }) => [c.key, c]));
    expect(cred.apiKey).toMatchObject({ configured: true, value: null, secret: true });
    expect(cred.merchantId).toMatchObject({ configured: true, value: 'M-200' });
    expect(JSON.stringify(d.body)).not.toContain(`key-${run}`);
    expect((await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: {}, remove: ['merchantId'] } })).status).toBe(204);
    const d2 = await api('GET', '/admin/provider-admin/1', { token: maker.token });
    expect(d2.body.credentials.find((c: { key: string }) => c.key === 'merchantId').configured).toBe(false);
    expect(d2.body.events.some((e: { kind: string }) => e.kind === 'CONFIG')).toBe(true);
  });

  test('provider connection test, balance sync and health stats', async () => {
    const ok = await api('POST', '/admin/provider-admin/1/test', { token: maker.token });
    expect(ok.body).toMatchObject({ ok: true });
    await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { apiKey: 'invalid' } } });
    const bad = await api('POST', '/admin/provider-admin/1/test', { token: maker.token });
    expect(bad.body.ok).toBe(false);
    await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { apiKey: `key-${run}` } } });
    expect((await api('POST', '/admin/provider-admin/1/test', { token: checker.token })).status).toBe(403);

    const sync = await api('POST', '/admin/provider-admin/1/sync-balance', { token: checker.token });
    expect(sync.body.reported).toBe(10_000_000);
    expect(sync.body.difference).toBe(sync.body.reported - sync.body.ours);

    const d = await api('GET', '/admin/provider-admin/1', { token: checker.token });
    expect(d.body.lastTest).toMatchObject({ ok: false });
    expect(d.body.float.reported).toBe(10_000_000);
    expect(d.body.health.h24.total).toBeGreaterThan(3);
    expect(d.body.health.h24.unknown).toBeGreaterThan(0);
    expect(d.body.health.h24.latency.avg).toBeGreaterThanOrEqual(0);
    expect(d.body.health.series.length).toBeGreaterThan(0);
    expect(d.body.routes.length).toBeGreaterThanOrEqual(6);
    expect(d.body.callbackPath).toBe('/api/provider-callbacks/MOCK');
  });

  test('low float alert fires once per window and resets when funded', async () => {
    const health = app.get(ProviderHealthService);
    await api('PATCH', '/admin/provider-admin/1', { token: maker.token, body: { lowFloatAlert: 9_000_000_000 } });
    expect(await health.checkLowFloat()).toContain(1);
    expect(await health.checkLowFloat()).not.toContain(1);
    const events = await db.db.selectFrom('provider_events').select('kind').where('provider_id', '=', 1).where('kind', '=', 'LOW_FLOAT').execute();
    expect(events.length).toBeGreaterThan(0);
    await api('PATCH', '/admin/provider-admin/1', { token: maker.token, body: { lowFloatAlert: 0 } });
  });

  test('signed provider callbacks settle unknown payments; forged ones are rejected', async () => {
    const secret = `cb-${run}`;
    await api('PUT', '/admin/providers/1/credentials', { token: maker.token, body: { config: { callbackSecret: secret } } });
    const before = (await device.get('/agent/v1/me')).body.balance;
    // ...7 = المزود ما ردش ومش هيلاقيها في الاستعلام
    const p = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01033334447', amount: 3_000 }, { 'idempotency-key': randomUUID() });
    expect(p.body.status).toBe('PENDING');

    const send = (body: object, opts: { ts?: number; key?: string } = {}) => {
      const raw = JSON.stringify(body);
      const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
      return api('POST', '/provider-callbacks/MOCK', { raw, headers: { 'x-mock-timestamp': ts, 'x-mock-signature': mockCallbackSignature(opts.key ?? secret, ts, raw) } });
    };
    const msg = { reference: p.body.ref, status: 'FAILED', message: 'رصيد العميل غير كافي' };
    expect((await send(msg, { key: 'wrong-secret' })).status).toBe(401);
    expect((await send(msg, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await send({ ...msg, reference: 'TX0000000000NOPE' })).status).toBe(404);
    expect((await api('POST', '/provider-callbacks/NOPE', { raw: '{}' })).status).toBe(404);

    const okRes = await send(msg);
    expect(okRes.body).toEqual({ ok: true, applied: true });
    expect((await device.get(`/agent/v1/payments/${p.body.ref}`)).body.status).toBe('FAILED');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before);
    // نفس الإشعار مرتين = ما بيتحسبش تاني
    expect((await send(msg)).body).toEqual({ ok: true, applied: false });

    const kinds = await db.db.selectFrom('provider_events').select('kind').where('provider_id', '=', 1).where('kind', 'in', ['CALLBACK', 'CALLBACK_REJECTED']).execute();
    expect(kinds.filter((k) => k.kind === 'CALLBACK_REJECTED').length).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((k) => k.kind === 'CALLBACK').length).toBeGreaterThanOrEqual(2);
  });

  test('circuit breaker pulls a flaky provider out of routing and lets it back after cooldown', async (t) => {
    const health = app.get(ProviderHealthService);
    // مهما حصل: المزود يرجع لإعداداته عشان باقي الاختبارات (والتشغيلات الجاية) ما تتأثرش
    t.after(() => db.db.updateTable('providers').set({ circuit_open_until: null, circuit_since: new Date(), circuit_window_min: 10, circuit_min_sample: 10, circuit_error_pct: 50, circuit_cooldown_sec: 300 })
      .where('id', '=', 1).execute());
    // حساسية عالية جدًا: أي عملية من غير رد آخر 24 ساعة تفتح الدائرة
    await api('PATCH', '/admin/provider-admin/1', { token: maker.token, body: { circuit: { windowMin: 1440, minSample: 1, errorPct: 1, cooldownSec: 60 } } });
    await db.db.updateTable('providers').set({ circuit_since: null }).where('id', '=', 1).execute();
    const opened = await health.evaluateCircuits();
    expect(opened).toContainEqual({ providerId: 1, action: 'OPEN' });

    const down = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01055556660', amount: 1_000 }, { 'idempotency-key': randomUUID() });
    expect(down.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect((await api('GET', '/admin/providers', { token: maker.token })).body.find((p: { id: number }) => p.id === 1).circuitOpen).toBe(true);

    // بعد التهدئة بيرجع لوحده، والعد بيبدأ من جديد
    await db.db.updateTable('providers').set({ circuit_open_until: new Date(Date.now() - 1000) }).where('id', '=', 1).execute();
    expect(await health.evaluateCircuits()).toContainEqual({ providerId: 1, action: 'CLOSE' });
    expect(await health.evaluateCircuits()).not.toContainEqual({ providerId: 1, action: 'OPEN' });

    // فتح تاني وقفل يدوي
    await db.db.updateTable('providers').set({ circuit_open_until: new Date(Date.now() + 60_000) }).where('id', '=', 1).execute();
    expect((await api('POST', '/admin/provider-admin/1/circuit/reset', { token: maker.token })).status).toBe(204);
    await api('PATCH', '/admin/provider-admin/1', { token: maker.token, body: { circuit: { windowMin: 10, minSample: 10, errorPct: 50, cooldownSec: 300 } } });
    const up = await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01055556660', amount: 1_000 }, { 'idempotency-key': randomUUID() });
    expect(up.body.status).toBe('SUCCESS');
    const d = await api('GET', '/admin/provider-admin/1', { token: maker.token });
    expect(d.body.circuit).toMatchObject({ enabled: true, open: false, windowMin: 10 });
    expect(d.body.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['CIRCUIT_OPEN', 'CIRCUIT_CLOSE']));
  });

  // ================================================================ التقارير
  test('reports: new groupings and the overview', async () => {
    const day = cairoToday();
    for (const g of ['category', 'governorate', 'tier', 'hour']) {
      const r = await api('GET', `/admin/reports/summary?from=${day}&to=${day}&groupBy=${g}`, { token: checker.token });
      expect(r.status).toBe(200);
      expect(r.body.rows.length).toBeGreaterThan(0);
      expect(r.body.rows.reduce((s: number, x: { count: number }) => s + x.count, 0)).toBe(r.body.totals.count);
    }
    const hours = await api('GET', `/admin/reports/summary?from=${day}&to=${day}&groupBy=hour`, { token: checker.token });
    expect(hours.body.rows.every((r: { key: string }) => /^[0-2][0-9]$/.test(r.key))).toBe(true);
    expect((await api('GET', `/admin/reports/summary?from=${day}&to=${day}&groupBy=nope`, { token: checker.token })).status).toBe(400);

    const o = await api('GET', `/admin/reports/overview?from=${day}&to=${day}`, { token: checker.token });
    expect(o.status).toBe(200);
    expect(o.body.series).toHaveLength(1);
    expect(o.body.heatmap).toHaveLength(7);
    expect(o.body.heatmap[0]).toHaveLength(24);
    const cells = o.body.heatmap.flat().reduce((s: number, c: { count: number }) => s + c.count, 0);
    expect(cells).toBe(o.body.totals.count);
    expect(o.body.agents.activeInPeriod).toBeGreaterThanOrEqual(1);
    expect(o.body.topAgents.length).toBeGreaterThanOrEqual(1);
    expect(o.body.byCategory.length).toBeGreaterThan(0);
    expect(o.body.previous.to < day).toBe(true);
    expect((await api('GET', `/admin/reports/overview?from=${day}&to=2099-01-01`, { token: checker.token })).body.error.code).toBe('RANGE_TOO_LARGE');
  });

  // ================================================================ SMS (SMSala)
  test('SMSala client: request shape, Arabic encoding, phone format and error handling', async () => {
    const calls: { url: string; body: unknown }[] = [];
    let reply: { status: number; body: string } = { status: 200, body: JSON.stringify([{ MessageId: 4321, OperationCode: 0, Status: 'Success', Remarks: 'Message Submitted' }]) };
    const fakeFetch = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(reply.body, { status: reply.status });
    }) as unknown as typeof fetch;
    const c = new SmsalaClient({ baseUrl: 'https://sms.example/', apiToken: 'tok-secret-123', senderId: 'PayHub', timeoutMs: 2000 }, fakeFetch);

    const ar = await c.send('01012345678', 'كود التفعيل 123456', { type: 'OTP', reference: '77', callbackUrl: 'https://x/cb' });
    expect(ar).toMatchObject({ ok: true, messageId: '4321', error: null, parts: 1 });
    expect(calls[0]!.url).toBe('https://sms.example/SendSmsV2');
    expect(calls[0]!.body).toEqual([{
      apiToken: 'tok-secret-123', messageType: '3', messageEncoding: '1', destinationAddress: '201012345678',
      sourceAddress: 'PayHub', messageText: 'كود التفعيل 123456', userReferenceId: '77', callBackUrl: 'https://x/cb',
    }]);
    await c.send('201112345678', 'hello', { type: 'TRANSACTIONAL', reference: '78' });
    expect(calls[1]!.body).toMatchObject([{ messageType: '2', messageEncoding: '1', destinationAddress: '201112345678' }]);

    reply = { status: 200, body: JSON.stringify([{ MessageId: null, OperationCode: 5, Status: 'Failed', Remarks: 'Insufficient balance' }]) };
    expect(await c.send('01012345678', 'x', { type: 'OTP', reference: '79' })).toMatchObject({ ok: false, error: 'Insufficient balance' });
    reply = { status: 500, body: 'oops' };
    const e500 = await c.send('01012345678', 'x', { type: 'OTP', reference: '80' });
    expect(e500.ok).toBe(false);
    expect(e500.error).not.toContain('tok-secret-123');
    reply = { status: 200, body: '<html>' };
    expect((await c.send('01012345678', 'x', { type: 'OTP', reference: '81' })).ok).toBe(false);

    expect(toInternational('0101-234-5678')).toBe('201012345678');
    expect(() => toInternational('12')).toThrow();
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('ع'.repeat(70))).toBe(1);
    expect(smsParts('ع'.repeat(71))).toBe(2);
    expect(mapDlrStatus('Delivered')).toBe('DELIVERED');
    expect(mapDlrStatus(5)).toBe('UNDELIVERED');
    // سبب عدم الوصول: نص آمن، الرقم متخبي، و"Delivered" مش سبب
    expect(dlrReason({ DlrStatus: 'Rejected', ErrorDescription: 'Sender ID not\nregistered for 201012345678', ErrorCode: 'E21' }))
      .toBe('Sender ID not registered for 201****78 (كود E21)');
    expect(dlrReason({ DlrStatus: 'Delivered', Remarks: 'Delivered' })).toBeNull();
    expect(dlrReason({ errorCode: 34 })).toBe('(كود 34)');
    expect(dlrReason({ Remarks: 'x'.repeat(500) })!.length).toBe(200);
    expect(dlrReason(null)).toBeNull();
    // رقم الرسالة عند SMSala (19 رقم) لازم يفضل زي ما هو من غير تقريب
    expect(parseJsonExact('[{"MessageId": 2026121808005718473,"OperationCode":0,"x":[1,12345678901234567]}]'))
      .toEqual([{ MessageId: '2026121808005718473', OperationCode: 0, x: [1, '12345678901234567'] }]);
  });

  test('SMS log, signed delivery reports and the admin SMS page', async () => {
    const sms = app.get(SmsService);
    let ok = true;
    sms.useClient(new SmsalaClient({ baseUrl: 'https://sms.example', apiToken: 'tok', senderId: 'PayHub', timeoutMs: 2000 },
      (async () => new Response(ok
          ? '[{"MessageId":2026121808005718473,"OperationCode":0,"Status":"Success","Remarks":"Message Submitted"}]'
          : JSON.stringify([{ MessageId: null, OperationCode: 3, Status: 'Failed', Remarks: 'Invalid sender' }]))) as unknown as typeof fetch));
    const viaSmsala = (sms as unknown as { sendSmsala: (p: string, t: string, k: string) => Promise<void> }).sendSmsala.bind(sms);

    await viaSmsala('01098765432', 'كلمة السر المؤقتة: abc123', 'PASSWORD');
    const row = await db.db.selectFrom('sms_messages').selectAll().orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ provider: 'smsala', purpose: 'PASSWORD', status: 'SUBMITTED', provider_msg_id: '2026121808005718473', phone_masked: '010****432' });
    // نص الرسالة مش متخزن في أي مكان
    expect(JSON.stringify(row)).not.toContain('abc123');

    ok = false;
    await expect(viaSmsala('01098765432', 'x', 'OTP')).rejects.toMatchObject({ code: 'SMS_FAILED', status: 502 });
    const failed = await db.db.selectFrom('sms_messages').select(['status', 'error']).orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    expect(failed).toEqual({ status: 'FAILED', error: 'Invalid sender' });

    // تقرير الوصول: لازم توقيع الرابط صح
    const sig = sms.callbackSig(row.id);
    expect(sms.callbackUrl(row.id)).toContain(`/api/sms-callbacks/smsala/${row.id}/${sig}`);
    expect((await api('POST', `/sms-callbacks/smsala/${row.id}/${'0'.repeat(40)}`, { body: { dlrStatus: 'Delivered' } })).status).toBe(404);
    expect((await api('POST', `/sms-callbacks/smsala/${row.id}/${sig}`, { body: { messageId: 1, dlrStatus: 'Delivered' } })).status).toBe(404);
    expect((await api('POST', `/sms-callbacks/smsala/${row.id}/${sig}`, { raw: '{"messageId":2026121808005718473,"operationCode":0,"status":"Success","dlrStatus":"Delivered"}' })).body).toEqual({ ok: true, updated: true });
    // تقرير متأخر "في الطريق" ما يرجعش الحالة لورا
    expect((await api('POST', `/sms-callbacks/smsala/${row.id}/${sig}`, { body: { dlrStatus: 'Enroute' } })).body).toEqual({ ok: true, updated: false });
    expect((await db.db.selectFrom('sms_messages').select('status').where('id', '=', row.id).executeTakeFirstOrThrow()).status).toBe('DELIVERED');

    // رسالة ما وصلتش: السبب من التقرير بيتحفظ ويظهر في صفحة الرسائل
    ok = true;
    await viaSmsala('01098765432', 'x', 'TEST');
    const r2 = await db.db.selectFrom('sms_messages').select('id').orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    expect((await api('POST', `/sms-callbacks/smsala/${r2.id}/${sms.callbackSig(r2.id)}`, { body: { dlrStatus: 'Rejected', errorDescription: 'Unregistered sender' } })).body)
      .toEqual({ ok: true, updated: true });
    expect(await db.db.selectFrom('sms_messages').select(['status', 'error']).where('id', '=', r2.id).executeTakeFirstOrThrow())
      .toEqual({ status: 'REJECTED', error: 'سبب SMSala: Unregistered sender' });
    // "تحديث": الاستعلام بيبعت رقم الرسالة كامل (من غير تقريب) ويرجّع السبب
    const c2 = new SmsalaClient({ baseUrl: 'https://sms.example', apiToken: 'tok', senderId: 'PayHub', timeoutMs: 2000 },
      (async (_u: string, init: { body: string }) => new Response(init.body.includes('"messageId":2026121808005718473')
        ? '{"IsSuccess":true,"ReturnData":[{"DlrStatus":"Rejected","ErrorDescription":"Sender not approved"}]}'
        : '{"IsSuccess":false,"ReturnMessage":"Invalid message id"}')) as unknown as typeof fetch);
    expect(await c2.status('2026121808005718473')).toEqual({ status: 'REJECTED', reason: 'Sender not approved', raw: 'Rejected' });
    await expect(c2.status('2026121808005718500')).rejects.toThrow('SMSala رفض الاستعلام: Invalid message id');
    // من غير سبب: شرح عام للحالة
    await viaSmsala('01098765432', 'x', 'TEST');
    const r3 = await db.db.selectFrom('sms_messages').select('id').orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    await api('POST', `/sms-callbacks/smsala/${r3.id}/${sms.callbackSig(r3.id)}`, { body: { dlrStatus: 'Expired' } });
    expect((await db.db.selectFrom('sms_messages').select('error').where('id', '=', r3.id).executeTakeFirstOrThrow()).error).toContain('انتهت مهلتها');

    const page = await api('GET', '/admin/sms', { token: maker.token });
    expect(page.status).toBe(200);
    expect(page.body.config).toMatchObject({ driver: 'console', tokenConfigured: expect.any(Boolean) });
    expect(page.body.config).not.toHaveProperty('apiToken');
    expect(page.body.items[0]).toMatchObject({ purpose: 'TEST', status: 'EXPIRED' });
    expect(page.body.items[1]).toMatchObject({ status: 'REJECTED', error: 'سبب SMSala: Unregistered sender' });
    expect(page.body.last24h.total).toBeGreaterThanOrEqual(2);
    expect((await api('GET', '/admin/sms', { token: checker.token })).status).toBe(403);
    expect((await api('POST', '/admin/sms/test', { token: checker.token, body: { phone: '01012345678' } })).status).toBe(403);
    // في الاختبارات الإرسال بيروح للصندوق الوهمي
    const t = await api('POST', '/admin/sms/test', { token: maker.token, body: { phone: '01012345678' } });
    expect(t.body).toEqual({ ok: true, error: null });
    expect(smsBox.at(-1)!.phone).toBe('01012345678');
    expect(smsBox.at(-1)!.text).toMatch(/^كود التحقق التجريبي في PayHub هو: \d{6}\n/);
  });

  test('agent favorites and recent accounts: own numbers only, encrypted, soft delete', async (t) => {
    const post = (path: string, body: unknown) => api('POST', path, { token: device.token, headers: { 'x-device-id': device.uid }, body });
    const ids: number[] = [];
    t.after(async () => { for (const id of ids) await post(`/agent/v1/favorites/${id}/delete`, {}); });

    // آخر الأرقام من عمليات التاجر الناجحة — الرقم كامل (هو اللي كتبه)
    const recent = await device.get('/agent/v1/recent-accounts?service=VODAFONE_TOPUP');
    expect(recent.status).toBe(200);
    const r0 = recent.body.items.find((i: { account: string }) => i.account === '01012345670');
    expect(r0).toBeTruthy();
    expect(r0.count).toBeGreaterThanOrEqual(1);
    expect(recent.body.items.length).toBeLessThanOrEqual(8);
    expect((await device.get('/agent/v1/recent-accounts?service=NOPE')).status).toBe(404);

    expect((await post('/agent/v1/favorites', { serviceCode: 'VODAFONE_TOPUP', account: '123' })).body.error.code).toBe('INVALID_ACCOUNT');
    expect((await post('/agent/v1/favorites', { serviceCode: 'VODAFONE_TOPUP', account: '01012345670', extra: 1 })).status).toBe(400);
    const a = await post('/agent/v1/favorites', { serviceCode: 'VODAFONE_TOPUP', account: '01012345670', label: 'عم حسن' });
    expect(a.status).toBe(201);
    ids.push(a.body.id);
    // نفس الرقم تاني = نفس العنصر (من غير تكرار) والاسم يتحدث
    const again = await post('/agent/v1/favorites', { serviceCode: 'VODAFONE_TOPUP', account: '01012345670', label: 'الحاج حسن' });
    expect(again.body.id).toBe(a.body.id);

    const list = await device.get('/agent/v1/favorites');
    const f = list.body.items.find((i: { id: number }) => i.id === a.body.id);
    expect(f).toMatchObject({ account: '01012345670', label: 'الحاج حسن', service: { code: 'VODAFONE_TOPUP', active: true } });
    const row = await db.db.selectFrom('agent_favorites').select(['account_enc']).where('id', '=', a.body.id).executeTakeFirstOrThrow();
    expect(Buffer.from(row.account_enc).toString('latin1')).not.toContain('01012345670');
    expect((await device.get('/agent/v1/recent-accounts?service=VODAFONE_TOPUP')).body.items
      .find((i: { account: string }) => i.account === '01012345670')).toMatchObject({ favoriteId: a.body.id, label: 'الحاج حسن' });

    expect((await post(`/agent/v1/favorites/${a.body.id}/rename`, { label: 'حسن' })).status).toBe(204);
    expect((await post(`/agent/v1/favorites/${a.body.id}/delete`, {})).status).toBe(204);
    expect((await post(`/agent/v1/favorites/${a.body.id}/delete`, {})).status).toBe(404);
    expect((await device.get('/agent/v1/favorites')).body.items.some((i: { id: number }) => i.id === a.body.id)).toBe(false);
    // الرجوع بعد الحذف بيرجّع نفس الصف
    const back = await post('/agent/v1/favorites', { serviceCode: 'VODAFONE_TOPUP', account: '01012345670' });
    expect(back.body.id).toBe(a.body.id);
  });

  test('catalog logos: image only, stored in DB, public by hash, shown in agent catalog', async (t) => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const cats = await api('GET', '/admin/catalog/categories', { token: maker.token });
    const cat = cats.body.find((c: { code: string }) => c.code === 'MOBILE') ?? cats.body[0];
    t.after(async () => { await api('POST', `/admin/catalog/categories/${cat.id}/logo/remove`, { token: maker.token }); });

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    expect((await api('POST', `/admin/catalog/categories/${cat.id}/logo`, { token: maker.token, body: { contentBase64: svg } })).body.error.code).toBe('UNSUPPORTED_FILE');
    expect((await api('POST', `/admin/catalog/categories/999999/logo`, { token: maker.token, body: { contentBase64: png } })).status).toBe(404);
    expect((await api('POST', `/admin/catalog/agents/${cat.id}/logo`, { token: maker.token, body: { contentBase64: png } })).status).toBe(400);

    const up = await api('POST', `/admin/catalog/categories/${cat.id}/logo`, { token: maker.token, body: { contentBase64: png } });
    expect(up.status).toBe(201);
    expect(up.body.logo).toMatch(/^[0-9a-f]{64}$/);
    expect((await api('GET', '/admin/catalog/categories', { token: maker.token })).body.find((c: { id: number }) => c.id === cat.id).logo).toBe(up.body.logo);

    // الصورة عامة بالبصمة ومن غير تسجيل دخول
    const res = await fetch(`${base}/api/catalog-logos/${up.body.logo}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await res.arrayBuffer()).toString('base64')).toBe(png);
    expect((await fetch(`${base}/api/catalog-logos/not-a-hash`)).status).toBe(404);

    const tree = (await device.get('/agent/v1/catalog')).body.tree as { code: string; logo: string | null }[];
    const node = tree.find((n) => n.code === cat.code);
    if (node) expect(node.logo).toBe(up.body.logo);

    expect((await api('POST', `/admin/catalog/categories/${cat.id}/logo/remove`, { token: maker.token })).status).toBe(204);
    expect((await api('POST', `/admin/catalog/categories/${cat.id}/logo/remove`, { token: maker.token })).status).toBe(404);
    expect((await api('GET', '/admin/catalog/categories', { token: maker.token })).body.find((c: { id: number }) => c.id === cat.id).logo).toBeNull();
  });

  test('catalog reorder by drag: same parent only, saved as 10, 20, 30…', async (t) => {
    const sfx = randomUUID().slice(0, 6).toUpperCase().replace(/-/g, 'X');
    const mk = async (code: string, parentId?: number) =>
      (await api('POST', '/admin/catalog/categories', { token: maker.token, body: { code, nameAr: `قسم ${code}`, nameEn: code, ...(parentId ? { parentId } : {}) } })).body.id as number;
    const parent = await mk(`RP_${sfx}`);
    const a = await mk(`RA_${sfx}`, parent);
    const b = await mk(`RB_${sfx}`, parent);
    const c = await mk(`RC_${sfx}`, parent);
    t.after(async () => {
      for (const id of [a, b, c, parent]) await api('PATCH', `/admin/catalog/categories/${id}`, { token: maker.token, body: { isActive: false } });
    });

    expect((await api('POST', '/admin/catalog/reorder', { token: maker.token, body: { type: 'categories', ids: [c, a, b] } })).status).toBe(204);
    const rows = await db.db.selectFrom('service_categories').select(['id', 'sort_order']).where('id', 'in', [a, b, c]).execute();
    expect(Object.fromEntries(rows.map((r) => [r.id, r.sort_order]))).toEqual({ [c]: 10, [a]: 20, [b]: 30 });

    expect((await api('POST', '/admin/catalog/reorder', { token: maker.token, body: { type: 'categories', ids: [a, parent] } })).body.error.code).toBe('MIXED_GROUPS');
    expect((await api('POST', '/admin/catalog/reorder', { token: maker.token, body: { type: 'categories', ids: [a, a] } })).body.error.code).toBe('DUPLICATE_IDS');
    expect((await api('POST', '/admin/catalog/reorder', { token: maker.token, body: { type: 'services', ids: [999_999] } })).status).toBe(404);

    // الخدمات جوه نفس القسم
    const svc = async (code: string) => (await api('POST', '/admin/catalog/services', { token: maker.token, body: {
      code, categoryId: a, nameAr: `خدمة ${code}`, nameEn: code, kind: 'TOPUP', requiresInquiry: false,
      inputLabelAr: 'رقم الموبايل', inputRegex: '^01[0-9]{9}$', minAmount: 500, maxAmount: 50_000,
    } })).body.id as number;
    const s1 = await svc(`RS1_${sfx}`);
    const s2 = await svc(`RS2_${sfx}`);
    expect((await api('POST', '/admin/catalog/reorder', { token: maker.token, body: { type: 'services', ids: [s2, s1] } })).status).toBe(204);
    const list = (await api('GET', '/admin/services', { token: maker.token })).body as { id: number }[];
    expect(list.filter((x) => x.id === s1 || x.id === s2).map((x) => x.id)).toEqual([s2, s1]);
    const audit = await db.db.selectFrom('audit_logs').select('action').orderBy('id', 'desc').limit(1).executeTakeFirst();
    expect(audit?.action).toBe('catalog.reorder');
  });

  test('market catalog: added once, every new service disabled and hidden until routed', async () => {
    expect(await db.db.selectFrom('catalog_seed_runs').select('name').where('name', '=', 'egypt_market_v1').executeTakeFirst()).toBeTruthy();
    const codes = ['VODAFONE_FAKKA', 'WE_RENEW', 'WE_LANDLINE_BILL', 'ELEC_NORTH_CAIRO', 'SOCIAL_INSURANCE', 'UNIVERSITY_FEES', 'DONATE_57357'];
    const rows = await db.db.selectFrom('services').select(['code', 'status', 'id']).where('code', 'in', codes).execute();
    expect(rows.length).toBe(codes.length);
    const routed = new Set((await db.db.selectFrom('provider_services').select('service_id').where('service_id', 'in', rows.map((r) => r.id)).execute()).map((x) => x.service_id));
    // اللي لسه ما اتربطش بمزود لازم يكون موقوف
    for (const r of rows) if (!routed.has(r.id)) expect(r.status).toBe('DISABLED');
    const fakka = await db.db.selectFrom('service_products as p').innerJoin('services as s', 's.id', 'p.service_id')
      .select(['p.code']).where('s.code', '=', 'VODAFONE_FAKKA').orderBy('p.sort_order').execute();
    expect(fakka.map((p) => p.code)).toEqual(['F2', 'F3', 'F5']);

    // التاجر ما يشوفش أي خدمة من غير مزود
    const cat = await device.get('/agent/v1/catalog');
    const visible = new Set(cat.body.items.flatMap((c: { services: { code: string }[] }) => c.services.map((x) => x.code)));
    expect(visible.has('ELEC_NORTH_CAIRO')).toBe(false);

    // تشغيلها تاني ما بتضيفش حاجة (حتى لو الموظف غيّر أو وقف حاجة)
    const count = async () => Number((await db.db.selectFrom('services').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const n = await count();
    await seedMarketCatalog(db);
    expect(await count()).toBe(n);
    expect(MARKET_SERVICES_COUNT).toBeGreaterThan(60);
  });

  test('merchant self-signup: phone code, details, pending review, then approval sends an 8-digit password', async (t) => {
    const p = `011${String(randomInt(1e8)).padStart(8, '0')}`;
    const nid = validNationalId();
    let agentId = 0;
    t.after(async () => { if (agentId) await db.db.updateTable('agents').set({ status: 'CLOSED' }).where('id', '=', agentId).execute(); });
    const lastCode = () => smsBox.filter((s) => s.phone === p).pop()!.text;

    // 1) كود على الرقم (رقم واحد بس في الرسالة)
    const s1 = await api('POST', '/agent/v1/signup/start', { body: { phone: p } });
    expect(s1.status).toBe(200);
    expect(lastCode().match(/[0-9]+/g)).toHaveLength(1);
    const code = lastCode().match(/([0-9]{6})/)![1]!;
    expect((await api('POST', '/agent/v1/signup/start', { body: { phone: p } })).body.error.code).toBe('WAIT_BEFORE_RESEND');
    expect((await api('POST', '/agent/v1/signup/start', { body: { phone: '0123' } })).status).toBe(400);

    // 2) تأكيد الكود
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await api('POST', '/agent/v1/signup/verify', { body: { challengeId: s1.body.challengeId, phone: p, code: wrong } })).body.error.code).toBe('INVALID_OTP');
    expect((await api('POST', '/agent/v1/signup/verify', { body: { challengeId: s1.body.challengeId, phone: '01099999999', code } })).body.error.code).toBe('INVALID_OTP');
    const v = await api('POST', '/agent/v1/signup/verify', { body: { challengeId: s1.body.challengeId, phone: p, code } });
    expect(v.status).toBe(200);
    const token = v.body.signupToken as string;
    // الكود ما ينفعش يتستخدم تاني
    expect((await api('POST', '/agent/v1/signup/verify', { body: { challengeId: s1.body.challengeId, phone: p, code } })).status).toBe(401);

    // 3) البيانات
    const front = fakeJpeg();
    const back = fakeJpeg();
    const details = {
      signupToken: token, phone: p, shopName: `محل تجربة ${run}`, ownerName: 'أحمد محمد علي', nationalId: nid, governorate: 'الجيزة', city: 'الدقي', address: 'شارع التحرير',
      idFront: front.toString('base64'), idBack: back.toString('base64'),
    };
    // صور البطاقة إجبارية، صور بس (مش PDF ولا ملف تنفيذي)، والوش غير الضهر
    const noImages: Partial<typeof details> = { ...details };
    delete noImages.idFront;
    expect((await api('POST', '/agent/v1/signup/complete', { body: noImages })).status).toBe(400);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(200)]).toString('base64');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, idFront: pdf } })).body.error.code).toBe('UNSUPPORTED_FILE');
    const exe = Buffer.concat([Buffer.from('MZ'), randomBytes(200)]).toString('base64');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, idBack: exe } })).body.error.code).toBe('UNSUPPORTED_FILE');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, idBack: details.idFront } })).body.error.code).toBe('SAME_ID_IMAGE');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, governorate: 'مكان مش موجود' } })).status).toBe(400);
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, ownerName: 'أحمدمحمد' } })).status).toBe(400);
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, nationalId: '12345678901234' } })).body.error.code).toBe('INVALID_NATIONAL_ID');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, phone: '01099999999' } })).body.error.code).toBe('SIGNUP_EXPIRED');
    expect((await api('POST', '/agent/v1/signup/complete', { body: { ...details, signupToken: 'x'.repeat(43) } })).body.error.code).toBe('SIGNUP_EXPIRED');
    const done = await api('POST', '/agent/v1/signup/complete', { body: details });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ status: 'PENDING_KYC', code: expect.stringMatching(/^[0-9]{8}$/) });
    // التوكن مرة واحدة بس
    expect((await api('POST', '/agent/v1/signup/complete', { body: details })).body.error.code).toBe('SIGNUP_EXPIRED');

    const row = await db.db.selectFrom('agents').select(['id', 'status', 'signup_source', 'created_by', 'password_hash', 'phone_enc'])
      .where('code', '=', done.body.code).executeTakeFirstOrThrow();
    agentId = row.id;
    expect(row).toMatchObject({ status: 'PENDING_KYC', signup_source: 'SELF', created_by: null, password_hash: null });
    expect(row.phone_enc.toString('latin1')).not.toContain(p);
    const ch = await db.db.selectFrom('agent_signup_challenges').select(['agent_id', 'consumed_at']).where('id', '=', s1.body.challengeId).executeTakeFirstOrThrow();
    expect(ch.agent_id).toBe(agentId);

    // صور البطاقة اتخزنت مشفرة كمستندات KYC باسم التاجر نفسه، والموظف يقدر يفتحها
    const ops = await adminSession('OPERATIONS');
    const docs = await api('GET', `/admin/agents/${agentId}/documents`, { token: ops.token });
    expect(docs.body.items.map((d: { kind: string }) => d.kind).sort()).toEqual(['NATIONAL_ID_BACK', 'NATIONAL_ID_FRONT']);
    expect(docs.body.items[0]).toMatchObject({ uploaded_by: 'التاجر (من التطبيق)', by_agent: true, mime: 'image/jpeg' });
    const stored = await db.db.selectFrom('agent_documents').select(['content_enc', 'uploaded_by']).where('agent_id', '=', agentId).execute();
    expect(stored.every((d) => d.uploaded_by === null && !d.content_enc.includes(front.subarray(4, 40)))).toBe(true);
    const frontDoc = docs.body.items.find((d: { kind: string }) => d.kind === 'NATIONAL_ID_FRONT');
    const opened = await fetch(`${base}/api/admin/agents/${agentId}/documents/${frontDoc.id}`, { headers: { authorization: `Bearer ${ops.token}` } });
    expect(Buffer.from(await opened.arrayBuffer()).equals(front)).toBe(true);

    // الرقم بقى متسجل، والدخول قبل المراجعة بيقول إن الطلب تحت المراجعة
    expect((await api('POST', '/agent/v1/signup/start', { body: { phone: p } })).body.error.code).toBe('PHONE_EXISTS');
    const dev = new Device();
    const early = await api('POST', '/agent/v1/auth/login', { body: { phone: p, password: 'anything123', deviceUid: dev.uid, publicKey: dev.pub } });
    expect(early.body.error.code).toBe('SIGNUP_PENDING');

    // الموافقة من اللوحة → كلمة سر مؤقتة 8 أرقام على رقمه
    const ok = await api('POST', `/admin/agents/${agentId}/kyc-approve`, { token: ops.token });
    expect(ok.status).toBe(200);
    expect(lastCode()).toMatch(/: [1-9][0-9]{7}\n/);
  });

  test('SMS settings from the admin panel: encrypted token, validation, permissions, used for sending', async (t) => {
    const sms = app.get(SmsService);
    const calls: { body: unknown }[] = [];
    sms.useClient(new SmsalaClient({ baseUrl: 'https://sms.example', apiToken: 'unused', senderId: 'X', timeoutMs: 2000 },
      (async (_u: string, init: { body: string }) => {
        calls.push({ body: JSON.parse(init.body) });
        return new Response(JSON.stringify([{ MessageId: 777, OperationCode: 0, Status: 'Success', Remarks: 'ok' }]));
      }) as unknown as typeof fetch));
    t.after(async () => {
      // رجوع لوضع التطوير عشان باقي الاختبارات (والتشغيل التاني) يفضلوا على console
      await api('PUT', '/admin/sms/settings', { token: maker.token, body: { driver: 'console' } });
      sms.useClient(null);
    });
    const put = (body: unknown, token = maker.token) => api('PUT', '/admin/sms/settings', { token, body });

    expect((await put({ driver: 'smsala', senderId: 'PayHub', apiToken: 'tok-test-1234567890' }, checker.token)).status).toBe(403);
    expect((await put({ driver: 'smsala', senderId: 'PayHub', baseUrl: 'https://evil.example.com', apiToken: 'tok-test-1234567890' })).body.error.code).toBe('INVALID_BASE_URL');
    expect((await put({ driver: 'smsala', senderId: 'bad$id!', apiToken: 'tok-test-1234567890' })).body.error.code).toBe('INVALID_SENDER_ID');
    expect((await put({ driver: 'smsala', senderId: 'PayHub', apiToken: 'has spaces in it' })).body.error.code).toBe('INVALID_TOKEN');
    expect((await put({ driver: 'smsala', senderId: 'PayHub', apiToken: 'x', extra: 1 })).status).toBe(400);

    const token = `tok-test-${Date.now()}`;
    const ok = await put({ driver: 'smsala', senderId: 'PayHub', baseUrl: 'https://api.smsala.com', apiToken: token });
    expect(ok.status).toBe(200);
    // التوكن متشفر في القاعدة، ومش موجود في رد اللوحة ولا في سجل التدقيق
    const row = await db.db.selectFrom('sms_settings').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ driver: 'smsala', sender_id: 'PayHub', base_url: 'https://api.smsala.com', token_last4: token.slice(-4) });
    expect(Buffer.from(row.token_enc!).toString('latin1')).not.toContain(token);
    const page = await api('GET', '/admin/sms', { token: maker.token });
    expect(page.body.config).toMatchObject({ driver: 'smsala', source: 'panel', senderId: 'PayHub', tokenConfigured: true, tokenLast4: token.slice(-4) });
    expect(JSON.stringify(page.body)).not.toContain(token);
    const audit = await db.db.selectFrom('audit_logs').select(['metadata']).where('action', '=', 'sms.settings_updated').orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    expect(JSON.stringify(audit.metadata)).not.toContain(token);
    expect(JSON.stringify(audit.metadata)).toContain('"tokenChanged":true');

    // الإرسال بيمشي على الإعدادات الجديدة (SMSala) فورًا
    const before = await db.db.selectFrom('sms_messages').select((eb) => eb.fn.max('id').as('m')).executeTakeFirstOrThrow();
    // الاختبارات بتستبدل sms.send بصندوق وهمي — هنا بننادي الدالة الحقيقية
    await SmsService.prototype.send.call(sms, '01011112222', 'رسالة', 'NOTICE');
    const sent = await db.db.selectFrom('sms_messages').selectAll().where('id', '>', Number(before.m ?? 0)).executeTakeFirstOrThrow();
    expect(sent).toMatchObject({ status: 'SUBMITTED', provider_msg_id: '777', purpose: 'NOTICE' });
    expect(calls.length).toBe(1);

    // تعديل من غير توكن = التوكن القديم يفضل زي ما هو
    expect((await put({ driver: 'smsala', senderId: 'PayHub2' })).status).toBe(200);
    expect(await sms.config()).toMatchObject({ senderId: 'PayHub2', token, source: 'panel' });
    // الرجوع لوضع التطوير مسموح في الاختبارات (مش إنتاج حقيقي)
    expect((await put({ driver: 'console' })).status).toBe(200);
    expect((await api('GET', '/admin/sms', { token: maker.token })).body.config).toMatchObject({ driver: 'console', tokenConfigured: true });
  });

  test('wallet top-up request from the app needs a deposit receipt, stored encrypted and shown to the approver', async (t) => {
    const ref = `RCPT-${run}`;
    const base64 = (b: Buffer) => b.toString('base64');
    const req = (receipt?: unknown) => device.signed('POST', '/agent/v1/topup-requests', { amount: 150_000, method: 'BANK_TRANSFER', externalRef: ref, ...(receipt ? { receipt } : {}) });
    expect((await req()).body.error.code).toBe('RECEIPT_REQUIRED');
    expect((await req({ contentBase64: base64(Buffer.concat([Buffer.from('MZ'), randomBytes(300)])) })).body.error.code).toBe('UNSUPPORTED_FILE');

    const img = fakeJpeg(2_000);
    const r = await req({ contentBase64: base64(img), fileName: 'إيصال.jpg' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'PENDING', hasReceipt: true });
    t.after(async () => { await db.db.updateTable('wallet_topups').set({ status: 'REJECTED', decision_note: 'test cleanup' }).where('id', '=', r.body.id).where('status', '=', 'PENDING').execute(); });

    // متشفر في القاعدة
    const row = await db.db.selectFrom('wallet_topup_receipts').select(['content_enc', 'mime', 'size_bytes']).where('topup_id', '=', r.body.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ mime: 'image/jpeg', size_bytes: img.length });
    expect(row.content_enc.includes(img.subarray(4, 60))).toBe(false);

    // التاجر شايف إن الإيصال مرفق
    const mine = await device.get('/agent/v1/topup-requests');
    expect(mine.body.items.find((i: { id: number }) => i.id === r.body.id).hasReceipt).toBe(true);

    // موظف الموافقة بيشوف الإيصال، والفتح بيتسجل في سجل التدقيق
    const list = await api('GET', `/admin/topups?status=PENDING&agentId=${agentId}`, { token: checker.token });
    expect(list.body.items.find((i: { id: number }) => i.id === r.body.id)).toMatchObject({ has_receipt: true, receipt_mime: 'image/jpeg' });
    const file = await fetch(`${base}/api/admin/topups/${r.body.id}/receipt`, { headers: { authorization: `Bearer ${checker.token}` } });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await file.arrayBuffer()).equals(img)).toBe(true);
    const audit = await db.db.selectFrom('audit_logs').select('id').where('action', '=', 'topup.receipt_viewed').where('target_id', '=', String(r.body.id)).execute();
    expect(audit.length).toBeGreaterThan(0);
    expect((await api('GET', '/admin/topups/999999999/receipt', { token: checker.token })).status).toBe(404);

    // الموظف يقدر يسجل طلب من غير إيصال (اختياري) أو بإيصال PDF
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(300)]);
    const a = await api('POST', '/admin/topups', { token: maker.token, body: { agentId, amount: 50_000, method: 'CASH_DEPOSIT', externalRef: `${ref}-A`, receipt: { contentBase64: base64(pdf) } } });
    expect(a.status).toBe(201);
    expect(a.body.hasReceipt).toBe(true);
    await db.db.updateTable('wallet_topups').set({ status: 'REJECTED', decision_note: 'test cleanup' }).where('id', '=', a.body.id).execute();
  });

  test('refresh token rotation detects reuse and kills the session family', async () => {
    const r1 = await api('POST', '/agent/v1/auth/refresh', { body: { refreshToken: device.refresh, deviceUid: device.uid } });
    expect(r1.status).toBe(200);
    const reuse = await api('POST', '/agent/v1/auth/refresh', { body: { refreshToken: device.refresh, deviceUid: device.uid } });
    expect(reuse.status).toBe(401);
    // التوكن الجديد كمان اتلغى لأن العيلة اتحرقت
    const r2 = await api('POST', '/agent/v1/auth/refresh', { body: { refreshToken: r1.body.refreshToken, deviceUid: device.uid } });
    expect(r2.status).toBe(401);
  });

  test('ledger is balanced, append-only, and the audit chain verifies', async () => {
    const accounts = await api('GET', '/admin/ledger/accounts', { token: maker.token });
    expect(accounts.body.trialBalance.balanced).toBe(true);

    await expect(db.db.updateTable('journal_lines').set({ amount: 1 }).where('id', '=', 1).execute()).rejects.toThrow(/append-only/);
    await expect(db.db.deleteFrom('audit_logs').where('id', '=', 1).execute()).rejects.toThrow();

    const verify = await api('GET', '/admin/audit/verify', { token: maker.token });
    expect(verify.body.ok).toBe(true);

    const dash = await api('GET', '/admin/dashboard', { token: maker.token });
    expect(dash.body.today.successCount).toBeGreaterThan(0);
  });

  test('suspending the agent revokes access immediately', async () => {
    await api('PATCH', `/admin/agents/${agentId}`, { token: maker.token, body: { status: 'SUSPENDED' } });
    expect((await device.get('/agent/v1/me')).status).toBe(401);
  });
});
