import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { useAuth } from '../context/AuthContext';

export function AuthPage() {
  const { needsSetup, maxAccounts, login, setupAdmin } = useAuth();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (needsSetup) {
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
    }
    setBusy(true);
    try {
      if (needsSetup) {
        await setupAdmin({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          email: email.trim(),
          password,
        });
      } else {
        await login(username.trim(), password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0A0D12] px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#11161F] p-8 shadow-2xl">
        <div className="flex items-center gap-3">
          <BrandMark size={36} />
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">Vyntra</h1>
            <p className="text-xs text-slate-400">Your Private Media Universe.</p>
          </div>
        </div>

        <div className="mt-6 border-t border-white/[0.06] pt-6">
          <h2 className="text-lg font-semibold text-slate-100">
            {needsSetup ? 'Create administrator account' : 'Sign in'}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            {needsSetup
              ? `First-run setup. This locks public setup permanently and grants full server control. Vyntra supports up to ${maxAccounts} accounts total.`
              : 'Private self-hosted server. Public registration is disabled — accounts are created by your administrator.'}
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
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
              placeholder={needsSetup ? 'admin' : 'Your username'}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          {needsSetup && (
            <>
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
            </>
          )}

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="auth-password"
                type={showPw ? 'text' : 'password'}
                required
                autoComplete={needsSetup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? 'At least 8 characters' : 'Enter password'}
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

          {needsSetup && (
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
          )}

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#0284C7] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0EA5E9] disabled:opacity-50"
          >
            {needsSetup ? <ShieldCheck className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            <span>{busy ? 'Authenticating...' : needsSetup ? 'Initialize Vyntra' : 'Sign in'}</span>
          </button>
        </form>

        <p className="mt-6 text-center text-[11px] text-slate-500">
          Sessions stay in memory and are verified server-side.
        </p>
      </div>
    </div>
  );
}
