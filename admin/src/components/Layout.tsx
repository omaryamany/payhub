import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';

const NAV: { to: string; label: string; perm: string; icon: string }[] = [
  { to: '/', label: 'الرئيسية', perm: 'dashboard.view', icon: '◧' },
  { to: '/transactions', label: 'العمليات', perm: 'transactions.view', icon: '⇄' },
  { to: '/agents', label: 'الوكلاء', perm: 'agents.view', icon: '◉' },
  { to: '/topups', label: 'شحن المحافظ', perm: 'topups.view', icon: '＋' },
  { to: '/adjustments', label: 'تسويات المحافظ', perm: 'adjustments.request', icon: '±' },
  { to: '/reports', label: 'التقارير', perm: 'reports.view', icon: '▤' },
  { to: '/providers', label: 'المزودين', perm: 'providers.view', icon: '⛁' },
  { to: '/services', label: 'الخدمات والعمولات', perm: 'services.view', icon: '☰' },
  { to: '/ledger', label: 'الحسابات', perm: 'ledger.view', icon: '∑' },
  { to: '/audit', label: 'سجل التدقيق', perm: 'audit.view', icon: '⚑' },
  { to: '/admins', label: 'المستخدمين', perm: 'admins.manage', icon: '⚙' },
  ...(import.meta.env.VITE_DEMO === 'true' ? [{ to: '/demo-sms', label: 'رسائل SMS التجريبية', perm: 'agents.kyc', icon: '✉' }] : []),
];

export function Layout() {
  const { me, can, logout } = useAuth();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">PayHub</div>
        <nav>
          {NAV.filter((n) => can(n.perm)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
              <span className="nav-icon" aria-hidden>{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/account" className={({ isActive }) => `who ${isActive ? 'active' : ''}`} title="حسابي والأمان">
            <strong>{me?.full_name}</strong>
            <small>{me?.role_name} • حسابي</small>
          </NavLink>
          <button className="btn ghost wide" onClick={() => void logout()}>تسجيل خروج</button>
        </div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
