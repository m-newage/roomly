'use client';
import { Suspense } from 'react';
import { RoomRequests } from '../../components/bookings/RoomRequests';
export default function Page() { return <Suspense fallback={null}><RoomRequests /></Suspense>; }
