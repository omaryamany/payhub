import { Link } from 'react-router-dom';
import { get } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon, type IconName } from '../components/Icon';
import { Badge, Card, ErrorBox, PageHeader, count, money, useLoad } from '../components/ui';
import { VolumeChart, type Point } from '../components/VolumeChart';

interface Summary {
  today: {
    successCount: number; successVolume: number; netMargin: number; failedCount: number;
    pendingCount: number; manualReviewCount: number; successRate: number | null;
  };
  agents: Record<string, number>;
  pendingTopups: { count: number; amount: number };
  pendingFundings: number;
  providers: { id: number; name: string; status: string; floatBalance: number; lowFloat: boolean }[];
  series: Point[];
  ledger: { balanced: boolean; debitTotal: number; creditTotal: number; commissionIncomeTotal: number; holdBalance: number };
  queues: { disputes: number; riskOpen: number; reconOpen: number; pendingAdjustments: number; manualReview: number };
}

interface TxRow {
  id: number; public_ref: string; status: string; amount: number; billing_account_masked: string;
  created_at: string; shop_name: string; agent_code: string; service: string;
}

const time = new Intl.DateTimeFormat('ar-EG', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' });
const cairoHour = () => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(new Date()));

export function DashboardPage() {
  const { me, can } = useAuth();
  const { data, error, reload } = useLoad(() => get<Summary>('/admin/dashboard'), []);
  const recent = useLoad(
    () => (can('transactions.view') ? get<{ items: TxRow[] }>('/admin/transactions?page=1') : Promise.resolve({ items: [] as TxRow[] })),
    [],
  );
  const firstName = me?.full_name?.trim().split(/\s+/)[0] ?? '';
  const greeting = cairoHour() < 12 ? 'صباح الخير' : 'مساء الخير';

  return (
    <>
      <PageHeader
        title={`${greeting}${firstName ? `، ${firstName}` : ''}`}
        subtitle="ده ملخص النهارده بتوقيت القاهرة"
        actions={<button className="btn" onClick={() => { void reload(); void recent.reload(); }}><Icon name="refresh" size={16} />تحديث</button>}
      />
      <ErrorBox error={error} />
      {data && (
        <>
          {!data.ledger.balanced && (
            <div className="alert bad" role="alert">
              <Icon name="alert" />
              <span><strong>ميزان المراجعة مش متوازن</strong> — مدين {money(data.ledger.debitTotal)} / دائن {money(data.ledger.creditTotal)}. أوقف العمليات وراجع فورًا.</span>
            </div>
          )}

          <TodoSection data={data} can={can} />

          <div className="tiles">
            <div className="tile dark">
              <span className="muted">حجم العمليات الناجحة</span>
              <strong>{money(data.today.successVolume)}</strong>
              <small className="tile-accent">{count(data.today.successCount)} عملية النهارده</small>
            </div>
            <Tile label="صافي ربح الشركة" value={money(data.today.netMargin)} sub="عمولة المزود − عمولة الوكيل" />
            <Tile
              label="نسبة النجاح"
              value={data.today.successRate === null ? '—' : `${(data.today.successRate * 100).toFixed(1)}%`}
              sub={`${count(data.today.failedCount)} فشلت واترد مبلغها`}
            />
            <Tile label="محجوز لعمليات شغالة" value={money(data.ledger.holdBalance)} sub={`${count(data.today.pendingCount)} قيد التأكيد · بتتابع لوحدها مع المزود`} />
          </div>

          {can('transactions.view') && (
            <section className="card flush">
              <div className="card-head">
                <h2>آخر العمليات</h2>
                <Link to="/transactions">كل العمليات</Link>
              </div>
              <ErrorBox error={recent.error} />
              {recent.data && recent.data.items.length === 0 && <div className="empty">لسه مفيش عمليات</div>}
              {recent.data && recent.data.items.length > 0 && (
                <table className="table nowrap">
                  <thead><tr><th>المرجع</th><th>الوقت</th><th>الوكيل</th><th>الخدمة</th><th>رقم العميل</th><th className="end">المبلغ</th><th>الحالة</th></tr></thead>
                  <tbody>
                    {recent.data.items.slice(0, 6).map((t) => (
                      <tr key={t.id} className={t.status === 'MANUAL_REVIEW' ? 'flagged' : ''}>
                        <td><Link to={`/transactions/${t.id}`} className="mono">{t.public_ref}</Link></td>
                        <td>{time.format(new Date(t.created_at))}</td>
                        <td>{t.shop_name} <span className="muted mono small">{t.agent_code}</span></td>
                        <td>{t.service}</td>
                        <td className="mono" dir="ltr">{t.billing_account_masked}</td>
                        <td className="end">{money(t.amount)}</td>
                        <td><Badge status={t.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <div className="split">
            <Card title="حجم العمليات الناجحة — آخر 14 يوم">
              <VolumeChart points={data.series} />
            </Card>
            <Card title="أرصدة المزودين" actions={can('providers.view') ? <Link to="/providers">إدارة المزودين</Link> : undefined}>
              <ProviderFloats providers={data.providers} />
            </Card>
          </div>
        </>
      )}
    </>
  );
}

/** "مطلوب منك دلوقتي": كل حاجة مستنية قرار بشري، بالترتيب حسب الخطورة */
function TodoSection({ data, can }: { data: Summary; can: (p: string) => boolean }) {
  const low = data.providers.filter((p) => p.lowFloat);
  const all: { show: boolean; n: number; title: string; sub: string; to: string; icon: IconName; tone: 'bad' | 'warn' }[] = [
    {
      show: can('transactions.view'), n: data.today.manualReviewCount, title: 'عمليات محتاجة حل يدوي',
      sub: 'المزود ما ردش — فلوس الوكيل محجوزة لحد ما تحسمها', to: '/transactions?status=MANUAL_REVIEW', icon: 'flag', tone: 'bad',
    },
    {
      show: can('disputes.view'), n: data.queues.disputes, title: 'شكاوى مفتوحة',
      sub: 'وكلاء مستنيين رد على عمليات اشتكوا منها', to: '/disputes', icon: 'ticket', tone: 'bad',
    },
    {
      show: can('topups.view'), n: data.pendingTopups.count, title: 'طلبات شحن محافظ',
      sub: data.pendingTopups.count ? `إجمالي ${money(data.pendingTopups.amount)}` : 'مفيش طلبات مستنية', to: '/topups?status=PENDING', icon: 'wallet', tone: 'warn',
    },
    {
      show: can('providers.view'), n: low.length, title: 'مزودين رصيدهم قليل',
      sub: low.length ? low.map((p) => p.name).join('، ') : 'كل المزودين رصيدهم كويس', to: '/providers', icon: 'server', tone: 'bad',
    },
    {
      show: can('providers.view'), n: data.pendingFundings, title: 'طلبات تمويل مزودين',
      sub: 'محتاجة موافقة شخص تاني', to: '/providers', icon: 'scale', tone: 'warn',
    },
    {
      show: can('adjustments.approve'), n: data.queues.pendingAdjustments, title: 'تسويات محافظ مستنية موافقة',
      sub: 'منها ردود مبالغ لشكاوى', to: '/adjustments', icon: 'scale', tone: 'warn',
    },
    {
      show: can('reconciliation.view'), n: data.queues.reconOpen, title: 'فروق مع المزودين',
      sub: 'عمليات مختلفة بين كشفنا وكشف المزود', to: '/reconciliation', icon: 'compare', tone: 'bad',
    },
    {
      show: can('risk.view'), n: data.queues.riskOpen, title: 'تنبيهات مخاطر',
      sub: 'عمليات اتمنعت أو اتعلم عليها للمراجعة', to: '/risk', icon: 'radar', tone: 'warn',
    },
    {
      show: can('agents.view'), n: data.agents.PENDING_KYC ?? 0, title: 'وكلاء مستنيين مراجعة',
      sub: 'بيانات وكلاء جداد لسه ما اتراجعتش', to: '/agents?status=PENDING_KYC', icon: 'store', tone: 'warn',
    },
  ];
  const cards = all.filter((c) => c.show);

  const pending = cards.filter((c) => c.n > 0);
  if (cards.length === 0) return null;
  return (
    <>
      <h2 className="section-title">مطلوب منك دلوقتي</h2>
      {pending.length === 0 && (
        <div className="all-clear"><Icon name="check" />مفيش حاجة مستنياك. كل العمليات والطلبات ماشية لوحدها.</div>
      )}
      {pending.length > 0 && (
        <div className="todo-cards">
          {pending.map((c) => (
            <Link key={c.title} to={c.to} className={`todo-card ${c.tone}`}>
              <div className="todo-top">
                <span className="todo-icon"><Icon name={c.icon} /></span>
                <strong>{count(c.n)}</strong>
              </div>
              <span className="todo-title">{c.title}</span>
              <small className="muted">{c.sub}</small>
              <span className="todo-go">افتح<Icon name="chevron" size={14} /></span>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function ProviderFloats({ providers }: { providers: Summary['providers'] }) {
  if (!providers.length) return <div className="empty">مفيش مزودين متسجلين</div>;
  const max = Math.max(...providers.map((p) => p.floatBalance), 1);
  return (
    <div className="float-list">
      {providers.map((p) => (
        <div key={p.id} className="float-row">
          <div className="float-head">
            <span><span className={`dot${p.status === 'ACTIVE' ? '' : ' off'}`} />{p.name}{p.status !== 'ACTIVE' && <span className="muted small"> · موقوف</span>}</span>
            <strong className={p.lowFloat ? 'neg' : ''}>{money(p.floatBalance)}</strong>
          </div>
          <div className={`meter${p.lowFloat ? ' low' : ''}`} role="img" aria-label={`رصيد ${p.name}${p.lowFloat ? ' — قليل' : ''}`}>
            <span style={{ width: `${Math.max(2, (Math.max(0, p.floatBalance) / max) * 100)}%` }} />
          </div>
          {p.lowFloat && <small className="neg">الرصيد قرب يخلص — موّله قبل ما العمليات تقف</small>}
        </div>
      ))}
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <span className="muted">{label}</span>
      <strong>{value}</strong>
      {sub && <small className="muted">{sub}</small>}
    </div>
  );
}
