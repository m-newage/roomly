'use client';
import { AllBookings } from '../../components/bookings/AllBookings';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['all-bookings']}><AllBookings /></RequireRole>; }
