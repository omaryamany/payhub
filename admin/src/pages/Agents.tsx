import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { download, get, patch, post, qs } from '../api/client';
import { AdjustmentModal } from './Finance';
import { AgentCreditCard, AgentDocumentsCard, AgentServicesCard, BulkModal, TiersModal, readBase64 } from './AgentControls';
import { useAuth } from '../auth/AuthContext';
import {
  Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, date, money, toPiasters, useAction, useLoad,
} from '../components/ui';

interface AgentRow {
  id: number; code: string; shop_name: string; phone_last4: string; governorate: string; city: string;
  status: string; tier: string; balance: number; created_at: string; signup_source: 'ADMIN' | 'SELF';
}

export const GOVERNORATES = [
  'القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة', 'كفر الشيخ',
  'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس', 'الفيوم', 'بني سويف', 'المنيا', 'أسيوط', 'سوهاج', 'قنا', 'الأقصر', 'أسوان',
  'البحر الأحمر', 'الوادي الجديد', 'مطروح', 'شمال سيناء', 'جنوب سيناء',
];

export function AgentsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('search') ?? '');
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulk, setBulk] = useState(false);
  const [tiers, setTiers] = useState(false);
  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? 1);
  const { data, error, reload } = useLoad(
    () => get<{ items: AgentRow[]; total: number }>(`/admin/agents${qs({ status, page, search: params.get('search') })}`),
    [status, page, params.get('search')],
  );
  const canBulk = can('agents.update');
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); if (k !== 'page') p.delete('page'); setParams(p); };

  return (
    <>
      <PageHeader title="التجار" subtitle="المحلات ونقاط البيع" actions={<>
        <button className="btn" onClick={() => setTiers(true)}>شرائح العمولة</button>
        {can('agents.create') && <button className="btn primary" onClick={() => setCreating(true)}>+ تاجر جديد</button>}
      </>} />
      <Card>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); set('search', search); }}>
          <input placeholder="بحث: اسم المحل، كود التاجر، الموبايل، أو الرقم القومي" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={status} onChange={(e) => set('status', e.target.value)}>
            <option value="">كل الحالات</option>
            <option value="PENDING_KYC">في انتظار المراجعة</option>
            <option value="ACTIVE">مفعّل</option>
            <option value="SUSPENDED">موقوف</option>
            <option value="CLOSED">مقفول</option>
          </select>
          <button className="btn">بحث</button>
        </form>
        <ErrorBox error={error} />
        {data && data.items.length === 0 && <Empty />}
        {canBulk && selected.size > 0 && (
          <div className="bulk-bar" role="region" aria-label="إجراءات جماعية">
            <strong>{selected.size} محدد</strong>
            <button className="btn sm primary" onClick={() => setBulk(true)}>إجراء جماعي…</button>
            <button className="btn sm ghost" onClick={() => setSelected(new Set())}>إلغاء التحديد</button>
          </div>
        )}
        {data && data.items.length > 0 && (
          <>
            <table className="table">
              <thead><tr>{canBulk && <th className="check-col"><input type="checkbox" aria-label="تحديد كل الصفحة"
                checked={data.items.every((a) => selected.has(a.id))}
                onChange={(e) => { const n = new Set(selected); data.items.forEach((a) => (e.target.checked ? n.add(a.id) : n.delete(a.id))); setSelected(n); }} /></th>}<th>الكود</th><th>المحل</th><th>الموبايل</th><th>المنطقة</th><th>الشريحة</th><th>الرصيد</th><th>الحالة</th></tr></thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id} className={selected.has(a.id) ? 'row-on' : ''}>
                    {canBulk && <td className="check-col"><input type="checkbox" aria-label={`تحديد ${a.shop_name}`} checked={selected.has(a.id)}
                      onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(a.id); else n.delete(a.id); setSelected(n); }} /></td>}
                    <td><Link to={`/agents/${a.id}`} className="mono">{a.code}</Link></td>
                    <td>{a.shop_name}{a.signup_source === 'SELF' && <> <span className="chip accent" title="التاجر سجّل نفسه من التطبيق">من التطبيق</span></>}</td>
                    <td className="mono" dir="ltr">*******{a.phone_last4}</td>
                    <td>{a.governorate} — {a.city}</td>
                    <td>{a.tier}</td>
                    <td>{money(a.balance)}</td>
                    <td><Badge status={a.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={page} pageSize={25} total={data.total} onPage={(p) => set('page', String(p))} />
          </>
        )}
      </Card>
      {bulk && <BulkModal ids={[...selected]} onClose={() => setBulk(false)} onDone={() => { setBulk(false); setSelected(new Set()); void reload(); }} />}
      {tiers && <TiersModal onClose={() => setTiers(false)} />}
      {creating && <CreateAgentModal onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void reload(); }} />}
    </>
  );
}

function CreateAgentModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const tiers = useLoad(() => get<{ id: number; name_ar: string }[]>('/admin/agents/tiers'), []);
  const [f, setF] = useState({
    shopName: '', ownerName: '', nationalId: '', phone: '', governorate: 'القاهرة', city: '', address: '',
    commercialRegister: '', tierId: '1', dailyLimit: '50000', perTxnLimit: '10000',
  });
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<{ id: number }>('/admin/agents', {
        shopName: f.shopName, ownerName: f.ownerName, nationalId: f.nationalId, phone: f.phone,
        governorate: f.governorate, city: f.city, address: f.address || undefined,
        commercialRegister: f.commercialRegister || undefined, tierId: Number(f.tierId),
        dailyLimit: toPiasters(f.dailyLimit), perTxnLimit: toPiasters(f.perTxnLimit),
      });
      onCreated();
      navigate(`/agents/${r.id}`);
    });
  };

  return (
    <Modal title="تسجيل تاجر جديد" onClose={onClose}>
      <form onSubmit={submit} className="form-grid">
        <Field label="اسم المحل"><input required value={f.shopName} onChange={on('shopName')} /></Field>
        <Field label="اسم صاحب المحل (رباعي)"><input required value={f.ownerName} onChange={on('ownerName')} /></Field>
        <Field label="الرقم القومي"><input required dir="ltr" inputMode="numeric" pattern="[0-9]{14}" maxLength={14} value={f.nationalId} onChange={on('nationalId')} /></Field>
        <Field label="رقم الموبايل" hint="هيوصل عليه كود التفعيل وكلمة السر"><input required dir="ltr" inputMode="tel" pattern="01[0125][0-9]{8}" maxLength={11} value={f.phone} onChange={on('phone')} /></Field>
        <Field label="المحافظة">
          <select value={f.governorate} onChange={on('governorate')}>{GOVERNORATES.map((g) => <option key={g}>{g}</option>)}</select>
        </Field>
        <Field label="المدينة / الحي"><input required value={f.city} onChange={on('city')} /></Field>
        <Field label="العنوان"><input value={f.address} onChange={on('address')} /></Field>
        <Field label="رقم السجل التجاري / الرخصة"><input value={f.commercialRegister} onChange={on('commercialRegister')} /></Field>
        <Field label="شريحة العمولة">
          <select value={f.tierId} onChange={on('tierId')}>{tiers.data?.map((t) => <option key={t.id} value={t.id}>{t.name_ar}</option>)}</select>
        </Field>
        <Field label="الحد اليومي (ج)"><input required dir="ltr" inputMode="decimal" value={f.dailyLimit} onChange={on('dailyLimit')} /></Field>
        <Field label="حد العملية الواحدة (ج)"><input required dir="ltr" inputMode="decimal" value={f.perTxnLimit} onChange={on('perTxnLimit')} /></Field>
        <div className="span-2">
          <p className="muted small">🔒 البيانات الشخصية بتتشفر قبل الحفظ. التاجر هيتفعل بعد ما موظف تاني يراجع البيانات (KYC).</p>
          <ErrorBox error={error} />
          <button className="btn primary" disabled={busy}>حفظ</button>
        </div>
      </form>
    </Modal>
  );
}

// ======================================================================= detail
interface AgentDetail {
  id: number; code: string; shop_name: string; phone_last4: string; governorate: string; city: string; status: string;
  tier_id: number; tier: string; balance: number; credit_limit: number; available: number;
  counts: { documents: number; blockedServices: number; customCommissions: number }; pending_credit: boolean; daily_limit: number; per_txn_limit: number; max_devices: number;
  kyc_reviewed_at: string | null; kyc_reviewed_by: string | null; created_by: string | null; created_at: string; signup_source: 'ADMIN' | 'SELF';
  locked_until: string | null; pin_locked_until: string | null;
  devices: { id: number; model: string | null; os_version: string | null; app_version: string | null; status: string; approved_at: string | null; last_seen_at: string | null; last_ip: string | null; revoked_reason: string | null }[];
}
interface Pii { ownerName: string; nationalId: string; phone: string; address: string | null; commercialRegister: string | null }
interface Statement { items: { id: number; type: string; description: string; amount: number; balanceAfter: number; at: string }[]; nextBefore: number | null }

export function AgentDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: a, error, reload } = useLoad(() => get<AgentDetail>(`/admin/agents/${id}`), [id]);
  const stmt = useLoad(() => (can('ledger.view') ? get<Statement>(`/admin/ledger/agents/${id}/statement`) : Promise.resolve(null)), [id]);
  const [pii, setPii] = useState<Pii | null>(null);
  const [modal, setModal] = useState<null | 'reveal' | 'limits' | 'revoke' | 'topup' | 'adjust' | 'export'>(null);
  const [deviceToRevoke, setDeviceToRevoke] = useState<number | null>(null);
  const act = useAction();

  if (error) return <ErrorBox error={error} />;
  if (!a) return null;

  const setStatus = (status: string, msg: string) => {
    if (!window.confirm(msg)) return;
    void act.run(async () => { await patch(`/admin/agents/${a.id}`, { status }); await reload(); });
  };

  return (
    <>
      <PageHeader
        title={a.shop_name}
        subtitle={`تاجر رقم ${a.code} — ${a.governorate}، ${a.city}`}
        actions={<>
          {a.status === 'PENDING_KYC' && can('agents.kyc') && (
            <button className="btn primary" disabled={act.busy} onClick={() => {
              const docs = a.counts.documents;
              if (window.confirm(`${docs ? `فيه ${docs} مستند مرفوع.` : 'تنبيه: مفيش أي مستند مرفوع!'} راجعت البطاقة والسجل التجاري والعنوان؟ هيتبعت للتاجر كلمة سر مؤقتة على رقمه (واتساب).`)) {
                void act.run(async () => {
                  const r = await post<{ smsSent?: boolean }>(`/admin/agents/${a.id}/kyc-approve`);
                  if (r?.smsSent === false) window.alert('التاجر اتفعّل، لكن رسالة كلمة السر ما وصلتش. استخدم "إعادة تعيين كلمة السر" بعد ما تتأكد من الـ SMS.');
                  await reload();
                });
              }
            }}>موافقة KYC وتفعيل</button>
          )}
          {a.status === 'ACTIVE' && can('topups.request') && <button className="btn" onClick={() => setModal('topup')}>طلب شحن محفظة</button>}
          {a.status !== 'CLOSED' && a.status !== 'PENDING_KYC' && can('adjustments.request') && <button className="btn" onClick={() => setModal('adjust')}>± تسوية</button>}
          {a.status === 'ACTIVE' && can('agents.update') && <button className="btn danger" onClick={() => setStatus('SUSPENDED', 'إيقاف التاجر هيخرجه من التطبيق فورًا. متأكد؟')}>إيقاف</button>}
          {a.status === 'SUSPENDED' && can('agents.update') && <button className="btn" onClick={() => setStatus('ACTIVE', 'إعادة تفعيل التاجر؟')}>إعادة تفعيل</button>}
        </>}
      />
      <ErrorBox error={act.error} />

      <div className="tiles">
        <div className="tile"><span className="muted">رصيد المحفظة</span><strong className={a.balance < 0 ? 'neg' : ''}>{money(a.balance)}</strong>
          {a.credit_limit > 0 && <small className="muted">آجل {money(a.credit_limit)} • متاح {money(a.available)}</small>}</div>
        <div className="tile"><span className="muted">الحالة</span><strong><Badge status={a.status} /></strong><small className="muted">الشريحة: {a.tier}</small></div>
        <div className="tile"><span className="muted">الحد اليومي</span><strong>{money(a.daily_limit)}</strong><small className="muted">للعملية: {money(a.per_txn_limit)}</small></div>
        <div className="tile"><span className="muted">KYC</span><strong className="small">{a.kyc_reviewed_by ?? '—'}</strong><small className="muted">{date(a.kyc_reviewed_at)}</small></div>
      </div>

      <div className="grid-2">
        <Card title="البيانات الشخصية" actions={can('agents.view_pii') && !pii && <button className="btn ghost sm" onClick={() => setModal('reveal')}>عرض كامل</button>}>
          <dl className="kv">
            <dt>صاحب المحل</dt><dd>{pii?.ownerName ?? '••••••••'}</dd>
            <dt>الرقم القومي</dt><dd className="mono" dir="ltr">{pii?.nationalId ?? '••••••••••••••'}</dd>
            <dt>الموبايل</dt><dd className="mono" dir="ltr">{pii?.phone ?? `*******${a.phone_last4}`}</dd>
            <dt>العنوان</dt><dd>{pii ? pii.address ?? '—' : '••••••••'}</dd>
            <dt>السجل التجاري</dt><dd>{pii ? pii.commercialRegister ?? '—' : '••••••'}</dd>
            <dt>سجّله</dt><dd>{a.signup_source === 'SELF' ? 'التاجر نفسه من التطبيق (رقمه متأكد بكود)' : a.created_by ?? '—'} — {date(a.created_at)}</dd>
          </dl>
          {pii && <p className="muted small">تم تسجيل عرض البيانات في سجل التدقيق.</p>}
        </Card>
        <Card title="الأمان والحدود" actions={can('agents.update') && <button className="btn ghost sm" onClick={() => setModal('limits')}>تعديل</button>}>
          <dl className="kv">
            <dt>أقصى عدد أجهزة</dt><dd>{a.max_devices}</dd>
            <dt>قفل الدخول</dt><dd>{a.locked_until && new Date(a.locked_until) > new Date() ? `مقفول لحد ${date(a.locked_until)}` : 'لا'}</dd>
            <dt>قفل الرقم السري</dt><dd>{a.pin_locked_until && new Date(a.pin_locked_until) > new Date() ? `مقفول لحد ${date(a.pin_locked_until)}` : 'لا'}</dd>
          </dl>
          {a.status === 'ACTIVE' && can('agents.update') && (
            <button className="btn ghost sm" onClick={() => {
              if (window.confirm('هيتبعت للتاجر كلمة سر مؤقتة جديدة، والرقم السري هيتمسح، وهيخرج من كل الأجهزة. متأكد؟')) {
                void act.run(() => post(`/admin/agents/${a.id}/reset-credentials`));
              }
            }}>إعادة تعيين كلمة السر والـ PIN</button>
          )}
        </Card>
      </div>

      <div className="grid-2">
        <AgentCreditCard agentId={a.id} status={a.status} />
        <AgentDocumentsCard agentId={a.id} closed={a.status === 'CLOSED'} onChanged={() => void reload()} />
      </div>

      <AgentServicesCard agentId={a.id} closed={a.status === 'CLOSED'} onChanged={() => void reload()} />

      <Card title="الأجهزة المسجلة">
        {a.devices.length === 0 ? <Empty>لم يسجل الدخول من أي جهاز بعد</Empty> : (
          <table className="table compact">
            <thead><tr><th>الجهاز</th><th>النظام</th><th>إصدار التطبيق</th><th>الحالة</th><th>آخر ظهور</th><th>آخر IP</th><th></th></tr></thead>
            <tbody>
              {a.devices.map((d) => (
                <tr key={d.id}>
                  <td>{d.model ?? '—'}</td><td>{d.os_version ?? '—'}</td><td>{d.app_version ?? '—'}</td>
                  <td><Badge status={d.status} />{d.revoked_reason && <small className="muted"> {d.revoked_reason}</small>}</td>
                  <td>{date(d.last_seen_at)}</td><td className="mono" dir="ltr">{d.last_ip ?? '—'}</td>
                  <td>{d.status === 'ACTIVE' && can('devices.manage') && (
                    <button className="btn ghost sm danger-text" onClick={() => { setDeviceToRevoke(d.id); setModal('revoke'); }}>إلغاء</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {stmt.data && (
        <Card title="كشف حساب المحفظة" actions={<div className="row-actions">
          {can('reports.export') && <button className="btn ghost sm" onClick={() => setModal('export')}>تصدير كشف حساب</button>}
          <Link to={`/transactions?agentId=${a.id}`} className="btn ghost sm">عمليات التاجر</Link>
        </div>}>
          {stmt.data.items.length === 0 ? <Empty /> : (
            <table className="table compact">
              <thead><tr><th>التاريخ</th><th>البيان</th><th>المبلغ</th><th>الرصيد بعدها</th></tr></thead>
              <tbody>
                {stmt.data.items.map((s) => (
                  <tr key={s.id}>
                    <td>{date(s.at)}</td><td>{s.description}</td>
                    <td className={s.amount < 0 ? 'neg' : 'pos'} dir="ltr">{s.amount > 0 ? '+' : ''}{money(s.amount)}</td>
                    <td>{money(s.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {modal === 'reveal' && (
        <ReasonModal title="عرض البيانات الشخصية" hint="اكتب سبب العرض (هيتسجل في سجل التدقيق باسمك)" onClose={() => setModal(null)}
          onSubmit={async (reason) => { setPii(await post<Pii>(`/admin/agents/${a.id}/reveal`, { reason })); setModal(null); }} />
      )}
      {modal === 'revoke' && deviceToRevoke && (
        <ReasonModal title="إلغاء الجهاز" hint="التاجر هيخرج فورًا من الجهاز ده ومش هيقدر يستخدمه تاني" onClose={() => setModal(null)}
          onSubmit={async (reason) => { await post(`/admin/agents/devices/${deviceToRevoke}/revoke`, { reason }); setModal(null); await reload(); }} />
      )}
      {modal === 'limits' && <LimitsModal agent={a} onClose={() => setModal(null)} onSaved={() => { setModal(null); void reload(); }} />}
      {modal === 'topup' && <TopupRequestModal agentId={a.id} onClose={() => setModal(null)} onDone={() => setModal(null)} />}
      {modal === 'adjust' && <AdjustmentModal agent={a} onClose={() => setModal(null)} onDone={() => setModal(null)} />}
      {modal === 'export' && <StatementExportModal agentId={a.id} onClose={() => setModal(null)} />}
    </>
  );
}

export function ReasonModal({ title, hint, onClose, onSubmit }: { title: string; hint: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(() => onSubmit(reason)); }}>
        <Field label="السبب" hint={hint}><textarea required minLength={5} maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>تأكيد</button>
      </form>
    </Modal>
  );
}

function LimitsModal({ agent, onClose, onSaved }: { agent: AgentDetail; onClose: () => void; onSaved: () => void }) {
  const tiers = useLoad(() => get<{ id: number; name_ar: string }[]>('/admin/agents/tiers'), []);
  const [daily, setDaily] = useState(String(agent.daily_limit / 100));
  const [per, setPer] = useState(String(agent.per_txn_limit / 100));
  const [tier, setTier] = useState(String(agent.tier_id));
  const [devices, setDevices] = useState(String(agent.max_devices));
  const { busy, error, run } = useAction();
  return (
    <Modal title="تعديل الحدود والشريحة" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await patch(`/admin/agents/${agent.id}`, { dailyLimit: toPiasters(daily), perTxnLimit: toPiasters(per), tierId: Number(tier), maxDevices: Number(devices) });
          onSaved();
        });
      }}>
        <Field label="الحد اليومي (ج)"><input dir="ltr" value={daily} onChange={(e) => setDaily(e.target.value)} /></Field>
        <Field label="حد العملية (ج)"><input dir="ltr" value={per} onChange={(e) => setPer(e.target.value)} /></Field>
        <Field label="الشريحة"><select value={tier} onChange={(e) => setTier(e.target.value)}>{tiers.data?.map((t) => <option key={t.id} value={t.id}>{t.name_ar}</option>)}</select></Field>
        <Field label="أقصى عدد أجهزة"><input type="number" min={1} max={5} value={devices} onChange={(e) => setDevices(e.target.value)} /></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

export function TopupRequestModal({ agentId, onClose, onDone }: { agentId?: number; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ agentId: agentId ? String(agentId) : '', amount: '', method: 'BANK_TRANSFER', externalRef: '', notes: '' });
  const { busy, error, run, setError } = useAction();
  const [done, setDone] = useState(false);
  const [receipt, setReceipt] = useState<File | null>(null);
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  if (done) {
    return (
      <Modal title="تم تسجيل الطلب" onClose={onDone}>
        <p>الطلب في انتظار موافقة موظف تاني من المالية (Maker-Checker).</p>
        <button className="btn primary" onClick={onDone}>تمام</button>
      </Modal>
    );
  }
  return (
    <Modal title="طلب شحن محفظة تاجر" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await post('/admin/topups', {
            agentId: Number(f.agentId), amount: toPiasters(f.amount), method: f.method, externalRef: f.externalRef, notes: f.notes || undefined,
            receipt: receipt ? { fileName: receipt.name, contentBase64: await readBase64(receipt) } : undefined,
          });
          setDone(true);
        });
      }}>
        {!agentId && <Field label="رقم التاجر الداخلي (ID)"><input required dir="ltr" inputMode="numeric" value={f.agentId} onChange={on('agentId')} /></Field>}
        <Field label="المبلغ (ج)"><input required dir="ltr" inputMode="decimal" value={f.amount} onChange={on('amount')} /></Field>
        <Field label="طريقة الدفع">
          <select value={f.method} onChange={on('method')}>
            <option value="BANK_TRANSFER">تحويل بنكي</option><option value="INSTAPAY">InstaPay</option>
            <option value="CASH_DEPOSIT">إيداع نقدي</option><option value="COLLECTOR">مندوب تحصيل</option>
          </select>
        </Field>
        <Field label="رقم مرجع التحويل" hint="من إيصال البنك أو InstaPay — مينفعش يتكرر"><input required dir="ltr" value={f.externalRef} onChange={on('externalRef')} /></Field>
        <Field label="ملاحظات"><input value={f.notes} onChange={on('notes')} /></Field>
        <Field label="إيصال الإيداع (اختياري)" hint="صورة أو PDF لحد 3 ميجا — بيتشفر ويظهر لموظف الموافقة">
          <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            setError(null);
            if (file && file.size > 3 * 1024 * 1024) { setReceipt(null); setError(new Error('أقصى حجم للإيصال 3 ميجا')); return; }
            setReceipt(file);
          }} />
        </Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>تسجيل الطلب</button>
      </form>
    </Modal>
  );
}


function StatementExportModal({ agentId, onClose }: { agentId: number; onClose: () => void }) {
  const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 86_400_000));
  const [from, setFrom] = useState(day(-29));
  const [to, setTo] = useState(day(0));
  const { busy, error, run } = useAction();
  return (
    <Modal title="تصدير كشف حساب" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await download(`/admin/reports/agents/${agentId}/statement.csv${qs({ from, to })}`); onClose(); }); }}>
        <div className="form-grid">
          <Field label="من"><input type="date" required value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="إلى"><input type="date" required value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <p className="muted small">ملف CSV بيفتح في Excel — أقصى مدة 93 يوم. التصدير بيتسجل في سجل التدقيق.</p>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>تنزيل</button>
      </form>
    </Modal>
  );
}
