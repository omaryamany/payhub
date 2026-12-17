import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { Icon, type IconName } from './Icon';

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
const STATUS: Record<string, { label: string; tone: string; icon?: IconName }> = {
  SUCCESS: { label: 'نجحت', tone: 'good', icon: 'check' },
  FAILED: { label: 'فشلت · اترد المبلغ', tone: 'muted', icon: 'undo' },
  HELD: { label: 'محجوزة', tone: 'warn', icon: 'clock' },
  SENT: { label: 'اتبعتت للمزود', tone: 'warn', icon: 'clock' },
  UNKNOWN: { label: 'قيد التأكيد', tone: 'warn', icon: 'clock' },
  MANUAL_REVIEW: { label: 'محتاجة حل يدوي', tone: 'bad', icon: 'flag' },
  REVERSED: { label: 'مسترجعة', tone: 'muted', icon: 'undo' },
  PENDING: { label: 'في الانتظار', tone: 'warn', icon: 'clock' },
  APPROVED: { label: 'اتوافق عليه', tone: 'good', icon: 'check' },
  REJECTED: { label: 'مرفوض', tone: 'bad', icon: 'close' },
  ACTIVE: { label: 'نشط', tone: 'good' },
  DISABLED: { label: 'موقوف', tone: 'muted' },
  SUSPENDED: { label: 'موقوف مؤقتًا', tone: 'bad' },
  CLOSED: { label: 'مقفول', tone: 'muted' },
  PENDING_KYC: { label: 'مستني مراجعة البيانات', tone: 'warn' },
  REVOKED: { label: 'ملغي', tone: 'muted' },
  LOW: { label: 'رصيد قليل', tone: 'bad', icon: 'flag' },
  // الشكاوى
  OPEN: { label: 'جديدة', tone: 'bad', icon: 'flag' },
  INVESTIGATING: { label: 'تحت التحقيق', tone: 'warn', icon: 'search' },
  REFUND_PENDING: { label: 'رد مبلغ مستني موافقة', tone: 'warn', icon: 'clock' },
  RESOLVED: { label: 'اتحلت', tone: 'good', icon: 'check' },
  // المطابقة والمخاطر
  MATCHED: { label: 'مطابق', tone: 'good', icon: 'check' },
  MISMATCHES: { label: 'فيه اختلافات', tone: 'bad', icon: 'flag' },
  RUNNING: { label: 'شغالة', tone: 'warn', icon: 'clock' },
  BLOCK: { label: 'اتمنعت', tone: 'bad', icon: 'ban' },
  FLAG: { label: 'تنبيه', tone: 'warn', icon: 'flag' },
};

export const statusLabel = (status: string) => STATUS[status]?.label ?? status;
export const statusTone = (status: string) => STATUS[status]?.tone ?? 'muted';

export function Badge({ status, large }: { status: string; large?: boolean }) {
  const s = STATUS[status] ?? { label: status, tone: 'muted' };
  return <span className={`badge ${s.tone}${large ? ' lg' : ''}`}>{s.icon && <Icon name={s.icon} />}{s.label}</span>;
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

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="back-link"><Icon name="chevron" size={16} />{children}</Link>;
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : 'حصل خطأ غير متوقع';
  const code = error instanceof ApiError ? error.code : '';
  return <div className="alert bad" role="alert"><Icon name="alert" /><span>{msg}{code && <small> ({code})</small>}</span></div>;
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
          <button className="icon-btn" onClick={onClose} aria-label="إغلاق"><Icon name="close" /></button>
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
