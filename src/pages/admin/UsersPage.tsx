import React, { useCallback, useEffect, useState } from 'react';
import { Grid3x3, KeyRound, Plus, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../../components/ConfirmModal';
import { ProgressBar } from '../../components/MiniChart';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../lib/api';
import { AVATAR_COLORS } from '../../lib/avatar';
import { formatBytes, formatDateTime } from '../../lib/format';
import type { User } from '../../types/vyntra';

const GB = 1024 * 1024 * 1024;

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const { notify } = useToast();
  const [users, setUsers] = useState<User[]>([]);
  const [maxAccounts, setMaxAccounts] = useState(5);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    username: '',
    displayName: '',
    email: '',
    password: '',
    pin: '',
    avatarColor: AVATAR_COLORS[0] as string,
    role: 'user',
    quotaGb: '100',
  });

  const [quotaEdit, setQuotaEdit] = useState<{ user: User; quotaGb: string } | null>(null);
  const [pwReset, setPwReset] = useState<{ user: User; newPassword: string } | null>(null);
  const [pinReset, setPinReset] = useState<{ user: User; newPin: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ users: User[]; maxAccounts: number }>('/api/users');
      setUsers(res.users);
      setMaxAccounts(res.maxAccounts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: form.username.trim(),
          displayName: form.displayName.trim() || form.username.trim(),
          email: form.email.trim(),
          password: form.password,
          pin: form.pin.trim() || undefined,
          avatarColor: form.avatarColor,
          role: form.role,
          quotaBytes: Math.round(Number(form.quotaGb) * GB),
        }),
      });
      setCreateOpen(false);
      setForm({
        username: '',
        displayName: '',
        email: '',
        password: '',
        pin: '',
        avatarColor: AVATAR_COLORS[0],
        role: 'user',
        quotaGb: '100',
      });
      notify('Account created.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Account creation failed.', 'error');
    }
  };

  const toggleActive = async (u: User) => {
    try {
      await apiFetch(`/api/users/${encodeURIComponent(u.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: u.is_active !== 1 }),
      });
      notify(u.is_active === 1 ? `Disabled ${u.username}.` : `Enabled ${u.username}.`, 'info');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action blocked.', 'error');
    }
  };

  const saveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quotaEdit) return;
    try {
      await apiFetch(`/api/users/${encodeURIComponent(quotaEdit.user.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ quotaBytes: Math.round(Number(quotaEdit.quotaGb) * GB) }),
      });
      setQuotaEdit(null);
      notify('Storage quota updated.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Quota update failed.', 'error');
    }
  };

  const submitResetPw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwReset) return;
    try {
      await apiFetch(`/api/users/${encodeURIComponent(pwReset.user.id)}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: pwReset.newPassword }),
      });
      setPwReset(null);
      notify('Password reset. All sessions for that user were signed out.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Password reset failed.', 'error');
    }
  };

  const submitResetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinReset) return;
    if (!/^\d{4,8}$/.test(pinReset.newPin)) {
      notify('PIN must be 4 to 8 numeric digits.', 'error');
      return;
    }
    try {
      const res = await apiFetch<{ sessionsRevoked?: boolean }>(
        `/api/users/${encodeURIComponent(pinReset.user.id)}/reset-pin`,
        {
          method: 'POST',
          body: JSON.stringify({ newPin: pinReset.newPin }),
        }
      );
      setPinReset(null);
      notify(
        res.sessionsRevoked
          ? 'Login PIN updated. All sessions for that user were signed out.'
          : 'Your login PIN has been updated.',
        'success'
      );
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN reset failed.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/users/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      notify(`Deleted account "${deleteTarget.username}".`, 'info');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  if (loading) return <div className="skeleton h-64 rounded-xl" />;

  const atLimit = users.length >= maxAccounts;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-slate-300 tabular-nums">
            {users.length} of {maxAccounts} accounts used
          </p>
          <p className="text-xs text-slate-500">Strict server-side limit enforced. No public registration.</p>
        </div>
        <button
          type="button"
          disabled={atLimit}
          onClick={() => setCreateOpen(true)}
          className="flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0EA5E9] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          {atLimit ? 'Account limit reached' : 'Create account'}
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#11161F]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/[0.07] text-xs text-slate-400">
              <th className="px-4 py-3 font-medium">Account</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="hidden px-4 py-3 font-medium md:table-cell">PIN</th>
              <th className="px-4 py-3 font-medium">Storage quota</th>
              <th className="hidden px-4 py-3 font-medium lg:table-cell">Last login</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3">
                  <p className="font-medium text-slate-100">{u.display_name}</p>
                  <p className="font-mono text-xs text-slate-500">{u.username}</p>
                </td>
                <td className="px-4 py-3 text-xs text-slate-300 capitalize">{u.role}</td>
                <td className="px-4 py-3 text-xs text-slate-300">{u.is_active === 1 ? 'Active' : 'Disabled'}</td>
                <td className="hidden px-4 py-3 text-xs text-slate-300 md:table-cell">{u.has_pin ? 'Set' : 'Not set'}</td>
                <td className="min-w-[180px] px-4 py-3">
                  {u.quota && (
                    <button
                      type="button"
                      onClick={() =>
                        setQuotaEdit({
                          user: u,
                          quotaGb: String(Math.max(1, Math.round(u.quota!.quotaBytes / GB))),
                        })
                      }
                      className="w-full text-left"
                    >
                      <div className="flex justify-between text-[11px] text-slate-300 tabular-nums">
                        <span>{formatBytes(u.quota.countedUsedBytes)}</span>
                        <span className="text-[#38BDF8] hover:underline">{formatBytes(u.quota.quotaBytes)}</span>
                      </div>
                      <div className="mt-1">
                        <ProgressBar
                          pct={u.quota.usedPct}
                          tone={u.quota.isExceeded ? 'danger' : u.quota.isWarning ? 'warning' : 'accent'}
                        />
                      </div>
                    </button>
                  )}
                </td>
                <td className="hidden px-4 py-3 text-xs text-slate-400 lg:table-cell tabular-nums">
                  {formatDateTime(u.last_login_at)}
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => void toggleActive(u)}
                      className="text-slate-300 hover:text-white"
                    >
                      {u.is_active === 1 ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPinReset({ user: u, newPin: '' })}
                      className="p-1 text-slate-400 hover:text-white"
                      title={u.has_pin ? 'Reset PIN' : 'Set PIN'}
                      aria-label={u.has_pin ? `Reset PIN for ${u.username}` : `Set PIN for ${u.username}`}
                    >
                      <Grid3x3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPwReset({ user: u, newPassword: '' })}
                      className="p-1 text-slate-400 hover:text-white"
                      title="Reset password"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                    </button>
                    {u.id !== currentUser?.id && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(u)}
                        className="p-1 text-slate-400 hover:text-red-400"
                        title="Delete account"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Create account modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void handleCreate(e)} className="w-full max-w-md space-y-3 rounded-xl border border-white/10 bg-[#11161F] p-6">
            <h3 className="text-base font-semibold text-slate-100">Create new account</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400">Username</label>
                <input
                  type="text"
                  required
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400">Display name</label>
                <input
                  type="text"
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-slate-400">Email (optional)</label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Temporary password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Login PIN (4–8 digits, optional)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={form.pin}
                onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                placeholder="••••"
                className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-100 tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Avatar color</label>
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Avatar color">
                {AVATAR_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    role="radio"
                    aria-checked={form.avatarColor === color}
                    onClick={() => setForm({ ...form, avatarColor: color })}
                    className={`h-6 w-6 rounded-full ${
                      form.avatarColor === color ? 'ring-2 ring-white ring-offset-2 ring-offset-[#11161F]' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: color }}
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400">Role</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
                >
                  <option value="user">Standard User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400">Storage quota (GB)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={form.quotaGb}
                  onChange={(e) => setForm({ ...form, quotaGb: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quota edit modal */}
      {quotaEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void saveQuota(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Update quota for {quotaEdit.user.username}</h3>
            <div>
              <label className="block text-xs text-slate-400">Quota (GB)</label>
              <input
                type="number"
                min={1}
                step="1"
                required
                value={quotaEdit.quotaGb}
                onChange={(e) => setQuotaEdit({ ...quotaEdit, quotaGb: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setQuotaEdit(null)} className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Save quota
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset password modal */}
      {pwReset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void submitResetPw(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Reset password for {pwReset.user.username}</h3>
            <div>
              <label className="block text-xs text-slate-400">New password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={pwReset.newPassword}
                onChange={(e) => setPwReset({ ...pwReset, newPassword: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPwReset(null)} className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Reset password
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset PIN modal */}
      {pinReset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void submitResetPin(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">
              {pinReset.user.has_pin ? 'Reset' : 'Set'} PIN for {pinReset.user.display_name}
            </h3>
            <div>
              <label className="block text-xs text-slate-400">New PIN (4–8 digits)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                required
                value={pinReset.newPin}
                onChange={(e) => setPinReset({ ...pinReset, newPin: e.target.value.replace(/\D/g, '').slice(0, 8) })}
                placeholder="••••"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-100 tabular-nums"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPinReset(null)} className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Save PIN
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete user account?"
        description={
          deleteTarget
            ? `Delete "${deleteTarget.username}" and permanently remove all files owned by this account?`
            : ''
        }
        confirmLabel="Delete account"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
