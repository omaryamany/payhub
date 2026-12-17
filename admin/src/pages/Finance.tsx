import { ReportsOverview } from './ReportsOverview';
import { CreditRequestsPanel } from './AgentControls';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { download, get, post, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { VolumeChart } from '../components/VolumeChart';
import { Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, count, date, money, toPiasters, useAction, useLoad } from '../components/ui';

// ======================================================================= adjustments
interface Adjustment {
  id: number; agent_id: number; agent_code: string; shop_name: string; direction: 'CREDIT' | 'DEBIT'; amount: number; reason: string;
  transaction_ref: string | null; status: string; requested_by: number; requested_by_name: string; decided_by_name: string | null;
  decided_at: string | null; decision_note: string | null; created_at: string;
}

export function AdjustmentsPage() {
  const { can, me } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'PENDING';
  const page = Number(params.get('page') ?? 1);
  const { data, error, reload } = useLoad(
    () => get<{ items: Adjustment[]; total: number }>(`/admin/adjustments${qs({ status: status === 'ALL' ? undefined : status, page, pageSize: 25 })}`),
    [status, page],
  );
  const [creating, setCreating] = useState(false);
  const [deciding, setDeciding] = useState<{ a: Adjustment; approve: boolean } | null>(null);

  return (
    <>
      <PageHeader title="تسويات المحافظ" subtitle="إضافة أو خصم يدوي من محفظة وكيل — لازم موظف تاني يوافق، وكل تسوية بتتقيد في الحسابات"
        actions={can('adjustments.request') && <button className="btn primary" onClick={() => setCreating(true)}>+ طلب تسوية</button>} />
      <ErrorBox error={error} />
      <Card>
        <div className="tabs" role="tablist">
          {[['PENDING', 'في الانتظار'], ['APPROVED', 'تمت الموافقة'], ['REJECTED', 'مرفوضة'], ['ALL', 'الكل']].map(([k, l]) => (
            <button key={k} role="tab" aria-selected={status === k} className={status === k ? 'on' : ''} onClick={() => setParams({ status: k! })}>{l}</button>
          ))}
        </div>
        {data?.items.length === 0 && <Empty>لا توجد تسويات</Empty>}
        {!!data?.items.length && (
          <table className="table">
            <thead><tr><th>#</th><th>الوكيل</th><th>النوع</th><th>المبلغ</th><th>السبب</th><th>طلبها</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {data.items.map((a) => (
                <tr key={a.id}>
                  <td>{a.id}</td>
                  <td><Link to={`/agents/${a.agent_id}`}>{a.shop_name}</Link><br /><small className="muted mono">{a.agent_code}</small></td>
                  <td>{a.direction === 'CREDIT' ? <span className="pos">إضافة +</span> : <span className="neg">خصم −</span>}</td>
                  <td className={a.direction === 'CREDIT' ? 'pos' : 'neg'}>{money(a.amount)}</td>
                  <td className="small">{a.reason}{a.transaction_ref && <><br /><small className="muted mono" dir="ltr">{a.transaction_ref}</small></>}</td>
                  <td className="small">{a.requested_by_name}<br /><small className="muted">{date(a.created_at)}</small></td>
                  <td><Badge status={a.status} />{a.decided_by_name && <><br /><small className="muted">{a.decided_by_name}{a.decision_note && ` — ${a.decision_note}`}</small></>}</td>
                  <td className="row-actions">
                    {a.status === 'PENDING' && can('adjustments.approve') && (
                      a.requested_by === me?.id
                        ? <small className="muted">محتاج موافقة موظف تاني</small>
                        : <>
                          <button className="btn sm primary" onClick={() => setDeciding({ a, approve: true })}>موافقة</button>
                          <button className="btn sm ghost danger-text" onClick={() => setDeciding({ a, approve: false })}>رفض</button>
                        </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && <Pager page={page} pageSize={25} total={data.total} onPage={(p) => setParams({ status, page: String(p) })} />}
      </Card>
      {(can('credit.request') || can('credit.approve')) && <CreditRequestsPanel />}
      {creating && <AdjustmentModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); setParams({ status: 'PENDING' }); void reload(); }} />}
      {deciding && <DecideModal {...deciding} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); void reload(); }} />}
    </>
  );
}

function DecideModal({ a, approve, onClose, onDone }: { a: Adjustment; approve: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={approve ? 'تأكيد الموافقة على التسوية' : 'رفض التسوية'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => { await post(`/admin/adjustments/${a.id}/${approve ? 'approve' : 'reject'}`, { note: note || undefined }); onDone(); });
      }}>
        <div className={`alert ${a.direction === 'CREDIT' ? 'good' : 'warn'}`}>
          {a.direction === 'CREDIT' ? 'إضافة' : 'خصم'} <strong>{money(a.amount)}</strong> {a.direction === 'CREDIT' ? 'إلى' : 'من'} محفظة <strong>{a.shop_name}</strong>
          <br /><small>{a.reason}</small>
        </div>
        <Field label="ملاحظة (اختياري)"><input value={note} maxLength={255} onChange={(e) => setNote(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className={`btn ${approve ? 'primary' : 'danger'}`} disabled={busy}>{approve ? 'موافقة وتنفيذ' : 'رفض'}</button>
      </form>
    </Modal>
  );
}

export function AdjustmentModal({ agent, onClose, onDone }: { agent?: { id: number; shop_name: string }; onClose: () => void; onDone: () => void }) {
  const [agentId, setAgentId] = useState(agent ? String(agent.id) : '');
  const [direction, setDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [txRef, setTxRef] = useState('');
  const { busy, error, run, setError } = useAction();
  return (
    <Modal title={agent ? `طلب تسوية — ${agent.shop_name}` : 'طلب تسوية'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const p = toPiasters(amount);
        if (!Number.isFinite(p) || p <= 0) return setError(new Error('المبلغ غير صحيح'));
        void run(async () => {
          await post('/admin/adjustments', { agentId: Number(agentId), direction, amount: p, reason: reason.trim(), transactionRef: txRef.trim() || undefined });
          onDone();
        });
      }}>
        {!agent && <Field label="رقم الوكيل (ID)"><input dir="ltr" inputMode="numeric" required value={agentId} onChange={(e) => setAgentId(e.target.value.replace(/\D/g, ''))} /></Field>}
        <Field label="النوع">
          <div className="seg">
            <button type="button" className={direction === 'CREDIT' ? 'on' : ''} onClick={() => setDirection('CREDIT')}>إضافة للمحفظة</button>
            <button type="button" className={direction === 'DEBIT' ? 'on' : ''} onClick={() => setDirection('DEBIT')}>خصم من المحفظة</button>
          </div>
        </Field>
        <Field label="المبلغ (ج.م)"><input dir="ltr" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="السبب" hint="هيظهر في كشف حساب الوكيل وفي سجل التدقيق (10 حروف على الأقل)">
          <textarea required minLength={10} maxLength={255} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Field label="مرجع العملية المرتبطة (اختياري)"><input dir="ltr" maxLength={20} value={txRef} onChange={(e) => setTxRef(e.target.value.toUpperCase())} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>إرسال للموافقة</button>
      </form>
    </Modal>
  );
}

// ======================================================================= reports
interface ReportRow {
  key: string; label: string; count: number; success: number; failed: number; pending: number;
  amount: number; fees: number; providerCommission: number; agentCommission: number; net: number;
}
interface Report { from: string; to: string; groupBy: string; rows: ReportRow[]; totals: Omit<ReportRow, 'key' | 'label'> }

const cairoDay = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offsetDays * 86_400_000));
const monthStart = () => `${cairoDay().slice(0, 8)}01`;

const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: 'النهارده', range: () => [cairoDay(), cairoDay()] },
  { label: 'امبارح', range: () => [cairoDay(-1), cairoDay(-1)] },
  { label: 'آخر 7 أيام', range: () => [cairoDay(-6), cairoDay()] },
  { label: 'الشهر ده', range: () => [monthStart(), cairoDay()] },
  { label: 'آخر 30 يوم', range: () => [cairoDay(-29), cairoDay()] },
];

const GROUPS: [string, string, string][] = [
  ['day', 'باليوم', 'اليوم'], ['hour', 'بالساعة', 'الساعة'], ['category', 'بالقسم', 'القسم'], ['service', 'بالخدمة', 'الخدمة'],
  ['provider', 'بالمزود', 'المزود'], ['agent', 'بالوكيل', 'الوكيل'], ['tier', 'بالشريحة', 'الشريحة'], ['governorate', 'بالمحافظة', 'المحافظة'],
];

export function ReportsPage() {
  const { can } = useAuth();
  const [from, setFrom] = useState(cairoDay(-6));
  const [to, setTo] = useState(cairoDay());
  const [groupBy, setGroupBy] = useState('day');
  const [view, setView] = useState<'overview' | 'details'>('overview');
  const [applied, setApplied] = useState({ from, to, groupBy });
  const { data, error, loading } = useLoad(
    () => (view === 'details' ? get<Report>(`/admin/reports/summary${qs(applied)}`) : Promise.resolve(null)),
    [view, applied.from, applied.to, applied.groupBy],
  );
  const exp = useAction();
  const t = data?.totals;

  const apply = (f = from, tt = to, g = groupBy) => setApplied({ from: f, to: tt, groupBy: g });

  return (
    <>
      <PageHeader title="التقارير" subtitle="ملخص العمليات والأرباح لأي فترة (بتوقيت القاهرة، أقصى مدة 93 يوم)"
        actions={can('reports.export') && <>
          <button className="btn" disabled={exp.busy} onClick={() => void exp.run(() => download(`/admin/reports/summary.csv${qs(applied)}`))}>تصدير الملخص</button>
          <button className="btn" disabled={exp.busy} onClick={() => void exp.run(() => download(`/admin/reports/transactions.csv${qs({ from: applied.from, to: applied.to })}`))}>تصدير العمليات</button>
        </>} />
      <div className="filters-row">
        <div className="seg">
          {PRESETS.map((p) => (
            <button key={p.label} type="button" onClick={() => { const [f, tt] = p.range(); setFrom(f); setTo(tt); apply(f, tt); }}>{p.label}</button>
          ))}
        </div>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <label className="inline">من <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="inline">إلى <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <button className="btn primary">عرض</button>
        </form>
      </div>
      <div className="tabs page-tabs" role="tablist">
        <button role="tab" aria-selected={view === 'overview'} className={view === 'overview' ? 'on' : ''} onClick={() => setView('overview')}>نظرة عامة</button>
        <button role="tab" aria-selected={view === 'details'} className={view === 'details' ? 'on' : ''} onClick={() => setView('details')}>التفاصيل والأرباح</button>
      </div>
      <ErrorBox error={error ?? exp.error} />
      {view === 'overview' && <ReportsOverview from={applied.from} to={applied.to} />}

      {view === 'details' && t && (
        <div className="tiles">
          <Tile label="حجم العمليات الناجحة" value={money(t.amount)} sub={`${count(t.success)} عملية ناجحة من ${count(t.count)}`} />
          <Tile label="صافي ربح الشركة" value={money(t.net)} tone={t.net < 0 ? 'neg' : 'pos'} sub="عمولة المزود + الرسوم − عمولة الوكيل" />
          <Tile label="عمولات الوكلاء" value={money(t.agentCommission)} sub={`رسوم العملاء ${money(t.fees)}`} />
          <Tile label="نسبة النجاح" value={t.count ? `${((t.success / t.count) * 100).toFixed(1)}%` : '—'} sub={`${count(t.failed)} فاشلة • ${count(t.pending)} معلقة`} tone={t.count && t.success / t.count < 0.9 ? 'neg' : undefined} />
        </div>
      )}

      {view === 'details' && data && applied.groupBy === 'day' && data.rows.length > 1 && (
        <Card title="حجم العمليات الناجحة يوميًا">
          <VolumeChart points={data.rows.map((r) => ({ day: r.key, count: r.success, volume: r.amount }))} range={{ from: data.from, to: data.to }} label="حجم العمليات الناجحة يوميًا" />
        </Card>
      )}

      {view === 'details' && <Card actions={
        <div className="tabs wrap" role="tablist">
          {GROUPS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={groupBy === k} className={applied.groupBy === k ? 'on' : ''} onClick={() => { setGroupBy(k); apply(from, to, k); }}>{l}</button>
          ))}
        </div>
      } title="التفاصيل">
        {loading && !data && <Empty>جاري التحميل…</Empty>}
        {data?.rows.length === 0 && <Empty>لا توجد عمليات في الفترة دي</Empty>}
        {!!data?.rows.length && t && (
          <table className="table">
            <thead><tr>
              <th>{GROUPS.find(([k]) => k === data.groupBy)?.[2] ?? 'البند'}</th>
              <th>العمليات</th><th>ناجحة</th><th>فاشلة</th><th>الحجم</th><th>الرسوم</th><th>عمولة المزود</th><th>عمولة الوكيل</th><th>الصافي</th>
            </tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.key}>
                  <td>{data.groupBy === 'day' || data.groupBy === 'hour' ? <span className="mono">{r.label || r.key}</span> : <>{r.label}<br /><small className="muted mono">{r.key}</small></>}</td>
                  <td>{count(r.count)}</td><td>{count(r.success)}</td><td className={r.failed ? 'neg' : ''}>{count(r.failed)}</td>
                  <td>{money(r.amount)}</td><td>{money(r.fees)}</td><td>{money(r.providerCommission)}</td><td>{money(r.agentCommission)}</td>
                  <td className={r.net < 0 ? 'neg' : ''}><strong>{money(r.net)}</strong></td>
                </tr>
              ))}
              <tr className="total">
                <td>الإجمالي</td><td>{count(t.count)}</td><td>{count(t.success)}</td><td>{count(t.failed)}</td><td>{money(t.amount)}</td>
                <td>{money(t.fees)}</td><td>{money(t.providerCommission)}</td><td>{money(t.agentCommission)}</td><td>{money(t.net)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </Card>}
    </>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="tile">
      <span className="muted small">{label}</span>
      <strong className={`tile-value ${tone ?? ''}`}>{value}</strong>
      {sub && <small className="muted">{sub}</small>}
    </div>
  );
}
