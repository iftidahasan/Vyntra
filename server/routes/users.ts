import fs from 'node:fs';
import { Router } from 'express';
import { MAX_ACCOUNTS, type VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { hashPassword, isValidPin, newId, resolveSafePath, sanitizeAvatarColor, writeAuditLog } from '../security.ts';
import { getUserQuotaSummary } from '../storage.ts';

export function createUsersRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  router.use(mw.requireAuth, mw.requireAdmin);

  // List all users with quota & file count
  router.get('/', (_req, res) => {
    const rows = vdb.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.email, u.role, u.is_active, u.must_change_password,
                CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END AS has_pin,
                COALESCE(u.avatar_color, '') AS avatar_color,
                u.last_login_at, u.created_at, u.updated_at,
                (SELECT COUNT(*) FROM files f WHERE f.owner_id = u.id AND f.is_trashed = 0) AS file_count
         FROM users u ORDER BY u.created_at ASC`
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string;
      email: string;
      role: 'admin' | 'user';
      is_active: number;
      must_change_password: number;
      has_pin: number;
      avatar_color: string;
      last_login_at: string | null;
      created_at: string;
      updated_at: string;
      file_count: number;
    }>;

    const users = rows.map((u) => ({
      ...u,
      quota: getUserQuotaSummary(vdb, u.id, cfg.defaultQuotaBytes),
    }));

    res.json({ users, maxAccounts: MAX_ACCOUNTS });
  });

  // Create new account (strictly max 5 accounts total)
  router.post('/', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const displayName = String(req.body?.displayName || username).trim();
    const email = String(req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    const pin = req.body?.pin !== undefined ? String(req.body.pin).trim() : '';
    const avatarColor = sanitizeAvatarColor(req.body?.avatarColor);
    const role: 'admin' | 'user' = req.body?.role === 'admin' ? 'admin' : 'user';
    const quotaBytes = Number(req.body?.quotaBytes ?? vdb.getIntSetting('default_quota_bytes', cfg.defaultQuotaBytes));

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
    if (!Number.isFinite(quotaBytes) || quotaBytes < 1024 * 1024) {
      res.status(400).json({ error: 'Quota must be at least 1 MB.' });
      return;
    }

    try {
      const userId = vdb.tx(() => {
        const countRow = vdb.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
        if (Number(countRow.cnt || 0) >= MAX_ACCOUNTS) {
          throw new Error('MAX_ACCOUNTS_REACHED');
        }
        const exists = vdb.db.prepare('SELECT id FROM users WHERE username = ?').get(username);
        if (exists) {
          throw new Error('USERNAME_TAKEN');
        }
        const id = newId();
        const now = new Date().toISOString();
        const pinHash = pin ? hashPassword(pin) : null;
        vdb.db
          .prepare(
            `INSERT INTO users (id, username, display_name, email, password_hash, pin_hash, avatar_color, role, is_active, must_change_password, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
          )
          .run(id, username, displayName.slice(0, 80), email.slice(0, 120), hashPassword(password), pinHash, avatarColor, role, now, now);

        vdb.db
          .prepare('INSERT INTO storage_quotas (user_id, quota_bytes, warning_threshold_pct, updated_at) VALUES (?, ?, 85, ?)')
          .run(id, Math.round(quotaBytes), now);
        return id;
      });

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'user_created',
        targetType: 'user',
        targetId: userId,
        details: { username, role, quotaBytes: Math.round(quotaBytes), hasPin: Boolean(pin) },
        ipAddress: req.clientIp,
      });

      res.status(201).json({
        id: userId,
        username,
        display_name: displayName.slice(0, 80),
        email: email.slice(0, 120),
        role,
        is_active: 1,
        has_pin: pin ? 1 : 0,
        avatar_color: avatarColor,
        quota: getUserQuotaSummary(vdb, userId, cfg.defaultQuotaBytes),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'MAX_ACCOUNTS_REACHED') {
        res.status(409).json({ error: `Account limit reached (${MAX_ACCOUNTS} accounts maximum).` });
        return;
      }
      if (err instanceof Error && err.message === 'USERNAME_TAKEN') {
        res.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      throw err;
    }
  });

  // Update account details, role, active state, or quota
  router.patch('/:id', (req, res) => {
    const id = req.params.id;
    const target = vdb.db
      .prepare("SELECT id, username, display_name, email, COALESCE(avatar_color, '') AS avatar_color, role, is_active FROM users WHERE id = ?")
      .get(id) as
      | { id: string; username: string; display_name: string; email: string; avatar_color: string; role: 'admin' | 'user'; is_active: number }
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const displayName = String(req.body?.displayName ?? target.display_name).trim().slice(0, 80);
    const email = String(req.body?.email ?? target.email).trim().slice(0, 120);
    const avatarColor =
      req.body?.avatarColor !== undefined
        ? sanitizeAvatarColor(req.body.avatarColor)
        : target.avatar_color;
    const role: 'admin' | 'user' = req.body?.role === 'admin' || req.body?.role === 'user' ? req.body.role : target.role;
    const isActive = typeof req.body?.isActive === 'boolean' ? (req.body.isActive ? 1 : 0) : target.is_active;

    // Protect last active administrator
    if (target.role === 'admin' && (role !== 'admin' || isActive !== 1)) {
      const adminCount = vdb.db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1")
        .get() as { cnt: number };
      if (Number(adminCount.cnt || 0) <= 1) {
        res.status(409).json({ error: 'Cannot disable or demote the last active administrator.' });
        return;
      }
    }

    const now = new Date().toISOString();
    vdb.tx(() => {
      vdb.db
        .prepare('UPDATE users SET display_name = ?, email = ?, avatar_color = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?')
        .run(displayName, email, avatarColor, role, isActive, now, id);

      if (isActive === 0) {
        vdb.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, id);
      }

      if (req.body?.quotaBytes !== undefined) {
        const qb = Number(req.body.quotaBytes);
        const warn = Math.min(99, Math.max(50, Number(req.body.warningThresholdPct ?? 85)));
        if (!Number.isFinite(qb) || qb < 1024 * 1024) {
          throw new Error('INVALID_QUOTA');
        }
        vdb.db
          .prepare(
            `INSERT INTO storage_quotas (user_id, quota_bytes, warning_threshold_pct, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET quota_bytes = excluded.quota_bytes, warning_threshold_pct = excluded.warning_threshold_pct, updated_at = excluded.updated_at`
          )
          .run(id, Math.round(qb), Math.round(warn), now);
      }
    });

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'user_updated',
      targetType: 'user',
      targetId: id,
      details: { username: target.username, role, isActive, quotaBytes: req.body?.quotaBytes },
      ipAddress: req.clientIp,
    });

    res.json({
      id,
      username: target.username,
      display_name: displayName,
      email,
      avatar_color: avatarColor,
      role,
      is_active: isActive,
      quota: getUserQuotaSummary(vdb, id, cfg.defaultQuotaBytes),
    });
  });

  // Reset user password
  router.post('/:id/reset-password', (req, res) => {
    const id = req.params.id;
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }
    const target = vdb.db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) as
      | { id: string; username: string }
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const now = new Date().toISOString();
    vdb.tx(() => {
      vdb.db
        .prepare('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?')
        .run(hashPassword(newPassword), now, id);
      vdb.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, id);
    });
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'user_password_reset',
      targetType: 'user',
      targetId: id,
      details: { targetUsername: target.username },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // Set or reset user's login PIN (admin-only)
  router.post('/:id/reset-pin', (req, res) => {
    const id = req.params.id;
    const newPin = String(req.body?.newPin || '').trim();
    if (!isValidPin(newPin)) {
      res.status(400).json({ error: 'PIN must be 4 to 8 numeric digits.' });
      return;
    }
    const target = vdb.db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) as
      | { id: string; username: string }
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const now = new Date().toISOString();
    const sessionsRevoked = target.id !== req.user!.id;
    vdb.tx(() => {
      vdb.db
        .prepare('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?')
        .run(hashPassword(newPin), now, id);
      if (sessionsRevoked) {
        vdb.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, id);
      } else {
        vdb.db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL')
          .run(now, id, req.user!.session_id);
      }
    });
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'user_pin_reset',
      targetType: 'user',
      targetId: id,
      details: { targetUsername: target.username, sessionsRevoked },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true, has_pin: 1, sessionsRevoked });
  });

  // Delete user account (prevents removing last admin)
  router.delete('/:id', (req, res) => {
    const id = req.params.id;
    const target = vdb.db
      .prepare('SELECT id, username, role FROM users WHERE id = ?')
      .get(id) as { id: string; username: string; role: 'admin' | 'user' } | undefined;
    if (!target) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (target.id === req.user!.id) {
      res.status(409).json({ error: 'You cannot delete the account you are currently signed in with.' });
      return;
    }
    if (target.role === 'admin') {
      const adminCount = vdb.db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
        .get() as { cnt: number };
      if (Number(adminCount.cnt || 0) <= 1) {
        res.status(409).json({ error: 'Cannot delete the last administrator account.' });
        return;
      }
    }

    // Collect disk artifacts to clean up after DB deletion
    const userFiles = vdb.db
      .prepare('SELECT f.id, m.thumbnail_key, m.cover_key FROM files f LEFT JOIN media_metadata m ON m.file_id = f.id WHERE f.owner_id = ?')
      .all(id) as Array<{ id: string; thumbnail_key: string | null; cover_key: string | null }>;
    const subs = vdb.db
      .prepare('SELECT storage_key FROM subtitles WHERE owner_id = ?')
      .all(id) as Array<{ storage_key: string }>;
    const jobs = vdb.db
      .prepare('SELECT output_key FROM transcoding_jobs WHERE owner_id = ?')
      .all(id) as Array<{ output_key: string | null }>;

    vdb.db.prepare('DELETE FROM users WHERE id = ?').run(id);

    // Clean up user directory & derived media files
    try {
      fs.rmSync(resolveSafePath(cfg.usersDir, id), { recursive: true, force: true });
    } catch {
      // ignore
    }
    for (const f of userFiles) {
      for (const k of [f.thumbnail_key, f.cover_key]) {
        if (!k) continue;
        try {
          fs.rmSync(resolveSafePath(cfg.thumbnailsDir, k), { force: true });
        } catch {
          // ignore
        }
      }
    }
    for (const s of subs) {
      try {
        fs.rmSync(resolveSafePath(cfg.subtitlesDir, s.storage_key), { force: true });
      } catch {
        // ignore
      }
    }
    for (const j of jobs) {
      if (!j.output_key) continue;
      try {
        fs.rmSync(resolveSafePath(cfg.transcodedDir, j.output_key), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'user_deleted',
      targetType: 'user',
      targetId: id,
      details: { username: target.username },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  return router;
}
