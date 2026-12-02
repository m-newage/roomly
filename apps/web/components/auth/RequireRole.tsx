'use client';
import React from 'react';
import { useApp } from '../../context/AppContext';
import { UserRole } from '../../types';

interface RequireRoleProps {
  roles: readonly UserRole[];
  children: React.ReactNode;
}

export const RequireRole: React.FC<RequireRoleProps> = ({ roles, children }) => {
  const { currentUser } = useApp();
  if (!roles.includes(currentUser.role)) {
    return <div role="alert" className="p-8 text-center text-slate-500">You do not have access to this page.</div>;
  }
  return <>{children}</>;
};
