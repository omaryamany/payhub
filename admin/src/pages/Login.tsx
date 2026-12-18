import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { InstallApp } from '../components/InstallApp';
import { ErrorBox, Field, useAction } from '../components/ui';

/** الجانب الغامق في شاشة الدخول — بيفكّر الموظف هو بيدخل على إيه */
function LoginSide() {
  return (
    <aside className="login-side">
      <div className="brand"><span className="brand-mark"><Icon name="bolt" size={18} /></span>PayHub</div>
      <h1>كل جنيه في المنظومة متسجّل، ومتوازن، وليه صاحب.</h1>
      <ul>
        <li><Icon name="shield" />دخول بكلمة سر، وكود تحقق من موبايلك لو فعّلته</li>
        <li><Icon name="users" />أي حركة فلوس محتاجة موافقة شخصين</li>
        <li><Icon name="book" />كل قرار بيتسجّل في سجل تدقيق ما يتعدلش</li>
      </ul>
    </aside>
  );
}

type Step =
  | { kind: 'password' }
  | { kind: 'totp'; mfaToken: string }
  | { kind: 'setup'; mfaToken: string; otpauthUrl: string; secret: string };

type LoginRes =
  | { next: 'DONE'; accessToken: string }
  | { next: 'TOTP' | 'TOTP_SETUP'; mfaToken: string; otpauthUrl?: string; secret?: string };

export function LoginPage() {
  const { completeLogin } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [qr, setQr] = useState('');
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (step.kind === 'setup') void QRCode.toDataURL(step.otpauthUrl, { margin: 1, width: 220 }).then(setQr);
  }, [step]);

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await post<LoginRes>('/admin/auth/login', { email, password });
      setPassword(''); // ما نسيبش كلمة السر في الذاكرة
      if (r.next === 'DONE') return completeLogin(r.accessToken); // التحقق الثنائي مش مفعّل للحساب ده
      setStep(r.next === 'TOTP_SETUP'
        ? { kind: 'setup', mfaToken: r.mfaToken, otpauthUrl: r.otpauthUrl!, secret: r.secret! }
        : { kind: 'totp', mfaToken: r.mfaToken });
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (step.kind === 'password') return;
    void run(async () => {
      const path = step.kind === 'setup' ? '/admin/auth/totp/setup' : '/admin/auth/totp/verify';
      const r = await post<{ accessToken: string }>(path, { mfaToken: step.mfaToken, code });
      await completeLogin(r.accessToken);
    });
  };

  return (
    <div className="login-wrap">
      <LoginSide />
      <div className="login-main">
      <div className="login-card">
        <h2>{step.kind === 'password' ? 'دخول لوحة الإدارة' : step.kind === 'setup' ? 'فعّل التحقق الثنائي' : 'كود التحقق'}</h2>
        <p className="muted">{step.kind === 'password' ? 'ادخل ببريد الشغل وكلمة السر.' : 'خطوة تانية عشان نتأكد إنه إنت.'}</p>

        {step.kind === 'password' && (
          <form onSubmit={submitPassword}>
            <Field label="البريد الإلكتروني">
              <input type="email" dir="ltr" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="كلمة السر">
              <input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <ErrorBox error={error} />
            <button className="btn primary lg wide" disabled={busy}>{busy ? 'جاري التحقق…' : 'متابعة'}</button>
          </form>
        )}

        {step.kind !== 'password' && (
          <form onSubmit={submitCode}>
            {step.kind === 'setup' ? (
              <div className="setup-2fa">
                <ol>
                  <li>نزّل تطبيق Google Authenticator أو Microsoft Authenticator</li>
                  <li>امسح الكود ده من التطبيق</li>
                  <li>اكتب الكود المكون من 6 أرقام</li>
                </ol>
                {qr && <img src={qr} alt="QR code" className="qr" />}
                <details>
                  <summary>مش قادر تمسح؟ أدخل المفتاح يدويًا</summary>
                  <code dir="ltr" className="secret">{step.secret}</code>
                </details>
              </div>
            ) : (
              <p>اكتب الكود من تطبيق التحقق (Authenticator)</p>
            )}
            <Field label="كود التحقق">
              <input
                inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus
                dir="ltr" className="otp" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
            <ErrorBox error={error} />
            <button className="btn primary lg wide" disabled={busy || code.length !== 6}>{busy ? 'جاري التحقق…' : 'دخول'}</button>
            <button type="button" className="btn ghost wide" onClick={() => { setStep({ kind: 'password' }); setCode(''); }}>رجوع</button>
          </form>
        )}
      </div>
      <div className="login-install"><InstallApp className="btn ghost sm" /></div>
      </div>
    </div>
  );
}

export function ChangePasswordPage() {
  const { reload, logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const { busy, error, run, setError } = useAction();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError(new Error('mismatch'));
    void run(async () => {
      await post('/admin/auth/change-password', { currentPassword: current, newPassword: next });
      // السيرفر بيلغي كل الجلسات بعد تغيير كلمة السر → لازم دخول من جديد
      await logout();
      await reload().catch(() => undefined);
    });
  };

  return (
    <div className="login-wrap">
      <LoginSide />
      <div className="login-main">
      <form className="login-card" onSubmit={submit}>
        <h2>غيّر كلمة السر المؤقتة</h2>
        <p className="muted">12 حرف على الأقل، فيها حروف وأرقام. بعد التغيير هتدخل من جديد.</p>
        <Field label="كلمة السر الحالية"><input type="password" dir="ltr" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="كلمة السر الجديدة"><input type="password" dir="ltr" autoComplete="new-password" minLength={12} required value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label="تأكيد كلمة السر"><input type="password" dir="ltr" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {error instanceof Error && error.message === 'mismatch' ? <div className="alert bad">كلمتين السر مش متطابقين</div> : <ErrorBox error={error} />}
        <button className="btn primary lg wide" disabled={busy}>حفظ</button>
      </form>
      </div>
    </div>
  );
}
