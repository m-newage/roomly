'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../../context/AppContext';
import { VIEW_ROLES, ViewId } from '../layout/navRoles';
import {
  Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  AlertCircle, ArrowDownRight, ArrowRight, ArrowUpRight, Calendar, ChevronDown, Clock, Coffee, Download, FileJson,
  FileSpreadsheet, FileText, Flame, Inbox, Loader2, Monitor, Sparkles, TrendingDown, TrendingUp, Users,
} from 'lucide-react';
import {
  addDays, differenceInCalendarDays, format, parseISO, startOfMonth, startOfYear, subDays, subMonths, endOfMonth,
} from 'date-fns';
import { ReportData, buildReport, delta } from '../../lib/reports/analytics';
import {
  BOOKING_PDF_COLUMNS, DATASET_LABELS, Dataset, DatasetId, buildDatasets, exportCsv, exportJson, exportPdfSummary,
  exportPdfTable, exportXlsx,
} from '../../lib/reports/exporters';

const TOOLTIP = { borderRadius: 8, border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.15)' };
const AXIS = { fill: '#64748b', fontSize: 11 };
const STATUS_COLORS: Record<string, string> = {
  Pending: '#f59e0b', 'In progress': '#3b82f6', Completed: '#10b981', Cancelled: '#ef4444',
  Confirmed: '#6366f1', Requested: '#a855f7', Rejected: '#94a3b8',
};
const PALETTE = ['#6366f1', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];
const ymd = (d: Date) => format(d, 'yyyy-MM-dd');

// ── presets ──────────────────────────────────────────────────────────────────
const today = () => new Date();
const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: 'Today', range: () => [ymd(today()), ymd(today())] },
  { label: '7 days', range: () => [ymd(subDays(today(), 6)), ymd(today())] },
  { label: '30 days', range: () => [ymd(subDays(today(), 29)), ymd(today())] },
  { label: 'This month', range: () => [ymd(startOfMonth(today())), ymd(today())] },
  { label: 'Last month', range: () => { const p = subMonths(today(), 1); return [ymd(startOfMonth(p)), ymd(endOfMonth(p))]; } },
  { label: '3 months', range: () => [ymd(subMonths(today(), 3)), ymd(today())] },
  { label: 'This year', range: () => [ymd(startOfYear(today())), ymd(today())] },
  { label: 'Next 7 days', range: () => [ymd(today()), ymd(addDays(today(), 6))] },
];

// ── small building blocks ────────────────────────────────────────────────────
const DeltaBadge: React.FC<{ now: number; before: number; goodWhenDown?: boolean }> = ({ now, before, goodWhenDown }) => {
  const d = delta(now, before);
  if (d === null) return <span className="text-[11px] font-medium text-slate-400">new</span>;
  if (d === 0) return <span className="text-[11px] font-medium text-slate-400">no change</span>;
  const up = d > 0;
  const good = goodWhenDown ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${good ? 'text-emerald-600' : 'text-rose-600'}`} title="Compared with the previous period of the same length">
      <Icon size={12} aria-hidden="true" />{Math.abs(d)}%<span className="sr-only"> {up ? 'up' : 'down'} versus previous period</span>
    </span>
  );
};

interface KpiProps {
  title: string; value: string | number; sub?: React.ReactNode; icon: React.FC<{ size?: number }>; tone: string;
  href?: string; hrefLabel?: string; badge?: React.ReactNode;
}
const Kpi: React.FC<KpiProps> = ({ title, value, sub, icon: Icon, tone, href, hrefLabel, badge }) => {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-[11px] font-semibold text-slate-500 uppercase tracking-wide leading-tight">{title}</p>
        <div className={`p-2 rounded-lg flex-shrink-0 ${tone}`}><Icon size={16} /></div>
      </div>
      <div className="mt-3">
        <h3 className="text-2xl font-bold text-slate-900 truncate" title={String(value)}>{value}</h3>
        <div className="mt-1 flex items-center justify-between gap-2 min-h-[1.1rem]">
          <p className="text-xs text-slate-400 truncate">{sub}</p>
          {badge}
        </div>
      </div>
      {href && (
        <p className="mt-3 pt-2 border-t border-slate-100 text-xs font-medium text-indigo-600 flex items-center gap-1 group-hover:gap-2 transition-all">
          {hrefLabel} <ArrowRight size={12} aria-hidden="true" />
        </p>
      )}
    </>
  );
  const cls = 'min-w-0 flex flex-col bg-white p-4 rounded-xl shadow-sm border border-slate-100';
  return href
    ? <Link href={href} className={`${cls} group hover:border-indigo-200 hover:shadow-md transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500`}>{body}</Link>
    : <div className={cls}>{body}</div>;
};

const Card: React.FC<{
  id?: string; title: string; sub?: string; children: React.ReactNode; className?: string;
  csv?: () => void; link?: { href: string; label: string };
}> = ({ id, title, sub, children, className = '', csv, link }) => (
  <section id={id} aria-label={title} className={`bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col ${className}`}>
    <div className="flex items-start justify-between gap-3 mb-4">
      <div className="min-w-0">
        <h3 className="text-base font-bold text-slate-900">{title}</h3>
        {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        {link && <Link href={link.href} className="text-xs font-medium text-indigo-600 hover:bg-indigo-50 px-2 py-1 rounded-md inline-flex items-center gap-1">{link.label}<ArrowRight size={12} aria-hidden="true" /></Link>}
        {csv && <button type="button" onClick={csv} title={`Download ${title} as CSV`} aria-label={`Download ${title} as CSV`} className="text-xs font-medium text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 px-2 py-1 rounded-md inline-flex items-center gap-1"><Download size={12} aria-hidden="true" />CSV</button>}
      </div>
    </div>
    {children}
  </section>
);

const Empty: React.FC<{ text: string }> = ({ text }) => <div className="flex-1 min-h-[8rem] flex items-center justify-center"><p className="text-sm text-slate-400">{text}</p></div>;

const Insight: React.FC<{ label: string; value: string; sub: string; icon: React.FC<{ size?: number }>; tone: string }> = ({ label, value, sub, icon: Icon, tone }) => (
  <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-4 flex items-center gap-3 min-w-0">
    <div className={`p-2.5 rounded-xl flex-shrink-0 ${tone}`}><Icon size={18} /></div>
    <div className="min-w-0">
      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{label}</p>
      <p className="text-base font-bold text-slate-900 truncate">{value}</p>
      <p className="text-xs text-slate-400 truncate">{sub}</p>
    </div>
  </div>
);

const Donut: React.FC<{ data: { name: string; count: number }[]; height?: number }> = ({ data, height = 170 }) => (
  <div className="flex items-center gap-4">
    <div style={{ height, width: height }} className="flex-shrink-0">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="count" nameKey="name" innerRadius="58%" outerRadius="92%" paddingAngle={2} stroke="none">
            {data.map((d, i) => <Cell key={d.name} fill={STATUS_COLORS[d.name] ?? PALETTE[i % PALETTE.length]} />)}
          </Pie>
          <Tooltip contentStyle={TOOLTIP} />
        </PieChart>
      </ResponsiveContainer>
    </div>
    <ul className="space-y-1.5 min-w-0 text-sm">
      {data.map((d, i) => (
        <li key={d.name} className="flex items-center gap-2 min-w-0">
          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: STATUS_COLORS[d.name] ?? PALETTE[i % PALETTE.length] }} />
          <span className="text-slate-600 truncate">{d.name}</span>
          <span className="font-semibold text-slate-900 ml-auto pl-2">{d.count}</span>
        </li>
      ))}
    </ul>
  </div>
);

const RankList: React.FC<{ rows: { name: string; count: number }[]; color?: string }> = ({ rows, color = 'bg-indigo-500' }) => {
  const max = Math.max(1, ...rows.map(r => r.count));
  return (
    <ol className="space-y-2.5">
      {rows.map((r, i) => (
        <li key={r.name}>
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="flex items-center gap-2 min-w-0">
              <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold flex items-center justify-center flex-shrink-0">{i + 1}</span>
              <span className="text-sm font-medium text-slate-700 truncate" title={r.name}>{r.name}</span>
            </span>
            <span className="text-sm font-bold text-slate-600">{r.count}</span>
          </div>
          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden"><div className={`h-full rounded-full ${color}`} style={{ width: `${(r.count / max) * 100}%` }} /></div>
        </li>
      ))}
    </ol>
  );
};

// ── export menu ──────────────────────────────────────────────────────────────
interface ExportAction { key: string; label: string; hint: string; icon: React.FC<{ size?: number }>; run: () => Promise<void> | void }

const ExportMenu: React.FC<{ groups: { title: string; items: ExportAction[] }[] }> = ({ groups }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const run = async (a: ExportAction) => {
    setBusy(a.key); setError(null);
    try { await a.run(); setOpen(false); }
    catch (e) { setError(e instanceof Error ? e.message : 'Export failed'); }
    finally { setBusy(null); }
  };

  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-xl transition-colors shadow-sm">
        <Download size={14} aria-hidden="true" /> Export <ChevronDown size={14} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div role="menu" aria-label="Export formats" className="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-xl z-30 py-1">
          {groups.map(g => (
            <div key={g.title} className="py-1">
              <p className="px-4 pt-1 pb-1 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{g.title}</p>
              {g.items.map(a => (
                <button key={a.key} role="menuitem" type="button" disabled={!!busy} onClick={() => run(a)}
                  className="w-full flex items-center gap-3 px-4 py-2 text-left hover:bg-indigo-50 disabled:opacity-60 transition-colors">
                  <span className="p-1.5 rounded-lg bg-slate-100 text-slate-600 flex-shrink-0">{busy === a.key ? <Loader2 size={14} className="animate-spin" /> : <a.icon size={14} />}</span>
                  <span className="min-w-0"><span className="block text-sm font-medium text-slate-800">{a.label}</span><span className="block text-xs text-slate-400 truncate">{a.hint}</span></span>
                </button>
              ))}
            </div>
          ))}
          {error && <p role="alert" className="px-4 py-2 text-xs text-rose-600 border-t border-slate-100">{error}</p>}
        </div>
      )}
    </div>
  );
};

// ── page ─────────────────────────────────────────────────────────────────────
const SECTIONS = [
  { id: 'overview', label: 'Overview' }, { id: 'rooms', label: 'Rooms' }, { id: 'demand', label: 'Demand' },
  { id: 'people', label: 'People' }, { id: 'support', label: 'IT & Services' },
];

export const Reports: React.FC = () => {
  const { bookings, rooms, settings, currentUser, addNotification } = useApp();
  const [range, setRange] = useState<[string, string]>(() => PRESETS[2].range());
  const [from, to] = range;

  const setFrom = (v: string) => v && setRange(([, t]) => (v > t ? [v, v] : [v, t]));
  const setTo = (v: string) => v && setRange(([f]) => (v < f ? [v, v] : [f, v]));

  const report: ReportData = useMemo(() => buildReport(bookings, rooms, settings, from, to), [bookings, rooms, settings, from, to]);
  const datasets = useMemo(() => buildDatasets(report, rooms), [report, rooms]);
  const portal = settings.portalName || 'Roomly';
  const k = report.kpis, p = report.previous;

  const canOpen = (view: ViewId) => (VIEW_ROLES[view] as readonly string[]).includes(currentUser.role);
  // Links carry the report's date range (and optional status) so the target page opens already filtered
  const link = (view: ViewId, path: string, label: string, status?: string) => {
    if (!canOpen(view)) return {};
    const qs = new URLSearchParams({ from, to, ...(status ? { status } : {}) });
    return { href: `${path}?${qs}`, hrefLabel: label };
  };
  const rangeQs = new URLSearchParams({ from, to }).toString();
  const activePreset = PRESETS.find(pr => { const [a, b] = pr.range(); return a === from && b === to; })?.label;

  const done = (what: string) => addNotification?.('success', `${what} downloaded`);
  const csv = (id: DatasetId) => () => { exportCsv(datasets[id], report); done(`${DATASET_LABELS[id].title} (CSV)`); };

  const fullWorkbook: Dataset[] = (['summary', 'bookings', 'rooms', 'peak', 'organisation', 'people', 'it', 'services'] as DatasetId[]).map(id => datasets[id]);
  const csvIds: DatasetId[] = ['bookings', 'rooms', 'it', 'services', 'organisation', 'people', 'peak', 'summary'];
  const groups = [
    { title: 'PDF reports', items: [
      { key: 'pdf-summary', label: 'Summary report', hint: 'KPIs, utilisation, demand and support', icon: FileText, run: async () => { await exportPdfSummary(report, datasets, portal); done('Summary report'); } },
      { key: 'pdf-bookings', label: 'Booking records', hint: `${datasets.bookings.rows.length} bookings as a landscape table`, icon: FileText, run: async () => { await exportPdfTable(datasets.bookings, report, portal, BOOKING_PDF_COLUMNS); done('Booking records (PDF)'); } },
      { key: 'pdf-rooms', label: 'Room utilisation', hint: 'One row per room', icon: FileText, run: async () => { await exportPdfTable(datasets.rooms, report, portal); done('Room utilisation (PDF)'); } },
    ] },
    { title: 'Excel', items: [
      { key: 'xlsx-all', label: 'Full workbook (.xlsx)', hint: `${fullWorkbook.length} sheets, one per dataset`, icon: FileSpreadsheet, run: async () => { await exportXlsx(fullWorkbook, report); done('Workbook'); } },
      { key: 'xlsx-bookings', label: 'Booking records (.xlsx)', hint: 'Filterable, header frozen', icon: FileSpreadsheet, run: async () => { await exportXlsx([datasets.bookings], report, 'bookings'); done('Booking records (Excel)'); } },
    ] },
    { title: 'CSV datasets', items: csvIds.map(id => ({ key: `csv-${id}`, label: DATASET_LABELS[id].title, hint: DATASET_LABELS[id].hint, icon: FileSpreadsheet, run: () => { exportCsv(datasets[id], report); done(`${DATASET_LABELS[id].title} (CSV)`); } })) },
    { title: 'Data', items: [
      { key: 'json', label: 'Everything as JSON', hint: 'For scripts and other tools', icon: FileJson, run: () => { exportJson(datasets, report); done('JSON'); } },
    ] },
  ];

  const hasData = report.active.length > 0;
  const periodLabel = `${format(parseISO(from), 'd MMM yyyy')} – ${format(parseISO(to), 'd MMM yyyy')}`;
  const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const pctColor = (v: number) => (v >= 70 ? 'bg-emerald-500' : v >= 40 ? 'bg-amber-500' : 'bg-rose-400');
  const pctText = (v: number) => (v >= 70 ? 'text-emerald-600' : v >= 40 ? 'text-amber-600' : 'text-rose-500');
  const heat = (n: number) => { const i = n / report.heatmapMax; return n === 0 ? 'bg-slate-50 text-slate-300' : i < 0.25 ? 'bg-indigo-100 text-slate-700' : i < 0.5 ? 'bg-indigo-200 text-slate-800' : i < 0.75 ? 'bg-indigo-400 text-white' : 'bg-indigo-600 text-white'; };

  return (
    <div className="p-4 sm:p-6 xl:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-start gap-4">
        <div className="flex items-center gap-3">
          <div className="w-1 h-10 bg-indigo-500 rounded-full flex-shrink-0" />
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Reports & Analytics</h1>
            <p className="text-slate-500 text-sm">{periodLabel} · {report.days} day{report.days === 1 ? '' : 's'}, compared with the {report.days} before</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2 shadow-sm">
            <Calendar size={14} className="text-slate-400" aria-hidden="true" />
            <input aria-label="From date" type="date" value={from} onChange={e => setFrom(e.target.value)} className="text-sm text-slate-700 bg-transparent outline-none cursor-pointer" />
            <span className="text-slate-300">–</span>
            <input aria-label="To date" type="date" value={to} onChange={e => setTo(e.target.value)} className="text-sm text-slate-700 bg-transparent outline-none cursor-pointer" />
          </div>
          <ExportMenu groups={groups} />
        </div>
      </div>

      {/* Presets + section nav */}
      <div className="sticky top-0 z-20 -mx-4 sm:-mx-6 xl:-mx-8 px-4 sm:px-6 xl:px-8 py-2 bg-slate-50/90 backdrop-blur border-b border-slate-200/70 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div role="group" aria-label="Quick date range" className="flex flex-wrap gap-1.5">
          {PRESETS.map(pr => (
            <button key={pr.label} type="button" aria-pressed={activePreset === pr.label} onClick={() => setRange(pr.range())}
              className={`px-3 py-1 text-xs font-medium rounded-full border transition-colors ${activePreset === pr.label ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'}`}>
              {pr.label}
            </button>
          ))}
          <button type="button" aria-pressed={from === '2000-01-01'} onClick={() => setRange(['2000-01-01', ymd(today())])}
            className={`px-3 py-1 text-xs font-medium rounded-full border transition-colors ${from === '2000-01-01' ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'}`}>All time</button>
        </div>
        <nav aria-label="Report sections" className="flex gap-1">
          {SECTIONS.map(s => <button key={s.id} type="button" onClick={() => goTo(s.id)} className="px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 rounded-md">{s.label}</button>)}
        </nav>
      </div>

      {/* Overview */}
      <section id="overview" aria-label="Overview" className="space-y-4 scroll-mt-16">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <Kpi title="Total bookings" value={k.total} icon={Calendar} tone="bg-indigo-100 text-indigo-600"
            sub={`${k.active} occupy a room`} badge={<DeltaBadge now={k.total} before={p.total} />} {...link('all-bookings', '/all-bookings', 'Open all bookings')} />
          <Kpi title="Booked hours" value={`${k.bookedHours}h`} icon={Clock} tone="bg-purple-100 text-purple-600"
            sub={`across ${rooms.length} room${rooms.length === 1 ? '' : 's'}`} badge={<DeltaBadge now={k.bookedHours} before={p.bookedHours} />} href="#rooms" hrefLabel="See room utilisation" />
          <Kpi title="Cancellation rate" value={`${k.cancellationRate}%`} icon={AlertCircle} tone="bg-red-100 text-red-600"
            sub={`${k.cancelled} of ${k.total}`} badge={<DeltaBadge now={k.cancelled} before={p.cancelled} goodWhenDown />} {...link('all-bookings', '/all-bookings', 'Review cancelled bookings', 'CANCELLED')} />
          <Kpi title="IT requests" value={k.itRequests} icon={Monitor} tone="bg-amber-100 text-amber-600"
            sub={`${k.itPending} pending`} badge={<DeltaBadge now={k.itRequests} before={p.itRequests} />} {...link('it-tasks', '/it-tasks', k.itPending ? `Open IT queue (${k.itPending} pending)` : 'Open IT queue')} />
          <Kpi title="Service requests" value={k.serviceRequests} icon={Coffee} tone="bg-orange-100 text-orange-600"
            sub={`${k.serviceRequestsPending} pending`} badge={<DeltaBadge now={k.serviceRequests} before={p.serviceRequests} />} {...link('admin-services', '/admin-services', 'Open admin services')} />
          <Kpi title="Awaiting approval" value={k.awaitingApproval} icon={Inbox} tone="bg-teal-100 text-teal-600"
            sub={`avg. ${k.avgParticipants} participants`} {...link('room-requests', '/room-requests', 'Review room requests')} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <Insight label="Busiest day" icon={Flame} tone="bg-rose-100 text-rose-500" value={report.busiestDay?.day ?? '—'} sub={report.busiestDay ? `${report.busiestDay.count} bookings · ${report.busiestDay.hours}h` : 'No booking data yet'} />
          <Insight label="Peak hour" icon={TrendingUp} tone="bg-indigo-100 text-indigo-600" value={report.peakHour?.label ?? '—'} sub={report.peakHour ? `${report.peakHour.count} bookings in progress` : 'No booking data yet'} />
          <Insight label="Most used room" icon={Sparkles} tone="bg-emerald-100 text-emerald-600" value={report.busiestRoom?.name ?? '—'} sub={report.busiestRoom ? `${report.busiestRoom.pct}% utilisation · ${report.busiestRoom.hours}h` : 'No booking data yet'} />
          <Insight label="Least used room" icon={TrendingDown} tone="bg-slate-100 text-slate-500" value={report.quietestRoom?.name ?? '—'} sub={report.quietestRoom ? `${report.quietestRoom.pct}% utilisation · ${report.quietestRoom.hours}h` : 'No rooms yet'} />
        </div>
      </section>

      {!hasData && (
        <div className="flex flex-col items-center justify-center py-12 text-center bg-white rounded-xl border border-dashed border-slate-200">
          <div className="w-14 h-14 rounded-full bg-slate-100 flex items-center justify-center mb-3"><TrendingUp size={24} className="text-slate-400" /></div>
          <h3 className="text-base font-semibold text-slate-700">No bookings in this period</h3>
          <p className="text-sm text-slate-400 mt-1 mb-3">Try a wider range. Exports still work and will contain headers only.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setRange(PRESETS[5].range())} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100">Last 3 months</button>
            <button type="button" onClick={() => setRange(['2000-01-01', ymd(today())])} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200">All time</button>
          </div>
        </div>
      )}

      {hasData && (<>
        {/* Rooms */}
        <div id="rooms" className="grid grid-cols-1 xl:grid-cols-5 gap-6 scroll-mt-16">
          <Card className="xl:col-span-3" title="Room utilisation" sub={`Share of ${report.hoursPerDay}h × ${report.workingDays} working day${report.workingDays === 1 ? '' : 's'} that was booked`} csv={csv('rooms')}>
            <ul className="space-y-3">
              {report.rooms.map(r => (
                <li key={r.id}>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-sm font-medium text-slate-700 truncate">{r.name}<span className="text-xs text-slate-400 font-normal"> · {r.block}</span></span>
                    <span className="flex items-center gap-3 text-xs text-slate-500 flex-shrink-0">
                      <span>{r.bookings} bookings</span><span>{r.hours}h</span><span className={`font-bold w-9 text-right ${pctText(r.pct)}`}>{r.pct}%</span>
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden" role="img" aria-label={`${r.name} ${r.pct}% utilised`}><div className={`h-full rounded-full ${pctColor(r.pct)}`} style={{ width: `${r.pct}%` }} /></div>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="xl:col-span-2 overflow-x-auto" title="Room × weekday heatmap" sub="Bookings per room per weekday">
            <table className="w-full border-separate" style={{ borderSpacing: 3 }}>
              <thead><tr><th scope="col" className="text-left text-xs font-semibold text-slate-500 pb-1">Room</th>{report.weekdays.map(d => <th scope="col" key={d.day} className="text-xs font-semibold text-slate-500 text-center pb-1">{d.day}</th>)}</tr></thead>
              <tbody>
                {report.heatmap.map(({ room, counts }) => (
                  <tr key={room.id}>
                    <th scope="row" className="text-left text-xs font-medium text-slate-700 pr-2 py-0.5 max-w-[8rem] truncate" title={room.name}>{room.name}</th>
                    {counts.map((c, i) => <td key={i} className={`text-center text-xs font-semibold py-2 rounded-md ${heat(c)}`}>{c || ''}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>

        {/* Demand */}
        <div id="demand" className="grid grid-cols-1 lg:grid-cols-2 gap-6 scroll-mt-16">
          <Card title="Peak usage hours" sub="Meetings in progress by hour of day" csv={csv('peak')}>
            <div className="h-56"><ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.hours}><CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} tick={AXIS} /><YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={AXIS} />
                <Tooltip contentStyle={TOOLTIP} cursor={{ fill: 'rgba(99,102,241,.08)' }} /><Bar dataKey="count" name="Bookings" fill="#6366f1" radius={[4, 4, 0, 0]} /></BarChart>
            </ResponsiveContainer></div>
          </Card>
          <Card title="Bookings by weekday" sub="Across the whole selected period">
            <div className="h-56"><ResponsiveContainer width="100%" height="100%">
              <BarChart data={report.weekdays}><CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="day" axisLine={false} tickLine={false} tick={AXIS} /><YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={AXIS} />
                <Tooltip contentStyle={TOOLTIP} cursor={{ fill: 'rgba(20,184,166,.08)' }} /><Bar dataKey="count" name="Bookings" fill="#14b8a6" radius={[4, 4, 0, 0]} barSize={34} /></BarChart>
            </ResponsiveContainer></div>
          </Card>
          <Card title="Booking outcomes" sub="Every status in the period" link={canOpen('all-bookings') ? { href: `/all-bookings?${rangeQs}`, label: 'All bookings' } : undefined} csv={csv('bookings')}>
            {report.statuses.length ? <Donut data={report.statuses} /> : <Empty text="No bookings" />}
          </Card>
          <Card title="Meeting mode" sub="In person, virtual or hybrid">
            {report.modes.length ? <Donut data={report.modes} /> : <Empty text="No bookings" />}
          </Card>
        </div>

        {/* People */}
        <div id="people" className="grid grid-cols-1 lg:grid-cols-3 gap-6 scroll-mt-16">
          <Card title="Departments" sub="Top users of the rooms" csv={csv('organisation')}>{report.departments.length ? <RankList rows={report.departments} color="bg-violet-500" /> : <Empty text="No department data" />}</Card>
          <Card title="Companies" sub="Top users of the rooms" csv={csv('organisation')}>{report.companies.length ? <RankList rows={report.companies} color="bg-teal-500" /> : <Empty text="No company data" />}</Card>
          <Card title="Top bookers" sub="Most active people" csv={csv('people')}>{report.topBookers.length ? <RankList rows={report.topBookers} /> : <Empty text="No booking data" />}</Card>
        </div>
      </>)}

      {/* Support */}
      <div id="support" className="grid grid-cols-1 lg:grid-cols-2 gap-6 scroll-mt-16">
        <Card title="IT support demand" sub="Status of IT requests" csv={csv('it')} link={canOpen('it-tasks') ? { href: `/it-tasks?${rangeQs}`, label: 'IT queue' } : undefined}>
          {report.itStatus.length ? (<>
            <Donut data={report.itStatus} />
            {report.platforms.length > 0 && (
              <div className="mt-4 flex gap-2 flex-wrap items-center">
                <span className="text-xs font-semibold text-slate-400 uppercase">Platform</span>
                {report.platforms.map(x => <span key={x.name} className="text-xs bg-slate-100 text-slate-600 px-2 py-1 rounded">{x.name}: {x.count}</span>)}
              </div>
            )}
          </>) : <Empty text="No IT requests in this period" />}
        </Card>
        <Card title="Administration services" sub="Service requests by status and category" csv={csv('services')} link={canOpen('admin-services') ? { href: `/admin-services?${rangeQs}`, label: 'Service queue' } : undefined}>
          {report.serviceStatus.length ? (<>
            <Donut data={report.serviceStatus} />
            <div className="mt-4 flex gap-2 flex-wrap">
              {report.serviceCategories.map(d => <span key={d.name} className="text-xs bg-amber-50 text-amber-700 px-2 py-1 rounded-full border border-amber-100 font-medium">{d.name}: {d.count}</span>)}
            </div>
            {report.topItems.length > 0 && (
              <div className="mt-3">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">Top requested items</p>
                <div className="flex gap-1.5 flex-wrap">{report.topItems.map(i => <span key={i.name} className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-medium">{i.name} ({i.count})</span>)}</div>
              </div>
            )}
          </>) : <Empty text="No service requests in this period" />}
        </Card>
      </div>

      <p className="text-xs text-slate-400 flex items-center gap-1.5"><Users size={12} aria-hidden="true" />Trends compare with the {differenceInCalendarDays(parseISO(to), parseISO(from)) + 1} days before {format(parseISO(from), 'd MMM')}. Utilisation counts working days and office hours from portal settings.</p>
    </div>
  );
};
