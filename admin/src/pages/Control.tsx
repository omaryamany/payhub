/**
 * الرقابة: الشكاوى، المخاطر والاحتيال، ومطابقة كشوف المزودين.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { download, get, patch, post, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import {
  BackLink, Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, count, date, money, statusLabel, toPiasters, useAction, useLoad,
} from '../components/ui';

interface Page<T> { items: T[]; total: number }
const egpText = (p: number) => (p / 100).toFixed(2).replace(/\.00$/, '');
/** تاريخ امبارح بتوقيت القاهرة (يوم مقفول ينفع يتطابق) */
const yesterday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() - 86_400_000));

// =================================================================== الشكاوى
export const REASON: Record<string, string> = {
  NOT_RECEIVED: 'العميل ما استلمش', WRONG_ACCOUNT: 'رقم غلط', WRONG_AMOUNT: 'مبلغ غلط', DUPLICATE: 'عملية مكررة', OTHER: 'سبب تاني',
};
const DISPUTE_ACTION: Record<string, string> = {
  OPENED: 'اتفتحت الشكوى', ASSIGNED: 'استلمها موظف', NOTE: 'ملاحظة', REFUND_REQUESTED: 'طلب رد مبلغ', REFUND_APPROVED: 'اتوافق على رد المبلغ',
  REFUND_REJECTED: 'اترفض رد المبلغ — رجعت للتحقيق', RESOLVED: 'اتقفلت من غير إجراء', REJECTED: 'اترفضت',
};
const ACTION_TONE: Record<string, string> = { REFUND_APPROVED: 'good', RESOLVED: 'good', REJECTED: 'bad', REFUND_REJECTED: 'bad', REFUND_REQUESTED: 'warn', OPENED: 'warn' };
const OUTCOME: Record<string, string> = { REFUND: 'اترد المبلغ', NO_ACTION: 'من غير إجراء' };
const OPENED_BY: Record<string, string> = { AGENT: 'الوكيل من التطبيق', ADMIN: 'موظف نيابة عن الوكيل' };

interface DisputeRow {
  id: number; reason: string; description: string; status: string; outcome: string | null; opened_by_type: string; created_at: string; updated_at: string;
  resolved_at: string | null; transaction_id: number; public_ref: string; amount: number; billing_account_masked: string; service: string;
  agent_id: number; agent_code: string; shop_name: string; assigned_to_name: string | null;
}

const DISPUTE_TABS = [
  { key: 'ACTIVE', label: 'مفتوحة' }, { key: 'mine', label: 'معايا' }, { key: 'OPEN', label: 'جديدة' },
  { key: 'REFUND_PENDING', label: 'مستنية موافقة' }, { key: 'RESOLVED', label: 'اتحلت' }, { key: 'REJECTED', label: 'مرفوضة' },
];

export function DisputesPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'ACTIVE';
  const page = Number(params.get('page') ?? 1);
  const { data, error } = useLoad(() => get<Page<DisputeRow> & { counts: Record<string, number> }>(
    `/admin/disputes${qs(tab === 'mine' ? { status: 'ACTIVE', mine: '1', page } : { status: tab, page })}`), [tab, page]);
  const c = data?.counts ?? {};
  const active = (c.OPEN ?? 0) + (c.INVESTIGATING ?? 0) + (c.REFUND_PENDING ?? 0);
  const badge = (k: string) => (k === 'ACTIVE' ? active : k === 'mine' ? null : c[k] ?? 0);

  return (
    <>
      <PageHeader title="الشكاوى" subtitle="شكاوى الوكلاء على عمليات ناجحة — أي رد مبلغ بيعدّي على موافقة موظف تاني" />
      <div className="pills" role="tablist" aria-label="حالة الشكوى">
        {DISPUTE_TABS.map((t) => {
          const n = badge(t.key);
          return (
            <button key={t.key} role="tab" aria-selected={t.key === tab} className={`pill${t.key === tab ? ' on' : ''}`} onClick={() => setParams({ tab: t.key })}>
              {t.label}{n ? <span className="pill-count">{count(n)}</span> : null}
            </button>
          );
        })}
      </div>
      <ErrorBox error={error} />
      {data && data.items.length === 0 && <div className="card empty">{tab === 'ACTIVE' || tab === 'mine' ? 'مفيش شكاوى مفتوحة. كله تمام.' : 'لا توجد شكاوى'}</div>}
      {data && data.items.length > 0 && (
        <section className="card flush">
          <table className="table">
            <thead><tr><th>الشكوى</th><th>الوكيل</th><th>العملية</th><th>السبب</th><th>الحالة</th><th>مع</th></tr></thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id}>
                  <td><Link className="link strong" to={`/disputes/${d.id}`}>#{d.id}</Link><span className="cell-sub">{date(d.created_at)}</span></td>
                  <td><Link to={`/agents/${d.agent_id}`}>{d.shop_name}</Link><span className="cell-sub mono">{d.agent_code}</span></td>
                  <td><span className="mono" dir="ltr">{d.public_ref}</span><span className="cell-sub">{d.service} · {money(d.amount)}</span></td>
                  <td>{REASON[d.reason] ?? d.reason}<span className="cell-sub clamp">{d.description}</span></td>
                  <td><Badge status={d.status} />{d.outcome && <span className="cell-sub">{OUTCOME[d.outcome]}</span>}</td>
                  <td>{d.assigned_to_name ?? <span className="muted">لسه محدش</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pageSize={25} total={data.total} onPage={(p) => setParams({ tab, page: String(p) })} />
        </section>
      )}
    </>
  );
}

interface DisputeDetail extends DisputeRow {
  opened_by_id: number | null; assigned_to: number | null; resolution_note: string | null; adjustment_id: number | null;
  adjustment_status: string | null; adjustment_amount: number | null; tx_status: string; customer_fee: number; provider_ref: string | null;
  tx_created_at: string; product: string | null; provider: string;
  events: { id: number; actor_type: string; actor_id: number | null; action: string; note: string | null; created_at: string; actor_name: string | null }[];
}

export function DisputeDetailPage() {
  const { id } = useParams();
  const { can, me } = useAuth();
  const { data: d, error, reload } = useLoad(() => get<DisputeDetail>(`/admin/disputes/${id}`), [id]);
  const act = useAction();
  const [note, setNote] = useState('');
  if (error) return <ErrorBox error={error} />;
  if (!d) return null;
  const open = ['OPEN', 'INVESTIGATING'].includes(d.status);
  const manage = can('disputes.manage');
  const mine = d.assigned_to === me?.id;

  return (
    <>
      <BackLink to="/disputes">الشكاوى</BackLink>
      <div className="page-header">
        <div>
          <div className="actions"><h1>شكوى #{d.id}</h1><Badge status={d.status} large /></div>
          <p className="muted">
            {REASON[d.reason]} — <Link to={`/agents/${d.agent_id}`}>{d.shop_name}</Link> · فتحها {OPENED_BY[d.opened_by_type] ?? d.opened_by_type} {date(d.created_at)}
          </p>
        </div>
        {manage && open && !mine && (
          <div className="actions">
            <button className="btn primary" disabled={act.busy} onClick={() => void act.run(async () => { await post(`/admin/disputes/${d.id}/take`); await reload(); })}>
              <Icon name="check" size={16} />{d.assigned_to ? 'استلمها بدل ' + d.assigned_to_name : 'استلم الشكوى'}
            </button>
          </div>
        )}
      </div>
      <ErrorBox error={act.error} />

      <div className="split">
        <div>
          <Card title="شكوى الوكيل">
            <p className="quote">{d.description}</p>
          </Card>
          <Card title="العملية" actions={<Link className="link small" to={`/transactions/${d.transaction_id}`}>تفاصيل العملية</Link>}>
            <dl className="facts">
              <div><dt>المرجع</dt><dd className="mono" dir="ltr">{d.public_ref}</dd></div>
              <div><dt>الخدمة</dt><dd>{d.service}{d.product && <span className="cell-sub">{d.product}</span>}</dd></div>
              <div><dt>المبلغ</dt><dd>{money(d.amount)}{d.customer_fee > 0 && <span className="cell-sub">+ رسوم {money(d.customer_fee)}</span>}</dd></div>
              <div><dt>رقم العميل</dt><dd className="mono" dir="ltr">{d.billing_account_masked}</dd></div>
              <div><dt>المزود</dt><dd>{d.provider}</dd></div>
              <div><dt>مرجع المزود</dt><dd className="mono" dir="ltr">{d.provider_ref ?? '—'}</dd></div>
              <div><dt>حالة العملية</dt><dd>{statusLabel(d.tx_status)}</dd></div>
              <div><dt>وقت العملية</dt><dd>{date(d.tx_created_at)}</dd></div>
            </dl>
          </Card>
          <Card title="اللي حصل">
            <ol className="timeline">
              {d.events.map((e) => (
                <li key={e.id}>
                  <span className="tl-rail"><span className={`tl-dot ${ACTION_TONE[e.action] ?? ''}`} /><span className="tl-line" /></span>
                  <div className="tl-body">
                    <strong>{DISPUTE_ACTION[e.action] ?? e.action}</strong>
                    <small className="muted">{date(e.created_at)} · {e.actor_type === 'AGENT' ? 'الوكيل' : e.actor_name ?? 'النظام'}</small>
                    {e.note && <span className="small">{e.note}</span>}
                  </div>
                </li>
              ))}
            </ol>
            {manage && !['RESOLVED', 'REJECTED'].includes(d.status) && (
              <form className="inline-form" onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => { await post(`/admin/disputes/${d.id}/notes`, { note: note.trim() }); setNote(''); await reload(); });
              }}>
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ضيف ملاحظة للمتابعة (مكالمة مع المزود، رد الوكيل…)" maxLength={500} aria-label="ملاحظة" />
                <button className="btn" disabled={act.busy || note.trim().length < 2}>إضافة</button>
              </form>
            )}
          </Card>
        </div>

        <aside>
          {d.status === 'REFUND_PENDING' && (
            <div className="card strong">
              <h2>رد مبلغ مستني موافقة</h2>
              <p className="muted small">طلب تسوية بـ {money(d.adjustment_amount)} لمحفظة الوكيل. الشكوى هتتقفل لوحدها أول ما موظف تاني يوافق عليه.</p>
              {can('adjustments.approve') && <Link className="btn wide" to="/adjustments">افتح طلبات التسوية</Link>}
            </div>
          )}
          {['RESOLVED', 'REJECTED'].includes(d.status) && (
            <div className="card">
              <h2>{d.status === 'RESOLVED' ? 'اتحلت' : 'اترفضت'}</h2>
              <dl className="kv">
                {d.outcome && <><dt>النتيجة</dt><dd>{OUTCOME[d.outcome]}</dd></>}
                {d.adjustment_amount != null && <><dt>المبلغ المردود</dt><dd>{money(d.adjustment_amount)}</dd></>}
                <dt>اتقفلت</dt><dd>{date(d.resolved_at)}</dd>
                {d.resolution_note && <><dt>السبب</dt><dd>{d.resolution_note}</dd></>}
              </dl>
            </div>
          )}
          {open && manage && (mine
            ? <ResolveDispute d={d} onDone={() => void reload()} />
            : <div className="card"><p className="muted small">{d.assigned_to ? `الشكوى مع ${d.assigned_to_name}.` : 'الشكوى لسه محدش استلمها.'} استلمها الأول عشان تقدر تقفلها.</p></div>)}
        </aside>
      </div>
    </>
  );
}

function ResolveDispute({ d, onDone }: { d: DisputeDetail; onDone: () => void }) {
  const { can } = useAuth();
  const canRefund = can('adjustments.request');
  const max = d.amount + d.customer_fee;
  const [outcome, setOutcome] = useState<'REFUND' | 'NO_ACTION' | 'REJECT'>(canRefund ? 'REFUND' : 'NO_ACTION');
  const [amount, setAmount] = useState(egpText(d.amount));
  const [note, setNote] = useState('');
  const { busy, error, run, setError } = useAction();
  const piasters = toPiasters(amount);
  return (
    <div className="card strong">
      <h2>قفل الشكوى</h2>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (outcome === 'REFUND' && (!Number.isFinite(piasters) || piasters <= 0 || piasters > max)) return setError(new Error(`المبلغ لازم يبقى بين 0.01 و ${egpText(max)} ج`));
        void run(async () => {
          await post(`/admin/disputes/${d.id}/resolve`, { outcome, note: note.trim(), ...(outcome === 'REFUND' ? { amount: piasters } : {}) });
          onDone();
        });
      }}>
        <fieldset className="choices">
          <legend className="sr-only">القرار</legend>
          <label className="choice">
            <input type="radio" name="outcome" checked={outcome === 'REFUND'} disabled={!canRefund} onChange={() => setOutcome('REFUND')} />
            <span><strong>رد المبلغ للوكيل</strong><small>{canRefund ? 'طلب تسوية دائن بموافقة موظف تاني' : 'محتاج صلاحية طلب تسوية'}</small></span>
          </label>
          <label className="choice">
            <input type="radio" name="outcome" checked={outcome === 'NO_ACTION'} onChange={() => setOutcome('NO_ACTION')} />
            <span><strong>اتحلت من غير رد</strong><small>المزود أكد وصول الخدمة، أو اتحلت بطريقة تانية</small></span>
          </label>
          <label className="choice">
            <input type="radio" name="outcome" checked={outcome === 'REJECT'} onChange={() => setOutcome('REJECT')} />
            <span><strong>رفض الشكوى</strong><small>الشكوى مش في محلها</small></span>
          </label>
        </fieldset>
        {outcome === 'REFUND' && <Field label="المبلغ (ج)" hint={`أقصى حاجة ${money(max)} (المبلغ + الرسوم)`}><input dir="ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>}
        <Field label={outcome === 'REJECT' ? 'سبب الرفض' : 'ملخص القرار'} hint="بيظهر للوكيل في التطبيق">
          <textarea rows={3} required minLength={5} maxLength={255} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorBox error={error} />
        <button className={`btn wide ${outcome === 'REJECT' ? 'danger' : 'primary'}`} disabled={busy}>
          {outcome === 'REFUND' ? `اطلب رد ${Number.isFinite(piasters) ? money(piasters) : ''}` : outcome === 'REJECT' ? 'رفض الشكوى' : 'قفل الشكوى'}
        </button>
      </form>
    </div>
  );
}

/** فتح شكوى من صفحة العملية (نيابة عن الوكيل لما يتصل بالدعم) */
export function OpenDisputeModal({ publicRef, onClose }: { publicRef: string; onClose: () => void }) {
  const nav = useNavigate();
  const [reason, setReason] = useState('NOT_RECEIVED');
  const [description, setDescription] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="فتح شكوى على العملية" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const r = await post<{ id: number }>('/admin/disputes', { ref: publicRef, reason, description: description.trim() });
          nav(`/disputes/${r.id}`);
        });
      }}>
        <Field label="السبب">
          <select value={reason} onChange={(e) => setReason(e.target.value)}>
            {Object.entries(REASON).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="الوكيل بيقول إيه؟"><textarea rows={4} required minLength={5} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>فتح الشكوى</button>
      </form>
    </Modal>
  );
}

// =================================================================== المخاطر
interface Rule {
  id: number; code: string; kind: string; name_ar: string; window_minutes: number; max_count: number | null; max_amount: number | null;
  action: 'BLOCK' | 'FLAG'; is_active: boolean; updated_at: string; updated_by_name: string | null; hits7d: number;
}
interface RiskEvent {
  id: number; rule_code: string; action: string; account_masked: string | null; amount: number; detail: string; created_at: string;
  reviewed_at: string | null; review_note: string | null; transaction_id: number | null; public_ref: string | null; tx_status: string | null;
  agent_id: number; agent_code: string; shop_name: string; service: string; reviewed_by_name: string | null;
}
interface Blocked { id: number; account_masked: string; reason: string; created_at: string; created_by_name: string }

const RULE_KIND: Record<string, { label: string; count: boolean; amount: boolean }> = {
  DUPLICATE: { label: 'نفس الرقم ونفس المبلغ من نفس الوكيل', count: true, amount: false },
  AGENT_VELOCITY: { label: 'عدد عمليات الوكيل في فترة', count: true, amount: false },
  ACCOUNT_VELOCITY: { label: 'عدد عمليات على نفس الرقم في فترة', count: true, amount: false },
  ACCOUNT_AMOUNT: { label: 'إجمالي المبالغ على نفس الرقم في فترة', count: false, amount: true },
  LARGE_AMOUNT: { label: 'عملية واحدة بمبلغ كبير', count: false, amount: true },
};
const windowText = (m: number) => (m >= 1440 && m % 1440 === 0 ? `${count(m / 1440)} يوم` : m >= 60 && m % 60 === 0 ? `${count(m / 60)} ساعة` : `${count(m)} دقيقة`);
const ruleText = (r: Rule) => {
  switch (r.kind) {
    case 'DUPLICATE': return `أكتر من ${count(r.max_count)} في ${windowText(r.window_minutes)}`;
    case 'LARGE_AMOUNT': return `أكبر من ${money(r.max_amount)}`;
    case 'ACCOUNT_AMOUNT': return `أكتر من ${money(r.max_amount)} في ${windowText(r.window_minutes)}`;
    default: return `أكتر من ${count(r.max_count)} عملية في ${windowText(r.window_minutes)}`;
  }
};

export function RiskPage() {
  const { can } = useAuth();
  const manage = can('risk.manage');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'events';
  return (
    <>
      <PageHeader title="المخاطر والاحتيال" subtitle="كل عملية بتتفحص قبل ما فلوس تتحرك: قايمة المنع، التكرار، والسرعة غير الطبيعية" />
      <div className="pills" role="tablist" aria-label="أقسام المخاطر">
        {[['events', 'التنبيهات'], ['rules', 'القواعد'], ['blocklist', 'قايمة المنع']].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`pill${tab === k ? ' on' : ''}`} onClick={() => setParams({ tab: k })}>{l}</button>
        ))}
      </div>
      {tab === 'events' && <RiskEvents manage={manage} />}
      {tab === 'rules' && <RiskRules manage={manage} />}
      {tab === 'blocklist' && <Blocklist manage={manage} />}
    </>
  );
}

function RiskEvents({ manage }: { manage: boolean }) {
  const [status, setStatus] = useState<'OPEN' | 'REVIEWED'>('OPEN');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const [reviewing, setReviewing] = useState<RiskEvent | null>(null);
  const { data, error, reload } = useLoad(() => get<Page<RiskEvent>>(`/admin/risk/events${qs({ status, action, page })}`), [status, action, page]);
  return (
    <>
      <div className="filters-row">
        <div className="seg" role="group" aria-label="الحالة">
          <button className={status === 'OPEN' ? 'on' : ''} onClick={() => { setStatus('OPEN'); setPage(1); }}>مستنية مراجعة</button>
          <button className={status === 'REVIEWED' ? 'on' : ''} onClick={() => { setStatus('REVIEWED'); setPage(1); }}>اتراجعت</button>
        </div>
        <div className="seg" role="group" aria-label="النوع">
          {[['', 'الكل'], ['BLOCK', 'اتمنعت'], ['FLAG', 'تنبيه بس']].map(([k, l]) => (
            <button key={k} className={action === k ? 'on' : ''} onClick={() => { setAction(k); setPage(1); }}>{l}</button>
          ))}
        </div>
      </div>
      <ErrorBox error={error} />
      {data && data.items.length === 0 && <div className="card empty">{status === 'OPEN' ? 'مفيش تنبيهات مستنية. كله تمام.' : 'لا توجد تنبيهات'}</div>}
      {data && data.items.length > 0 && (
        <section className="card flush">
          <table className="table">
            <thead><tr><th>الوقت</th><th>القاعدة</th><th>الوكيل</th><th>العملية</th><th>التفاصيل</th><th /></tr></thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td>{date(e.created_at)}</td>
                  <td><Badge status={e.action} /><span className="cell-sub mono">{e.rule_code}</span></td>
                  <td><Link to={`/agents/${e.agent_id}`}>{e.shop_name}</Link><span className="cell-sub mono">{e.agent_code}</span></td>
                  <td>
                    {e.service} · {money(e.amount)}
                    <span className="cell-sub"><span className="mono" dir="ltr">{e.account_masked}</span>
                      {e.transaction_id && <> · <Link to={`/transactions/${e.transaction_id}`} className="mono" dir="ltr">{e.public_ref}</Link> {statusLabel(e.tx_status ?? '')}</>}
                      {!e.transaction_id && ' · ما اتنفذتش'}
                    </span>
                  </td>
                  <td className="small">{e.detail}{e.reviewed_at && <span className="cell-sub">راجعها {e.reviewed_by_name}: {e.review_note}</span>}</td>
                  <td className="end">{manage && !e.reviewed_at && <button className="btn sm" onClick={() => setReviewing(e)}>مراجعة</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </section>
      )}
      {reviewing && <NoteModal title="مراجعة التنبيه" label="إيه اللي اتعمل؟" hint="مثلًا: اتصلنا بالوكيل والعميل معروف"
        path={`/admin/risk/events/${reviewing.id}/review`} field="note" onClose={() => setReviewing(null)} onDone={() => { setReviewing(null); void reload(); }} />}
    </>
  );
}

function RiskRules({ manage }: { manage: boolean }) {
  const { data, error, reload } = useLoad(() => get<Rule[]>('/admin/risk/rules'), []);
  const [editing, setEditing] = useState<Rule | null>(null);
  return (
    <>
      <div className="alert info"><Icon name="info" /><span><strong>منع</strong>: العملية بتترفض قبل ما رصيد يتحجز. <strong>تنبيه</strong>: العملية بتعدّي وبتظهر هنا للمراجعة.</span></div>
      <ErrorBox error={error} />
      {data && (
        <section className="card flush">
          <table className="table">
            <thead><tr><th>القاعدة</th><th>الشرط</th><th>الإجراء</th><th className="end">آخر 7 أيام</th><th>آخر تعديل</th><th /></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className={r.is_active ? '' : 'muted'}>
                  <td><strong>{r.name_ar}</strong><span className="cell-sub">{RULE_KIND[r.kind]?.label}</span></td>
                  <td>{ruleText(r)}</td>
                  <td>{r.is_active ? <Badge status={r.action} /> : <Badge status="DISABLED" />}</td>
                  <td className="end">{count(r.hits7d)}</td>
                  <td>{r.updated_by_name ?? 'الإعداد الأولي'}<span className="cell-sub">{date(r.updated_at)}</span></td>
                  <td className="end">{manage && <button className="btn sm ghost" onClick={() => setEditing(r)}><Icon name="edit" size={15} />تعديل</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {editing && <RuleModal r={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); }} />}
    </>
  );
}

function RuleModal({ r, onClose, onDone }: { r: Rule; onClose: () => void; onDone: () => void }) {
  const k = RULE_KIND[r.kind] ?? { count: true, amount: true, label: '' };
  const [windowMinutes, setWindow] = useState(String(r.window_minutes));
  const [maxCount, setMaxCount] = useState(String(r.max_count ?? ''));
  const [maxAmount, setMaxAmount] = useState(r.max_amount != null ? egpText(r.max_amount) : '');
  const [action, setAction] = useState(r.action);
  const [active, setActive] = useState(r.is_active);
  const { busy, error, run, setError } = useAction();
  return (
    <Modal title={r.name_ar} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const amount = k.amount ? toPiasters(maxAmount) : undefined;
        if (k.amount && !(Number(amount) > 0)) return setError(new Error('المبلغ غير صحيح'));
        void run(async () => {
          await patch(`/admin/risk/rules/${r.id}`, {
            ...(r.kind !== 'LARGE_AMOUNT' ? { windowMinutes: Number(windowMinutes) } : {}),
            ...(k.count ? { maxCount: Number(maxCount) } : {}), ...(k.amount ? { maxAmount: amount } : {}), action, isActive: active,
          });
          onDone();
        });
      }}>
        <p className="muted small">{k.label}</p>
        <div className="form-grid">
          {r.kind !== 'LARGE_AMOUNT' && <Field label="الفترة (دقايق)" hint={windowText(Number(windowMinutes) || 0)}><input dir="ltr" inputMode="numeric" required value={windowMinutes} onChange={(e) => setWindow(e.target.value)} /></Field>}
          {k.count && <Field label="أقصى عدد"><input dir="ltr" inputMode="numeric" required value={maxCount} onChange={(e) => setMaxCount(e.target.value)} /></Field>}
          {k.amount && <Field label="الحد (ج)"><input dir="ltr" inputMode="decimal" required value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} /></Field>}
        </div>
        <fieldset className="choices">
          <legend>لما القاعدة تنطبق</legend>
          <label className="choice"><input type="radio" checked={action === 'BLOCK'} onChange={() => setAction('BLOCK')} /><span><strong>امنع العملية</strong><small>الوكيل بيشوف رسالة إن العملية اترفضت</small></span></label>
          <label className="choice"><input type="radio" checked={action === 'FLAG'} onChange={() => setAction('FLAG')} /><span><strong>نبّه بس</strong><small>العملية بتعدّي وبتتسجل للمراجعة</small></span></label>
        </fieldset>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> القاعدة شغالة</label>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

function Blocklist({ manage }: { manage: boolean }) {
  const { data, error, reload } = useLoad(() => get<{ items: Blocked[] }>('/admin/risk/blocklist'), []);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Blocked | null>(null);
  return (
    <>
      <div className="list-head">
        <p className="muted small">الأرقام هنا متخزنة متشفرة — مش ممكن تتقري تاني، بس النظام يقدر يعرفها لما حد يحاول يدفع لها.</p>
        {manage && <button className="btn primary" onClick={() => setAdding(true)}><Icon name="ban" size={16} />منع رقم</button>}
      </div>
      <ErrorBox error={error} />
      {data && data.items.length === 0 && <div className="card empty">مفيش أرقام ممنوعة</div>}
      {data && data.items.length > 0 && (
        <section className="card flush">
          <table className="table">
            <thead><tr><th>الرقم</th><th>السبب</th><th>اتمنع</th><th /></tr></thead>
            <tbody>
              {data.items.map((b) => (
                <tr key={b.id}>
                  <td className="mono" dir="ltr">{b.account_masked}</td>
                  <td>{b.reason}</td>
                  <td>{b.created_by_name}<span className="cell-sub">{date(b.created_at)}</span></td>
                  <td className="end">{manage && <button className="btn sm ghost" onClick={() => setRemoving(b)}>رفع المنع</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {adding && <BlockModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); void reload(); }} />}
      {removing && <NoteModal title={`رفع المنع عن ${removing.account_masked}`} label="السبب" path={`/admin/risk/blocklist/${removing.id}/remove`} field="reason"
        onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); void reload(); }} />}
    </>
  );
}

function BlockModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [account, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title="منع رقم" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await post('/admin/risk/blocklist', { account: account.trim(), reason: reason.trim() }); onDone(); }); }}>
        <Field label="رقم الموبايل أو الحساب" hint="أي عملية على الرقم ده من أي وكيل هتترفض"><input dir="ltr" required pattern="[0-9A-Za-z\-]{3,40}" value={account} onChange={(e) => setAccount(e.target.value)} /></Field>
        <Field label="السبب"><input required minLength={5} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلًا: بلاغ احتيال من شركة الاتصالات" /></Field>
        <ErrorBox error={error} />
        <button className="btn danger" disabled={busy}>منع الرقم</button>
      </form>
    </Modal>
  );
}

function NoteModal({ title, label, hint, path, field, onClose, onDone }: {
  title: string; label: string; hint?: string; path: string; field: 'note' | 'reason'; onClose: () => void; onDone: () => void;
}) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(path, { [field]: text.trim() }); onDone(); }); }}>
        <Field label={label} hint={hint}><textarea rows={3} required minLength={5} maxLength={255} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

// =================================================================== المطابقة
interface Run {
  id: number; provider_id: number; provider: string; business_date: string; status: string; source: 'UPLOAD' | 'PROVIDER_API'; file_name: string | null;
  our_count: number; our_total: number; provider_count: number; provider_total: number; matched_count: number; mismatch_count: number;
  started_at: string; created_by_name: string | null;
}
interface ReconItem {
  id: number; transaction_id: number | null; public_ref: string | null; provider_ref: string | null; issue: string; our_amount: number | null;
  provider_amount: number | null; our_status: string | null; provider_status: string | null; resolved: boolean; resolved_at: string | null;
  resolution_note: string | null; resolved_by_name: string | null; current_status: string | null;
}
const ISSUE: Record<string, { label: string; hint: string }> = {
  MISSING_AT_US: { label: 'عند المزود بس', hint: 'المزود حاسبنا على عملية مش عندنا — راجع معاه' },
  MISSING_AT_PROVIDER: { label: 'عندنا بس', hint: 'عملية ناجحة عندنا مش في كشف المزود' },
  STATUS_MISMATCH: { label: 'الحالة مختلفة', hint: 'ناجحة عند طرف وفاشلة عند التاني' },
  AMOUNT_MISMATCH: { label: 'المبلغ مختلف', hint: 'نفس العملية بمبلغين مختلفين' },
};
interface ProviderLite { id: number; name: string }

export function ReconciliationPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [providerId, setProviderId] = useState('');
  const providers = useLoad(() => get<ProviderLite[]>('/admin/providers'), []);
  const { data, error, reload } = useLoad(() => get<Page<Run & { open_items: number }>>(`/admin/reconciliation/runs${qs({ providerId, page })}`), [providerId, page]);
  const [running, setRunning] = useState(false);
  const nav = useNavigate();
  return (
    <>
      <PageHeader title="مطابقة المزودين" subtitle="بنقارن كشف كل مزود بعملياتنا يوم بيوم — أي فرق بيظهر هنا لحد ما يتحل"
        actions={can('reconciliation.run') && <button className="btn primary" onClick={() => setRunning(true)}><Icon name="compare" size={16} />مطابقة جديدة</button>} />
      <div className="filters-row">
        <select value={providerId} onChange={(e) => { setProviderId(e.target.value); setPage(1); }} aria-label="المزود">
          <option value="">كل المزودين</option>
          {providers.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <ErrorBox error={error ?? providers.error} />
      {data && data.items.length === 0 && <div className="card empty">لسه مفيش مطابقات. ابدأ بتنزيل كشفنا ليوم امبارح ومقارنته بكشف المزود.</div>}
      {data && data.items.length > 0 && (
        <section className="card flush">
          <table className="table">
            <thead><tr><th>اليوم</th><th>المزود</th><th className="end">عندنا</th><th className="end">عند المزود</th><th className="end">الفرق</th><th>النتيجة</th><th>المصدر</th></tr></thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => nav(`/reconciliation/${r.id}`)}>
                  <td><Link className="link strong" to={`/reconciliation/${r.id}`} onClick={(e) => e.stopPropagation()}>{r.business_date}</Link></td>
                  <td>{r.provider}</td>
                  <td className="end">{money(r.our_total)}<span className="cell-sub">{count(r.our_count)} عملية</span></td>
                  <td className="end">{money(r.provider_total)}<span className="cell-sub">{count(r.provider_count)} عملية</span></td>
                  <td className={`end ${r.provider_total - r.our_total ? 'neg' : ''}`}>{money(r.provider_total - r.our_total)}</td>
                  <td>
                    {r.mismatch_count === 0 ? <Badge status="MATCHED" /> : r.open_items === 0 ? <span className="badge good"><Icon name="check" />الفروق اتحلت</span> : <Badge status="MISMATCHES" />}
                    {r.mismatch_count > 0 && <span className="cell-sub">{count(r.open_items)} مفتوح من {count(r.mismatch_count)}</span>}
                  </td>
                  <td>{r.source === 'UPLOAD' ? 'ملف' : 'API المزود'}<span className="cell-sub">{r.created_by_name}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </section>
      )}
      {running && providers.data && <RunModal providers={providers.data} onClose={() => setRunning(false)} onDone={(id) => { setRunning(false); void reload(); nav(`/reconciliation/${id}`); }} />}
    </>
  );
}

const MAX_FILE = 11 * 1024 * 1024;

function RunModal({ providers, onClose, onDone }: { providers: ProviderLite[]; onClose: () => void; onDone: (id: number) => void }) {
  const [providerId, setProviderId] = useState(String(providers[0]?.id ?? ''));
  const [day, setDay] = useState(yesterday());
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run, setError } = useAction();
  const dl = useAction();
  return (
    <Modal title="مطابقة جديدة" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (file && file.size > MAX_FILE) return setError(new Error('الملف أكبر من 11 ميجا — قسّمه على أكتر من مطابقة'));
        void run(async () => {
          const csv = file ? await file.text() : undefined;
          const r = await post<{ id: number }>('/admin/reconciliation/runs', { providerId: Number(providerId), date: day, ...(csv ? { csv, fileName: file!.name.slice(0, 160) } : {}) });
          onDone(r.id);
        });
      }}>
        <div className="form-grid">
          <Field label="المزود">
            <select required value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="اليوم" hint="يوم خلص بتوقيت القاهرة"><input type="date" dir="ltr" required max={yesterday()} value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        </div>
        <ol className="steps">
          <li>
            <strong>نزّل كشفنا لليوم ده</strong> وابعته للمزود أو قارنه بكشفه.
            <button type="button" className="btn sm ghost" disabled={dl.busy || !providerId}
              onClick={() => void dl.run(() => download(`/admin/reconciliation/ours.csv${qs({ providerId, date: day })}`, `payhub-${day}.csv`))}>
              <Icon name="download" size={15} />كشفنا CSV
            </button>
          </li>
          <li>
            <strong>ارفع كشف المزود</strong> (CSV فيه reference أو provider_ref، و amount بالجنيه، و status).
            <label className="file-drop">
              <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <Icon name="upload" size={20} />
              <span>{file ? `${file.name} — ${count(Math.ceil(file.size / 1024))} ك.ب` : 'اختار ملف الكشف'}</span>
            </label>
            <small className="muted">من غير ملف: هنجيب الكشف من الـ API بتاع المزود لو بيدعم ده.</small>
          </li>
        </ol>
        <ErrorBox error={dl.error ?? error} />
        <button className="btn primary" disabled={busy}>{busy ? 'بنقارن…' : 'ابدأ المطابقة'}</button>
      </form>
    </Modal>
  );
}

export function ReconRunPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: r, error, reload } = useLoad(() => get<Run & { items: ReconItem[] }>(`/admin/reconciliation/runs/${id}`), [id]);
  const [resolving, setResolving] = useState<ReconItem | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!r) return null;
  const open = r.items.filter((i) => !i.resolved);
  const items = showResolved ? r.items : open;
  const diff = r.provider_total - r.our_total;
  const byIssue = Object.keys(ISSUE).map((k) => [k, open.filter((i) => i.issue === k).length] as const).filter(([, n]) => n > 0);

  return (
    <>
      <BackLink to="/reconciliation">مطابقة المزودين</BackLink>
      <div className="page-header">
        <div>
          <div className="actions"><h1>{r.provider} — {r.business_date}</h1><Badge status={r.mismatch_count ? (open.length ? 'MISMATCHES' : 'RESOLVED') : 'MATCHED'} large /></div>
          <p className="muted">{r.source === 'UPLOAD' ? `ملف ${r.file_name ?? ''}` : 'من API المزود'} · {r.created_by_name} · {date(r.started_at)}</p>
        </div>
      </div>
      <div className="tiles">
        <div className="tile"><span className="muted">عندنا</span><strong>{money(r.our_total)}</strong><small className="muted">{count(r.our_count)} عملية ناجحة</small></div>
        <div className="tile"><span className="muted">في كشف المزود</span><strong>{money(r.provider_total)}</strong><small className="muted">{count(r.provider_count)} عملية</small></div>
        <div className={`tile tile-value ${diff ? 'neg' : 'pos'}`}><span className="muted">الفرق</span><strong>{money(diff)}</strong><small className="muted">{count(r.matched_count)} مطابقة تمامًا</small></div>
        <div className={`tile${open.length ? ' dark' : ''}`}><span className="muted">فروق مفتوحة</span><strong className={open.length ? 'tile-accent' : ''}>{count(open.length)}</strong><small className="muted">من {count(r.mismatch_count)}</small></div>
      </div>
      {byIssue.length > 0 && (
        <div className="chips" style={{ marginBottom: 14 }}>
          {byIssue.map(([k, n]) => <span key={k} className="chip">{ISSUE[k].label}: {count(n)}</span>)}
        </div>
      )}
      <section className="card flush">
        <div className="card-head">
          <h2>الفروق</h2>
          {r.mismatch_count > open.length && <label className="check small"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> اعرض اللي اتحل</label>}
        </div>
        {items.length === 0 ? <Empty>{r.mismatch_count ? 'كل الفروق اتحلت' : 'الكشفين متطابقين تمامًا'}</Empty> : (
          <table className="table">
            <thead><tr><th>المشكلة</th><th>المرجع</th><th className="end">عندنا</th><th className="end">عند المزود</th><th>الحالة دلوقتي</th><th /></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} className={i.resolved ? 'muted' : ''}>
                  <td><strong>{ISSUE[i.issue]?.label ?? i.issue}</strong><span className="cell-sub">{ISSUE[i.issue]?.hint}</span></td>
                  <td>
                    {i.transaction_id ? <Link className="mono" dir="ltr" to={`/transactions/${i.transaction_id}`}>{i.public_ref}</Link> : <span className="mono" dir="ltr">{i.public_ref ?? '—'}</span>}
                    {i.provider_ref && <span className="cell-sub mono" dir="ltr">{i.provider_ref}</span>}
                  </td>
                  <td className="end">{i.our_amount != null ? money(i.our_amount) : '—'}{i.our_status && <span className="cell-sub">{statusLabel(i.our_status)}</span>}</td>
                  <td className="end">{i.provider_amount != null ? money(i.provider_amount) : '—'}{i.provider_status && <span className="cell-sub">{statusLabel(i.provider_status)}</span>}</td>
                  <td>{i.current_status ? statusLabel(i.current_status) : '—'}</td>
                  <td className="end">
                    {i.resolved
                      ? <span className="small">اتحل · {i.resolved_by_name}<span className="cell-sub">{i.resolution_note}</span></span>
                      : can('reconciliation.run') && <button className="btn sm" onClick={() => setResolving(i)}>تم الحل</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {resolving && <NoteModal title="قفل الفرق" label="اتحل إزاي؟" hint="مثلًا: المزود صحح الكشف / اتعملت تسوية للوكيل"
        path={`/admin/reconciliation/items/${resolving.id}/resolve`} field="note" onClose={() => setResolving(null)} onDone={() => { setResolving(null); void reload(); }} />}
    </>
  );
}
