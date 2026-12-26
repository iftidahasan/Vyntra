import React, { useCallback, useEffect, useState } from 'react';
import { ProgressBar } from '../components/MiniChart';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import { AVATAR_COLORS, getAvatarColor, getInitials } from '../lib/avatar';

interface SessionRow {
  id: string;
  ip_address: string;
  user_agent: string;
  expires_at: string;
  created_at: string;
  current: boolean;
}

export function SettingsPage() {
  const { user, quota, refreshMe } = useAuth();
  const { notify } = useToast();

  const [displayName, setDisplayName] = useState(user?.display_name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [avatarColor, setAvatarColor] = useState(user?.avatar_color || '');
  const [currentPin, setCurrentPin] = useState('');
  const [pinPassword, setPinPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);

  const loadSessions = useCallback(async () => {
    try {
      const res = await apiFetch<{ sessions: SessionRow[] }>('/api/auth/sessions');
      setSessions(res.sessions);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, email, avatarColor }),
      });
      await refreshMe();
      notify('Profile updated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Profile update failed.', 'error');
    }
  };

  const hasPin = Boolean(user?.has_pin);

  const changePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(newPin)) {
      notify('PIN must be 4 to 8 digits.', 'error');
      return;
    }
    if (newPin !== confirmPin) {
      notify('New PIN entries do not match.', 'error');
      return;
    }
    try {
      await apiFetch('/api/auth/pin', {
        method: 'POST',
        body: JSON.stringify(
          hasPin
            ? { currentPin, newPin }
            : { currentPassword: pinPassword, newPin }
        ),
      });
      setCurrentPin('');
      setPinPassword('');
      setNewPin('');
      setConfirmPin('');
      await refreshMe();
      notify(hasPin ? 'Login PIN updated. Other sessions were signed out.' : 'Login PIN created.', 'success');
      void loadSessions();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN update failed.', 'error');
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      notify('New passwords do not match.', 'error');
      return;
    }
    try {
      await apiFetch('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      notify('Password changed. Other sessions were signed out.', 'success');
      void loadSessions();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Password change failed.', 'error');
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Profile */}
      <form onSubmit={(e) => void saveProfile(e)} className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Profile</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-400">Username</label>
            <input
              type="text"
              disabled
              value={user?.username || ''}
              className="mt-1.5 w-full rounded-lg border border-white/[0.06] bg-[#0A0D12]/60 px-3 py-2 text-sm text-slate-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400">Role</label>
            <input
              type="text"
              disabled
              value={user?.role === 'admin' ? 'Administrator' : 'Standard User'}
              className="mt-1.5 w-full rounded-lg border border-white/[0.06] bg-[#0A0D12]/60 px-3 py-2 text-sm text-slate-400"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400">Display name</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
        </div>
        <div className="flex items-center gap-4">
          <span
            className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-display text-base font-semibold text-white"
            style={{ backgroundColor: getAvatarColor(user?.id || '', avatarColor) }}
            aria-hidden="true"
          >
            {getInitials(displayName || user?.display_name || '?')}
          </span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Avatar color">
            {AVATAR_COLORS.map((color) => {
              const active = getAvatarColor(user?.id || '', avatarColor) === color;
              return (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={`Choose avatar color ${color}`}
                  onClick={() => setAvatarColor(color)}
                  className={`h-6 w-6 rounded-full transition-transform ${
                    active ? 'ring-2 ring-white ring-offset-2 ring-offset-[#11161F]' : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: color }}
                />
              );
            })}
          </div>
        </div>
        <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-2 text-xs font-medium text-white hover:bg-[#0EA5E9]">
          Save profile
        </button>
      </form>

      {/* Quota Summary */}
      {quota && (
        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6">
          <h2 className="text-base font-semibold text-slate-100">Storage quota</h2>
          <div className="mt-3">
            <ProgressBar
              pct={quota.usedPct}
              tone={quota.isExceeded ? 'danger' : quota.isWarning ? 'warning' : 'accent'}
              height="h-2"
            />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-slate-400">Total quota</dt>
              <dd className="mt-1 font-mono text-sm text-slate-100 tabular-nums">{formatBytes(quota.quotaBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Active files</dt>
              <dd className="mt-1 font-mono text-sm text-slate-100 tabular-nums">{formatBytes(quota.usedActiveBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Trash</dt>
              <dd className="mt-1 font-mono text-sm text-slate-100 tabular-nums">{formatBytes(quota.usedTrashBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Remaining</dt>
              <dd className="mt-1 font-mono text-sm text-slate-100 tabular-nums">{formatBytes(quota.remainingBytes)}</dd>
            </div>
          </dl>
        </section>
      )}

      {/* Login PIN */}
      <form onSubmit={(e) => void changePin(e)} className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">{hasPin ? 'Change login PIN' : 'Set login PIN'}</h2>
          <p className="mt-1 text-xs text-slate-400">Used when signing in from your profile avatar (4–8 digits).</p>
        </div>
        <div className="space-y-3">
          {hasPin ? (
            <div>
              <label className="block text-xs font-medium text-slate-400">Current PIN</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                required
                value={currentPin}
                onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-100 tabular-nums focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-400">Current password</label>
              <input
                type="password"
                required
                value={pinPassword}
                onChange={(e) => setPinPassword(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">New PIN (4–8 digits)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                required
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-100 tabular-nums focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">Confirm new PIN</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                required
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm tracking-[0.25em] text-slate-100 tabular-nums focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          </div>
        </div>
        <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-2 text-xs font-medium text-white hover:bg-[#0EA5E9]">
          {hasPin ? 'Update PIN' : 'Save PIN'}
        </button>
      </form>

      {/* Password Change */}
      <form onSubmit={(e) => void changePassword(e)} className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Change password</h2>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-400">Current password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">New password</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">Confirm new password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          </div>
        </div>
        <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-2 text-xs font-medium text-white hover:bg-[#0EA5E9]">
          Update password
        </button>
      </form>

      {/* Active Sessions */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6">
        <h2 className="text-base font-semibold text-slate-100">Active sessions</h2>
        <div className="mt-3 divide-y divide-white/[0.06]">
          {sessions.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
              <div className="min-w-0">
                <p className="font-mono text-slate-200">
                  {s.ip_address || 'Local'} {s.current ? '· Current session' : ''}
                </p>
                <p className="truncate text-slate-500">
                  Signed in {formatDateTime(s.created_at)} · Expires {formatDateTime(s.expires_at)}
                </p>
              </div>
              {!s.current && (
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch(`/api/auth/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
                    void loadSessions();
                  }}
                  className="text-red-400 hover:text-red-300"
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
