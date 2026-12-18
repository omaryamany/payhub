import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { Layout } from './components/Layout';
import { setupInstall } from './components/InstallApp';
import { AgentDetailPage, AgentsPage } from './pages/Agents';
import { DashboardPage } from './pages/Dashboard';
import { ChangePasswordPage, LoginPage } from './pages/Login';
import { ProvidersPage, TopupsPage, TransactionDetailPage, TransactionsPage } from './pages/Operations';
import { AdminsPage, AuditPage, LedgerPage } from './pages/Settings';
import { ServicesPage } from './pages/Catalog';
import { AdjustmentsPage, ReportsPage } from './pages/Finance';
import { MyAccountPage } from './pages/Account';
import './styles.css';
import { DemoSmsPage } from './pages/DemoSms';
import { AnnouncementsPage } from './pages/Announcements';
import { ProviderDetailPage } from './pages/ProviderDetail';
import { SmsSettingsPage } from './pages/SmsSettings';
import { DisputeDetailPage, DisputesPage, ReconRunPage, ReconciliationPage, RiskPage } from './pages/Control';

function Guard({ perm, children }: { perm: string; children: React.ReactNode }) {
  const { can } = useAuth();
  return can(perm) ? <>{children}</> : <div className="alert bad">ليس لديك صلاحية لهذه الصفحة</div>;
}

function App() {
  const { me, loading, can } = useAuth();
  if (loading) return <div className="splash">PayHub</div>;
  if (!me) return <LoginPage />;
  if (me.must_change_password) return <ChangePasswordPage />;

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={can('dashboard.view') ? <DashboardPage /> : <Navigate to={can('transactions.view') ? '/transactions' : '/account'} />} />
        <Route path="transactions" element={<Guard perm="transactions.view"><TransactionsPage /></Guard>} />
        <Route path="transactions/:id" element={<Guard perm="transactions.view"><TransactionDetailPage /></Guard>} />
        <Route path="agents" element={<Guard perm="agents.view"><AgentsPage /></Guard>} />
        <Route path="agents/:id" element={<Guard perm="agents.view"><AgentDetailPage /></Guard>} />
        <Route path="topups" element={<Guard perm="topups.view"><TopupsPage /></Guard>} />
        <Route path="providers" element={<Guard perm="providers.view"><ProvidersPage /></Guard>} />
        <Route path="providers/:id" element={<Guard perm="providers.view"><ProviderDetailPage /></Guard>} />
        <Route path="services" element={<Guard perm="services.view"><ServicesPage /></Guard>} />
        <Route path="disputes" element={<Guard perm="disputes.view"><DisputesPage /></Guard>} />
        <Route path="disputes/:id" element={<Guard perm="disputes.view"><DisputeDetailPage /></Guard>} />
        <Route path="risk" element={<Guard perm="risk.view"><RiskPage /></Guard>} />
        <Route path="reconciliation" element={<Guard perm="reconciliation.view"><ReconciliationPage /></Guard>} />
        <Route path="reconciliation/:id" element={<Guard perm="reconciliation.view"><ReconRunPage /></Guard>} />
        <Route path="announcements" element={<Guard perm="announcements.manage"><AnnouncementsPage /></Guard>} />
        <Route path="adjustments" element={<Guard perm="adjustments.request"><AdjustmentsPage /></Guard>} />
        <Route path="reports" element={<Guard perm="reports.view"><ReportsPage /></Guard>} />
        <Route path="account" element={<MyAccountPage />} />
        <Route path="ledger" element={<Guard perm="ledger.view"><LedgerPage /></Guard>} />
        <Route path="audit" element={<Guard perm="audit.view"><AuditPage /></Guard>} />
        <Route path="admins" element={<Guard perm="admins.manage"><AdminsPage /></Guard>} />
        <Route path="sms" element={<Guard perm="sms.view"><SmsSettingsPage /></Guard>} />
        <Route path="demo-sms" element={<Guard perm="agents.kyc"><DemoSmsPage /></Guard>} />
        <Route path="*" element={<Navigate to="/" />} />
      </Route>
    </Routes>
  );
}

setupInstall();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
