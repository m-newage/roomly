// Maintenance blocks are stored as blocked slots whose reason starts with this prefix (no schema change)
export const MAINTENANCE_PREFIX = 'Maintenance';

export const isMaintenanceReason = (reason: string): boolean => reason.startsWith(MAINTENANCE_PREFIX);
