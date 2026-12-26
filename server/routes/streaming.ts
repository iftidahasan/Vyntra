import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { TranscodeManager } from '../media.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import type { SystemMonitor } from '../monitoring.ts';
import { newId, resolveSafePath, signTicket, writeAuditLog } from '../security.ts';
import { userFilePath } from '../storage.ts';

function srtToVtt(srt: string): string {
  const cleaned = srt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const converted = cleaned.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}\n`;
}

export function createStreamingRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>,
  transcodes: TranscodeManager,
  monitor: SystemMonitor
): Router {
  const router = Router();

  function canAccessOwner(user: { id: string; role: 'admin' | 'user' }, ownerId: string): boolean {
    return ownerId === user.id || user.role === 'admin';
  }

  // Issue short-lived HMAC-signed ticket bound to active session + specific file + purpose
  router.post('/ticket', mw.requireAuth, (req, res) => {
    const fileId = String(req.body?.fileId || '');
    const purpose = String(req.body?.purpose || 'stream') as
      | 'stream'
      | 'download'
      | 'thumb'
      | 'cover'
      | 'subtitle'
      | 'hls'
      | 'monitor';

    if (!['stream', 'download', 'thumb', 'cover', 'subtitle', 'hls', 'monitor'].includes(purpose)) {
      res.status(400).json({ error: 'Invalid ticket purpose.' });
      return;
    }

    if (purpose === 'monitor') {
      if (req.user!.role !== 'admin') {
        res.status(403).json({ error: 'Administrator privileges required.' });
        return;
      }
      const ticket = signTicket(
        { uid: req.user!.id, sid: req.user!.session_id, fid: 'monitor', purpose: 'monitor', exp: Date.now() + 2 * 3600_000 },
        cfg.sessionSecret
      );
      res.json({ ticket, expiresInSeconds: 7200 });
      return;
    }

    if (!fileId) {
      res.status(400).json({ error: 'fileId is required.' });
      return;
    }

    // Check file ownership strictly (or subtitle owner if subtitle purpose)
    let ownerId: string | null = null;
    if (purpose === 'subtitle') {
      const sub = vdb.db.prepare('SELECT owner_id FROM subtitles WHERE id = ?').get(fileId) as { owner_id: string } | undefined;
      ownerId = sub?.owner_id ?? null;
    } else if (purpose === 'hls') {
      const job = vdb.db.prepare('SELECT owner_id FROM transcoding_jobs WHERE id = ?').get(fileId) as { owner_id: string } | undefined;
      ownerId = job?.owner_id ?? null;
    } else {
      const file = vdb.db.prepare('SELECT owner_id FROM files WHERE id = ?').get(fileId) as { owner_id: string } | undefined;
      ownerId = file?.owner_id ?? null;
    }

    if (!ownerId) {
      res.status(404).json({ error: 'Resource not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, ownerId)) {
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'ticket_idor_denied',
        targetType: purpose,
        targetId: fileId,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const ticket = signTicket(
      { uid: req.user!.id, sid: req.user!.session_id, fid: fileId, purpose, exp: Date.now() + 2 * 3600_000 },
      cfg.sessionSecret
    );
    res.json({ ticket, expiresInSeconds: 7200 });
  });

  // Direct Original Quality Streaming with full HTTP 206 Range request support (no full-file RAM buffering)
  router.get('/direct/:id', (req, res) => {
    const user = mw.verifyScopedTicket(req, 'stream', req.params.id);
    if (!user) {
      res.status(401).json({ error: 'Authentication required for streaming.' });
      return;
    }

    const file = vdb.db
      .prepare('SELECT id, owner_id, storage_key, mime_type, size_bytes, is_trashed FROM files WHERE id = ?')
      .get(req.params.id) as
      | { id: string; owner_id: string; storage_key: string; mime_type: string; size_bytes: number; is_trashed: number }
      | undefined;

    if (!file || file.is_trashed === 1) {
      res.status(404).json({ error: 'Media file not found.' });
      return;
    }
    if (!canAccessOwner(user, file.owner_id)) {
      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'stream_idor_denied',
        targetType: 'file',
        targetId: file.id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const filePath = userFilePath(cfg, file.owner_id, file.storage_key);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media binary missing from storage.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const contentType = file.mime_type || 'application/octet-stream';

    // Track streaming session lightly
    const nowIso = new Date().toISOString();
    const streamSessionId = `${user.session_id}:${file.id}`;
    const existingStream = vdb.db
      .prepare('SELECT id FROM streaming_sessions WHERE id = ?')
      .get(streamSessionId);
    if (existingStream) {
      vdb.db.prepare('UPDATE streaming_sessions SET last_active_at = ?, ended_at = NULL WHERE id = ?').run(nowIso, streamSessionId);
    } else {
      vdb.db
        .prepare(
          `INSERT INTO streaming_sessions (id, user_id, file_id, mode, bytes_served, started_at, last_active_at)
           VALUES (?, ?, ?, 'direct', 0, ?, ?)`
        )
        .run(streamSessionId, user.id, file.id, nowIso, nowIso);
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      let start = match[1] ? Number(match[1]) : 0;
      let end = match[2] ? Number(match[2]) : total - 1;
      if (!match[1] && match[2]) {
        start = Math.max(0, total - Number(match[2]));
        end = total - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      end = Math.min(end, total - 1);
      const chunkLength = end - start + 1;

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunkLength));

      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('data', (chunk) => {
        monitor.recordStreamBytes(streamSessionId, chunk.length);
      });
      stream.on('end', () => {
        vdb.db
          .prepare('UPDATE streaming_sessions SET bytes_served = bytes_served + ?, last_active_at = ? WHERE id = ?')
          .run(chunkLength, new Date().toISOString(), streamSessionId);
      });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
    } else {
      res.status(200);
      res.setHeader('Content-Length', String(total));
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => {
        monitor.recordStreamBytes(streamSessionId, chunk.length);
      });
      stream.on('end', () => {
        vdb.db
          .prepare('UPDATE streaming_sessions SET bytes_served = bytes_served + ?, last_active_at = ? WHERE id = ?')
          .run(total, new Date().toISOString(), streamSessionId);
      });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
    }
  });

  // Thumbnail & cover artwork endpoint
  router.get('/thumb/:id', (req, res) => {
    const user = mw.verifyScopedTicket(req, 'thumb', req.params.id);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const row = vdb.db
      .prepare(
        `SELECT f.owner_id, m.thumbnail_key, m.cover_key
         FROM files f LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE f.id = ?`
      )
      .get(req.params.id) as { owner_id: string; thumbnail_key: string | null; cover_key: string | null } | undefined;
    if (!row) {
      res.status(404).end();
      return;
    }
    if (!canAccessOwner(user, row.owner_id)) {
      res.status(403).end();
      return;
    }
    const key = row.thumbnail_key || row.cover_key;
    if (!key) {
      res.status(404).end();
      return;
    }
    const target = resolveSafePath(cfg.thumbnailsDir, key);
    if (!fs.existsSync(target)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    fs.createReadStream(target).pipe(res);
  });

  // Serve external subtitle file (auto-converts SRT -> VTT for native HTML5 <track>)
  router.get('/subtitle/:subId', (req, res) => {
    const user = mw.verifyScopedTicket(req, 'subtitle', req.params.subId);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const sub = vdb.db
      .prepare('SELECT id, owner_id, format, storage_key FROM subtitles WHERE id = ?')
      .get(req.params.subId) as { id: string; owner_id: string; format: 'vtt' | 'srt'; storage_key: string } | undefined;
    if (!sub) {
      res.status(404).end();
      return;
    }
    if (!canAccessOwner(user, sub.owner_id)) {
      res.status(403).end();
      return;
    }
    const target = resolveSafePath(cfg.subtitlesDir, sub.storage_key);
    if (!fs.existsSync(target)) {
      res.status(404).end();
      return;
    }
    const raw = fs.readFileSync(target, 'utf8');
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(sub.format === 'srt' ? srtToVtt(raw) : raw);
  });

  // Optional Adaptive HLS Transcoding Jobs (NEVER automatic on upload!)
  router.post('/transcode', mw.requireAuth, async (req, res, next) => {
    try {
      const fileId = String(req.body?.fileId || '');
      const profile = String(req.body?.profile || '720p') as '480p' | '720p' | '1080p' | 'audio_mp3';
      if (!['480p', '720p', '1080p', 'audio_mp3'].includes(profile)) {
        res.status(400).json({ error: 'Invalid transcoding profile.' });
        return;
      }

      const file = vdb.db
        .prepare(
          `SELECT f.id, f.owner_id, f.storage_key, f.is_trashed, m.duration_seconds
           FROM files f LEFT JOIN media_metadata m ON m.file_id = f.id
           WHERE f.id = ?`
        )
        .get(fileId) as { id: string; owner_id: string; storage_key: string; is_trashed: number; duration_seconds: number | null } | undefined;

      if (!file || file.is_trashed === 1) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      if (!canAccessOwner(req.user!, file.owner_id)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const sourcePath = userFilePath(cfg, file.owner_id, file.storage_key);
      if (!fs.existsSync(sourcePath)) {
        res.status(404).json({ error: 'Original file missing on disk.' });
        return;
      }

      const job = await transcodes.enqueue(file.owner_id, file.id, sourcePath, profile, file.duration_seconds);
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'transcode_started',
        targetType: 'file',
        targetId: file.id,
        details: { jobId: job.id, profile, encoder: job.encoder },
        ipAddress: req.clientIp,
      });
      res.status(202).json({ job });
    } catch (err) {
      if (err instanceof Error && err.message.includes('Maximum concurrent')) {
        res.status(429).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/transcode', mw.requireAuth, (req, res) => {
    const rows =
      req.user!.role === 'admin'
        ? vdb.db
            .prepare(
              `SELECT j.*, f.original_name, u.username
               FROM transcoding_jobs j
               JOIN files f ON f.id = j.file_id
               JOIN users u ON u.id = j.owner_id
               ORDER BY j.created_at DESC LIMIT 50`
            )
            .all()
        : vdb.db
            .prepare(
              `SELECT j.*, f.original_name
               FROM transcoding_jobs j
               JOIN files f ON f.id = j.file_id
               WHERE j.owner_id = ?
               ORDER BY j.created_at DESC LIMIT 50`
            )
            .all(req.user!.id);
    res.json({ jobs: rows });
  });

  router.delete('/transcode/:jobId', mw.requireAuth, (req, res) => {
    const job = vdb.db
      .prepare('SELECT id, owner_id FROM transcoding_jobs WHERE id = ?')
      .get(req.params.jobId) as { id: string; owner_id: string } | undefined;
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, job.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const mode = req.query.cleanup === 'true';
    if (mode) {
      transcodes.removeJobOutput(job.id);
    } else {
      transcodes.cancel(job.id);
    }
    res.json({ ok: true });
  });

  // Serve generated HLS manifest/segments (or transcoded MP3) with scoped ticket
  router.get('/hls/:jobId/:segment', (req, res) => {
    const user = mw.verifyScopedTicket(req, 'hls', req.params.jobId);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const job = vdb.db
      .prepare('SELECT id, owner_id, output_key, status FROM transcoding_jobs WHERE id = ?')
      .get(req.params.jobId) as { id: string; owner_id: string; output_key: string | null; status: string } | undefined;
    if (!job || !job.output_key || job.status !== 'completed') {
      res.status(404).json({ error: 'Transcoded output unavailable.' });
      return;
    }
    if (!canAccessOwner(user, job.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const safeSeg = path.basename(req.params.segment);
    if (!/^[a-zA-Z0-9._-]+$/.test(safeSeg)) {
      res.status(400).json({ error: 'Invalid segment name.' });
      return;
    }
    const target = resolveSafePath(resolveSafePath(cfg.transcodedDir, job.output_key), safeSeg);
    if (!fs.existsSync(target)) {
      res.status(404).end();
      return;
    }
    if (safeSeg.endsWith('.m3u8')) {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      // Rewrite segment lines to include the ticket query param
      const ticket = encodeURIComponent(String(req.query.ticket || ''));
      const raw = fs.readFileSync(target, 'utf8');
      const rewritten = raw
        .split('\n')
        .map((line) => (line.trim() && !line.startsWith('#') ? `${line.trim()}?ticket=${ticket}` : line))
        .join('\n');
      res.send(rewritten);
      return;
    }
    if (safeSeg.endsWith('.ts')) {
      res.setHeader('Content-Type', 'video/mp2t');
    } else if (safeSeg.endsWith('.mp3')) {
      res.setHeader('Content-Type', 'audio/mpeg');
    }
    fs.createReadStream(target).pipe(res);
  });

  // Notify player closed streaming session
  router.post('/end', mw.requireAuth, (req, res) => {
    const fileId = String(req.body?.fileId || '');
    const id = `${req.user!.session_id}:${fileId}`;
    vdb.db.prepare('UPDATE streaming_sessions SET ended_at = ? WHERE id = ? AND user_id = ?').run(new Date().toISOString(), id, req.user!.id);
    res.json({ ok: true, id: newId() });
  });

  return router;
}
