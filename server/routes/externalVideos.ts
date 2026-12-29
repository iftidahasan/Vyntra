import crypto from 'node:crypto';
import { Router } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import {
  buildYouTubeUrls,
  isValidExternalVideoCategory,
  parseStartSeconds,
  parseYouTubeSource,
  type ExternalVideoCategory,
} from '../externalVideos.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { writeAuditLog } from '../security.ts';

interface ExternalVideoRow {
  id: string;
  owner_id: string;
  owner_name?: string;
  provider: 'youtube';
  video_id: string;
  canonical_url: string;
  embed_url: string;
  thumbnail_url: string;
  title: string;
  notes: string;
  category: ExternalVideoCategory;
  start_seconds: number;
  is_favorite: number;
  is_shared: number;
  created_at: string;
  updated_at: string;
}

const SELECT_WITH_OWNER = `
  SELECT
    ev.id,
    ev.owner_id,
    u.display_name AS owner_name,
    ev.provider,
    ev.video_id,
    ev.canonical_url,
    ev.embed_url,
    ev.thumbnail_url,
    ev.title,
    ev.notes,
    ev.category,
    ev.start_seconds,
    ev.is_favorite,
    ev.is_shared,
    ev.created_at,
    ev.updated_at
  FROM external_videos ev
  JOIN users u ON u.id = ev.owner_id
`;

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

export function createExternalVideosRouter(
  vdb: VyntraDB,
  _cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  router.use(mw.requireAuth);

  // List external YouTube video sources visible to the signed-in user
  router.get('/', (req, res) => {
    const user = req.user!;
    const isAdmin = user.role === 'admin';
    const scopeRaw = typeof req.query.scope === 'string' ? req.query.scope : 'all';
    const scope = scopeRaw === 'mine' || scopeRaw === 'shared' ? scopeRaw : 'all';
    const categoryRaw = typeof req.query.category === 'string' ? req.query.category : '';
    const favoritesOnly = req.query.favorites === '1' || req.query.favorites === 'true';
    const qRaw = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (scope === 'mine') {
      where.push('ev.owner_id = ?');
      params.push(user.id);
    } else if (scope === 'shared') {
      where.push('ev.is_shared = 1');
    } else if (!isAdmin) {
      where.push('(ev.owner_id = ? OR ev.is_shared = 1)');
      params.push(user.id);
    }

    if (categoryRaw && categoryRaw !== 'all') {
      if (!isValidExternalVideoCategory(categoryRaw)) {
        res.status(400).json({ error: 'Invalid category filter.' });
        return;
      }
      where.push('ev.category = ?');
      params.push(categoryRaw);
    }

    if (favoritesOnly) {
      where.push('ev.is_favorite = 1');
    }

    if (qRaw) {
      const pattern = `%${escapeLike(qRaw)}%`;
      where.push(`(ev.title LIKE ? ESCAPE '\\' OR ev.notes LIKE ? ESCAPE '\\' OR ev.video_id LIKE ? ESCAPE '\\')`);
      params.push(pattern, pattern, pattern);
    }

    const sql = `${SELECT_WITH_OWNER}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ev.created_at DESC LIMIT 500`;
    const items = vdb.db.prepare(sql).all(...params) as unknown as ExternalVideoRow[];
    res.json({ items });
  });

  // Add a validated YouTube link or pasted Share -> Embed iframe snippet
  router.post('/', (req, res) => {
    const user = req.user!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawUrl = typeof body.url === 'string' ? body.url : '';
    const parsed = parseYouTubeSource(rawUrl);

    if (!parsed) {
      res.status(400).json({
        error: 'Please enter a valid YouTube video URL or YouTube Share → Embed iframe snippet.',
      });
      return;
    }

    const duplicate = vdb.db
      .prepare('SELECT id FROM external_videos WHERE owner_id = ? AND provider = ? AND video_id = ?')
      .get(user.id, parsed.provider, parsed.videoId) as { id: string } | undefined;

    if (duplicate) {
      res.status(409).json({ error: 'This YouTube video is already saved in your library.' });
      return;
    }

    const hasExplicitStart =
      body.startSeconds !== undefined && body.startSeconds !== null && String(body.startSeconds).trim() !== '';
    const startSeconds = hasExplicitStart
      ? parseStartSeconds(body.startSeconds as string | number)
      : parsed.startSeconds;

    const { canonicalUrl, embedUrl, thumbnailUrl } = buildYouTubeUrls(parsed.videoId, startSeconds);
    const title = sanitizeText(body.title, 200) || `YouTube Video (${parsed.videoId})`;
    const notes = sanitizeText(body.notes, 2000);
    const category: ExternalVideoCategory = isValidExternalVideoCategory(body.category) ? body.category : 'other';
    const isShared = user.role === 'admin' && Boolean(body.isShared) ? 1 : 0;
    const isFavorite = body.isFavorite ? 1 : 0;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    vdb.db
      .prepare(
        `INSERT INTO external_videos (
          id, owner_id, provider, video_id, canonical_url, embed_url, thumbnail_url,
          title, notes, category, start_seconds, is_favorite, is_shared, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        user.id,
        parsed.provider,
        parsed.videoId,
        canonicalUrl,
        embedUrl,
        thumbnailUrl,
        title,
        notes,
        category,
        startSeconds,
        isFavorite,
        isShared,
        now,
        now
      );

    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'external_video_added',
      targetType: 'external_video',
      targetId: id,
      details: { provider: parsed.provider, videoId: parsed.videoId, category, isShared: Boolean(isShared) },
      ipAddress: req.clientIp,
    });

    const item = vdb.db
      .prepare(`${SELECT_WITH_OWNER} WHERE ev.id = ?`)
      .get(id) as unknown as ExternalVideoRow;

    res.status(201).json({ item });
  });

  // Update metadata, start time, favorite flag, or YouTube source (owner or admin only)
  router.patch('/:id', (req, res) => {
    const user = req.user!;
    const existing = vdb.db
      .prepare('SELECT * FROM external_videos WHERE id = ?')
      .get(req.params.id) as unknown as ExternalVideoRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'External video not found.' });
      return;
    }

    if (existing.owner_id !== user.id && user.role !== 'admin') {
      res.status(403).json({ error: 'You do not have permission to edit this video.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    let videoId = existing.video_id;
    let startSeconds = existing.start_seconds;

    if (typeof body.url === 'string' && body.url.trim() !== '') {
      const parsed = parseYouTubeSource(body.url);
      if (!parsed) {
        res.status(400).json({
          error: 'Please enter a valid YouTube video URL or YouTube Share → Embed iframe snippet.',
        });
        return;
      }
      if (parsed.videoId !== existing.video_id) {
        const dup = vdb.db
          .prepare('SELECT id FROM external_videos WHERE owner_id = ? AND provider = ? AND video_id = ? AND id != ?')
          .get(existing.owner_id, parsed.provider, parsed.videoId, existing.id);
        if (dup) {
          res.status(409).json({ error: 'Another saved entry already uses this YouTube video.' });
          return;
        }
      }
      videoId = parsed.videoId;
      startSeconds = parsed.startSeconds;
    }

    if (body.startSeconds !== undefined) {
      startSeconds =
        body.startSeconds === null || String(body.startSeconds).trim() === ''
          ? 0
          : parseStartSeconds(body.startSeconds as string | number);
    }

    const title = body.title !== undefined ? sanitizeText(body.title, 200) || `YouTube Video (${videoId})` : existing.title;
    const notes = body.notes !== undefined ? sanitizeText(body.notes, 2000) : existing.notes;
    const category: ExternalVideoCategory =
      body.category !== undefined
        ? isValidExternalVideoCategory(body.category)
          ? body.category
          : existing.category
        : existing.category;
    const isFavorite = body.isFavorite !== undefined ? (body.isFavorite ? 1 : 0) : existing.is_favorite;
    const isShared =
      user.role === 'admin' && body.isShared !== undefined ? (body.isShared ? 1 : 0) : existing.is_shared;

    const { canonicalUrl, embedUrl, thumbnailUrl } = buildYouTubeUrls(videoId, startSeconds);
    const now = new Date().toISOString();

    vdb.db
      .prepare(
        `UPDATE external_videos
         SET video_id = ?, canonical_url = ?, embed_url = ?, thumbnail_url = ?,
             title = ?, notes = ?, category = ?, start_seconds = ?,
             is_favorite = ?, is_shared = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        videoId,
        canonicalUrl,
        embedUrl,
        thumbnailUrl,
        title,
        notes,
        category,
        startSeconds,
        isFavorite,
        isShared,
        now,
        existing.id
      );

    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'external_video_updated',
      targetType: 'external_video',
      targetId: existing.id,
      details: { videoId, category, isShared: Boolean(isShared), isFavorite: Boolean(isFavorite) },
      ipAddress: req.clientIp,
    });

    const item = vdb.db
      .prepare(`${SELECT_WITH_OWNER} WHERE ev.id = ?`)
      .get(existing.id) as unknown as ExternalVideoRow;

    res.json({ item });
  });

  // Delete an external video reference (owner or admin only)
  router.delete('/:id', (req, res) => {
    const user = req.user!;
    const existing = vdb.db
      .prepare('SELECT id, owner_id, video_id, title FROM external_videos WHERE id = ?')
      .get(req.params.id) as { id: string; owner_id: string; video_id: string; title: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'External video not found.' });
      return;
    }

    if (existing.owner_id !== user.id && user.role !== 'admin') {
      res.status(403).json({ error: 'You do not have permission to delete this video.' });
      return;
    }

    vdb.db.prepare('DELETE FROM external_videos WHERE id = ?').run(existing.id);

    writeAuditLog(vdb, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'external_video_deleted',
      targetType: 'external_video',
      targetId: existing.id,
      details: { videoId: existing.video_id, title: existing.title },
      ipAddress: req.clientIp,
    });

    res.json({ ok: true });
  });

  return router;
}
