import { useState } from 'react';
import { get, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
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
        <ChangePasswordCard />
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
