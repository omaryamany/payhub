import { Logger } from '@nestjs/common';
import type { Database } from './common/db/database';

/**
 * كتالوج خدمات السوق المصري (شحن، كروت، تجديد باقات، فكة، فواتير، إنترنت وأرضي، تعليم، مرافق، تأمينات، أقساط، تبرعات).
 *
 *  - بيتضاف مرة واحدة بس (catalog_seed_runs) — لو الموظف غيّر أو وقف حاجة بعدين ما بنرجعهاش.
 *  - بيضيف الناقص بس (بالكود): الأقسام والخدمات الموجودة ما بتتلمسش.
 *  - كل الخدمات الجديدة بتبدأ **موقوفة** ومن غير مزود: بتظهر للتاجر بس لما الموظف يربطها بمزود
 *    ويحط عمولة الشرائح ويشغّلها من الكتالوج.
 *  - ⚠️ الفئات والأسعار (كروت/فكة) أمثلة — لازم تتراجع مع المزود قبل التشغيل.
 */
const RUN = 'egypt_market_v1';

const VF = '^010[0-9]{8}$';
const ET = '^011[0-9]{8}$';
const OR = '^012[0-9]{8}$';
const WE = '^015[0-9]{8}$';
const MOBILE = '^01[0125][0-9]{8}$';
const LANDLINE = '^0[2-9][0-9]{7,8}$';
const NATIONAL_ID = '^[23][0-9]{13}$';
const digits = (min: number, max: number) => `^[0-9]{${min},${max}}$`;
const EGP = 100;

interface Cat { code: string; parent?: string; name_ar: string; name_en: string; icon: string; desc?: string }
interface Svc {
  code: string; cat: string; name_ar: string; name_en: string; kind: 'TOPUP' | 'BILL' | 'VOUCHER';
  inquiry: boolean; label: string; re: string; min?: number; max?: number; desc?: string;
  products?: { code: string; name_ar: string; price: number; desc?: string }[];
}

const CATEGORIES: Cat[] = [
  { code: 'MOBILE', name_ar: 'شحن رصيد', name_en: 'Mobile top-up', icon: 'phone' },
  { code: 'CARDS', name_ar: 'كروت الشحن', name_en: 'Recharge cards', icon: 'card' },
  { code: 'CARDS_TELECOM', parent: 'CARDS', name_ar: 'كروت شحن موبايل', name_en: 'Mobile recharge cards', icon: 'card', desc: 'كارت برقم سري بيتطبع للعميل' },
  { code: 'CHANGE_CARDS', name_ar: 'كروت الفكة', name_en: 'Small-change cards', icon: 'coins', desc: 'كروت بفئات صغيرة' },
  { code: 'RENEWALS', name_ar: 'تجديد الباقات', name_en: 'Bundle renewals', icon: 'signal', desc: 'تجديد باقات الكنترول والفليكس والإنترنت' },
  { code: 'BILLS', name_ar: 'فواتير الموبايل', name_en: 'Mobile bills', icon: 'receipt' },
  { code: 'INTERNET_LANDLINE', name_ar: 'الإنترنت والأرضي', name_en: 'Internet & landline', icon: 'wifi', desc: 'فواتير التليفون الأرضي والإنترنت المنزلي' },
  { code: 'EDUCATION', name_ar: 'التعليم', name_en: 'Education', icon: 'school', desc: 'مصروفات المدارس والجامعات والتنسيق' },
  { code: 'UTILITIES', name_ar: 'المرافق العامة', name_en: 'Utilities', icon: 'bolt' },
  { code: 'UTIL_ELECTRICITY', parent: 'UTILITIES', name_ar: 'الكهرباء', name_en: 'Electricity', icon: 'bolt', desc: 'فواتير شركات توزيع الكهرباء' },
  { code: 'UTIL_WATER', parent: 'UTILITIES', name_ar: 'المياه', name_en: 'Water', icon: 'bolt' },
  { code: 'UTIL_GAS', parent: 'UTILITIES', name_ar: 'الغاز الطبيعي', name_en: 'Natural gas', icon: 'bolt' },
  { code: 'INSURANCE', name_ar: 'التأمينات', name_en: 'Insurance', icon: 'shield', desc: 'التأمينات الاجتماعية والتأمين الصحي وأقساط الوثائق' },
  { code: 'INSTALLMENTS', name_ar: 'الأقساط والتمويل', name_en: 'Installments', icon: 'bank', desc: 'سداد أقساط شركات التقسيط' },
  { code: 'GOVERNMENT', name_ar: 'خدمات حكومية', name_en: 'Government services', icon: 'receipt' },
  { code: 'DONATIONS', name_ar: 'التبرعات', name_en: 'Donations', icon: 'heart' },
];

const OPERATORS = [
  { key: 'VODAFONE', ar: 'فودافون', en: 'Vodafone', re: VF },
  { key: 'ETISALAT', ar: 'اتصالات', en: 'e&', re: ET },
  { key: 'ORANGE', ar: 'أورنج', en: 'Orange', re: OR },
  { key: 'WE', ar: 'WE', en: 'WE', re: WE },
];

const card = (op: (typeof OPERATORS)[number], denoms: number[], kind: 'CARD' | 'FAKKA'): Svc => ({
  code: `${op.key}_${kind}`, cat: kind === 'CARD' ? 'CARDS_TELECOM' : 'CHANGE_CARDS',
  name_ar: kind === 'CARD' ? `كارت ${op.ar}` : `فكة ${op.ar}`, name_en: kind === 'CARD' ? `${op.en} card` : `${op.en} small-change card`,
  kind: 'VOUCHER', inquiry: false, label: 'موبايل العميل', re: op.re,
  products: denoms.map((d) => ({ code: `${kind === 'CARD' ? 'C' : 'F'}${d}`, name_ar: `${kind === 'CARD' ? 'كارت' : 'فكة'} ${d} ج`, price: d * EGP })),
});

const bill = (code: string, cat: string, name_ar: string, name_en: string, label: string, re: string, max = 50_000, desc?: string): Svc => ({
  code, cat, name_ar, name_en, kind: 'BILL', inquiry: true, label, re, min: 1 * EGP, max: max * EGP, desc,
});

const SERVICES: Svc[] = [
  // ------------------------------------------------ شحن رصيد (لو مش موجود)
  ...OPERATORS.map((op): Svc => ({
    code: `${op.key}_TOPUP`, cat: 'MOBILE', name_ar: `شحن ${op.ar}`, name_en: `${op.en} top-up`,
    kind: 'TOPUP', inquiry: false, label: 'رقم الموبايل', re: op.re, min: 5 * EGP, max: 5_000 * EGP,
  })),
  // ------------------------------------------------ كروت الشحن والفكة (الفئات أمثلة)
  ...OPERATORS.map((op) => card(op, [10, 15, 25, 50, 100], 'CARD')),
  ...OPERATORS.map((op) => card(op, [2, 3, 5], 'FAKKA')),
  // ------------------------------------------------ تجديد الباقات (السعر بيكتبه التاجر = سعر الباقة)
  ...OPERATORS.map((op): Svc => ({
    code: `${op.key}_RENEW`, cat: 'RENEWALS', name_ar: `تجديد باقات ${op.ar}`, name_en: `${op.en} bundle renewal`,
    kind: 'TOPUP', inquiry: false, label: 'رقم الموبايل', re: op.re, min: 5 * EGP, max: 3_000 * EGP,
    desc: 'كنترول / فليكس / إنترنت — اكتب سعر الباقة بالظبط',
  })),
  // ------------------------------------------------ فواتير الموبايل
  ...OPERATORS.map((op) => bill(`${op.key}_BILL`, 'BILLS', `فاتورة ${op.ar}`, `${op.en} postpaid bill`, 'رقم الموبايل', op.re, 20_000)),
  // ------------------------------------------------ الإنترنت والأرضي
  bill('WE_LANDLINE_BILL', 'INTERNET_LANDLINE', 'فاتورة التليفون الأرضي', 'Landline bill (WE)', 'رقم التليفون الأرضي بالكود', LANDLINE, 20_000),
  bill('VODAFONE_HOME_INTERNET', 'INTERNET_LANDLINE', 'إنترنت فودافون المنزلي', 'Vodafone home internet', 'رقم التليفون الأرضي بالكود', LANDLINE, 20_000),
  bill('ORANGE_HOME_INTERNET', 'INTERNET_LANDLINE', 'إنترنت أورنج المنزلي', 'Orange home internet', 'رقم التليفون الأرضي بالكود', LANDLINE, 20_000),
  bill('ETISALAT_HOME_INTERNET', 'INTERNET_LANDLINE', 'إنترنت اتصالات المنزلي', 'e& home internet', 'رقم التليفون الأرضي بالكود', LANDLINE, 20_000),
  // ------------------------------------------------ التعليم
  bill('SCHOOL_FEES', 'EDUCATION', 'مصروفات المدارس الحكومية', 'Public school fees', 'الرقم القومي للطالب', NATIONAL_ID, 20_000),
  bill('AZHAR_FEES', 'EDUCATION', 'مصروفات المعاهد الأزهرية', 'Al-Azhar institutes fees', 'الرقم القومي للطالب', NATIONAL_ID, 20_000),
  bill('UNIVERSITY_FEES', 'EDUCATION', 'مصروفات الجامعات الحكومية', 'Public university fees', 'كود الطالب', digits(5, 14), 100_000),
  bill('PRIVATE_UNIVERSITY_FEES', 'EDUCATION', 'الجامعات والمعاهد الخاصة', 'Private universities & institutes', 'كود الطالب', digits(5, 14), 200_000),
  bill('TANSEEQ_FEES', 'EDUCATION', 'رسوم التنسيق الإلكتروني', 'University admission fees', 'رقم الجلوس', digits(5, 9), 5_000),
  // ------------------------------------------------ المرافق: الكهرباء
  ...[
    ['NORTH_CAIRO', 'شمال القاهرة', 'North Cairo'], ['SOUTH_CAIRO', 'جنوب القاهرة', 'South Cairo'], ['ALEXANDRIA', 'الإسكندرية', 'Alexandria'],
    ['CANAL', 'القناة', 'Canal'], ['NORTH_DELTA', 'شمال الدلتا', 'North Delta'], ['SOUTH_DELTA', 'جنوب الدلتا', 'South Delta'],
    ['BEHEIRA', 'البحيرة', 'Beheira'], ['MIDDLE_EGYPT', 'مصر الوسطى', 'Middle Egypt'], ['UPPER_EGYPT', 'مصر العليا', 'Upper Egypt'],
  ].map(([k, ar, en]) => bill(`ELEC_${k}`, 'UTIL_ELECTRICITY', `كهرباء ${ar}`, `${en} electricity`, 'رقم الاشتراك / العداد', digits(8, 16), 50_000)),
  // ------------------------------------------------ المرافق: المياه
  bill('WATER_CAIRO', 'UTIL_WATER', 'مياه القاهرة الكبرى', 'Greater Cairo water', 'رقم الحساب', digits(6, 14), 20_000),
  bill('WATER_GIZA', 'UTIL_WATER', 'مياه الجيزة', 'Giza water', 'رقم الحساب', digits(6, 14), 20_000),
  bill('WATER_ALEXANDRIA', 'UTIL_WATER', 'مياه الإسكندرية', 'Alexandria water', 'رقم الحساب', digits(6, 14), 20_000),
  bill('WATER_OTHER', 'UTIL_WATER', 'مياه باقي المحافظات', 'Other governorates water', 'رقم الحساب', digits(6, 14), 20_000),
  // ------------------------------------------------ المرافق: الغاز
  bill('GAS_TOWNGAS', 'UTIL_GAS', 'تاون جاس', 'Town Gas', 'رقم العميل', digits(6, 14), 20_000),
  bill('GAS_PETROTRADE', 'UTIL_GAS', 'بتروتريد', 'Petrotrade', 'رقم العميل', digits(6, 14), 20_000),
  bill('GAS_NATGAS', 'UTIL_GAS', 'ناتجاس', 'NatGas', 'رقم العميل', digits(6, 14), 20_000),
  bill('GAS_EGYPTGAS', 'UTIL_GAS', 'إيجيبت جاس', 'Egypt Gas', 'رقم العميل', digits(6, 14), 20_000),
  // ------------------------------------------------ التأمينات
  bill('SOCIAL_INSURANCE', 'INSURANCE', 'التأمينات الاجتماعية — اشتراكات', 'Social insurance contributions', 'الرقم التأميني', digits(6, 12), 100_000),
  bill('UHI_CONTRIBUTIONS', 'INSURANCE', 'التأمين الصحي الشامل', 'Universal health insurance', 'الرقم القومي', NATIONAL_ID, 50_000),
  bill('MISR_INSURANCE', 'INSURANCE', 'مصر للتأمين — أقساط الوثائق', 'Misr Insurance premiums', 'رقم الوثيقة', digits(5, 16), 100_000),
  bill('MISR_LIFE_INSURANCE', 'INSURANCE', 'مصر لتأمينات الحياة — أقساط', 'Misr Life Insurance premiums', 'رقم الوثيقة', digits(5, 16), 100_000),
  // ------------------------------------------------ الأقساط والتمويل
  bill('VALU_INSTALLMENT', 'INSTALLMENTS', 'أقساط فاليو', 'valU installments', 'رقم الموبايل المسجل', MOBILE, 100_000),
  bill('CONTACT_INSTALLMENT', 'INSTALLMENTS', 'أقساط كونتكت', 'Contact installments', 'رقم الموبايل المسجل', MOBILE, 100_000),
  bill('SOUHOOLA_INSTALLMENT', 'INSTALLMENTS', 'أقساط سهولة', 'Souhoola installments', 'رقم الموبايل المسجل', MOBILE, 100_000),
  bill('HALAN_INSTALLMENT', 'INSTALLMENTS', 'أقساط حالاً', 'Halan installments', 'رقم الموبايل المسجل', MOBILE, 100_000),
  // ------------------------------------------------ خدمات حكومية
  bill('TRAFFIC_FINES', 'GOVERNMENT', 'مخالفات المرور', 'Traffic fines', 'رقم الرخصة', digits(6, 14), 50_000),
  // ------------------------------------------------ التبرعات (التاجر بيكتب المبلغ)
  ...[
    ['DONATE_57357', 'مستشفى 57357', '57357 Hospital'], ['DONATE_MAGDI_YACOUB', 'مؤسسة مجدي يعقوب للقلب', 'Magdi Yacoub Foundation'],
    ['DONATE_FOOD_BANK', 'بنك الطعام المصري', 'Egyptian Food Bank'], ['DONATE_MISR_ELKHEIR', 'مؤسسة مصر الخير', 'Misr El Kheir'],
    ['DONATE_ORMAN', 'الأورمان', 'Al Orman'], ['DONATE_TAHYA_MISR', 'صندوق تحيا مصر', 'Tahya Misr Fund'],
    ['DONATE_ZAKAT_HOUSE', 'بيت الزكاة والصدقات', 'Zakat House'],
  ].map(([code, ar, en]): Svc => ({
    code: code!, cat: 'DONATIONS', name_ar: ar!, name_en: en!, kind: 'TOPUP', inquiry: false,
    label: 'موبايل المتبرع', re: MOBILE, min: 1 * EGP, max: 10_000 * EGP,
  })),
];

export async function seedMarketCatalog(database: Database): Promise<void> {
  const log = new Logger('MarketCatalog');
  const done = await database.db.selectFrom('catalog_seed_runs').select('name').where('name', '=', RUN).executeTakeFirst();
  if (done) return;

  const added = await database.tx(async (trx) => {
    const cats = await trx.selectFrom('service_categories').select(['id', 'code', 'parent_id', 'sort_order']).execute();
    const catId = new Map(cats.map((c) => [c.code, c.id]));
    let topSort = Math.max(0, ...cats.filter((c) => c.parent_id == null).map((c) => c.sort_order));
    const sortIn = new Map<number, number>();
    const out = { categories: [] as string[], services: [] as string[] };

    for (const c of CATEGORIES) {
      if (catId.has(c.code)) continue;
      const parentId = c.parent ? catId.get(c.parent) : null;
      if (c.parent && !parentId) continue;
      const sort = parentId ? (sortIn.get(parentId) ?? 0) + 10 : (topSort += 10);
      if (parentId) sortIn.set(parentId, sort);
      const r = await trx.insertInto('service_categories').values({
        code: c.code, parent_id: parentId ?? null, name_ar: c.name_ar, name_en: c.name_en, description_ar: c.desc ?? null,
        icon: c.icon, sort_order: sort, is_active: true,
      }).executeTakeFirstOrThrow();
      catId.set(c.code, Number(r.insertId));
      out.categories.push(c.code);
    }

    const existing = new Set((await trx.selectFrom('services').select('code').execute()).map((s) => s.code));
    const svcSort = new Map<number, number>();
    for (const s of SERVICES) {
      const categoryId = catId.get(s.cat);
      if (existing.has(s.code) || !categoryId) continue;
      const sort = (svcSort.get(categoryId) ?? 100) + 10;
      svcSort.set(categoryId, sort);
      const products = s.kind === 'VOUCHER' && s.products ? s.products : null;
      const r = await trx.insertInto('services').values({
        code: s.code, category_id: categoryId, name_ar: s.name_ar, name_en: s.name_en, description_ar: s.desc ?? null,
        kind: s.kind, pricing: products ? 'PRODUCTS' : 'RANGE', requires_inquiry: s.inquiry,
        input_label_ar: s.label, input_regex: s.re,
        min_amount: products ? 1 : s.min!, max_amount: products ? 100_000_000 : s.max!,
        customer_fee: 0, status: 'DISABLED', sort_order: sort,
      }).executeTakeFirstOrThrow();
      const id = Number(r.insertId);
      for (const [i, p] of (products ?? []).entries()) {
        await trx.insertInto('service_products').values({
          service_id: id, code: p.code, name_ar: p.name_ar, name_en: p.name_ar, description_ar: p.desc ?? null,
          price: p.price, status: 'ACTIVE', sort_order: (i + 1) * 10,
        }).execute();
      }
      out.services.push(s.code);
    }

    await trx.insertInto('catalog_seed_runs').values({ name: RUN, added: JSON.stringify(out) }).execute();
    return out;
  });
  if (added.categories.length || added.services.length) {
    log.warn(`Market catalog added: ${added.categories.length} categories, ${added.services.length} services (all disabled until routed)`);
  }
}

/** للاختبارات: عدد الخدمات في الكتالوج الجاهز */
export const MARKET_SERVICES_COUNT = SERVICES.length;
