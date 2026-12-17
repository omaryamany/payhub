import { Link } from 'react-router-dom';
import { get, qs } from '../api/client';
import { HBars, Heatmap } from '../components/Charts';
import { Card, Empty, ErrorBox, count, date, money, statusLabel, useLoad } from '../components/ui';
import { VolumeChart } from '../components/VolumeChart';

interface Totals { count: number; success: number; failed: number; pending: number; amount: number; fees: number; providerCommission: number; agentCommission: number; net: number }
interface Row extends Totals { key: string; label: string }
interface Overview {
  from: string; to: string; days: number; previous: { from: string; to: string };
  totals: Totals; previousTotals: Totals;
  change: { count: number | null; amount: number | null; net: number | null; success: number | null };
  successRate: number | null;
  series: { date: string; count: number; success: number; failed: number; amount: number; net: number }[];
  byCategory: Row[]; topAgents: Row[];
  heatmap: { count: number; amount: number }[][];
  agents: {
    total: number; byStatus: Record<string, number>; activeInPeriod: number; newInPeriod: number;
    inactive: { id: number; code: string; shop_name: string; governorate: string; created_at: string; balance: number; last_tx: string | null }[];
  };
}

/** أول 7 أقسام، والباقي متجمع في "أقسام أخرى" (مش لون/صف جديد لكل قسم صغير) */
function foldOther(rows: Row[], keep = 7) {
  if (rows.length <= keep + 1) return rows;
  const rest = rows.slice(keep);
  return [...rows.slice(0, keep), {
    key: '__other', label: `أقسام أخرى (${count(rest.length)})`,
    amount: rest.reduce((a, r) => a + r.amount, 0), success: rest.reduce((a, r) => a + r.success, 0),
  } as Row];
}

/** التغيير عن الفترة اللي قبلها — بسهم + كلمة (مش لون بس) */
function Delta({ v }: { v: number | null }) {
  if (v == null) return <small className="muted">مفيش فترة سابقة للمقارنة</small>;
  const up = v > 0;
  const same = Math.abs(v) < 0.0005;
  return <small className={same ? 'muted' : up ? 'pos' : 'neg'}>{same ? '= زي' : `${up ? '▲ أعلى' : '▼ أقل'} ${Math.abs(v * 100).toFixed(1)}% من`} الفترة اللي قبلها</small>;
}

export function ReportsOverview({ from, to }: { from: string; to: string }) {
  const { data, error, loading } = useLoad(() => get<Overview>(`/admin/reports/overview${qs({ from, to })}`), [from, to]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return loading ? <Empty>جاري التحميل…</Empty> : null;
  const t = data.totals;
  const cells = data.heatmap.map((d) => d.map((h) => h.count));
  const active = data.agents.byStatus.ACTIVE ?? 0;

  return (
    <>
      <div className="tiles">
        <div className="tile"><span className="muted small">حجم العمليات الناجحة</span><strong className="tile-value">{money(t.amount)}</strong><Delta v={data.change.amount} /></div>
        <div className="tile"><span className="muted small">صافي ربح الشركة</span><strong className={`tile-value ${t.net < 0 ? 'neg' : ''}`}>{money(t.net)}</strong><Delta v={data.change.net} /></div>
        <div className="tile"><span className="muted small">العمليات الناجحة</span><strong className="tile-value">{count(t.success)}</strong><Delta v={data.change.success} /></div>
        <div className="tile"><span className="muted small">نسبة النجاح</span><strong className={`tile-value ${data.successRate != null && data.successRate < 0.9 ? 'neg' : ''}`}>{data.successRate == null ? '—' : `${(data.successRate * 100).toFixed(1)}%`}</strong>
          <small className="muted">{count(t.failed)} فاشلة من {count(t.count)}</small></div>
      </div>

      {data.days > 1 && (
        <Card title="حجم العمليات الناجحة يوميًا">
          <VolumeChart points={data.series.map((s) => ({ day: s.date, count: s.success, volume: s.amount }))} range={{ from: data.from, to: data.to }} label="حجم العمليات الناجحة يوميًا" />
        </Card>
      )}

      <div className="grid-2">
        <Card title="حسب القسم">
          {data.byCategory.length === 0 ? <Empty>لا توجد عمليات</Empty> : (
            <HBars ariaLabel="حجم العمليات حسب القسم" format={money}
              items={foldOther(data.byCategory).map((r) => ({ key: r.key, label: r.label, value: r.amount, sub: `• ${count(r.success)} عملية` }))} />
          )}
        </Card>
        <Card title="أكتر 10 وكلاء مبيعًا">
          {data.topAgents.length === 0 ? <Empty>لا توجد عمليات</Empty> : (
            <HBars ariaLabel="أكتر الوكلاء مبيعًا" format={money}
              items={data.topAgents.map((r) => ({ key: r.key, label: <>{r.label} <small className="muted mono">{r.key}</small></>, value: r.amount, sub: `• ${count(r.success)}` }))} />
          )}
        </Card>
      </div>

      <Card title="أوقات الذروة (عدد العمليات — بتوقيت القاهرة)">
        {t.count === 0 ? <Empty>لا توجد عمليات</Empty> : <Heatmap cells={cells} format={(v) => `${count(v)} عملية`} ariaLabel="عدد العمليات حسب اليوم والساعة" />}
      </Card>

      <div className="tiles">
        <div className="tile"><span className="muted small">الوكلاء المفعّلين</span><strong className="tile-value">{count(active)}</strong>
          <small className="muted">من {count(data.agents.total)} • {Object.entries(data.agents.byStatus).filter(([s]) => s !== 'ACTIVE').map(([s, n]) => `${statusLabel(s)} ${count(n)}`).join(' • ')}</small></div>
        <div className="tile"><span className="muted small">باعوا في الفترة</span><strong className="tile-value">{count(data.agents.activeInPeriod)}</strong>
          <small className="muted">وكيل باع عملية ناجحة واحدة على الأقل{data.agents.total ? ` • من ${count(data.agents.total)} وكيل` : ''}</small></div>
        <div className="tile"><span className="muted small">وكلاء جداد في الفترة</span><strong className="tile-value">{count(data.agents.newInPeriod)}</strong></div>
      </div>

      <Card title="وكلاء مفعّلين ما باعوش في الفترة" actions={<small className="muted">أول 50 — الأقرب توقفًا الأول</small>}>
        {data.agents.inactive.length === 0 ? <Empty>كل الوكلاء المفعّلين باعوا في الفترة دي 👌</Empty> : (
          <table className="table compact">
            <thead><tr><th>الوكيل</th><th>المحافظة</th><th>آخر عملية ناجحة</th><th>الرصيد</th></tr></thead>
            <tbody>
              {data.agents.inactive.map((a) => (
                <tr key={a.id}>
                  <td><Link to={`/agents/${a.id}`}>{a.shop_name}</Link> <small className="muted mono">{a.code}</small></td>
                  <td>{a.governorate}</td>
                  <td>{a.last_tx ? date(a.last_tx) : <span className="muted">ما باعش خالص (اتسجل {date(a.created_at)})</span>}</td>
                  <td className={a.balance < 0 ? 'neg' : ''}>{money(a.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
