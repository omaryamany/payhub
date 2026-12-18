import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { get } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Icon, type IconName } from './Icon';
import { InstallApp } from './InstallApp';
import { count } from './ui';

type CountKey = 'review' | 'topups' | 'fundings' | 'kyc' | 'disputes' | 'adjustments' | 'recon' | 'risk';
interface NavItem { to: string; label: string; perm: string; icon: IconName; countKey?: CountKey }
const HOT: CountKey[] = ['review', 'disputes'];

const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'التشغيل',
    items: [
      { to: '/', label: 'الرئيسية', perm: 'dashboard.view', icon: 'home' },
      { to: '/transactions', label: 'العمليات', perm: 'transactions.view', icon: 'list', countKey: 'review' },
      { to: '/disputes', label: 'الشكاوى', perm: 'disputes.view', icon: 'ticket', countKey: 'disputes' },
      { to: '/agents', label: 'الوكلاء', perm: 'agents.view', icon: 'store', countKey: 'kyc' },
      { to: '/topups', label: 'شحن المحافظ', perm: 'topups.view', icon: 'wallet', countKey: 'topups' },
      { to: '/providers', label: 'المزودين', perm: 'providers.view', icon: 'server', countKey: 'fundings' },
      { to: '/announcements', label: 'الإعلانات', perm: 'announcements.manage', icon: 'message' },
    ],
  },
  {
    title: 'المالية',
    items: [
      { to: '/adjustments', label: 'تسويات المحافظ', perm: 'adjustments.request', icon: 'scale', countKey: 'adjustments' },
      { to: '/reconciliation', label: 'مطابقة المزودين', perm: 'reconciliation.view', icon: 'compare', countKey: 'recon' },
      { to: '/reports', label: 'التقارير', perm: 'reports.view', icon: 'chart' },
      { to: '/ledger', label: 'الحسابات', perm: 'ledger.view', icon: 'book' },
    ],
  },
  {
    title: 'الرقابة',
    items: [
      { to: '/risk', label: 'المخاطر والاحتيال', perm: 'risk.view', icon: 'radar', countKey: 'risk' },
      { to: '/audit', label: 'سجل التدقيق', perm: 'audit.view', icon: 'shield' },
    ],
  },
  {
    title: 'الإعدادات',
    items: [
      { to: '/services', label: 'الكتالوج والعمولات', perm: 'services.view', icon: 'grid' },
      { to: '/admins', label: 'المستخدمين', perm: 'admins.manage', icon: 'users' },
      { to: '/sms', label: 'الرسائل (SMS)', perm: 'sms.view', icon: 'message' },
      ...(import.meta.env.VITE_DEMO === 'true' ? [{ to: '/demo-sms', label: 'رسائل SMS التجريبية', perm: 'agents.kyc', icon: 'message' as const }] : []),
    ],
  },
];

type Counts = Record<CountKey, number>;
interface DashboardCounts {
  pendingTopups: { count: number };
  pendingFundings: number;
  agents: Record<string, number>;
  queues: { disputes: number; riskOpen: number; reconOpen: number; pendingAdjustments: number; manualReview: number };
}

/** أعداد "مستنياك" جنب كل قسم — بتتحدث مع كل تنقّل وكل دقيقة */
function useNavCounts(enabled: boolean): Counts | null {
  const { pathname } = useLocation();
  const [counts, setCounts] = useState<Counts | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => get<DashboardCounts>('/admin/dashboard')
      .then((d) => alive && setCounts({
        review: d.queues.manualReview, topups: d.pendingTopups.count, fundings: d.pendingFundings, kyc: d.agents.PENDING_KYC ?? 0,
        disputes: d.queues.disputes, adjustments: d.queues.pendingAdjustments, recon: d.queues.reconOpen, risk: d.queues.riskOpen,
      }))
      .catch(() => undefined); // العدّاد تجميلي — ما نعطلش الصفحة لو فشل
    void load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [enabled, pathname]);
  return counts;
}

export function Layout() {
  const { me, can, logout } = useAuth();
  const counts = useNavCounts(can('dashboard.view'));
  const initial = me?.full_name?.trim().charAt(0) ?? '؟';
  // الموبايل: القايمة درج بيطلع من الجنب، وبيتقفل مع أي تنقّل أو Esc
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setMenuOpen(false); }, [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => { document.removeEventListener('keydown', onKey); document.body.classList.remove('no-scroll'); };
  }, [menuOpen]);
  const waiting = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="shell">
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="افتح القايمة" aria-expanded={menuOpen} aria-controls="main-sidebar" onClick={() => setMenuOpen(true)}>
          <Icon name="list" size={22} />
          {waiting > 0 && <span className="dot" aria-hidden />}
        </button>
        <div className="brand">
          <span className="brand-mark"><Icon name="bolt" size={16} /></span>
          PayHub
        </div>
        <NavLink to="/account" className="avatar topbar-avatar" aria-label="حسابي">{initial}</NavLink>
      </header>
      {menuOpen && <div className="drawer-backdrop" onClick={() => setMenuOpen(false)} aria-hidden />}
      <aside id="main-sidebar" className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="brand">
          <span className="brand-mark"><Icon name="bolt" size={18} /></span>
          PayHub
          <button type="button" className="icon-btn drawer-close" aria-label="اقفل القايمة" onClick={() => setMenuOpen(false)}><Icon name="close" size={20} /></button>
        </div>
        <nav aria-label="القائمة الرئيسية">
          {GROUPS.map((g) => {
            const items = g.items.filter((n) => can(n.perm));
            if (!items.length) return null;
            return (
              <div key={g.title} style={{ display: 'contents' }}>
                <div className="nav-group">{g.title}</div>
                {items.map((n) => {
                  const c = n.countKey && counts ? counts[n.countKey] : 0;
                  return (
                    <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
                      <Icon name={n.icon} />
                      <span className="nav-label">{n.label}</span>
                      {c > 0 && <span className={`nav-count ${n.countKey && HOT.includes(n.countKey) ? 'hot' : ''}`} aria-label={`${count(c)} مستني`}>{count(c)}</span>}
                    </NavLink>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/account" className={({ isActive }) => `who ${isActive ? 'active' : ''}`} title="حسابي والأمان">
            <span className="avatar" aria-hidden>{initial}</span>
            <span className="who-text">
              <strong>{me?.full_name}</strong>
              <small>{me?.role_name} · حسابي</small>
            </span>
          </NavLink>
          <InstallApp />
          <button className="btn ghost sm" onClick={() => void logout()}><Icon name="logout" size={16} />تسجيل خروج</button>
        </div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
