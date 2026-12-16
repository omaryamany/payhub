import { useState } from 'react';
import { get, patch, post, put } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Badge, Card, Empty, ErrorBox, Field, Modal, PageHeader, count, money, toPiasters, useAction, useLoad } from '../components/ui';

interface Route { id: number; provider_id: number; provider: string; provider_service_code: string; commission_bp: number; commission_fixed: number; priority: number; status: string }
interface Service {
  id: number; code: string; name_ar: string; name_en: string; kind: 'TOPUP' | 'BILL' | 'VOUCHER'; requires_inquiry: boolean;
  input_label_ar: string; input_regex: string; min_amount: number; max_amount: number; customer_fee: number; status: string;
  sort_order: number; category_id: number; category: string;
  providers: Route[];
  tiers: { tier_id: number; tier: string; agent_bp: number; agent_fixed: number }[];
}
interface Category { id: number; code: string; name_ar: string; name_en: string; icon: string | null; sort_order: number; is_active: boolean; services: number }
interface Provider { id: number; name: string; code: string; status: string }
interface Tier { id: number; name_ar: string }

const KIND: Record<string, string> = { TOPUP: 'شحن رصيد', BILL: 'فاتورة', VOUCHER: 'كارت/قسيمة' };
const pct = (bp: number) => `${(bp / 100).toFixed(2)}%`;
const commission = (bp: number, fixed: number) => [bp ? pct(bp) : '', fixed ? money(fixed) : ''].filter(Boolean).join(' + ') || '—';
const egpText = (p: number) => (p / 100).toFixed(2).replace(/\.00$/, '');

export function ServicesPage() {
  const { can } = useAuth();
  const manage = can('services.manage');
  const services = useLoad(() => get<Service[]>('/admin/services'), []);
  const cats = useLoad(() => get<Category[]>('/admin/catalog/categories'), []);
  const [filter, setFilter] = useState<number | 'ALL'>('ALL');
  const [modal, setModal] = useState<
    | { kind: 'service'; s?: Service } | { kind: 'route'; s: Service; r?: Route } | { kind: 'tier'; s: Service; tierId?: number }
    | { kind: 'category'; c?: Category } | null
  >(null);
  const act = useAction();
  const reload = () => { void services.reload(); void cats.reload(); };
  const list = services.data?.filter((s) => filter === 'ALL' || s.category_id === filter) ?? [];

  return (
    <>
      <PageHeader title="الخدمات والعمولات" subtitle="الأقسام، الخدمات، ربط كل خدمة بالمزودين، وعمولة كل شريحة وكلاء"
        actions={manage && <>
          <button className="btn" onClick={() => setModal({ kind: 'category' })}>＋ قسم</button>
          <button className="btn primary" onClick={() => setModal({ kind: 'service' })}>＋ خدمة</button>
        </>} />
      <ErrorBox error={services.error ?? cats.error ?? act.error} />

      <Card title="الأقسام">
        <div className="chips">
          <button className={`btn sm ${filter === 'ALL' ? 'primary' : 'ghost'}`} onClick={() => setFilter('ALL')}>الكل ({count(services.data?.length)})</button>
          {cats.data?.map((c) => (
            <span key={c.id} className="chip">
              <button className={`link ${filter === c.id ? 'strong' : ''}`} onClick={() => setFilter(c.id)}>{c.name_ar} ({count(c.services)})</button>
              {!c.is_active && <Badge status="DISABLED" />}
              {manage && <button className="link small" onClick={() => setModal({ kind: 'category', c })} aria-label={`تعديل ${c.name_ar}`}>✎</button>}
            </span>
          ))}
        </div>
      </Card>

      <Card>
        {list.length === 0 && <Empty>لا توجد خدمات</Empty>}
        {list.length > 0 && (
          <table className="table">
            <thead><tr><th>الخدمة</th><th>الحدود والرسوم</th><th>المزودين (عمولتنا)</th><th>عمولة الوكيل</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {list.map((s) => {
                const activeRoutes = s.providers.filter((p) => p.status === 'ACTIVE');
                return (
                  <tr key={s.id}>
                    <td>
                      {s.name_ar}<br />
                      <small className="muted"><span className="mono">{s.code}</span> • {KIND[s.kind]}{s.requires_inquiry && ' • استعلام'} • {s.category}</small>
                    </td>
                    <td className="small">{money(s.min_amount)} — {money(s.max_amount)}<br /><span className="muted">رسوم العميل: {money(s.customer_fee)}</span></td>
                    <td className="small">
                      {s.providers.length === 0 && <span className="neg">⚑ مش مربوطة بأي مزود</span>}
                      {s.providers.map((p) => (
                        <div key={p.id}>
                          <span className={p.status === 'ACTIVE' ? '' : 'muted'}>{p.priority}. {p.provider}: {commission(p.commission_bp, p.commission_fixed)}</span>
                          {p.status !== 'ACTIVE' && ' (موقوف)'}{' '}
                          {manage && <button className="link" onClick={() => setModal({ kind: 'route', s, r: p })}>تعديل</button>}
                        </div>
                      ))}
                      {manage && <button className="link" onClick={() => setModal({ kind: 'route', s })}>＋ ربط مزود</button>}
                    </td>
                    <td className="small">
                      {s.tiers.map((t) => (
                        <div key={t.tier_id}>
                          {t.tier}: {commission(t.agent_bp, t.agent_fixed)}{' '}
                          {manage && <button className="link" onClick={() => setModal({ kind: 'tier', s, tierId: t.tier_id })}>تعديل</button>}
                        </div>
                      ))}
                      {manage && <button className="link" onClick={() => setModal({ kind: 'tier', s })}>＋ شريحة</button>}
                    </td>
                    <td><Badge status={s.status} />{s.status === 'ACTIVE' && activeRoutes.length === 0 && <><br /><small className="neg">مش ظاهرة للوكلاء</small></>}</td>
                    <td className="row-actions">
                      {manage && <>
                        <button className="btn sm ghost" onClick={() => setModal({ kind: 'service', s })}>تعديل</button>
                        <button className="btn sm ghost" disabled={act.busy} onClick={() => void act.run(async () => {
                          await patch(`/admin/catalog/services/${s.id}`, { status: s.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }); reload();
                        })}>{s.status === 'ACTIVE' ? 'إيقاف' : 'تشغيل'}</button>
                      </>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>

      {modal?.kind === 'service' && cats.data && <ServiceModal s={modal.s} categories={cats.data} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal?.kind === 'route' && <RouteModal s={modal.s} r={modal.r} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal?.kind === 'tier' && <TierModal s={modal.s} tierId={modal.tierId} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal?.kind === 'category' && <CategoryModal c={modal.c} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    </>
  );
}

// ---------------------------------------------------------------- service form
const REGEX_PRESETS: [string, string][] = [
  ['موبايل فودافون', '^010[0-9]{8}$'], ['موبايل اتصالات', '^011[0-9]{8}$'], ['موبايل أورنج', '^012[0-9]{8}$'],
  ['موبايل وي', '^015[0-9]{8}$'], ['أي موبايل مصري', '^01[0125][0-9]{8}$'], ['تليفون أرضي', '^0[2-9][0-9]{7,8}$'], ['رقم حساب 8-16', '^[0-9]{8,16}$'],
];

function ServiceModal({ s, categories, onClose, onDone }: { s?: Service; categories: Category[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    code: s?.code ?? '', categoryId: String(s?.category_id ?? categories[0]?.id ?? ''), nameAr: s?.name_ar ?? '', nameEn: s?.name_en ?? '',
    kind: s?.kind ?? 'TOPUP', requiresInquiry: s?.requires_inquiry ?? false, inputLabelAr: s?.input_label_ar ?? 'رقم الموبايل',
    inputRegex: s?.input_regex ?? '^01[0125][0-9]{8}$', min: s ? egpText(s.min_amount) : '5', max: s ? egpText(s.max_amount) : '1000',
    fee: s ? egpText(s.customer_fee) : '0', sortOrder: String(s?.sort_order ?? 100),
  });
  const [sample, setSample] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, error, run, setError } = useAction();
  let sampleOk: boolean | null = null;
  try { sampleOk = sample ? new RegExp(f.inputRegex).test(sample) : null; } catch { sampleOk = false; }

  return (
    <Modal title={s ? `تعديل ${s.name_ar}` : 'خدمة جديدة'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const min = toPiasters(f.min), max = toPiasters(f.max), fee = toPiasters(f.fee || '0');
        if (![min, max, fee].every(Number.isFinite)) return setError(new Error('مبالغ غير صحيحة'));
        const body = {
          categoryId: Number(f.categoryId), nameAr: f.nameAr.trim(), nameEn: f.nameEn.trim(), requiresInquiry: f.requiresInquiry,
          inputLabelAr: f.inputLabelAr.trim(), inputRegex: f.inputRegex.trim(), minAmount: min, maxAmount: max, customerFee: fee, sortOrder: Number(f.sortOrder),
        };
        void run(async () => {
          if (s) await patch(`/admin/catalog/services/${s.id}`, body);
          else await post('/admin/catalog/services', { ...body, code: f.code.trim().toUpperCase(), kind: f.kind });
          onDone();
        });
      }}>
        <div className="form-grid">
          {!s && <Field label="الكود" hint="إنجليزي كبير وأرقام و _ — مش هيتغير بعد كده"><input dir="ltr" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>}
          {!s && (
            <Field label="النوع">
              <select value={f.kind} onChange={set('kind')}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            </Field>
          )}
          <Field label="الاسم بالعربي"><input required value={f.nameAr} onChange={set('nameAr')} /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" required value={f.nameEn} onChange={set('nameEn')} /></Field>
          <Field label="القسم">
            <select value={f.categoryId} onChange={set('categoryId')}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name_ar}</option>)}</select>
          </Field>
          <Field label="الترتيب"><input dir="ltr" inputMode="numeric" value={f.sortOrder} onChange={set('sortOrder')} /></Field>
          <Field label="أقل مبلغ (ج)"><input dir="ltr" inputMode="decimal" required value={f.min} onChange={set('min')} /></Field>
          <Field label="أكبر مبلغ (ج)"><input dir="ltr" inputMode="decimal" required value={f.max} onChange={set('max')} /></Field>
          <Field label="رسوم على العميل (ج)"><input dir="ltr" inputMode="decimal" value={f.fee} onChange={set('fee')} /></Field>
          <Field label="عنوان خانة الإدخال"><input required value={f.inputLabelAr} onChange={set('inputLabelAr')} /></Field>
          <div className="span-2">
            <Field label="صيغة الرقم المقبول" hint="تبدأ بـ ^ وتنتهي بـ $ — مسموح [0-9] و{min,max} بس (من غير + أو *)">
              <input dir="ltr" className="mono" required value={f.inputRegex} onChange={set('inputRegex')} />
            </Field>
            <div className="chips" style={{ marginBottom: 12 }}>
              {REGEX_PRESETS.map(([l, r]) => <button type="button" key={r} className="chip link" onClick={() => setF({ ...f, inputRegex: r })}>{l}</button>)}
            </div>
            <Field label="جرّب رقم">
              <input dir="ltr" value={sample} onChange={(e) => setSample(e.target.value)} placeholder="01012345678" />
            </Field>
            {sampleOk !== null && <p className={sampleOk ? 'pos small' : 'neg small'}>{sampleOk ? '✓ الرقم مقبول' : '✕ الرقم مش مطابق للصيغة'}</p>}
          </div>
        </div>
        <label className="check"><input type="checkbox" checked={f.requiresInquiry} onChange={(e) => setF({ ...f, requiresInquiry: e.target.checked })} /> لازم استعلام قبل الدفع (للفواتير)</label>
        {!s && <p className="muted small">الخدمة الجديدة بتبدأ موقوفة — اربطها بمزود وحدد عمولات الشرائح وبعدين شغّلها.</p>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>{s ? 'حفظ' : 'إضافة'}</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- routing
function RouteModal({ s, r, onClose, onDone }: { s: Service; r?: Route; onClose: () => void; onDone: () => void }) {
  const providers = useLoad(() => get<Provider[]>('/admin/providers'), []);
  const [providerId, setProviderId] = useState(String(r?.provider_id ?? ''));
  const [code, setCode] = useState(r?.provider_service_code ?? '');
  const [bp, setBp] = useState(r ? String(r.commission_bp / 100) : '0');
  const [fixed, setFixed] = useState(r ? egpText(r.commission_fixed) : '0');
  const [priority, setPriority] = useState(String(r?.priority ?? 100));
  const [active, setActive] = useState(r ? r.status === 'ACTIVE' : true);
  const { busy, error, run } = useAction();
  const maxTier = s.tiers.reduce((m, t) => Math.max(m, t.agent_bp), 0);
  const free = providers.data?.filter((p) => p.id === r?.provider_id || !s.providers.some((x) => x.provider_id === p.id)) ?? [];
  return (
    <Modal title={`ربط ${s.name_ar} بمزود`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await put(`/admin/catalog/services/${s.id}/routes`, {
            providerId: Number(providerId), providerServiceCode: code.trim(), commissionBp: Math.round(Number(bp) * 100),
            commissionFixed: toPiasters(fixed || '0'), priority: Number(priority), status: active ? 'ACTIVE' : 'DISABLED',
          });
          onDone();
        });
      }}>
        <ErrorBox error={providers.error} />
        <Field label="المزود">
          <select required value={providerId} disabled={!!r} onChange={(e) => setProviderId(e.target.value)}>
            <option value="" disabled>اختار…</option>
            {free.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code}){p.status !== 'ACTIVE' ? ' — موقوف' : ''}</option>)}
          </select>
        </Field>
        <Field label="كود الخدمة عند المزود" hint="زي ما هو في الـ API بتاعه"><input dir="ltr" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
        <div className="form-grid">
          <Field label="عمولتنا (%)"><input dir="ltr" inputMode="decimal" value={bp} onChange={(e) => setBp(e.target.value)} /></Field>
          <Field label="عمولتنا الثابتة (ج)"><input dir="ltr" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} /></Field>
          <Field label="الأولوية" hint="الأقل بيتجرب الأول، والباقي احتياطي"><input dir="ltr" inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> الربط شغال</label>
        {maxTier > 0 && <p className="muted small">أعلى عمولة شريحة وكلاء على الخدمة دي: {pct(maxTier)} — عمولتنا لازم تبقى أكبر منها أو مساوية.</p>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- tiers
function TierModal({ s, tierId, onClose, onDone }: { s: Service; tierId?: number; onClose: () => void; onDone: () => void }) {
  const tiers = useLoad(() => get<Tier[]>('/admin/agents/tiers'), []);
  const t = s.tiers.find((x) => x.tier_id === tierId);
  const [tier, setTier] = useState(String(tierId ?? ''));
  const [bp, setBp] = useState(t ? String(t.agent_bp / 100) : '0');
  const [fixed, setFixed] = useState(t ? egpText(t.agent_fixed) : '0');
  const { busy, error, run } = useAction();
  const available = tiers.data?.filter((x) => x.id === tierId || !s.tiers.some((y) => y.tier_id === x.id)) ?? [];
  return (
    <Modal title={`عمولة الوكيل — ${s.name_ar}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await put(`/admin/services/${s.id}/tier-commission`, { tierId: Number(tier), agentBp: Math.round(Number(bp) * 100), agentFixed: toPiasters(fixed || '0') });
          onDone();
        });
      }}>
        <Field label="الشريحة">
          <select required value={tier} disabled={tierId != null} onChange={(e) => setTier(e.target.value)}>
            <option value="" disabled>اختار…</option>
            {available.map((x) => <option key={x.id} value={x.id}>{x.name_ar}</option>)}
          </select>
        </Field>
        <div className="form-grid">
          <Field label="نسبة (%)"><input dir="ltr" inputMode="decimal" value={bp} onChange={(e) => setBp(e.target.value)} /></Field>
          <Field label="مبلغ ثابت (ج)"><input dir="ltr" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} /></Field>
        </div>
        <p className="muted small">عمولتنا من المزودين: {s.providers.filter((p) => p.status === 'ACTIVE').map((p) => `${p.provider} ${commission(p.commission_bp, p.commission_fixed)}`).join(' / ') || '—'}</p>
        <ErrorBox error={error ?? tiers.error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- categories
function CategoryModal({ c, onClose, onDone }: { c?: Category; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState(c?.code ?? '');
  const [nameAr, setNameAr] = useState(c?.name_ar ?? '');
  const [nameEn, setNameEn] = useState(c?.name_en ?? '');
  const [icon, setIcon] = useState(c?.icon ?? '');
  const [sortOrder, setSortOrder] = useState(String(c?.sort_order ?? 100));
  const [active, setActive] = useState(c?.is_active ?? true);
  const { busy, error, run } = useAction();
  return (
    <Modal title={c ? `تعديل قسم ${c.name_ar}` : 'قسم جديد'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const body = { nameAr: nameAr.trim(), nameEn: nameEn.trim(), sortOrder: Number(sortOrder) };
          if (c) await patch(`/admin/catalog/categories/${c.id}`, { ...body, icon: icon.trim() || null, isActive: active });
          else await post('/admin/catalog/categories', { ...body, code: code.trim().toUpperCase(), icon: icon.trim() || undefined });
          onDone();
        });
      }}>
        {!c && <Field label="الكود"><input dir="ltr" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>}
        <div className="form-grid">
          <Field label="الاسم بالعربي"><input required value={nameAr} onChange={(e) => setNameAr(e.target.value)} /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} /></Field>
          <Field label="الأيقونة" hint="اسم أيقونة في التطبيق، مثلاً phone أو bolt"><input dir="ltr" value={icon} onChange={(e) => setIcon(e.target.value.toLowerCase())} /></Field>
          <Field label="الترتيب"><input dir="ltr" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} /></Field>
        </div>
        {c && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> القسم ظاهر للوكلاء</label>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}
