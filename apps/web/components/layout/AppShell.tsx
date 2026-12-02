'use client';
import React, { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AppProvider, useApp } from '../../context/AppContext';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { ToastContainer } from '../common/Toast';
import { LoginPage } from '../auth/LoginPage';
import { ProfileSetupModal } from '../modals/ProfileSetupModal';

// Sidebar ids -> routes
const ROUTES: Record<string, string> = {
  dashboard: '/', calendar: '/calendar', 'my-bookings': '/my-bookings', 'all-bookings': '/all-bookings',
  'room-requests': '/room-requests', 'it-tasks': '/it-tasks', 'admin-services': '/admin-services', reports: '/reports', admin: '/admin',
};
const viewFromPath = (p: string) => Object.entries(ROUTES).find(([, r]) => r === p)?.[0] ?? 'dashboard';

const Shell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, restoreSession, needsProfileSetup, settings, currentUser } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('sidebar-collapsed') === 'true');
      setDarkMode(localStorage.getItem('theme') === 'dark');
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try { localStorage.setItem('theme', darkMode ? 'dark' : 'light'); } catch {}
  }, [darkMode]);
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [pathname]);
  useEffect(() => {
    if (isAuthenticated) { setAuthChecked(true); return; }
    restoreSession().finally(() => setAuthChecked(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-indigo-50 via-white to-amber-50 flex items-center justify-center">
        <p className="text-sm text-slate-500">Loading…</p>
      </div>
    );
  }
  if (!isAuthenticated) return <LoginPage />;

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 font-sans print:block print:h-auto print:overflow-visible">
      {needsProfileSetup && <ProfileSetupModal />}
      {settings.maintenanceMode && currentUser.role !== 'ADMIN' && (
        <div className="fixed top-0 left-0 right-0 z-50 bg-amber-500 text-white text-center py-2 px-4 text-sm font-medium shadow-lg print:hidden">
          {settings.maintenanceMessage || 'Portal is under maintenance. Bookings are temporarily disabled.'}
        </div>
      )}
      <div className="print:hidden">
        <Sidebar
          activeView={viewFromPath(pathname)}
          setActiveView={id => router.push(ROUTES[id] ?? '/')}
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed(c => { try { localStorage.setItem('sidebar-collapsed', String(!c)); } catch {} return !c; })}
        />
      </div>
      <div className={`flex-1 flex flex-col min-w-0 transition-[margin] duration-300 ${collapsed ? 'lg:ml-[72px]' : 'lg:ml-64'} print:ml-0 print:w-full`}>
        <div className="print:hidden">
          <Header onToggleSidebar={() => setSidebarOpen(o => !o)} darkMode={darkMode} onToggleDarkMode={() => setDarkMode(d => !d)} />
        </div>
        <main ref={mainRef} className="flex-1 overflow-auto min-w-0 print:overflow-visible print:h-auto">
          <ErrorBoundary><div key={pathname} className="animate-fade-in">{children}</div></ErrorBoundary>
        </main>
      </div>
      <ToastContainer />
    </div>
  );
};

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AppProvider><Shell>{children}</Shell></AppProvider>
);
