import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/db/database';
import { cairoDayStartUtc, cairoOffsetSql } from '../../common/time';
import { LedgerService, SYS } from '../ledger/ledger.service';

@Injectable()
export class DashboardService {
  constructor(private readonly database: Database, private readonly ledger: LedgerService) {}

  async summary() {
    const db = this.database.db;
    const dayStart = cairoDayStartUtc();
    const since14 = new Date(dayStart.getTime() - 13 * 86_400_000);

    const count = (q: { executeTakeFirstOrThrow: () => Promise<{ n: number | string | bigint }> }) => q.executeTakeFirstOrThrow().then((r) => Number(r.n));
    const [disputes, riskOpen, reconOpen, pendingAdjustments, manualReviewAll] = await Promise.all([
      count(db.selectFrom('disputes').select((eb) => eb.fn.countAll<number>().as('n')).where('status', 'in', ['OPEN', 'INVESTIGATING'])),
      count(db.selectFrom('risk_events').select((eb) => eb.fn.countAll<number>().as('n')).where('reviewed_at', 'is', null)
        .where('created_at', '>=', new Date(Date.now() - 7 * 86_400_000))),
      count(db.selectFrom('reconciliation_items').select((eb) => eb.fn.countAll<number>().as('n')).where('resolved', '=', false)),
      count(db.selectFrom('wallet_adjustments').select((eb) => eb.fn.countAll<number>().as('n')).where('status', '=', 'PENDING')),
      count(db.selectFrom('transactions').select((eb) => eb.fn.countAll<number>().as('n')).where('status', '=', 'MANUAL_REVIEW')),
    ]);
    const [byStatus, agents, pendingTopups, pendingFundings, providers, daily, trial, income, hold] = await Promise.all([
      db.selectFrom('transactions').select(['status'])
        .select((eb) => [eb.fn.countAll<number>().as('count'), eb.fn.coalesce(eb.fn.sum<number>('amount'), sql<number>`0`).as('volume'),
          eb.fn.coalesce(eb.fn.sum<number>(sql`provider_commission - agent_commission + customer_fee`), sql<number>`0`).as('margin')])
        .where('created_at', '>=', dayStart).groupBy('status').execute(),
      db.selectFrom('agents').select(['status']).select((eb) => eb.fn.countAll<number>().as('count')).groupBy('status').execute(),
      db.selectFrom('wallet_topups').select((eb) => [eb.fn.countAll<number>().as('count'), eb.fn.coalesce(eb.fn.sum<number>('amount'), sql<number>`0`).as('amount')])
        .where('status', '=', 'PENDING').executeTakeFirstOrThrow(),
      db.selectFrom('provider_fundings').select((eb) => eb.fn.countAll<number>().as('count')).where('status', '=', 'PENDING').executeTakeFirstOrThrow(),
      db.selectFrom('providers as p')
        .innerJoin('ledger_accounts as la', (j) => j.onRef('la.owner_id', '=', 'p.id').on('la.owner_type', '=', 'PROVIDER'))
        .select(['p.id', 'p.name', 'p.status', 'la.balance', 'p.low_float_alert']).execute(),
      // التوزيع اليومي بتوقيت القاهرة
      sql<{ day: string; count: number; volume: number }>`
        SELECT DATE_FORMAT(CONVERT_TZ(created_at, '+00:00', ${cairoOffsetSql()}), '%Y-%m-%d') AS day, COUNT(*) AS count, COALESCE(SUM(amount),0) AS volume
        FROM transactions WHERE status = 'SUCCESS' AND created_at >= ${since14}
        GROUP BY day ORDER BY day`.execute(db),
      this.ledger.trialBalance(),
      this.ledger.balance(db, SYS.COMMISSION_INCOME),
      this.ledger.balance(db, SYS.HOLD),
    ]);

    const st = Object.fromEntries(byStatus.map((r) => [r.status, { count: Number(r.count), volume: Number(r.volume), margin: Number(r.margin) }]));
    const success = st.SUCCESS ?? { count: 0, volume: 0, margin: 0 };
    const failed = st.FAILED?.count ?? 0;
    const pending = ['HELD', 'SENT', 'UNKNOWN'].reduce((s, k) => s + (st[k]?.count ?? 0), 0);
    return {
      today: {
        successCount: success.count,
        successVolume: success.volume,
        netMargin: success.margin,
        failedCount: failed,
        pendingCount: pending,
        manualReviewCount: st.MANUAL_REVIEW?.count ?? 0,
        successRate: success.count + failed > 0 ? success.count / (success.count + failed) : null,
      },
      agents: Object.fromEntries(agents.map((a) => [a.status, Number(a.count)])),
      pendingTopups: { count: Number(pendingTopups.count), amount: Number(pendingTopups.amount) },
      pendingFundings: Number(pendingFundings.count),
      providers: providers.map((p) => ({
        id: p.id, name: p.name, status: p.status, floatBalance: Number(p.balance), lowFloat: Number(p.balance) < Number(p.low_float_alert),
      })),
      series: daily.rows.map((r) => ({ day: String(r.day).slice(0, 10), count: Number(r.count), volume: Number(r.volume) })),
      ledger: { ...trial, commissionIncomeTotal: income, holdBalance: hold },
      // طوابير الشغل اللي محتاجة حد (مش بس النهارده)
      queues: { disputes, riskOpen, reconOpen, pendingAdjustments, manualReview: manualReviewAll },
    };
  }
}
