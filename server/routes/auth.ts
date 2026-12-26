import { Router } from 'express';
import { MAX_ACCOUNTS, type VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import {
  RateLimiter,
  generateOpaqueToken,
  hashPassword,
  newId,
  sha256Hex,
  timingSafeEqualString,
  verifyPassword,
  writeAuditLog,
} from '../security.ts';
import { getUserQuotaSummary } from '../storage.ts';

export function createAuthRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  const loginLimiter = new RateLimiter(10, 15 * 60 * 1000);

  function createSession(userId: string, ip: string, userAgent: string): { token: string; sessionId: string; expiresAt: string } {
    const token = generateOpaqueToken();
    const sessionId = newId();
    const now = new Date();
    const expires = new Date(now.getTime() + cfg.sessionTtlHours * 3600_000);
    vdb.db
      .prepare(
        `INSERT INTO sessions (id, token_hash, user_id, ip_address, user_agent, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(sessionId, sha256Hex(token), userId, ip, userAgent.slice(0, 300), expires.toISOString(), now.toISOString());
    return { token, sessionId, expiresAt: expires.toISOString() };
  }

  // Public bootstrap check — reveals only whether initial setup is needed (no user data)
  router.get('/status', (_req, res) => {
    const countRow = vdb.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    const hasEnvOverride = Boolean(cfg.adminPasscodeEnv);
    res.json({
      needsSetup: Number(countRow.cnt || 0) === 0,
      hasEnvPasscode: hasEnvOverride,
      maxAccounts: MAX_ACCOUNTS,
      productName: 'Vyntra',
      tagline: 'Your Private Media Universe.',
    });
  });

  // One-time first-run admin setup. Locks permanently once any user exists.
  router.post('/setup-admin', (req, res) => {
    const limit = loginLimiter.check(`setup:${req.clientIp}`);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many attempts. Try again in ${limit.retryAfterSec}s.` });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const displayName = String(req.body?.displayName || username).trim();
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');

    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
      res.status(400).json({ error: 'Username must be 3–32 characters (letters, numbers, ., _, -).' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    try {
      const result = vdb.tx(() => {
        const countRow = vdb.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
        if (Number(countRow.cnt || 0) > 0) {
          throw new Error('ALREADY_INITIALIZED');
        }
        const now = new Date().toISOString();
        const userId = newId();
        const hash = hashPassword(password);
        vdb.db
          .prepare(
            `INSERT INTO users (id, username, display_name, email, password_hash, role, is_active, must_change_password, last_login_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'admin', 1, 0, ?, ?, ?)`
          )
          .run(userId, username, displayName.slice(0, 80), email.slice(0, 120), hash, now, now, now);

        const defaultQuota = vdb.getIntSetting('default_quota_bytes', cfg.defaultQuotaBytes);
        vdb.db
          .prepare('INSERT INTO storage_quotas (user_id, quota_bytes, warning_threshold_pct, updated_at) VALUES (?, ?, 85, ?)')
          .run(userId, defaultQuota, now);

        const session = createSession(userId, req.clientIp || '', req.headers['user-agent'] || '');
        return { userId, session };
      });

      writeAuditLog(vdb, {
        actorUserId: result.userId,
        actorUsername: username,
        action: 'admin_setup_completed',
        targetType: 'user',
        targetId: result.userId,
        ipAddress: req.clientIp,
      });

      const quota = getUserQuotaSummary(vdb, result.userId, cfg.defaultQuotaBytes);
      res.status(201).json({
        token: result.session.token,
        expiresAt: result.session.expiresAt,
        user: {
          id: result.userId,
          username,
          display_name: displayName.slice(0, 80),
          email: email.slice(0, 120),
          role: 'admin',
          is_active: 1,
          must_change_password: 0,
        },
        quota,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'ALREADY_INITIALIZED') {
        res.status(409).json({ error: 'Vyntra has already been initialized. Please sign in.' });
        return;
      }
      throw err;
    }
  });

  // Login (rate-limited, timing-safe password check, rejects disabled accounts)
  router.post('/login', (req, res) => {
    const ipKey = `login:${req.clientIp}`;
    const limit = loginLimiter.check(ipKey);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many sign-in attempts. Wait ${limit.retryAfterSec}s and try again.` });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const user = vdb.db
      .prepare(
        `SELECT id, username, display_name, email, password_hash, role, is_active, must_change_password
         FROM users WHERE username = ? LIMIT 1`
      )
      .get(username) as
      | {
          id: string;
          username: string;
          display_name: string;
          email: string;
          password_hash: string;
          role: 'admin' | 'user';
          is_active: number;
          must_change_password: number;
        }
      | undefined;

    // Optional env-configured passcode override for the admin account (if set in Settings -> Secrets)
    const envOverrideMatch =
      user?.role === 'admin' &&
      Boolean(cfg.adminPasscodeEnv) &&
      timingSafeEqualString(password, cfg.adminPasscodeEnv);

    const passwordValid = envOverrideMatch || (user ? verifyPassword(password, user.password_hash) : false);
    if (!user || !passwordValid) {
      writeAuditLog(vdb, {
        actorUsername: username,
        action: 'login_failed',
        targetType: 'user',
        targetId: user?.id || username,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (user.is_active !== 1) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'login_blocked_disabled',
        targetType: 'user',
        targetId: user.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'This account is disabled. Contact the administrator.' });
      return;
    }

    loginLimiter.reset(ipKey);
    const now = new Date().toISOString();
    vdb.db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);
    const session = createSession(user.id, req.clientIp || '', req.headers['user-agent'] || '');

    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'login_success',
      targetType: 'session',
      targetId: session.sessionId,
      ipAddress: req.clientIp,
    });

    const quota = getUserQuotaSummary(vdb, user.id, cfg.defaultQuotaBytes);
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        email: user.email,
        role: user.role,
        is_active: user.is_active,
        must_change_password: user.must_change_password,
      },
      quota,
    });
  });

  // Logout (revoke current session)
  router.post('/logout', mw.requireAuth, (req, res) => {
    const now = new Date().toISOString();
    vdb.db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(now, req.user!.session_id);
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'logout',
      targetType: 'session',
      targetId: req.user!.session_id,
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // Current user + personal quota
  router.get('/me', mw.requireAuth, (req, res) => {
    const quota = getUserQuotaSummary(vdb, req.user!.id, cfg.defaultQuotaBytes);
    res.json({
      user: {
        id: req.user!.id,
        username: req.user!.username,
        display_name: req.user!.display_name,
        email: req.user!.email,
        role: req.user!.role,
        is_active: req.user!.is_active,
        must_change_password: req.user!.must_change_password,
      },
      quota,
    });
  });

  // Update own profile
  router.patch('/profile', mw.requireAuth, (req, res) => {
    const displayName = String(req.body?.displayName ?? req.user!.display_name).trim().slice(0, 80);
    const email = String(req.body?.email ?? req.user!.email).trim().slice(0, 120);
    if (!displayName) {
      res.status(400).json({ error: 'Display name cannot be empty.' });
      return;
    }
    vdb.db
      .prepare('UPDATE users SET display_name = ?, email = ?, updated_at = ? WHERE id = ?')
      .run(displayName, email, new Date().toISOString(), req.user!.id);
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'profile_updated',
      targetType: 'user',
      targetId: req.user!.id,
      ipAddress: req.clientIp,
    });
    res.json({
      user: {
        ...req.user!,
        display_name: displayName,
        email,
      },
    });
  });

  // Change own password
  router.post('/password', mw.requireAuth, (req, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
      return;
    }
    const row = vdb.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as { password_hash: string } | undefined;
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }
    const newHash = hashPassword(newPassword);
    const now = new Date().toISOString();
    vdb.tx(() => {
      vdb.db
        .prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
        .run(newHash, now, req.user!.id);
      // Revoke all other sessions for this user
      vdb.db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL')
        .run(now, req.user!.id, req.user!.session_id);
    });
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'password_changed',
      targetType: 'user',
      targetId: req.user!.id,
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // List own active sessions
  router.get('/sessions', mw.requireAuth, (req, res) => {
    const sessions = vdb.db
      .prepare(
        `SELECT id, ip_address, user_agent, expires_at, created_at
         FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`
      )
      .all(req.user!.id, new Date().toISOString()) as Array<{
      id: string;
      ip_address: string;
      user_agent: string;
      expires_at: string;
      created_at: string;
    }>;
    res.json({
      sessions: sessions.map((s) => ({ ...s, current: s.id === req.user!.session_id })),
    });
  });

  // Revoke one of own sessions
  router.delete('/sessions/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const resDb = vdb.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id, req.user!.id);
    if (resDb.changes === 0) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
