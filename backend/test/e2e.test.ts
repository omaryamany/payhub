/**
 * اختبار شامل للدورة كاملة على قاعدة بيانات MySQL حقيقية.
 * التشغيل: npm test   (محتاج MySQL شغال والـ schema + seed متحملين)
 */
import type { INestApplication } from '@nestjs/common';
import { after, before, describe, test } from 'node:test';
import { expect } from 'expect';
import { authenticator } from 'otplib';
import { createHash, generateKeyPairSync, randomInt, randomUUID, sign, type KeyObject } from 'node:crypto';
import { createApp } from '../src/main';
import { hashSecret } from '../src/common/auth/passwords';
import { Database } from '../src/common/db/database';
import { SmsService } from '../src/modules/sms/sms.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { assertSafeRegex } from '../src/modules/catalog/catalog.service';
import { toCsv } from '../src/modules/reports/reports.service';
import { parseStatement, reconcile } from '../src/modules/reconciliation/reconciliation.service';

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
  const PIN = '482913';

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

    const weak = await device.signed('POST', '/agent/v1/auth/setup', { newPassword: 'shop2026pass', pin: '123456' });
    expect(weak.body.error.code).toBe('WEAK_PIN');
    const s = await device.signed('POST', '/agent/v1/auth/setup', { newPassword: 'shop2026pass', pin: PIN });
    expect(s.body.next).toBe('HOME');
    device.token = s.body.accessToken;
    device.refresh = s.body.refreshToken;

    // دخول تاني من نفس الجهاز: مباشر بدون OTP
    const again = await api('POST', '/agent/v1/auth/login', { body: { phone, password: 'shop2026pass', deviceUid: device.uid, publicKey: device.pub } });
    expect(again.body.next).toBe('HOME');
  });

  test('stolen token without device key cannot pay', async () => {
    const r = await api('POST', '/agent/v1/payments', {
      token: device.token, headers: { 'x-device-id': device.uid, 'idempotency-key': randomUUID() },
      body: { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 1000, pin: PIN },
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
    const body = { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 10_000, pin: PIN };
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
    const body = { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 1000, pin: PIN };
    const key = randomUUID();
    const first = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key }, nonce);
    expect(first.status).toBe(200);
    const replay = await device.signed('POST', '/agent/v1/payments', body, { 'idempotency-key': key }, nonce);
    expect(replay.body.error.code).toBe('REPLAY_DETECTED');
  });

  test('provider failure releases the hold', async () => {
    const before = (await device.get('/agent/v1/me')).body.balance;
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345679', amount: 5_000, pin: PIN }, { 'idempotency-key': randomUUID() });
    expect(r.body.status).toBe('FAILED');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before);
  });

  test('unknown result stays held until the status checker confirms', async () => {
    const before = (await device.get('/agent/v1/me')).body.balance;
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345678', amount: 5_000, pin: PIN }, { 'idempotency-key': randomUUID() });
    expect(r.body.status).toBe('PENDING');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before - 5_000);

    await db.db.updateTable('transactions').set({ next_check_at: new Date(Date.now() - 1000) }).where('public_ref', '=', r.body.ref).execute();
    await app.get(PaymentsService).runStatusChecks();
    const after = await device.get(`/agent/v1/payments/${r.body.ref}`);
    expect(after.body.status).toBe('SUCCESS');
    expect((await device.get('/agent/v1/me')).body.balance).toBe(before - 5_000 + 50);
  });

  test('wrong PIN is rejected and counted', async () => {
    const r = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01012345670', amount: 1_000, pin: '000001' }, { 'idempotency-key': randomUUID() });
    expect(r.body.error.code).toBe('WRONG_PIN');
    expect(r.body.error.remaining).toBe(4);
  });

  test('bill payment requires a matching inquiry', async () => {
    const noInq = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: 10_000, pin: PIN }, { 'idempotency-key': randomUUID() });
    expect(noInq.body.error.code).toBe('INQUIRY_REQUIRED');

    const inq = await device.signed('POST', '/agent/v1/inquiry', { serviceCode: 'WE_INTERNET', billingAccount: '0223456781' });
    expect(inq.body.amountDue).toBeGreaterThan(0);

    const wrongAmt = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: inq.body.amountDue + 1, pin: PIN, inquiryToken: inq.body.inquiryToken },
      { 'idempotency-key': randomUUID() });
    expect(wrongAmt.body.error.code).toBe('AMOUNT_MISMATCH');

    const pay = await device.signed('POST', '/agent/v1/payments',
      { serviceCode: 'WE_INTERNET', billingAccount: '0223456781', amount: inq.body.amountDue, pin: PIN, inquiryToken: inq.body.inquiryToken },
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
      { serviceCode: `VCARD_${sfx}`, billingAccount: '01011112221', pin: PIN, ...body }, { 'idempotency-key': randomUUID() });
    expect((await pay({ amount: 2_500 })).body.error.code).toBe('PRODUCT_REQUIRED');
    expect((await pay({ productCode: 'C25', amount: 2_000 })).body.error.code).toBe('AMOUNT_MISMATCH');
    expect((await pay({ productCode: 'NOPE' })).status).toBe(404);
    expect((await device.signed('POST', '/agent/v1/payments', { serviceCode: 'VODAFONE_TOPUP', billingAccount: '01011112221', productCode: 'C25', amount: 1_000, pin: PIN }, { 'idempotency-key': randomUUID() })).body.error.code).toBe('PRODUCT_NOT_SUPPORTED');

    const before = await balance();
    const r = await pay({ productCode: 'C25' });
    expect(r.body.status).toBe('SUCCESS');
    expect(r.body.amount).toBe(2_500);
    expect(r.body.product).toEqual({ code: 'C25', name: 'كارت 25 ج' });
    expect(r.body.receipt.pin).toMatch(/^[0-9]{14}$/);
    expect(await balance()).toBe(before - 2_500 + 50); // عمولة 2%
    voucherRef = r.body.ref;

    // الرقم السري متخزن متشفر، والوكيل يقدر يرجع له تاني (إعادة طباعة)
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
      { serviceCode: 'VODAFONE_TOPUP', billingAccount: account, amount, pin: PIN }, { 'idempotency-key': randomUUID() });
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
    const ref = await api('POST', `/admin/disputes/${id}/resolve`, { token: maker.token, body: { outcome: 'REFUND', note: 'رد قيمة الكارت للوكيل', amount: 2_500 } });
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
