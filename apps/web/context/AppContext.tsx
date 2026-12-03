'use client';
import React, { createContext, useContext, useState, useEffect, useRef, ReactNode, useCallback } from 'react';
import { blocksRoom, Booking, Room, User, UserRole, ITRequirements, AuditLogEntry, BlockedSlot, AppNotification, BookingStatus, PortalSettings, SmtpSettings, Company, Department, Designation, ManagedUser, DatabaseSettings, RoomBlockConfig, Facility, ServiceStatus, RecurrenceRule, RecurringBookingsResult, MAX_RECURRING_INSTANCES } from '../types';
import { partsInZone, resolveTz, zonedToInstant } from '../components/shared/portalTime';
import { authApi, clearCsrfCookie, roomsApi, bookingsApi, usersApi, companiesApi, departmentsApi, designationsApi, blockedSlotsApi, auditApi, settingsApi, blocksApi, facilitiesApi, serviceRequestsApi } from '../services/api';

interface AppState {
  currentUser: User;
  isAuthenticated: boolean;
  rooms: Room[];
  bookings: Booking[];
  viewDate: Date;
  auditLog: AuditLogEntry[];
  blockedSlots: BlockedSlot[];
  notifications: AppNotification[];
  settings: PortalSettings;
  smtpSettings: SmtpSettings;
  managedUsers: ManagedUser[];
  companies: Company[];
  departments: Department[];
  designations: Designation[];
  databaseSettings: DatabaseSettings;
  roomBlocks: RoomBlockConfig[];
  facilityList: Facility[];
}

interface AppContextType extends AppState {
  login: (domainId: string, password: string) => Promise<string | null>;
  restoreSession: () => Promise<boolean>;
  logout: () => void;
  setCurrentUser: (user: User) => void;
  addBooking: (booking: Omit<Booking, 'id' | 'userName' | 'userId' | 'status'>, bookForUserId?: string, deferEmail?: boolean) => Promise<string>;
  addRecurringBookings: (bookingData: Omit<Booking, 'id' | 'userName' | 'userId' | 'status'>, rule: RecurrenceRule, bookForUserId?: string) => Promise<RecurringBookingsResult>;
  editBooking: (id: string, updates: Partial<Omit<Booking, 'id' | 'userId' | 'userName'>>) => Promise<boolean>;
  /** Resolves to null on success or the error message (e.g. 409 conflict) on failure */
  updateBookingStatus: (id: string, status: Booking['status'], cancellationReason?: string) => Promise<string | null>;
  cancelBookingSeries: (recurrenceId: string, fromNow?: boolean, cancellationReason?: string) => Promise<void>;
  updateITStatus: (bookingId: string, status: ITRequirements['status'], generatedLink?: string, meetingNumber?: string, meetingPassword?: string) => void;
  archiveITTask: (bookingId: string, archived: boolean) => void;
  setViewDate: (date: Date) => void;
  hasConflict: (roomId: string | null, startTime: Date, endTime: Date, excludeBookingId?: string) => boolean;

  // Room Management
  addRoom: (room: Omit<Room, 'id'>) => Promise<boolean>;
  updateRoom: (room: Room) => Promise<boolean>;
  deleteRoom: (id: string) => void;

  // Blocked Slots
  addBlockedSlot: (slot: Omit<BlockedSlot, 'id'>) => Promise<boolean>;
  removeBlockedSlot: (id: string) => void;

  // Notifications
  addNotification: (type: AppNotification['type'], message: string) => void;
  markNotificationRead: (id: string) => void;
  clearNotifications: () => void;

  // Utility
  isRoleAllowed: (allowedRoles: UserRole[]) => boolean;
  updateSettings: (updates: Partial<PortalSettings>) => Promise<boolean>;
  updateSmtpSettings: (updates: Partial<SmtpSettings>) => Promise<boolean>;

  // User Management
  addManagedUser: (user: Omit<ManagedUser, 'id'> & { password?: string }) => Promise<boolean>;
  updateManagedUser: (user: ManagedUser) => Promise<boolean>;
  reloadManagedUsers: () => Promise<void>;
  deleteManagedUser: (id: string) => void;

  // Company & Department
  addCompany: (company: Omit<Company, 'id'>) => Promise<boolean>;
  updateCompany: (company: Company) => Promise<boolean>;
  deleteCompany: (id: string) => void;
  addDepartment: (dept: Omit<Department, 'id'>) => Promise<boolean>;
  updateDepartment: (dept: Department) => Promise<boolean>;
  deleteDepartment: (id: string) => void;
  addDesignation: (desig: Omit<Designation, 'id'>) => Promise<boolean>;
  updateDesignation: (desig: Designation) => Promise<boolean>;
  deleteDesignation: (id: string) => void;

  // Block Management
  addBlock: (block: Omit<RoomBlockConfig, 'id'>) => Promise<boolean>;
  updateBlock: (block: RoomBlockConfig) => Promise<boolean>;
  deleteBlock: (id: string) => void;

  // Facility Management
  addFacility: (facility: Omit<Facility, 'id'>) => Promise<boolean>;
  updateFacility: (facility: Facility) => Promise<boolean>;
  deleteFacility: (id: string) => void;

  // Data refresh
  refreshData: () => Promise<void>;
  refreshBooking: (id: string) => Promise<void>;

  // Service Requests
  updateServiceStatus: (requestId: string, status: ServiceStatus) => Promise<void>;

  // Profile setup
  needsProfileSetup: boolean;
  updateMyProfile: (data: Partial<{ companyId: string; departmentId: string; designationId: string }>) => Promise<boolean>;
  updateUserEmail: (email: string) => Promise<boolean>;
}

// Placeholder until login completes; unauthenticated screens never read it.
const ANONYMOUS_USER: User = { id: '', name: 'Guest', role: UserRole.EMPLOYEE, email: '', domainId: '' };

const AppContext = createContext<AppContextType | undefined>(undefined);

const generateId = (): string => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
};

export const AppProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User>(ANONYMOUS_USER);
  const currentUserRef = useRef<User>(ANONYMOUS_USER);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [bookings, setBookingsRaw] = useState<Booking[]>([]);
  // Timestamp of the last local mutation of bookings; a poll that started earlier must not overwrite newer state.
  const lastBookingMutationRef = useRef(0);
  const setBookings = useCallback((v: React.SetStateAction<Booking[]>) => {
    lastBookingMutationRef.current = Date.now();
    setBookingsRaw(v);
  }, []);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [viewDate, setViewDate] = useState<Date>(new Date());
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [blockedSlots, setBlockedSlots] = useState<BlockedSlot[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [settings, setSettings] = useState<PortalSettings>({
    portalName: 'Roomly',
    maxBookingDuration: 2,
    maxAdvanceBookingDays: 365,
    autoApproveBookings: true,
    requireApprovalAboveCapacity: 0,
    allowWeekendBookings: false,
    workingDays: [1, 2, 3, 4, 5, 6],
    workStart: '09:00',
    workEnd: '19:00',
    maintenanceMode: false,
    maintenanceMessage: '',
    emailNotifications: true,
    itAutoAssign: true,
  });
  const [smtpSettings, setSmtpSettings] = useState<SmtpSettings>({
    enabled: false,
    host: '',
    port: 587,
    useTls: true,
    username: '',
    password: '',
    fromAddress: '',
    fromName: 'Roomly',
    replyToAddress: '',
    sendBookingConfirmation: true,
    sendCancellationNotice: true,
    sendITTaskNotification: true,
    sendDailyDigest: false,
    ccReception: true,
  });
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [designations, setDesignations] = useState<Designation[]>([]);
  const [databaseSettings, setDatabaseSettings] = useState<DatabaseSettings>({
    host: '', port: 5432, database: '', user: '', serverVersion: '', schemaRevision: null, readOnly: true,
  });
  const [roomBlocks, setRoomBlocks] = useState<RoomBlockConfig[]>([]);
  const [facilityList, setFacilityList] = useState<Facility[]>([]);
  
  // Track which booking ids have already fired the "starts in 15 min" notification
  // so we don't re-notify on every interval tick.
  const notifiedUpcomingRef = useRef<Set<string>>(new Set());

  // Load all data from API
  const refreshData = useCallback(async () => {
    const role = currentUserRef.current?.role;
    const isAdmin = role === UserRole.ADMIN;
    try {
      const [roomsData, bookingsData, usersData, companiesData, depsData, desigsData, slotsData, auditData, portalData, smtpData, dbData, blocksData, facilitiesData] = await Promise.all([
        roomsApi.getAll().catch(() => []),
        bookingsApi.getAll().catch(() => []),
        usersApi.getAll().catch(() => []), // everyone needs the list: team leads pick meeting members from it
        companiesApi.getAll().catch(() => []),
        departmentsApi.getAll().catch(() => []),
        designationsApi.getAll().catch(() => []),
        blockedSlotsApi.getAll().catch(() => []),
        isAdmin ? auditApi.getAll(500).catch(() => []) : Promise.resolve([]),
        settingsApi.getPortal().catch(() => null),
        isAdmin ? settingsApi.getSmtp().catch(() => null) : Promise.resolve(null),
        isAdmin ? settingsApi.getDatabase().catch(() => null) : Promise.resolve(null),
        blocksApi.getAll().catch(() => []),
        facilitiesApi.getAll().catch(() => []),
      ]);
      setRooms(roomsData);
      setBookingsRaw(bookingsData.map((b: any) => ({ ...b, startTime: new Date(b.startTime), endTime: new Date(b.endTime), editedAt: b.editedAt ? new Date(b.editedAt) : undefined, serviceRequests: (b.serviceRequests || []).map((sr: any) => ({ ...sr, completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined, createdAt: new Date(sr.createdAt) })) })));
      if (usersData.length > 0) setManagedUsers(usersData);
      setCompanies(companiesData);
      setDepartments(depsData);
      setDesignations(desigsData);
      setBlockedSlots(slotsData.map((s: any) => ({ ...s, startTime: new Date(s.startTime), endTime: new Date(s.endTime) })));
      setAuditLog(auditData.map((a: any) => ({ ...a, timestamp: new Date(a.timestamp) })));
      if (portalData) setSettings(portalData);
      if (smtpData) setSmtpSettings(smtpData);
      if (dbData) setDatabaseSettings(dbData);
      setRoomBlocks(blocksData);
      setFacilityList(facilitiesData);
    } catch (err) {
      console.error('Failed to load data from the API', err);
    }
  }, []);

  // Keep currentUserRef in sync so refreshData() always sees the latest user role (avoids stale closure).
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  // ── 15-min upcoming meeting reminder ─────────────────────────────────────
  // Check every 60 seconds whether any of the current user's upcoming bookings
  // start within the next 15 minutes. Fire a warning notification once per booking.
  useEffect(() => {
    if (!isAuthenticated) return;
    const check = () => {
      const now = Date.now();
      bookings.forEach(b => {
        if (b.userId !== currentUser.id) return;
        if (!blocksRoom(b.status)) return;
        const msUntil = b.startTime.getTime() - now;
        if (msUntil > 0 && msUntil <= 15 * 60 * 1000) {
          if (!notifiedUpcomingRef.current.has(b.id)) {
            notifiedUpcomingRef.current.add(b.id);
            const minutes = Math.ceil(msUntil / 60000);
            setNotifications(prev => {
              const note: AppNotification = {
                id: generateId(),
                type: 'warning',
                message: `"${b.title}" starts in ${minutes} minute${minutes !== 1 ? 's' : ''}!`,
                timestamp: new Date(),
                read: false,
              };
              return [note, ...prev];
            });
          }
        }
        // Clear the tracking once the meeting has started (so future same-title bookings can notify again)
        if (msUntil <= 0 && notifiedUpcomingRef.current.has(b.id)) {
          notifiedUpcomingRef.current.delete(b.id);
        }
      });
    };
    check(); // run immediately on mount/auth
    const interval = setInterval(check, 60_000);
    return () => clearInterval(interval);
  }, [isAuthenticated, bookings, currentUser.id]);

  // ── IT task completed → notify booking owner ──────────────────────────────
  // When IT marks a task COMPLETED (generatedLink appears), push a success
  // notification to the booking owner if they are the currently logged-in user.
  const prevBookingsRef = useRef<Booking[]>([]);
  useEffect(() => {
    const prev = prevBookingsRef.current;
    if (prev.length > 0) {
      bookings.forEach(b => {
        if (b.userId !== currentUser.id) return;
        const old = prev.find(p => p.id === b.id);
        if (!old) return;
        // IT just completed
        if (old.itRequirements.status !== 'COMPLETED' && b.itRequirements.status === 'COMPLETED' && b.itRequirements.generatedLink) {
          setNotifications(n => {
            const note: AppNotification = { id: generateId(), type: 'success', message: `VC link ready for "${b.title}" — check My Bookings to join.`, timestamp: new Date(), read: false };
            return [note, ...n];
          });
        }
      });
    }
    prevBookingsRef.current = bookings;
  }, [bookings, currentUser.id]);

  // ── Auto-refresh bookings every 30 seconds ───────────────────────────────
  // Keeps the calendar and booking lists in sync for all users without a full page reload.
  useEffect(() => {
    if (!isAuthenticated) return;
    let inFlight = false;
    let active = true;
    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      const startedAt = Date.now();
      try {
        const data = await bookingsApi.getAll();
        if (!active) return;
        if (lastBookingMutationRef.current >= startedAt) return; // a local change landed mid-request; next poll will catch up
        setBookingsRaw(data.map((b: any) => ({
          ...b,
          startTime: new Date(b.startTime),
          endTime: new Date(b.endTime),
          editedAt: b.editedAt ? new Date(b.editedAt) : undefined,
          serviceRequests: (b.serviceRequests || []).map((sr: any) => ({
            ...sr,
            completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined,
            createdAt: new Date(sr.createdAt),
          })),
        })));
      } catch {
        // silently ignore — stale data is better than an error notification
      } finally {
        inFlight = false;
      }
    };
    const interval = setInterval(poll, 30_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [isAuthenticated]);

  // Profile setup check — force first-time domain users to set company/department/designation (skip for ADMIN)
  const needsProfileSetup = isAuthenticated && currentUser.role !== UserRole.ADMIN && (!currentUser.companyId || !currentUser.departmentId || !currentUser.designationId);

  const isRoleAllowed = useCallback((allowedRoles: UserRole[]) => {
    return allowedRoles.includes(currentUser.role);
  }, [currentUser.role]);

  const addNotification = useCallback((type: AppNotification['type'], message: string) => {
    const notification: AppNotification = {
      id: generateId(),
      type,
      message,
      timestamp: new Date(),
      read: false,
    };
    setNotifications(prev => [notification, ...prev]);
  }, []);

  const markNotificationRead = useCallback((id: string) => {
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  }, []);

  const clearNotifications = useCallback(() => {
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  }, []);

  // Profile update (self-service for first-time domain users)
  const updateMyProfile = useCallback(async (data: Partial<{ companyId: string; departmentId: string; designationId: string }>): Promise<boolean> => {
    try {
      const updated = await authApi.updateProfile(data) as any;
      if (updated.token) {
        try { sessionStorage.setItem('smartbook_token', updated.token); } catch {}
      }
      setCurrentUser(prev => ({ ...prev, companyId: updated.companyId, departmentId: updated.departmentId, designationId: updated.designationId, role: updated.role }));
      addNotification('success', 'Profile updated successfully.');
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update profile.');
      return false;
    }
  }, [addNotification]);

  const updateUserEmail = useCallback(async (email: string): Promise<boolean> => {
    try {
      const updated = await authApi.updateEmail(email) as any;
      if (updated.token) {
        try { sessionStorage.setItem('smartbook_token', updated.token); } catch {}
      }
      setCurrentUser(prev => ({ ...prev, email: updated.email }));
      addNotification('success', 'Email updated successfully.');
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update email.');
      return false;
    }
  }, [addNotification]);

  // Authentication
  const login = useCallback(async (domainId: string, password: string): Promise<string | null> => {
    try {
      const user = await authApi.login(domainId, password) as any;
      if (user.token) {
        try { sessionStorage.setItem('smartbook_token', user.token); } catch {}
      }
      const userObj = { id: user.id, name: user.name, role: user.role, email: user.email, domainId: user.domainId, companyId: user.companyId, departmentId: user.departmentId, designationId: user.designationId };
      setCurrentUser(userObj);
      currentUserRef.current = userObj;
      setIsAuthenticated(true);
      try { sessionStorage.setItem('smartbook_auth', user.domainId); } catch {}
      await refreshData();
      return null;
    } catch (err: any) {
      return err.message || 'Login failed';
    }
  }, [refreshData]);

  const logout = useCallback(() => {
    // Revoke the server-side session (Microsoft sign-in). Best effort: the UI signs out regardless.
    authApi.logout().catch(() => {}).finally(() => clearCsrfCookie());
    setIsAuthenticated(false);
    setCurrentUser(ANONYMOUS_USER);
    // Drop everything the previous user could see
    setBookings([]); setAuditLog([]); setBlockedSlots([]); setNotifications([]);
    setManagedUsers([]); setRooms([]);
    try {
      sessionStorage.removeItem('smartbook_auth');
      sessionStorage.removeItem('smartbook_token');
    } catch {}
  }, []);

  // A 401 from the API (expired or revoked token) returns the user to the login screen
  useEffect(() => {
    const onUnauthorized = () => {
      // Tell the sign-in page why the user is back there instead of dropping them silently.
      try { window.history.replaceState(null, '', `${window.location.pathname}?auth_error=session_expired`); } catch {}
      logout();
    };
    window.addEventListener('roomly:unauthorized', onUnauthorized);
    return () => window.removeEventListener('roomly:unauthorized', onUnauthorized);
  }, [logout]);

  const restoreSession = useCallback(async (): Promise<boolean> => {
    try {
      // A Microsoft session lives in an HttpOnly cookie, so just ask the API who is signed in.
      const user = await authApi.me() as any;
      if (user && user.id) {
        if (user.token) {
          try { sessionStorage.setItem('smartbook_token', user.token); } catch {}
        }
        const userObj = { id: user.id, name: user.name, role: user.role, email: user.email, domainId: user.domainId, companyId: user.companyId, departmentId: user.departmentId, designationId: user.designationId };
        setCurrentUser(userObj);
        currentUserRef.current = userObj;
        setIsAuthenticated(true);
        try { sessionStorage.setItem('smartbook_auth', user.domainId); } catch {}
        await refreshData();
        return true;
      }
      return false;
    } catch {
      try { sessionStorage.removeItem('smartbook_token'); sessionStorage.removeItem('smartbook_auth'); } catch {}
      return false;
    }
  }, [refreshData]);

  const hasConflict = useCallback((roomId: string | null, startTime: Date, endTime: Date, excludeBookingId?: string): boolean => {
    // A virtual meeting without a room never conflicts
    if (!roomId) return false;
    const start = startTime.getTime();
    const end = endTime.getTime();

    // Check bookings
    const bookingConflict = bookings.some(b =>
      b.roomId === roomId &&
      blocksRoom(b.status) &&
      b.id !== excludeBookingId &&
      b.startTime.getTime() < end &&
      b.endTime.getTime() > start
    );
    if (bookingConflict) return true;

    // Check blocked slots
    const blockedConflict = blockedSlots.some(bs =>
      bs.roomId === roomId &&
      bs.startTime.getTime() < end &&
      bs.endTime.getTime() > start
    );
    return blockedConflict;
  }, [rooms, bookings, blockedSlots]);

  const addBooking = useCallback(async (bookingData: Omit<Booking, 'id' | 'userName' | 'userId' | 'status'>, bookForUserId?: string, deferEmail?: boolean): Promise<string> => {
    if (!isRoleAllowed([UserRole.EMPLOYEE, UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN])) {
      throw new Error('Your role cannot create bookings.');
    }

    // Validate participants against room capacity
    const room = rooms.find(r => r.id === bookingData.roomId);
    if (room && bookingData.participants > room.capacity) {
      addNotification('warning', `Participants (${bookingData.participants}) exceed room capacity (${room.capacity}).`);
    }

    const payload: any = {
      ...bookingData,
      startTime: bookingData.startTime.toISOString(),
      endTime: bookingData.endTime.toISOString(),
    };
    if (bookForUserId) {
      payload.bookForUserId = bookForUserId;
    }
    const newBooking = await bookingsApi.create(payload, deferEmail) as any;
    setBookings(prev => [...prev, { ...newBooking, startTime: new Date(newBooking.startTime), endTime: new Date(newBooking.endTime), serviceRequests: (newBooking.serviceRequests || []).map((sr: any) => ({ ...sr, completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined, createdAt: new Date(sr.createdAt) })) }]);
    if (newBooking.status === 'REQUESTED') {
      addNotification('info', 'Room request sent for approval');
    } else if (newBooking.status === 'PENDING') {
      addNotification('info', `Booking "${newBooking.title}" submitted and pending approval.`);
    } else {
      addNotification('success', `Booking "${newBooking.title}" confirmed successfully!`);
    }
    if (newBooking.itRequirements?.vcRequired || newBooking.itRequirements?.avSetup) {
      addNotification('info', 'IT team has been notified about your setup requirements.');
    }
    return newBooking.id;
  }, [currentUser, isRoleAllowed, addNotification, rooms]);

  // ── Recurring bookings ────────────────────────────────────────────────────
  const addRecurringBookings = useCallback(async (
    bookingData: Omit<Booking, 'id' | 'userName' | 'userId' | 'status'>,
    rule: RecurrenceRule,
    bookForUserId?: string
  ): Promise<RecurringBookingsResult> => {
    const tz = resolveTz(settings.timezone);
    const first = partsInZone(bookingData.startTime, tz);
    const endDateStr = partsInZone(rule.endDate, tz).dateStr;
    if (endDateStr < first.dateStr) {
      throw new Error('The repeat-until date must be on or after the first booking date.');
    }
    const recurrenceId = generateId();
    const duration = bookingData.endTime.getTime() - bookingData.startTime.getTime();
    const endBound = new Date(zonedToInstant(endDateStr, 23, 59, tz).getTime() + 59_999);

    // Wall-clock occurrences in the portal zone (same hour/minute every time, across DST). Derived from the
    // start date (not chained) so month-ends don't drift (Jan 31 -> Feb 28 -> Mar 31)
    const pad = (n: number) => String(n).padStart(2, '0');
    const occurrence = (i: number): Date => {
      let y = first.year, m = first.month, d = first.day;
      if (rule.frequency === 'monthly') {
        const idx = first.month - 1 + i;
        y = first.year + Math.floor(idx / 12);
        m = (idx % 12) + 1;
        d = Math.min(first.day, new Date(Date.UTC(y, m, 0)).getUTCDate());
      } else {
        const step = rule.frequency === 'daily' ? 1 : rule.frequency === 'weekly' ? 7 : 14;
        const t = new Date(Date.UTC(first.year, first.month - 1, first.day + step * i));
        y = t.getUTCFullYear(); m = t.getUTCMonth() + 1; d = t.getUTCDate();
      }
      return zonedToInstant(`${y}-${pad(m)}-${pad(d)}`, first.hour, first.minute, tz);
    };
    const dates: Date[] = [];
    let capped = false;
    for (let i = 0; ; i++) {
      const d = occurrence(i);
      if (d > endBound) break;
      if (dates.length >= MAX_RECURRING_INSTANCES) { capped = true; break; }
      dates.push(d);
    }

    let created = 0;
    const createdIds: string[] = [];
    const skipped: RecurringBookingsResult['skipped'] = [];
    for (const date of dates) {
      const startTime = new Date(date);
      const endTime = new Date(date.getTime() + duration);
      try {
        const payload: any = {
          ...bookingData,
          startTime: startTime.toISOString(),
          endTime: endTime.toISOString(),
          recurrenceId,
        };
        if (bookForUserId) payload.bookForUserId = bookForUserId;
        const newBooking = await bookingsApi.create(payload, true) as any; // confirmation mail is sent once for the series by the caller
        setBookings(prev => [...prev, {
          ...newBooking,
          startTime: new Date(newBooking.startTime),
          endTime: new Date(newBooking.endTime),
          recurrenceId,
          serviceRequests: (newBooking.serviceRequests || []).map((sr: any) => ({
            ...sr,
            completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined,
            createdAt: new Date(sr.createdAt),
          })),
        }]);
        created++;
        createdIds.push(newBooking.id);
      } catch (err: any) {
        skipped.push({ date: startTime, reason: err?.message || 'Could not be booked' });
      }
    }

    if (created > 0) {
      addNotification('success', `${created} recurring booking${created !== 1 ? 's' : ''} created for "${bookingData.title}".`);
    }
    return { created, createdIds, skipped, capped };
  }, [addNotification, settings.timezone]);

  const editBooking = useCallback(async (id: string, updates: Partial<Omit<Booking, 'id' | 'userId' | 'userName'>>): Promise<boolean> => {
    const existing = bookings.find(b => b.id === id);
    if (!existing) {
      addNotification('error', 'Booking not found.');
      return false;
    }

    if (existing.userId !== currentUser.id && !isRoleAllowed([UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN])) {
      addNotification('error', 'You do not have permission to edit this booking.');
      return false;
    }

    try {
      const apiUpdates: any = { ...updates };
      if (updates.startTime) apiUpdates.startTime = updates.startTime.toISOString();
      if (updates.endTime) apiUpdates.endTime = updates.endTime.toISOString();
      await bookingsApi.update(id, apiUpdates);
      // Re-fetch the booking by ID to guarantee the state reflects the authoritative server value
      const fresh = await bookingsApi.getById(id) as any;
      setBookings(prev => prev.map(b =>
        b.id === id ? { ...b, ...fresh, startTime: new Date(fresh.startTime), endTime: new Date(fresh.endTime), editedAt: fresh.editedAt ? new Date(fresh.editedAt) : undefined, serviceRequests: (fresh.serviceRequests || []).map((sr: any) => ({ ...sr, completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined, createdAt: new Date(sr.createdAt) })) } : b
      ));
      addNotification('success', `Booking "${existing.title}" updated successfully!`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to edit booking.');
      return false;
    }
  }, [bookings, currentUser, isRoleAllowed, addNotification]);

  const updateBookingStatus = useCallback(async (id: string, status: Booking['status'], cancellationReason?: string) => {
    const booking = bookings.find(b => b.id === id);
    if (!booking) return 'Booking not found.';

    if (booking.userId !== currentUser.id && !isRoleAllowed([UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN])) {
      addNotification('error', 'You do not have permission to modify this booking.');
      return 'You do not have permission to modify this booking.';
    }

    try {
      await bookingsApi.updateStatus(id, status, cancellationReason);
      // Use the full response from the server to keep all fields in sync
      const updated = await bookingsApi.getById(id) as any;
      setBookings(prev => prev.map(b =>
        b.id === id ? { ...updated, startTime: new Date(updated.startTime), endTime: new Date(updated.endTime), editedAt: updated.editedAt ? new Date(updated.editedAt) : undefined, serviceRequests: (updated.serviceRequests || []).map((sr: any) => ({ ...sr, completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined, createdAt: new Date(sr.createdAt) })) } : b
      ));

      if (status === BookingStatus.CANCELLED) {
        addNotification('info', `Booking "${booking.title}" has been cancelled.`);
      } else if (status === BookingStatus.CONFIRMED) {
        addNotification('success', `Booking "${booking.title}" has been approved.`);
      } else if (status === BookingStatus.REJECTED) {
        addNotification('info', `Request "${booking.title}" has been rejected.`);
      }
      return null;
    } catch (err: any) {
      const msg = err?.message || 'Failed to update booking status.';
      addNotification('error', msg);
      return msg;
    }
  }, [bookings, currentUser, isRoleAllowed, addNotification]);

  const cancelBookingSeries = useCallback(async (recurrenceId: string, fromNow = false, cancellationReason?: string) => {
    try {
      const result = await bookingsApi.cancelSeries(recurrenceId, fromNow, cancellationReason);
      const cancelledIds = new Set(result.ids || []);
      setBookings(prev => prev.map(b => {
        if (b.recurrenceId !== recurrenceId) return b;
        if (!cancelledIds.has(b.id)) return b;
        return { ...b, status: BookingStatus.CANCELLED };
      }));
      addNotification('info', `${result.cancelled} recurring booking${result.cancelled !== 1 ? 's' : ''} cancelled.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to cancel series.');
    }
  }, [currentUser, addNotification]);

  const updateITStatus = useCallback(async (bookingId: string, status: ITRequirements['status'], generatedLink?: string, meetingNumber?: string, meetingPassword?: string) => {
    if (!isRoleAllowed([UserRole.IT, UserRole.ADMIN])) {
      addNotification('error', 'Only IT staff can update IT task status.');
      return;
    }

    const booking = bookings.find(b => b.id === bookingId);
    try {
      await bookingsApi.updateITStatus(bookingId, status, generatedLink, meetingNumber, meetingPassword);
      setBookings(prev => prev.map(b =>
        b.id === bookingId
        ? {
            ...b,
            itRequirements: {
              ...b.itRequirements,
              status,
              generatedLink: generatedLink || b.itRequirements.generatedLink,
              meetingNumber: meetingNumber || b.itRequirements.meetingNumber,
              meetingPassword: meetingPassword || b.itRequirements.meetingPassword
            }
          }
        : b
      ));
      if (status === 'COMPLETED') {
        addNotification('success', `IT setup for "${booking?.title}" completed.`);
      } else if (status === 'IN_PROGRESS') {
        addNotification('info', `IT setup for "${booking?.title}" is now in progress.`);
      }
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update IT status.');
    }
  }, [bookings, currentUser, isRoleAllowed, addNotification]);

  const archiveITTask = useCallback(async (bookingId: string, archived: boolean) => {
    if (!isRoleAllowed([UserRole.IT, UserRole.ADMIN])) {
      addNotification('error', 'Only IT staff can archive tasks.');
      return;
    }
    try {
      await bookingsApi.archiveIT(bookingId, archived);
      setBookings(prev => prev.map(b =>
        b.id === bookingId
          ? { ...b, itRequirements: { ...b.itRequirements, archived } }
          : b
      ));
      addNotification('success', archived ? 'Task archived.' : 'Task restored.');
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to archive task.');
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const refreshBooking = useCallback(async (id: string) => {
    try {
      const updated = await bookingsApi.getById(id) as any;
      setBookings(prev => prev.map(b =>
        b.id === id ? { ...updated, startTime: new Date(updated.startTime), endTime: new Date(updated.endTime), editedAt: updated.editedAt ? new Date(updated.editedAt) : undefined, serviceRequests: (updated.serviceRequests || []).map((sr: any) => ({ ...sr, completedAt: sr.completedAt ? new Date(sr.completedAt) : undefined, createdAt: new Date(sr.createdAt) })) } : b
      ));
    } catch (err: any) {
      console.error('[refreshBooking]', err.message);
    }
  }, []);

  // Room Management Functions
  const addRoom = useCallback(async (roomData: Omit<Room, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can add rooms.');
      return false;
    }
    try {
      const newRoom = await roomsApi.create(roomData) as any;
      setRooms(prev => [...prev, newRoom]);
      addNotification('success', `Room "${newRoom.name}" added successfully!`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to add room.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateRoom = useCallback(async (updatedRoom: Room) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can update rooms.');
      return false;
    }
    try {
      const room = await roomsApi.update(updatedRoom.id, updatedRoom) as any;
      setRooms(prev => prev.map(r => r.id === room.id ? room : r));
      addNotification('success', `Room "${room.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update room.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteRoom = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can delete rooms.');
      return;
    }
    const room = rooms.find(r => r.id === id);
    try {
      await roomsApi.delete(id);
      setRooms(prev => prev.filter(r => r.id !== id));
      addNotification('info', `Room "${room?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete room.');
    }
  }, [rooms, currentUser, isRoleAllowed, addNotification]);

  // Blocked Slots
  const addBlockedSlot = useCallback(async (slotData: Omit<BlockedSlot, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can block rooms.');
      return false;
    }
    try {
      const slot = await blockedSlotsApi.create(
        { ...slotData, startTime: slotData.startTime.toISOString(), endTime: slotData.endTime.toISOString() },
      ) as any;
      setBlockedSlots(prev => [...prev, { ...slot, startTime: new Date(slot.startTime), endTime: new Date(slot.endTime) }]);
      const room = rooms.find(r => r.id === slotData.roomId);
      addNotification('success', `Room "${room?.name}" blocked successfully.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to block room.');
      return false;
    }
  }, [rooms, currentUser, isRoleAllowed, addNotification]);

  const removeBlockedSlot = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can unblock rooms.');
      return;
    }
    try {
      await blockedSlotsApi.delete(id);
      setBlockedSlots(prev => prev.filter(bs => bs.id !== id));
      addNotification('info', `Room block removed.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to unblock room.');
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateSettings = useCallback(async (updates: Partial<PortalSettings>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) {
      addNotification('error', 'Only admins can modify settings.');
      return false;
    }
    const newSettings = { ...settings, ...updates };
    try {
      await settingsApi.updatePortal(newSettings);
      setSettings(newSettings);
      addNotification('success', 'Settings saved successfully.');
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to save settings.');
      return false;
    }
  }, [settings, currentUser, isRoleAllowed, addNotification]);


  const updateSmtpSettings = useCallback(async (updates: Partial<SmtpSettings>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can modify SMTP settings.'); return false; }
    const newSettings = { ...smtpSettings, ...updates };
    try {
      await settingsApi.updateSmtp(newSettings);
      setSmtpSettings(newSettings);
      addNotification('success', 'SMTP settings saved.');
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to save SMTP settings.');
      return false;
    }
  }, [smtpSettings, currentUser, isRoleAllowed, addNotification]);


  // User Management
  const addManagedUser = useCallback(async (userData: Omit<ManagedUser, 'id'> & { password?: string }): Promise<boolean> => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage users.'); return false; }
    try {
      const newUser = await usersApi.create(userData) as any;
      setManagedUsers(prev => [...prev, newUser]);
      addNotification('success', newUser.inviteSent
        ? `User "${newUser.name}" created. A link to set a password was e-mailed to ${newUser.email}.`
        : newUser.isLocal ? `User "${newUser.name}" created.`
        : `User "${newUser.name}" created without a password. Set one with the key icon, or ask them to use "Forgot password".`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create user.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const reloadManagedUsers = useCallback(async () => {
    try { setManagedUsers(await usersApi.getAll() as any); } catch { /* the list keeps its previous contents */ }
  }, []);

  const updateManagedUser = useCallback(async (user: ManagedUser) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage users.'); return false; }
    try {
      const updated = await usersApi.update(user.id, user) as any;
      setManagedUsers(prev => prev.map(u => u.id === user.id ? updated : u));
      addNotification('success', `User "${user.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update user.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteManagedUser = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage users.'); return; }
    const user = managedUsers.find(u => u.id === id);
    try {
      await usersApi.delete(id);
      setManagedUsers(prev => prev.filter(u => u.id !== id));
      addNotification('info', `User "${user?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete user.');
    }
  }, [managedUsers, isRoleAllowed, addNotification]);

  // Company Management
  const addCompany = useCallback(async (data: Omit<Company, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage companies.'); return false; }
    try {
      const c = await companiesApi.create(data) as any;
      setCompanies(prev => [...prev, c]);
      addNotification('success', `Company "${c.name}" created.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create company.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateCompany = useCallback(async (company: Company) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage companies.'); return false; }
    try {
      const updated = await companiesApi.update(company.id, company) as any;
      setCompanies(prev => prev.map(c => c.id === company.id ? updated : c));
      addNotification('success', `Company "${company.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update company.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteCompany = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage companies.'); return; }
    const c = companies.find(x => x.id === id);
    try {
      await companiesApi.delete(id);
      setCompanies(prev => prev.filter(x => x.id !== id));
      setDepartments(prev => prev.map(d => d.companyIds.includes(id) ? { ...d, companyIds: d.companyIds.filter(cid => cid !== id) } : d));
      setDesignations(prev => prev.map(d => d.companyIds.includes(id) ? { ...d, companyIds: d.companyIds.filter(cid => cid !== id) } : d));
      addNotification('info', `Company "${c?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete company.');
    }
  }, [companies, currentUser, isRoleAllowed, addNotification]);

  // Department Management
  const addDepartment = useCallback(async (data: Omit<Department, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage departments.'); return false; }
    try {
      const d = await departmentsApi.create(data) as any;
      setDepartments(prev => [...prev, d]);
      addNotification('success', `Department "${d.name}" created.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create department.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateDepartment = useCallback(async (dept: Department) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage departments.'); return false; }
    try {
      const updated = await departmentsApi.update(dept.id, dept) as any;
      setDepartments(prev => prev.map(d => d.id === dept.id ? updated : d));
      addNotification('success', `Department "${dept.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update department.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteDepartment = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage departments.'); return; }
    const d = departments.find(x => x.id === id);
    try {
      await departmentsApi.delete(id);
      setDepartments(prev => prev.filter(x => x.id !== id));
      addNotification('info', `Department "${d?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete department.');
    }
  }, [departments, currentUser, isRoleAllowed, addNotification]);

  // Designation Management
  const addDesignation = useCallback(async (data: Omit<Designation, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage designations.'); return false; }
    try {
      const d = await designationsApi.create(data) as any;
      setDesignations(prev => [...prev, d]);
      addNotification('success', `Designation "${d.name}" created.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create designation.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateDesignation = useCallback(async (desig: Designation) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage designations.'); return false; }
    try {
      const updated = await designationsApi.update(desig.id, desig) as any;
      setDesignations(prev => prev.map(d => d.id === desig.id ? updated : d));
      addNotification('success', `Designation "${desig.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update designation.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteDesignation = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage designations.'); return; }
    const d = designations.find(x => x.id === id);
    try {
      await designationsApi.delete(id);
      setDesignations(prev => prev.filter(x => x.id !== id));
      addNotification('info', `Designation "${d?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete designation.');
    }
  }, [designations, currentUser, isRoleAllowed, addNotification]);

  // Block Management
  const addBlock = useCallback(async (data: Omit<RoomBlockConfig, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage blocks.'); return false; }
    try {
      const b = await blocksApi.create(data) as any;
      setRoomBlocks(prev => [...prev, b]);
      addNotification('success', `Block "${b.name}" created.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create block.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateBlock = useCallback(async (block: RoomBlockConfig) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage blocks.'); return false; }
    try {
      const updated = await blocksApi.update(block.id, block) as any;
      setRoomBlocks(prev => prev.map(b => b.id === block.id ? updated : b));
      addNotification('success', `Block "${block.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update block.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteBlock = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage blocks.'); return; }
    const b = roomBlocks.find(x => x.id === id);
    try {
      await blocksApi.delete(id);
      setRoomBlocks(prev => prev.filter(x => x.id !== id));
      addNotification('info', `Block "${b?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete block.');
    }
  }, [roomBlocks, isRoleAllowed, addNotification]);

  // Facility Management
  const addFacility = useCallback(async (data: Omit<Facility, 'id'>) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage facilities.'); return false; }
    try {
      const f = await facilitiesApi.create(data) as any;
      setFacilityList(prev => [...prev, f]);
      addNotification('success', `Facility "${f.name}" created.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to create facility.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const updateFacility = useCallback(async (facility: Facility) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage facilities.'); return false; }
    try {
      const updated = await facilitiesApi.update(facility.id, facility) as any;
      setFacilityList(prev => prev.map(f => f.id === facility.id ? updated : f));
      addNotification('success', `Facility "${facility.name}" updated.`);
      return true;
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update facility.');
      return false;
    }
  }, [currentUser, isRoleAllowed, addNotification]);

  const deleteFacility = useCallback(async (id: string) => {
    if (!isRoleAllowed([UserRole.ADMIN])) { addNotification('error', 'Only admins can manage facilities.'); return; }
    const f = facilityList.find(x => x.id === id);
    try {
      await facilitiesApi.delete(id);
      setFacilityList(prev => prev.filter(x => x.id !== id));
      addNotification('info', `Facility "${f?.name}" deleted.`);
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to delete facility.');
    }
  }, [facilityList, isRoleAllowed, addNotification]);

  // Service Request management
  const updateServiceStatus = useCallback(async (requestId: string, status: ServiceStatus) => {
    try {
      const updated = await serviceRequestsApi.updateStatus(requestId, status) as any;
      // Update the service request within the corresponding booking
      setBookings(prev => prev.map(b => ({
        ...b,
        serviceRequests: b.serviceRequests.map(sr =>
          sr.id === requestId
            ? { ...sr, status: updated.status, handledBy: updated.handledBy, handledByName: updated.handledByName, completedAt: updated.completedAt ? new Date(updated.completedAt) : undefined }
            : sr
        ),
      })));
      if (status === 'COMPLETED') {
        addNotification('success', 'Service request completed.');
      } else if (status === 'IN_PROGRESS') {
        addNotification('info', 'Service request picked up.');
      } else if (status === 'CANCELLED') {
        addNotification('info', 'Service request cancelled.');
      }
    } catch (err: any) {
      addNotification('error', err.message || 'Failed to update service request.');
    }
  }, [addNotification]);

  return (
    <AppContext.Provider value={{
      currentUser,
      isAuthenticated,
      rooms,
      bookings,
      viewDate,
      auditLog,
      blockedSlots,
      notifications,
      settings,
      smtpSettings,
      managedUsers,
      companies,
      departments,
      designations,
      login,
      restoreSession,
      logout,
      setCurrentUser,
      addBooking,
      addRecurringBookings,
      editBooking,
      updateBookingStatus,
      cancelBookingSeries,
      updateITStatus,
      archiveITTask,
      setViewDate,
      hasConflict,
      addRoom,
      updateRoom,
      deleteRoom,
      addBlockedSlot,
      removeBlockedSlot,
      addNotification,
      markNotificationRead,
      clearNotifications,
      isRoleAllowed,
      updateSettings,
      updateSmtpSettings,
      addManagedUser,
      updateManagedUser,
      reloadManagedUsers,
      deleteManagedUser,
      addCompany,
      updateCompany,
      deleteCompany,
      addDepartment,
      updateDepartment,
      deleteDepartment,
      addDesignation,
      updateDesignation,
      deleteDesignation,
      roomBlocks,
      facilityList,
      addBlock,
      updateBlock,
      deleteBlock,
      addFacility,
      updateFacility,
      deleteFacility,
      databaseSettings,
      refreshData,
      refreshBooking,
      needsProfileSetup,
      updateMyProfile,
      updateUserEmail,
      updateServiceStatus,
    }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
