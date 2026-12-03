'use client';

import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { partsInZone, resolveTz } from '../shared/portalTime';
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, startOfWeek, startOfMonth } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface CalendarMonthProps {
  date: Date;
  weekView: boolean;
  onSelect: (date: Date) => void;
}

const monday = { weekStartsOn: 1 } as const;

export function CalendarMonth({ date, weekView, onSelect }: CalendarMonthProps) {
  const monthOfSelection = format(date, 'yyyy-MM');
  const [browsing, setBrowsing] = useState<{ anchor: string; month: Date } | null>(null);
  const month = browsing?.anchor === monthOfSelection ? browsing.month : date;
  const days = eachDayOfInterval({
    start: startOfWeek(startOfMonth(month), monday),
    end: endOfWeek(endOfMonth(month), monday),
  });
  const selectedWeek = startOfWeek(date, monday);
  const todayStr = partsInZone(new Date(), resolveTz(useApp().settings.timezone)).dateStr;

  return (
    <section aria-label="Month navigator" className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-1">
        <h2 className="text-sm font-semibold text-slate-900" aria-live="polite">{format(month, 'MMMM yyyy')}</h2>
        <div className="flex gap-0.5">
          {[-1, 1].map(direction => (
            <button
              key={direction}
              type="button"
              aria-label={direction < 0 ? 'Previous month' : 'Next month'}
              className="grid size-7 place-items-center rounded-md text-slate-600 hover:bg-slate-100"
              onClick={() => setBrowsing({ anchor: monthOfSelection, month: addMonths(month, direction) })}
            >
              {direction < 0 ? <ChevronLeft size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-7 gap-y-1 text-center">
        {days.slice(0, 7).map(day => (
          <abbr key={day.getDay()} title={format(day, 'EEEE')} className="pb-1 text-[10px] font-medium text-slate-500 no-underline">{format(day, 'EEEEE')}</abbr>
        ))}
        {days.map(day => {
          const selected = isSameDay(day, date);
          const inWeek = weekView && isSameDay(startOfWeek(day, monday), selectedWeek);
          const dateLabel = format(day, 'EEEE, MMMM d, yyyy');
          return (
            <button
              key={dateLabel}
              type="button"
              aria-label={dateLabel}
              aria-current={format(day, 'yyyy-MM-dd') === todayStr ? 'date' : undefined}
              aria-pressed={selected}
              className={`mx-auto size-7 rounded-md text-xs font-medium
                ${selected ? 'bg-indigo-600 text-white' : inWeek ? 'bg-indigo-100 text-indigo-700' : isSameMonth(day, month) ? 'text-slate-700 hover:bg-slate-100' : 'text-slate-500 hover:bg-slate-100'}
                ${format(day, 'yyyy-MM-dd') === todayStr && !selected ? 'ring-1 ring-inset ring-indigo-500' : ''}
              `}
              onClick={() => { setBrowsing(null); onSelect(day); }}
            >
              {format(day, 'd')}
            </button>
          );
        })}
      </div>
    </section>
  );
}
