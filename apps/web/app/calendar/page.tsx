'use client';
import { CalendarView } from '../../components/calendar/CalendarView';
export default function Page() {
  return (
    <div className="space-y-4 p-4 sm:p-6 lg:p-8">
      <h1 className="text-2xl font-bold text-slate-900">Room calendar</h1>
      <CalendarView showNavigator />
    </div>
  );
}
