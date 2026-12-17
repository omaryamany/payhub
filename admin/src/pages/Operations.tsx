import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, patch, post, put, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { BackLink, Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, count, date, money, statusLabel, statusTone, toPiasters, useAction, useLoad } from '../components/ui';
import { TopupRequestModal } from './Agents';
import { OpenDisputeModal, REASON } from './Control';

// ======================================================================= topups
interface Topup {
  id: number; agent_id: number; agent_code: string; shop_name: string; amount: number; method: string; external_ref: string;
  notes: string | null; status: string; requested_by_type: string; decided_by_name: string | null; decided_at: string | null;
  decision_note: string | null; created_at: string;
}
const METHOD: Record<string, string> = { BANK_TRANSFER: 'تحويل بنكي', INSTAPAY: 'InstaPay', CASH_DEPOSIT: 'إيداع نقدي', COLLECTOR: 'مندوب' };

export function TopupsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'PENDING';
  const page = Number(params.get('page') ?? 1);
  const [creating, setCreating] = useState(false);
  const { data, error, reload } = useLoad(() => get<{ items: Topup[]; total: number }>(`/admin/topups${qs({ status, page })}`), [status, page]);
  const act = useAction();

  const decide = (t: Topup, approve: boolean) => {
    const note = approve ? undefined : window.prompt('سبب الرفض؟') ?? undefined;
    if (!approve && !note) return;
    if (approve && !window.confirm(`تأكيد شحن ${money(t.amount)} لمحفظة «${t.shop_name}»؟\nاتأكد إن التحويل ${t.external_ref} وصل فعلًا لحساب الشركة.`)) return;
    void act.run(async () => { await post(`/admin/topups/${t.id}/${approve ? 'approve' : 'reject'}`, { note }); await reload(); });
  };

  return (
    <>
      <PageHeader title="شحن المحافظ" subtitle="كل طلب محتاج موافقة شخص تاني غير اللي سجّله"
        actions={can('topups.request') && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />تسجيل طلب شحن</button>} />
      <div className="pills" role="tablist" aria-label="حالة الطلب">
        {['PENDING', 'APPROVED', 'REJECTED'].map((s) => (
          <button key={s} role="tab" aria-selected={s === status} className={`pill${s === status ? ' on' : ''}`} onClick={() => setParams({ status: s })}>{statusLabel(s)}</button>
        ))}
      </div>
      <ErrorBox error={error ?? act.error} />
      {status === 'PENDING' && can('topups.approve') && (
        <div className="alert info"><Icon name="info" /><span>قبل الموافقة: افتح كشف البنك واتأكد إن المبلغ ورقم المرجع موجودين فعلًا. نفس رقم المرجع مش ممكن يتحسب مرتين.</span></div>
      )}
      {data && data.items.length === 0 && <div className="card empty">{status === 'PENDING' ? 'مفيش طلبات مستنية. كله تمام.' : 'لا توجد طلبات'}</div>}
      {data && data.items.length > 0 && (
        <>
          <div className="req-list">
            {data.items.map((t) => {
              const ageMin = Math.floor((Date.now() - new Date(t.created_at).getTime()) / 60_000);
              const old = t.status === 'PENDING' && ageMin >= 30;
              return (
                <article key={t.id} className={`req${old ? ' old' : ''}`}>
                  <div className="req-who">
                    <strong><Link to={`/agents/${t.agent_id}`}>{t.shop_name}</Link></strong>
                    <span className="muted small">
                      <span className="mono">{t.agent_code}</span> · سجّله {t.requested_by_type === 'AGENT' ? 'الوكيل من التطبيق' : 'موظف'} · {t.status === 'PENDING' ? ago(ageMin) : date(t.created_at)}
                    </span>
                  </div>
                  <div className="req-meta">
                    <small>الطريقة والمرجع</small>
                    <strong>{METHOD[t.method] ?? t.method} · <span className="mono" dir="ltr">{t.external_ref}</span></strong>
                    {t.notes && <span className="muted small">{t.notes}</span>}
                  </div>
                  <div className="req-amt">
                    <small>المبلغ</small>
                    <strong>{money(t.amount)}</strong>
                  </div>
                  <div className="req-actions">
                    {t.status === 'PENDING' && can('topups.approve') ? (<>
                      <button className="btn danger" disabled={act.busy} onClick={() => decide(t, false)}>رفض</button>
                      <button className="btn primary" disabled={act.busy} onClick={() => decide(t, true)}>طابقت التحويل · موافقة</button>
                    </>) : (
                      <span className="actions">
                        <Badge status={t.status} />
                        {t.decided_by_name && <small className="muted">{t.decided_by_name}{t.decision_note ? ` — ${t.decision_note}` : ''}</small>}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <Pager page={page} pageSize={25} total={data.total} onPage={(p) => setParams({ status, page: String(p) })} />
        </>
      )}
      {creating && <TopupRequestModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); void reload(); }} />}
    </>
  );
}

const ago = (min: number) => (min < 1 ? 'دلوقتي' : min < 60 ? `من ${min} دقيقة` : `من ${Math.floor(min / 60)} ساعة`);

// ======================================================================= transactions
interface TxRow {
  id: number; public_ref: string; status: string; amount: number; customer_fee: number; provider_commission: number; agent_commission: number;
  billing_account_masked: string; provider_ref: string | null; created_at: string; agent_id: number; agent_code: string; shop_name: string;
  service: string; provider: string;
}

const TX_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'الكل' },
  { value: 'MANUAL_REVIEW', label: 'محتاجة حل يدوي' },
  { value: 'UNKNOWN', label: 'قيد التأكيد' },
  { value: 'SUCCESS', label: 'نجحت' },
  { value: 'FAILED', label: 'فشلت' },
  { value: 'SENT', label: 'اتبعتت للمزود' },
  { value: 'HELD', label: 'محجوزة' },
];

export function TransactionsPage() {
  const [params, setParams] = useSearchParams();
  const [ref, setRef] = useState(params.get('ref') ?? '');
  const [account, setAccount] = useState(params.get('account') ?? '');
  const filters = {
    status: params.get('status') ?? '', agentId: params.get('agentId') ?? '', ref: params.get('ref') ?? '',
    account: params.get('account') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '',
    page: Number(params.get('page') ?? 1),
  };
  const { data, error } = useLoad(() => get<{ items: TxRow[]; total: number }>(`/admin/transactions${qs(filters)}`), [params.toString()]);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k !== 'page') p.delete('page'); setParams(p); };

  return (
    <>
      <PageHeader title="العمليات" subtitle={data ? `${count(data.total)} عملية حسب الفلتر الحالي` : undefined} />
      <form className="filters" onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(params); ref ? p.set('ref', ref) : p.delete('ref'); account ? p.set('account', account) : p.delete('account'); p.delete('page'); setParams(p); }}>
        <label className="search-input">
          <Icon name="search" />
          <span className="sr-only">رقم العملية</span>
          <input placeholder="رقم العملية TX…" dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} />
        </label>
        <label className="search-input">
          <Icon name="search" />
          <span className="sr-only">رقم العميل</span>
          <input placeholder="رقم العميل (موبايل / عداد)" dir="ltr" value={account} onChange={(e) => setAccount(e.target.value)} />
        </label>
        <input type="date" value={filters.from} onChange={(e) => set('from', e.target.value)} aria-label="من تاريخ" />
        <input type="date" value={filters.to} onChange={(e) => set('to', e.target.value)} aria-label="إلى تاريخ" />
        <button className="btn">بحث</button>
      </form>
      <div className="pills" role="tablist" aria-label="حالة العملية">
        {TX_FILTERS.map((f) => (
          <button key={f.value} role="tab" aria-selected={filters.status === f.value} className={`pill${filters.status === f.value ? ' on' : ''}`} onClick={() => set('status', f.value)}>{f.label}</button>
        ))}
      </div>
      {filters.agentId && <p className="muted">عمليات وكيل واحد — <button className="link" onClick={() => set('agentId', '')}>إلغاء الفلتر</button></p>}
      <ErrorBox error={error} />
      <section className="card flush">
        {data && data.items.length === 0 && <div className="empty">مفيش عمليات بالفلتر ده</div>}
        {data && data.items.length > 0 && (
          <>
            <table className="table nowrap">
              <thead><tr><th>المرجع</th><th>التاريخ</th><th>الوكيل</th><th>الخدمة</th><th>رقم العميل</th><th className="end">المبلغ</th><th className="end">ربح الشركة</th><th>الحالة</th></tr></thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id} className={t.status === 'MANUAL_REVIEW' ? 'flagged' : ''}>
                    <td><Link to={`/transactions/${t.id}`} className="mono">{t.public_ref}</Link></td>
                    <td className="small">{date(t.created_at)}</td>
                    <td><Link to={`/agents/${t.agent_id}`}>{t.shop_name}</Link><span className="cell-sub mono">{t.agent_code}</span></td>
                    <td>{t.service}<span className="cell-sub">{t.provider}</span></td>
                    <td className="mono" dir="ltr">{t.billing_account_masked}</td>
                    <td className="end">{money(t.amount)}</td>
                    <td className="end">{t.status === 'SUCCESS' ? money(t.provider_commission - t.agent_commission + t.customer_fee) : '—'}</td>
                    <td><Badge status={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={filters.page} pageSize={25} total={data.total} onPage={(p) => set('page', String(p))} />
          </>
        )}
      </section>
    </>
  );
}

interface TxDetail extends TxRow {
  provider_code: string | null; provider_message: string | null; inquiry_ref: string | null; status_checks: number;
  next_check_at: string | null; completed_at: string | null;
  events: { id: number; from_status: string | null; to_status: string; note: string | null; actor_type: string; created_at: string }[];
  ledger: { entry_id: number; entry_type: string; account: string; account_name: string; direction: 'D' | 'C'; amount: number; created_at: string }[];
  product: string | null; product_code: string | null; service_kind: string;
  receipt: Record<string, string> | null;
  disputes: { id: number; status: string; reason: string; created_at: string }[];
  riskEvents: { id: number; rule_code: string; action: string; detail: string; reviewed_at: string | null }[];
}
const RECEIPT_LABEL: Record<string, string> = { pin: 'الرقم السري', serial: 'الرقم المسلسل' };

const ACTOR: Record<string, string> = { SYSTEM: 'النظام', AGENT: 'الوكيل', ADMIN: 'موظف', PROVIDER: 'المزود' };

export function TransactionDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: t, error, reload } = useLoad(() => get<TxDetail>(`/admin/transactions/${id}`), [id]);
  const [disputing, setDisputing] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!t) return null;
  const resolvable = ['UNKNOWN', 'MANUAL_REVIEW'].includes(t.status) && can('transactions.resolve');
  const open = ['HELD', 'SENT', 'UNKNOWN', 'MANUAL_REVIEW'].includes(t.status);
  const activeDispute = t.disputes.find((d) => ['OPEN', 'INVESTIGATING', 'REFUND_PENDING'].includes(d.status));
  const canDispute = t.status === 'SUCCESS' && !activeDispute && can('disputes.manage');

  return (
    <>
      <BackLink to="/transactions">العمليات</BackLink>
      <div className="page-header">
        <div>
          <div className="actions">
            <h1 className="mono" dir="ltr">{t.public_ref}</h1>
            <Badge status={t.status} large />
          </div>
          <p className="muted">
            {t.service}{t.product && <> · {t.product}</>} — <Link to={`/agents/${t.agent_id}`}>{t.shop_name}</Link>
            {open && <> · {money(t.amount + t.customer_fee)} محجوزة من محفظة الوكيل</>}
          </p>
        </div>
        {canDispute && <div className="actions"><button className="btn" onClick={() => setDisputing(true)}><Icon name="ticket" size={16} />فتح شكوى</button></div>}
      </div>

      {activeDispute && (
        <div className="alert warn"><Icon name="ticket" /><span>فيه شكوى مفتوحة على العملية دي — <Link to={`/disputes/${activeDispute.id}`}>شكوى #{activeDispute.id}</Link> ({statusLabel(activeDispute.status)})</span></div>
      )}
      {t.riskEvents.length > 0 && (
        <div className="alert info"><Icon name="radar" /><span>
          نبّهت عليها قواعد المخاطر: {t.riskEvents.map((r) => `${r.detail}${r.reviewed_at ? ' (اتراجعت)' : ''}`).join(' · ')} — <Link to="/risk">التنبيهات</Link>
        </span></div>
      )}

      <div className={resolvable ? 'split' : ''}>
        <div>
          <Card>
            <dl className="facts">
              <div><dt>المبلغ</dt><dd>{money(t.amount)}</dd></div>
              <div><dt>رسوم العميل</dt><dd>{money(t.customer_fee)}</dd></div>
              <div><dt>عمولة الوكيل</dt><dd>{money(t.agent_commission)}</dd></div>
              <div><dt>عمولة المزود</dt><dd>{money(t.provider_commission)}</dd></div>
              <div><dt>رقم العميل</dt><dd className="mono" dir="ltr">{t.billing_account_masked}</dd></div>
              <div><dt>المزود</dt><dd>{t.provider}</dd></div>
              <div><dt>مرجع المزود</dt><dd className="mono" dir="ltr">{t.provider_ref ?? '—'}</dd></div>
              <div><dt>رد المزود</dt><dd>{t.provider_code ?? '—'} {t.provider_message ?? ''}</dd></div>
              <div><dt>مرجع الاستعلام</dt><dd className="mono">{t.inquiry_ref ?? '—'}</dd></div>
              <div><dt>متابعات الحالة</dt><dd>{count(t.status_checks)}{t.next_check_at && <span className="cell-sub">التالية {date(t.next_check_at)}</span>}</dd></div>
              <div><dt>بدأت</dt><dd>{date(t.created_at)}</dd></div>
              <div><dt>انتهت</dt><dd>{date(t.completed_at)}</dd></div>
              {t.product_code && <div><dt>الفئة</dt><dd>{t.product}<span className="cell-sub mono">{t.product_code}</span></dd></div>}
            </dl>
          </Card>

          {t.receipt && (
            <Card title="بيانات الكارت">
              <dl className="facts">
                {Object.entries(t.receipt).map(([k, v]) => <div key={k}><dt>{RECEIPT_LABEL[k] ?? k}</dt><dd className="mono" dir="ltr">{v}</dd></div>)}
              </dl>
              <p className="muted small">الرقم الكامل متشفر وبيظهر للوكيل اللي باع بس (للطباعة للعميل). الموظفين بيشوفوا آخر 4 أرقام عشان المطابقة مع المزود.</p>
            </Card>
          )}

          {t.disputes.length > 0 && (
            <section className="card flush">
              <div className="card-head"><h2>الشكاوى</h2></div>
              <table className="table compact">
                <tbody>
                  {t.disputes.map((d) => (
                    <tr key={d.id}><td><Link className="link strong" to={`/disputes/${d.id}`}>#{d.id}</Link></td><td>{REASON[d.reason] ?? d.reason}</td><td><Badge status={d.status} /></td><td>{date(d.created_at)}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <Card title="اللي حصل خطوة بخطوة">
            <ol className="timeline">
              {t.events.map((e) => (
                <li key={e.id}>
                  <span className="tl-rail"><span className={`tl-dot ${statusTone(e.to_status)}`} /><span className="tl-line" /></span>
                  <div className="tl-body">
                    <strong>{statusLabel(e.to_status)}</strong>
                    <small className="muted">{date(e.created_at)} · {ACTOR[e.actor_type] ?? e.actor_type}</small>
                    {e.note && <span className="small">{e.note}</span>}
                  </div>
                </li>
              ))}
            </ol>
          </Card>

          <section className="card flush">
            <div className="card-head"><h2>القيود المحاسبية</h2></div>
            {t.ledger.length === 0 ? <div className="empty">لا توجد قيود</div> : (
              <table className="table compact">
                <thead><tr><th>القيد</th><th>النوع</th><th>الحساب</th><th className="end">مدين</th><th className="end">دائن</th></tr></thead>
                <tbody>
                  {t.ledger.map((l, i) => (
                    <tr key={i}><td>{l.entry_id}</td><td className="mono">{l.entry_type}</td><td>{l.account_name}</td>
                      <td className="end">{l.direction === 'D' ? money(l.amount) : ''}</td><td className="end">{l.direction === 'C' ? money(l.amount) : ''}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
        {resolvable && <ResolvePanel t={t} onDone={() => void reload()} />}
      </div>
      {disputing && <OpenDisputeModal publicRef={t.public_ref} onClose={() => setDisputing(false)} />}
    </>
  );
}

function ResolvePanel({ t, onDone }: { t: TxDetail; onDone: () => void }) {
  const [outcome, setOutcome] = useState<'SUCCESS' | 'FAILED'>('SUCCESS');
  const [providerRef, setProviderRef] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const total = money(t.amount + t.customer_fee);
  return (
    <section className="card strong" aria-labelledby="resolve-title">
      <h2 id="resolve-title" style={{ marginBottom: 8 }}>حسم العملية يدويًا</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        {t.status === 'MANUAL_REVIEW' ? `المزود ما ردش بعد ${count(t.status_checks)} محاولة.` : 'العملية لسه قيد التأكيد.'} قبل ما تختار، كلّم المزود واتأكد من حالة العملية عنده.
      </p>
      <form onSubmit={(e) => {
        e.preventDefault();
        const label = outcome === 'SUCCESS' ? 'نجحت عند المزود' : `ما وصلتش — ${total} ترجع للوكيل`;
        if (!window.confirm(`تأكيد: ${label}؟\nالقرار نهائي وبيتسجّل باسمك.`)) return;
        void run(async () => { await post(`/admin/transactions/${t.id}/resolve`, { outcome, providerRef: providerRef || undefined, note }); onDone(); });
      }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="sr-only">النتيجة حسب المزود</legend>
          <label className="choice">
            <input type="radio" name="outcome" checked={outcome === 'SUCCESS'} onChange={() => setOutcome('SUCCESS')} />
            <span><strong>نجحت عند المزود</strong><small>المبلغ يروح للمزود، والوكيل ياخد عمولته</small></span>
          </label>
          <label className="choice">
            <input type="radio" name="outcome" checked={outcome === 'FAILED'} onChange={() => setOutcome('FAILED')} />
            <span><strong>ما وصلتش للمزود</strong><small>الـ {total} ترجع لمحفظة الوكيل كاملة</small></span>
          </label>
        </fieldset>
        {outcome === 'SUCCESS' && <Field label="رقم المرجع عند المزود"><input dir="ltr" value={providerRef} onChange={(e) => setProviderRef(e.target.value)} /></Field>}
        <Field label="سبب القرار (إجباري)" hint="مثلاً: اتصلت بدعم المزود وأكدوا — تذكرة رقم …">
          <textarea required minLength={5} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorBox error={error} />
        <button className="btn primary lg wide" disabled={busy}>{outcome === 'SUCCESS' ? 'تأكيد: نجحت عند المزود' : 'تأكيد: رجّع الفلوس للوكيل'}</button>
        <p className="muted small" style={{ marginBottom: 0 }}>القرار نهائي وبيتسجّل في سجل التدقيق باسمك ومعاه السبب.</p>
      </form>
    </section>
  );
}

// ======================================================================= providers
interface Provider { id: number; code: string; name: string; adapter: string; status: string; timeout_ms: number; low_float_alert: number; has_credentials: boolean; floatBalance: number; lowFloat: boolean }
interface Funding { id: number; provider_name: string; amount: number; external_ref: string; notes: string | null; status: string; requested_by_name: string; decided_by_name: string | null; created_at: string }

export function ProvidersPage() {
  const { can } = useAuth();
  const providers = useLoad(() => get<Provider[]>('/admin/providers'), []);
  const fundings = useLoad(() => get<Funding[]>('/admin/providers/fundings'), []);
  const [funding, setFunding] = useState<Provider | null>(null);
  const [editing, setEditing] = useState<{ p?: Provider } | null>(null);
  const [creds, setCreds] = useState<Provider | null>(null);
  const act = useAction();
  const reloadAll = () => { void providers.reload(); void fundings.reload(); };

  return (
    <>
      <PageHeader title="المزودين" subtitle="الرصيد المقدم عند كل مزود (Float) وبيانات الربط"
        actions={can('providers.manage') && <button className="btn primary" onClick={() => setEditing({})}><Icon name="plus" size={16} />مزود</button>} />
      <ErrorBox error={providers.error ?? act.error} />
      <Card>
        <table className="table">
          <thead><tr><th>المزود</th><th>الكود</th><th>الربط</th><th>الرصيد المقدم</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {providers.data?.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td><td className="mono">{p.code}</td>
                <td className="small"><span className="mono">{p.adapter}</span> • مهلة {p.timeout_ms / 1000} ث<br />
                  {p.has_credentials ? <span className="pos"><Icon name="check" size={14} /> بيانات الربط متسجلة</span> : <span className="neg"><Icon name="flag" size={14} /> بيانات الربط مش متسجلة</span>}</td>
                <td className={p.lowFloat ? 'neg' : ''}>{money(p.floatBalance)}{p.lowFloat && <> <Badge status="LOW" /></>}<br /><small className="muted">تنبيه تحت {money(p.low_float_alert)}</small></td>
                <td><Badge status={p.status} /></td>
                <td className="row-actions">
                  {can('providers.fund_request') && <button className="btn sm" onClick={() => setFunding(p)}>تمويل</button>}
                  {can('providers.manage') && <button className="btn sm ghost" onClick={() => setEditing({ p })}>إعدادات</button>}
                  {can('providers.manage') && <button className="btn sm ghost" onClick={() => setCreds(p)}><Icon name="key" size={14} />بيانات الربط</button>}
                  {can('providers.manage') && (
                    <button className="btn sm ghost" disabled={act.busy} onClick={() => {
                      const next = p.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
                      if (window.confirm(next === 'DISABLED' ? 'إيقاف المزود؟ العمليات هتتحول لمزود تاني لو متاح.' : 'تشغيل المزود؟')) {
                        void act.run(async () => { await patch(`/admin/providers/${p.id}/status`, { status: next }); reloadAll(); });
                      }
                    }}>{p.status === 'ACTIVE' ? 'إيقاف' : 'تشغيل'}</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="طلبات التمويل">
        {fundings.data?.length === 0 && <Empty />}
        {!!fundings.data?.length && (
          <table className="table compact">
            <thead><tr><th>#</th><th>المزود</th><th>المبلغ</th><th>المرجع</th><th>طلبه</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {fundings.data.map((f) => (
                <tr key={f.id}>
                  <td>{f.id}</td><td>{f.provider_name}</td><td>{money(f.amount)}</td><td className="mono" dir="ltr">{f.external_ref}</td>
                  <td>{f.requested_by_name}</td><td><Badge status={f.status} />{f.decided_by_name && <small className="muted"> {f.decided_by_name}</small>}</td>
                  <td className="row-actions">
                    {f.status === 'PENDING' && can('providers.fund_approve') && (<>
                      <button className="btn sm primary" disabled={act.busy} onClick={() => window.confirm(`تأكيد تمويل ${money(f.amount)}؟`) && void act.run(async () => { await post(`/admin/providers/fundings/${f.id}/approve`); reloadAll(); })}>موافقة</button>
                      <button className="btn sm ghost danger-text" disabled={act.busy} onClick={() => void act.run(async () => { await post(`/admin/providers/fundings/${f.id}/reject`); reloadAll(); })}>رفض</button>
                    </>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {funding && <FundingModal provider={funding} onClose={() => setFunding(null)} onDone={() => { setFunding(null); reloadAll(); }} />}
      {editing && <ProviderModal p={editing.p} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reloadAll(); }} />}
      {creds && <CredentialsModal p={creds} onClose={() => setCreds(null)} onDone={() => { setCreds(null); reloadAll(); }} />}
    </>
  );
}

function FundingModal({ provider, onClose, onDone }: { provider: Provider; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState('');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`طلب تمويل — ${provider.name}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(`/admin/providers/${provider.id}/fundings`, { amount: toPiasters(amount), externalRef: ref, notes: notes || undefined }); onDone(); }); }}>
        <Field label="المبلغ (ج)"><input required dir="ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="مرجع التحويل للمزود"><input required dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
        <Field label="ملاحظات"><input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>تسجيل الطلب</button>
      </form>
    </Modal>
  );
}

function ProviderModal({ p, onClose, onDone }: { p?: Provider; onClose: () => void; onDone: () => void }) {
  const adapters = useLoad(() => get<{ items: string[] }>('/admin/provider-admin/adapters'), []);
  const [code, setCode] = useState('');
  const [name, setName] = useState(p?.name ?? '');
  const [adapter, setAdapter] = useState(p?.adapter ?? '');
  const [timeout, setTimeoutS] = useState(String((p?.timeout_ms ?? 15000) / 1000));
  const [alert, setAlert] = useState(p ? String(p.low_float_alert / 100) : '10000');
  const { busy, error, run } = useAction();
  return (
    <Modal title={p ? `إعدادات ${p.name}` : 'مزود جديد'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const body = { name: name.trim(), timeoutMs: Math.round(Number(timeout) * 1000), lowFloatAlert: toPiasters(alert || '0') };
          if (p) await patch(`/admin/provider-admin/${p.id}`, body);
          else await post('/admin/provider-admin', { ...body, code: code.trim().toUpperCase(), adapter });
          onDone();
        });
      }}>
        {!p && <Field label="الكود" hint="مثلاً FAWRY أو AMAN"><input dir="ltr" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>}
        <Field label="الاسم"><input required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {!p && (
          <Field label="نوع الربط (Adapter)" hint="الربط البرمجي لازم يكون متكتب في النظام الأول">
            <select required value={adapter} onChange={(e) => setAdapter(e.target.value)}>
              <option value="" disabled>اختار…</option>
              {adapters.data?.items.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </Field>
        )}
        <Field label="مهلة الرد (ثانية)"><input dir="ltr" inputMode="numeric" value={timeout} onChange={(e) => setTimeoutS(e.target.value)} /></Field>
        <Field label="تنبيه لما الرصيد المقدم يقل عن (ج)"><input dir="ltr" inputMode="decimal" value={alert} onChange={(e) => setAlert(e.target.value)} /></Field>
        {!p && <p className="muted small">المزود الجديد بيبدأ موقوف. سجّل بيانات الربط، اربطه بالخدمات، موّله، وبعدين شغّله.</p>}
        <ErrorBox error={error ?? adapters.error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

/** بيانات الربط بتتبعت للسيرفر وتتشفر هناك — ما بترجعش للواجهة تاني أبدًا */
function CredentialsModal({ p, onClose, onDone }: { p: Provider; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<{ k: string; v: string }[]>([{ k: '', v: '' }]);
  const { busy, error, run, setError } = useAction();
  return (
    <Modal title={`بيانات الربط — ${p.name}`} onClose={onClose}>
      <form autoComplete="off" onSubmit={(e) => {
        e.preventDefault();
        const config = Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]));
        if (!Object.keys(config).length) return setError(new Error('اكتب مفتاح واحد على الأقل'));
        if (p.has_credentials && !window.confirm('البيانات الجديدة هتحل محل القديمة بالكامل. متأكد؟')) return;
        void run(async () => { await put(`/admin/providers/${p.id}/credentials`, { config }); onDone(); });
      }}>
        <div className="alert warn small">
          البيانات بتتشفر على السيرفر وما بتظهرش تاني لأي حد. {p.has_credentials && 'الحفظ هيستبدل البيانات الحالية كلها.'}
        </div>
        {rows.map((r, i) => (
          <div key={i} className="form-grid">
            <Field label="المفتاح"><input dir="ltr" placeholder="merchantCode" value={r.k} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} /></Field>
            <Field label="القيمة"><input dir="ltr" type="password" autoComplete="new-password" value={r.v} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))} /></Field>
          </div>
        ))}
        <button type="button" className="link" onClick={() => setRows([...rows, { k: '', v: '' }])}>+ مفتاح تاني</button>
        <ErrorBox error={error} />
        <div style={{ marginTop: 12 }}><button className="btn primary" disabled={busy}>حفظ وتشفير</button></div>
      </form>
    </Modal>
  );
}
