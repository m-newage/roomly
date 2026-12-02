/** Portal-timezone helpers: booking times and office rules follow the portal zone, not the browser's. */
export const DEFAULT_PORTAL_TZ = 'Asia/Kolkata';

/** Returns a valid IANA zone name, falling back to the default for empty/invalid input. */
export const resolveTz = (tz?: string | null): string => {
  const candidate = (tz || '').trim() || DEFAULT_PORTAL_TZ;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_PORTAL_TZ;
  }
};

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const formatter = (tz: string) => {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
};

export interface ZonedParts {
  year: number; month: number; day: number; hour: number; minute: number;
  /** ISO weekday, 1 = Monday ... 7 = Sunday */
  isoWeekday: number;
  /** yyyy-MM-dd in the zone */
  dateStr: string;
  /** minutes from midnight in the zone */
  minutes: number;
}

/** Wall-clock parts of an instant as seen in the given zone. */
export const partsInZone = (date: Date, tz?: string | null): ZonedParts => {
  const zone = resolveTz(tz);
  const p: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(date)) {
    if (part.type !== 'literal') p[part.type] = parseInt(part.value, 10);
  }
  const hour = p.hour === 24 ? 0 : p.hour;
  const wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year: p.year, month: p.month, day: p.day, hour, minute: p.minute,
    isoWeekday: wd === 0 ? 7 : wd,
    dateStr: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    minutes: hour * 60 + p.minute,
  };
};

/** Offset (ms) of the zone from UTC at the given instant. */
const offsetAt = (ms: number, tz: string): number => {
  const q = partsInZone(new Date(ms), tz);
  return Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, 0) - Math.floor(ms / 60000) * 60000;
};

/** Instant for the wall-clock date (yyyy-MM-dd) + hour/minute in the given zone. Invalid date gives an Invalid Date. */
export const zonedToInstant = (dateStr: string, h: number, m: number, tz?: string | null): Date => {
  const mt = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr || '');
  if (!mt) return new Date(NaN);
  const zone = resolveTz(tz);
  const wall = Date.UTC(+mt[1], +mt[2] - 1, +mt[3], h, m, 0);
  let guess = wall - offsetAt(wall, zone);
  const corrected = wall - offsetAt(guess, zone); // re-evaluate across DST transitions
  guess = corrected;
  return new Date(guess);
};

export const formatTimeInZone = (date: Date, tz?: string | null): string => {
  const { hour, minute } = partsInZone(date, tz);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
};
