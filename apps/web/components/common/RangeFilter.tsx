'use client';
import React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { endOfDay, format, parseISO, startOfDay } from 'date-fns';
import { X } from 'lucide-react';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD (and ?status=) filters, used by the links on the Reports page.
 * Pages using it must render inside a <Suspense> boundary.
 */
export function useUrlFilters() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const rawFrom = params.get('from');
  const rawTo = params.get('to');
  const from = rawFrom && YMD.test(rawFrom) ? startOfDay(parseISO(rawFrom)) : null;
  const to = rawTo && YMD.test(rawTo) ? endOfDay(parseISO(rawTo)) : null;
  const active = !!(from || to);
  return {
    status: params.get('status'),
    active,
    from,
    to,
    /** True when the date falls inside the requested range (always true without a range). */
    inRange: (d: Date) => (!from || d >= from) && (!to || d <= to),
    clear: () => {
      const next = new URLSearchParams(params.toString());
      next.delete('from'); next.delete('to');
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname);
    },
  };
}

export const RangeChip: React.FC<{ from: Date | null; to: Date | null; onClear: () => void }> = ({ from, to, onClear }) => {
  if (!from && !to) return null;
  const label = `${from ? format(from, 'd MMM yyyy') : 'start'} – ${to ? format(to, 'd MMM yyyy') : 'today'}`;
  return (
    <div className="inline-flex items-center gap-2 pl-3 pr-1 py-1 rounded-full bg-indigo-50 border border-indigo-100 text-xs font-medium text-indigo-700">
      <span>Showing {label}</span>
      <button type="button" onClick={onClear} aria-label="Clear date filter" className="p-1 rounded-full hover:bg-indigo-100"><X size={12} aria-hidden="true" /></button>
    </div>
  );
};
