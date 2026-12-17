import type { Database } from './common/db/database';

/**
 * كتالوج تجريبي بأقسام فرعية وفئات ثابتة (DEMO_MODE بس):
 *   كروت وألعاب ← كروت شحن موبايل (فودافون/أورنج/اتصالات/WE بفئات 10..100 ج)
 *               ← كروت ألعاب وتطبيقات (الكروت التجريبية القديمة بقت بفئات)
 *   شحن موبايل  ← باقات إنترنت (باقات بأسعار ثابتة)
 * آمن لو اتنادى كل مرة: بيضيف الناقص بس، وما بيعدّلش حاجة الموظف غيّرها.
 * ⚠️ الأكواد والعمولات أمثلة — القيم الحقيقية من عقد المزود.
 */
const SUBCATS = [
  { code: 'CARDS_TELECOM', parent: 'CARDS', name_ar: 'كروت شحن موبايل', name_en: 'Mobile recharge cards', icon: 'card', sort: 1, desc: 'كارت برقم سري بيتطبع للعميل' },
  { code: 'CARDS_GAMES', parent: 'CARDS', name_ar: 'كروت ألعاب وتطبيقات', name_en: 'Gaming & app cards', icon: 'game', sort: 2, desc: null },
  { code: 'MOBILE_BUNDLES', parent: 'MOBILE', name_ar: 'باقات إنترنت', name_en: 'Data bundles', icon: 'wifi', sort: 9, desc: 'باقات بأسعار ثابتة' },
] as const;

const CARD_DENOMS = [10, 15, 25, 50, 100];
const CARDS = [
  { code: 'VODAFONE_CARD', name_ar: 'كارت فودافون', name_en: 'Vodafone card', prefix: 'VF' },
  { code: 'ORANGE_CARD', name_ar: 'كارت أورنج', name_en: 'Orange card', prefix: 'OR' },
  { code: 'ETISALAT_CARD', name_ar: 'كارت اتصالات', name_en: 'e& card', prefix: 'ET' },
  { code: 'WE_CARD', name_ar: 'كارت WE', name_en: 'WE card', prefix: 'WE' },
];
const BUNDLES = [
  { code: 'DATA_25', name_ar: 'باقة 25 ج', desc: '1.5 جيجا • 30 يوم', price: 2_500 },
  { code: 'DATA_50', name_ar: 'باقة 50 ج', desc: '4 جيجا • 30 يوم', price: 5_000 },
  { code: 'DATA_100', name_ar: 'باقة 100 ج', desc: '10 جيجا • 30 يوم', price: 10_000 },
  { code: 'DATA_200', name_ar: 'باقة 200 ج', desc: '25 جيجا • 30 يوم', price: 20_000 },
];
const GAME_DENOMS = [50, 100, 200, 500];

export async function seedDemoCatalog(database: Database): Promise<void> {
  await database.tx(async (trx) => {
    const cats = await trx.selectFrom('service_categories').select(['id', 'code']).execute();
    const catId = new Map(cats.map((c) => [c.code, c.id]));
    for (const c of SUBCATS) {
      if (catId.has(c.code) || !catId.has(c.parent)) continue;
      const r = await trx.insertInto('service_categories').values({
        code: c.code, parent_id: catId.get(c.parent)!, name_ar: c.name_ar, name_en: c.name_en, description_ar: c.desc,
        icon: c.icon, sort_order: c.sort, is_active: true,
      }).executeTakeFirstOrThrow();
      catId.set(c.code, Number(r.insertId));
    }

    const services = await trx.selectFrom('services').select(['id', 'code', 'pricing', 'category_id']).execute();
    const svc = new Map(services.map((s) => [s.code, s]));
    const tiers = await trx.selectFrom('commission_tiers').select(['id', 'code']).execute();

    const ensureService = async (s: { code: string; cat: string; name_ar: string; name_en: string; kind: 'TOPUP' | 'VOUCHER'; label: string; re: string; sort: number; pbp: number; abp: number }) => {
      if (svc.has(s.code) || !catId.has(s.cat)) return svc.get(s.code)?.id ?? null;
      const r = await trx.insertInto('services').values({
        code: s.code, category_id: catId.get(s.cat)!, name_ar: s.name_ar, name_en: s.name_en, description_ar: null, kind: s.kind, pricing: 'PRODUCTS',
        requires_inquiry: false, input_label_ar: s.label, input_regex: s.re, min_amount: 1, max_amount: 100_000_000, customer_fee: 0,
        status: 'ACTIVE', sort_order: s.sort,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      await trx.insertInto('provider_services').values({ provider_id: 1, service_id: id, provider_service_code: `M-${s.code}`, commission_bp: s.pbp, commission_fixed: 0, priority: 10, status: 'ACTIVE' }).execute();
      for (const t of tiers) {
        await trx.insertInto('tier_commissions').values({ tier_id: t.id, service_id: id, agent_bp: t.code === 'GOLD' ? Math.round(s.abp * 1.2) : s.abp, agent_fixed: 0 }).execute();
      }
      svc.set(s.code, { id, code: s.code, pricing: 'PRODUCTS', category_id: catId.get(s.cat)! });
      return id;
    };
    const ensureProducts = async (serviceId: number, items: { code: string; name_ar: string; name_en: string; desc: string | null; price: number }[]) => {
      const have = await trx.selectFrom('service_products').select('code').where('service_id', '=', serviceId).execute();
      if (have.length) return;
      for (const [i, p] of items.entries()) {
        await trx.insertInto('service_products').values({
          service_id: serviceId, code: p.code, name_ar: p.name_ar, name_en: p.name_en, description_ar: p.desc, price: p.price, status: 'ACTIVE', sort_order: i + 1,
        }).execute();
      }
    };

    for (const [i, c] of CARDS.entries()) {
      const id = await ensureService({ code: c.code, cat: 'CARDS_TELECOM', name_ar: c.name_ar, name_en: c.name_en, kind: 'VOUCHER', label: 'موبايل العميل (لإرسال الكود)', re: '^01[0125][0-9]{8}$', sort: i + 1, pbp: 250, abp: 150 });
      if (id) {
        await ensureProducts(id, CARD_DENOMS.map((d) => ({
          code: `${c.prefix}_${d}`, name_ar: `كارت ${d} ج`, name_en: `${d} EGP card`, desc: null, price: d * 100,
        })));
      }
    }
    const bundles = await ensureService({ code: 'VODAFONE_DATA', cat: 'MOBILE_BUNDLES', name_ar: 'باقات إنترنت فودافون', name_en: 'Vodafone data bundles', kind: 'TOPUP', label: 'رقم الموبايل', re: '^010[0-9]{8}$', sort: 1, pbp: 200, abp: 120 });
    if (bundles) await ensureProducts(bundles, BUNDLES.map((b) => ({ code: b.code, name_ar: b.name_ar, name_en: b.code.replace('DATA_', 'Data ') + ' EGP', desc: b.desc, price: b.price })));

    // كروت الألعاب التجريبية القديمة (بمبلغ مفتوح) → قسم فرعي + فئات ثابتة
    for (const code of ['GAME_CARD', 'APP_STORE_CARD']) {
      const s = svc.get(code);
      if (!s || s.pricing === 'PRODUCTS' || !catId.has('CARDS_GAMES')) continue;
      await trx.updateTable('services').set({ pricing: 'PRODUCTS', category_id: catId.get('CARDS_GAMES')!, min_amount: 1, max_amount: 100_000_000 }).where('id', '=', s.id).execute();
      await ensureProducts(s.id, GAME_DENOMS.map((d) => ({ code: `${code}_${d}`, name_ar: `كارت ${d} ج`, name_en: `${d} EGP`, desc: null, price: d * 100 })));
    }
  });
}
