import { Room, RoomType, User, UserRole, Booking, BookingStatus, BlockedSlot } from './types';
import { addHours } from 'date-fns';

export const FACILITIES = [
  'Projector', 'Whiteboard', 'Video Conf', 'TV Screen', 'Speakerphone', 'HDMI', 'Mic System'
];

export const MOCK_USERS: User[] = [
  { id: 'u1', name: 'Sarah Jenkins', role: UserRole.EMPLOYEE, email: 'sarah.j@company.com', domainId: 'sarah.jenkins' },
  { id: 'u2', name: 'Reception Desk', role: UserRole.RECEPTION, email: 'reception@company.com', domainId: 'reception' },
  { id: 'u3', name: 'IT Support Team', role: UserRole.IT, email: 'it.support@company.com', domainId: 'it.support' },
  { id: 'u5', name: 'Administration Team', role: UserRole.ADMINISTRATION, email: 'administration@company.com', domainId: 'administration' },
  { id: 'u4', name: 'System Admin', role: UserRole.ADMIN, email: 'admin@company.com', domainId: 'admin' }
];
