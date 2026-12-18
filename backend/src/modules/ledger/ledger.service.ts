import { Global, Injectable, Module } from '@nestjs/common';
import { Database, type Executor, type Trx } from '../../common/db/database';
import type { ActorType, EntryType } from '../../common/db/types';
import { AppError } from '../../common/errors/errors';

export interface PostingLine { accountId: number; direction: 'D' | 'C'; amount: number }

export interface Posting {
  type: EntryType;
  referenceType: string;
  referenceId: number;
  description?: string;
  actorType: ActorType;
  actorId?: number | null;
  lines: PostingLine[];
  /** للبيانات التجريبية بس (seed-demo): تاريخ القيد. الكود العادي ما يبعتهوش أبدًا */
  at?: Date;
}

export const SYS = {
  BANK: 'SYS:BANK',
  HOLD: 'SYS:HOLD',
  COMMISSION_INCOME: 'SYS:COMMISSION_INCOME',
  AGENT_COMMISSION_EXPENSE: 'SYS:AGENT_COMMISSION_EXPENSE',
  ADJUSTMENTS: 'SYS:ADJUSTMENTS',
  TAX_PAYABLE: 'SYS:TAX_PAYABLE',
} as const;

export const agentWalletCode = (agentId: number) => `AGENT_WALLET:${agentId}`;
export const providerFloatCode = (providerId: number) => `PROVIDER_FLOAT:${providerId}`;

/**
 * دفتر حسابات بالقيد المزدوج:
 *  - مجموع المدين = مجموع الدائن في كل قيد (وإلا يترفض)
 *  - الحسابات بتتقفل بـ SELECT ... FOR UPDATE بترتيب ثابت (id) لمنع الـ deadlock
 *  - الرصيد ما ينزلش تحت الصفر للحسابات الممنوعة — أو تحت حد الآجل لو التاجر ليه آجل (هنا + CHECK في الداتابيز)
 *  - (نوع القيد + المرجع) unique → نفس العملية ما تتقيدش مرتين أبدًا
 *  - لازم تتنادى جوه transaction
 */
@Injectable()
export class LedgerService {
  constructor(private readonly database: Database) {}

  async post(trx: Trx, p: Posting): Promise<number> {
    const lines = p.lines.filter((l) => l.amount !== 0);
    if (lines.length < 2) throw new Error('Ledger posting needs at least two non-zero lines');
    let debit = 0;
    let credit = 0;
    for (const l of lines) {
      if (!Number.isSafeInteger(l.amount) || l.amount <= 0) throw new Error('Ledger amounts must be positive integers');
      if (l.direction === 'D') debit += l.amount;
      else credit += l.amount;
    }
    if (debit !== credit) throw new Error(`Unbalanced posting: D=${debit} C=${credit}`);

    const ids = [...new Set(lines.map((l) => l.accountId))].sort((a, b) => a - b);
    const accounts = await trx
      .selectFrom('ledger_accounts')
      .select(['id', 'code', 'normal_side', 'balance', 'allow_negative', 'overdraft_limit'])
      .where('id', 'in', ids)
      .orderBy('id')
      .forUpdate()
      .execute();
    if (accounts.length !== ids.length) throw new Error('Ledger account not found');
    const byId = new Map(accounts.map((a) => [a.id, { ...a, balance: Number(a.balance), overdraft_limit: Number(a.overdraft_limit) }]));

    const entry = await trx
      .insertInto('journal_entries')
      .values({
        entry_type: p.type,
        reference_type: p.referenceType,
        reference_id: p.referenceId,
        description: p.description ?? null,
        created_by_type: p.actorType,
        created_by_id: p.actorId ?? null,
        ...(p.at ? { created_at: p.at } : {}),
      })
      .executeTakeFirstOrThrow();
    const entryId = Number(entry.insertId);

    for (const l of lines) {
      const acc = byId.get(l.accountId)!;
      acc.balance += l.direction === acc.normal_side ? l.amount : -l.amount;
      if (!acc.allow_negative && acc.balance + acc.overdraft_limit < 0) {
        throw new AppError(422, 'INSUFFICIENT_BALANCE', 'الرصيد غير كافي', { account: acc.code.split(':')[0] });
      }
      await trx
        .insertInto('journal_lines')
        .values({ entry_id: entryId, account_id: l.accountId, direction: l.direction, amount: l.amount, balance_after: acc.balance, ...(p.at ? { created_at: p.at } : {}) })
        .execute();
    }
    for (const acc of byId.values()) {
      await trx
        .updateTable('ledger_accounts')
        .set((eb) => ({ balance: acc.balance, version: eb('version', '+', 1) }))
        .where('id', '=', acc.id)
        .execute();
    }
    return entryId;
  }

  async accountId(ex: Executor, code: string): Promise<number> {
    const a = await ex.selectFrom('ledger_accounts').select('id').where('code', '=', code).executeTakeFirst();
    if (!a) throw new Error(`Ledger account ${code} missing`);
    return a.id;
  }

  async balance(ex: Executor, code: string): Promise<number> {
    const a = await ex.selectFrom('ledger_accounts').select('balance').where('code', '=', code).executeTakeFirst();
    return Number(a?.balance ?? 0);
  }

  async createAgentWallet(trx: Trx, agentId: number, shopName: string) {
    await trx
      .insertInto('ledger_accounts')
      .values({
        code: agentWalletCode(agentId), name: `محفظة تاجر - ${shopName}`.slice(0, 150), type: 'LIABILITY',
        normal_side: 'C', owner_type: 'AGENT', owner_id: agentId, allow_negative: false,
      })
      .execute();
  }

  async createProviderFloat(trx: Trx, providerId: number, name: string) {
    await trx
      .insertInto('ledger_accounts')
      .values({
        code: providerFloatCode(providerId), name: `رصيد مقدم - ${name}`.slice(0, 150), type: 'ASSET',
        normal_side: 'D', owner_type: 'PROVIDER', owner_id: providerId, allow_negative: true,
      })
      .execute();
  }

  /**
   * ميزان المراجعة: مجموع أرصدة الحسابات المدينة = مجموع أرصدة الحسابات الدائنة.
   * لو مش متساويين يبقى في مشكلة خطيرة لازم تتبلغ فورًا.
   */
  async trialBalance() {
    const rows = await this.database.db
      .selectFrom('ledger_accounts')
      .select(['normal_side'])
      .select((eb) => eb.fn.sum<number>('balance').as('total'))
      .groupBy('normal_side')
      .execute();
    const d = Number(rows.find((r) => r.normal_side === 'D')?.total ?? 0);
    const c = Number(rows.find((r) => r.normal_side === 'C')?.total ?? 0);
    return { debitTotal: d, creditTotal: c, balanced: d === c };
  }
}

@Global()
@Module({ providers: [LedgerService], exports: [LedgerService] })
export class LedgerModule {}
