'use client';
import React, { useState, useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { ManagedUser, UserRole } from '../../types';
import { Users, Plus, Pencil, Trash2, Search, X, UserCheck, UserX, Mail, Building2, Network, Award, ChevronLeft, ChevronRight, KeyRound, FileUp } from 'lucide-react';
import { ConfirmModal } from '../common/ConfirmModal';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Badge } from '../ui/Badge';
import { Card, CardBody } from '../ui/Card';
import { usersApi } from '../../services/api';
import { BulkUserImport } from './BulkUserImport';
import { roleLabel } from '../shared/roleLabels';

export const UserManagement: React.FC = () => {
  const { managedUsers, companies, departments, designations, addManagedUser, updateManagedUser, deleteManagedUser, reloadManagedUsers } = useApp();
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  
  const [showAddUser, setShowAddUser] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const emptyForm: Omit<ManagedUser, 'id'> = { name: '', domainId: '', email: '', role: UserRole.EMPLOYEE, companyId: '', departmentId: '', designationId: '', active: true };
  const [newUser, setNewUser] = useState<Omit<ManagedUser, 'id'>>(emptyForm);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editStatus, setEditStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [resetPasswordTarget, setResetPasswordTarget] = useState<ManagedUser | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);
  const [resetPasswordError, setResetPasswordError] = useState('');

  const filtered = useMemo(() => {
    return managedUsers.filter(u => {
      const matchSearch = !search || u.name.toLowerCase().includes(search.toLowerCase()) || u.domainId.toLowerCase().includes(search.toLowerCase()) || u.email.toLowerCase().includes(search.toLowerCase());
      const matchRole = roleFilter === 'ALL' || u.role === roleFilter;
      return matchSearch && matchRole;
    });
  }, [managedUsers, search, roleFilter]);

  // Reset to page 1 when filters change
  React.useEffect(() => { setPage(1); }, [search, roleFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * perPage, safePage * perPage);

  const newCompanyDepts = useMemo(() => departments.filter(d => newUser.companyId && d.companyIds.includes(newUser.companyId) && d.active), [departments, newUser.companyId]);
  const newCompanyDesigs = useMemo(() => designations.filter(d => newUser.companyId && d.companyIds.includes(newUser.companyId) && d.active), [designations, newUser.companyId]);

  const passwordTooShort = newPassword.length > 0 && newPassword.length < 8;
  const handleAddUser = async () => {
    if (!newUser.name || !newUser.domainId || !newUser.email || passwordTooShort) return;
    const { companyId, departmentId, designationId, ...rest } = newUser;
    const ok = await addManagedUser({
      ...rest,
      ...(companyId ? { companyId } : {}),
      ...(departmentId ? { departmentId } : {}),
      ...(designationId ? { designationId } : {}),
      ...(newPassword ? { password: newPassword } : {}),
    });
    if (!ok) return; // keep the form so nothing has to be retyped
    setNewUser(emptyForm);
    setNewPassword('');
    setShowAddUser(false);
  };

  const handleSaveEdit = async () => {
    if (!editingUser) return;
    if (!editingUser.name.trim() || !editingUser.domainId.trim() || !editingUser.email.trim()) {
      setEditStatus({ ok: false, msg: 'Name, user ID and email are required.' });
      return;
    }
    setSavingEdit(true);
    setEditStatus(null);
    const ok = await updateManagedUser(editingUser);
    setSavingEdit(false);
    if (ok) { setEditingUser(null); setEditStatus({ ok: true, msg: 'User saved.' }); }
    else setEditStatus({ ok: false, msg: 'Could not save the user. See the notification for details.' });
  };

  const getCompanyName = (id: string | undefined) => companies.find(c => c.id === id)?.name || '—';
  const getDeptName = (id: string | undefined) => departments.find(d => d.id === id)?.name || '—';
  const getDesigName = (id: string | undefined) => designations.find(d => d.id === id)?.name || '—';

  const handleResetPassword = async () => {
    if (!resetPasswordTarget || !resetPasswordValue || resetPasswordValue.length < 8) {
      setResetPasswordError('Password must be at least 8 characters');
      return;
    }
    setResetPasswordLoading(true);
    setResetPasswordError('');
    try {
      await usersApi.resetPassword(resetPasswordTarget.id, resetPasswordValue);
      setResetPasswordTarget(null);
      setResetPasswordValue('');
    } catch (err: any) {
      setResetPasswordError(err?.message || 'Failed to reset password');
    } finally {
      setResetPasswordLoading(false);
    }
  };

  const roleBadge = (role: UserRole) => {
    const styles: Record<string, string> = {
      [UserRole.ADMIN]: 'bg-red-100 text-red-700',
      [UserRole.IT]: 'bg-amber-100 text-amber-700',
      [UserRole.RECEPTION]: 'bg-teal-100 text-teal-700',
      [UserRole.ADMINISTRATION]: 'bg-purple-100 text-purple-700',
      [UserRole.EMPLOYEE]: 'bg-slate-100 text-slate-600',
      [UserRole.TEAM_LEAD]: 'bg-sky-100 text-sky-700',
    };
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${styles[role] || 'bg-slate-100 text-slate-600'}`}>
        {roleLabel(role)}
      </span>
    );
  };

  return (
    <div className="p-8 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-1 h-8 bg-indigo-500 rounded-full flex-shrink-0" />
            <h1 className="text-2xl font-bold text-slate-900">User Management</h1>
          </div>
          <p className="text-slate-500">{managedUsers.length} users total</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="secondary" onClick={() => setShowImport(v => !v)} icon={<FileUp size={16} />}>
            Import CSV
          </Button>
          <Button onClick={() => setShowAddUser(!showAddUser)} icon={<Plus size={16} />}>
            Add User
          </Button>
        </div>
      </div>
      {showImport && <BulkUserImport onClose={() => setShowImport(false)} onDone={reloadManagedUsers} />}
      {/* Add User Form */}
      {showAddUser && (
        <Card className="mb-6 border-indigo-200 bg-indigo-50">
          <CardBody>
            <h3 className="font-bold text-indigo-900 mb-4 flex items-center gap-2"><Users size={18} /> New User</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
              <Input label="Full Name *" value={newUser.name} onChange={e => setNewUser({ ...newUser, name: e.target.value })} placeholder="e.g. John Doe" />
              <Input label="User ID *" value={newUser.domainId} onChange={e => setNewUser({ ...newUser, domainId: e.target.value })} placeholder="e.g. jdoe (used to sign in)" />
              <Input label="Email *" type="email" value={newUser.email} onChange={e => setNewUser({ ...newUser, email: e.target.value })} placeholder="john@example.com" />
            </div>
            <div className="mb-4 max-w-md">
              <Input label="Initial password" type="password" autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="Leave empty to e-mail a set-password link" />
              <p className={`text-xs mt-1 ${passwordTooShort ? 'text-red-600' : 'text-slate-500'}`}>
                {passwordTooShort ? 'Minimum 8 characters.' : 'If left empty and SMTP is on, the user gets an e-mail to choose their own password. Otherwise set one here, or later with the key icon.'}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
              <Select label="Role" value={newUser.role} onChange={e => setNewUser({ ...newUser, role: e.target.value as UserRole })} options={Object.values(UserRole).map(r => ({ value: r, label: roleLabel(r) }))} />
              <Select label="Company" value={newUser.companyId} onChange={e => setNewUser({ ...newUser, companyId: e.target.value, departmentId: '', designationId: '' })} options={[{ value: '', label: '— Select —' }, ...companies.filter(c => c.active).map(c => ({ value: c.id, label: c.name }))]} />
              <Select label="Department" value={newUser.departmentId} onChange={e => setNewUser({ ...newUser, departmentId: e.target.value })} disabled={!newUser.companyId} options={[{ value: '', label: '— Select —' }, ...newCompanyDepts.map(d => ({ value: d.id, label: d.name }))]} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
              <Select label="Designation" value={newUser.designationId} onChange={e => setNewUser({ ...newUser, designationId: e.target.value })} disabled={!newUser.companyId} options={[{ value: '', label: '— Select —' }, ...newCompanyDesigs.map(d => ({ value: d.id, label: d.name }))]} />
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={newUser.active} onChange={e => setNewUser({ ...newUser, active: e.target.checked })} className="h-4 w-4 text-indigo-600 rounded border-indigo-300 focus:ring-indigo-500" />
                  <span className="text-sm font-semibold text-indigo-800">Active User</span>
                </label>
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleAddUser} disabled={!newUser.name || !newUser.domainId || !newUser.email || passwordTooShort}>Create User</Button>
              <Button variant="ghost" onClick={() => setShowAddUser(false)}>Cancel</Button>
            </div>
          </CardBody>
        </Card>
      )}

      {editStatus?.ok && <p role="status" className="mb-4 text-sm text-green-700">{editStatus.msg}</p>}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-4 mb-6">
        <div className="flex-1">
          <Input icon={<Search size={16} />} value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, user ID, or email…" />
        </div>
        <div className="w-full sm:w-48">
          <Select value={roleFilter} onChange={e => setRoleFilter(e.target.value)} options={[{ value: 'ALL', label: 'All Roles' }, ...Object.values(UserRole).map(r => ({ value: r, label: roleLabel(r) }))]} />
        </div>
      </div>

      {/* User List */}
      <div className="space-y-4">
        {paged.map(user => (
          <Card key={user.id}>
            <CardBody>
              {editingUser?.id === user.id ? (
                /* Editing mode */
                <div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                    <Input label="Full Name *" value={editingUser.name} onChange={e => setEditingUser({ ...editingUser, name: e.target.value })} />
                    <Input label="User ID *" value={editingUser.domainId} onChange={e => setEditingUser({ ...editingUser, domainId: e.target.value })} />
                    <Input label="Email *" type="email" value={editingUser.email} onChange={e => setEditingUser({ ...editingUser, email: e.target.value })} />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                    <Select label="Role" value={editingUser.role} onChange={e => setEditingUser({ ...editingUser, role: e.target.value as UserRole })} options={Object.values(UserRole).map(r => ({ value: r, label: roleLabel(r) }))} />
                    <div className="flex items-end gap-2">
                      <Button onClick={handleSaveEdit} disabled={savingEdit}>{savingEdit ? 'Saving…' : 'Save'}</Button>
                      <Button variant="ghost" onClick={() => { setEditingUser(null); setEditStatus(null); }} icon={<X size={14} />}>Cancel</Button>
                    </div>
                  </div>
                  {editStatus && !editStatus.ok && <p role="alert" className="text-sm text-red-600">{editStatus.msg}</p>}
                </div>
              ) : (
                /* Display mode */
                <div className="flex justify-between items-start">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2">
                      <h3 className="font-bold text-lg text-slate-900">{user.name}</h3>
                      <span className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-mono">{user.domainId}</span>
                      {roleBadge(user.role)}
                      <Badge variant={user.active ? 'success' : 'danger'}>
                        {user.active ? <span className="flex items-center gap-1"><UserCheck size={12} /> Active</span> : <span className="flex items-center gap-1"><UserX size={12} /> Inactive</span>}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
                      <div className="flex items-center gap-2 text-sm text-slate-600">
                        <Mail size={14} className="text-blue-500" />
                        <span>{user.email}</span>
                      </div>
                      {!user.isLocal && (
                        <>
                          <div className="flex items-center gap-2 text-sm text-slate-600">
                            <Building2 size={14} className="text-teal-500" />
                            <span>{getCompanyName(user.companyId)}</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm text-slate-600">
                            <Network size={14} className="text-purple-500" />
                            <span>{getDeptName(user.departmentId)}</span>
                          </div>
                          <div className="flex items-center gap-2 text-sm text-slate-600">
                            <Award size={14} className="text-amber-500" />
                            <span>{getDesigName(user.designationId)}</span>
                          </div>
                        </>
                      )}
                      <div className="flex items-center gap-2 text-sm text-slate-500 italic">
                        <KeyRound size={14} className={user.isLocal ? 'text-indigo-400' : 'text-amber-500'} />
                        <span>{user.isLocal ? 'Local Account' : 'No password yet'}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => { setEditingUser({ ...user }); setEditStatus(null); }} className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"><Pencil size={16} /></button>
                      <button onClick={() => { setResetPasswordTarget(user); setResetPasswordValue(''); setResetPasswordError(''); }} title={user.isLocal ? 'Reset password' : 'Set password'} aria-label={user.isLocal ? 'Reset password' : 'Set password'} className="p-2 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"><KeyRound size={16} /></button>
                    <button onClick={() => setDeleteTarget(user)} className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"><Trash2 size={16} /></button>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        ))}
        {filtered.length === 0 && (
          <div className="text-center py-12 bg-white rounded-xl border border-dashed border-slate-300">
            <Users size={32} className="mx-auto text-slate-300 mb-2" />
            <p className="text-slate-500">No users match your search.</p>
          </div>
        )}
      </div>

      {/* Pagination */}
      {filtered.length > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mt-6">
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <span>Show</span>
            <select
              value={perPage}
              onChange={e => { setPerPage(Number(e.target.value)); setPage(1); }}
              className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            >
              {[10, 20, 30, 40, 50].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <span>per page</span>
            <span className="text-slate-400 ml-2">({filtered.length} total)</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            {Array.from({ length: totalPages }, (_, i) => i + 1)
              .filter(p => p === 1 || p === totalPages || Math.abs(p - safePage) <= 1)
              .reduce<(number | 'ellipsis')[]>((acc, p, idx, arr) => {
                if (idx > 0 && p - (arr[idx - 1]) > 1) acc.push('ellipsis');
                acc.push(p);
                return acc;
              }, [])
              .map((item, idx) =>
                item === 'ellipsis' ? (
                  <span key={`e${idx}`} className="px-2 text-slate-400">…</span>
                ) : (
                  <button
                    key={item}
                    onClick={() => setPage(item)}
                    className={`min-w-[36px] h-9 rounded-lg text-sm font-medium transition-colors ${
                      item === safePage
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {item}
                  </button>
                )
              )}
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) deleteManagedUser(deleteTarget.id);
          setDeleteTarget(null);
        }}
        title="Delete User"
        message={`Are you sure you want to delete "${deleteTarget?.name}"? This action cannot be undone.`}
        confirmLabel="Delete User"
        confirmVariant="danger"
      />

      {/* Reset Password Modal */}
      {resetPasswordTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md mx-4 p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-amber-100 rounded-xl">
                <KeyRound size={20} className="text-amber-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">Reset Password</h3>
                <p className="text-sm text-slate-500">{resetPasswordTarget.name} ({resetPasswordTarget.domainId})</p>
              </div>
            </div>
            <div className="mb-4">
              <Input
                label="New Password"
                type="password"
                value={resetPasswordValue}
                onChange={e => { setResetPasswordValue(e.target.value); setResetPasswordError(''); }}
                placeholder="Minimum 8 characters"
              />
              {resetPasswordError && <p className="text-sm text-red-500 mt-1">{resetPasswordError}</p>}
            </div>
            <div className="flex gap-2 justify-end">
              <Button variant="ghost" onClick={() => setResetPasswordTarget(null)}>Cancel</Button>
              <Button onClick={handleResetPassword} disabled={resetPasswordLoading || resetPasswordValue.length < 8}>
                {resetPasswordLoading ? 'Resetting…' : 'Reset Password'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
