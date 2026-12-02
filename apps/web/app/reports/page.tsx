'use client';
import { Reports } from '../../components/reports/Reports';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['reports']}><Reports /></RequireRole>; }
