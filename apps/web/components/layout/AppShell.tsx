'use client';
import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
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
  const toggleTheme = (origin?: { x: number; y: number }) => {
    const next = !darkMode;
    const root = document.documentElement;
    const apply = () => {
      flushSync(() => setDarkMode(next));
      root.classList.toggle('dark', next);
    };
    try { localStorage.setItem('theme', next ? 'dark' : 'light'); } catch {}
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    type VT = { ready: Promise<void>; finished: Promise<void> };
    const start = (document as Document & { startViewTransition?: (cb: () => void) => VT }).startViewTransition;
    // Freeze per-element transitions while the theme flips so nothing fades out of step.
    root.classList.add('theme-switching');
    const done = () => requestAnimationFrame(() => root.classList.remove('theme-switching'));
    if (!start || reduced) { apply(); done(); return; }
    const x = origin?.x ?? window.innerWidth / 2;
    const y = origin?.y ?? 0;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const transition = start.call(document, apply);
    transition.ready.then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 550, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' },
      );
    }).catch(() => {});
    transition.finished.finally(done);
  };
  useEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [pathname]);
  useEffect(() => {
    if (isAuthenticated) { setAuthChecked(true); return; }
    restoreSession().finally(() => setAuthChecked(true));
    // Session restore must run exactly once on mount.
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
      <div className={`flex-1 flex flex-col min-w-0 transition-[margin-left] duration-[240ms] ease-[cubic-bezier(.4,0,.2,1)] ${collapsed ? 'lg:ml-[72px]' : 'lg:ml-64'} print:ml-0 print:w-full`}>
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
