import { Router } from 'express';
import { MAX_ACCOUNTS, type VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import {
  RateLimiter,
  generateOpaqueToken,
  hashPassword,
  isValidPin,
  newId,
  sanitizeAvatarColor,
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
  const pinIpLimiter = new RateLimiter(15, 15 * 60 * 1000);
  const pinAccountLimiter = new RateLimiter(5, 15 * 60 * 1000);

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

  // Public profile selector feed — returns active users only with NO private fields
  router.get('/profiles', (_req, res) => {
    const rows = vdb.db
      .prepare(
        `SELECT id, display_name, COALESCE(avatar_color, '') AS avatar_color,
                CASE WHEN pin_hash IS NOT NULL AND pin_hash != '' THEN 1 ELSE 0 END AS has_pin
         FROM users
         WHERE is_active = 1
         ORDER BY created_at ASC
         LIMIT ?`
      )
      .all(MAX_ACCOUNTS) as Array<{
      id: string;
      display_name: string;
      avatar_color: string;
      has_pin: number;
    }>;

    res.json({
      profiles: rows.map((r) => ({
        id: r.id,
        displayName: r.display_name,
        hasPin: r.has_pin === 1,
        avatarColor: r.avatar_color || '',
      })),
      maxAccounts: MAX_ACCOUNTS,
    });
  });

  // Avatar-based PIN login (scrypt hash, timing-safe check, per-IP and per-account rate limiting)
  router.post('/pin-login', (req, res) => {
    const ipKey = `pin-ip:${req.clientIp}`;
    const ipLimit = pinIpLimiter.check(ipKey);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many sign-in attempts. Wait ${ipLimit.retryAfterSec}s and try again.` });
      return;
    }

    const profileId = String(req.body?.profileId || '').trim();
    const pin = String(req.body?.pin || '').trim();
    if (!profileId) {
      res.status(400).json({ error: 'Select a profile to continue.' });
      return;
    }

    const acctKey = `pin-acct:${req.clientIp}:${profileId}`;
    const acctLimit = pinAccountLimiter.check(acctKey);
    if (!acctLimit.allowed) {
      res.status(429).json({ error: `Too many incorrect PIN attempts. Wait ${acctLimit.retryAfterSec}s and try again.` });
      return;
    }

    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'PIN must be 4 to 8 digits.' });
      return;
    }

    const user = vdb.db
      .prepare(
        `SELECT id, username, display_name, email, pin_hash, COALESCE(avatar_color, '') AS avatar_color,
                role, is_active, must_change_password
         FROM users WHERE id = ? LIMIT 1`
      )
      .get(profileId) as
      | {
          id: string;
          username: string;
          display_name: string;
          email: string;
          pin_hash: string | null;
          avatar_color: string;
          role: 'admin' | 'user';
          is_active: number;
          must_change_password: number;
        }
      | undefined;

    if (!user) {
      writeAuditLog(vdb, {
        actorUsername: 'unknown',
        action: 'pin_login_failed',
        targetType: 'user',
        targetId: profileId,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(401).json({ error: 'Incorrect PIN.' });
      return;
    }

    if (user.is_active !== 1) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'pin_login_blocked_disabled',
        targetType: 'user',
        targetId: user.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'This profile is disabled. Contact the administrator.' });
      return;
    }

    if (!user.pin_hash) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'pin_login_not_configured',
        targetType: 'user',
        targetId: user.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(400).json({ error: 'PIN is not set for this profile yet. Set up your PIN to continue.' });
      return;
    }

    if (!verifyPassword(pin, user.pin_hash)) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'pin_login_failed',
        targetType: 'user',
        targetId: user.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(401).json({ error: 'Incorrect PIN.' });
      return;
    }

    pinAccountLimiter.reset(acctKey);
    const now = new Date().toISOString();
    vdb.db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);
    const session = createSession(user.id, req.clientIp || '', req.headers['user-agent'] || '');

    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'pin_login_success',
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
        has_pin: 1,
        avatar_color: user.avatar_color || '',
      },
      quota,
    });
  });

  // One-time initial PIN setup for pre-existing legacy accounts that do not have a PIN yet.
  // Locks permanently for a profile once pin_hash is configured.
  router.post('/setup-profile-pin', (req, res) => {
    const ipKey = `pin-setup-ip:${req.clientIp}`;
    const ipLimit = pinIpLimiter.check(ipKey);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many attempts. Wait ${ipLimit.retryAfterSec}s and try again.` });
      return;
    }

    const profileId = String(req.body?.profileId || '').trim();
    const password = String(req.body?.password || '');
    const pin = String(req.body?.pin || '').trim();

    if (!profileId || !password) {
      res.status(400).json({ error: 'Account password and new PIN are required.' });
      return;
    }

    const acctKey = `pin-setup-acct:${req.clientIp}:${profileId}`;
    const acctLimit = pinAccountLimiter.check(acctKey);
    if (!acctLimit.allowed) {
      res.status(429).json({ error: `Too many attempts. Wait ${acctLimit.retryAfterSec}s and try again.` });
      return;
    }

    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'PIN must be 4 to 8 digits.' });
      return;
    }

    const user = vdb.db
      .prepare(
        `SELECT id, username, display_name, email, password_hash, pin_hash, COALESCE(avatar_color, '') AS avatar_color,
                role, is_active, must_change_password
         FROM users WHERE id = ? LIMIT 1`
      )
      .get(profileId) as
      | {
          id: string;
          username: string;
          display_name: string;
          email: string;
          password_hash: string;
          pin_hash: string | null;
          avatar_color: string;
          role: 'admin' | 'user';
          is_active: number;
          must_change_password: number;
        }
      | undefined;

    if (!user || user.is_active !== 1) {
      res.status(403).json({ error: 'Unable to set up PIN for this profile.' });
      return;
    }
    if (user.pin_hash) {
      res.status(409).json({ error: 'A PIN is already configured for this profile.' });
      return;
    }

    const envOverrideMatch =
      user.role === 'admin' &&
      Boolean(cfg.adminPasscodeEnv) &&
      timingSafeEqualString(password, cfg.adminPasscodeEnv);

    if (!envOverrideMatch && !verifyPassword(password, user.password_hash)) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'pin_initial_setup_failed',
        targetType: 'user',
        targetId: user.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(401).json({ error: 'Incorrect account password.' });
      return;
    }

    pinAccountLimiter.reset(acctKey);
    const now = new Date().toISOString();
    const pinHash = hashPassword(pin);
    vdb.db
      .prepare('UPDATE users SET pin_hash = ?, last_login_at = ?, updated_at = ? WHERE id = ?')
      .run(pinHash, now, now, user.id);

    const session = createSession(user.id, req.clientIp || '', req.headers['user-agent'] || '');
    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'pin_initial_setup',
      targetType: 'user',
      targetId: user.id,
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
        has_pin: 1,
        avatar_color: user.avatar_color || '',
      },
      quota,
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
    const pin = req.body?.pin !== undefined ? String(req.body.pin).trim() : '';
    const avatarColor = sanitizeAvatarColor(req.body?.avatarColor);

    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
      res.status(400).json({ error: 'Username must be 3–32 characters (letters, numbers, ., _, -).' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }
    if (pin && !isValidPin(pin)) {
      res.status(400).json({ error: 'PIN must be 4 to 8 numeric digits.' });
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
        const pinHash = pin ? hashPassword(pin) : null;
        vdb.db
          .prepare(
            `INSERT INTO users (id, username, display_name, email, password_hash, pin_hash, avatar_color, role, is_active, must_change_password, last_login_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'admin', 1, 0, ?, ?, ?)`
          )
          .run(userId, username, displayName.slice(0, 80), email.slice(0, 120), hash, pinHash, avatarColor, now, now, now);

        const defaultQuota = vdb.getIntSetting('default_quota_bytes', cfg.defaultQuotaBytes);
        vdb.db
          .prepare('INSERT INTO storage_quotas (user_id, quota_bytes, warning_threshold_pct, updated_at) VALUES (?, ?, 85, ?)')
          .run(userId, defaultQuota, now);

        const session = createSession(userId, req.clientIp || '', req.headers['user-agent'] || '');
        return { userId, session, hasPin: pinHash ? 1 : 0 };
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
          has_pin: result.hasPin,
          avatar_color: avatarColor,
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
        `SELECT id, username, display_name, email, password_hash, role, is_active, must_change_password,
                CASE WHEN pin_hash IS NOT NULL AND pin_hash != '' THEN 1 ELSE 0 END AS has_pin,
                COALESCE(avatar_color, '') AS avatar_color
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
          has_pin: number;
          avatar_color: string;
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
        has_pin: user.has_pin === 1 ? 1 : 0,
        avatar_color: user.avatar_color || '',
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
        has_pin: req.user!.has_pin,
        avatar_color: req.user!.avatar_color,
      },
      quota,
    });
  });

  // Update own profile
  router.patch('/profile', mw.requireAuth, (req, res) => {
    const displayName = String(req.body?.displayName ?? req.user!.display_name).trim().slice(0, 80);
    const email = String(req.body?.email ?? req.user!.email).trim().slice(0, 120);
    const avatarColor =
      req.body?.avatarColor !== undefined
        ? sanitizeAvatarColor(req.body.avatarColor)
        : req.user!.avatar_color;
    if (!displayName) {
      res.status(400).json({ error: 'Display name cannot be empty.' });
      return;
    }
    vdb.db
      .prepare('UPDATE users SET display_name = ?, email = ?, avatar_color = ?, updated_at = ? WHERE id = ?')
      .run(displayName, email, avatarColor, new Date().toISOString(), req.user!.id);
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
        avatar_color: avatarColor,
      },
    });
  });

  // Set or change own numeric login PIN (verifies current PIN if set, or current password if first PIN)
  router.post('/pin', mw.requireAuth, (req, res) => {
    const currentPin = String(req.body?.currentPin || '').trim();
    const currentPassword = String(req.body?.currentPassword || '');
    const newPin = String(req.body?.newPin || '').trim();

    if (!isValidPin(newPin)) {
      res.status(400).json({ error: 'New PIN must be 4 to 8 digits.' });
      return;
    }

    const row = vdb.db
      .prepare('SELECT password_hash, pin_hash FROM users WHERE id = ?')
      .get(req.user!.id) as { password_hash: string; pin_hash: string | null } | undefined;

    if (!row) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    if (row.pin_hash) {
      if (!verifyPassword(currentPin, row.pin_hash)) {
        res.status(400).json({ error: 'Current PIN is incorrect.' });
        return;
      }
    } else if (!verifyPassword(currentPassword, row.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    const newHash = hashPassword(newPin);
    const now = new Date().toISOString();
    vdb.tx(() => {
      vdb.db.prepare('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?').run(newHash, now, req.user!.id);
      vdb.db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL')
        .run(now, req.user!.id, req.user!.session_id);
    });

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'pin_changed',
      targetType: 'user',
      targetId: req.user!.id,
      ipAddress: req.clientIp,
    });

    res.json({ ok: true, has_pin: 1 });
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
