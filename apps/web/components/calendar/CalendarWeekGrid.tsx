'use client';

import type { CSSProperties } from 'react';
import { format } from 'date-fns';
import type { Booking, BlockedSlot, Room } from '../../types';
import { isMaintenanceReason } from '../../utils/blockedSlots';
import { useApp } from '../../context/AppContext';
import { formatTimeInZone, partsInZone, resolveTz, zonedToInstant } from '../shared/portalTime';
import styles from './CalendarTimeline.module.css';

const HOUR_HEIGHT = 64;
const HOUR_MS = 3_600_000;

interface TimeEntry {
  id: string;
  startTime: Date;
  endTime: Date;
}

type Entry =
  | (TimeEntry & { kind: 'booking'; booking: Booking })
  | (TimeEntry & { kind: 'block'; block: BlockedSlot });

/** Instant for `hour:00` on the calendar day of `date`; in the portal zone when `tz` is given, else the browser's. */
export function atHour(date: Date, hour: number, tz?: string) {
  if (tz) return zonedToInstant(format(date, 'yyyy-MM-dd'), hour, 0, tz);
  const time = new Date(date);
  time.setHours(hour, 0, 0, 0);
  return time;
}

function overlaps(entry: TimeEntry, start: Date, end: Date) {
  return entry.startTime < end && entry.endTime > start;
}

function positionEntries(entries: Entry[]) {
  const positioned: { entry: Entry; lane: number; lanes: number }[] = [];
  let laneEnds: Date[] = [];
  let groupStart = 0;

  function finishGroup() {
    for (let index = groupStart; index < positioned.length; index++) {
      positioned[index].lanes = laneEnds.length;
    }
    groupStart = positioned.length;
  }

  for (const entry of entries.sort((a, b) => a.startTime.getTime() - b.startTime.getTime())) {
    if (laneEnds.every(end => end <= entry.startTime)) {
      finishGroup();
      laneEnds = [];
    }
    const available = laneEnds.findIndex(end => end <= entry.startTime);
    const lane = available < 0 ? laneEnds.length : available;
    laneEnds[lane] = entry.endTime;
    positioned.push({ entry, lane, lanes: 1 });
  }
  finishGroup();
  return positioned;
}

interface CalendarWeekGridProps {
  dates: Date[];
  hours: number[];
  rooms: Room[];
  bookings: Booking[];
  blockedSlots: BlockedSlot[];
  isClosed: (date: Date) => boolean;
  canBook: boolean;
  canOpenBooking: (booking: Booking) => boolean;
  onBook: (room: Room, time: Date) => void;
  onOpenBooking: (booking: Booking) => void;
  onOpenDay: (day: Date) => void;
  renderNow: (slotHeight: number) => React.ReactNode;
}

export function CalendarWeekGrid({
  dates, hours, rooms, bookings, blockedSlots, isClosed, canBook, canOpenBooking,
  onBook, onOpenBooking, onOpenDay, renderNow,
}: CalendarWeekGridProps) {
  const tz = resolveTz(useApp().settings.timezone);
  const now = new Date();
  const todayStr = partsInZone(now, tz).dateStr;
  const firstHour = hours[0];
  const lastHour = hours[hours.length - 1] + 1;
  const roomLanes: { id: string | null; label: string; room: Room | null }[] = rooms.map(room => ({ id: room.id, label: room.name, room }));
  const virtualBookings = bookings.filter(booking => booking.roomId === null);
  if (virtualBookings.some(booking => dates.some(date => overlaps(booking, atHour(date, firstHour, tz), atHour(date, lastHour, tz))))) {
    roomLanes.push({ id: null, label: 'Virtual meetings', room: null });
  }

  if (!roomLanes.length) {
    return (
      <div role="region" aria-label="Weekly room schedule" className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        No rooms match these filters.
      </div>
    );
  }

  const minDayWidth = roomLanes.length * 6.75;
  const weekLayout = {
    '--week-room-count': roomLanes.length,
    gridTemplateColumns: `3.5rem repeat(${dates.length}, minmax(${minDayWidth}rem, 1fr))`,
    minWidth: `${3.5 + dates.length * minDayWidth}rem`,
  } as CSSProperties;

  const bookingsByRoom = new Map<string | null, Booking[]>();
  for (const booking of bookings) {
    const scheduled = bookingsByRoom.get(booking.roomId);
    if (scheduled) scheduled.push(booking);
    else bookingsByRoom.set(booking.roomId, [booking]);
  }
  const blocksByRoom = new Map<string, BlockedSlot[]>();
  for (const block of blockedSlots) {
    const scheduled = blocksByRoom.get(block.roomId);
    if (scheduled) scheduled.push(block);
    else blocksByRoom.set(block.roomId, [block]);
  }

  return (
    <div role="region" aria-label="Weekly room schedule" tabIndex={0}
      onWheel={event => {
        if (event.deltaY && event.currentTarget.scrollHeight <= event.currentTarget.clientHeight + 1) {
          const main = event.currentTarget.closest('main');
          if (main) { main.scrollTop += event.deltaY; event.preventDefault(); }
        }
      }}
      className="min-w-0 overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className={styles.weekGrid} style={weekLayout}>
        <div className="sticky top-0 left-0 z-40 border-b border-r border-slate-200 bg-slate-50 px-2 py-3 text-xs font-medium text-slate-500">Time</div>
        {dates.map(date => {
          const label = format(date, 'EEEE, MMMM d');
          const today = format(date, 'yyyy-MM-dd') === todayStr;
          return (
            <div key={label} className={`sticky top-0 z-30 flex min-w-0 flex-col border-b border-r border-slate-200 last:border-r-0 ${today ? styles.todayHeading : 'bg-slate-50'}`}>
              <h3 className="flex-1 px-2 py-2">
                <button type="button" aria-label={`Open ${label} in Day view`} aria-current={today ? 'date' : undefined}
                  className="flex w-full items-baseline gap-2 rounded text-left hover:text-indigo-600" onClick={() => onOpenDay(date)}>
                  <span className="text-lg font-semibold tabular-nums text-slate-900">{format(date, 'd')}</span>
                  <span className="text-xs font-medium text-slate-600">{format(date, 'EEEE')}</span>
                </button>
                {isClosed(date) && <span className="block text-[10px] font-medium text-slate-500">Closed</span>}
              </h3>
              <div className={`${styles.weekRoomLanes} border-t border-slate-200`} aria-hidden="true">
                {roomLanes.map(lane => (
                  <span key={lane.id ?? 'virtual'} title={lane.label} className="truncate border-r border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 last:border-r-0">
                    {lane.label}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
        <div aria-hidden="true" className="sticky left-0 z-20 border-r border-slate-200 bg-slate-50">
          {hours.map(hour => (
            <div className="border-b border-slate-100 px-2 pt-1 text-right text-[11px] tabular-nums text-slate-500" key={hour} style={{ height: HOUR_HEIGHT }}>
              {formatTimeInZone(atHour(dates[0], hour, tz), tz).replace(':00', '')}
            </div>
          ))}
        </div>
        {dates.map(date => {
          const label = format(date, 'EEEE, MMMM d');
          const start = atHour(date, firstHour, tz);
          const end = atHour(date, lastHour, tz);
          const closed = isClosed(date);
          const slots = hours.flatMap(hour => [0, 30].map(minute => {
            const from = atHour(date, hour, tz);
            from.setMinutes(minute);
            return { hour, minute, from, to: new Date(from.getTime() + 30 * 60_000) };
          }));

          return (
            <div key={label} role="group" aria-label={label} className={`${styles.weekRoomLanes} relative min-w-0 border-r border-slate-200 last:border-r-0 ${closed ? 'bg-slate-50' : ''}`}>
              {roomLanes.map(lane => {
                const dayBookings = (bookingsByRoom.get(lane.id) ?? []).filter(booking => overlaps(booking, start, end));
                const dayBlocks = lane.id === null ? [] : (blocksByRoom.get(lane.id) ?? []).filter(block => overlaps(block, start, end));
                const entries: Entry[] = [
                  ...dayBookings.map(booking => ({ id: booking.id, startTime: booking.startTime, endTime: booking.endTime, kind: 'booking' as const, booking })),
                  ...dayBlocks.map(block => ({ id: block.id, startTime: block.startTime, endTime: block.endTime, kind: 'block' as const, block })),
                ];
                return (
                  <div key={lane.id ?? 'virtual'} role="group" aria-label={lane.label} className="relative min-w-0 border-r border-slate-200 last:border-r-0">
                    {hours.map(hour => (
                      <div key={hour} className={styles.hour} style={{ height: HOUR_HEIGHT }}>
                        {slots.filter(slot => slot.hour === hour).map(({ minute, from, to }) => {
                          const room = lane.room;
                          const available = room && canBook && !closed && from >= now &&
                            !entries.some(entry => overlaps(entry, from, to));
                          return available ? (
                            <button key={minute} type="button" className={`${styles.slot} ${styles.halfSlot}`}
                              style={{ top: minute === 0 ? 0 : '50%', height: '50%' }}
                              aria-label={`Book ${room.name} on ${label} at ${formatTimeInZone(from, tz)}`} onClick={() => onBook(room, from)}>
                              <span aria-hidden="true">Book {formatTimeInZone(from, tz)} – {formatTimeInZone(to, tz)}</span>
                            </button>
                          ) : null;
                        })}
                      </div>
                    ))}
                    {positionEntries(entries).map(({ entry, lane: overlapLane, lanes }) => {
                      const clippedStart = Math.max(entry.startTime.getTime(), start.getTime());
                      const clippedEnd = Math.min(entry.endTime.getTime(), end.getTime());
                      const top = (clippedStart - start.getTime()) / HOUR_MS * HOUR_HEIGHT;
                      const height = (clippedEnd - clippedStart) / HOUR_MS * HOUR_HEIGHT;
                      const position = { top: top + 1, height: Math.max(1, height - 2), left: `calc(${overlapLane / lanes * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` };
                      if (entry.kind === 'block') {
                        const title = isMaintenanceReason(entry.block.reason) ? 'Maintenance' : 'Blocked';
                        return <div key={`block-${entry.id}`} className={`${styles.event} ${styles.block}`} style={position} title={entry.block.reason}>
                          <strong>{title}</strong><span>{entry.block.reason}</span>
                        </div>;
                      }
                      const booking = entry.booking;
                      const time = `${formatTimeInZone(booking.startTime, tz)} – ${formatTimeInZone(booking.endTime, tz)}`;
                      const tooltip = `${booking.title} · ${lane.label} · ${time}`;
                      const content = <><strong>{booking.title}</strong><span>{time}</span></>;
                      return canOpenBooking(booking)
                        ? <button type="button" key={entry.id} className={styles.event} style={position} title={tooltip} onClick={() => onOpenBooking(booking)}>{content}</button>
                        : <div key={entry.id} className={styles.event} style={position} title={tooltip}>{content}</div>;
                    })}
                  </div>
                );
              })}
              {format(date, 'yyyy-MM-dd') === todayStr && renderNow(HOUR_HEIGHT)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
