import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, patch, post, put, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, date, money, toPiasters, useAction, useLoad } from '../components/ui';
import { TopupRequestModal } from './Agents';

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
      <PageHeader title="شحن محافظ الوكلاء" subtitle="أي طلب لازم يوافق عليه موظف غير اللي سجّله"
        actions={can('topups.request') && <button className="btn primary" onClick={() => setCreating(true)}>+ طلب شحن</button>} />
      <Card>
        <div className="tabs">
          {['PENDING', 'APPROVED', 'REJECTED'].map((s) => (
            <button key={s} className={s === status ? 'on' : ''} onClick={() => setParams({ status: s })}><Badge status={s} /></button>
          ))}
        </div>
        <ErrorBox error={error ?? act.error} />
        {data && data.items.length === 0 && <Empty />}
        {data && data.items.length > 0 && (
          <>
            <table className="table">
              <thead><tr><th>#</th><th>الوكيل</th><th>المبلغ</th><th>الطريقة</th><th>المرجع</th><th>من</th><th>التاريخ</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id}>
                    <td>{t.id}</td>
                    <td><Link to={`/agents/${t.agent_id}`}>{t.shop_name}</Link> <small className="muted mono">{t.agent_code}</small></td>
                    <td><strong>{money(t.amount)}</strong></td>
                    <td>{METHOD[t.method] ?? t.method}</td>
                    <td className="mono" dir="ltr">{t.external_ref}</td>
                    <td>{t.requested_by_type === 'AGENT' ? 'الوكيل' : 'موظف'}</td>
                    <td>{date(t.created_at)}</td>
                    <td><Badge status={t.status} />{t.decided_by_name && <small className="muted"><br />{t.decided_by_name}</small>}</td>
                    <td className="row-actions">
                      {t.status === 'PENDING' && can('topups.approve') && (<>
                        <button className="btn sm primary" disabled={act.busy} onClick={() => decide(t, true)}>موافقة</button>
                        <button className="btn sm ghost danger-text" disabled={act.busy} onClick={() => decide(t, false)}>رفض</button>
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} pageSize={25} total={data.total} onPage={(p) => setParams({ status, page: String(p) })} />
          </>
        )}
      </Card>
      {creating && <TopupRequestModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); void reload(); }} />}
    </>
  );
}

// ======================================================================= transactions
interface TxRow {
  id: number; public_ref: string; status: string; amount: number; customer_fee: number; provider_commission: number; agent_commission: number;
  billing_account_masked: string; provider_ref: string | null; created_at: string; agent_id: number; agent_code: string; shop_name: string;
  service: string; provider: string;
}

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
      <PageHeader title="العمليات" />
      <Card>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(params); ref ? p.set('ref', ref) : p.delete('ref'); account ? p.set('account', account) : p.delete('account'); p.delete('page'); setParams(p); }}>
          <input placeholder="رقم العملية TX…" dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} />
          <input placeholder="رقم العميل (موبايل/عداد)" dir="ltr" value={account} onChange={(e) => setAccount(e.target.value)} />
          <select value={filters.status} onChange={(e) => set('status', e.target.value)}>
            <option value="">كل الحالات</option>
            {['SUCCESS', 'FAILED', 'UNKNOWN', 'MANUAL_REVIEW', 'HELD', 'SENT'].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <input type="date" value={filters.from} onChange={(e) => set('from', e.target.value)} aria-label="من" />
          <input type="date" value={filters.to} onChange={(e) => set('to', e.target.value)} aria-label="إلى" />
          <button className="btn">بحث</button>
        </form>
        {filters.agentId && <p className="muted">عمليات وكيل واحد — <button className="link" onClick={() => set('agentId', '')}>إلغاء الفلتر</button></p>}
        <ErrorBox error={error} />
        {data && data.items.length === 0 && <Empty />}
        {data && data.items.length > 0 && (
          <>
            <table className="table">
              <thead><tr><th>العملية</th><th>الخدمة</th><th>رقم العميل</th><th>المبلغ</th><th>ربح الشركة</th><th>الوكيل</th><th>المزود</th><th>التاريخ</th><th>الحالة</th></tr></thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id}>
                    <td><Link to={`/transactions/${t.id}`} className="mono">{t.public_ref}</Link></td>
                    <td>{t.service}</td>
                    <td className="mono" dir="ltr">{t.billing_account_masked}</td>
                    <td>{money(t.amount)}</td>
                    <td>{t.status === 'SUCCESS' ? money(t.provider_commission - t.agent_commission + t.customer_fee) : '—'}</td>
                    <td><Link to={`/agents/${t.agent_id}`}>{t.shop_name}</Link></td>
                    <td>{t.provider}</td>
                    <td>{date(t.created_at)}</td>
                    <td><Badge status={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={filters.page} pageSize={25} total={data.total} onPage={(p) => set('page', String(p))} />
          </>
        )}
      </Card>
    </>
  );
}

interface TxDetail extends TxRow {
  provider_code: string | null; provider_message: string | null; inquiry_ref: string | null; status_checks: number;
  next_check_at: string | null; completed_at: string | null;
  events: { id: number; from_status: string | null; to_status: string; note: string | null; actor_type: string; created_at: string }[];
  ledger: { entry_id: number; entry_type: string; account: string; account_name: string; direction: 'D' | 'C'; amount: number; created_at: string }[];
}

export function TransactionDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: t, error, reload } = useLoad(() => get<TxDetail>(`/admin/transactions/${id}`), [id]);
  const [resolving, setResolving] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!t) return null;
  const resolvable = ['UNKNOWN', 'MANUAL_REVIEW'].includes(t.status) && can('transactions.resolve');

  return (
    <>
      <PageHeader title={`العملية ${t.public_ref}`} subtitle={`${t.service} — ${t.shop_name}`}
        actions={resolvable && <button className="btn primary" onClick={() => setResolving(true)}>حسم يدوي</button>} />
      <div className="tiles">
        <div className="tile"><span className="muted">الحالة</span><strong><Badge status={t.status} /></strong></div>
        <div className="tile"><span className="muted">المبلغ</span><strong>{money(t.amount)}</strong><small className="muted">رسوم: {money(t.customer_fee)}</small></div>
        <div className="tile"><span className="muted">عمولة المزود / الوكيل</span><strong className="small">{money(t.provider_commission)} / {money(t.agent_commission)}</strong></div>
        <div className="tile"><span className="muted">المزود</span><strong className="small">{t.provider}</strong><small className="muted mono" dir="ltr">{t.provider_ref ?? '—'}</small></div>
      </div>
      <div className="grid-2">
        <Card title="تفاصيل">
          <dl className="kv">
            <dt>رقم العميل</dt><dd className="mono" dir="ltr">{t.billing_account_masked}</dd>
            <dt>رد المزود</dt><dd>{t.provider_code ?? '—'} {t.provider_message ?? ''}</dd>
            <dt>مرجع الاستعلام</dt><dd className="mono">{t.inquiry_ref ?? '—'}</dd>
            <dt>مرات الاستعلام عن الحالة</dt><dd>{t.status_checks}{t.next_check_at && ` — التالي ${date(t.next_check_at)}`}</dd>
            <dt>بدأت</dt><dd>{date(t.created_at)}</dd>
            <dt>انتهت</dt><dd>{date(t.completed_at)}</dd>
          </dl>
        </Card>
        <Card title="مسار الحالة">
          <ol className="timeline">
            {t.events.map((e) => (
              <li key={e.id}><Badge status={e.to_status} /> <small className="muted">{date(e.created_at)} — {e.actor_type}</small>{e.note && <div className="small">{e.note}</div>}</li>
            ))}
          </ol>
        </Card>
      </div>
      <Card title="القيود المحاسبية">
        {t.ledger.length === 0 ? <Empty /> : (
          <table className="table compact">
            <thead><tr><th>القيد</th><th>النوع</th><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead>
            <tbody>
              {t.ledger.map((l, i) => (
                <tr key={i}><td>{l.entry_id}</td><td className="mono">{l.entry_type}</td><td>{l.account_name}</td>
                  <td>{l.direction === 'D' ? money(l.amount) : ''}</td><td>{l.direction === 'C' ? money(l.amount) : ''}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {resolving && <ResolveModal id={t.id} onClose={() => setResolving(false)} onDone={() => { setResolving(false); void reload(); }} />}
    </>
  );
}

function ResolveModal({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const [outcome, setOutcome] = useState<'SUCCESS' | 'FAILED'>('SUCCESS');
  const [providerRef, setProviderRef] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="حسم العملية يدويًا" onClose={onClose}>
      <div className="alert warn">⚠️ اعمل كده بس بعد تأكيد مكتوب من المزود. «ناجحة» = الفلوس تروح للمزود. «فاشلة» = الفلوس ترجع لمحفظة الوكيل.</div>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(`/admin/transactions/${id}/resolve`, { outcome, providerRef: providerRef || undefined, note }); onDone(); }); }}>
        <Field label="النتيجة حسب المزود">
          <select value={outcome} onChange={(e) => setOutcome(e.target.value as 'SUCCESS' | 'FAILED')}>
            <option value="SUCCESS">ناجحة عند المزود</option><option value="FAILED">فاشلة / لم تصل للمزود</option>
          </select>
        </Field>
        <Field label="مرجع المزود (لو ناجحة)"><input dir="ltr" value={providerRef} onChange={(e) => setProviderRef(e.target.value)} /></Field>
        <Field label="ملاحظة (إلزامي)" hint="مثلاً: تم التأكيد مع دعم المزود — تذكرة رقم …"><textarea required minLength={5} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>تأكيد</button>
      </form>
    </Modal>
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
        actions={can('providers.manage') && <button className="btn primary" onClick={() => setEditing({})}>＋ مزود</button>} />
      <ErrorBox error={providers.error ?? act.error} />
      <Card>
        <table className="table">
          <thead><tr><th>المزود</th><th>الكود</th><th>الربط</th><th>الرصيد المقدم</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {providers.data?.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td><td className="mono">{p.code}</td>
                <td className="small"><span className="mono">{p.adapter}</span> • مهلة {p.timeout_ms / 1000} ث<br />
                  {p.has_credentials ? <span className="pos">✓ بيانات الربط متسجلة</span> : <span className="neg">⚑ بيانات الربط مش متسجلة</span>}</td>
                <td className={p.lowFloat ? 'neg' : ''}>{money(p.floatBalance)}{p.lowFloat && ' ⚑ قليل'}<br /><small className="muted">تنبيه تحت {money(p.low_float_alert)}</small></td>
                <td><Badge status={p.status} /></td>
                <td className="row-actions">
                  {can('providers.fund_request') && <button className="btn sm" onClick={() => setFunding(p)}>تمويل</button>}
                  {can('providers.manage') && <button className="btn sm ghost" onClick={() => setEditing({ p })}>إعدادات</button>}
                  {can('providers.manage') && <button className="btn sm ghost" onClick={() => setCreds(p)}>🔑 بيانات الربط</button>}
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
        <button type="button" className="link" onClick={() => setRows([...rows, { k: '', v: '' }])}>＋ مفتاح تاني</button>
        <ErrorBox error={error} />
        <div style={{ marginTop: 12 }}><button className="btn primary" disabled={busy}>حفظ وتشفير</button></div>
      </form>
    </Modal>
  );
}
