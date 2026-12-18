import { useMemo, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { fetchBlob, get, patch, post, put, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { Badge, Card, Empty, ErrorBox, Field, Modal, Pager, count, date, money, toPiasters, useAction, useLoad } from '../components/ui';

// ======================================================================= الخدمات والعمولات
interface AgentService {
  id: number; code: string; name_ar: string; kind: string; status: string; category_id: number; category: string;
  tierCommission: { bp: number; fixed: number } | null; blocked: boolean; customCommission: { bp: number; fixed: number } | null;
  note: string | null; updatedBy: string | null; updatedAt: string | null; ceiling: { bp: number; fixed: number } | null;
}

export const commissionText = (c: { bp: number; fixed: number } | null) => {
  if (!c) return '—';
  const parts = [];
  if (c.bp) parts.push(`${(c.bp / 100).toLocaleString('ar-EG', { maximumFractionDigits: 2 })}%`);
  if (c.fixed) parts.push(money(c.fixed));
  return parts.join(' + ') || 'صفر';
};

export function AgentServicesCard({ agentId, closed, onChanged }: { agentId: number; closed: boolean; onChanged: () => void }) {
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => get<{ items: AgentService[] }>(`/admin/agents/${agentId}/services`), [agentId]);
  const [filter, setFilter] = useState<'all' | 'custom'>('all');
  const [editing, setEditing] = useState<AgentService | null>(null);
  const act = useAction();
  const editable = can('agents.services') && !closed;

  const groups = useMemo(() => {
    const items = (data?.items ?? []).filter((s) => filter === 'all' || s.blocked || s.customCommission);
    const m = new Map<string, AgentService[]>();
    for (const s of items) m.set(s.category, [...(m.get(s.category) ?? []), s]);
    return [...m.entries()];
  }, [data, filter]);
  const special = data?.items.filter((s) => s.blocked || s.customCommission).length ?? 0;

  const save = (items: { serviceId: number; blocked: boolean; commission: { bp: number; fixed: number } | null; note?: string }[]) =>
    act.run(async () => { await put(`/admin/agents/${agentId}/services`, { items }); await reload(); onChanged(); });

  const toggle = (s: AgentService) => {
    const msg = s.blocked ? `فتح "${s.name_ar}" للوكيل؟` : `قفل "${s.name_ar}" على الوكيل؟ هتختفي من التطبيق عنده فورًا.`;
    if (window.confirm(msg)) void save([{ serviceId: s.id, blocked: !s.blocked, commission: s.customCommission, note: s.note ?? undefined }]);
  };
  const toggleCategory = (items: AgentService[], block: boolean) => {
    const msg = block ? `قفل كل خدمات القسم (${items.length}) على الوكيل؟` : `فتح كل خدمات القسم (${items.length}) للوكيل؟`;
    if (window.confirm(msg)) void save(items.map((s) => ({ serviceId: s.id, blocked: block, commission: s.customCommission, note: s.note ?? undefined })));
  };

  return (
    <Card title="الخدمات والعمولات" actions={
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>كل الخدمات</button>
        <button role="tab" aria-selected={filter === 'custom'} className={filter === 'custom' ? 'on' : ''} onClick={() => setFilter('custom')}>استثناءات ({count(special)})</button>
      </div>
    }>
      <p className="muted small">الوكيل بياخد عمولة شريحته. ممكن تقفل خدمة عليه، أو تديله عمولة خاصة (ما تعدّيش عمولة المزود).</p>
      <ErrorBox error={error ?? act.error} />
      {data && groups.length === 0 && <Empty>{filter === 'custom' ? 'مفيش استثناءات — الوكيل ماشي بإعدادات شريحته' : 'لا توجد خدمات'}</Empty>}
      {groups.map(([cat, items]) => (
        <div key={cat} className="svc-group">
          <div className="svc-group-head">
            <strong>{cat}</strong>
            {editable && filter === 'all' && (
              <span className="row-actions">
                <button className="btn ghost sm" disabled={act.busy} onClick={() => toggleCategory(items, true)}>قفل القسم</button>
                <button className="btn ghost sm" disabled={act.busy} onClick={() => toggleCategory(items, false)}>فتح القسم</button>
              </span>
            )}
          </div>
          <table className="table compact">
            <thead><tr><th>الخدمة</th><th>عمولة الشريحة</th><th>العمولة الفعلية</th><th>متاحة للوكيل</th><th></th></tr></thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} className={s.blocked ? 'row-off' : ''}>
                  <td>{s.name_ar}{s.status !== 'ACTIVE' && <> <Badge status="DISABLED" /></>}<br /><small className="muted mono">{s.code}</small>
                    {s.note && <><br /><small className="muted">{s.note}</small></>}</td>
                  <td>{commissionText(s.tierCommission)}</td>
                  <td>{s.customCommission ? <span className="chip accent">خاصة: {commissionText(s.customCommission)}</span> : commissionText(s.tierCommission)}</td>
                  <td>
                    <label className="switch" title={editable ? '' : 'مش عندك صلاحية'}>
                      <input type="checkbox" checked={!s.blocked} disabled={!editable || act.busy} onChange={() => toggle(s)} aria-label={`إتاحة ${s.name_ar}`} />
                      <span>{s.blocked ? 'مقفولة' : 'متاحة'}</span>
                    </label>
                  </td>
                  <td>{editable && <button className="btn ghost sm" onClick={() => setEditing(s)}>عمولة خاصة</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {editing && (
        <CommissionModal s={editing} onClose={() => setEditing(null)}
          onSave={async (commission, note) => {
            // الخطأ بيظهر جوه النافذة (run بتاعتها) — والنافذة بتقفل بس لو الحفظ نجح
            await put(`/admin/agents/${agentId}/services`, { items: [{ serviceId: editing.id, blocked: editing.blocked, commission, note }] });
            setEditing(null);
            await reload();
            onChanged();
          }} />
      )}
    </Card>
  );
}

function CommissionModal({ s, onClose, onSave }: { s: AgentService; onClose: () => void; onSave: (c: { bp: number; fixed: number } | null, note?: string) => Promise<void> }) {
  const [pct, setPct] = useState(s.customCommission ? String(s.customCommission.bp / 100) : '');
  const [fixed, setFixed] = useState(s.customCommission ? String(s.customCommission.fixed / 100) : '');
  const [note, setNote] = useState(s.note ?? '');
  const { busy, error, run, setError } = useAction();
  const bp = Math.round(Number(pct || '0') * 100);
  const fx = fixed ? toPiasters(fixed) : 0;
  const over = s.ceiling && (bp > s.ceiling.bp || fx > s.ceiling.fixed);
  return (
    <Modal title={`عمولة خاصة — ${s.name_ar}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!Number.isFinite(bp) || bp < 0 || Number.isNaN(fx)) return setError(new Error('قيم غير صحيحة'));
        void run(() => onSave({ bp, fixed: fx }, note.trim() || undefined));
      }}>
        <dl className="kv">
          <dt>عمولة الشريحة</dt><dd>{commissionText(s.tierCommission)}</dd>
          <dt>أقصى مسموح (أقل عمولة مزود)</dt><dd>{s.ceiling ? commissionText(s.ceiling) : 'مفيش مزود شغال'}</dd>
        </dl>
        <div className="form-grid">
          <Field label="نسبة (%)"><input dir="ltr" inputMode="decimal" placeholder="1.2" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
          <Field label="مبلغ ثابت (ج)"><input dir="ltr" inputMode="decimal" placeholder="0" value={fixed} onChange={(e) => setFixed(e.target.value)} /></Field>
        </div>
        <Field label="ملاحظة (اختياري)" hint="ليه الوكيل ده ليه عمولة مختلفة"><input maxLength={255} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {over && <div className="alert warn small">العمولة دي أعلى من عمولة المزود — الشركة هتخسر في كل عملية، والنظام هيرفضها.</div>}
        <ErrorBox error={error} />
        <div className="row-actions">
          <button className="btn primary" disabled={busy}>حفظ</button>
          {s.customCommission && <button type="button" className="btn ghost" disabled={busy} onClick={() => void run(() => onSave(null, undefined))}>رجوع لعمولة الشريحة</button>}
        </div>
      </form>
    </Modal>
  );
}

// ======================================================================= المستندات
const DOC_KINDS: [string, string][] = [
  ['NATIONAL_ID_FRONT', 'البطاقة — وش'], ['NATIONAL_ID_BACK', 'البطاقة — ضهر'], ['COMMERCIAL_REGISTER', 'السجل التجاري'],
  ['TAX_CARD', 'البطاقة الضريبية'], ['SHOP_PHOTO', 'صورة المحل'], ['CONTRACT', 'العقد'], ['OTHER', 'مستند آخر'],
];
const kindLabel = (k: string) => DOC_KINDS.find(([v]) => v === k)?.[1] ?? k;
const MAX_BYTES = 3 * 1024 * 1024;

interface Doc {
  id: number; kind: string; file_name: string; mime: string; size_bytes: number; created_at: string; uploaded_by: string;
  deleted: boolean; deleted_at: string | null; deleted_by: string | null; delete_reason: string | null;
}

const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} م.ب` : `${Math.max(1, Math.round(n / 1024))} ك.ب`);

/** قراءة الملف كـ base64 (من غير prefix الـ data URL) */
export function readBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('تعذر قراءة الملف'));
    r.readAsDataURL(f);
  });
}

export function AgentDocumentsCard({ agentId, closed, onChanged }: { agentId: number; closed: boolean; onChanged: () => void }) {
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => get<{ items: Doc[] }>(`/admin/agents/${agentId}/documents`), [agentId]);
  const [uploading, setUploading] = useState(false);
  const [viewing, setViewing] = useState<{ doc: Doc; url: string } | null>(null);
  const [deleting, setDeleting] = useState<Doc | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const act = useAction();
  const items = (data?.items ?? []).filter((d) => showDeleted || !d.deleted);
  const deletedCount = data?.items.filter((d) => d.deleted).length ?? 0;

  /** المستند بيتجاب بالتوكن (مش رابط مباشر) — والفتح بيتسجل في سجل التدقيق */
  const open = (doc: Doc) => void act.run(async () => {
    const blob = await fetchBlob(`/admin/agents/${agentId}/documents/${doc.id}`);
    setViewing({ doc, url: URL.createObjectURL(blob) });
  });

  return (
    <Card title="مستندات KYC" actions={<div className="row-actions">
      {deletedCount > 0 && <button className="btn ghost sm" onClick={() => setShowDeleted(!showDeleted)}>{showDeleted ? 'إخفاء المحذوف' : `المحذوف (${count(deletedCount)})`}</button>}
      {can('agents.documents') && !closed && <button className="btn sm" onClick={() => setUploading(true)}><Icon name="upload" size={14} />رفع مستند</button>}
    </div>}>
      <ErrorBox error={error ?? act.error} />
      {data && items.length === 0 && <Empty>مفيش مستندات مرفوعة — ارفع البطاقة والسجل التجاري قبل موافقة KYC</Empty>}
      {items.length > 0 && (
        <table className="table compact">
          <thead><tr><th>النوع</th><th>الملف</th><th>رفعه</th><th></th></tr></thead>
          <tbody>
            {items.map((d) => (
              <tr key={d.id} className={d.deleted ? 'row-off' : ''}>
                <td>{kindLabel(d.kind)}</td>
                <td><span className="ellipsis" title={d.file_name}>{d.file_name}</span><br /><small className="muted">{d.mime === 'application/pdf' ? 'PDF' : 'صورة'} • {fileSize(d.size_bytes)}</small></td>
                <td>{d.uploaded_by}<br /><small className="muted">{date(d.created_at)}</small>
                  {d.deleted && <><br /><small className="neg">اتحذف: {d.delete_reason} — {d.deleted_by}</small></>}</td>
                <td className="row-actions">
                  {!d.deleted && can('agents.view_pii') && <button className="btn ghost sm" disabled={act.busy} onClick={() => open(d)}><Icon name="eye" size={14} />فتح</button>}
                  {!d.deleted && can('agents.documents') && <button className="btn ghost sm danger-text" onClick={() => setDeleting(d)}>حذف</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">🔒 الملفات متشفرة في القاعدة. فتح أي مستند بيتسجل باسمك في سجل التدقيق.</p>
      {uploading && <UploadModal agentId={agentId} onClose={() => setUploading(false)} onDone={() => { setUploading(false); void reload(); onChanged(); }} />}
      {viewing && (
        <Modal title={`${kindLabel(viewing.doc.kind)} — ${viewing.doc.file_name}`} onClose={() => { URL.revokeObjectURL(viewing.url); setViewing(null); }}>
          <div className="doc-view">
            {viewing.doc.mime === 'application/pdf'
              ? <iframe title={viewing.doc.file_name} src={viewing.url} sandbox="" />
              : <img src={viewing.url} alt={kindLabel(viewing.doc.kind)} />}
          </div>
        </Modal>
      )}
      {deleting && (
        <DeleteDocModal doc={deleting} onClose={() => setDeleting(null)}
          onSubmit={async (reason) => { await post(`/admin/agents/${agentId}/documents/${deleting.id}/delete`, { reason }); setDeleting(null); await reload(); onChanged(); }} />
      )}
    </Card>
  );
}

function UploadModal({ agentId, onClose, onDone }: { agentId: number; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState('NATIONAL_ID_FRONT');
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run, setError } = useAction();
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    setError(null);
    if (f && f.size > MAX_BYTES) { setFile(null); setError(new Error('أقصى حجم للملف 3 ميجا')); return; }
    setFile(f);
  };
  return (
    <Modal title="رفع مستند" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!file) return setError(new Error('اختار الملف'));
        void run(async () => {
          await post(`/admin/agents/${agentId}/documents`, { kind, fileName: file.name, contentBase64: await readBase64(file) });
          onDone();
        });
      }}>
        <Field label="نوع المستند">
          <select value={kind} onChange={(e) => setKind(e.target.value)}>{DOC_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        <Field label="الملف" hint="صورة (JPG / PNG / WEBP) أو PDF — لحد 3 ميجا">
          <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={pick} />
        </Field>
        {file && <p className="muted small">{file.name} • {fileSize(file.size)}</p>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy || !file}>{busy ? 'جاري الرفع…' : 'رفع وتشفير'}</button>
      </form>
    </Modal>
  );
}

function DeleteDocModal({ doc, onClose, onSubmit }: { doc: Doc; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`حذف ${kindLabel(doc.kind)}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => onSubmit(reason)); }}>
        <p className="small">محتوى الملف هيتمسح نهائيًا، وهيفضل سجل إنه كان موجود واتحذف (مين وإمتى وليه).</p>
        <Field label="سبب الحذف"><input required minLength={5} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn danger" disabled={busy}>حذف</button>
      </form>
    </Modal>
  );
}

// ======================================================================= الآجل
interface CreditInfo { limit: number; balance: number; available: number; used: number; pending: { id: number; newLimit: number; requestedBy: number; at: string } | null }

export function AgentCreditCard({ agentId, status }: { agentId: number; status: string }) {
  const { can, me } = useAuth();
  const { data, error, reload } = useLoad(() => get<CreditInfo>(`/admin/agents/${agentId}/credit`), [agentId]);
  const [requesting, setRequesting] = useState(false);
  const act = useAction();
  if (!data) return <Card title="الآجل"><ErrorBox error={error} /></Card>;
  const usedPct = data.limit ? Math.min(100, (data.used / data.limit) * 100) : 0;
  const mine = data.pending && me && data.pending.requestedBy === me.id;
  const decide = (path: string, msg: string) => window.confirm(msg) && void act.run(async () => { await post(`/admin/credit-requests/${data.pending!.id}/${path}`, {}); await reload(); });

  return (
    <Card title="الآجل (حد السحب على المكشوف)" actions={can('credit.request') && !data.pending && (status === 'ACTIVE' || status === 'SUSPENDED') &&
      <button className="btn ghost sm" onClick={() => setRequesting(true)}>{data.limit ? 'تعديل الحد' : 'منح آجل'}</button>}>
      <dl className="kv">
        <dt>حد الآجل</dt><dd><strong>{money(data.limit)}</strong></dd>
        <dt>المستخدم منه</dt><dd className={data.used ? 'neg' : ''}>{money(data.used)}</dd>
        <dt>المتاح للبيع</dt><dd>{money(data.available)} <small className="muted">(الرصيد + الآجل)</small></dd>
      </dl>
      {data.limit > 0 && (
        <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)} aria-label="نسبة استخدام الآجل">
          <span style={{ width: `${usedPct}%` }} className={usedPct >= 80 ? 'hi' : ''} />
        </div>
      )}
      {data.pending && (
        <div className="alert warn small">
          طلب تغيير الحد لـ <strong>{money(data.pending.newLimit)}</strong> مستني موافقة ({date(data.pending.at)})
          <div className="row-actions" style={{ marginTop: 8 }}>
            {can('credit.approve') && !mine && <>
              <button className="btn sm primary" disabled={act.busy} onClick={() => decide('approve', `موافقة على حد آجل ${money(data.pending!.newLimit)}؟`)}>موافقة</button>
              <button className="btn sm ghost danger-text" disabled={act.busy} onClick={() => decide('reject', 'رفض الطلب؟')}>رفض</button>
            </>}
            {mine && <button className="btn sm ghost" disabled={act.busy} onClick={() => decide('cancel', 'إلغاء طلبك؟')}>إلغاء طلبي</button>}
            {mine && <small className="muted">محتاج موافقة موظف تاني</small>}
          </div>
        </div>
      )}
      <ErrorBox error={act.error} />
      {requesting && <CreditRequestModal agentId={agentId} info={data} onClose={() => setRequesting(false)} onDone={() => { setRequesting(false); void reload(); }} />}
    </Card>
  );
}

function CreditRequestModal({ agentId, info, onClose, onDone }: { agentId: number; info: CreditInfo; onClose: () => void; onDone: () => void }) {
  const [limit, setLimit] = useState(String(info.limit / 100));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const p = toPiasters(limit || '0');
  return (
    <Modal title="طلب تغيير حد الآجل" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await post(`/admin/agents/${agentId}/credit`, { newLimit: p, reason }); onDone(); }); }}>
        <Field label="الحد الجديد (ج)" hint="صفر = إلغاء الآجل. الوكيل يقدر يبيع لحد ما رصيده يوصل سالب المبلغ ده">
          <input required dir="ltr" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
        </Field>
        {info.used > 0 && !Number.isNaN(p) && p < info.used && <div className="alert warn small">الوكيل مستخدم {money(info.used)} — الحد ما ينفعش يقل عن كده قبل ما يسدد.</div>}
        <Field label="السبب"><textarea required minLength={5} maxLength={255} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <p className="muted small">الطلب محتاج موافقة موظف تاني من المالية.</p>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy || Number.isNaN(p)}>إرسال للموافقة</button>
      </form>
    </Modal>
  );
}

// ======================================================================= طلبات الآجل (صفحة المالية)
interface CreditRow {
  id: number; agent_id: number; agent_code: string; shop_name: string; old_limit: number; new_limit: number; reason: string; status: string;
  requested_by: number; requested_by_name: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null; created_at: string; balance: number;
}

export function CreditRequestsPanel() {
  const { can, me } = useAuth();
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad(() => get<{ items: CreditRow[]; total: number }>(`/admin/credit-requests${qs({ status, page })}`), [status, page]);
  const act = useAction();
  const decide = (r: CreditRow, ok: boolean) => {
    if (!window.confirm(ok ? `موافقة على حد آجل ${money(r.new_limit)} لـ ${r.shop_name}؟` : 'رفض الطلب؟')) return;
    void act.run(async () => { await post(`/admin/credit-requests/${r.id}/${ok ? 'approve' : 'reject'}`, {}); await reload(); });
  };
  return (
    <Card title="طلبات الآجل" actions={
      <div className="tabs" role="tablist">
        {[['PENDING', 'مستنية'], ['APPROVED', 'اتوافق'], ['REJECTED', 'اترفض'], ['', 'الكل']].map(([v, l]) => (
          <button key={v} role="tab" aria-selected={status === v} className={status === v ? 'on' : ''} onClick={() => { setStatus(v!); setPage(1); }}>{l}</button>
        ))}
      </div>
    }>
      <ErrorBox error={error ?? act.error} />
      {data?.items.length === 0 && <Empty />}
      {!!data?.items.length && (
        <>
          <table className="table compact">
            <thead><tr><th>#</th><th>الوكيل</th><th>من ← إلى</th><th>الرصيد الحالي</th><th>السبب</th><th>طلبه</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td><Link to={`/agents/${r.agent_id}`}>{r.shop_name}</Link><br /><small className="mono muted">{r.agent_code}</small></td>
                  <td>{money(r.old_limit)} ← <strong>{money(r.new_limit)}</strong></td>
                  <td className={r.balance < 0 ? 'neg' : ''}>{money(r.balance)}</td>
                  <td className="small">{r.reason}</td>
                  <td>{r.requested_by_name}<br /><small className="muted">{date(r.created_at)}</small></td>
                  <td><Badge status={r.status} />{r.decided_by_name && <><br /><small className="muted">{r.decided_by_name}</small></>}</td>
                  <td className="row-actions">
                    {r.status === 'PENDING' && can('credit.approve') && me?.id !== r.requested_by && (<>
                      <button className="btn sm primary" disabled={act.busy} onClick={() => decide(r, true)}>موافقة</button>
                      <button className="btn sm ghost danger-text" disabled={act.busy} onClick={() => decide(r, false)}>رفض</button>
                    </>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}

// ======================================================================= الشرائح
interface Tier { id: number; code: string; name_ar: string; agents: number; services: number }

export function TiersModal({ onClose }: { onClose: () => void }) {
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => get<{ items: Tier[] }>('/admin/tiers'), []);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [copy, setCopy] = useState('');
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const act = useAction();
  return (
    <Modal title="شرائح العمولة" onClose={onClose}>
      <ErrorBox error={error ?? act.error} />
      <table className="table compact">
        <thead><tr><th>الشريحة</th><th>الكود</th><th>الوكلاء</th><th>خدمات ليها عمولة</th><th></th></tr></thead>
        <tbody>
          {data?.items.map((t) => (
            <tr key={t.id}>
              <td>{renaming?.id === t.id
                ? <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await patch(`/admin/tiers/${t.id}`, { nameAr: renaming.name }); setRenaming(null); await reload(); }); }}>
                    <input autoFocus required minLength={2} maxLength={60} value={renaming.name} onChange={(e) => setRenaming({ id: t.id, name: e.target.value })} />
                    <button className="btn sm primary" disabled={act.busy}>حفظ</button>
                  </form>
                : t.name_ar}</td>
              <td className="mono">{t.code}</td><td>{count(t.agents)}</td><td>{count(t.services)}</td>
              <td>{can('tiers.manage') && renaming?.id !== t.id && <button className="btn ghost sm" onClick={() => setRenaming({ id: t.id, name: t.name_ar })}>تغيير الاسم</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {can('tiers.manage') && (
        <form className="form-grid" onSubmit={(e) => {
          e.preventDefault();
          void act.run(async () => {
            await post('/admin/tiers', { code: code.trim().toUpperCase(), nameAr: name.trim(), copyFromTierId: copy ? Number(copy) : undefined });
            setCode(''); setName(''); setCopy('');
            await reload();
          });
        }}>
          <Field label="كود الشريحة الجديدة"><input dir="ltr" required pattern="[A-Za-z0-9_]{2,30}" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="PLATINUM" /></Field>
          <Field label="الاسم"><input required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="بلاتيني" /></Field>
          <Field label="ابدأ بعمولات شريحة" hint="اختياري — بعدين عدّل من الكتالوج">
            <select value={copy} onChange={(e) => setCopy(e.target.value)}>
              <option value="">من غير عمولات</option>
              {data?.items.map((t) => <option key={t.id} value={t.id}>{t.name_ar}</option>)}
            </select>
          </Field>
          <div className="span-2"><button className="btn primary" disabled={act.busy}>+ إضافة شريحة</button></div>
        </form>
      )}
    </Modal>
  );
}

// ======================================================================= إجراءات جماعية
export function BulkModal({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: () => void }) {
  const { data: tiers } = useLoad(() => get<{ items: Tier[] }>('/admin/tiers'), []);
  const [action, setAction] = useState<'SUSPEND' | 'ACTIVATE' | 'SET_TIER'>('SET_TIER');
  const [tierId, setTierId] = useState('');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<{ results: { id: number; ok: boolean; code?: string; message?: string }[]; done: number; failed: number } | null>(null);
  const { busy, error, run } = useAction();

  if (result) {
    const failed = result.results.filter((r) => !r.ok);
    return (
      <Modal title="نتيجة الإجراء الجماعي" onClose={onDone}>
        <p><strong>{count(result.done)}</strong> اتنفذ • <strong className={result.failed ? 'neg' : ''}>{count(result.failed)}</strong> ما اتنفذش</p>
        {failed.length > 0 && (
          <table className="table compact">
            <thead><tr><th>الوكيل (ID)</th><th>السبب</th></tr></thead>
            <tbody>{failed.map((r) => <tr key={r.id}><td>{r.id}</td><td>{r.message ?? r.code}</td></tr>)}</tbody>
          </table>
        )}
        <button className="btn primary" onClick={onDone}>تمام</button>
      </Modal>
    );
  }
  return (
    <Modal title={`إجراء على ${count(ids.length)} وكيل`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const warn = action === 'SUSPEND' ? `إيقاف ${ids.length} وكيل؟ هيخرجوا من التطبيق فورًا.` : `تنفيذ على ${ids.length} وكيل؟`;
        if (!window.confirm(warn)) return;
        void run(async () => {
          setResult(await post('/admin/agents/bulk', { action, ids, reason, ...(action === 'SET_TIER' ? { tierId: Number(tierId) } : {}) }));
        });
      }}>
        <Field label="الإجراء">
          <select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
            <option value="SET_TIER">نقل لشريحة عمولة</option>
            <option value="SUSPEND">إيقاف مؤقت</option>
            <option value="ACTIVATE">إعادة تفعيل (للموقوفين)</option>
          </select>
        </Field>
        {action === 'SET_TIER' && (
          <Field label="الشريحة"><select required value={tierId} onChange={(e) => setTierId(e.target.value)}>
            <option value="" disabled>اختار…</option>
            {tiers?.items.map((t) => <option key={t.id} value={t.id}>{t.name_ar}</option>)}
          </select></Field>
        )}
        <Field label="السبب" hint="بيتسجل في سجل التدقيق"><input required minLength={5} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className={`btn ${action === 'SUSPEND' ? 'danger' : 'primary'}`} disabled={busy}>تنفيذ</button>
      </form>
    </Modal>
  );
}
