'use client';
import { Suspense } from 'react';
import { ITQueue } from '../../components/it/ITQueue';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['it-tasks']}><Suspense fallback={null}><ITQueue /></Suspense></RequireRole>; }
