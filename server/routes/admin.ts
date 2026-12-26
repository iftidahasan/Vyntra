import { Router } from 'express';
import type { BackupManager } from '../backup.ts';
import { MAX_ACCOUNTS, type VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import type { SystemMonitor } from '../monitoring.ts';
import { writeAuditLog } from '../security.ts';
import { computeDirBytes, getDiskSpace, getUserQuotaSummary } from '../storage.ts';

export function createAdminRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>,
  monitor: SystemMonitor,
  backups: BackupManager
): Router {
  const router = Router();

  // Live SSE monitoring endpoint — accepts scoped monitor ticket or Bearer token
  router.get('/monitoring/stream', async (req, res) => {
    const user = mw.verifyScopedTicket(req, 'monitor');
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Administrator privileges required.' });
      return;
    }

    const rawInterval = Number(req.query.intervalMs ?? vdb.getIntSetting('monitor_interval_ms', cfg.monitorIntervalMs));
    const intervalMs = Math.min(10_000, Math.max(1000, Number.isFinite(rawInterval) ? rawInterval : 2000));

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const send = async () => {
      if (closed) return;
      try {
        const snap = await monitor.collect();
        res.write(`data: ${JSON.stringify(snap)}\n\n`);
      } catch {
        // ignore transient errors
      }
    };

    await send();
    const timer = setInterval(() => {
      void send();
    }, intervalMs);

    req.on('close', () => {
      closed = true;
      clearInterval(timer);
    });
  });

  // Everything below strictly requires Bearer auth + Admin role
  router.use(mw.requireAuth, mw.requireAdmin);

  // Admin overview snapshot
  router.get('/overview', async (_req, res) => {
    const userCounts = vdb.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS disabled
         FROM users`
      )
      .get() as { total: number; active: number; disabled: number };

    const disk = getDiskSpace(cfg.storageDir);
    const snap = await monitor.collect();
    const recentUploads = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.size_bytes, f.created_at, u.username
         FROM files f JOIN users u ON u.id = f.owner_id
         WHERE f.is_trashed = 0 ORDER BY f.created_at DESC LIMIT 10`
      )
      .all();
    const recentEvents = vdb.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 15')
      .all();

    res.json({
      accounts: {
        total: Number(userCounts.total || 0),
        active: Number(userCounts.active || 0),
        disabled: Number(userCounts.disabled || 0),
        max: MAX_ACCOUNTS,
      },
      disk,
      monitoring: snap,
      recentUploads,
      recentEvents,
    });
  });

  // Browse all users' media (filter by userId, search, category)
  router.get('/media', (req, res) => {
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const where: string[] = ['f.is_trashed = 0'];
    const params: string[] = [];
    if (userId) {
      where.push('f.owner_id = ?');
      params.push(userId);
    }
    if (q) {
      where.push('(f.original_name LIKE ? OR u.username LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }
    const items = vdb.db
      .prepare(
        `SELECT f.id, f.owner_id, u.username, f.original_name, f.category, f.mime_type, f.size_bytes, f.created_at,
                m.duration_seconds, m.width, m.height, m.thumbnail_key
         FROM files f
         JOIN users u ON u.id = f.owner_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE ${where.join(' AND ')}
         ORDER BY f.created_at DESC LIMIT 300`
      )
      .all(...params);
    res.json({ items });
  });

  // Global storage overview & breakdown per user
  router.get('/storage', (_req, res) => {
    const disk = getDiskSpace(cfg.storageDir);
    const users = vdb.db
      .prepare('SELECT id, username, display_name, role, is_active FROM users ORDER BY created_at ASC')
      .all() as Array<{ id: string; username: string; display_name: string; role: string; is_active: number }>;

    const userBreakdown = users.map((u) => ({
      ...u,
      quota: getUserQuotaSummary(vdb, u.id, cfg.defaultQuotaBytes),
    }));

    const mediaBytesRow = vdb.db
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE is_trashed = 0 AND category IN ('movie','tv','video','audio','image')")
      .get() as { total: number };
    const otherBytesRow = vdb.db
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE is_trashed = 0 AND category NOT IN ('movie','tv','video','audio','image')")
      .get() as { total: number };
    const trashBytesRow = vdb.db
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE is_trashed = 1')
      .get() as { total: number };

    res.json({
      disk,
      breakdown: {
        mediaBytes: Number(mediaBytesRow.total || 0),
        otherFilesBytes: Number(otherBytesRow.total || 0),
        trashBytes: Number(trashBytesRow.total || 0),
        tempBytes: computeDirBytes(cfg.tempDir),
        thumbnailsBytes: computeDirBytes(cfg.thumbnailsDir),
        transcodedBytes: computeDirBytes(cfg.transcodedDir),
        backupsBytes: computeDirBytes(cfg.backupsDir),
      },
      users: userBreakdown,
      paths: {
        storageDir: cfg.storageDir,
        backupsDir: cfg.backupsDir,
        dbPath: cfg.dbPath,
      },
    });
  });

  // Single monitoring snapshot (for polling fallback or initial load)
  router.get('/monitoring', async (_req, res) => {
    const snap = await monitor.collect();
    res.json(snap);
  });

  // Backups & Restore
  router.get('/backups', (_req, res) => {
    res.json({
      backups: backups.listBackups(),
      schedule: {
        enabled: vdb.getBoolSetting('backup_auto_enabled', true),
        timeUtc: vdb.getSetting('backup_time_utc', '03:00'),
        retentionDays: vdb.getIntSetting('backup_retention_days', 14),
        directory: cfg.backupsDir,
      },
    });
  });

  router.post('/backups', async (req, res, next) => {
    try {
      const record = await backups.createBackup('manual', req.user!.username);
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'backup_created',
        targetType: 'backup',
        targetId: record?.id || '',
        details: { backupName: record?.backup_name, status: record?.status, sizeBytes: record?.size_bytes },
        ipAddress: req.clientIp,
      });
      res.status(201).json({ backup: record });
    } catch (err) {
      next(err);
    }
  });

  router.post('/backups/:id/verify', async (req, res, next) => {
    try {
      const result = await backups.verifyBackupById(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/backups/:id/restore', async (req, res, next) => {
    try {
      const confirmation = String(req.body?.confirmation || '');
      if (confirmation !== 'RESTORE') {
        res.status(400).json({ error: 'Explicit confirmation text "RESTORE" is required before restoring.' });
        return;
      }
      const outcome = await backups.restoreBackup(req.params.id, req.user!.username);
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'backup_restored',
        targetType: 'backup',
        targetId: req.params.id,
        details: outcome,
        ipAddress: req.clientIp,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/backups/:id', (req, res) => {
    const ok = backups.deleteBackup(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'backup_deleted',
      targetType: 'backup',
      targetId: req.params.id,
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // System Settings
  router.get('/settings', (_req, res) => {
    res.json({ settings: vdb.getAllSettings() });
  });

  router.patch('/settings', (req, res) => {
    const allowed = new Set([
      'trash_counts_toward_quota',
      'backup_auto_enabled',
      'backup_time_utc',
      'backup_retention_days',
      'max_concurrent_transcodes',
      'max_concurrent_streams',
      'max_concurrent_uploads',
      'monitor_interval_ms',
      'gpu_acceleration',
      'default_quota_bytes',
      'min_free_disk_bytes',
    ]);
    const updates = req.body?.settings;
    if (!updates || typeof updates !== 'object') {
      res.status(400).json({ error: 'Invalid settings payload.' });
      return;
    }

    const applied: Record<string, string> = {};
    for (const [k, v] of Object.entries(updates as Record<string, unknown>)) {
      if (!allowed.has(k)) continue;
      const val = String(v).trim();
      if (k === 'backup_time_utc' && !/^\d{2}:\d{2}$/.test(val)) continue;
      if (k === 'gpu_acceleration' && !['auto', 'cpu'].includes(val)) continue;
      vdb.setSetting(k, val);
      applied[k] = val;
    }

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'system_settings_updated',
      targetType: 'settings',
      details: applied,
      ipAddress: req.clientIp,
    });

    res.json({ settings: vdb.getAllSettings() });
  });

  // Audit logs
  router.get('/audit-logs', (req, res) => {
    const statusFilter = typeof req.query.status === 'string' && ['ok', 'denied', 'error'].includes(req.query.status) ? req.query.status : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const where: string[] = ['1=1'];
    const params: string[] = [];
    if (statusFilter) {
      where.push('status = ?');
      params.push(statusFilter);
    }
    if (q) {
      where.push('(action LIKE ? OR actor_username LIKE ? OR target_id LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const logs = vdb.db
      .prepare(`SELECT * FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`)
      .all(...params);
    res.json({ logs });
  });

  return router;
}
