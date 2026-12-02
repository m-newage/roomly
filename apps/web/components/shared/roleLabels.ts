import { UserRole } from '../../types';

/** Human-readable role names for display (the enum values stay as the API contract). */
export const ROLE_LABELS: Record<UserRole, string> = {
  [UserRole.EMPLOYEE]: 'Employee',
  [UserRole.TEAM_LEAD]: 'Team Lead',
  [UserRole.RECEPTION]: 'Reception',
  [UserRole.IT]: 'IT Support',
  [UserRole.ADMINISTRATION]: 'Administration',
  [UserRole.ADMIN]: 'Administrator',
};

export const roleLabel = (role: string): string =>
  ROLE_LABELS[role as UserRole] ?? role.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
