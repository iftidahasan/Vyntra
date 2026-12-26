import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, clearTicketCache, setAuthToken, setUnauthorizedHandler } from '../lib/api';
import type { QuotaSummary, User } from '../types/vyntra';

interface AuthContextValue {
  user: User | null;
  quota: QuotaSummary | null;
  needsSetup: boolean;
  maxAccounts: number;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  setupAdmin: (payload: { username: string; displayName: string; email: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  setQuota: (q: QuotaSummary) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [quota, setQuota] = useState<QuotaSummary | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [maxAccounts, setMaxAccounts] = useState(5);
  const [loading, setLoading] = useState(true);

  const checkStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ needsSetup: boolean; maxAccounts: number }>('/api/auth/status');
      setNeedsSetup(res.needsSetup);
      setMaxAccounts(res.maxAccounts || 5);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      clearTicketCache();
      setUser(null);
      setQuota(null);
    });
    void checkStatus();
    return () => setUnauthorizedHandler(null);
  }, [checkStatus]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setAuthToken(res.token);
    setUser(res.user);
    setQuota(res.quota);
    setNeedsSetup(false);
  }, []);

  const setupAdmin = useCallback(async (payload: { username: string; displayName: string; email: string; password: string }) => {
    const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/setup-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setAuthToken(res.token);
    setUser(res.user);
    setQuota(res.quota);
    setNeedsSetup(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    clearTicketCache();
    setUser(null);
    setQuota(null);
    await checkStatus();
  }, [checkStatus]);

  const refreshMe = useCallback(async () => {
    const res = await apiFetch<{ user: User; quota: QuotaSummary }>('/api/auth/me');
    setUser(res.user);
    setQuota(res.quota);
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, quota, needsSetup, maxAccounts, loading, login, setupAdmin, logout, refreshMe, setQuota }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
