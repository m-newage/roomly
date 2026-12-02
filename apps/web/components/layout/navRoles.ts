import { UserRole } from '../../types';

const ALL_ROLES = [UserRole.EMPLOYEE, UserRole.TEAM_LEAD, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION, UserRole.ADMIN];

/** Single source of truth for which roles may open each view (used by the Sidebar and route guards). */
export const VIEW_ROLES = {
  dashboard: ALL_ROLES,
  calendar: ALL_ROLES,
  'my-bookings': ALL_ROLES,
  'all-bookings': [UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN],
  'room-requests': [UserRole.TEAM_LEAD, UserRole.ADMINISTRATION, UserRole.ADMIN],
  'it-tasks': [UserRole.IT, UserRole.ADMIN],
  'admin-services': [UserRole.RECEPTION, UserRole.ADMINISTRATION, UserRole.ADMIN],
  reports: [UserRole.ADMINISTRATION, UserRole.RECEPTION, UserRole.IT, UserRole.ADMIN],
  admin: [UserRole.ADMIN],
} as const satisfies Record<string, readonly UserRole[]>;

export type ViewId = keyof typeof VIEW_ROLES;
