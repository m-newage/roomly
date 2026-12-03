'use client';
import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../../context/AppContext';
import { Room, Booking, BookingStatus, UserRole, blocksRoom } from '../../types';
import { format, addDays, startOfWeek, parseISO, isValid } from 'date-fns';
import { ChevronLeft, ChevronRight, Users, Monitor, Search, CalendarDays, LayoutList, Clock, Wifi, Tv, Coffee, Eye, EyeOff, Wrench, Video, LocateFixed } from 'lucide-react';
import { isMaintenanceReason } from '../../utils/blockedSlots';
import { BookingModal } from '../modals/BookingModal';
import { BookingDetail } from '../bookings/BookingDetail';
import { MeetingModeBadge, roomLabel } from '../shared/MeetingModeBadge';
import { getClosedDays, isClosedDay, getOfficeMinutes } from '../shared/workingHours';
import { DatePicker } from '../shared/DatePicker';
import { CalendarMonth } from './CalendarMonth';
import { atHour, CalendarWeekGrid } from './CalendarWeekGrid';
import { formatTimeInZone, partsInZone, resolveTz, zonedToInstant } from '../shared/portalTime';
import timelineStyles from './CalendarTimeline.module.css';

type ViewMode = 'day' | 'week';

const FACILITY_ICONS: Record<string, React.FC<{ size?: number; className?: string }>> = {
  'Video Conf': Monitor,
  'WiFi': Wifi,
  'Display': Tv,
  'Coffee': Coffee,
};

const SLOT_HEIGHT_DAY = 64;

/**
 * Isolated component that manages its own 1-minute timer.
 * Only this component re-renders on each tick instead of the whole CalendarView.
 */
const CurrentTimeLine: React.FC<{ startHour: number; endHour: number; slotHeight: number; showLabel?: boolean; tz?: string }> = React.memo(({ startHour, endHour, slotHeight, showLabel = true, tz }) => {
  const [minutes, setMinutes] = useState(() => partsInZone(new Date(), tz).minutes);

  useEffect(() => {
    const interval = setInterval(() => {
      setMinutes(partsInZone(new Date(), tz).minutes);
    }, 60000);
    return () => clearInterval(interval);
  }, [tz]);

  const hourFrac = minutes / 60;
  if (hourFrac < startHour || hourFrac >= endHour) return null;
  const top = (hourFrac - startHour) * slotHeight;
  const now = new Date();
  return (
    <div data-calendar-current-time="true" className="absolute left-0 right-0 z-10 pointer-events-none" style={{ top: `${top}px` }}>
      <div className="flex items-center">
        {showLabel && <div className="w-16 flex justify-end pr-1">
          <span className="text-[9px] font-bold text-indigo-600 bg-indigo-50 px-1 rounded">{formatTimeInZone(now, tz).replace(/ [AP]M$/, '')}</span>
        </div>}
        <div className="flex-1 h-[2px] bg-indigo-500 relative">
          <div className="absolute left-0 -top-[3px] w-2 h-2 bg-indigo-500 rounded-full" />
        </div>
      </div>
    </div>
  );
});
CurrentTimeLine.displayName = 'CurrentTimeLine';

export const CalendarView: React.FC<{ showNavigator?: boolean }> = ({ showNavigator = false }) => {
  const { rooms, bookings, viewDate, setViewDate, currentUser, blockedSlots, roomBlocks, settings } = useApp();
  const tz = resolveTz(settings.timezone);
  const [selectedBlock, setSelectedBlock] = useState<string>('ALL');
  const [selectedRoom, setSelectedRoom] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<{room: Room, time: Date, durationHours?: number} | null>(null);
  const [isCompact, setIsCompact] = useState<boolean | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('day');
  const calendarUrlInitialized = React.useRef(false);
  const [detailBooking, setDetailBooking] = useState<Booking | null>(null);
  const [editBooking, setEditBooking] = useState<Booking | null>(null);
  const [showAllHours, setShowAllHours] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [finderStart, setFinderStart] = useState(() => {
    const p = partsInZone(new Date(), tz);
    const next = partsInZone(zonedToInstant(p.dateStr, 0, Math.ceil(p.minutes / 30) * 30, tz), tz);
    return `${next.dateStr}T${String(next.hour).padStart(2, '0')}:${String(next.minute).padStart(2, '0')}`;
  });
  const [finderDuration, setFinderDuration] = useState(1);
  const [finderCapacity, setFinderCapacity] = useState(2);
  const [finderResults, setFinderResults] = useState<Room[]>([]);
  const [finderSearched, setFinderSearched] = useState(false);
  useEffect(() => {
    if (!showNavigator) { calendarUrlInitialized.current = true; return; }
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get('date');
    if (dateParam) {
      const parsed = parseISO(dateParam);
      if (isValid(parsed)) setViewDate(parsed);
    }
    const mode = params.get('view');
    if (mode === 'day' || mode === 'week') setViewMode(mode);
    const room = params.get('room');
    if (room) setSelectedRoom(room);
    calendarUrlInitialized.current = true;
  // The URL is the initial source for calendar state; context date changes are synchronized below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNavigator]);
  useEffect(() => {
    if (!showNavigator || !calendarUrlInitialized.current) return;
    const url = new URL(window.location.href);
    url.searchParams.set('date', format(viewDate, 'yyyy-MM-dd'));
    url.searchParams.set('view', viewMode);
    if (selectedRoom) url.searchParams.set('room', selectedRoom);
    else url.searchParams.delete('room');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [viewDate, viewMode, selectedRoom, showNavigator]);
  const closedDays = getClosedDays(settings);
  const office = getOfficeMinutes(settings);
  const DEFAULT_START_HOUR = Math.floor(office.start / 60);
  const DEFAULT_END_HOUR = Math.max(DEFAULT_START_HOUR + 1, Math.ceil(office.end / 60));
  const startHour = showAllHours ? 0 : DEFAULT_START_HOUR;
  const endHour = showAllHours ? 24 : DEFAULT_END_HOUR;
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const update = () => setIsCompact(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const roomBookings = useMemo(() => {
    const byRoom = new Map<string | null, Booking[]>();
    for (const booking of bookings) {
      if (!blocksRoom(booking.status)) continue;
      const group = byRoom.get(booking.roomId);
      if (group) group.push(booking);
      else byRoom.set(booking.roomId, [booking]);
    }
    for (const group of byRoom.values()) group.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    return byRoom;
  }, [bookings]);

  const blocksByRoom = useMemo(() => {
    const byRoom = new Map<string, typeof blockedSlots>();
    for (const block of blockedSlots) {
      const group = byRoom.get(block.roomId);
      if (group) group.push(block);
      else byRoom.set(block.roomId, [block]);
    }
    return byRoom;
  }, [blockedSlots]);

  const matchingRooms = rooms.filter(r => {
    // Hide restricted rooms the current user cannot book
    const isPrivileged = [UserRole.ADMIN, UserRole.RECEPTION, UserRole.IT].includes(currentUser.role);
    if (r.restricted && !isPrivileged && !r.allowedUserIds?.includes(currentUser.id)) return false;
    if (selectedBlock !== 'ALL' && r.block !== selectedBlock) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return r.name.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q) ||
        r.block.toLowerCase().includes(q) ||
        r.facilities.some(f => f.toLowerCase().includes(q)) ||
        r.capacity.toString().includes(q);
    }
    return true;
  });
  const filteredRooms = selectedRoom ? matchingRooms.filter(room => room.id === selectedRoom) : matchingRooms;
  const unfiltered = selectedBlock === 'ALL' && !searchQuery.trim() && !selectedRoom;
  const visibleBookings = [
    ...filteredRooms.flatMap(room => roomBookings.get(room.id) ?? []),
    ...(unfiltered ? roomBookings.get(null) ?? [] : []),
  ];

  const timeSlots = Array.from({ length: endHour - startHour }, (_, i) => i + startHour);

  const canViewAllBookings = [UserRole.ADMIN, UserRole.RECEPTION, UserRole.IT, UserRole.ADMINISTRATION].includes(currentUser.role);

  const getRoomStatus = (room: Room, date: Date): { label: string; color: string } => {
    const now = new Date();
    if (format(date, 'yyyy-MM-dd') !== partsInZone(now, tz).dateStr) return { label: 'N/A', color: 'bg-slate-100 text-slate-500' };
    const scheduled = roomBookings.get(room.id) ?? [];
    const currentBooking = scheduled.find(b => b.startTime <= now && b.endTime > now);
    if (currentBooking) return { label: 'In Use', color: 'bg-red-100 text-red-700' };
    const nextBooking = scheduled.find(b =>
      partsInZone(b.startTime, tz).dateStr === partsInZone(now, tz).dateStr && b.startTime > now &&
      b.startTime.getTime() - now.getTime() < 3600000
    );
    if (nextBooking) return { label: `In ${Math.ceil((nextBooking.startTime.getTime() - now.getTime()) / 60000)}m`, color: 'bg-amber-100 text-amber-700' };
    return { label: 'Available', color: 'bg-green-100 text-green-700' };
  };

  const handleSlotClick = (room: Room, time: Date) => {
    // Closed days (non-working days) cannot be booked when allowWeekendBookings is off
    if (isClosedDay(time, closedDays)) return;

    // Block if maintenance mode is on (except admin)
    if (settings.maintenanceMode && currentUser.role !== UserRole.ADMIN) return;

    if (time.getTime() < Date.now()) return;
    setSelectedSlot({ room, time });
    setEditBooking(null);
    setIsModalOpen(true);
  };

  const handlePreviousDay = () => setViewDate(addDays(viewDate, viewMode === 'week' ? -7 : -1));
  const handleNextDay = () => setViewDate(addDays(viewDate, viewMode === 'week' ? 7 : 1));
  const portalToday = () => new Date(`${partsInZone(new Date(), tz).dateStr}T00:00:00`);
  const handleToday = () => setViewDate(portalToday());
  const jumpToNow = () => {
    setViewDate(portalToday());
    setViewMode('day');
    setShowAllHours(true);
    requestAnimationFrame(() => document.querySelector('[data-calendar-current-time]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  };

  const findAvailableRooms = () => {
    const start = zonedToInstant(finderStart.slice(0, 10), +finderStart.slice(11, 13), +finderStart.slice(14, 16), tz);
    const end = new Date(start.getTime() + finderDuration * 60 * 60 * 1000);
    const available = filteredRooms.filter(room => start > new Date() && !isClosedDay(start, closedDays, tz) &&
      (!settings.maintenanceMode || currentUser.role === UserRole.ADMIN) &&
      room.capacity >= finderCapacity &&
      ![...(roomBookings.get(room.id) ?? []), ...(blocksByRoom.get(room.id) ?? [])].some(entry =>
        entry.startTime < end && entry.endTime > start
      ));
    setFinderResults(available);
    setFinderSearched(true);
  };

  const chooseFinderRoom = (room: Room) => {
    const start = zonedToInstant(finderStart.slice(0, 10), +finderStart.slice(11, 13), +finderStart.slice(14, 16), tz);
    setViewDate(new Date(`${finderStart.slice(0, 10)}T00:00:00`));
    setViewMode('day');
    setSelectedRoom(room.id);
    setShowAllHours(true);
    setFinderOpen(false);
    setSelectedSlot({ room, time: start, durationHours: finderDuration });
    setEditBooking(null);
    setIsModalOpen(true);
  };

  const weekStart = startOfWeek(viewDate, { weekStartsOn: 1 });
  const weekEnd = addDays(weekStart, 6);
  const weekLabel = `${format(weekStart, weekStart.getFullYear() === weekEnd.getFullYear() ? 'MMM d' : 'MMM d, yyyy')} – ${format(weekEnd, 'MMM d')}`;
  const displayedDays = viewMode === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)) : [viewDate];

  const getInitials = (name: string) => {
    const parts = name.split(' ');
    return parts.length >= 2 ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase() : name.substring(0, 2).toUpperCase();
  };

  const getBookingStyle = (booking: Booking, isOwn: boolean) => {
    if (isOwn) {
      return booking.status === BookingStatus.PENDING
        ? 'bg-amber-50 border-amber-400 text-amber-900'
        : 'bg-indigo-50 border-indigo-500 text-indigo-900';
    }
    return 'bg-slate-50 border-slate-400 text-slate-700';
  };

  const renderDayGrid = (date: Date) => {
    const slotHeight = SLOT_HEIGHT_DAY;
    const now = new Date();
    const isToday = format(date, 'yyyy-MM-dd') === partsInZone(now, tz).dateStr;
    const dayClosed = isClosedDay(date, closedDays);
    const gridStart = atHour(date, startHour, tz).getTime();
    const gridEnd = atHour(date, endHour, tz).getTime();
    const overlaps = (entry: { startTime: Date; endTime: Date }, from: number, to: number) =>
      entry.startTime.getTime() < to && entry.endTime.getTime() > from;
    const roomsForDay = filteredRooms.map(room => ({
      room,
      bookings: (roomBookings.get(room.id) ?? []).filter(entry => overlaps(entry, gridStart, gridEnd)),
      blocks: (blocksByRoom.get(room.id) ?? []).filter(entry => overlaps(entry, gridStart, gridEnd)),
    }));
    const virtualDayBookings = unfiltered ? (roomBookings.get(null) ?? []).filter(b => partsInZone(b.startTime, tz).dateStr === format(date, 'yyyy-MM-dd')) : [];

    return (
      <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-l-4 border-indigo-500 pl-3">
        <h2 className="text-base font-semibold text-slate-900">{format(date, 'EEEE, MMMM d')}</h2>
        <span className="text-xs text-slate-500">{filteredRooms.length} {filteredRooms.length === 1 ? 'room' : 'rooms'}</span>
      </div>
      {dayClosed && (
        <div className="bg-slate-100 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-medium text-slate-600">
          The office is closed on {format(date, 'EEEE')}. Bookings are not available for this day.
        </div>
      )}
      <div className="sticky top-0 z-30 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 shadow-sm backdrop-blur dark:border-slate-700 dark:bg-slate-900/95" aria-label={`Pinned schedule for ${format(date, 'EEEE, MMMM d')}`}>
        <span className="mr-1 text-xs font-bold text-slate-800 dark:text-slate-100">{format(date, 'EEE, MMM d')}</span>
        {filteredRooms.map(room => <span key={room.id} className="max-w-40 truncate rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">{room.name}</span>)}
      </div>
      <div
        role="region"
        aria-label={`Room schedule for ${format(date, 'EEEE, MMMM d')}`}
        tabIndex={0}
        onWheel={event => {
          if (event.deltaY && event.currentTarget.scrollHeight <= event.currentTarget.clientHeight + 1) {
            const main = event.currentTarget.closest('main');
            if (main) { main.scrollTop += event.deltaY; event.preventDefault(); }
          }
        }}
        className="min-w-0 overflow-x-auto bg-white rounded-2xl shadow-sm border border-slate-200"
      >
        <div className={timelineStyles.dayGrid} style={{ minWidth: 64 + filteredRooms.length * 150 }}>
        {/* Header Row (Rooms) */}
        <div className="sticky top-0 z-20 flex border-b border-slate-200 bg-white">
          <div className="sticky left-0 z-30 w-16 flex-shrink-0 p-2 border-r border-slate-200 bg-gradient-to-b from-slate-50 to-slate-100/80 flex flex-col justify-center">
            <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Time</span>
          </div>
          {filteredRooms.map(room => {
            const status = getRoomStatus(room, date);
            return (
              <div key={room.id} className="flex-1 min-w-[150px] p-3 border-r border-slate-100 last:border-r-0">
                <div className="flex items-center gap-2 mb-1.5">
                  <h3 className="font-bold text-slate-800 truncate text-xs">{room.name}</h3>
                  <span className={`text-[9px] px-2 py-0.5 rounded-full font-bold ${status.color} whitespace-nowrap flex-shrink-0`}>
                    {status.label}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="flex items-center gap-1 text-[10px] text-slate-400 font-medium"><Users size={10} />{room.capacity}</span>
                  <span className={`text-[9px] px-1.5 py-0.5 rounded-md font-semibold ${room.type === 'Board Room' ? 'bg-purple-50 text-purple-600' : 'bg-blue-50 text-blue-600'}`}>
                    {room.type === 'Board Room' ? 'Board' : 'Conf'}
                  </span>
                  <div className="flex items-center gap-1 ml-auto">
                    {room.facilities.slice(0, 3).map(f => {
                      const Icon = FACILITY_ICONS[f];
                      return Icon ? <Icon key={f} size={11} className="text-slate-300" /> : null;
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Time Slots */}
        <div className="flex-1 relative">
          {/* Current time indicator — isolated component, only it re-renders each minute */}
          {isToday && <CurrentTimeLine startHour={startHour} endHour={endHour} slotHeight={slotHeight} tz={tz} />}

          {timeSlots.map(hour => {
            const slotTime = atHour(date, hour, tz);
            const slotEnd = atHour(date, hour + 1, tz);
            const slotLabel = `${formatTimeInZone(slotTime, tz)} – ${formatTimeInZone(slotEnd, tz)}`;
            const isPast = slotTime <= now;
            return (
            <div key={hour} className={`flex ${timelineStyles.hour}`} style={{ height: slotHeight }}>
              <div className="w-16 flex-shrink-0 px-1 py-1 text-right border-r border-slate-200 bg-gradient-to-r from-slate-50/80 to-white flex items-start justify-end">
                <span className="text-[10px] font-semibold text-slate-400 mt-1">{formatTimeInZone(slotTime, tz).replace(':00', '')}</span>
              </div>
              {roomsForDay.map(({ room, bookings: scheduled, blocks }) => {
                const booking = scheduled.some(entry => overlaps(entry, slotTime.getTime(), slotEnd.getTime()));
                const blockedSlot = blocks.find(entry => overlaps(entry, slotTime.getTime(), slotEnd.getTime()));
                const blocked = !!blockedSlot;
                const maintenance = blockedSlot && isMaintenanceReason(blockedSlot.reason);
                const canBook = !dayClosed &&
                  (!settings.maintenanceMode || currentUser.role === UserRole.ADMIN);

                return (
                  <div key={room.id} className={`flex-1 min-w-[150px] border-r border-slate-100/60 last:border-r-0 relative
                    ${dayClosed ? 'bg-slate-100/70' : ''}
                    ${isPast && !booking ? 'bg-slate-50/50' : ''}
                    ${blocked && !isPast && !maintenance ? 'bg-red-50/40' : ''}
                  `}>
                    {blocked && !booking && (
                      <div
                        title={blockedSlot!.reason}
                        className={`absolute inset-0.5 rounded-md border flex items-center justify-center gap-1 ${maintenance ? '' : 'bg-red-100/60 border-red-200/60'}`}
                        // Fixed colours (not theme classes) so the dark-theme remap can't wash out the text
                        style={maintenance ? { backgroundColor: '#fde047', borderColor: '#eab308' } : undefined}
                      >
                        {maintenance && <Wrench size={11} style={{ color: '#000' }} />}
                        <span className={`text-[10px] font-bold ${maintenance ? '' : 'text-red-600'}`} style={maintenance ? { color: '#000' } : undefined}>{maintenance ? 'Maintenance' : 'Blocked'}</span>
                      </div>
                    )}

                    {canBook && [0, 30].map(minutes => {
                      const halfStart = new Date(slotTime.getTime() + minutes * 60_000);
                      const halfEnd = new Date(halfStart.getTime() + 30 * 60_000);
                      const available = halfStart > now && !scheduled.some(entry => entry.startTime < halfEnd && entry.endTime > halfStart) &&
                        !blocks.some(entry => entry.startTime < halfEnd && entry.endTime > halfStart);
                      if (!available) return null;
                      return <button key={minutes} type="button"
                        aria-label={`Book ${room.name}, ${format(date, 'EEEE, MMMM d')} at ${formatTimeInZone(halfStart, tz)}`}
                        className="group absolute inset-x-0 z-[1] grid h-1/2 place-items-center hover:bg-indigo-50/30 focus-visible:bg-indigo-50/30"
                        style={{ top: minutes === 0 ? 0 : '50%' }}
                        onClick={() => handleSlotClick(room, halfStart)}>
                        <span aria-hidden="true" className="invisible rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-semibold text-white group-hover:visible group-focus-visible:visible">
                          Book {formatTimeInZone(halfStart, tz)} – {formatTimeInZone(halfEnd, tz)}
                        </span>
                      </button>;
                    })}
                  </div>
                );
              })}
            </div>
            );
          })}

          {/* ── Booking blocks overlay ── pixel-perfect positioning relative to grid top */}
          <div className="absolute inset-0 pointer-events-none flex">
            <div className="w-16 flex-shrink-0" />
            {roomsForDay.map(({ room, bookings: roomDayBookings }) => {
              return (
                <div key={room.id} className="flex-1 min-w-[150px] relative">
                  {roomDayBookings.map(booking => {
                    const bStart = Math.max(booking.startTime.getTime(), gridStart);
                    const bEnd = Math.min(booking.endTime.getTime(), gridEnd);
                    const durationMins = (bEnd - bStart) / 60000;
                    const topPx = ((bStart - gridStart) / 3600000) * slotHeight + 2;
                    const heightPx = Math.max(1, (durationMins / 60) * slotHeight - 4);
                    const isOwn = booking.userId === currentUser.id;
                    const canOpen = isOwn || canViewAllBookings;
                    const showDetails = true; // everyone sees titles (no 'Busy' masking)
                    const style = getBookingStyle(booking, isOwn);
                    return (
                      <div
                        key={booking.id}
                        className={`absolute left-0.5 right-0.5 rounded-xl p-2 shadow-sm border-l-[3px] overflow-hidden z-[2] pointer-events-auto cursor-pointer ${style}`}
                        style={{ top: `${topPx}px`, height: `${heightPx}px` }}
                        onClick={() => { if (canOpen) setDetailBooking(booking); }}
                      >
                        {showDetails ? (
                          <>
                            <div className="flex items-center gap-1.5">
                              <div className={`flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[8px] font-bold text-white ${isOwn ? 'bg-indigo-500' : 'bg-slate-400'}`}>
                                {getInitials(booking.userName)}
                              </div>
                              <p className="font-semibold text-[11px] truncate leading-tight">{booking.title}</p>
                            </div>
                            {durationMins > 45 && (
                              <p className="text-[9px] opacity-60 mt-0.5 ml-6 flex items-center gap-0.5">
                                <Clock size={8} />
                                {formatTimeInZone(booking.startTime, tz)} – {formatTimeInZone(booking.endTime, tz)}
                              </p>
                            )}
                            {booking.meetingMode !== 'IN_PERSON' && (
                              <div
                                className={`absolute bottom-1 right-1.5 flex items-center gap-0.5 text-[8px] font-bold px-1 rounded ${isOwn ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-200 text-slate-500'}`}
                                title={booking.meetingMode === 'HYBRID' ? 'Hybrid meeting (room + online)' : 'Virtual meeting with a reserved room'}
                              >
                                <Video size={9} /> {booking.meetingMode === 'HYBRID' ? 'Hybrid' : 'Online'}
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="flex items-center gap-1.5 h-full">
                            <div className="w-5 h-5 rounded-full bg-slate-300 flex items-center justify-center">
                              <Users size={9} className="text-white" />
                            </div>
                            <p className="font-medium text-[11px] text-slate-500">Occupied</p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      </div>

      {/* Virtual meetings without a room */}
      {unfiltered && <div className="bg-white rounded-2xl shadow-sm border border-violet-200 overflow-hidden">
        <div className="px-4 py-2.5 bg-violet-50 border-b border-violet-100 flex items-center gap-2">
          <Video size={14} className="text-violet-600" />
          <h3 className="text-xs font-bold text-violet-800">Virtual meetings</h3>
          <span className="text-[10px] text-violet-500">No room reserved &middot; {virtualDayBookings.length}</span>
        </div>
        {virtualDayBookings.length === 0 ? (
          <p className="px-4 py-3 text-xs text-slate-400">No room-less virtual meetings on this day.</p>
        ) : (
          <div className="flex flex-wrap gap-2 p-3">
            {virtualDayBookings.map(b => {
              const isOwn = b.userId === currentUser.id;
              return (
                <div
                  key={b.id}
                  onClick={() => { if (isOwn || canViewAllBookings) setDetailBooking(b); }}
                  className={`min-w-[180px] max-w-[260px] rounded-xl border-l-[3px] border px-3 py-2 cursor-pointer ${isOwn ? 'bg-indigo-50 border-indigo-300 text-indigo-900' : 'bg-slate-50 border-slate-300 text-slate-700'}`}
                >
                  <p className="text-xs font-semibold truncate">{b.title}</p>
                  <p className="text-[10px] opacity-70 flex items-center gap-1 mt-0.5">
                    <Clock size={9} /> {formatTimeInZone(b.startTime, tz)} – {formatTimeInZone(b.endTime, tz)}
                  </p>
                  <p className="text-[10px] opacity-70 truncate mt-0.5">{b.userName}{b.itRequirements.platform ? ` · ${b.itRequirements.platform}` : ''}</p>
                </div>
              );
            })}
          </div>
        )}
      </div>}
      </>
    );
  };

  return (
    <div className={showNavigator ? 'grid min-w-0 items-start gap-4 xl:grid-cols-[14.5rem_minmax(0,1fr)]' : 'min-w-0'}>
      {showNavigator && <aside className="hidden xl:block"><CalendarMonth date={viewDate} weekView={viewMode === 'week'} onSelect={setViewDate} /></aside>}
      <div className="flex min-w-0 flex-col gap-4">
      {/* Controls */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Date Navigation */}
          <div className="flex items-center gap-1 bg-slate-50 rounded-xl border border-slate-200 px-1 py-0.5">
            <button type="button" aria-label={viewMode === 'week' ? 'Previous week' : 'Previous day'} onClick={handlePreviousDay} className="p-2 hover:bg-white rounded-lg transition-colors">
              <ChevronLeft size={16} className="text-slate-500" />
            </button>
            <button onClick={handleToday} className="px-2.5 py-1.5 text-xs font-bold text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors">
              Today
            </button>
          <button type="button" onClick={jumpToNow} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50" aria-label="Jump to now">
            <LocateFixed size={13} /> Now
          </button>
            <div aria-live="polite" className="text-center min-w-[120px] px-2">
              <span className="block font-bold text-slate-900 text-sm">
                {viewMode === 'week' ? weekLabel : format(viewDate, 'EEEE')}
              </span>
              <span className="block text-[10px] text-slate-500 font-medium">
                {viewMode === 'week' ? format(weekEnd, 'yyyy') : format(viewDate, 'MMM d, yyyy')}
              </span>
            </div>
            <button type="button" aria-label={viewMode === 'week' ? 'Next week' : 'Next day'} onClick={handleNextDay} className="p-2 hover:bg-white rounded-lg transition-colors">
              <ChevronRight size={16} className="text-slate-500" />
            </button>
          </div>
          {showNavigator && <div className="min-w-[8rem] xl:hidden">
            <DatePicker value={format(viewDate, 'yyyy-MM-dd')} onChange={value => setViewDate(new Date(value + 'T00:00:00'))} size="sm" />
          </div>}

          {/* Search */}
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search rooms..."
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setSelectedRoom(''); }}
              className="pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none w-44 bg-slate-50 hover:bg-white transition-colors"
            />
          </div>

          {/* Block Filter */}
          <div className="flex flex-wrap items-center gap-0.5 bg-slate-100 p-0.5 rounded-xl">
            {['ALL', ...roomBlocks.filter(b => b.active).map(b => b.name)].map(block => (
              <button
                key={block}
                onClick={() => { setSelectedBlock(block); setSelectedRoom(''); }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                  selectedBlock === block
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {block === 'ALL' ? 'All Rooms' : block}
              </button>
            ))}
          </div>

          {matchingRooms.length > 0 && <select aria-label="Filter by room" value={selectedRoom} onChange={event => setSelectedRoom(event.target.value)}
            className="max-w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700">
            <option value="">Any matching room</option>
            {matchingRooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
          </select>}

          {/* View Mode Toggle */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-xl">
            <button
              aria-pressed={viewMode === 'day'}
              onClick={() => setViewMode('day')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${viewMode === 'day' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              <LayoutList size={12} /> Day
            </button>
            <button
              aria-pressed={viewMode === 'week'}
              onClick={() => setViewMode('week')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${viewMode === 'week' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              <CalendarDays size={12} /> Week
            </button>
          </div>

          {/* Show/Hide Hours */}
          {isCompact === false && <button
            type="button"
            onClick={() => setShowAllHours(value => !value)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 bg-slate-100 rounded-xl hover:bg-slate-200 transition-colors"
          >
            {showAllHours ? <EyeOff size={12} /> : <Eye size={12} />}
            {showAllHours ? 'Core hours' : '24 hours'}
          </button>}

          <button type="button" onClick={() => { setFinderOpen(value => !value); setFinderResults([]); setFinderSearched(false); }}
            className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
            Find a room
          </button>


        </div>
      </div>

      {finderOpen && <section aria-label="Find an available room" className="grid gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4 sm:grid-cols-[minmax(12rem,1fr)_8rem_8rem_auto] sm:items-end">
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Start time
          <input aria-label="Finder start time" type="datetime-local" step="1800" value={finderStart} onChange={event => setFinderStart(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm" />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Duration
          <select aria-label="Finder duration" value={finderDuration} onChange={event => setFinderDuration(Number(event.target.value))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm">
            {[0.5, 1, 1.5, 2, 3, 4].map(value => <option key={value} value={value}>{value} {value === 1 ? 'hour' : 'hours'}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-700">People
          <input aria-label="Finder capacity" type="number" min={1} value={finderCapacity} onChange={event => setFinderCapacity(Math.max(1, Number(event.target.value) || 1))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm" />
        </label>
        <button type="button" onClick={findAvailableRooms} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">Search availability</button>
        {finderResults.length > 0 ? <div className="sm:col-span-4 flex flex-wrap gap-2" aria-live="polite">
          {finderResults.map(room => <button key={room.id} type="button" onClick={() => chooseFinderRoom(room)} className="rounded-lg border border-indigo-200 bg-white px-3 py-2 text-left text-sm font-semibold text-indigo-800 hover:border-indigo-400">
            {room.name}<span className="ml-2 text-xs font-normal text-slate-500">Up to {room.capacity}</span>
          </button>)}
        </div> : finderSearched ? <p className="sm:col-span-4 text-xs text-slate-500" aria-live="polite">No rooms are available for these requirements.</p> : null}
      </section>}

      {/* Calendar Grid(s) */}

      {isCompact === true && displayedDays.map(day => {
        const dayStart = atHour(day, 0, tz);
        const dayEnd = atHour(day, 24, tz);
        const dayBookings = visibleBookings.filter(booking => booking.startTime < dayEnd && booking.endTime > dayStart)
          .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

        return (
          <section key={dayStart.toISOString()} className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
            <h3 className="px-4 py-3 border-b border-slate-100 bg-slate-50 text-sm font-bold text-slate-900">
              {format(day, 'EEEE, MMMM d')}
            </h3>
            {dayBookings.length === 0 ? (
              <p className="px-4 py-5 text-sm text-slate-500">
                {isClosedDay(day, closedDays) ? 'Office closed' : 'No bookings for this day'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {dayBookings.map(booking => {
                  const room = filteredRooms.find(item => item.id === booking.roomId);
                  const isOwn = booking.userId === currentUser.id;
                  const canOpen = isOwn || canViewAllBookings;
                  const content = (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-900">{booking.title}</span>
                        <span className="block text-xs text-slate-500">
                          {formatTimeInZone(booking.startTime, tz)} – {formatTimeInZone(booking.endTime, tz)} · {roomLabel(room, booking.roomId)}
                        </span>
                      </span>
                      <MeetingModeBadge mode={booking.meetingMode} />
                    </>
                  );
                  const rowClass = 'flex w-full items-center gap-3 px-4 py-3 text-left';
                  return canOpen ? (
                    <button key={booking.id} type="button" className={rowClass} onClick={() => setDetailBooking(booking)}>{content}</button>
                  ) : (
                    <div key={booking.id} className={rowClass}>{content}</div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}

      {isCompact === false && viewMode === 'week' && <div className="sticky top-0 z-30 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 shadow-sm backdrop-blur dark:border-slate-700 dark:bg-slate-900/95" aria-label={`Pinned schedule for ${weekLabel}`}>
        <span className="mr-1 text-xs font-bold text-slate-800 dark:text-slate-100">{weekLabel}</span>
        {filteredRooms.map(room => <span key={room.id} className="max-w-40 truncate rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">{room.name}</span>)}
      </div>}
      {isCompact === false && (viewMode === 'day' ? renderDayGrid(viewDate) : <CalendarWeekGrid
        dates={displayedDays}
        hours={timeSlots}
        rooms={filteredRooms}
        bookings={visibleBookings}
        blockedSlots={filteredRooms.flatMap(room => blocksByRoom.get(room.id) ?? [])}
        isClosed={date => isClosedDay(date, closedDays)}
        canBook={!settings.maintenanceMode || currentUser.role === UserRole.ADMIN}
        canOpenBooking={booking => canViewAllBookings || booking.userId === currentUser.id}
        onBook={handleSlotClick}
        onOpenBooking={setDetailBooking}
        onOpenDay={date => { setViewDate(date); setViewMode('day'); }}
        renderNow={slotHeight => <CurrentTimeLine startHour={startHour} endHour={endHour} slotHeight={slotHeight} showLabel={false} tz={tz} />}
      />)}

      {isModalOpen && selectedSlot && createPortal(
        <BookingModal
          isOpen={isModalOpen}
          onClose={() => { setIsModalOpen(false); setEditBooking(null); }}
          preSelectedRoom={selectedSlot.room}
          preSelectedTime={selectedSlot.time}
          presetDurationHours={selectedSlot.durationHours}
          existingBooking={editBooking}
        />,
        document.body
      )}

      {createPortal(
        <BookingDetail isOpen={!!detailBooking} onClose={() => setDetailBooking(null)} booking={detailBooking} />,
        document.body
      )}
      </div>
    </div>
  );
};
