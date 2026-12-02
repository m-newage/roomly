'use client';
import { AdminServices } from '../../components/admin/AdminServices';
import { RequireRole } from '../../components/auth/RequireRole';
import { VIEW_ROLES } from '../../components/layout/navRoles';
export default function Page() { return <RequireRole roles={VIEW_ROLES['admin-services']}><AdminServices /></RequireRole>; }
