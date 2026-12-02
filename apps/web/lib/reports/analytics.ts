import { addDays, differenceInCalendarDays, endOfDay, format, parseISO, startOfDay } from 'date-fns';
import {
  Booking, BookingStatus, PortalSettings, Room, ServiceCategory, ServiceRequest, ServiceStatus,
  SERVICE_CATEGORY_LABELS, blocksRoom,
} from '../../types';
import { getOfficeMinutes, getWorkingDays } from '../../components/shared/workingHours';
import { isoWeekday } from '../../components/shared/workingHours';
import { partsInZone, resolveTz } from '../../components/shared/portalTime';

const HOUR = 3_600_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const hoursOf = (b: Booking) => (b.endTime.getTime() - b.startTime.getTime()) / HOUR;
const hasIt = (b: Booking) =>
  b.status !== BookingStatus.REQUESTED && b.status !== BookingStatus.REJECTED &&
  (b.itRequirements.vcRequired || b.itRequirements.avSetup || b.itRequirements.supportStandby);

export interface Kpis {
  total: number;
  active: number;
  cancelled: number;
  cancellationRate: number;
  bookedHours: number;
  avgParticipants: number;
  itRequests: number;
  itPending: number;
  serviceRequests: number;
  serviceRequestsPending: number;
  /** Room requests that are still waiting for a decision */
  awaitingApproval: number;
}

export interface Counted { name: string; count: number }
export interface RoomRow {
  id: string; name: string; block: string; capacity: number;
  bookings: number; hours: number; capacityHours: number; pct: number; avgParticipants: number;
}
export interface HourRow { hour: number; label: string; count: number }
export interface WeekdayRow { day: string; iso: number; count: number; hours: number }

export interface ReportData {
  from: string;
  to: string;
  /** Calendar days covered by the range */
  days: number;
  /** Working days inside the range, used for the utilisation denominator */
  workingDays: number;
  hoursPerDay: number;
  kpis: Kpis;
  previous: Kpis;
  /** Bookings whose start falls in the range, every status */
  bookings: Booking[];
  /** Bookings that occupy a room */
  active: Booking[];
  rooms: RoomRow[];
  heatmap: { room: RoomRow; counts: number[] }[];
  heatmapMax: number;
  hours: HourRow[];
  weekdays: WeekdayRow[];
  busiestDay: WeekdayRow | null;
  peakHour: HourRow | null;
  busiestRoom: RoomRow | null;
  quietestRoom: RoomRow | null;
  departments: Counted[];
  companies: Counted[];
  topBookers: Counted[];
  statuses: Counted[];
  modes: Counted[];
  platforms: Counted[];
  itStatus: Counted[];
  serviceStatus: Counted[];
  serviceCategories: Counted[];
  topItems: Counted[];
  itBookings: Booking[];
  serviceRows: (ServiceRequest & { booking: Booking })[];
}

export function computeKpis(all: Booking[]): Kpis {
  const active = all.filter(b => blocksRoom(b.status));
  const cancelled = all.filter(b => b.status === BookingStatus.CANCELLED).length;
  const it = all.filter(hasIt);
  const sr = all.flatMap(b => b.serviceRequests || []);
  return {
    total: all.length,
    active: active.length,
    cancelled,
    cancellationRate: all.length ? Math.round((cancelled / all.length) * 100) : 0,
    bookedHours: round1(active.filter(b => b.roomId).reduce((s, b) => s + hoursOf(b), 0)),
    avgParticipants: active.length ? Math.round(active.reduce((s, b) => s + b.participants, 0) / active.length) : 0,
    itRequests: it.length,
    itPending: it.filter(b => b.itRequirements.status === 'PENDING').length,
    serviceRequests: sr.length,
    serviceRequestsPending: sr.filter(s => s.status === ServiceStatus.PENDING).length,
    awaitingApproval: all.filter(b => b.status === BookingStatus.REQUESTED).length,
  };
}

const countBy = <T,>(items: T[], key: (t: T) => string | null | undefined, limit?: number): Counted[] => {
  const m = new Map<string, number>();
  items.forEach(i => { const k = key(i); if (k) m.set(k, (m.get(k) || 0) + 1); });
  const rows = [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return limit ? rows.slice(0, limit) : rows;
};

const inRange = (b: Booking, from: Date, to: Date) => b.startTime >= from && b.startTime <= to;

export function buildReport(
  bookings: Booking[],
  rooms: Room[],
  settings: Pick<PortalSettings, 'workingDays' | 'workStart' | 'workEnd'> & { timezone?: string | null },
  fromStr: string,
  toStr: string,
): ReportData {
  const tz = resolveTz(settings.timezone);
  const isoDay = (d: Date) => partsInZone(d, tz).isoWeekday;
  const from = startOfDay(parseISO(fromStr));
  const to = endOfDay(parseISO(toStr));
  const days = Math.max(1, differenceInCalendarDays(to, from) + 1);

  const open = getWorkingDays(settings);
  const { start, end } = getOfficeMinutes(settings);
  const hoursPerDay = Math.max(1, (end - start) / 60);
  let workingDays = 0;
  for (let i = 0; i < Math.min(days, 3700); i++) if (open.includes(isoWeekday(addDays(from, i)))) workingDays++;
  workingDays = Math.max(workingDays, 1);

  const inPeriod = bookings.filter(b => inRange(b, from, to));
  const active = inPeriod.filter(b => blocksRoom(b.status));

  // Same-length window directly before the selected one, for trend arrows
  const prevTo = endOfDay(addDays(from, -1));
  const prevFrom = startOfDay(addDays(from, -days));
  const previous = computeKpis(bookings.filter(b => inRange(b, prevFrom, prevTo)));

  const roomRows: RoomRow[] = rooms.map(room => {
    const rb = active.filter(b => b.roomId === room.id);
    const hrs = round1(rb.reduce((s, b) => s + hoursOf(b), 0));
    const capacityHours = workingDays * hoursPerDay;
    return {
      id: room.id, name: room.name, block: room.block, capacity: room.capacity,
      bookings: rb.length, hours: hrs, capacityHours,
      pct: Math.min(100, Math.round((hrs / capacityHours) * 100)),
      avgParticipants: rb.length ? Math.round(rb.reduce((s, b) => s + b.participants, 0) / rb.length) : 0,
    };
  }).sort((a, b) => b.pct - a.pct || b.bookings - a.bookings);

  const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const shownDays = weekdayNames.map((day, i) => ({ day, iso: i + 1 })).filter(d => open.includes(d.iso) || active.some(b => isoDay(b.startTime) === d.iso));
  const weekdays: WeekdayRow[] = shownDays.map(({ day, iso }) => {
    const wb = active.filter(b => isoDay(b.startTime) === iso);
    return { day, iso, count: wb.length, hours: round1(wb.reduce((s, b) => s + hoursOf(b), 0)) };
  });
  const heatmap = roomRows.map(room => ({
    room,
    counts: shownDays.map(d => active.filter(b => b.roomId === room.id && isoDay(b.startTime) === d.iso).length),
  }));

  const firstHour = Math.floor(start / 60);
  const lastHour = Math.ceil(end / 60);
  const hourRows: HourRow[] = Array.from({ length: Math.max(1, lastHour - firstHour) }, (_, i) => {
    const hour = firstHour + i;
    // Minute-based overlap in the portal zone; a booking ending at 00:00 runs to minute 1440 of its start day
    const count = active.filter(b => {
      const sp = partsInZone(b.startTime, tz);
      const ep = partsInZone(b.endTime, tz);
      const startMin = sp.minutes;
      const endMin = ep.dateStr === sp.dateStr ? ep.minutes : 1440;
      return startMin < (hour + 1) * 60 && endMin > hour * 60;
    }).length;
    return { hour, label: `${hour % 12 || 12}${hour >= 12 ? 'PM' : 'AM'}`, count };
  });

  const best = <T,>(rows: T[], by: (t: T) => number): T | null =>
    rows.length ? rows.reduce((a, b) => (by(b) > by(a) ? b : a)) : null;
  const busiestDay = best(weekdays, d => d.count);
  const peakHour = best(hourRows, h => h.count);

  const itBookings = inPeriod.filter(hasIt);
  const serviceRows = inPeriod.flatMap(b => (b.serviceRequests || []).map(sr => ({ ...sr, booking: b })));
  const itemCounts = new Map<string, number>();
  serviceRows.forEach(sr => sr.items.forEach(i => itemCounts.set(i, (itemCounts.get(i) || 0) + 1)));

  const labelCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
  const modeLabels: Record<string, string> = { IN_PERSON: 'In person', VIRTUAL: 'Virtual', HYBRID: 'Hybrid' };

  return {
    from: fromStr, to: toStr, days, workingDays, hoursPerDay,
    kpis: computeKpis(inPeriod), previous,
    bookings: inPeriod, active,
    rooms: roomRows, heatmap, heatmapMax: Math.max(1, ...heatmap.flatMap(r => r.counts)),
    hours: hourRows, weekdays,
    busiestDay: busiestDay && busiestDay.count > 0 ? busiestDay : null,
    peakHour: peakHour && peakHour.count > 0 ? peakHour : null,
    busiestRoom: roomRows.find(r => r.bookings > 0) ?? null,
    quietestRoom: roomRows.length ? roomRows[roomRows.length - 1] : null,
    departments: countBy(active, b => b.department, 8),
    companies: countBy(active, b => b.company, 8),
    topBookers: countBy(active, b => b.userName, 8),
    statuses: countBy(inPeriod, b => labelCase(b.status)),
    modes: countBy(inPeriod, b => modeLabels[b.meetingMode] ?? b.meetingMode),
    platforms: countBy(itBookings, b => b.itRequirements.platform),
    itStatus: countBy(itBookings, b => labelCase(b.itRequirements.status)),
    serviceStatus: countBy(serviceRows, sr => labelCase(sr.status)),
    serviceCategories: countBy(serviceRows, sr => SERVICE_CATEGORY_LABELS[sr.category as ServiceCategory] ?? sr.category),
    topItems: [...itemCounts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 8),
    itBookings, serviceRows,
  };
}

/** Percentage change versus the previous period; null when there is nothing to compare with. */
export const delta = (now: number, before: number): number | null =>
  before === 0 ? (now === 0 ? 0 : null) : Math.round(((now - before) / before) * 100);

export const fmtDate = (d: Date) => format(d, 'yyyy-MM-dd');
export const fmtDateTime = (d: Date) => format(d, 'yyyy-MM-dd HH:mm');
