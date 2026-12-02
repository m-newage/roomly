'use client';
import { Suspense } from 'react';
import { AllBookings } from '../../components/bookings/AllBookings';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['all-bookings']}><Suspense fallback={null}><AllBookings /></Suspense></RequireRole>; }
