import { useState } from 'react';
import { get, post, put, qs } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { Card, Empty, ErrorBox, Field, PageHeader, Pager, count, date, useAction, useLoad } from '../components/ui';

type SmsStatus = 'SENDING' | 'SUBMITTED' | 'FAILED' | 'DELIVERED' | 'UNDELIVERED' | 'EXPIRED' | 'REJECTED' | 'UNKNOWN';
interface SmsConfig {
  driver: 'console' | 'smsala'; provider: string; senderId: string | null; tokenConfigured: boolean; tokenLast4: string | null; baseUrl: string;
  callbackBase: string; demo: boolean; source: 'panel' | 'env'; updatedBy: string | null; updatedAt: string | null; consoleAllowed: boolean;
}
interface SmsPage {
  config: SmsConfig;
  last24h: { total: number; byStatus: Record<string, number>; deliveryRate: number | null; failed: number };
  items: { id: number; provider: string; purpose: string; phone_masked: string; status: SmsStatus; provider_msg_id: string | null; error: string | null; parts: number | null; latency_ms: number | null; created_at: string; updated_at: string }[];
  total: number;
}

const STATUS: Record<SmsStatus, { label: string; tone: string; icon: 'check' | 'clock' | 'flag' | 'close' }> = {
  SENDING: { label: 'بيتبعت', tone: 'warn', icon: 'clock' }, SUBMITTED: { label: 'اتسلمت للمزود', tone: 'warn', icon: 'clock' },
  DELIVERED: { label: 'وصلت', tone: 'good', icon: 'check' }, FAILED: { label: 'فشل الإرسال', tone: 'bad', icon: 'close' },
  UNDELIVERED: { label: 'ما وصلتش', tone: 'bad', icon: 'flag' }, EXPIRED: { label: 'انتهت صلاحيتها', tone: 'bad', icon: 'flag' },
  REJECTED: { label: 'اترفضت', tone: 'bad', icon: 'close' }, UNKNOWN: { label: 'غير معروف', tone: 'muted', icon: 'clock' },
};
const PURPOSE: Record<string, string> = { OTP: 'كود تحقق', PASSWORD: 'كلمة سر', TEST: 'تجربة', NOTICE: 'إشعار' };

export function SmsSettingsPage() {
  const { can } = useAuth();
  const [status, setStatus] = useState<SmsStatus | ''>('');
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad(() => get<SmsPage>(`/admin/sms${qs({ status, page })}`), [status, page]);
  const [phone, setPhone] = useState('');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; error: string | null } | null>(null);
  const test = useAction();
  const act = useAction();
  const c = data?.config;
  const s = data?.last24h;

  return (
    <>
      <PageHeader title="الرسائل (SMS)" subtitle="مزود الرسائل وسجل الإرسال — نص الرسائل نفسه ما بيتخزنش (فيه أكواد وكلمات سر)" />
      <ErrorBox error={error ?? act.error} />
      {note && <div className="alert small" role="status">{note}</div>}
      {c && (
        <div className="grid-2">
          <Card title="المزود" actions={can('sms.manage') && !editing && <button className="btn ghost sm" onClick={() => setEditing(true)}>تعديل الإعدادات</button>}>
            {editing ? <ProviderForm c={c} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} /> : (
              <>
                <dl className="kv">
                  <dt>المزود</dt><dd><strong>{c.provider}</strong></dd>
                  <dt>اسم المرسل</dt><dd className="mono" dir="ltr">{c.senderId ?? '—'}</dd>
                  <dt>مفتاح الربط (API Token)</dt><dd>{c.tokenConfigured
                    ? <span className="pos"><Icon name="check" size={14} /> متسجل ومتشفر <span className="mono muted" dir="ltr">••••{c.tokenLast4}</span></span>
                    : <span className="neg">مش متسجل</span>}</dd>
                  <dt>عنوان الـ API</dt><dd className="mono small" dir="ltr">{c.baseUrl}</dd>
                  <dt>تقارير الوصول</dt><dd className="mono small" dir="ltr">{c.callbackBase}/…</dd>
                  <dt>آخر تعديل</dt><dd className="small">{c.source === 'panel' ? <>{c.updatedBy ?? '—'} — {date(c.updatedAt)}</> : <span className="muted">قيم افتراضية من إعدادات السيرفر</span>}</dd>
                </dl>
                {c.driver === 'console' && (
                  <div className="alert warn small" style={{ marginTop: 12 }}>
                    الرسائل مش بتتبعت فعليًا — بتتكتب في لوج السيرفر{c.demo ? ' وفي صفحة الرسائل التجريبية' : ''}.
                    {can('sms.manage') ? ' اضغط "تعديل الإعدادات" وفعّل SMSala.' : ''}
                  </div>
                )}
              </>
            )}
          </Card>
          <Card title="رسالة تجريبية">
            {can('sms.manage') ? (
              <form onSubmit={(e) => {
                e.preventDefault();
                setResult(null);
                void test.run(async () => { setResult(await post<{ ok: boolean; error: string | null }>('/admin/sms/test', { phone })); await reload(); });
              }}>
                <Field label="رقم الموبايل" hint="هتوصله على واتساب من حساب SMSala (Africala) كود تحقق تجريبي عشوائي مش بيستخدم في أي حاجة">
                  <input required dir="ltr" inputMode="tel" pattern="01[0125][0-9]{8}" maxLength={11} value={phone} onChange={(e) => setPhone(e.target.value)} />
                </Field>
                <ErrorBox error={test.error} />
                {result && <div className={`alert ${result.ok ? 'good' : 'bad'} small`} role="status">{result.ok ? 'اتبعتت — تابع حالتها في السجل تحت' : `فشل الإرسال: ${result.error}`}</div>}
                <button className="btn primary" disabled={test.busy}>{test.busy ? 'بيتبعت…' : 'إرسال'}</button>
              </form>
            ) : <p className="muted">إرسال رسالة تجريبية محتاج صلاحية إدارة الرسائل.</p>}
          </Card>
        </div>
      )}

      {s && (
        <div className="tiles">
          <div className="tile"><span className="muted small">رسائل آخر 24 ساعة</span><strong className="tile-value">{count(s.total)}</strong></div>
          <div className="tile"><span className="muted small">وصلت</span><strong className="tile-value">{count(s.byStatus.DELIVERED ?? 0)}</strong>
            <small className="muted">{s.deliveryRate == null ? '—' : `${(s.deliveryRate * 100).toFixed(1)}% من المبعوت`}</small></div>
          <div className="tile"><span className="muted small">مستنية تقرير وصول</span><strong className="tile-value">{count((s.byStatus.SUBMITTED ?? 0) + (s.byStatus.SENDING ?? 0))}</strong></div>
          <div className="tile"><span className="muted small">فشلت / ما وصلتش</span><strong className={`tile-value ${s.failed ? 'neg' : ''}`}>{count(s.failed)}</strong></div>
        </div>
      )}

      <Card title="سجل الإرسال" actions={
        <select className="auto" value={status} onChange={(e) => { setStatus(e.target.value as SmsStatus | ''); setPage(1); }} aria-label="فلترة بالحالة">
          <option value="">كل الحالات</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      }>
        {data?.items.length === 0 && <Empty>مفيش رسائل{c?.driver === 'console' ? ' — السجل بيتملى لما تشغّل مزود حقيقي' : ''}</Empty>}
        {!!data?.items.length && (
          <>
            <table className="table compact">
              <thead><tr><th>الوقت</th><th>النوع</th><th>الرقم</th><th>الحالة</th><th>رقم الرسالة عند المزود</th><th>زمن الإرسال</th><th></th></tr></thead>
              <tbody>
                {data.items.map((m) => {
                  const st = STATUS[m.status];
                  return (
                    <tr key={m.id}>
                      <td>{date(m.created_at)}</td>
                      <td>{PURPOSE[m.purpose] ?? m.purpose}{m.parts && m.parts > 1 ? <small className="muted"> ({m.parts} أجزاء)</small> : null}</td>
                      <td className="mono" dir="ltr">{m.phone_masked}</td>
                      <td><span className={`badge ${st.tone}`}><Icon name={st.icon} />{st.label}</span>{m.error && <><br /><small className="neg">{m.error}</small></>}</td>
                      <td className="mono small" dir="ltr">{m.provider_msg_id ?? '—'}</td>
                      <td>{m.latency_ms == null ? '—' : `${count(m.latency_ms)} م.ث`}</td>
                      <td>{m.provider_msg_id && (m.status === 'SUBMITTED' || m.status === 'UNKNOWN') && (
                        <button className="btn ghost sm" disabled={act.busy} onClick={() => void act.run(async () => {
                          const r = await post<{ status: string; raw: string | null }>(`/admin/sms/${m.id}/refresh`);
                          setNote(r.status === 'UNKNOWN' ? `SMSala لسه ما عندوش حالة للرسالة دي${r.raw ? ` (رد: ${r.raw})` : ''} — جرّب كمان شوية` : null);
                          await reload();
                        })}>
                          <Icon name="refresh" size={14} />تحديث
                        </button>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}

const BASE_URLS = ['https://api2.smsala.com', 'https://api.smsala.com'];

/** إعدادات المزود — التوكن بيتبعت للسيرفر ويتشفر هناك، وما بيرجعش للشاشة تاني أبدًا */
function ProviderForm({ c, onCancel, onSaved }: { c: SmsConfig; onCancel: () => void; onSaved: () => void }) {
  const [driver, setDriver] = useState<SmsConfig['driver']>(c.driver);
  const [senderId, setSenderId] = useState(c.senderId ?? '');
  const [baseUrl, setBaseUrl] = useState(c.baseUrl);
  const [token, setToken] = useState('');
  const { busy, error, run } = useAction();
  const urls = BASE_URLS.includes(c.baseUrl) ? BASE_URLS : [c.baseUrl, ...BASE_URLS];
  return (
    <form autoComplete="off" onSubmit={(e) => {
      e.preventDefault();
      if (driver === 'console' && c.driver === 'smsala' && !window.confirm('وقف الإرسال الحقيقي؟ الرسائل (أكواد التحقق وكلمات السر) مش هتوصل للتجار.')) return;
      void run(async () => {
        await put('/admin/sms/settings', { driver, senderId: senderId.trim() || null, baseUrl, ...(token.trim() ? { apiToken: token.trim() } : {}) });
        onSaved();
      });
    }}>
      <div className="seg-choice" role="radiogroup" aria-label="المزود">
        <label className={driver === 'smsala' ? 'on' : ''}><input type="radio" name="driver" checked={driver === 'smsala'} onChange={() => setDriver('smsala')} /> SMSala (إرسال حقيقي)</label>
        <label className={`${driver === 'console' ? 'on' : ''}${c.consoleAllowed ? '' : ' disabled'}`}>
          <input type="radio" name="driver" disabled={!c.consoleAllowed} checked={driver === 'console'} onChange={() => setDriver('console')} /> وضع التطوير (من غير إرسال)
        </label>
      </div>
      <Field label="اسم المرسل (Sender ID)" hint="الاسم المعتمد في حسابك على SMSala — حروف إنجليزي وأرقام لحد 11">
        <input dir="ltr" maxLength={11} pattern="[A-Za-z0-9 .\-]{2,11}" required={driver === 'smsala'} value={senderId} onChange={(e) => setSenderId(e.target.value)} />
      </Field>
      <Field label="مفتاح الربط (API Token)" hint={c.tokenConfigured ? 'سيبه فاضي عشان يفضل المفتاح الحالي' : 'من لوحة SMSala ← API'}>
        <input dir="ltr" type="password" autoComplete="new-password" spellCheck={false}
          placeholder={c.tokenConfigured ? `•••••••• (الحالي ينتهي بـ ${c.tokenLast4})` : ''}
          required={driver === 'smsala' && !c.tokenConfigured} value={token} onChange={(e) => setToken(e.target.value)} />
      </Field>
      <Field label="عنوان الـ API" hint="لو SMSala قالولك على عنوان تاني اختاره من هنا">
        <select dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}>{urls.map((u) => <option key={u} value={u}>{u}</option>)}</select>
      </Field>
      <p className="muted small">🔒 المفتاح بيتشفر في قاعدة البيانات وما بيظهرش تاني لأي حد. التعديل بيتسجل في سجل التدقيق. بعد الحفظ ابعت رسالة تجريبية.</p>
      <ErrorBox error={error} />
      <div className="row-actions">
        <button className="btn primary" disabled={busy}>{busy ? 'بيتحفظ…' : 'حفظ'}</button>
        <button type="button" className="btn ghost" onClick={onCancel}>إلغاء</button>
      </div>
    </form>
  );
}
