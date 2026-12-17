import { useState } from 'react';
import { get, patch, post, qs } from '../api/client';
import { ApiError } from '../api/client';
import { Icon } from '../components/Icon';
import { Card, Empty, ErrorBox, Field, Modal, PageHeader, Pager, count, date, useAction, useLoad } from '../components/ui';
import { GOVERNORATES } from './Agents';

type State = 'LIVE' | 'SCHEDULED' | 'ENDED' | 'OFF';
interface Announcement {
  id: number; title: string; body: string; level: 'INFO' | 'WARNING' | 'PROMO'; audience: 'ALL' | 'TIER' | 'GOVERNORATE' | 'AGENTS';
  tier_id: number | null; tier: string | null; governorate: string | null; starts_at: string; ends_at: string | null;
  is_active: boolean; created_at: string; created_by: string; reads: number; audienceSize: number; state: State;
}

const STATES: [State | '', string][] = [['', 'الكل'], ['LIVE', 'ظاهرة الآن'], ['SCHEDULED', 'مجدولة'], ['ENDED', 'انتهت'], ['OFF', 'متوقفة']];
const STATE_BADGE: Record<State, { label: string; tone: string }> = {
  LIVE: { label: 'ظاهرة الآن', tone: 'good' }, SCHEDULED: { label: 'مجدولة', tone: 'warn' }, ENDED: { label: 'انتهت', tone: 'muted' }, OFF: { label: 'متوقفة', tone: 'muted' },
};
const LEVELS: Record<Announcement['level'], string> = { INFO: 'معلومة', WARNING: 'تنبيه مهم', PROMO: 'عرض / ترويج' };

/** datetime-local بيشتغل بتوقيت جهاز الموظف — بنحوله لـ ISO قبل الإرسال */
const toIso = (v: string) => (v ? new Date(v).toISOString() : null);
const toLocalInput = (d: string | null) => {
  if (!d) return '';
  const x = new Date(d);
  return new Date(x.getTime() - x.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function AnnouncementsPage() {
  const [state, setState] = useState<State | ''>('');
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad(() => get<{ items: Announcement[]; total: number }>(`/admin/announcements${qs({ state, page })}`), [state, page]);
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  const act = useAction();

  const toggle = (a: Announcement) => {
    if (!window.confirm(a.is_active ? 'إيقاف الإعلان؟ هيختفي من تطبيق الوكلاء فورًا.' : 'تشغيل الإعلان تاني؟')) return;
    void act.run(async () => { await patch(`/admin/announcements/${a.id}`, { isActive: !a.is_active }); await reload(); });
  };

  return (
    <>
      <PageHeader title="الإعلانات" subtitle="رسائل بتظهر للوكلاء في التطبيق — للكل أو لشريحة أو محافظة أو وكلاء بعينهم"
        actions={<button className="btn primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} />إعلان جديد</button>} />
      <Card actions={
        <div className="tabs" role="tablist">
          {STATES.map(([k, l]) => <button key={k} role="tab" aria-selected={state === k} className={state === k ? 'on' : ''} onClick={() => { setState(k); setPage(1); }}>{l}</button>)}
        </div>
      }>
        <ErrorBox error={error ?? act.error} />
        {data?.items.length === 0 && <Empty>مفيش إعلانات</Empty>}
        {!!data?.items.length && (
          <>
            <table className="table">
              <thead><tr><th>الإعلان</th><th>الجمهور</th><th>المدة</th><th>اتقرا</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                {data.items.map((a) => {
                  const b = STATE_BADGE[a.state];
                  const pct = a.audienceSize ? Math.round((a.reads / a.audienceSize) * 100) : 0;
                  return (
                    <tr key={a.id}>
                      <td><span className={`chip ${a.level === 'WARNING' ? 'warn' : a.level === 'PROMO' ? 'accent' : ''}`}>{LEVELS[a.level]}</span> <strong>{a.title}</strong>
                        <br /><small className="muted clamp-2">{a.body}</small></td>
                      <td>{a.audience === 'ALL' ? 'كل الوكلاء' : a.audience === 'TIER' ? `شريحة ${a.tier}` : a.audience === 'GOVERNORATE' ? `محافظة ${a.governorate}` : 'وكلاء محددين'}
                        <br /><small className="muted">{count(a.audienceSize)} وكيل</small></td>
                      <td className="small">{date(a.starts_at)}<br /><span className="muted">{a.ends_at ? `لحد ${date(a.ends_at)}` : 'من غير نهاية'}</span></td>
                      <td>{count(a.reads)}<br /><small className="muted">{pct}%</small></td>
                      <td><span className={`badge ${b.tone}`}>{b.label}</span><br /><small className="muted">{a.created_by}</small></td>
                      <td className="row-actions">
                        <button className="btn ghost sm" onClick={() => setEditing(a)}>تعديل</button>
                        <button className="btn ghost sm" disabled={act.busy} onClick={() => toggle(a)}>{a.is_active ? 'إيقاف' : 'تشغيل'}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
      {editing && <AnnouncementModal a={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); }} />}
    </>
  );
}

function AnnouncementModal({ a, onClose, onDone }: { a?: Announcement; onClose: () => void; onDone: () => void }) {
  const tiers = useLoad(() => (a ? Promise.resolve(null) : get<{ items: { id: number; name_ar: string }[] }>('/admin/tiers')), []);
  const [f, setF] = useState({
    title: a?.title ?? '', body: a?.body ?? '', level: a?.level ?? 'INFO', audience: a?.audience ?? 'ALL',
    tierId: a?.tier_id ? String(a.tier_id) : '', governorate: a?.governorate ?? GOVERNORATES[0]!, codes: '',
    startsAt: toLocalInput(a?.starts_at ?? null), endsAt: toLocalInput(a?.ends_at ?? null),
  });
  const { busy, error, run } = useAction();
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const codes = f.codes.split(/[\s,،]+/).map((c) => c.trim()).filter(Boolean);
  const unknown = error instanceof ApiError && Array.isArray(error.details?.codes) ? (error.details.codes as string[]) : null;

  return (
    <Modal title={a ? 'تعديل إعلان' : 'إعلان جديد'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const common = { title: f.title, body: f.body, level: f.level, startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt) };
          if (a) await patch(`/admin/announcements/${a.id}`, common);
          else {
            await post('/admin/announcements', {
              ...common, startsAt: common.startsAt ?? undefined, audience: f.audience,
              ...(f.audience === 'TIER' ? { tierId: Number(f.tierId) } : {}),
              ...(f.audience === 'GOVERNORATE' ? { governorate: f.governorate } : {}),
              ...(f.audience === 'AGENTS' ? { agentCodes: codes } : {}),
            });
          }
          onDone();
        });
      }}>
        <Field label="العنوان"><input required minLength={3} maxLength={120} value={f.title} onChange={on('title')} /></Field>
        <Field label="النص"><textarea required minLength={3} maxLength={2000} rows={4} value={f.body} onChange={on('body')} /></Field>
        <div className="form-grid">
          <Field label="النوع">
            <select value={f.level} onChange={on('level')}>{Object.entries(LEVELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </Field>
          <Field label="الجمهور" hint={a ? 'الجمهور ما يتغيرش بعد النشر — اعمل إعلان جديد' : undefined}>
            <select value={f.audience} disabled={!!a} onChange={on('audience')}>
              <option value="ALL">كل الوكلاء</option><option value="TIER">شريحة عمولة</option>
              <option value="GOVERNORATE">محافظة</option><option value="AGENTS">وكلاء محددين</option>
            </select>
          </Field>
        </div>
        {!a && f.audience === 'TIER' && (
          <Field label="الشريحة"><select required value={f.tierId} onChange={on('tierId')}>
            <option value="" disabled>اختار…</option>
            {tiers.data?.items.map((t) => <option key={t.id} value={t.id}>{t.name_ar}</option>)}
          </select></Field>
        )}
        {!a && f.audience === 'GOVERNORATE' && (
          <Field label="المحافظة"><select value={f.governorate} onChange={on('governorate')}>{GOVERNORATES.map((g) => <option key={g}>{g}</option>)}</select></Field>
        )}
        {!a && f.audience === 'AGENTS' && (
          <Field label="أكواد الوكلاء" hint={`كود من 8 أرقام — افصل بمسافة أو فاصلة أو سطر جديد (${codes.length} كود، أقصى 500)`}>
            <textarea dir="ltr" rows={3} required value={f.codes} onChange={on('codes')} placeholder="10000001, 10000002" />
          </Field>
        )}
        <div className="form-grid">
          <Field label="يبدأ" hint="فاضي = دلوقتي"><input type="datetime-local" value={f.startsAt} onChange={on('startsAt')} /></Field>
          <Field label="ينتهي" hint="فاضي = من غير نهاية"><input type="datetime-local" value={f.endsAt} min={f.startsAt || undefined} onChange={on('endsAt')} /></Field>
        </div>
        <ErrorBox error={error} />
        {unknown && <p className="small neg mono" dir="ltr">{unknown.join(', ')}</p>}
        <button className="btn primary" disabled={busy}>{a ? 'حفظ' : 'نشر'}</button>
      </form>
    </Modal>
  );
}
