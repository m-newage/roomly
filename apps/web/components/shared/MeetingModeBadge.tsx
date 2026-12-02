import React from 'react';
import { Users, Video, Globe } from 'lucide-react';
import { MeetingMode } from '../../types';

export const MEETING_MODE_LABELS: Record<MeetingMode, string> = {
  IN_PERSON: 'In person',
  VIRTUAL: 'Virtual',
  HYBRID: 'Hybrid',
};

const STYLES: Record<MeetingMode, string> = {
  IN_PERSON: 'bg-slate-100 text-slate-600 border-slate-200',
  VIRTUAL: 'bg-violet-50 text-violet-700 border-violet-200',
  HYBRID: 'bg-sky-50 text-sky-700 border-sky-200',
};

export const MeetingModeBadge: React.FC<{ mode: MeetingMode; size?: number; className?: string }> = ({ mode, size = 11, className = '' }) => {
  const Icon = mode === 'VIRTUAL' ? Video : mode === 'HYBRID' ? Globe : Users;
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-semibold ${STYLES[mode]} ${className}`}>
      <Icon size={size} /> {MEETING_MODE_LABELS[mode]}
    </span>
  );
};

/** Room name or the placeholder for virtual meetings without a room. */
export const roomLabel = (room: { name: string } | undefined | null, roomId: string | null): string =>
  roomId === null ? 'Virtual – no room' : (room?.name ?? 'Unknown room');
