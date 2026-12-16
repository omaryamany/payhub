import { Link } from 'react-router-dom';
import { get } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Card, ErrorBox, PageHeader, count, money, useLoad } from '../components/ui';
import { VolumeChart, type Point } from '../components/VolumeChart';

interface Summary {
  today: {
    successCount: number; successVolume: number; netMargin: number; failedCount: number;
    pendingCount: number; manualReviewCount: number; successRate: number | null;
  };
  agents: Record<string, number>;
  pendingTopups: { count: number; amount: number };
  pendingFundings: number;
  providers: { id: number; name: string; status: string; floatBalance: number; lowFloat: boolean }[];
  series: Point[];
  ledger: { balanced: boolean; debitTotal: number; creditTotal: number; commissionIncomeTotal: number; holdBalance: number };
}

export function DashboardPage() {
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => get<Summary>('/admin/dashboard'), []);

  return (
    <>
      <PageHeader title="الرئيسية" subtitle="ملخص اليوم بتوقيت القاهرة" actions={<button className="btn ghost" onClick={() => void reload()}>تحديث</button>} />
      <ErrorBox error={error} />
      {data && (
        <>
          {!data.ledger.balanced && (
            <div className="alert bad" role="alert">
              ⚠️ ميزان المراجعة غير متوازن — مدين {money(data.ledger.debitTotal)} / دائن {money(data.ledger.creditTotal)}. أوقف العمليات وراجع فورًا.
            </div>
          )}
          {data.today.manualReviewCount > 0 && (
            <div className="alert warn">
              ⚑ {count(data.today.manualReviewCount)} عملية محتاجة مراجعة يدوية —{' '}
              <Link to="/transactions?status=MANUAL_REVIEW">افتح القائمة</Link>
            </div>
          )}
          {data.providers.filter((p) => p.lowFloat).map((p) => (
            <div key={p.id} className="alert warn">⚑ رصيد المزود «{p.name}» قليل: {money(p.floatBalance)}</div>
          ))}

          <div className="tiles">
            <Tile label="حجم العمليات الناجحة" value={money(data.today.successVolume)} sub={`${count(data.today.successCount)} عملية`} />
            <Tile label="صافي ربح الشركة" value={money(data.today.netMargin)} sub="عمولة المزود − عمولة الوكيل" />
            <Tile label="نسبة النجاح" value={data.today.successRate === null ? '—' : `${(data.today.successRate * 100).toFixed(1)}%`} sub={`${count(data.today.failedCount)} فاشلة`} />
            <Tile label="قيد التأكيد" value={count(data.today.pendingCount)} sub="بتتراجع تلقائيًا مع المزود" />
          </div>

          <Card title="حجم العمليات الناجحة — آخر 14 يوم">
            <VolumeChart points={data.series} />
          </Card>

          <div className="grid-2">
            <Card title="المزودين">
              <table className="table compact">
                <thead><tr><th>المزود</th><th>الحالة</th><th>الرصيد المقدم</th></tr></thead>
                <tbody>
                  {data.providers.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>{p.status === 'ACTIVE' ? '● شغال' : '○ موقوف'}</td>
                      <td className={p.lowFloat ? 'neg' : ''}>{money(p.floatBalance)}{p.lowFloat && ' ⚑'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="مطلوب منك">
              <ul className="todo">
                {can('topups.view') && (
                  <li><Link to="/topups?status=PENDING">طلبات شحن محافظ في الانتظار</Link><b>{count(data.pendingTopups.count)} — {money(data.pendingTopups.amount)}</b></li>
                )}
                {can('providers.view') && (
                  <li><Link to="/providers">طلبات تمويل مزودين في الانتظار</Link><b>{count(data.pendingFundings)}</b></li>
                )}
                {can('agents.view') && (
                  <li><Link to="/agents?status=PENDING_KYC">وكلاء في انتظار مراجعة KYC</Link><b>{count(data.agents.PENDING_KYC ?? 0)}</b></li>
                )}
                <li><span>وكلاء مفعّلين</span><b>{count(data.agents.ACTIVE ?? 0)}</b></li>
                <li><span>مبالغ محجوزة لعمليات جارية</span><b>{money(data.ledger.holdBalance)}</b></li>
              </ul>
            </Card>
          </div>
        </>
      )}
    </>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
      {sub && <small className="muted">{sub}</small>}
    </div>
  );
}
