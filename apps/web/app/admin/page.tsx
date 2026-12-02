'use client';
import { AdminWorkspace } from '../../components/admin/AdminWorkspace';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['admin']}><AdminWorkspace /></RequireRole>; }
