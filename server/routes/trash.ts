import fs from 'node:fs';
import { Router } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { resolveSafePath, writeAuditLog } from '../security.ts';
import { userFilePath } from '../storage.ts';

export function createTrashRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  router.use(mw.requireAuth);

  function unlinkFileArtifacts(fileId: string, ownerId: string, storageKey: string): void {
    try {
      fs.rmSync(userFilePath(cfg, ownerId, storageKey), { force: true });
    } catch {
      // ignore
    }
    const meta = vdb.db
      .prepare('SELECT thumbnail_key, cover_key FROM media_metadata WHERE file_id = ?')
      .get(fileId) as { thumbnail_key: string | null; cover_key: string | null } | undefined;
    for (const k of [meta?.thumbnail_key, meta?.cover_key]) {
      if (!k) continue;
      try {
        fs.rmSync(resolveSafePath(cfg.thumbnailsDir, k), { force: true });
      } catch {
        // ignore
      }
    }
    const subs = vdb.db.prepare('SELECT storage_key FROM subtitles WHERE file_id = ?').all(fileId) as { storage_key: string }[];
    for (const s of subs) {
      try {
        fs.rmSync(resolveSafePath(cfg.subtitlesDir, s.storage_key), { force: true });
      } catch {
        // ignore
      }
    }
    const jobs = vdb.db.prepare('SELECT output_key FROM transcoding_jobs WHERE file_id = ?').all(fileId) as { output_key: string | null }[];
    for (const j of jobs) {
      if (!j.output_key) continue;
      try {
        fs.rmSync(resolveSafePath(cfg.transcodedDir, j.output_key), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // List trashed items for current user (admin sees own here; global in admin console)
  router.get('/', (req, res) => {
    const items = vdb.db
      .prepare(
        `SELECT id, owner_id, item_type, item_id, original_name, original_folder_id, original_path_label, size_bytes, deleted_by, deleted_at
         FROM trash_items WHERE owner_id = ? ORDER BY deleted_at DESC`
      )
      .all(req.user!.id);
    res.json({ items });
  });

  // Restore trashed item WITHOUT silently overwriting any existing file with the same name
  router.post('/:trashId/restore', (req, res) => {
    const entry = vdb.db
      .prepare('SELECT * FROM trash_items WHERE id = ?')
      .get(req.params.trashId) as
      | {
          id: string;
          owner_id: string;
          item_type: 'file' | 'folder';
          item_id: string;
          original_name: string;
          original_folder_id: string | null;
        }
      | undefined;

    if (!entry) {
      res.status(404).json({ error: 'Trash item not found.' });
      return;
    }
    if (entry.owner_id !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const now = new Date().toISOString();
    let restoredName = entry.original_name;
    let conflictRenamed = false;

    vdb.tx(() => {
      if (entry.item_type === 'file') {
        let destFolder: string | null = entry.original_folder_id;
        if (destFolder) {
          const folderExists = vdb.db
            .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
            .get(destFolder, entry.owner_id);
          if (!folderExists) destFolder = null;
        }

        // Check for filename collision at destination; append timestamp suffix rather than silently overwriting
        const existing = destFolder
          ? vdb.db
              .prepare('SELECT id FROM files WHERE owner_id = ? AND folder_id = ? AND original_name = ? AND is_trashed = 0')
              .get(entry.owner_id, destFolder, restoredName)
          : vdb.db
              .prepare('SELECT id FROM files WHERE owner_id = ? AND folder_id IS NULL AND original_name = ? AND is_trashed = 0')
              .get(entry.owner_id, restoredName);

        if (existing) {
          const dot = restoredName.lastIndexOf('.');
          const suffix = ` (restored ${new Date().toISOString().slice(11, 19).replace(/:/g, '-')})`;
          restoredName = dot > 0 ? `${restoredName.slice(0, dot)}${suffix}${restoredName.slice(dot)}` : `${restoredName}${suffix}`;
          conflictRenamed = true;
        }

        vdb.db
          .prepare('UPDATE files SET is_trashed = 0, trashed_at = NULL, folder_id = ?, original_name = ?, updated_at = ? WHERE id = ?')
          .run(destFolder, restoredName, now, entry.item_id);
      } else {
        let destParent: string | null = entry.original_folder_id;
        if (destParent) {
          const parentExists = vdb.db
            .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
            .get(destParent, entry.owner_id);
          if (!parentExists) destParent = null;
        }
        vdb.db
          .prepare('UPDATE folders SET is_trashed = 0, trashed_at = NULL, parent_id = ?, updated_at = ? WHERE id = ?')
          .run(destParent, now, entry.item_id);
        vdb.db
          .prepare('UPDATE files SET is_trashed = 0, trashed_at = NULL, updated_at = ? WHERE owner_id = ? AND folder_id = ?')
          .run(now, entry.owner_id, entry.item_id);
      }
      vdb.db.prepare('DELETE FROM trash_items WHERE id = ?').run(entry.id);
    });

    res.json({ ok: true, restoredName, conflictRenamed });
  });

  // Permanently delete single trashed item
  router.delete('/:trashId', (req, res) => {
    const entry = vdb.db
      .prepare('SELECT * FROM trash_items WHERE id = ?')
      .get(req.params.trashId) as
      | { id: string; owner_id: string; item_type: 'file' | 'folder'; item_id: string; original_name: string }
      | undefined;

    if (!entry) {
      res.status(404).json({ error: 'Trash item not found.' });
      return;
    }
    if (entry.owner_id !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    if (entry.item_type === 'file') {
      const f = vdb.db
        .prepare('SELECT id, owner_id, storage_key FROM files WHERE id = ?')
        .get(entry.item_id) as { id: string; owner_id: string; storage_key: string } | undefined;
      if (f) {
        unlinkFileArtifacts(f.id, f.owner_id, f.storage_key);
        vdb.db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
      }
    } else {
      const files = vdb.db
        .prepare('SELECT id, owner_id, storage_key FROM files WHERE owner_id = ? AND folder_id = ? AND is_trashed = 1')
        .all(entry.owner_id, entry.item_id) as Array<{ id: string; owner_id: string; storage_key: string }>;
      for (const f of files) {
        unlinkFileArtifacts(f.id, f.owner_id, f.storage_key);
        vdb.db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
      }
      vdb.db.prepare('DELETE FROM folders WHERE id = ?').run(entry.item_id);
    }

    vdb.db.prepare('DELETE FROM trash_items WHERE id = ?').run(entry.id);
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'trash_item_permanently_deleted',
      targetType: entry.item_type,
      targetId: entry.item_id,
      details: { originalName: entry.original_name },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // Empty current user's trash
  router.delete('/', (req, res) => {
    const uid = req.user!.id;
    const files = vdb.db
      .prepare('SELECT id, owner_id, storage_key FROM files WHERE owner_id = ? AND is_trashed = 1')
      .all(uid) as Array<{ id: string; owner_id: string; storage_key: string }>;
    for (const f of files) {
      unlinkFileArtifacts(f.id, f.owner_id, f.storage_key);
    }
    vdb.tx(() => {
      vdb.db.prepare('DELETE FROM files WHERE owner_id = ? AND is_trashed = 1').run(uid);
      vdb.db.prepare('DELETE FROM folders WHERE owner_id = ? AND is_trashed = 1').run(uid);
      vdb.db.prepare('DELETE FROM trash_items WHERE owner_id = ?').run(uid);
    });
    writeAuditLog(vdb, {
      actorUserId: uid,
      actorUsername: req.user!.username,
      action: 'trash_emptied',
      targetType: 'user',
      targetId: uid,
      details: { deletedCount: files.length },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true, deletedFiles: files.length });
  });

  return router;
}
