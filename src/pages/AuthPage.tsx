import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, RotateCw, ShieldCheck } from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { AVATAR_COLORS, getAvatarColor, getInitials } from '../lib/avatar';
import type { ProfileSummary } from '../types/vyntra';

const PIN_MIN = 4;
const PIN_MAX = 8;

export function AuthPage() {
  const { needsSetup, maxAccounts, loginWithPin, setupProfilePin, setupAdmin } = useAuth();

  if (needsSetup) {
    return <FirstRunSetup maxAccounts={maxAccounts} setupAdmin={setupAdmin} />;
  }

  return (
    <AvatarPinEntry
      loginWithPin={loginWithPin}
      setupProfilePin={setupProfilePin}
    />
  );
}

function AvatarBadge({
  id,
  displayName,
  avatarColor,
  size = 'lg',
}: {
  id: string;
  displayName: string;
  avatarColor?: string;
  size?: 'md' | 'lg';
}) {
  const bg = getAvatarColor(id, avatarColor);
  const dim = size === 'lg' ? 'h-20 w-20 text-2xl' : 'h-16 w-16 text-xl';
  return (
    <span
      className={`inline-flex ${dim} shrink-0 items-center justify-center rounded-full font-display font-semibold tracking-tight text-white select-none`}
      style={{ backgroundColor: bg }}
      aria-hidden="true"
    >
      {getInitials(displayName)}
    </span>
  );
}

function AvatarPinEntry({
  loginWithPin,
  setupProfilePin,
}: {
  loginWithPin: (profileId: string, pin: string) => Promise<void>;
  setupProfilePin: (profileId: string, password: string, pin: string) => Promise<void>;
}) {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loadingProfiles, setLoadingProfiles] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState<ProfileSummary | null>(null);

  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // One-time migration state for pre-existing legacy accounts with hasPin === false
  const [legacyPassword, setLegacyPassword] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showLegacyPw, setShowLegacyPw] = useState(false);

  const pinInputRef = useRef<HTMLInputElement | null>(null);

  const fetchProfiles = useCallback(async () => {
    setLoadingProfiles(true);
    setLoadError('');
    try {
      const res = await apiFetch<{ profiles: ProfileSummary[] }>('/api/auth/profiles');
      setProfiles(res.profiles || []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load profiles.');
    } finally {
      setLoadingProfiles(false);
    }
  }, []);

  useEffect(() => {
    void fetchProfiles();
  }, [fetchProfiles]);

  useEffect(() => {
    if (selected?.hasPin) {
      pinInputRef.current?.focus();
    }
  }, [selected]);

  const handleSelectProfile = (profile: ProfileSummary) => {
    setSelected(profile);
    setPin('');
    setConfirmPin('');
    setLegacyPassword('');
    setShowPin(false);
    setShowLegacyPw(false);
    setError('');
  };

  const handleBack = useCallback(() => {
    if (busy) return;
    setSelected(null);
    setPin('');
    setConfirmPin('');
    setLegacyPassword('');
    setShowPin(false);
    setShowLegacyPw(false);
    setError('');
  }, [busy]);

  const submitPin = useCallback(
    async (candidatePin: string) => {
      if (!selected || busy) return;
      if (candidatePin.length < PIN_MIN || candidatePin.length > PIN_MAX || !/^\d+$/.test(candidatePin)) {
        setError(`Enter a ${PIN_MIN} to ${PIN_MAX} digit PIN.`);
        return;
      }
      setBusy(true);
      setError('');
      try {
        await loginWithPin(selected.id, candidatePin);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Incorrect PIN.');
        setPin('');
        pinInputRef.current?.focus();
      } finally {
        setBusy(false);
      }
    },
    [busy, loginWithPin, selected]
  );

  const handlePinFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitPin(pin);
  };

  const handleLegacyPinSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || busy) return;
    setError('');
    if (!/^\d{4,8}$/.test(pin)) {
      setError(`PIN must be ${PIN_MIN} to ${PIN_MAX} digits.`);
      return;
    }
    if (pin !== confirmPin) {
      setError('PIN entries do not match.');
      return;
    }
    setBusy(true);
    try {
      await setupProfilePin(selected.id, legacyPassword, pin);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set up PIN.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBack, selected]);

  // Step 1: Avatar profile chooser
  if (!selected) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#0A0D12] px-4 py-12">
        <div className="w-full max-w-2xl">
          <div className="flex flex-col items-center text-center">
            <BrandMark size={40} />
            <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight text-slate-100">Vyntra</h1>
            <p className="mt-1.5 text-sm text-slate-400">Select your profile</p>
          </div>

          <div className="mt-10">
            {loadingProfiles ? (
              <div className="flex flex-wrap items-center justify-center gap-8" aria-label="Loading profiles">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex flex-col items-center gap-3">
                    <div className="skeleton h-20 w-20 rounded-full" />
                    <div className="skeleton h-4 w-20 rounded" />
                  </div>
                ))}
              </div>
            ) : loadError ? (
              <div className="mx-auto max-w-sm rounded-xl border border-red-500/30 bg-red-500/10 p-5 text-center">
                <p className="text-sm text-red-200">{loadError}</p>
                <button
                  type="button"
                  onClick={() => void fetchProfiles()}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#11161F] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-white/20 hover:text-white"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  Try again
                </button>
              </div>
            ) : profiles.length === 0 ? (
              <div className="mx-auto max-w-sm rounded-xl border border-white/[0.08] bg-[#11161F] p-6 text-center">
                <p className="text-sm text-slate-300">No active profiles are available.</p>
                <p className="mt-1 text-xs text-slate-500">Ask your administrator to enable or create an account.</p>
              </div>
            ) : (
              <div className="flex flex-wrap items-start justify-center gap-x-8 gap-y-7">
                {profiles.map((profile) => (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => handleSelectProfile(profile)}
                    className="group flex w-28 flex-col items-center rounded-2xl px-2 py-3 text-center transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]"
                  >
                    <span className="rounded-full ring-2 ring-transparent transition-all duration-150 group-hover:ring-[#38BDF8]/80 group-focus-visible:ring-[#38BDF8]">
                      <AvatarBadge
                        id={profile.id}
                        displayName={profile.displayName}
                        avatarColor={profile.avatarColor}
                        size="lg"
                      />
                    </span>
                    <span className="mt-3 w-full truncate text-sm font-medium text-slate-200 transition-colors group-hover:text-white">
                      {profile.displayName}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Step 2A: Legacy pre-existing account with no PIN yet — one-time PIN creation
  if (!selected.hasPin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0A0D12] px-4 py-12">
        <div className="w-full max-w-sm rounded-2xl border border-white/[0.08] bg-[#11161F] p-7">
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-slate-100 focus:outline-none focus-visible:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Switch profile
          </button>

          <div className="mt-5 flex flex-col items-center text-center">
            <AvatarBadge
              id={selected.id}
              displayName={selected.displayName}
              avatarColor={selected.avatarColor}
              size="md"
            />
            <h2 className="mt-3 font-display text-xl font-semibold text-slate-100">{selected.displayName}</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              This profile needs a login PIN. Confirm your existing account password once to create your 4–8 digit PIN.
            </p>
          </div>

          <form onSubmit={(e) => void handleLegacyPinSetup(e)} className="mt-6 space-y-4">
            <div>
              <label htmlFor="legacy-password" className="block text-xs font-medium text-slate-300">
                Existing account password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="legacy-password"
                  type={showLegacyPw ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={legacyPassword}
                  onChange={(e) => setLegacyPassword(e.target.value)}
                  placeholder="Enter current password"
                  className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 pr-10 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowLegacyPw((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  aria-label={showLegacyPw ? 'Hide password' : 'Show password'}
                >
                  {showLegacyPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="setup-pin-new" className="block text-xs font-medium text-slate-300">
                New PIN (4–8 digits)
              </label>
              <div className="relative mt-1.5">
                <input
                  id="setup-pin-new"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="\d{4,8}"
                  maxLength={PIN_MAX}
                  required
                  autoComplete="new-password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX))}
                  placeholder="••••"
                  className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 pr-10 font-mono text-sm tracking-[0.3em] text-slate-100 placeholder-slate-500 tabular-nums focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPin((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                >
                  {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="setup-pin-confirm" className="block text-xs font-medium text-slate-300">
                Confirm new PIN
              </label>
              <input
                id="setup-pin-confirm"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                pattern="\d{4,8}"
                maxLength={PIN_MAX}
                required
                autoComplete="new-password"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX))}
                placeholder="••••"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 font-mono text-sm tracking-[0.3em] text-slate-100 placeholder-slate-500 tabular-nums focus:border-[#38BDF8] focus:outline-none"
              />
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !legacyPassword || pin.length < PIN_MIN || confirmPin.length < PIN_MIN}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0284C7] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0EA5E9] disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>{busy ? 'Saving PIN...' : 'Create PIN & sign in'}</span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Step 2B: Numeric PIN entry screen
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0A0D12] px-4 py-12">
      <div className="w-full max-w-sm rounded-2xl border border-white/[0.08] bg-[#11161F] p-7">
        <button
          type="button"
          onClick={handleBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-slate-100 focus:outline-none focus-visible:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Switch profile
        </button>

        <div className="mt-5 flex flex-col items-center text-center">
          <AvatarBadge
            id={selected.id}
            displayName={selected.displayName}
            avatarColor={selected.avatarColor}
            size="md"
          />
          <h2 className="mt-3 font-display text-xl font-semibold text-slate-100">{selected.displayName}</h2>
          <p className="mt-1 text-xs text-slate-400">Enter your PIN</p>
        </div>

        <form onSubmit={handlePinFormSubmit} className="mt-6 space-y-4">
          <div className="relative">
            <label htmlFor="profile-pin" className="sr-only">
              PIN
            </label>
            <input
              ref={pinInputRef}
              id="profile-pin"
              type={showPin ? 'text' : 'password'}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={PIN_MAX}
              value={pin}
              disabled={busy}
              onChange={(e) => {
                setError('');
                setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX));
              }}
              placeholder="Enter PIN"
              aria-invalid={Boolean(error)}
              className={`h-12 w-full rounded-xl border bg-[#0A0D12] px-12 text-center font-mono text-lg text-slate-100 placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-slate-500 tabular-nums focus:outline-none ${
                showPin ? 'tracking-[0.35em]' : 'tracking-[0.5em]'
              } ${
                error
                  ? 'border-red-500/50 focus:border-red-400'
                  : 'border-white/10 focus:border-[#38BDF8]'
              }`}
            />
            <button
              type="button"
              onClick={() => setShowPin((s) => !s)}
              className="absolute right-2.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/[0.05] hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]"
              aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
            >
              {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-center text-xs text-red-200"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || pin.length < PIN_MIN}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0284C7] px-4 text-sm font-medium text-white transition-colors hover:bg-[#0EA5E9] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            <span>{busy ? 'Checking PIN...' : 'Sign in'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}

function FirstRunSetup({
  maxAccounts,
  setupAdmin,
}: {
  maxAccounts: number;
  setupAdmin: (payload: {
    username: string;
    displayName: string;
    email: string;
    password: string;
    pin: string;
    avatarColor: string;
  }) => Promise<void>;
}) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [avatarColor, setAvatarColor] = useState<string>(AVATAR_COLORS[0]);
  const [showPw, setShowPw] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError('PIN must be 4 to 8 digits.');
      return;
    }
    if (pin !== confirmPin) {
      setError('PIN entries do not match.');
      return;
    }
    setBusy(true);
    try {
      await setupAdmin({
        username: username.trim(),
        displayName: displayName.trim() || username.trim(),
        email: email.trim(),
        password,
        pin,
        avatarColor,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0A0D12] px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#11161F] p-8">
        <div className="flex items-center gap-3">
          <BrandMark size={36} />
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">Vyntra</h1>
            <p className="text-xs text-slate-400">Your Private Media Universe.</p>
          </div>
        </div>

        <div className="mt-6 border-t border-white/[0.06] pt-6">
          <h2 className="text-lg font-semibold text-slate-100">Create administrator account</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            First-run setup. This locks public setup permanently and grants full server control. Vyntra supports up to{' '}
            {maxAccounts} accounts total.
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div className="flex items-center gap-4">
            <span
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-display text-base font-semibold text-white"
              style={{ backgroundColor: avatarColor }}
              aria-hidden="true"
            >
              {getInitials(displayName || username || 'A')}
            </span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Avatar color">
              {AVATAR_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={avatarColor === color}
                  aria-label={`Choose color ${color}`}
                  onClick={() => setAvatarColor(color)}
                  className={`h-6 w-6 rounded-full transition-transform ${
                    avatarColor === color ? 'ring-2 ring-white ring-offset-2 ring-offset-[#11161F]' : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: color }}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300">
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="auth-display" className="block text-xs font-medium text-slate-300">
                Display name
              </label>
              <input
                id="auth-display"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Server Owner"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300">
              Email (optional)
            </label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@local"
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="auth-password"
                type={showPw ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 pr-10 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPw((s) => !s)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                aria-label={showPw ? 'Hide password' : 'Show password'}
              >
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300">
              Confirm password
            </label>
            <input
              id="auth-confirm"
              type={showPw ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repeat password"
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-2">
            <div>
              <label htmlFor="auth-pin" className="block text-xs font-medium text-slate-300">
                Login PIN (4–8 digits)
              </label>
              <div className="relative mt-1.5">
                <input
                  id="auth-pin"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="\d{4,8}"
                  maxLength={PIN_MAX}
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX))}
                  placeholder="••••"
                  className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 pr-9 font-mono text-sm tracking-[0.25em] text-slate-100 placeholder-slate-500 tabular-nums focus:border-[#38BDF8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPin((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                >
                  {showPin ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="auth-pin-confirm" className="block text-xs font-medium text-slate-300">
                Confirm PIN
              </label>
              <input
                id="auth-pin-confirm"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                pattern="\d{4,8}"
                maxLength={PIN_MAX}
                required
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, PIN_MAX))}
                placeholder="••••"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 font-mono text-sm tracking-[0.25em] text-slate-100 placeholder-slate-500 tabular-nums focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0284C7] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0EA5E9] disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" />
            <span>{busy ? 'Initializing...' : 'Initialize Vyntra'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
