import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { get, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { Card, ErrorBox, Field, PageHeader, date, useAction, useLoad } from '../components/ui';

interface Session { id: number; ip: string | null; userAgent: string | null; startedAt: string; lastActive: string; expiresAt: string; current: boolean }

/** وصف مختصر للمتصفح من الـ user-agent (للعرض بس) */
function describeAgent(ua: string | null) {
  if (!ua) return 'جهاز غير معروف';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'متصفح';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' على ');
}

export function MyAccountPage() {
  const { me } = useAuth();
  const sessions = useLoad(() => get<{ items: Session[] }>('/admin/me/sessions'), []);
  const act = useAction();
  const others = sessions.data?.items.filter((s) => !s.current).length ?? 0;

  return (
    <>
      <PageHeader title="حسابي" subtitle={`${me?.full_name ?? ''} — ${me?.role_name ?? ''}`} />
      <div className="grid-2">
        <Card title="الأجهزة المتصلة" actions={others > 0 && (
          <button className="btn sm ghost danger-text" disabled={act.busy} onClick={() => {
            if (window.confirm(`تسجيل خروج من ${others} جهاز تاني؟`)) void act.run(async () => { await post('/admin/me/sessions/revoke-others'); await sessions.reload(); });
          }}>خروج من كل الأجهزة التانية</button>
        )}>
          <ErrorBox error={sessions.error ?? act.error} />
          {sessions.data?.items.map((s) => (
            <div key={s.id} className="session-row">
              <div>
                <strong>{describeAgent(s.userAgent)}</strong> {s.current && <span className="badge good">الجهاز ده</span>}
                <br /><small className="muted"><span dir="ltr">{s.ip ?? '—'}</span> • دخول {date(s.startedAt)} • آخر نشاط {date(s.lastActive)}</small>
              </div>
              {!s.current && (
                <button className="btn sm ghost" disabled={act.busy} onClick={() => void act.run(async () => { await post(`/admin/me/sessions/${s.id}/revoke`); await sessions.reload(); })}>خروج</button>
              )}
            </div>
          ))}
          <p className="muted small">لو شفت جهاز مش بتاعك: اعمله خروج فورًا وغيّر كلمة السر.</p>
        </Card>
        <div>
          <TwoFactorCard />
          <ChangePasswordCard />
        </div>
      </div>
    </>
  );
}

function ChangePasswordCard() {
  const { logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, run, setError } = useAction();
  return (
    <Card title="تغيير كلمة السر">
      <form onSubmit={(e) => {
        e.preventDefault();
        if (next !== confirm) return setError(new Error('mismatch'));
        if (!window.confirm('بعد التغيير هيتعمل خروج من كل الأجهزة وهتدخل من جديد. متأكد؟')) return;
        void run(async () => {
          await post('/admin/auth/change-password', { currentPassword: current, newPassword: next });
          await logout();
        });
      }}>
        <Field label="كلمة السر الحالية"><input type="password" dir="ltr" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="كلمة السر الجديدة" hint="12 حرف على الأقل، فيها حروف وأرقام"><input type="password" dir="ltr" autoComplete="new-password" minLength={12} required value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label="تأكيد كلمة السر"><input type="password" dir="ltr" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {error instanceof Error && error.message === 'mismatch' ? <div className="alert bad">كلمتين السر مش متطابقين</div> : <ErrorBox error={error} />}
        <button className="btn primary" disabled={busy}>تغيير</button>
      </form>
    </Card>
  );
}

/** التحقق الثنائي (Google / Microsoft Authenticator) — اختياري لكل موظف */
function TwoFactorCard() {
  const { me, reload } = useAuth();
  const [setup, setSetup] = useState<{ otpauthUrl: string; secret: string } | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run, setError } = useAction();
  useEffect(() => { if (setup) void QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 }).then(setQr); }, [setup]);
  if (!me) return null;
  const reset = () => { setSetup(null); setDisabling(false); setCode(''); setPassword(''); setQr(''); setError(null); };

  return (
    <Card title="كود التحقق عند الدخول">
      <p className="tf-status">
        {me.totp_enabled
          ? <span className="badge good"><Icon name="check" />مفعّل</span>
          : <span className="badge muted">مش مفعّل</span>}
        <span className="muted small">
          {me.totp_enabled ? 'كل دخول محتاج كلمة السر + كود من تطبيق الموبايل.' : 'الدخول دلوقتي بكلمة السر بس.'}
        </span>
      </p>

      {!me.totp_enabled && !setup && (
        <>
          <p className="muted small">مستحسن جدًا: لو كلمة السر اتسربت، محدش هيقدر يدخل من غير موبايلك.</p>
          <button className="btn primary" disabled={busy} onClick={() => void run(async () => setSetup(await post<{ otpauthUrl: string; secret: string }>('/admin/auth/2fa/start')))}>
            <Icon name="shield" size={16} />تفعيل كود التحقق
          </button>
        </>
      )}

      {setup && (
        <form onSubmit={(e) => {
          e.preventDefault();
          void run(async () => { await post('/admin/auth/2fa/enable', { code }); reset(); await reload(); });
        }}>
          <p className="small">افتح Google Authenticator أو Microsoft Authenticator وامسح الكود ده:</p>
          {qr && <img className="qr" src={qr} alt="QR لإضافة الحساب في تطبيق التحقق" width={200} height={200} />}
          <p className="muted small">مش عارف تمسح؟ اكتب المفتاح ده يدوي: <code dir="ltr" className="secret">{setup.secret}</code></p>
          <Field label="اكتب الكود اللي ظاهر في التطبيق">
            <input className="otp" dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <ErrorBox error={error} />
          <div className="actions">
            <button className="btn primary" disabled={busy || code.length !== 6}>تأكيد وتفعيل</button>
            <button type="button" className="btn ghost" onClick={reset}>إلغاء</button>
          </div>
        </form>
      )}

      {me.totp_enabled && !me.two_factor_required && !disabling && (
        <button className="btn ghost danger-text" onClick={() => setDisabling(true)}>إيقاف كود التحقق</button>
      )}
      {me.totp_enabled && me.two_factor_required && <p className="muted small">كود التحقق إلزامي على كل الموظفين في النظام ده.</p>}

      {disabling && (
        <form onSubmit={(e) => {
          e.preventDefault();
          void run(async () => { await post('/admin/auth/2fa/disable', { password, code }); reset(); await reload(); });
        }}>
          <div className="alert warn"><Icon name="alert" /><span>بعد الإيقاف أي حد معاه كلمة السر هيقدر يدخل على حسابك.</span></div>
          <Field label="كلمة السر"><input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="كود من التطبيق"><input className="otp" dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          <ErrorBox error={error} />
          <div className="actions">
            <button className="btn danger" disabled={busy || code.length !== 6}>إيقاف</button>
            <button type="button" className="btn ghost" onClick={reset}>إلغاء</button>
          </div>
        </form>
      )}
      {!setup && !disabling && <ErrorBox error={error} />}
    </Card>
  );
}
