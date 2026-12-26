import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, clearTicketCache, setAuthToken, setUnauthorizedHandler } from '../lib/api';
import type { QuotaSummary, User } from '../types/vyntra';

interface SetupAdminPayload {
  username: string;
  displayName: string;
  email: string;
  password: string;
  pin?: string;
  avatarColor?: string;
}

interface AuthContextValue {
  user: User | null;
  quota: QuotaSummary | null;
  needsSetup: boolean;
  maxAccounts: number;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  loginWithPin: (profileId: string, pin: string) => Promise<void>;
  setupProfilePin: (profileId: string, password: string, pin: string) => Promise<void>;
  setupAdmin: (payload: SetupAdminPayload) => Promise<void>;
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

  const applySession = useCallback((res: { token: string; user: User; quota: QuotaSummary }) => {
    setAuthToken(res.token);
    setUser(res.user);
    setQuota(res.quota);
    setNeedsSetup(false);
  }, []);

  const login = useCallback(
    async (username: string, password: string) => {
      const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      applySession(res);
    },
    [applySession]
  );

  const loginWithPin = useCallback(
    async (profileId: string, pin: string) => {
      const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/pin-login', {
        method: 'POST',
        body: JSON.stringify({ profileId, pin }),
      });
      applySession(res);
    },
    [applySession]
  );

  const setupProfilePin = useCallback(
    async (profileId: string, password: string, pin: string) => {
      const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/setup-profile-pin', {
        method: 'POST',
        body: JSON.stringify({ profileId, password, pin }),
      });
      applySession(res);
    },
    [applySession]
  );

  const setupAdmin = useCallback(
    async (payload: SetupAdminPayload) => {
      const res = await apiFetch<{ token: string; user: User; quota: QuotaSummary }>('/api/auth/setup-admin', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      applySession(res);
    },
    [applySession]
  );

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
      value={{
        user,
        quota,
        needsSetup,
        maxAccounts,
        loading,
        login,
        loginWithPin,
        setupProfilePin,
        setupAdmin,
        logout,
        refreshMe,
        setQuota,
      }}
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
