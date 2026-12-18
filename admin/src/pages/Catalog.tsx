import { useMemo, useState, type DragEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { get, logoUrl, patch, post, put } from '../api/client';
import { readBase64 } from './AgentControls';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, count, money, toPiasters, useAction, useLoad } from '../components/ui';

interface Route { id: number; provider_id: number; provider: string; provider_service_code: string; commission_bp: number; commission_fixed: number; priority: number; status: string }
interface Product {
  id: number; code: string; name_ar: string; name_en: string; description_ar: string | null; price: number; status: string; sort_order: number;
  sold30d: number; providerCodes: { providerId: number; code: string }[];
}
interface Service {
  id: number; code: string; name_ar: string; name_en: string; description_ar: string | null; kind: 'TOPUP' | 'BILL' | 'VOUCHER';
  pricing: 'RANGE' | 'PRODUCTS'; requires_inquiry: boolean; input_label_ar: string; input_regex: string; min_amount: number; max_amount: number;
  fees: { id: number; name_ar: string; kind: 'TAX' | 'FEE'; fee_bp: number; fee_fixed: number }[]; status: string; sort_order: number; category_id: number; category: string;
  providers: Route[]; tiers: { tier_id: number; tier: string; agent_bp: number; agent_fixed: number }[]; products: Product[];
  logo: string | null;
}
interface Category {
  id: number; parent_id: number | null; code: string; name_ar: string; name_en: string; description_ar: string | null; icon: string | null;
  sort_order: number; is_active: boolean; services: number; activeServices: number; logo: string | null;
}

/** الأيقونات المتاحة في تطبيق التاجر (لازم تطابق CategoryLook في Flutter) */
const ICONS: [string, string][] = [
  ['phone', 'شحن موبايل'], ['card', 'كروت'], ['signal', 'باقات'], ['coins', 'فكة'], ['receipt', 'فواتير'], ['wifi', 'إنترنت وأرضي'],
  ['bolt', 'كهرباء ومرافق'], ['wallet', 'محافظ'], ['games', 'ألعاب'], ['school', 'تعليم'], ['shield', 'تأمين'], ['heart', 'تبرعات'],
  ['tv', 'ترفيه'], ['bank', 'معاملات مالية'], ['bus', 'نقل وسياحة'],
];
const MAX_LOGO = 256 * 1024;

/** لوجو قسم/خدمة: بيترفع ويتشال على طول (من غير ما يستنى زرار الحفظ) */
function LogoField({ owner, id, logo, onChanged }: { owner: 'categories' | 'services'; id: number; logo: string | null; onChanged: () => void }) {
  const [current, setCurrent] = useState(logo);
  const { busy, error, run, setError } = useAction();
  return (
    <div className="logo-field">
      <div className="logo-preview">{current ? <img src={logoUrl(current)} alt="اللوجو الحالي" /> : <Icon name="tag" size={22} />}</div>
      <div>
        <div className="row-actions">
          <label className={`btn sm${busy ? ' disabled' : ''}`}>
            <Icon name="upload" size={15} />{current ? 'تغيير اللوجو' : 'رفع لوجو'}
            <input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              if (f.size > MAX_LOGO) return setError(new Error('أقصى حجم للوجو 256 كيلوبايت'));
              void run(async () => {
                const r = await post<{ logo: string }>(`/admin/catalog/${owner}/${id}/logo`, { contentBase64: await readBase64(f) });
                setCurrent(r.logo);
                onChanged();
              });
            }} />
          </label>
          {current && (
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void run(async () => {
              await post(`/admin/catalog/${owner}/${id}/logo/remove`, {});
              setCurrent(null);
              onChanged();
            })}>شيل اللوجو</button>
          )}
        </div>
        <p className="muted small">PNG أو JPG أو WEBP مربع، لحد 256 كيلو. بيظهر في تطبيق التاجر بدل الأيقونة.</p>
        <ErrorBox error={error} />
      </div>
    </div>
  );
}
interface Provider { id: number; name: string; code: string; status: string }
interface Tier { id: number; name_ar: string }

const KIND: Record<string, string> = { TOPUP: 'شحن رصيد', BILL: 'فاتورة', VOUCHER: 'كارت برقم سري' };
const MAX_DEPTH = 3;
const pct = (bp: number) => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
const commission = (bp: number, fixed: number) => [bp ? pct(bp) : '', fixed ? money(fixed) : ''].filter(Boolean).join(' + ') || '—';
const egpText = (p: number) => (p / 100).toFixed(2).replace(/\.00$/, '');

/** شجرة الأقسام: ترتيب، عمق، ومسار كل قسم */
function useTree(cats: Category[] | null) {
  return useMemo(() => {
    const list = cats ?? [];
    const byId = new Map(list.map((c) => [c.id, c]));
    const children = (id: number | null) => list.filter((c) => c.parent_id === id);
    const path = (id: number): Category[] => {
      const out: Category[] = [];
      for (let c = byId.get(id); c && out.length <= MAX_DEPTH; c = c.parent_id ? byId.get(c.parent_id) : undefined) out.unshift(c);
      return out;
    };
    const depthOf = (id: number) => path(id).length;
    const height = (id: number): number => 1 + Math.max(0, ...children(id).map((c) => height(c.id)));
    const descendants = (id: number): number[] => children(id).flatMap((c) => [c.id, ...descendants(c.id)]);
    const ordered: { c: Category; depth: number }[] = [];
    const walk = (id: number | null, depth: number) => children(id).forEach((c) => { ordered.push({ c, depth }); walk(c.id, depth + 1); });
    walk(null, 1);
    return { byId, children, path, depthOf, height, descendants, ordered };
  }, [cats]);
}
type Tree = ReturnType<typeof useTree>;

// ---------------------------------------------------------------- الترتيب بالسحب
type DragType = 'categories' | 'services' | 'products';
interface DragState { type: DragType; group: number; orig: number[]; ids: number[]; id: number | null }

/** بيحط عناصر المجموعة بالترتيب الجديد في نفس أماكنها في القايمة */
function applyOrder<T extends { id: number }>(list: T[], inGroup: (x: T) => boolean, ids: number[]): T[] {
  const byId = new Map(list.map((x) => [x.id, x]));
  let k = 0;
  return list.map((x) => (inGroup(x) ? byId.get(ids[k++]) ?? x : x));
}

/**
 * ترتيب الأقسام والخدمات والفئات: بالسحب على الكمبيوتر، وبأسهم فوق/تحت (للموبايل والكيبورد).
 * الترتيب بيتغير على الشاشة أثناء السحب وبيتحفظ مرة واحدة لما تسيب.
 */
function useDragOrder(enabled: boolean, reload: () => Promise<unknown>, onError: (e: unknown) => void) {
  const [d, setD] = useState<DragState | null>(null);

  const save = async (cur: DragState) => {
    if (cur.ids.join() === cur.orig.join()) return setD(null);
    setD({ ...cur, id: null });
    try {
      await post('/admin/catalog/reorder', { type: cur.type, ids: cur.ids });
      await reload();
    } catch (e) {
      onError(e);
    } finally {
      setD(null);
    }
  };

  const bind = (type: DragType, group: number, ids: number[], id: number) => {
    if (!enabled || ids.length < 2) return {};
    const same = d != null && d.type === type && d.group === group;
    return {
      draggable: true,
      'data-dragging': same && d!.id === id ? 'true' : undefined,
      onDragStart: (e: DragEvent) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(id));
        setD({ type, group, orig: ids, ids, id });
      },
      onDragOver: (e: DragEvent) => {
        if (!same || d!.id == null) return;
        e.preventDefault();
        e.stopPropagation();
        if (d!.id === id) return;
        const next = d!.ids.filter((x) => x !== d!.id);
        next.splice(d!.ids.indexOf(id), 0, d!.id);
        setD({ ...d!, ids: next });
      },
      onDrop: (e: DragEvent) => { if (same) { e.preventDefault(); e.stopPropagation(); } },
      onDragEnd: () => { if (d && d.id != null) void save(d); },
    };
  };

  /** تحريك خطوة لفوق (-1) أو لتحت (+1) */
  const move = (type: DragType, group: number, ids: number[], id: number, delta: -1 | 1) => {
    const i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length || d) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j]!, next[i]!];
    void save({ type, group, orig: ids, ids: next, id: null });
  };

  return { state: d, bind, move, saving: d != null && d.id == null };
}
type DragOrder = ReturnType<typeof useDragOrder>;

/** أسهم الترتيب (بتظهر في وضع "ترتيب") */
function MoveButtons({ drag, type, group, ids, id, label }: { drag: DragOrder; type: DragType; group: number; ids: number[]; id: number; label: string }) {
  const i = ids.indexOf(id);
  return (
    <span className="move-btns" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="move-btn" disabled={i <= 0 || drag.saving} aria-label={`طلّع ${label} لفوق`}
        onClick={(e) => { e.stopPropagation(); drag.move(type, group, ids, id, -1); }}>↑</button>
      <button type="button" className="move-btn" disabled={i < 0 || i >= ids.length - 1 || drag.saving} aria-label={`نزّل ${label} لتحت`}
        onClick={(e) => { e.stopPropagation(); drag.move(type, group, ids, id, 1); }}>↓</button>
    </span>
  );
}

export function ServicesPage() {
  const { can } = useAuth();
  const manage = can('services.manage');
  const services = useLoad(() => get<Service[]>('/admin/services'), []);
  const cats = useLoad(() => get<Category[]>('/admin/catalog/categories'), []);
  const act = useAction();
  const [arrange, setArrange] = useState(false);
  const drag = useDragOrder(manage, () => Promise.all([services.reload(), cats.reload()]), act.setError);
  const d = drag.state;
  const catsView = useMemo(
    () => (cats.data && d?.type === 'categories' ? applyOrder(cats.data, (c) => (c.parent_id ?? 0) === d.group, d.ids) : cats.data),
    [cats.data, d],
  );
  const servicesView = useMemo(
    () => (services.data && d?.type === 'services' ? applyOrder(services.data, (x) => x.category_id === d.group, d.ids) : services.data),
    [services.data, d],
  );
  const tree = useTree(catsView);
  const siblings = (c: Category) => tree.children(c.parent_id).map((x) => x.id);
  const inCategory = (catId: number) => (servicesView ?? []).filter((x) => x.category_id === catId).map((x) => x.id);
  const [params, setParams] = useSearchParams();
  const selected = params.get('cat') ? Number(params.get('cat')) : null;
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<
    | { kind: 'service'; s?: Service; categoryId?: number } | { kind: 'route'; s: Service; r?: Route } | { kind: 'tier'; s: Service; tierId?: number }
    | { kind: 'category'; c?: Category; parentId?: number | null } | { kind: 'product'; s: Service; p?: Product } | { kind: 'fees'; s: Service } | null
  >(null);
  const reload = () => { void services.reload(); void cats.reload(); };
  const close = () => setModal(null);
  const done = () => { setModal(null); reload(); };

  const current = selected ? tree.byId.get(selected) ?? null : null;
  const scope = current ? new Set([current.id, ...tree.descendants(current.id)]) : null;
  const q = query.trim().toLowerCase();
  const list = (servicesView ?? []).filter((s) => (!scope || scope.has(s.category_id))
    && (!q || s.name_ar.includes(q) || s.code.toLowerCase().includes(q) || s.products.some((p) => p.name_ar.includes(q) || p.code.toLowerCase().includes(q))));
  const totalIn = (id: number) => (services.data ?? []).filter((s) => s.category_id === id || tree.descendants(id).includes(s.category_id)).length;
  const select = (id: number | null) => setParams(id ? { cat: String(id) } : {});

  return (
    <>
      <PageHeader title="الكتالوج والعمولات" subtitle="أقسام وأقسام فرعية، الخدمات وفئاتها الثابتة (كروت وباقات)، ربط كل خدمة بالمزودين، وعمولة كل شريحة"
        actions={manage && <>
          <button className={`btn${arrange ? ' primary' : ''}`} aria-pressed={arrange} onClick={() => setArrange(!arrange)}>
            <Icon name="list" size={16} />{arrange ? 'خلّصت الترتيب' : 'ترتيب'}
          </button>
          <button className="btn" onClick={() => setModal({ kind: 'category', parentId: null })}><Icon name="folder" size={16} />قسم رئيسي</button>
          <button className="btn primary" onClick={() => setModal({ kind: 'service', categoryId: current?.id })}><Icon name="plus" size={16} />خدمة</button>
        </>} />
      <ErrorBox error={services.error ?? cats.error ?? act.error} />
      {manage && arrange && (
        <div className="alert info small arrange-hint"><Icon name="info" />
          <span>اسحب أي قسم أو خدمة أو فئة لمكانها الجديد (على الكمبيوتر)، أو استخدم الأسهم ↑↓. الترتيب بيتحفظ على طول وبيظهر للتجار بنفس الشكل.{q ? ' — امسح البحث عشان تقدر ترتب الخدمات.' : ''}</span>
        </div>
      )}

      <div className="catalog">
        <aside className="card cat-tree" aria-label="أقسام الكتالوج">
          <button className={`cat-node${selected == null ? ' on' : ''}`} onClick={() => select(null)}>
            <Icon name="grid" size={16} /><span className="cat-name">كل الخدمات</span><span className="cat-count">{count(services.data?.length)}</span>
          </button>
          {tree.ordered.map(({ c, depth }) => (
            <div key={c.id} className="cat-row" {...drag.bind('categories', c.parent_id ?? 0, siblings(c), c.id)}>
              <button className={`cat-node${selected === c.id ? ' on' : ''}${c.is_active ? '' : ' off'}`}
                style={{ paddingInlineStart: 10 + (depth - 1) * 18 }} onClick={() => select(c.id)} title={c.is_active ? undefined : 'مخفي عن الوكلاء'}>
                <Icon name={depth === 1 ? 'folder' : 'chevron'} size={depth === 1 ? 16 : 12} />
                <span className="cat-name">{c.name_ar}</span>
                <span className="cat-count">{count(totalIn(c.id))}</span>
              </button>
              {manage && arrange && <MoveButtons drag={drag} type="categories" group={c.parent_id ?? 0} ids={siblings(c)} id={c.id} label={c.name_ar} />}
            </div>
          ))}
          {cats.data?.length === 0 && <Empty>مفيش أقسام لسه</Empty>}
        </aside>

        <div>
          {current ? (
            <section className="card cat-head">
              <nav className="crumbs" aria-label="مسار القسم">
                <button className="link" onClick={() => select(null)}>الكتالوج</button>
                {tree.path(current.id).map((c) => (
                  <span key={c.id}><Icon name="chevron" size={12} />{c.id === current.id ? <strong>{c.name_ar}</strong> : <button className="link" onClick={() => select(c.id)}>{c.name_ar}</button>}</span>
                ))}
              </nav>
              <div className="cat-title">
                <div>
                  <h2>{current.name_ar} {!current.is_active && <Badge status="DISABLED" />}</h2>
                  <p className="muted small"><span className="mono">{current.code}</span>{current.description_ar && <> · {current.description_ar}</>}</p>
                </div>
                {manage && (
                  <div className="actions">
                    <button className="btn sm ghost" onClick={() => setModal({ kind: 'category', c: current })}><Icon name="edit" size={15} />تعديل القسم</button>
                    {tree.depthOf(current.id) < MAX_DEPTH && <button className="btn sm" onClick={() => setModal({ kind: 'category', parentId: current.id })}><Icon name="folder" size={15} />قسم فرعي</button>}
                    <button className="btn sm primary" onClick={() => setModal({ kind: 'service', categoryId: current.id })}><Icon name="plus" size={15} />خدمة هنا</button>
                  </div>
                )}
              </div>
              {tree.children(current.id).length > 0 && (
                <div className="subcats">
                  {tree.children(current.id).map((c) => (
                    <div key={c.id} className="subcat-wrap" {...drag.bind('categories', current.id, siblings(c), c.id)}>
                      <button className={`subcat${c.is_active ? '' : ' off'}`} onClick={() => select(c.id)}>
                        <Icon name="folder" size={16} /><span>{c.name_ar}</span><small>{count(totalIn(c.id))} خدمة</small>
                      </button>
                      {manage && arrange && <MoveButtons drag={drag} type="categories" group={current.id} ids={siblings(c)} id={c.id} label={c.name_ar} />}
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : null}

          <div className="search-input catalog-search">
            <Icon name="search" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="دوّر بالاسم أو الكود أو الفئة…" aria-label="بحث في الخدمات" />
          </div>

          {services.data && list.length === 0 && <div className="card empty">{q ? 'مفيش نتايج' : 'مفيش خدمات في القسم ده لسه'}</div>}
          {list.map((s) => (
            <ServiceCard key={s.id} s={s} tree={tree} showPath={!current || s.category_id !== current.id} manage={manage} busy={act.busy}
              drag={drag} arrange={manage && arrange} siblings={q ? [] : inCategory(s.category_id)}
              onFees={() => setModal({ kind: 'fees', s })}
              onEdit={() => setModal({ kind: 'service', s })}
              onToggle={() => void act.run(async () => { await patch(`/admin/catalog/services/${s.id}`, { status: s.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }); reload(); })}
              onRoute={(r) => setModal({ kind: 'route', s, r })} onTier={(tierId) => setModal({ kind: 'tier', s, tierId })}
              onProduct={(p) => setModal({ kind: 'product', s, p })} onCategory={select} />
          ))}
        </div>
      </div>

      {modal?.kind === 'service' && cats.data && <ServiceModal s={modal.s} categoryId={modal.categoryId} tree={tree} onClose={close} onDone={done} onLogo={reload} />}
      {modal?.kind === 'route' && <RouteModal s={modal.s} r={modal.r} onClose={close} onDone={done} />}
      {modal?.kind === 'tier' && <TierModal s={modal.s} tierId={modal.tierId} onClose={close} onDone={done} />}
      {modal?.kind === 'category' && <CategoryModal c={modal.c} parentId={modal.parentId} tree={tree} onClose={close} onDone={done} onLogo={reload} />}
      {modal?.kind === 'product' && <ProductModal s={modal.s} p={modal.p} onClose={close} onDone={done} />}
      {modal?.kind === 'fees' && <FeesModal s={modal.s} onClose={close} onDone={done} />}
    </>
  );
}

// ---------------------------------------------------------------- service card
function ServiceCard({ s, tree, showPath, manage, busy, drag, arrange, siblings, onEdit, onFees, onToggle, onRoute, onTier, onProduct, onCategory }: {
  s: Service; tree: Tree; showPath: boolean; manage: boolean; busy: boolean; drag: DragOrder; arrange: boolean; siblings: number[];
  onEdit: () => void; onFees: () => void; onToggle: () => void;
  onRoute: (r?: Route) => void; onTier: (tierId?: number) => void; onProduct: (p?: Product) => void; onCategory: (id: number) => void;
}) {
  const d = drag.state;
  const products = d?.type === 'products' && d.group === s.id ? applyOrder(s.products, () => true, d.ids) : s.products;
  const productIds = products.map((p) => p.id);
  const activeRoutes = s.providers.filter((p) => p.status === 'ACTIVE');
  const activeProducts = s.products.filter((p) => p.status === 'ACTIVE');
  const prices = activeProducts.map((p) => p.price);
  const problems = [
    s.providers.length === 0 && 'مش مربوطة بأي مزود',
    s.providers.length > 0 && activeRoutes.length === 0 && 'كل المزودين موقوفين',
    s.pricing === 'PRODUCTS' && activeProducts.length === 0 && 'مفيش فئات شغالة',
    s.tiers.length === 0 && 'مفيش عمولة وكلاء متحددة',
  ].filter(Boolean) as string[];
  const hidden = s.status === 'ACTIVE' && problems.slice(0, 3).length > 0 && (activeRoutes.length === 0 || (s.pricing === 'PRODUCTS' && activeProducts.length === 0));

  return (
    <article className={`card svc${s.status === 'ACTIVE' ? '' : ' off'}`} {...(siblings.length ? drag.bind('services', s.category_id, siblings, s.id) : {})}>
      <header className="svc-head">
        <div className="svc-title">
          {arrange && siblings.length > 1 && <MoveButtons drag={drag} type="services" group={s.category_id} ids={siblings} id={s.id} label={s.name_ar} />}
          {s.logo
            ? <span className="svc-icon logo"><img src={logoUrl(s.logo)} alt="" /></span>
            : <span className={`svc-icon kind-${s.kind.toLowerCase()}`}><Icon name={s.kind === 'VOUCHER' ? 'card' : s.kind === 'BILL' ? 'book' : 'bolt'} size={18} /></span>}
          <div>
            <h3>{s.name_ar} <Badge status={s.status} /></h3>
            <div className="cell-sub">
              <span className="mono">{s.code}</span> · {KIND[s.kind]} · {s.pricing === 'PRODUCTS' ? 'فئات ثابتة' : s.requires_inquiry ? 'بعد استعلام' : 'مبلغ مفتوح'}
              {showPath && <> · {tree.path(s.category_id).map((c, i) => (
                <span key={c.id}>{i > 0 && ' ← '}<button className="link" onClick={() => onCategory(c.id)}>{c.name_ar}</button></span>
              ))}</>}
            </div>
          </div>
        </div>
        {manage && (
          <div className="row-actions">
            <button className="btn sm ghost" onClick={onEdit}><Icon name="edit" size={15} />تعديل</button>
            <button className="btn sm ghost" disabled={busy} onClick={onToggle}>{s.status === 'ACTIVE' ? 'إيقاف' : 'تشغيل'}</button>
          </div>
        )}
      </header>

      {hidden && <div className="alert warn small"><Icon name="alert" /><span>الخدمة شغالة بس مش ظاهرة للوكلاء: {problems.join('، ')}</span></div>}
      {!hidden && problems.length > 0 && <p className="svc-note"><Icon name="info" size={15} />{problems.join(' · ')}</p>}

      <div className="svc-grid">
        <div>
          <span className="svc-label">{s.pricing === 'PRODUCTS' ? 'الأسعار' : 'حدود المبلغ'}</span>
          {s.pricing === 'PRODUCTS'
            ? <strong>{prices.length ? `${count(prices.length)} فئة · ${money(Math.min(...prices))} — ${money(Math.max(...prices))}` : '—'}</strong>
            : <strong>{money(s.min_amount)} — {money(s.max_amount)}</strong>}
          <span className="svc-label fees-label">رسوم على العميل</span>
          {s.fees.length
            ? s.fees.map((f) => <div key={f.id} className="svc-line">{f.name_ar}: <strong>{commission(f.fee_bp, f.fee_fixed)}</strong>{f.kind === 'TAX' && <span className="chip tiny">ضريبة</span>}</div>)
            : <small className="muted">مفيش</small>}
          {manage && <button className="link small" onClick={onFees}>{s.fees.length ? 'تعديل الرسوم' : '+ رسوم أو ضريبة'}</button>}
        </div>
        <div>
          <span className="svc-label">المزودين (عمولتنا)</span>
          {s.providers.map((p) => (
            <div key={p.id} className={`svc-line${p.status === 'ACTIVE' ? '' : ' muted'}`}>
              <span className="prio">{p.priority}</span>{p.provider}: <strong>{commission(p.commission_bp, p.commission_fixed)}</strong>
              {p.status !== 'ACTIVE' && ' · موقوف'}
              {manage && <button className="link small" onClick={() => onRoute(p)}>تعديل</button>}
            </div>
          ))}
          {manage && <button className="link small" onClick={() => onRoute()}>+ ربط مزود</button>}
        </div>
        <div>
          <span className="svc-label">عمولة الوكيل</span>
          {s.tiers.map((t) => (
            <div key={t.tier_id} className="svc-line">
              {t.tier}: <strong>{commission(t.agent_bp, t.agent_fixed)}</strong>
              {manage && <button className="link small" onClick={() => onTier(t.tier_id)}>تعديل</button>}
            </div>
          ))}
          {manage && <button className="link small" onClick={() => onTier()}>+ شريحة</button>}
        </div>
      </div>

      {s.pricing === 'PRODUCTS' && (
        <div className="products">
          {products.map((p) => (
            <div key={p.id} className="product-wrap" {...drag.bind('products', s.id, productIds, p.id)}>
              <button className={`product${p.status === 'ACTIVE' ? '' : ' off'}`} onClick={() => manage && onProduct(p)} disabled={!manage}
                title={p.status === 'ACTIVE' ? undefined : 'موقوفة'}>
                <span className="product-price">{money(p.price)}</span>
                <span className="product-name">{p.name_ar}</span>
                {p.description_ar && <small className="muted">{p.description_ar}</small>}
                <small className="product-meta"><span className="mono">{p.code}</span>{p.sold30d > 0 && <> · {count(p.sold30d)} مبيعة/30 يوم</>}{p.status !== 'ACTIVE' && ' · موقوفة'}</small>
              </button>
              {arrange && <MoveButtons drag={drag} type="products" group={s.id} ids={productIds} id={p.id} label={p.name_ar} />}
            </div>
          ))}
          {manage && <button className="product add" onClick={() => onProduct()}><Icon name="plus" size={18} /><span>فئة جديدة</span></button>}
        </div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------- service form
const REGEX_PRESETS: [string, string][] = [
  ['موبايل فودافون', '^010[0-9]{8}$'], ['موبايل اتصالات', '^011[0-9]{8}$'], ['موبايل أورنج', '^012[0-9]{8}$'],
  ['موبايل وي', '^015[0-9]{8}$'], ['أي موبايل مصري', '^01[0125][0-9]{8}$'], ['تليفون أرضي', '^0[2-9][0-9]{7,8}$'], ['رقم حساب 8-16', '^[0-9]{8,16}$'],
];

function CategorySelect({ tree, value, onChange, exclude }: { tree: Tree; value: string; onChange: (v: string) => void; exclude?: number[] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {tree.ordered.filter(({ c }) => !exclude?.includes(c.id)).map(({ c, depth }) => (
        <option key={c.id} value={c.id}>{'— '.repeat(depth - 1)}{c.name_ar}{c.is_active ? '' : ' (مخفي)'}</option>
      ))}
    </select>
  );
}

function ServiceModal({ s, categoryId, tree, onClose, onDone, onLogo }: { s?: Service; categoryId?: number; tree: Tree; onClose: () => void; onDone: () => void; onLogo: () => void }) {
  // الخدمة الجديدة بتتحط في آخر القسم — والترتيب بعد كده بالسحب
  const [f, setF] = useState({
    code: s?.code ?? '', categoryId: String(s?.category_id ?? categoryId ?? tree.ordered[0]?.c.id ?? ''), nameAr: s?.name_ar ?? '', nameEn: s?.name_en ?? '',
    descriptionAr: s?.description_ar ?? '', kind: s?.kind ?? 'TOPUP', pricing: s?.pricing ?? 'RANGE', requiresInquiry: s?.requires_inquiry ?? false,
    inputLabelAr: s?.input_label_ar ?? 'رقم الموبايل', inputRegex: s?.input_regex ?? '^01[0125][0-9]{8}$',
    min: s && s.pricing === 'RANGE' ? egpText(s.min_amount) : '5', max: s && s.pricing === 'RANGE' ? egpText(s.max_amount) : '1000',
    sortOrder: String(s?.sort_order ?? 1000),
  });
  const [sample, setSample] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, error, run, setError } = useAction();
  let sampleOk: boolean | null = null;
  try { sampleOk = sample ? new RegExp(f.inputRegex).test(sample) : null; } catch { sampleOk = false; }
  const products = f.pricing === 'PRODUCTS';

  return (
    <Modal title={s ? `تعديل ${s.name_ar}` : 'خدمة جديدة'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const min = toPiasters(f.min), max = toPiasters(f.max);
        if ((!products && ![min, max].every(Number.isFinite))) return setError(new Error('مبالغ غير صحيحة'));
        const body = {
          categoryId: Number(f.categoryId), nameAr: f.nameAr.trim(), nameEn: f.nameEn.trim(), requiresInquiry: products ? false : f.requiresInquiry,
          inputLabelAr: f.inputLabelAr.trim(), inputRegex: f.inputRegex.trim(), sortOrder: Number(f.sortOrder),
          ...(products ? {} : { minAmount: min, maxAmount: max }),
        };
        void run(async () => {
          if (s) await patch(`/admin/catalog/services/${s.id}`, { ...body, pricing: f.pricing, descriptionAr: f.descriptionAr.trim() || null });
          else await post('/admin/catalog/services', { ...body, code: f.code.trim().toUpperCase(), kind: f.kind, pricing: f.pricing, descriptionAr: f.descriptionAr.trim() || undefined });
          onDone();
        });
      }}>
        <div className="form-grid">
          {!s && <Field label="الكود" hint="إنجليزي كبير وأرقام و _ — مش هيتغير بعد كده"><input dir="ltr" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>}
          {!s && (
            <Field label="النوع">
              <select value={f.kind} onChange={(e) => {
                const kind = e.target.value as Service['kind'];
                setF({ ...f, kind, pricing: kind === 'VOUCHER' ? 'PRODUCTS' : kind === 'BILL' ? 'RANGE' : f.pricing, requiresInquiry: kind === 'BILL' });
              }}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            </Field>
          )}
          <Field label="الاسم بالعربي"><input required value={f.nameAr} onChange={set('nameAr')} /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" required value={f.nameEn} onChange={set('nameEn')} /></Field>
          <Field label="القسم"><CategorySelect tree={tree} value={f.categoryId} onChange={(v) => setF({ ...f, categoryId: v })} /></Field>
          <div className="span-2"><Field label="وصف قصير (اختياري)" hint="بيظهر للوكيل تحت اسم الخدمة"><input value={f.descriptionAr} maxLength={255} onChange={set('descriptionAr')} /></Field></div>
        </div>

        <fieldset className="choices">
          <legend>طريقة التسعير</legend>
          <label className="choice">
            <input type="radio" name="pricing" checked={!products} disabled={f.kind === 'VOUCHER'} onChange={() => setF({ ...f, pricing: 'RANGE' })} />
            <span><strong>مبلغ مفتوح</strong><small>الوكيل بيكتب المبلغ بين حدين (شحن رصيد، فواتير)</small></span>
          </label>
          <label className="choice">
            <input type="radio" name="pricing" checked={products} disabled={f.kind === 'BILL'} onChange={() => setF({ ...f, pricing: 'PRODUCTS', requiresInquiry: false })} />
            <span><strong>فئات ثابتة</strong><small>الوكيل بيختار من قايمة (كارت 10/25/50، باقة شهرية…)</small></span>
          </label>
        </fieldset>

        <div className="form-grid">
          {!products && <Field label="أقل مبلغ (ج)"><input dir="ltr" inputMode="decimal" required value={f.min} onChange={set('min')} /></Field>}
          {!products && <Field label="أكبر مبلغ (ج)"><input dir="ltr" inputMode="decimal" required value={f.max} onChange={set('max')} /></Field>}
          <Field label="عنوان خانة الإدخال"><input required value={f.inputLabelAr} onChange={set('inputLabelAr')} /></Field>
          <div className="span-2">
            <Field label="صيغة الرقم المقبول" hint="تبدأ بـ ^ وتنتهي بـ $ — مسموح [0-9] و{min,max} بس (من غير + أو *)">
              <input dir="ltr" className="mono" required value={f.inputRegex} onChange={set('inputRegex')} />
            </Field>
            <div className="chips" style={{ marginBottom: 12 }}>
              {REGEX_PRESETS.map(([l, r]) => <button type="button" key={r} className="chip link" onClick={() => setF({ ...f, inputRegex: r })}>{l}</button>)}
            </div>
            <Field label="جرّب رقم"><input dir="ltr" value={sample} onChange={(e) => setSample(e.target.value)} placeholder="01012345678" /></Field>
            {sampleOk !== null && <p className={sampleOk ? 'pos small' : 'neg small'}>{sampleOk ? 'الرقم مقبول' : 'الرقم مش مطابق للصيغة'}</p>}
          </div>
        </div>
        {s && <Field label="اللوجو"><LogoField owner="services" id={s.id} logo={s.logo} onChanged={onLogo} /></Field>}
        {!products && <label className="check"><input type="checkbox" checked={f.requiresInquiry} onChange={(e) => setF({ ...f, requiresInquiry: e.target.checked })} /> لازم استعلام قبل الدفع (للفواتير)</label>}
        {!s && <p className="muted small">الخدمة الجديدة بتبدأ موقوفة — اربطها بمزود وحدد عمولات الشرائح{products ? ' وضيف الفئات' : ''} وبعدين شغّلها.</p>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>{s ? 'حفظ' : 'إضافة'}</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- products
function ProductModal({ s, p, onClose, onDone }: { s: Service; p?: Product; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    code: p?.code ?? '', nameAr: p?.name_ar ?? '', nameEn: p?.name_en ?? '', descriptionAr: p?.description_ar ?? '',
    price: p ? egpText(p.price) : '', sortOrder: String(p?.sort_order ?? Math.max(0, ...s.products.map((x) => x.sort_order)) + 10), active: p ? p.status === 'ACTIVE' : true,
  });
  const [codes, setCodes] = useState<Record<number, string>>(() => Object.fromEntries((p?.providerCodes ?? []).map((c) => [c.providerId, c.code])));
  const { busy, error, run, setError } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const tier = s.tiers[0];
  const price = toPiasters(f.price || '0');
  const route = s.providers.find((r) => r.status === 'ACTIVE');

  return (
    <Modal title={p ? `فئة ${p.name_ar} — ${s.name_ar}` : `فئة جديدة — ${s.name_ar}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!Number.isFinite(price) || price <= 0) return setError(new Error('السعر غير صحيح'));
        void run(async () => {
          const body = { nameAr: f.nameAr.trim(), nameEn: f.nameEn.trim(), price, sortOrder: Number(f.sortOrder) };
          let id = p?.id;
          if (p) await patch(`/admin/catalog/products/${p.id}`, { ...body, descriptionAr: f.descriptionAr.trim() || null, status: f.active ? 'ACTIVE' : 'DISABLED' });
          else id = (await post<{ id: number }>(`/admin/catalog/services/${s.id}/products`, { ...body, code: f.code.trim().toUpperCase(), descriptionAr: f.descriptionAr.trim() || undefined })).id;
          for (const r of s.providers) {
            const before = p?.providerCodes.find((c) => c.providerId === r.provider_id)?.code ?? '';
            const now = (codes[r.provider_id] ?? '').trim();
            if (now !== before) await put(`/admin/catalog/products/${id}/provider-code`, { providerId: r.provider_id, code: now || null });
          }
          onDone();
        });
      }}>
        <div className="form-grid">
          {!p && <Field label="كود الفئة" hint="مثلًا VF_25 — مش هيتغير"><input dir="ltr" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>}
          <Field label="السعر (ج)" hint="اللي بيتخصم من محفظة الوكيل"><input dir="ltr" inputMode="decimal" required value={f.price} onChange={set('price')} /></Field>
          <Field label="الاسم بالعربي"><input required value={f.nameAr} onChange={set('nameAr')} placeholder="كارت 25 ج" /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" required value={f.nameEn} onChange={set('nameEn')} placeholder="25 EGP card" /></Field>
          <div className="span-2"><Field label="تفاصيل (اختياري)" hint="مثلًا: 4 جيجا • صلاحية 30 يوم"><input value={f.descriptionAr} maxLength={255} onChange={set('descriptionAr')} /></Field></div>
        </div>
        {price > 0 && route && (
          <p className="muted small">
            على السعر ده: عمولتنا من {route.provider} {money(Math.floor(price * route.commission_bp / 10_000) + route.commission_fixed)}
            {tier && <> · عمولة الوكيل ({tier.tier}) {money(Math.floor(price * tier.agent_bp / 10_000) + tier.agent_fixed)}</>}
          </p>
        )}
        {s.providers.length > 0 && (
          <fieldset className="choices">
            <legend>كود الفئة عند كل مزود</legend>
            <p className="muted small">سيبه فاضي لو المزود بيستخدم نفس كودنا.</p>
            <div className="form-grid">
              {s.providers.map((r) => (
                <Field key={r.provider_id} label={r.provider}>
                  <input dir="ltr" value={codes[r.provider_id] ?? ''} placeholder={f.code || p?.code} onChange={(e) => setCodes({ ...codes, [r.provider_id]: e.target.value })} />
                </Field>
              ))}
            </div>
          </fieldset>
        )}
        {p && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> الفئة متاحة للبيع</label>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>{p ? 'حفظ' : 'إضافة الفئة'}</button>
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
function CategoryModal({ c, parentId, tree, onClose, onDone, onLogo }: { c?: Category; parentId?: number | null; tree: Tree; onClose: () => void; onDone: () => void; onLogo: () => void }) {
  const [code, setCode] = useState(c?.code ?? '');
  const [parent, setParent] = useState(String(c ? c.parent_id ?? '' : parentId ?? ''));
  const [nameAr, setNameAr] = useState(c?.name_ar ?? '');
  const [nameEn, setNameEn] = useState(c?.name_en ?? '');
  const [desc, setDesc] = useState(c?.description_ar ?? '');
  const [icon, setIcon] = useState(c?.icon ?? '');
  // القسم الجديد بيتحط في آخر إخواته — والترتيب بعد كده بالسحب
  const sortOrder = c?.sort_order ?? Math.max(0, ...tree.children(parentId ?? null).map((x) => x.sort_order)) + 10;
  const [active, setActive] = useState(c?.is_active ?? true);
  const { busy, error, run } = useAction();
  // الأب المسموح: مش القسم نفسه ولا أولاده، والعمق بعد النقل ≤ 3
  const ownHeight = c ? tree.height(c.id) : 1;
  const blocked = c ? [c.id, ...tree.descendants(c.id)] : [];
  const parents = tree.ordered.filter(({ c: x, depth }) => !blocked.includes(x.id) && depth + ownHeight <= MAX_DEPTH);
  const parentPath = parent ? tree.path(Number(parent)).map((x) => x.name_ar).join(' ← ') : '';

  return (
    <Modal title={c ? `تعديل قسم ${c.name_ar}` : parentId ? 'قسم فرعي جديد' : 'قسم رئيسي جديد'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const body = { nameAr: nameAr.trim(), nameEn: nameEn.trim(), sortOrder, parentId: parent ? Number(parent) : null };
          if (c) await patch(`/admin/catalog/categories/${c.id}`, { ...body, icon: icon.trim() || null, descriptionAr: desc.trim() || null, isActive: active });
          else await post('/admin/catalog/categories', { ...body, code: code.trim().toUpperCase(), icon: icon.trim() || undefined, descriptionAr: desc.trim() || undefined });
          onDone();
        });
      }}>
        <div className="form-grid">
          {!c && <Field label="الكود" hint="مش هيتغير بعد كده"><input dir="ltr" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>}
          <Field label="جوه قسم" hint={parentPath ? `المسار: ${parentPath} ← ${nameAr || 'القسم ده'}` : 'قسم رئيسي في أول الكتالوج'}>
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">— قسم رئيسي —</option>
              {parents.map(({ c: x, depth }) => <option key={x.id} value={x.id}>{'— '.repeat(depth - 1)}{x.name_ar}</option>)}
            </select>
          </Field>
          <Field label="الاسم بالعربي"><input required value={nameAr} onChange={(e) => setNameAr(e.target.value)} /></Field>
          <Field label="الاسم بالإنجليزي"><input dir="ltr" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} /></Field>
          <div className="span-2"><Field label="وصف قصير (اختياري)"><input value={desc} maxLength={255} onChange={(e) => setDesc(e.target.value)} /></Field></div>
          <Field label="الأيقونة" hint="بتظهر في تطبيق التاجر لو مفيش لوجو">
            <select value={icon} onChange={(e) => setIcon(e.target.value)}>
              <option value="">— افتراضية —</option>
              {ICONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              {icon && !ICONS.some(([k]) => k === icon) && <option value={icon}>{icon}</option>}
            </select>
          </Field>
        </div>
        {c && <Field label="اللوجو"><LogoField owner="categories" id={c.id} logo={c.logo} onChanged={onLogo} /></Field>}
        {c && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> القسم ظاهر للوكلاء (إخفاؤه بيخفي كل اللي جواه)</label>}
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- الرسوم على العميل
interface FeeLineForm { name: string; kind: 'TAX' | 'FEE'; pct: string; fixed: string }
const FEE_PRESETS: FeeLineForm[] = [
  { name: 'ضريبة القيمة المضافة', kind: 'TAX', pct: '14', fixed: '' },
  { name: 'رسوم خدمة', kind: 'FEE', pct: '', fixed: '1' },
  { name: 'رسوم تحصيل', kind: 'FEE', pct: '1', fixed: '' },
];
const MAX_FEES = 8;

/** نفس معادلة السيرفر بالظبط: كل بند نسبة (مقرّبة لأقرب قرش) + ثابت */
function feeOf(amount: number, bp: number, fixed: number) {
  return Math.floor((amount * bp + 5_000) / 10_000) + fixed;
}
function parseFee(l: FeeLineForm) {
  const pct = l.pct.trim() ? Number(l.pct.trim()) : 0;
  const bp = Math.round(pct * 100);
  const fixed = l.fixed.trim() ? toPiasters(l.fixed) : 0;
  return { bp, fixed, ok: Number.isFinite(pct) && pct >= 0 && bp <= 5000 && Number.isFinite(fixed) && fixed >= 0 && (bp > 0 || fixed > 0) };
}

function FeesModal({ s, onClose, onDone }: { s: Service; onClose: () => void; onDone: () => void }) {
  const [lines, setLines] = useState<FeeLineForm[]>(() => s.fees.map((f) => ({
    name: f.name_ar, kind: f.kind, pct: f.fee_bp ? String(f.fee_bp / 100) : '', fixed: f.fee_fixed ? egpText(f.fee_fixed) : '',
  })));
  const firstPrice = s.products.find((p) => p.status === 'ACTIVE')?.price;
  const [sample, setSample] = useState(egpText(s.pricing === 'PRODUCTS' ? firstPrice ?? 10_000 : Math.max(s.min_amount, Math.min(10_000, s.max_amount))));
  const { busy, error, run, setError } = useAction();
  const update = (i: number, patchLine: Partial<FeeLineForm>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patchLine } : l)));
  const amount = toPiasters(sample || '0');
  const preview = Number.isFinite(amount) ? lines.map((l) => { const p = parseFee(l); return p.ok ? feeOf(amount, p.bp, p.fixed) : 0; }) : [];
  const totalFees = preview.reduce((a, b) => a + b, 0);
  const unused = FEE_PRESETS.filter((p) => !lines.some((l) => l.name === p.name));

  return (
    <Modal title={`الرسوم على العميل — ${s.name_ar}`} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const fees: { name: string; kind: FeeLineForm['kind']; bp: number; fixed: number }[] = [];
        for (const l of lines) {
          const p = parseFee(l);
          if (l.name.trim().length < 2) return setError(new Error('اكتب اسم كل بند'));
          if (!p.ok) return setError(new Error(`البند "${l.name}": اكتب نسبة (لحد 50%) أو مبلغ ثابت`));
          fees.push({ name: l.name.trim(), kind: l.kind, bp: p.bp, fixed: p.fixed });
        }
        void run(async () => { await put(`/admin/catalog/services/${s.id}/fees`, { fees }); onDone(); });
      }}>
        <p className="muted small">
          الرسوم دي بتتضاف على المبلغ وبيدفعها العميل للتاجر، وبتتخصم من محفظة التاجر مع العملية. كل بند نسبة من المبلغ أو مبلغ ثابت أو الاتنين.
          الضريبة بتتسجل «مستحقة التوريد» مش إيراد. التعديل بيسري على العمليات الجديدة بس.
        </p>

        {lines.length === 0 && <div className="empty small">مفيش رسوم على الخدمة دي — العميل بيدفع المبلغ بس.</div>}
        <div className="fee-lines">
          {lines.map((l, i) => (
            <fieldset key={i} className="fee-line">
              <legend className="sr-only">بند {i + 1}</legend>
              <Field label="اسم البند"><input required maxLength={60} value={l.name} onChange={(e) => update(i, { name: e.target.value })} /></Field>
              <Field label="النوع">
                <select value={l.kind} onChange={(e) => update(i, { kind: e.target.value as FeeLineForm['kind'] })}>
                  <option value="TAX">ضريبة (مستحقة التوريد)</option>
                  <option value="FEE">رسوم (إيراد للشركة)</option>
                </select>
              </Field>
              <Field label="نسبة %"><input dir="ltr" inputMode="decimal" placeholder="0" value={l.pct} onChange={(e) => update(i, { pct: e.target.value })} /></Field>
              <Field label="مبلغ ثابت (ج)"><input dir="ltr" inputMode="decimal" placeholder="0" value={l.fixed} onChange={(e) => update(i, { fixed: e.target.value })} /></Field>
              <div className="fee-line-end">
                <span className="muted small">{preview[i] ? money(preview[i]) : '—'}</span>
                <button type="button" className="btn sm ghost" aria-label={`شيل بند ${l.name || i + 1}`} onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}><Icon name="close" size={15} /></button>
              </div>
            </fieldset>
          ))}
        </div>

        {lines.length < MAX_FEES && (
          <div className="chips" style={{ margin: '10px 0 16px' }}>
            {unused.map((p) => <button type="button" key={p.name} className="chip link" onClick={() => setLines((ls) => (ls.length < MAX_FEES && !ls.some((l) => l.name === p.name) ? [...ls, p] : ls))}>+ {p.name}{p.pct ? ` ${p.pct}%` : ''}</button>)}
            <button type="button" className="chip link" onClick={() => setLines((ls) => (ls.length < MAX_FEES ? [...ls, { name: '', kind: 'FEE', pct: '', fixed: '' }] : ls))}>+ بند تاني</button>
          </div>
        )}

        <div className="fee-preview">
          <Field label="جرّب على مبلغ (ج)"><input dir="ltr" inputMode="decimal" value={sample} onChange={(e) => setSample(e.target.value)} /></Field>
          {Number.isFinite(amount) && amount > 0 && (
            <dl className="kv">
              <dt>المبلغ</dt><dd>{money(amount)}</dd>
              <dt>الرسوم</dt><dd>{money(totalFees)}</dd>
              <dt>العميل يدفع</dt><dd><strong>{money(amount + totalFees)}</strong></dd>
            </dl>
          )}
        </div>
        <ErrorBox error={error} />
        <button className="btn primary" disabled={busy}>حفظ الرسوم</button>
      </form>
    </Modal>
  );
}
