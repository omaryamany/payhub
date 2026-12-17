import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, patch, post, put } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { StackedColumns } from '../components/Charts';
import { Icon } from '../components/Icon';
import { Badge, BackLink, Card, Empty, ErrorBox, Field, Modal, PageHeader, count, date, money, toPiasters, useAction, useLoad } from '../components/ui';
import { commissionText } from './AgentControls';

interface Stats {
  total: number; success: number; failed: number; unknown: number; successRate: number | null; unknownRate: number | null;
  latency: { avg: number | null; max: number | null; p95: number | null };
}
interface CredField { key: string; label: string; secret: boolean; required: boolean; hint: string | null; configured: boolean; value: string | null }
interface Detail {
  id: number; code: string; name: string; status: string; timeout_ms: number; low_float_alert: number;
  adapter: { name: string; label: string; supports: { test: boolean; balance: boolean; statement: boolean; callback: boolean } };
  credentials: CredField[];
  float: { balance: number; lowAlert: number; low: boolean; reported: number | null; reportedAt: string | null; difference: number | null };
  lastTest: { at: string; ok: boolean; message: string | null } | null;
  circuit: { enabled: boolean; windowMin: number; minSample: number; errorPct: number; cooldownSec: number; open: boolean; openUntil: string | null; since: string | null };
  health: { h1: Stats; h24: Stats; series: { hour: string; total: number; unknown: number; failed: number; avgLatency: number | null }[] };
  routes: { id: number; service_id: number; code: string; name_ar: string; service_status: string; provider_service_code: string; commission_bp: number; commission_fixed: number; priority: number; status: string }[];
  events: { id: number; kind: string; ok: boolean; message: string | null; actor_type: string; actor: string | null; created_at: string }[];
  callbackPath: string;
}

const EVENT: Record<string, string> = {
  TEST: 'اختبار اتصال', BALANCE: 'مزامنة الرصيد', CIRCUIT_OPEN: 'قاطع الدائرة اتفتح', CIRCUIT_CLOSE: 'قاطع الدائرة اتقفل',
  LOW_FLOAT: 'رصيد قليل', FLOAT_OK: 'الرصيد رجع طبيعي', CALLBACK: 'إشعار من المزود', CALLBACK_REJECTED: 'إشعار مرفوض', CONFIG: 'تعديل بيانات الربط',
};
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const ms = (v: number | null) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)} ث` : `${count(v)} م.ث`);
const cairoHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' });

/** 24 ساعة كاملة بالترتيب (الساعات اللي مفيهاش عمليات = صفر) */
function fill24(series: Detail['health']['series']) {
  const map = new Map(series.map((s) => [s.hour.slice(0, 13), s]));
  const now = new Date();
  now.setUTCMinutes(0, 0, 0);
  return Array.from({ length: 24 }, (_, i) => {
    const t = new Date(now.getTime() - (23 - i) * 3_600_000);
    const s = map.get(t.toISOString().slice(0, 13));
    const h = cairoHour.format(t);
    return {
      label: h, tip: `الساعة ${h}:00 (القاهرة)`,
      values: s ? { ok: s.total - s.failed - s.unknown, failed: s.failed, unknown: s.unknown } : { ok: 0, failed: 0, unknown: 0 },
    };
  });
}

export function ProviderDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: p, error, reload } = useLoad(() => get<Detail>(`/admin/provider-admin/${id}`), [id]);
  const [modal, setModal] = useState<null | 'creds' | 'circuit'>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const act = useAction();

  if (error) return <><BackLink to="/providers">المزودين</BackLink><ErrorBox error={error} /></>;
  if (!p) return null;
  const manage = can('providers.manage');
  const missing = p.credentials.filter((c) => c.required && !c.configured);

  const runTest = () => void act.run(async () => {
    setResult(null);
    const r = await post<{ ok: boolean; message: string; latencyMs: number }>(`/admin/provider-admin/${p.id}/test`);
    setResult({ ok: r.ok, text: `${r.message} (${ms(r.latencyMs)})` });
    await reload();
  });
  const sync = () => void act.run(async () => {
    setResult(null);
    const r = await post<{ reported: number; ours: number; difference: number }>(`/admin/provider-admin/${p.id}/sync-balance`);
    setResult({ ok: r.difference === 0, text: r.difference === 0 ? `الرصيد مطابق: ${money(r.reported)}` : `عند المزود ${money(r.reported)} — عندنا ${money(r.ours)} — الفرق ${money(r.difference)}` });
    await reload();
  });

  return (
    <>
      <BackLink to="/providers">المزودين</BackLink>
      <PageHeader title={p.name} subtitle={`${p.code} • ${p.adapter.label}`} actions={<>
        {manage && p.adapter.supports.test && <button className="btn" disabled={act.busy} onClick={runTest}><Icon name="bolt" size={16} />اختبار الاتصال</button>}
        {p.adapter.supports.balance && <button className="btn" disabled={act.busy} onClick={sync}><Icon name="refresh" size={16} />مزامنة الرصيد</button>}
        {manage && <button className="btn" onClick={() => setModal('creds')}><Icon name="key" size={16} />بيانات الربط</button>}
      </>} />
      {result && <div className={`alert ${result.ok ? 'good' : 'warn'}`} role="status">{result.text}</div>}
      <ErrorBox error={act.error} />
      {missing.length > 0 && <div className="alert bad">بيانات ربط ناقصة: {missing.map((m) => m.label).join('، ')} — المزود مش هيشتغل من غيرها.</div>}
      {p.circuit.open && (
        <div className="alert bad">
          <strong>قاطع الدائرة مفتوح</strong> — المزود متشال من التوجيه مؤقتًا لحد {date(p.circuit.openUntil)} بسبب كترة الردود الفاشلة / غير المؤكدة.
          {manage && <button className="btn sm" style={{ marginInlineStart: 12 }} disabled={act.busy} onClick={() => window.confirm('رجّع المزود للتوجيه دلوقتي؟') && void act.run(async () => { await post(`/admin/provider-admin/${p.id}/circuit/reset`); await reload(); })}>إعادة تشغيل الآن</button>}
        </div>
      )}

      <div className="tiles">
        <div className="tile"><span className="muted small">الحالة</span><strong><Badge status={p.status} /></strong>
          <small className="muted">{p.lastTest ? <>آخر اختبار: {p.lastTest.ok ? 'ناجح' : 'فشل'} — {date(p.lastTest.at)}</> : 'ما اتعملش اختبار اتصال'}</small></div>
        <div className="tile"><span className="muted small">الرصيد المقدم (عندنا)</span><strong className={`tile-value ${p.float.low ? 'neg' : ''}`}>{money(p.float.balance)}</strong>
          <small className="muted">تنبيه تحت {money(p.float.lowAlert)}</small></div>
        <div className="tile"><span className="muted small">الرصيد عند المزود</span><strong className="tile-value">{p.float.reported == null ? '—' : money(p.float.reported)}</strong>
          <small className={p.float.difference ? 'neg' : 'muted'}>{p.float.difference == null ? (p.adapter.supports.balance ? 'ما اتزامنش لسه' : 'الربط ما بيدعمش الاستعلام') : p.float.difference === 0 ? `مطابق • ${date(p.float.reportedAt)}` : `فرق ${money(p.float.difference)}`}</small></div>
        <div className="tile"><span className="muted small">نسبة النجاح (24 ساعة)</span><strong className={`tile-value ${p.health.h24.successRate != null && p.health.h24.successRate < 0.9 ? 'neg' : ''}`}>{pct(p.health.h24.successRate)}</strong>
          <small className="muted">{count(p.health.h24.total)} محاولة • آخر ساعة {pct(p.health.h1.successRate)}</small></div>
      </div>

      <Card title="صحة المزود — آخر 24 ساعة">
        {p.health.h24.total === 0 ? <Empty>مفيش عمليات اتبعتت للمزود ده في آخر 24 ساعة</Empty> : (
          <>
            <StackedColumns rows={fill24(p.health.series)} tableHead="الساعة" ariaLabel="نتيجة الإرسال للمزود بالساعة آخر 24 ساعة"
              series={[{ key: 'ok', label: 'نجحت', className: 'ok' }, { key: 'unknown', label: 'غير مؤكدة', className: 'unknown' }, { key: 'failed', label: 'فشلت', className: 'fail' }]} />
            <dl className="kv cols-4">
              <dt>زمن الرد (متوسط)</dt><dd>{ms(p.health.h24.latency.avg)}</dd>
              <dt>زمن الرد (p95)</dt><dd>{ms(p.health.h24.latency.p95)}</dd>
              <dt>أبطأ رد</dt><dd>{ms(p.health.h24.latency.max)}</dd>
              <dt>ردود غير مؤكدة</dt><dd className={p.health.h24.unknown ? 'neg' : ''}>{count(p.health.h24.unknown)} ({pct(p.health.h24.unknownRate)})</dd>
            </dl>
          </>
        )}
      </Card>

      <div className="grid-2">
        <Card title="الإعدادات" actions={manage && <button className="btn ghost sm" onClick={() => setModal('circuit')}>تعديل</button>}>
          <dl className="kv">
            <dt>نوع الربط</dt><dd>{p.adapter.label} <small className="muted mono">{p.adapter.name}</small></dd>
            <dt>مهلة الرد</dt><dd>{p.timeout_ms / 1000} ث</dd>
            <dt>قاطع الدائرة</dt><dd>{p.circuit.enabled
              ? <>شغال — يفصل لو الفشل ≥ {p.circuit.errorPct}% من آخر {p.circuit.windowMin} دقيقة (بحد أدنى {p.circuit.minSample} عملية) لمدة {Math.round(p.circuit.cooldownSec / 60)} دقيقة</>
              : <span className="neg">متوقف</span>}</dd>
            <dt>رابط الإشعارات</dt><dd>{p.adapter.supports.callback ? <code dir="ltr" className="small">{window.location.origin}{p.callbackPath}</code> : 'الربط ما بيدعمش إشعارات'}</dd>
          </dl>
        </Card>
        <Card title="بيانات الربط" actions={manage && <button className="btn ghost sm" onClick={() => setModal('creds')}>تعديل</button>}>
          {p.credentials.length === 0 ? <Empty>الربط ده مش محتاج بيانات</Empty> : (
            <dl className="kv">
              {p.credentials.map((c) => (
                <Row key={c.key} k={<>{c.label}{c.required && <span className="neg"> *</span>}</>}>
                  {!c.configured ? <span className="neg"><Icon name="flag" size={14} /> مش متسجل</span>
                    : c.secret ? <span className="pos"><Icon name="check" size={14} /> متسجل (سري)</span>
                      : <span className="mono" dir="ltr">{c.value}</span>}
                </Row>
              ))}
            </dl>
          )}
        </Card>
      </div>

      <Card title={`الخدمات المربوطة (${count(p.routes.length)})`} actions={<Link className="btn ghost sm" to="/services">الكتالوج</Link>}>
        {p.routes.length === 0 ? <Empty>المزود مش مربوط بأي خدمة</Empty> : (
          <table className="table compact">
            <thead><tr><th>الخدمة</th><th>كود عند المزود</th><th>عمولة المزود</th><th>الأولوية</th><th>الحالة</th></tr></thead>
            <tbody>
              {p.routes.map((r) => (
                <tr key={r.id}>
                  <td>{r.name_ar}<br /><small className="muted mono">{r.code}</small></td>
                  <td className="mono" dir="ltr">{r.provider_service_code}</td>
                  <td>{commissionText({ bp: r.commission_bp, fixed: r.commission_fixed })}</td>
                  <td>{r.priority}</td>
                  <td><Badge status={r.status} />{r.service_status !== 'ACTIVE' && <small className="muted"> (الخدمة موقوفة)</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="سجل الأحداث">
        {p.events.length === 0 ? <Empty>مفيش أحداث</Empty> : (
          <table className="table compact">
            <thead><tr><th>الوقت</th><th>الحدث</th><th>النتيجة</th><th>التفاصيل</th><th>بواسطة</th></tr></thead>
            <tbody>
              {p.events.map((e) => (
                <tr key={e.id}>
                  <td>{date(e.created_at)}</td><td>{EVENT[e.kind] ?? e.kind}</td>
                  <td>{e.ok ? <span className="pos"><Icon name="check" size={14} /> تمام</span> : <span className="neg"><Icon name="flag" size={14} /> مشكلة</span>}</td>
                  <td className="small">{e.message ?? '—'}</td>
                  <td className="small">{e.actor ?? (e.actor_type === 'SYSTEM' ? 'النظام' : e.actor_type === 'PROVIDER' ? 'المزود' : '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {modal === 'creds' && <CredentialsForm p={p} onClose={() => setModal(null)} onDone={() => { setModal(null); void reload(); }} />}
      {modal === 'circuit' && <SettingsForm p={p} onClose={() => setModal(null)} onDone={() => { setModal(null); void reload(); }} />}
    </>
  );
}

function Row({ k, children }: { k: React.ReactNode; children: React.ReactNode }) {
  return <><dt>{k}</dt><dd>{children}</dd></>;
}

/** النموذج مبني على الحقول اللي الـ adapter معرّفها — السري فاضي دايمًا (فاضي = سيبه زي ما هو) */
function CredentialsForm({ p, onClose, onDone }: { p: Detail; onClose: () => void; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(p.credentials.map((c) => [c.key, c.secret ? '' : c.value ?? ''])));
  const [remove, setRemove] = useState<Set<string>>(new Set());
  const { busy, error, run } = useAction();
  return (
    <Modal title={`بيانات الربط — ${p.name}`} onClose={onClose}>
      <form autoComplete="off" onSubmit={(e) => {
        e.preventDefault();
        const config: Record<string, string> = {};
        for (const c of p.credentials) {
          const v = values[c.key]?.trim() ?? '';
          if (remove.has(c.key)) continue;
          if (c.secret ? v !== '' : v !== (c.value ?? '')) config[c.key] = v;
        }
        void run(async () => { await put(`/admin/providers/${p.id}/credentials`, { config, remove: [...remove] }); onDone(); });
      }}>
        <div className="alert warn small">القيم السرية بتتشفر على السيرفر وما بتظهرش تاني. سيب الخانة السرية فاضية عشان تفضل القيمة الحالية.</div>
        {p.credentials.map((c) => (
          <Field key={c.key} label={`${c.label}${c.required ? ' *' : ''}`} hint={c.hint ?? undefined}>
            <div className="input-row">
              <input dir="ltr" type={c.secret ? 'password' : 'text'} autoComplete={c.secret ? 'new-password' : 'off'} disabled={remove.has(c.key)}
                placeholder={c.secret && c.configured ? '•••••••• (متسجل)' : ''} required={c.required && !c.configured}
                value={values[c.key] ?? ''} onChange={(e) => setValues({ ...values, [c.key]: e.target.value })} />
              {c.configured && !c.required && (
                <label className="inline small"><input type="checkbox" checked={remove.has(c.key)} onChange={(e) => {
                  const n = new Set(remove); if (e.target.checked) n.add(c.key); else n.delete(c.key); setRemove(n);
                }} /> امسح</label>
              )}
            </div>
          </Field>
        ))}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ وتشفير</button>
      </form>
    </Modal>
  );
}

function SettingsForm({ p, onClose, onDone }: { p: Detail; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: p.name, timeout: String(p.timeout_ms / 1000), alert: String(p.low_float_alert / 100),
    enabled: p.circuit.enabled, windowMin: String(p.circuit.windowMin), minSample: String(p.circuit.minSample),
    errorPct: String(p.circuit.errorPct), cooldownMin: String(Math.round(p.circuit.cooldownSec / 60)),
  });
  const { busy, error, run } = useAction();
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={`إعدادات ${p.name}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await patch(`/admin/provider-admin/${p.id}`, {
            name: f.name.trim(), timeoutMs: Math.round(Number(f.timeout) * 1000), lowFloatAlert: toPiasters(f.alert || '0'),
            circuit: { enabled: f.enabled, windowMin: Number(f.windowMin), minSample: Number(f.minSample), errorPct: Number(f.errorPct), cooldownSec: Number(f.cooldownMin) * 60 },
          });
          onDone();
        });
      }}>
        <Field label="الاسم"><input required value={f.name} onChange={on('name')} /></Field>
        <div className="form-grid">
          <Field label="مهلة الرد (ثانية)"><input dir="ltr" type="number" min={1} max={60} value={f.timeout} onChange={on('timeout')} /></Field>
          <Field label="تنبيه الرصيد تحت (ج)"><input dir="ltr" inputMode="decimal" value={f.alert} onChange={on('alert')} /></Field>
        </div>
        <fieldset className="fieldset">
          <legend><label className="inline"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> قاطع الدائرة</label></legend>
          <p className="muted small">لو نسبة الفشل والردود غير المؤكدة عدّت الحد، المزود بيتشال من التوجيه مؤقتًا والعمليات بتروح للمزود البديل.</p>
          <div className="form-grid">
            <Field label="نسبة الفشل (%)"><input dir="ltr" type="number" min={1} max={100} disabled={!f.enabled} value={f.errorPct} onChange={on('errorPct')} /></Field>
            <Field label="خلال آخر (دقيقة)"><input dir="ltr" type="number" min={1} max={1440} disabled={!f.enabled} value={f.windowMin} onChange={on('windowMin')} /></Field>
            <Field label="بحد أدنى (عملية)"><input dir="ltr" type="number" min={1} max={10000} disabled={!f.enabled} value={f.minSample} onChange={on('minSample')} /></Field>
            <Field label="مدة الفصل (دقيقة)"><input dir="ltr" type="number" min={1} max={1440} disabled={!f.enabled} value={f.cooldownMin} onChange={on('cooldownMin')} /></Field>
          </div>
        </fieldset>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}
