import { PortalSettings } from '../../types';

/** ISO weekday (1 = Monday ... 7 = Sunday) of a local date. */
export const isoWeekday = (d: Date): number => (d.getDay() === 0 ? 7 : d.getDay());

export const getWorkingDays = (settings: Pick<PortalSettings, 'workingDays'>): number[] =>
  settings.workingDays && settings.workingDays.length > 0 ? settings.workingDays : [1, 2, 3, 4, 5, 6];

/** ISO weekdays that cannot be booked. Empty when weekend/off-day bookings are allowed. */
export const getClosedDays = (settings: Pick<PortalSettings, 'workingDays' | 'allowWeekendBookings'>): number[] => {
  if (settings.allowWeekendBookings !== false) return [];
  const open = getWorkingDays(settings);
  return [1, 2, 3, 4, 5, 6, 7].filter(d => !open.includes(d));
};

export const isClosedDay = (d: Date, closedDays: number[]): boolean => closedDays.includes(isoWeekday(d));

const parseHM = (s: string | undefined, fallback: number): number => {
  const m = (s || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : fallback;
};

/** Office hours as minutes from midnight. */
export const getOfficeMinutes = (settings: Pick<PortalSettings, 'workStart' | 'workEnd'>) => ({
  start: parseHM(settings.workStart, 9 * 60),
  end: parseHM(settings.workEnd, 19 * 60),
});

const fmtMinutes = (mins: number): string => {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h >= 12 ? 'PM' : 'AM'}`;
};

export const officeHoursLabel = (settings: Pick<PortalSettings, 'workStart' | 'workEnd'>): string => {
  const { start, end } = getOfficeMinutes(settings);
  return `${fmtMinutes(start)} – ${fmtMinutes(end)}`;
};

/** True when [start, end] falls outside office hours (warning only, never a block). */
export const isOutsideOfficeHours = (start: Date, end: Date, settings: Pick<PortalSettings, 'workStart' | 'workEnd'>): boolean => {
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return false;
  const { start: ws, end: we } = getOfficeMinutes(settings);
  const s = start.getHours() * 60 + start.getMinutes();
  const e = end.getHours() * 60 + end.getMinutes();
  return s < ws || s > we || e > we || end.getDate() !== start.getDate();
};

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const closedDaysLabel = (closedDays: number[]): string => closedDays.map(d => DAY_NAMES[d]).join(', ');
