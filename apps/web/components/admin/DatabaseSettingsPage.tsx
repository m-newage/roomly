'use client';
import React from 'react';
import { useApp } from '../../context/AppContext';
import { Database, Server, Info } from 'lucide-react';

export const DatabaseSettingsPage: React.FC = () => {
  const { databaseSettings } = useApp();

  const rows: { label: string; value: React.ReactNode }[] = [
    { label: 'Host', value: databaseSettings?.host },
    { label: 'Port', value: databaseSettings?.port },
    { label: 'Database', value: databaseSettings?.database },
    { label: 'User', value: databaseSettings?.user },
    { label: 'Server version', value: databaseSettings?.serverVersion },
    { label: 'Schema revision', value: databaseSettings?.schemaRevision ?? 'Not initialised' },
  ];

  return (
    <div className="p-8 max-w-4xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-slate-900">Database</h1>
        <p className="text-slate-500">Read-only connection status</p>
      </div>

      <section className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200">
          <h2 className="font-bold text-slate-900 flex items-center gap-2"><Server size={18} className="text-teal-600" /> PostgreSQL</h2>
        </div>
        <dl className="p-6 grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
          {rows.map(r => (
            <div key={r.label}>
              <dt className="text-xs font-semibold text-slate-400 uppercase tracking-wider">{r.label}</dt>
              <dd className="text-sm text-slate-900 mt-1 font-mono break-all">{r.value !== undefined && r.value !== '' ? r.value : '-'}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-6 flex items-start gap-3 bg-indigo-50 border border-indigo-100 rounded-xl p-4 text-sm text-indigo-800">
        <Info size={16} className="mt-0.5 flex-shrink-0" />
        <p className="flex items-center gap-2"><Database size={14} className="flex-shrink-0" /> Connection settings are managed through environment variables.</p>
      </div>
    </div>
  );
};
