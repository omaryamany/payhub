import { Logger } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashSecret } from './common/auth/passwords';
import { CryptoService, mask } from './common/crypto/crypto.service';
import type { Database, Trx } from './common/db/database';
import { cairoDayStartUtc } from './common/time';
import { agentWalletCode, LedgerService, providerFloatCode, SYS } from './modules/ledger/ledger.service';

/**
 * بيانات تجريبية للعرض (DEMO_MODE بس — ممنوع على الإنتاج الحقيقي):
 *  - خدمات إضافية (غاز، مياه، فواتير موبايل، كروت ألعاب) على المزود التجريبي
 *  - محل تجريبي جاهز "سوبر ماركت النور" بتاريخ عمليات واقعي لآخر 14 يوم
 *    (كل عملية متقيدة في الدفاتر بنفس قيود العملية الحقيقية، فالحسابات بتفضل متزنة)
 *  - طلب شحن محفظة معلق عشان يبان في التطبيق ولوحة الإدارة
 * آمنة لو اتنادت أكتر من مرة: لو المحل موجود ما بتعملش حاجة.
 */
export const DEMO_SHOP = {
  phone: '01001234567',
  password: 'Noor2026shop',
  pin: '471903',
  shopName: 'سوبر ماركت النور',
};

const EXTRA_CATEGORIES = [
  { code: 'CARDS', name_ar: 'كروت وألعاب', name_en: 'Cards & games', icon: 'card', sort_order: 4 },
];

const EXTRA_SERVICES = [
  { code: 'VODAFONE_BILL', cat: 'BILLS', name_ar: 'فاتورة فودافون', name_en: 'Vodafone bill', kind: 'BILL', inquiry: true, label: 'رقم الموبايل', re: '^010[0-9]{8}$', min: 100, max: 2_000_000, pbp: 0, pfix: 200, abp: 0, afix: 100 },
  { code: 'ORANGE_BILL', cat: 'BILLS', name_ar: 'فاتورة أورنج', name_en: 'Orange bill', kind: 'BILL', inquiry: true, label: 'رقم الموبايل', re: '^012[0-9]{8}$', min: 100, max: 2_000_000, pbp: 0, pfix: 200, abp: 0, afix: 100 },
  { code: 'GAS_BILL', cat: 'UTILITIES', name_ar: 'فاتورة غاز طبيعي', name_en: 'Natural gas bill', kind: 'BILL', inquiry: true, label: 'رقم العميل', re: '^[0-9]{8,12}$', min: 100, max: 2_000_000, pbp: 0, pfix: 200, abp: 0, afix: 100 },
  { code: 'WATER_BILL', cat: 'UTILITIES', name_ar: 'فاتورة مياه', name_en: 'Water bill', kind: 'BILL', inquiry: true, label: 'رقم الحساب', re: '^[0-9]{8,12}$', min: 100, max: 2_000_000, pbp: 0, pfix: 200, abp: 0, afix: 100 },
  { code: 'GAME_CARD', cat: 'CARDS', name_ar: 'كارت ألعاب (تجريبي)', name_en: 'Game card (demo)', kind: 'VOUCHER', inquiry: false, label: 'موبايل العميل', re: '^01[0125][0-9]{8}$', min: 5_000, max: 100_000, pbp: 300, pfix: 0, abp: 200, afix: 0 },
  { code: 'APP_STORE_CARD', cat: 'CARDS', name_ar: 'كارت متجر تطبيقات (تجريبي)', name_en: 'App store card (demo)', kind: 'VOUCHER', inquiry: false, label: 'موبايل العميل', re: '^01[0125][0-9]{8}$', min: 5_000, max: 100_000, pbp: 300, pfix: 0, abp: 200, afix: 0 },
] as const;

/** مولد أرقام عشوائية ثابت (نفس البيانات كل مرة) */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function newRef() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = 'TX';
  for (const b of randomBytes(14)) s += alphabet[b % alphabet.length];
  return s;
}

export async function seedDemo(database: Database, crypto: CryptoService, ledger: LedgerService): Promise<boolean> {
  const log = new Logger('DemoSeed');
  const db = database.db;
  const phoneHash = crypto.blindIndex(DEMO_SHOP.phone, 'agents.phone');
  if (await db.selectFrom('agents').select('id').where('phone_hash', '=', phoneHash).executeTakeFirst()) return false;

  const admin = await db.selectFrom('admin_users as u').innerJoin('roles as r', 'r.id', 'u.role_id')
    .select('u.id').where('r.code', '=', 'SUPER_ADMIN').orderBy('u.id').limit(1).executeTakeFirst();
  if (!admin) { log.warn('Demo seed skipped: no admin yet'); return false; }

  // ---------------------------------------------------------- catalog
  for (const c of EXTRA_CATEGORIES) {
    const exists = await db.selectFrom('service_categories').select('id').where('code', '=', c.code).executeTakeFirst();
    if (!exists) await db.insertInto('service_categories').values({ ...c, is_active: true }).execute();
  }
  const cats = new Map((await db.selectFrom('service_categories').select(['id', 'code']).execute()).map((c) => [c.code, c.id]));
  const tiers = await db.selectFrom('commission_tiers').select('id').execute();
  for (const [i, s] of EXTRA_SERVICES.entries()) {
    if (await db.selectFrom('services').select('id').where('code', '=', s.code).executeTakeFirst()) continue;
    const catId = cats.get(s.cat);
    if (!catId) continue;
    const r = await db.insertInto('services').values({
      code: s.code, category_id: catId, name_ar: s.name_ar, name_en: s.name_en, kind: s.kind, requires_inquiry: s.inquiry,
      input_label_ar: s.label, input_regex: s.re, min_amount: s.min, max_amount: s.max, customer_fee: 0, status: 'ACTIVE', sort_order: 10 + i,
    }).executeTakeFirstOrThrow();
    const sid = Number(r.insertId);
    await db.insertInto('provider_services').values({
      provider_id: 1, service_id: sid, provider_service_code: `M-${s.code}`, commission_bp: s.pbp, commission_fixed: s.pfix, priority: 10, status: 'ACTIVE',
    }).execute();
    for (const t of tiers) {
      await db.insertInto('tier_commissions').values({ tier_id: t.id, service_id: sid, agent_bp: s.abp, agent_fixed: s.afix }).execute();
    }
  }

  // ---------------------------------------------------------- history plan
  const services = await db.selectFrom('services as s')
    .innerJoin('provider_services as ps', (j) => j.onRef('ps.service_id', '=', 's.id').on('ps.provider_id', '=', 1))
    .leftJoin('tier_commissions as tc', (j) => j.onRef('tc.service_id', '=', 's.id').on('tc.tier_id', '=', 1))
    .select(['s.id', 's.code', 's.kind', 'ps.commission_bp', 'ps.commission_fixed', 'tc.agent_bp', 'tc.agent_fixed'])
    .where('s.status', '=', 'ACTIVE').execute();
  const byCode = new Map(services.map((s) => [s.code, s]));
  // الوزن = قد إيه الخدمة منتشرة في محل حقيقي
  const weighted: [string, number][] = ([
    ['VODAFONE_TOPUP', 30], ['ORANGE_TOPUP', 14], ['ETISALAT_TOPUP', 12], ['WE_TOPUP', 8], ['ELECTRICITY_BILL', 8],
    ['WE_INTERNET', 6], ['VODAFONE_BILL', 5], ['GAS_BILL', 4], ['WATER_BILL', 3], ['GAME_CARD', 3], ['ORANGE_BILL', 3],
  ] as [string, number][]).filter(([c]) => byCode.has(c));
  const totalW = weighted.reduce((a, [, w]) => a + w, 0);
  const rand = rng(20261216);
  const pick = () => { let x = rand() * totalW; for (const [c, w] of weighted) { x -= w; if (x <= 0) return c; } return weighted[0]![0]; };
  const prefixes: Record<string, string> = { VODAFONE: '010', ETISALAT: '011', ORANGE: '012', WE_TOPUP: '015' };
  const account = (code: string) => {
    const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join('');
    if (code === 'WE_INTERNET') return `02${digits(8)}`.replace(/9$/, '1');
    if (['ELECTRICITY_BILL', 'GAS_BILL', 'WATER_BILL'].includes(code)) return `${digits(11)}`.replace(/[789]$/, '3');
    if (code === 'GAME_CARD') return `010${digits(8)}`.replace(/[789]$/, '2');
    const p = Object.entries(prefixes).find(([k]) => code.startsWith(k))?.[1] ?? '010';
    return `${p}${digits(8)}`.replace(/[789]$/, '4');
  };
  const amountFor = (code: string, kind: string) => {
    if (kind === 'BILL') return (60 + Math.floor(rand() * 400)) * 100;
    if (code === 'GAME_CARD') return [5_000, 10_000, 20_000][Math.floor(rand() * 3)]!;
    return [1_000, 1_500, 2_000, 2_500, 3_000, 5_000, 10_000][Math.floor(rand() * 7)]!;
  };

  const now = Date.now();
  const todayStart = cairoDayStartUtc().getTime();
  type Planned = { at: Date; code: string; amount: number; acc: string; ok: boolean };
  const plan: Planned[] = [];
  for (let d = 13; d >= 0; d--) {
    const dayStart = todayStart - d * 86_400_000;
    const n = d === 0 ? 6 : 5 + Math.floor(rand() * 7);
    const times: number[] = [];
    for (let i = 0; i < n; i++) times.push(dayStart + (9 + rand() * 13.5) * 3_600_000); // 9 الصبح لـ 10:30 بالليل (القاهرة)
    times.sort((a, b) => a - b);
    for (const t of times) {
      if (t > now - 60_000) continue;
      const code = pick();
      const svc = byCode.get(code)!;
      plan.push({ at: new Date(t), code, amount: amountFor(code, svc.kind), acc: account(code), ok: rand() > 0.07 });
    }
  }

  // ---------------------------------------------------------- shop + history (transaction واحدة)
  const firstAt = new Date(todayStart - 14 * 86_400_000 + 9.5 * 3_600_000);
  const passwordHash = await hashSecret(DEMO_SHOP.password);
  const pinHash = await hashSecret(DEMO_SHOP.pin);

  await database.tx(async (trx: Trx) => {
    let code = '';
    for (let i = 0; i < 5 && !code; i++) {
      const c = String(10_000_000 + Math.floor(Math.random() * 90_000_000));
      if (!(await trx.selectFrom('agents').select('id').where('code', '=', c).executeTakeFirst())) code = c;
    }
    const nid = '28801011234567';
    const ins = await trx.insertInto('agents').values({
      code, shop_name: DEMO_SHOP.shopName,
      owner_name_enc: crypto.encrypt('محمود عبد الرحمن (تجريبي)', 'agents.owner_name'),
      national_id_enc: crypto.encrypt(nid, 'agents.national_id'),
      national_id_hash: crypto.blindIndex(`DEMO-${nid}`, 'agents.national_id'),
      phone_enc: crypto.encrypt(DEMO_SHOP.phone, 'agents.phone'), phone_hash: phoneHash, phone_last4: DEMO_SHOP.phone.slice(-4),
      address_enc: crypto.encrypt('شارع الجمهورية - بجوار المسجد الكبير', 'agents.address'), commercial_reg_enc: null,
      governorate: 'الجيزة', city: 'الدقي', tier_id: 1, status: 'ACTIVE', kyc_reviewed_by: admin.id, kyc_reviewed_at: firstAt,
      daily_limit: 5_000_000, per_txn_limit: 500_000, password_hash: passwordHash, pin_hash: pinHash, max_devices: 5,
      created_by: admin.id, created_at: firstAt,
    }).executeTakeFirstOrThrow();
    const agentId = Number(ins.insertId);
    await ledger.createAgentWallet(trx, agentId, DEMO_SHOP.shopName);
    const dev = await trx.insertInto('agent_devices').values({
      agent_id: agentId, device_uid: randomUUID(), public_key: 'demo-history-device-no-key',
      model: 'جهاز سابق (بيانات تجريبية)', os_version: null, app_version: null, status: 'REVOKED',
      approved_at: firstAt, revoked_at: new Date(), revoked_reason: 'DEMO_HISTORY', last_seen_at: null, last_ip: null,
    }).executeTakeFirstOrThrow();
    const deviceId = Number(dev.insertId);

    const ids = {
      wallet: await ledger.accountId(trx, agentWalletCode(agentId)), bank: await ledger.accountId(trx, SYS.BANK),
      hold: await ledger.accountId(trx, SYS.HOLD), income: await ledger.accountId(trx, SYS.COMMISSION_INCOME),
      expense: await ledger.accountId(trx, SYS.AGENT_COMMISSION_EXPENSE), float: await ledger.accountId(trx, providerFloatCode(1)),
    };

    // تمويل المزود التجريبي عشان العمليات الجديدة تعدي
    const f = await trx.insertInto('provider_fundings').values({
      provider_id: 1, amount: 200_000_00, external_ref: `DEMO-FLOAT-${code}`, notes: 'تمويل بيانات تجريبية', status: 'APPROVED',
      requested_by: admin.id, decided_by: admin.id, decided_at: firstAt, created_at: firstAt,
    }).executeTakeFirstOrThrow();
    await ledger.post(trx, {
      type: 'PROVIDER_FUNDING', referenceType: 'provider_funding', referenceId: Number(f.insertId), at: firstAt,
      description: 'تمويل رصيد مزود - بيانات تجريبية', actorType: 'SYSTEM',
      lines: [{ accountId: ids.float, direction: 'D', amount: 200_000_00 }, { accountId: ids.bank, direction: 'C', amount: 200_000_00 }],
    });

    const topup = async (amount: number, at: Date, method: 'INSTAPAY' | 'BANK_TRANSFER' | 'CASH_DEPOSIT', ref: string, approved: boolean) => {
      const t = await trx.insertInto('wallet_topups').values({
        agent_id: agentId, amount, method, external_ref: `${ref}-${code}`, notes: null, status: approved ? 'APPROVED' : 'PENDING',
        requested_by_type: 'AGENT', requested_by_id: agentId, decided_by: approved ? admin.id : null,
        decided_at: approved ? new Date(at.getTime() + 25 * 60_000) : null, decision_note: null, created_at: at,
      }).executeTakeFirstOrThrow();
      if (approved) {
        await ledger.post(trx, {
          type: 'AGENT_TOPUP', referenceType: 'wallet_topup', referenceId: Number(t.insertId), at: new Date(at.getTime() + 25 * 60_000),
          description: `شحن محفظة - ${method} - ${ref}`, actorType: 'ADMIN', actorId: admin.id,
          lines: [{ accountId: ids.bank, direction: 'D', amount }, { accountId: ids.wallet, direction: 'C', amount }],
        });
      }
    };

    let balance = 0;
    let topups = 0;
    await topup(500_000, firstAt, 'INSTAPAY', 'IP-DEMO-1', true);
    balance += 500_000;

    for (const p of plan) {
      // المحل بيشحن محفظته لما الرصيد يقل (زي الحقيقة)
      if (balance < 150_000 + p.amount) {
        const amount = [300_000, 400_000, 500_000][topups % 3]!;
        await topup(amount, new Date(p.at.getTime() - 50 * 60_000), topups % 2 ? 'BANK_TRANSFER' : 'INSTAPAY', `DEMO-${++topups + 1}`, true);
        balance += amount;
      }
      const svc = byCode.get(p.code)!;
      const pc = Math.floor((p.amount * svc.commission_bp) / 10_000) + Number(svc.commission_fixed);
      const ac = Math.floor((p.amount * (svc.agent_bp ?? 0)) / 10_000) + Number(svc.agent_fixed ?? 0);
      const ref = newRef();
      const done = new Date(p.at.getTime() + 2_000 + Math.floor(rand() * 4_000));
      const tx = await trx.insertInto('transactions').values({
        public_ref: ref, agent_id: agentId, device_id: deviceId, service_id: svc.id, provider_id: 1,
        idempotency_key: randomUUID(), request_hash: createHash('sha256').update(ref).digest(),
        billing_account_enc: crypto.encrypt(p.acc, 'billing_account'), billing_account_hash: crypto.blindIndex(p.acc, 'billing_account'),
        billing_account_masked: mask(p.acc), amount: p.amount, customer_fee: 0, provider_commission: pc, agent_commission: p.ok ? ac : 0,
        status: p.ok ? 'SUCCESS' : 'FAILED', provider_ref: p.ok ? `MCK${done.getTime()}` : null, provider_code: p.ok ? '00' : 'INVALID_ACCOUNT',
        provider_message: p.ok ? 'Approved' : 'رقم غير صحيح', completed_at: done, created_at: p.at,
      }).executeTakeFirstOrThrow();
      const txId = Number(tx.insertId);
      await ledger.post(trx, {
        type: 'PAYMENT_HOLD', referenceType: 'transaction', referenceId: txId, at: p.at, description: `حجز ${ref}`, actorType: 'AGENT', actorId: agentId,
        lines: [{ accountId: ids.wallet, direction: 'D', amount: p.amount }, { accountId: ids.hold, direction: 'C', amount: p.amount }],
      });
      if (p.ok) {
        await ledger.post(trx, {
          type: 'PAYMENT_SETTLE', referenceType: 'transaction', referenceId: txId, at: done, description: `تسوية ${ref}`, actorType: 'SYSTEM',
          lines: [
            { accountId: ids.hold, direction: 'D', amount: p.amount },
            { accountId: ids.float, direction: 'C', amount: p.amount - pc },
            { accountId: ids.income, direction: 'C', amount: pc },
          ],
        });
        if (ac > 0) {
          await ledger.post(trx, {
            type: 'AGENT_COMMISSION', referenceType: 'transaction', referenceId: txId, at: done, description: `عمولة ${ref}`, actorType: 'SYSTEM',
            lines: [{ accountId: ids.expense, direction: 'D', amount: ac }, { accountId: ids.wallet, direction: 'C', amount: ac }],
          });
        }
        balance += ac - p.amount;
      } else {
        await ledger.post(trx, {
          type: 'PAYMENT_RELEASE', referenceType: 'transaction', referenceId: txId, at: done, description: `استرجاع ${ref}`, actorType: 'SYSTEM',
          lines: [{ accountId: ids.hold, direction: 'D', amount: p.amount }, { accountId: ids.wallet, direction: 'C', amount: p.amount }],
        });
      }
      await trx.insertInto('transaction_events').values([
        { transaction_id: txId, from_status: null, to_status: 'HELD', note: null, actor_type: 'AGENT', actor_id: agentId, created_at: p.at },
        { transaction_id: txId, from_status: 'HELD', to_status: 'SENT', note: null, actor_type: 'SYSTEM', actor_id: null, created_at: p.at },
        { transaction_id: txId, from_status: 'SENT', to_status: p.ok ? 'SUCCESS' : 'FAILED', note: null, actor_type: 'SYSTEM', actor_id: null, created_at: done },
      ]).execute();
    }
    // طلب شحن معلق من النهارده (يظهر في التطبيق ولوحة الإدارة)
    await topup(200_000, new Date(Math.max(todayStart + 60_000, now - 40 * 60_000)), 'INSTAPAY', 'IP-DEMO-PENDING', false);
    log.warn(`Demo shop created: ${DEMO_SHOP.shopName} (${code}) with ${plan.length} planned transactions`);
  });
  return true;
}
