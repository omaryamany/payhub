import { useState } from 'react';
import { get, patch, post, put, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, count, date, money, toPiasters, useAction, useLoad } from '../components/ui';

// ======================================================================= services
interface Service {
  id: number; code: string; name_ar: string; kind: string; requires_inquiry: boolean; min_amount: number; max_amount: number;
  customer_fee: number; status: string; category: string;
  providers: { id: number; provider: string; provider_service_code: string; commission_bp: number; commission_fixed: number; priority: number; status: string }[];
  tiers: { tier_id: number; tier: string; agent_bp: number; agent_fixed: number }[];
}

const commission = (bp: number, fixed: number) =>
  [bp ? `${(bp / 100).toFixed(2)}%` : '', fixed ? money(fixed) : ''].filter(Boolean).join(' + ') || '—';

export function ServicesPage() {
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => get<Service[]>('/admin/services'), []);
  const [editing, setEditing] = useState<{ s: Service; tierId: number } | null>(null);
  const act = useAction();
  return (
    <>
      <PageHeader title="الخدمات والعمولات" subtitle="عمولة الوكيل لازم تكون أقل من عمولة المزود — النظام بيمنع غير كده" />
      <ErrorBox error={error ?? act.error} />
      <Card>
        <table className="table">
          <thead><tr><th>الخدمة</th><th>التصنيف</th><th>الحدود</th><th>عمولة المزود</th><th>عمولة الوكيل حسب الشريحة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {data?.map((s) => (
              <tr key={s.id}>
                <td>{s.name_ar}<br /><small className="muted mono">{s.code}{s.requires_inquiry && ' • استعلام'}</small></td>
                <td>{s.category}</td>
                <td className="small">{money(s.min_amount)} — {money(s.max_amount)}</td>
                <td className="small">{s.providers.map((p) => <div key={p.id}>{p.provider}: {commission(p.commission_bp, p.commission_fixed)}</div>)}</td>
                <td className="small">
                  {s.tiers.map((t) => (
                    <div key={t.tier_id}>
                      {t.tier}: {commission(t.agent_bp, t.agent_fixed)}{' '}
                      {can('services.manage') && <button className="link" onClick={() => setEditing({ s, tierId: t.tier_id })}>تعديل</button>}
                    </div>
                  ))}
                </td>
                <td><Badge status={s.status} /></td>
                <td>{can('services.manage') && (
                  <button className="btn sm ghost" disabled={act.busy} onClick={() => void act.run(async () => {
                    await patch(`/admin/services/${s.id}`, { status: s.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }); await reload();
                  })}>{s.status === 'ACTIVE' ? 'إيقاف' : 'تشغيل'}</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {editing && <TierModal service={editing.s} tierId={editing.tierId} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); }} />}
    </>
  );
}

function TierModal({ service, tierId, onClose, onDone }: { service: Service; tierId: number; onClose: () => void; onDone: () => void }) {
  const t = service.tiers.find((x) => x.tier_id === tierId)!;
  const [pct, setPct] = useState(String(t.agent_bp / 100));
  const [fixed, setFixed] = useState(String(t.agent_fixed / 100));
  const { busy, error, run } = useAction();
  return (
    <Modal title={`عمولة ${t.tier} — ${service.name_ar}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await put(`/admin/services/${service.id}/tier-commission`, { tierId, agentBp: Math.round(Number(pct) * 100), agentFixed: toPiasters(fixed || '0') });
          onDone();
        });
      }}>
        <Field label="نسبة (%)"><input dir="ltr" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
        <Field label="مبلغ ثابت (ج)"><input dir="ltr" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} /></Field>
        <p className="muted small">عمولة المزود: {service.providers.map((p) => `${p.provider} ${commission(p.commission_bp, p.commission_fixed)}`).join(' / ')}</p>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

// ======================================================================= ledger
interface LedgerRes {
  accounts: { id: number; code: string; name: string; type: string; normal_side: string; balance: number }[];
  agentWallets: { total: number; count: number };
  trialBalance: { debitTotal: number; creditTotal: number; balanced: boolean };
}
const TYPE: Record<string, string> = { ASSET: 'أصل', LIABILITY: 'التزام', INCOME: 'إيراد', EXPENSE: 'مصروف', EQUITY: 'حقوق ملكية' };

export function LedgerPage() {
  const { data, error } = useLoad(() => get<LedgerRes>('/admin/ledger/accounts'), []);
  return (
    <>
      <PageHeader title="الحسابات" subtitle="دفتر الأستاذ بالقيد المزدوج" />
      <ErrorBox error={error} />
      {data && (
        <>
          <div className={`alert ${data.trialBalance.balanced ? 'good' : 'bad'}`}>
            {data.trialBalance.balanced ? '✓ ميزان المراجعة متوازن' : '⚠️ ميزان المراجعة غير متوازن!'} — مدين {money(data.trialBalance.debitTotal)} / دائن {money(data.trialBalance.creditTotal)}
          </div>
          <Card>
            <table className="table">
              <thead><tr><th>الحساب</th><th>الكود</th><th>النوع</th><th>الرصيد</th></tr></thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.id}><td>{a.name}</td><td className="mono">{a.code}</td><td>{TYPE[a.type]}</td><td>{money(a.balance)}</td></tr>
                ))}
                <tr className="total"><td>إجمالي محافظ الوكلاء ({count(data.agentWallets.count)})</td><td className="mono">AGENT_WALLET:*</td><td>{TYPE.LIABILITY}</td><td>{money(data.agentWallets.total)}</td></tr>
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

// ======================================================================= audit
interface AuditRow { id: number; actor_type: string; actor_id: number | null; actor_name: string | null; action: string; target_type: string | null; target_id: string | null; ip: string | null; metadata: unknown; created_at: string }

export function AuditPage() {
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState('');
  const [page, setPage] = useState(1);
  const { data, error } = useLoad(() => get<{ items: AuditRow[] }>(`/admin/audit${qs({ action: applied, page, pageSize: 50 })}`), [applied, page]);
  const verify = useAction();
  const [result, setResult] = useState<{ ok: boolean; checked: number; brokenAtId?: number } | null>(null);
  return (
    <>
      <PageHeader title="سجل التدقيق" subtitle="كل إجراء حساس متسجل، والسجل محمي بسلسلة hash ضد التعديل"
        actions={<button className="btn" disabled={verify.busy} onClick={() => void verify.run(async () => setResult(await get('/admin/audit/verify')))}>{verify.busy ? 'جاري الفحص…' : 'فحص سلامة السجل'}</button>} />
      {result && <div className={`alert ${result.ok ? 'good' : 'bad'}`}>{result.ok ? `✓ السجل سليم (${count(result.checked)} سطر)` : `⚠️ السجل اتعدل عند السطر رقم ${result.brokenAtId}`}</div>}
      <ErrorBox error={error ?? verify.error} />
      <Card>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); setApplied(action); setPage(1); }}>
          <input placeholder="نوع الإجراء (مثلاً agent. أو topup.approve)" dir="ltr" value={action} onChange={(e) => setAction(e.target.value)} />
          <button className="btn">بحث</button>
        </form>
        {data?.items.length === 0 && <Empty />}
        {!!data?.items.length && (
          <table className="table compact">
            <thead><tr><th>الوقت</th><th>المنفذ</th><th>الإجراء</th><th>على</th><th>IP</th><th>تفاصيل</th></tr></thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id}>
                  <td>{date(r.created_at)}</td>
                  <td>{r.actor_name ?? `${r.actor_type}${r.actor_id ? ` #${r.actor_id}` : ''}`}</td>
                  <td className="mono">{r.action}</td>
                  <td className="mono">{r.target_type ? `${r.target_type} #${r.target_id}` : '—'}</td>
                  <td className="mono" dir="ltr">{r.ip ?? '—'}</td>
                  <td className="mono small" dir="ltr">{r.metadata ? JSON.stringify(r.metadata) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="pager">
          <button className="btn ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>الأحدث</button>
          <button className="btn ghost" disabled={(data?.items.length ?? 0) < 50} onClick={() => setPage(page + 1)}>الأقدم</button>
        </div>
      </Card>
    </>
  );
}

// ======================================================================= admins
interface AdminRow { id: number; email: string; full_name: string; status: string; totp_enabled: number | boolean; last_login_at: string | null; last_login_ip: string | null; role: string; role_name: string; role_id: number }

export function AdminsPage() {
  const { me } = useAuth();
  const { data, error, reload } = useLoad(() => get<AdminRow[]>('/admin/admins'), []);
  const roles = useLoad(() => get<{ id: number; code: string; name_ar: string }[]>('/admin/admins/roles'), []);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const act = useAction();

  return (
    <>
      <PageHeader title="مستخدمي لوحة الإدارة" actions={<button className="btn primary" onClick={() => setCreating(true)}>+ مستخدم</button>} />
      <ErrorBox error={error ?? act.error} />
      <Card>
        <table className="table">
          <thead><tr><th>الاسم</th><th>البريد</th><th>الدور</th><th>2FA</th><th>آخر دخول</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            {data?.map((u) => (
              <tr key={u.id}>
                <td>{u.full_name}</td><td dir="ltr" className="mono">{u.email}</td>
                <td>
                  {u.id === me?.id ? u.role_name : (
                    <select value={u.role_id} disabled={act.busy} onChange={(e) => void act.run(async () => { await patch(`/admin/admins/${u.id}`, { roleId: Number(e.target.value) }); await reload(); })}>
                      {roles.data?.map((r) => <option key={r.id} value={r.id}>{r.name_ar}</option>)}
                    </select>
                  )}
                </td>
                <td>{u.totp_enabled ? '✓ مفعّل' : '✕ لم يُفعّل'}</td>
                <td>{date(u.last_login_at)}<br /><small className="muted mono" dir="ltr">{u.last_login_ip ?? ''}</small></td>
                <td><Badge status={u.status} /></td>
                <td className="row-actions">
                  {u.id !== me?.id && (<>
                    <button className="btn sm ghost" disabled={act.busy} onClick={() => window.confirm(u.status === 'ACTIVE' ? 'إيقاف المستخدم؟' : 'تفعيل المستخدم؟') && void act.run(async () => { await patch(`/admin/admins/${u.id}`, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }); await reload(); })}>{u.status === 'ACTIVE' ? 'إيقاف' : 'تفعيل'}</button>
                    {!!u.totp_enabled && <button className="btn sm ghost" disabled={act.busy} onClick={() => window.confirm('إعادة تعيين 2FA؟ المستخدم هيفعّله من جديد في الدخول الجاي.') && void act.run(async () => { await post(`/admin/admins/${u.id}/reset-2fa`); await reload(); })}>إعادة 2FA</button>}
                  </>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {creating && <CreateAdminModal roles={roles.data ?? []} onClose={() => setCreating(false)} onDone={(r) => { setCreating(false); setCreated(r); void reload(); }} />}
      {created && (
        <Modal title="تم إنشاء المستخدم" onClose={() => setCreated(null)}>
          <p>كلمة السر المؤقتة لـ <b dir="ltr">{created.email}</b> (هتظهر مرة واحدة بس — سلّمها بطريقة آمنة):</p>
          <code className="secret" dir="ltr">{created.temporaryPassword}</code>
          <p className="muted small">في أول دخول هيفعّل التحقق الثنائي ويغير كلمة السر.</p>
          <button className="btn primary" onClick={() => setCreated(null)}>تم</button>
        </Modal>
      )}
    </>
  );
}

function CreateAdminModal({ roles, onClose, onDone }: { roles: { id: number; name_ar: string }[]; onClose: () => void; onDone: (r: { email: string; temporaryPassword: string }) => void }) {
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleId, setRoleId] = useState(String(roles[roles.length - 1]?.id ?? 4));
  const { busy, error, run } = useAction();
  return (
    <Modal title="مستخدم جديد" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await post<{ temporaryPassword: string }>('/admin/admins', { email, fullName, roleId: Number(roleId) }); onDone({ email, temporaryPassword: r.temporaryPassword }); }); }}>
        <Field label="الاسم"><input required value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label="البريد"><input required type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="الدور"><select value={roleId} onChange={(e) => setRoleId(e.target.value)}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name_ar}</option>)}</select></Field>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>إنشاء</button>
      </form>
    </Modal>
  );
}
