import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';

// ------------------------------------------------------------------ formatting
const egp = new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = new Intl.NumberFormat('ar-EG');
const dt = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });

/** المبالغ جاية من السيرفر بالقرش */
export const money = (piasters: number | null | undefined) => `${egp.format((piasters ?? 0) / 100)} ج.م`;
export const count = (n: number | null | undefined) => num.format(n ?? 0);
export const date = (d: string | Date | null | undefined) => (d ? dt.format(new Date(d)) : '—');
/** تحويل جنيه (من الفورم) لقرش بدون أخطاء الكسور العشرية */
export const toPiasters = (egpText: string) => {
  const m = egpText.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return NaN;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
};

// ------------------------------------------------------------------ status
const STATUS: Record<string, { label: string; tone: string }> = {
  SUCCESS: { label: 'ناجحة', tone: 'good' },
  FAILED: { label: 'فاشلة', tone: 'bad' },
  HELD: { label: 'محجوزة', tone: 'warn' },
  SENT: { label: 'مرسلة', tone: 'warn' },
  UNKNOWN: { label: 'قيد التأكيد', tone: 'warn' },
  MANUAL_REVIEW: { label: 'مراجعة يدوية', tone: 'bad' },
  REVERSED: { label: 'مسترجعة', tone: 'muted' },
  PENDING: { label: 'في الانتظار', tone: 'warn' },
  APPROVED: { label: 'تمت الموافقة', tone: 'good' },
  REJECTED: { label: 'مرفوض', tone: 'bad' },
  ACTIVE: { label: 'مفعّل', tone: 'good' },
  DISABLED: { label: 'موقوف', tone: 'muted' },
  SUSPENDED: { label: 'موقوف مؤقتًا', tone: 'bad' },
  CLOSED: { label: 'مقفول', tone: 'muted' },
  PENDING_KYC: { label: 'في انتظار المراجعة', tone: 'warn' },
  REVOKED: { label: 'ملغي', tone: 'muted' },
};

export function Badge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: 'muted' };
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

// ------------------------------------------------------------------ layout bits
export function PageHeader({ title, actions, subtitle }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      <div className="actions">{actions}</div>
    </div>
  );
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="card-head">
          {title && <h2>{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : 'حصل خطأ غير متوقع';
  const code = error instanceof ApiError ? error.code : '';
  return <div className="alert bad" role="alert">{msg}{code && <small> ({code})</small>}</div>;
}

export function Empty({ children = 'لا توجد بيانات' }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="إغلاق">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pager">
      <button className="btn ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>السابق</button>
      <span className="muted">صفحة {count(page)} من {count(pages)} — {count(total)} سجل</span>
      <button className="btn ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>التالي</button>
    </div>
  );
}

// ------------------------------------------------------------------ data hooks
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(loader, deps);
  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await load());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [load]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

/** زرار بينفذ action، بيمنع الضغط المزدوج، وبيعرض الخطأ */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}
