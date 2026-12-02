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
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const syncTheme = () => {
      let preference: string | null = null;
      try { preference = localStorage.getItem('theme'); } catch {}
      const night = preference === 'dark' || (preference !== 'light' && systemTheme.matches);
      document.documentElement.classList.toggle('dark', night);
      setDarkMode(night);
    };
    syncTheme();
    systemTheme.addEventListener('change', syncTheme);
    try {
      setCollapsed(localStorage.getItem('sidebar-collapsed') === 'true');
    } catch {}
    return () => systemTheme.removeEventListener('change', syncTheme);
  }, []);
  const toggleTheme = () => {
    const nextTheme = !darkMode;
    document.documentElement.classList.toggle('dark', nextTheme);
    setDarkMode(nextTheme);
    try { localStorage.setItem('theme', nextTheme ? 'dark' : 'light'); } catch {}
  };
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [pathname]);
  useEffect(() => {
    if (isAuthenticated) { setAuthChecked(true); return; }
    restoreSession().finally(() => setAuthChecked(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!authChecked) {
    return (
      <div className="min-h-dvh bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-500">Loading…</p>
      </div>
    );
  }
  if (!isAuthenticated) return <LoginPage darkMode={darkMode} onToggleDarkMode={toggleTheme} />;

  return (
    <div className="flex h-dvh overflow-hidden bg-slate-50 font-sans print:block print:h-auto print:overflow-visible">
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
          <Header onToggleSidebar={() => setSidebarOpen(o => !o)} darkMode={darkMode} onToggleDarkMode={toggleTheme} />
        </div>
        <main ref={mainRef} tabIndex={0} className="app-content-scroll flex-1 overflow-y-auto min-w-0 min-h-0 overscroll-y-contain print:overflow-visible print:h-auto">
          <ErrorBoundary><div key={pathname}>{children}</div></ErrorBoundary>
        </main>
      </div>
      <ToastContainer />
    </div>
  );
};

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AppProvider><Shell>{children}</Shell></AppProvider>
);
