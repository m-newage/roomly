import prisma from './prisma.js';

// "VC Only" bookings — a user who only needs a video-conference link (no physical room).
// Booking.roomId is a required FK, so instead of making it nullable (a schema migration that
// would touch every room lookup) these bookings point at one reserved virtual room. It is
// exempt from conflict/blocked-slot checks, so any number of VC-only bookings can overlap.
// A room can be picked later by editing the booking — that's just a normal roomId change.
export const VIRTUAL_ROOM_ID = 'vc-only-virtual-room';

// Emails are routed by room block name (RoomBlockConfig.name). Create an active Room Block
// with this exact name and fill in its IT email list so IT is notified of VC-only requests;
// leave its reception email blank since there is no room to prepare.
export const VIRTUAL_ROOM_BLOCK = 'Virtual';

export const isVirtualRoomId = (id?: string | null): boolean => id === VIRTUAL_ROOM_ID;

// Called once at startup. Creates the virtual room if missing; never overwrites an existing row.
export async function ensureVirtualRoom(): Promise<void> {
  await prisma.room.upsert({
    where: { id: VIRTUAL_ROOM_ID },
    update: {},
    create: {
      id: VIRTUAL_ROOM_ID,
      name: 'VC Only (No Room)',
      type: 'CONFERENCE',
      block: VIRTUAL_ROOM_BLOCK,
      capacity: 999,
      facilities: [],
      imageUrl: '',
      notifyEmail: '',
      restricted: false,
      allowedUserIds: [],
    },
  });
}
