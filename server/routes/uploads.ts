import express, { Router } from 'express';
import fs from 'node:fs';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import { extractAndSaveMetadata } from '../media.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { newId, resolveSafePath, sanitizeDisplayName, writeAuditLog } from '../security.ts';
import { detectCategory, getDiskSpace, getUserQuotaSummary, guessMimeType, sha256File, userFilePath } from '../storage.ts';

export function createUploadsRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  router.use(mw.requireAuth);

  // List active uploads for the authenticated user
  router.get('/active', (req, res) => {
    const rows = vdb.db
      .prepare(
        `SELECT id, filename, total_size_bytes, received_bytes, chunk_size_bytes, total_chunks, received_chunks_json, status, created_at, updated_at
         FROM upload_sessions WHERE owner_id = ? AND status = 'active' ORDER BY created_at DESC`
      )
      .all(req.user!.id);
    res.json({ uploads: rows });
  });

  // Step 1: Initialize chunked upload + atomically reserve quota & check real disk space
  router.post('/init', (req, res) => {
    const rawName = String(req.body?.filename || '');
    const filename = sanitizeDisplayName(rawName);
    const totalSize = Number(req.body?.totalSizeBytes);
    const folderId = req.body?.folderId && req.body.folderId !== 'root' ? String(req.body.folderId) : null;
    const categoryOverride = typeof req.body?.category === 'string' ? req.body.category : null;
    const seriesName = typeof req.body?.seriesName === 'string' ? req.body.seriesName.trim().slice(0, 120) || null : null;
    const seasonNumber = Number.isFinite(Number(req.body?.seasonNumber)) ? Number(req.body.seasonNumber) : null;
    const episodeNumber = Number.isFinite(Number(req.body?.episodeNumber)) ? Number(req.body.episodeNumber) : null;
    const mimeType = guessMimeType(filename, typeof req.body?.mimeType === 'string' ? req.body.mimeType : undefined);

    if (!Number.isFinite(totalSize) || totalSize < 0) {
      res.status(400).json({ error: 'Invalid file size.' });
      return;
    }

    if (folderId) {
      const f = vdb.db
        .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
        .get(folderId, req.user!.id);
      if (!f) {
        res.status(404).json({ error: 'Target folder not found.' });
        return;
      }
    }

    const chunkSize = cfg.uploadChunkBytes;
    const totalChunks = Math.max(1, Math.ceil(totalSize / chunkSize));
    const sessionId = newId();
    const tempKey = `${sessionId}.part`;

    // Real physical disk capacity check
    const disk = getDiskSpace(cfg.storageDir);
    const minFree = vdb.getIntSetting('min_free_disk_bytes', cfg.minFreeDiskBytes);
    if (disk.totalBytes > 0 && disk.availableBytes - totalSize < minFree) {
      res.status(507).json({ error: 'Insufficient physical disk space on the server.' });
      return;
    }

    try {
      const quotaAfter = vdb.tx(() => {
        const quota = getUserQuotaSummary(vdb, req.user!.id, cfg.defaultQuotaBytes);
        if (totalSize > quota.remainingBytes) {
          throw new Error('QUOTA_EXCEEDED');
        }
        const now = new Date();
        const expires = new Date(now.getTime() + 6 * 3600_000);
        vdb.db
          .prepare(
            `INSERT INTO upload_sessions (
               id, owner_id, folder_id, filename, mime_type, category_override, series_name, season_number, episode_number,
               total_size_bytes, received_bytes, chunk_size_bytes, total_chunks, received_chunks_json, temp_key, status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', ?, 'active', ?, ?)`
          )
          .run(
            sessionId,
            req.user!.id,
            folderId,
            filename,
            mimeType,
            categoryOverride,
            seriesName,
            seasonNumber,
            episodeNumber,
            Math.round(totalSize),
            chunkSize,
            totalChunks,
            tempKey,
            now.toISOString(),
            now.toISOString()
          );
        vdb.db
          .prepare(
            `INSERT INTO storage_reservations (id, user_id, upload_session_id, reserved_bytes, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(newId(), req.user!.id, sessionId, Math.round(totalSize), now.toISOString(), expires.toISOString());

        return getUserQuotaSummary(vdb, req.user!.id, cfg.defaultQuotaBytes);
      });

      const tempPath = resolveSafePath(cfg.tempDir, tempKey);
      fs.closeSync(fs.openSync(tempPath, 'w', 0o640));

      res.status(201).json({
        uploadId: sessionId,
        chunkSizeBytes: chunkSize,
        totalChunks,
        filename,
        quota: quotaAfter,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'QUOTA_EXCEEDED') {
        res.status(413).json({ error: 'Upload exceeds your available storage quota.' });
        return;
      }
      throw err;
    }
  });

  // Step 2: Upload a raw binary chunk at exact offset
  router.put(
    '/:id/chunk/:index',
    express.raw({ type: '*/*', limit: '35mb' }),
    (req, res) => {
      const uploadId = req.params.id;
      const chunkIndex = Number(req.params.index);
      const session = vdb.db
        .prepare('SELECT * FROM upload_sessions WHERE id = ?')
        .get(uploadId) as
        | {
            id: string;
            owner_id: string;
            total_size_bytes: number;
            chunk_size_bytes: number;
            total_chunks: number;
            received_chunks_json: string;
            temp_key: string;
            status: string;
          }
        | undefined;

      if (!session) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (session.owner_id !== req.user!.id && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      if (session.status !== 'active') {
        res.status(409).json({ error: `Upload session is ${session.status}.` });
        return;
      }
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.total_chunks) {
        res.status(400).json({ error: 'Invalid chunk index.' });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const offset = chunkIndex * session.chunk_size_bytes;
      if (offset + buf.length > session.total_size_bytes) {
        res.status(400).json({ error: 'Chunk exceeds reserved file size.' });
        return;
      }

      const tempPath = resolveSafePath(cfg.tempDir, session.temp_key);
      const fd = fs.openSync(tempPath, 'r+');
      try {
        fs.writeSync(fd, buf, 0, buf.length, offset);
      } finally {
        fs.closeSync(fd);
      }

      const chunks = new Set<number>(JSON.parse(session.received_chunks_json || '[]') as number[]);
      chunks.add(chunkIndex);
      const actualSize = fs.statSync(tempPath).size;

      vdb.db
        .prepare('UPDATE upload_sessions SET received_bytes = ?, received_chunks_json = ?, updated_at = ? WHERE id = ?')
        .run(actualSize, JSON.stringify([...chunks].sort((a, b) => a - b)), new Date().toISOString(), uploadId);

      res.json({
        uploadId,
        chunkIndex,
        receivedChunks: chunks.size,
        totalChunks: session.total_chunks,
        receivedBytes: actualSize,
      });
    }
  );

  // Step 3: Finalize upload, move to user isolated folder, release reservation, kick off FFprobe
  router.post('/:id/complete', async (req, res, next) => {
    try {
      const uploadId = req.params.id;
      const session = vdb.db
        .prepare('SELECT * FROM upload_sessions WHERE id = ?')
        .get(uploadId) as
        | {
            id: string;
            owner_id: string;
            folder_id: string | null;
            filename: string;
            mime_type: string;
            category_override: string | null;
            series_name: string | null;
            season_number: number | null;
            episode_number: number | null;
            total_size_bytes: number;
            total_chunks: number;
            received_chunks_json: string;
            temp_key: string;
            status: string;
          }
        | undefined;

      if (!session) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }
      if (session.owner_id !== req.user!.id && req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      if (session.status !== 'active') {
        res.status(409).json({ error: `Upload session is already ${session.status}.` });
        return;
      }

      const chunks = JSON.parse(session.received_chunks_json || '[]') as number[];
      if (chunks.length < session.total_chunks) {
        res.status(400).json({ error: `Incomplete upload: received ${chunks.length} of ${session.total_chunks} chunks.` });
        return;
      }

      const tempPath = resolveSafePath(cfg.tempDir, session.temp_key);
      if (!fs.existsSync(tempPath)) {
        vdb.tx(() => {
          vdb.db.prepare("UPDATE upload_sessions SET status = 'failed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), uploadId);
          vdb.db.prepare('DELETE FROM storage_reservations WHERE upload_session_id = ?').run(uploadId);
        });
        res.status(404).json({ error: 'Temporary upload file not found.' });
        return;
      }

      const stat = fs.statSync(tempPath);
      const storageKey = newId();
      const fileId = newId();
      const destPath = userFilePath(cfg, session.owner_id, storageKey);
      fs.renameSync(tempPath, destPath);

      const sha = await sha256File(destPath);
      const category = detectCategory(session.filename, session.mime_type, session.category_override);
      const now = new Date().toISOString();

      vdb.tx(() => {
        vdb.db
          .prepare(
            `INSERT INTO files (
               id, owner_id, folder_id, original_name, storage_key, mime_type, category, size_bytes, sha256,
               series_name, season_number, episode_number, is_trashed, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            fileId,
            session.owner_id,
            session.folder_id,
            session.filename,
            storageKey,
            session.mime_type,
            category,
            stat.size,
            sha,
            session.series_name,
            session.season_number,
            session.episode_number,
            now,
            now
          );
        vdb.db.prepare("UPDATE upload_sessions SET status = 'completed', received_bytes = ?, updated_at = ? WHERE id = ?").run(stat.size, now, uploadId);
        vdb.db.prepare('DELETE FROM storage_reservations WHERE upload_session_id = ?').run(uploadId);
      });

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'file_uploaded',
        targetType: 'file',
        targetId: fileId,
        details: { filename: session.filename, sizeBytes: stat.size, category },
        ipAddress: req.clientIp,
      });

      // Extract metadata & thumbnail asynchronously without blocking the upload response
      // (original file stays untouched and immediately accessible even if extraction fails)
      if (['video', 'movie', 'tv', 'audio', 'image'].includes(category)) {
        void extractAndSaveMetadata(vdb, cfg, fileId, destPath, category);
      }

      res.status(201).json({
        file: {
          id: fileId,
          owner_id: session.owner_id,
          folder_id: session.folder_id,
          original_name: session.filename,
          mime_type: session.mime_type,
          category,
          size_bytes: stat.size,
          sha256: sha,
          created_at: now,
        },
        quota: getUserQuotaSummary(vdb, session.owner_id, cfg.defaultQuotaBytes),
      });
    } catch (err) {
      next(err);
    }
  });

  // Step 4: Cancel upload & immediately release quota reservation + delete temp file
  router.delete('/:id', (req, res) => {
    const uploadId = req.params.id;
    const session = vdb.db
      .prepare('SELECT id, owner_id, temp_key, status FROM upload_sessions WHERE id = ?')
      .get(uploadId) as { id: string; owner_id: string; temp_key: string; status: string } | undefined;
    if (!session) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    if (session.owner_id !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      const tempPath = resolveSafePath(cfg.tempDir, session.temp_key);
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
    vdb.tx(() => {
      vdb.db.prepare("UPDATE upload_sessions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(new Date().toISOString(), uploadId);
      vdb.db.prepare('DELETE FROM storage_reservations WHERE upload_session_id = ?').run(uploadId);
    });
    res.json({ ok: true, quota: getUserQuotaSummary(vdb, session.owner_id, cfg.defaultQuotaBytes) });
  });

  return router;
}
