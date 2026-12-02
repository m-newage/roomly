'use client';
import React, { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Check, X, Clock, MapPin, Users, AlertTriangle, Inbox, FileText } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { BookingStatus, Booking, UserRole } from '../../types';
import { ConfirmModal } from '../common/ConfirmModal';
import { MeetingModeBadge, roomLabel } from '../shared/MeetingModeBadge';
import { useUrlFilters, RangeChip } from '../common/RangeFilter';

type Tab = 'pending' | 'rejected';

export const RoomRequests: React.FC = () => {
  const { bookings, rooms, managedUsers, currentUser, updateBookingStatus } = useApp();
  const urlFilters = useUrlFilters();
  const [tab, setTab] = useState<Tab>(() => (urlFilters.status === 'REJECTED' ? 'rejected' : 'pending'));
  const [approveTarget, setApproveTarget] = useState<Booking | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Booking | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const isApprover = [UserRole.TEAM_LEAD, UserRole.ADMINISTRATION, UserRole.ADMIN].includes(currentUser.role);

  const pending = useMemo(
    () => bookings.filter(b => b.status === BookingStatus.REQUESTED && urlFilters.inRange(b.startTime)).sort((a, b) => a.startTime.getTime() - b.startTime.getTime()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookings, urlFilters.from, urlFilters.to]
  );
  const rejected = useMemo(
    () => bookings.filter(b => b.status === BookingStatus.REJECTED && urlFilters.inRange(b.startTime)).sort((a, b) => b.startTime.getTime() - a.startTime.getTime()).slice(0, 30),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookings, urlFilters.from, urlFilters.to]
  );
  const list = tab === 'pending' ? pending : rejected;

  const run = async (id: string, status: BookingStatus, note?: string) => {
    setBusy(true);
    setError('');
    const err = await updateBookingStatus(id, status, note);
    setBusy(false);
    if (err) { setError(err); return false; }
    return true;
  };

  const doApprove = async () => {
    if (!approveTarget) return;
    const ok = await run(approveTarget.id, BookingStatus.CONFIRMED);
    if (ok) setApproveTarget(null);
    return ok;
  };
  const doReject = async () => {
    if (!rejectTarget || !reason.trim()) return;
    const ok = await run(rejectTarget.id, BookingStatus.REJECTED, reason.trim());
    if (ok) { setRejectTarget(null); setReason(''); }
    return ok;
  };

  if (!isApprover) {
    return <div className="p-8 text-sm text-slate-500">You do not have access to room requests.</div>;
  }

  const nameOf = (id: string) => managedUsers.find(u => u.id === id)?.name || 'Unknown user';

  return (
    <div className="p-6 lg:p-8 space-y-5 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Room Requests</h1>
        <p className="text-sm text-slate-500 mt-1">Employees&apos; room requests. A room is reserved only after approval.</p>
      </div>

      {urlFilters.active && <RangeChip from={urlFilters.from} to={urlFilters.to} onClear={urlFilters.clear} />}

      <div className="flex gap-1 bg-slate-100 p-0.5 rounded-xl w-fit">
        {([['pending', `Pending (${pending.length})`], ['rejected', 'Rejected']] as [Tab, string][]).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{label}</button>
        ))}
      </div>

      {error && (
        <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-sm">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
          <span className="flex-1">{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      {list.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl py-14 text-center">
          <Inbox size={30} className="text-slate-300 mx-auto mb-2" />
          <p className="text-sm text-slate-400">{tab === 'pending' ? 'No requests awaiting approval.' : 'No rejected requests.'}</p>
        </div>
      )}

      <div className="space-y-4">
        {list.map(b => {
          const room = b.roomId ? rooms.find(r => r.id === b.roomId) : undefined;
          return (
            <div key={b.id} className="bg-white rounded-lg shadow-sm border border-slate-200 p-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="min-w-0 space-y-1.5">
                  <h3 className="font-bold text-base text-slate-900">{b.title}</h3>
                  <p className="text-xs text-slate-500">Requested by <span className="font-semibold text-slate-700">{b.userName}</span>{b.company ? ` · ${b.company}` : ''}{b.department ? ` · ${b.department}` : ''}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    <span className="flex items-center gap-1 font-semibold text-indigo-600"><MapPin size={12} />{roomLabel(room, b.roomId)}</span>
                    <span className="flex items-center gap-1 text-slate-500"><Clock size={12} />{format(b.startTime, 'EEE, MMM d')} · {format(b.startTime, 'h:mm a')} – {format(b.endTime, 'h:mm a')}</span>
                    <span className="flex items-center gap-1 text-slate-500"><Users size={12} />{b.participants} participants</span>
                    <MeetingModeBadge mode={b.meetingMode} />
                    {b.meetingMode !== 'IN_PERSON' && b.itRequirements.platform && <span className="text-slate-500">{b.itRequirements.platform}</span>}
                  </div>
                  {(b.attendeeIds || []).length > 0 && (
                    <p className="text-xs text-slate-500"><span className="font-semibold text-slate-600">Members:</span> {b.attendeeIds.map(nameOf).join(', ')}</p>
                  )}
                  {b.agenda && (
                    <p className="text-xs text-slate-500 flex items-start gap-1"><FileText size={12} className="mt-0.5 flex-shrink-0" /><span className="whitespace-pre-wrap">{b.agenda}</span></p>
                  )}
                  {tab === 'rejected' && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-md px-2.5 py-1.5"><span className="font-semibold">Reason:</span> {b.statusNote || 'No reason given'}</p>
                  )}
                </div>
                {tab === 'pending' && b.userId === currentUser.id && (
                  <p className="text-xs text-slate-500 flex-shrink-0">Waiting for a team lead or administrator</p>
                )}
                {tab === 'pending' && b.userId !== currentUser.id && (
                  <div className="flex gap-2 flex-shrink-0">
                    <button onClick={() => { setError(''); setApproveTarget(b); }} disabled={busy}
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-white bg-green-600 hover:bg-green-700 rounded-lg disabled:opacity-50 transition-colors">
                      <Check size={15} /> Approve
                    </button>
                    <button onClick={() => { setError(''); setReason(''); setRejectTarget(b); }} disabled={busy}
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg disabled:opacity-50 transition-colors">
                      <X size={15} /> Reject
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <ConfirmModal
        isOpen={!!approveTarget}
        onClose={() => setApproveTarget(null)}
        onConfirm={doApprove}
        title="Approve room request"
        message={approveTarget ? `Approve "${approveTarget.title}"? The room will be reserved for ${format(approveTarget.startTime, 'MMM d, h:mm a')}.` : ''}
        confirmLabel="Approve"
        confirmVariant="primary"
      />
      <ConfirmModal
        isOpen={!!rejectTarget}
        onClose={() => setRejectTarget(null)}
        onConfirm={doReject}
        title="Reject room request"
        message={rejectTarget ? `Reject "${rejectTarget.title}"? The requester will see your reason.` : ''}
        confirmLabel="Reject"
        confirmDisabled={!reason.trim()}
      >
        <textarea
          value={reason}
          onChange={e => setReason(e.target.value)}
          rows={3}
          placeholder="Reason (required)"
          className="w-full mt-3 px-3 py-2 border border-slate-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
        />
      </ConfirmModal>
    </div>
  );
};
