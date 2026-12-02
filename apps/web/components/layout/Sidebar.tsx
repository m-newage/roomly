'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { UserRole, BookingStatus } from '../../types';
import { CalendarDays, LayoutDashboard, MonitorSmartphone, Settings, Clock, LogOut, Users, X, Coffee, PanelLeftClose, PanelLeftOpen, ChevronUp, ShieldCheck, FileBarChart2, Inbox } from 'lucide-react';
import styles from './Sidebar.module.css';

interface SidebarProps {
  activeView: string;
  setActiveView: (view: string) => void;
  isOpen: boolean;
  onClose: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ activeView, setActiveView, isOpen, onClose, collapsed = false, onToggleCollapse }) => {
  const { currentUser, logout, settings, bookings } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [menuOpen]);
  const pendingRequests = bookings.filter(b => b.status === BookingStatus.REQUESTED).length;
  const menuItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Workspace', roles: [UserRole.EMPLOYEE, UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'calendar', label: 'Calendar', icon: CalendarDays, group: 'Workspace', roles: [UserRole.EMPLOYEE, UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'my-bookings', label: 'My Bookings', icon: Clock, group: 'Workspace', roles: [UserRole.EMPLOYEE, UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'all-bookings', label: 'All Bookings', icon: Users, group: 'Workspace', roles: [UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'room-requests', label: 'Room Requests', icon: Inbox, group: 'Workspace', roles: [UserRole.TEAM_LEAD, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'it-tasks', label: 'IT Queue', icon: MonitorSmartphone, group: 'Management', roles: [UserRole.IT, UserRole.ADMIN] },
    { id: 'admin-services', label: 'Admin Services', icon: Coffee, group: 'Management', roles: [UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN] },
    { id: 'reports', label: 'Reports', icon: FileBarChart2, group: 'Management', roles: [UserRole.ADMINISTRATION, UserRole.RECEPTION, UserRole.IT, UserRole.ADMIN] },
    { id: 'admin', label: 'Admin & Settings', icon: Settings, group: 'Management', roles: [UserRole.ADMIN] },
  ];
  const filteredItems = menuItems.filter(item => item.roles.includes(currentUser.role));
  const initials = currentUser.name.trim().split(/\s+/).slice(0, 2).map(n => n[0] || '').join('').toUpperCase();

  const brandMark = (
    <svg className={styles.brandMark} viewBox="0 0 64 64" width={36} height={36} aria-hidden="true">
            <defs><linearGradient id="roomlyMarkGrad" x1="8" y1="8" x2="56" y2="58" gradientUnits="userSpaceOnUse"><stop stopColor="var(--mark-from)" /><stop offset="1" stopColor="var(--mark-to)" /></linearGradient></defs>
            <rect width="64" height="64" rx="17" fill="url(#roomlyMarkGrad)" />
            <path d="M19 12h22a10 10 0 0 1 10 10v24H39V28a4 4 0 0 0-4-4H19V12Z" fill="var(--bg)" />
            <rect x="20" y="25" width="19" height="20" rx="2" fill="var(--bg)" opacity=".55" />
          </svg>
  );

  return (
    <>
      {isOpen && <div className={styles.overlay} onClick={onClose} />}
      <aside className={`${styles.sidebar} ${isOpen ? styles.open : ''} ${collapsed ? styles.collapsed : ''}`} aria-label="Main navigation">
        <div className={styles.brand}>
          {onToggleCollapse && collapsed ? (
            <button type="button" onClick={onToggleCollapse} className={styles.markButton} title="Expand sidebar" aria-label="Expand sidebar" aria-expanded={false}>
              {brandMark}
              <span className={styles.markToggle} aria-hidden="true"><PanelLeftOpen size={18} /></span>
            </button>
          ) : <span className={styles.markButton}>{brandMark}</span>}
          <div className={styles.brandText}>
            <span className={styles.brandName}>{settings.portalName || 'Roomly'}</span>
            <span className={styles.brandCaption}>Booking portal</span>
          </div>
          {onToggleCollapse && !collapsed && <button type="button" onClick={onToggleCollapse} className={styles.collapseButton} title="Collapse sidebar" aria-label="Collapse sidebar" aria-expanded={true}>
            <PanelLeftClose size={17} aria-hidden="true" />
          </button>}
          <button type="button" aria-label="Close navigation" onClick={onClose} className={styles.close}><X size={19} /></button>
        </div>

        <nav className={styles.navigation} aria-label="Workspace">
          {['Workspace', 'Management'].map(group => {
            const items = filteredItems.filter(item => item.group === group);
            if (!items.length) return null;
            return (
              <div className={styles.navGroup} key={group}>
                <p className={styles.groupLabel}>{group}</p>
                {items.map(item => {
                  const isActive = activeView === item.id;
                  return (
                    <button type="button" key={item.id} onClick={() => { setActiveView(item.id); onClose(); }}
                      className={`${styles.navItem} ${isActive ? styles.active : ''}`}
                      aria-current={isActive ? 'page' : undefined} title={collapsed ? item.label : undefined}>
                      <item.icon size={19} strokeWidth={1.8} className={styles.navIcon} aria-hidden="true" />
                      <span className={styles.navLabel}>{item.label}</span>
                      {isActive && !(item.id === 'room-requests' && pendingRequests > 0) && <span className={styles.activeDot} aria-hidden="true" />}
                      {item.id === 'room-requests' && pendingRequests > 0 && <span className={styles.badge} aria-label={`${pendingRequests} pending requests`}>{pendingRequests}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className={styles.footer} ref={menuRef}>
          {menuOpen && (
            <div className={styles.menu} role="menu" aria-label="Account">
              <div className={styles.menuHeader}>
                <div className={styles.menuAvatar}>{initials}</div>
                <div className={styles.profileText}>
                  <p className={styles.menuName}>{currentUser.name}</p>
                  <p className={styles.menuEmail}>{currentUser.email}</p>
                </div>
              </div>
              <div className={styles.menuRole}>
                <ShieldCheck size={17} strokeWidth={1.8} aria-hidden="true" />
                <div className={styles.profileText}>
                  <p className={styles.menuRoleName}>{settings.portalName || 'Roomly'}</p>
                  <p className={styles.menuRoleSub}>{currentUser.role.toLowerCase().replace(/_/g, ' ')}</p>
                </div>
              </div>
              <div className={styles.menuDivider} />
              {currentUser.role === UserRole.ADMIN && (
                <button type="button" role="menuitem" className={styles.menuItem} onClick={() => { setActiveView('admin'); setMenuOpen(false); onClose(); }}>
                  <Settings size={17} strokeWidth={1.8} aria-hidden="true" /><span>Settings</span>
                </button>
              )}
              <button type="button" role="menuitem" className={styles.menuItem} onClick={() => { setActiveView('my-bookings'); setMenuOpen(false); onClose(); }}>
                <Clock size={17} strokeWidth={1.8} aria-hidden="true" /><span>My bookings</span>
              </button>
              <div className={styles.menuDivider} />
              <button type="button" role="menuitem" className={styles.menuItem} onClick={() => { setMenuOpen(false); logout(); onClose(); }}>
                <LogOut size={17} strokeWidth={1.8} aria-hidden="true" /><span>Sign out</span>
              </button>
            </div>
          )}
          <button type="button" className={styles.profile} onClick={() => setMenuOpen(o => !o)} aria-haspopup="menu" aria-expanded={menuOpen}
            title={collapsed ? `${currentUser.name} · ${currentUser.role.toLowerCase().replace(/_/g, ' ')}` : undefined}>
            <div className={styles.avatar}>{initials}</div>
            <div className={styles.profileText}>
              <p className={styles.userName}>{currentUser.name}</p>
              <p className={styles.userRole}>{currentUser.role.toLowerCase().replace(/_/g, ' ')}</p>
            </div>
            <ChevronUp size={16} className={`${styles.profileChevron} ${menuOpen ? styles.chevronOpen : ''}`} aria-hidden="true" />
          </button>
        </div>
      </aside>
    </>
  );
};
