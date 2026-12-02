'use client';
import React from 'react';
import { Network, Clock } from 'lucide-react';

export const LdapSettingsPage: React.FC = () => {
  return (
    <div className="p-8 max-w-3xl mx-auto">
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-slate-900">LDAP / Active Directory sign-in</h2>
        <p className="text-sm text-slate-500 mt-1">Single sign-on with your corporate directory.</p>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-indigo-50 flex items-center justify-center">
            <Network size={20} className="text-indigo-600" />
          </div>
          <div>
            <h3 className="font-semibold text-slate-900">LDAP / Active Directory sign-in</h3>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 mt-1">
              <Clock size={11} /> Coming soon
            </span>
          </div>
        </div>
        <p className="text-sm text-slate-600 mb-5">
          Directory sign-in is not available yet. Today every user signs in with a local password
          managed under Users. LDAP / Active Directory support is planned for a future release.
        </p>
        <div className="space-y-3 opacity-60">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" disabled className="rounded" /> Enable LDAP sign-in
          </label>
          <input type="text" disabled placeholder="ldap://directory.example.com" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50 cursor-not-allowed" />
          <button type="button" disabled className="px-4 py-2 bg-slate-200 text-slate-500 rounded-lg text-sm font-medium cursor-not-allowed">Test connection</button>
        </div>
      </div>
    </div>
  );
};
