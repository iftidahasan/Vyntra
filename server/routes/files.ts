import fs from 'node:fs';
import { Router } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { contentDispositionAttachment, newId, resolveSafePath, sanitizeDisplayName, writeAuditLog } from '../security.ts';
import { buildFolderPathLabel, getDiskSpace, getUserQuotaSummary, userFilePath } from '../storage.ts';

export function createFilesRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();

  function canAccessOwner(user: { id: string; role: 'admin' | 'user' }, ownerId: string): boolean {
    return ownerId === user.id || user.role === 'admin';
  }

  // List folders & files in a folder (or search across own space)
  router.get('/', mw.requireAuth, (req, res) => {
    const ownerId =
      req.user!.role === 'admin' && typeof req.query.ownerId === 'string' && req.query.ownerId.trim()
        ? req.query.ownerId.trim()
        : req.user!.id;

    const folderIdRaw = typeof req.query.folderId === 'string' ? req.query.folderId.trim() : '';
    const folderId = folderIdRaw && folderIdRaw !== 'root' ? folderIdRaw : null;
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort : 'date';
    const sortDir = req.query.dir === 'asc' ? 'ASC' : 'DESC';

    const sortColumnMap: Record<string, string> = {
      name: 'f.original_name COLLATE NOCASE',
      size: 'f.size_bytes',
      date: 'f.created_at',
      type: 'f.category',
    };
    const orderBy = `${sortColumnMap[sortBy] || 'f.created_at'} ${sortDir}`;

    const breadcrumbs: Array<{ id: string | null; name: string }> = [{ id: null, name: 'My Files' }];
    if (folderId) {
      let cursor: string | null = folderId;
      const chain: Array<{ id: string; name: string }> = [];
      let guard = 0;
      while (cursor && guard < 32) {
        const f = vdb.db
          .prepare('SELECT id, name, parent_id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
          .get(cursor, ownerId) as { id: string; name: string; parent_id: string | null } | undefined;
        if (!f) break;
        chain.unshift({ id: f.id, name: f.name });
        cursor = f.parent_id;
        guard++;
      }
      if (chain.length === 0) {
        res.status(404).json({ error: 'Folder not found.' });
        return;
      }
      breadcrumbs.push(...chain);
    }

    let folders: unknown[];
    let files: unknown[];

    if (search) {
      const like = `%${search}%`;
      folders = vdb.db
        .prepare(
          `SELECT fo.id, fo.owner_id, fo.parent_id, fo.name, fo.created_at, fo.updated_at,
                  (SELECT COUNT(*) FROM folders sf WHERE sf.parent_id = fo.id AND sf.owner_id = fo.owner_id AND sf.is_trashed = 0)
                  + (SELECT COUNT(*) FROM files fi WHERE fi.folder_id = fo.id AND fi.owner_id = fo.owner_id AND fi.is_trashed = 0) AS item_count
           FROM folders fo WHERE fo.owner_id = ? AND fo.is_trashed = 0 AND fo.name LIKE ? ORDER BY fo.name COLLATE NOCASE ASC`
        )
        .all(ownerId, like);

      files = vdb.db
        .prepare(
          `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes,
                  f.series_name, f.season_number, f.episode_number, f.created_at, f.updated_at,
                  m.duration_seconds, m.width, m.height, m.thumbnail_key, m.title, m.artist, m.album,
                  EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
           FROM files f
           LEFT JOIN media_metadata m ON m.file_id = f.id
           WHERE f.owner_id = ? AND f.is_trashed = 0 AND (f.original_name LIKE ? OR COALESCE(m.title,'') LIKE ? OR COALESCE(m.artist,'') LIKE ?)
           ORDER BY ${orderBy} LIMIT 300`
        )
        .all(req.user!.id, ownerId, like, like, like);
    } else {
      folders = folderId
        ? vdb.db
            .prepare(
              `SELECT fo.id, fo.owner_id, fo.parent_id, fo.name, fo.created_at, fo.updated_at,
                      (SELECT COUNT(*) FROM folders sf WHERE sf.parent_id = fo.id AND sf.owner_id = fo.owner_id AND sf.is_trashed = 0)
                      + (SELECT COUNT(*) FROM files fi WHERE fi.folder_id = fo.id AND fi.owner_id = fo.owner_id AND fi.is_trashed = 0) AS item_count
               FROM folders fo WHERE fo.owner_id = ? AND fo.parent_id = ? AND fo.is_trashed = 0 ORDER BY fo.name COLLATE NOCASE ASC`
            )
            .all(ownerId, folderId)
        : vdb.db
            .prepare(
              `SELECT fo.id, fo.owner_id, fo.parent_id, fo.name, fo.created_at, fo.updated_at,
                      (SELECT COUNT(*) FROM folders sf WHERE sf.parent_id = fo.id AND sf.owner_id = fo.owner_id AND sf.is_trashed = 0)
                      + (SELECT COUNT(*) FROM files fi WHERE fi.folder_id = fo.id AND fi.owner_id = fo.owner_id AND fi.is_trashed = 0) AS item_count
               FROM folders fo WHERE fo.owner_id = ? AND fo.parent_id IS NULL AND fo.is_trashed = 0 ORDER BY fo.name COLLATE NOCASE ASC`
            )
            .all(ownerId);

      files = folderId
        ? vdb.db
            .prepare(
              `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes,
                      f.series_name, f.season_number, f.episode_number, f.created_at, f.updated_at,
                      m.duration_seconds, m.width, m.height, m.thumbnail_key, m.title, m.artist, m.album,
                      EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
               FROM files f
               LEFT JOIN media_metadata m ON m.file_id = f.id
               WHERE f.owner_id = ? AND f.folder_id = ? AND f.is_trashed = 0
               ORDER BY ${orderBy}`
            )
            .all(req.user!.id, ownerId, folderId)
        : vdb.db
            .prepare(
              `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes,
                      f.series_name, f.season_number, f.episode_number, f.created_at, f.updated_at,
                      m.duration_seconds, m.width, m.height, m.thumbnail_key, m.title, m.artist, m.album,
                      EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
               FROM files f
               LEFT JOIN media_metadata m ON m.file_id = f.id
               WHERE f.owner_id = ? AND f.folder_id IS NULL AND f.is_trashed = 0
               ORDER BY ${orderBy}`
            )
            .all(req.user!.id, ownerId);
    }

    const allFolders = vdb.db
      .prepare('SELECT id, parent_id, name FROM folders WHERE owner_id = ? AND is_trashed = 0 ORDER BY name COLLATE NOCASE ASC')
      .all(ownerId);

    res.json({
      folderId,
      breadcrumbs,
      folders,
      files,
      allFolders,
      quota: getUserQuotaSummary(vdb, ownerId, cfg.defaultQuotaBytes),
    });
  });

  // Create folder
  router.post('/folders', mw.requireAuth, (req, res) => {
    const name = sanitizeDisplayName(String(req.body?.name || ''));
    const parentId = req.body?.parentId ? String(req.body.parentId) : null;
    if (!name || name === 'unnamed_file') {
      res.status(400).json({ error: 'Folder name is required.' });
      return;
    }

    if (parentId) {
      const parent = vdb.db
        .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
        .get(parentId, req.user!.id);
      if (!parent) {
        res.status(404).json({ error: 'Parent folder not found.' });
        return;
      }
    }

    const id = newId();
    const now = new Date().toISOString();
    vdb.db
      .prepare(
        `INSERT INTO folders (id, owner_id, parent_id, name, is_trashed, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .run(id, req.user!.id, parentId, name, now, now);

    res.status(201).json({ id, owner_id: req.user!.id, parent_id: parentId, name, created_at: now, updated_at: now });
  });

  // Rename or move folder
  router.patch('/folders/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const folder = vdb.db
      .prepare('SELECT id, owner_id, name, parent_id FROM folders WHERE id = ? AND is_trashed = 0')
      .get(id) as { id: string; owner_id: string; name: string; parent_id: string | null } | undefined;
    if (!folder) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, folder.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const name = req.body?.name !== undefined ? sanitizeDisplayName(String(req.body.name)) : folder.name;
    let parentId = folder.parent_id;
    if (req.body?.parentId !== undefined) {
      const nextParent = req.body.parentId ? String(req.body.parentId) : null;
      if (nextParent === id) {
        res.status(400).json({ error: 'Cannot move a folder into itself.' });
        return;
      }
      if (nextParent) {
        const p = vdb.db
          .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
          .get(nextParent, folder.owner_id);
        if (!p) {
          res.status(404).json({ error: 'Destination folder not found.' });
          return;
        }
      }
      parentId = nextParent;
    }
    vdb.db
      .prepare('UPDATE folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?')
      .run(name, parentId, new Date().toISOString(), id);
    res.json({ id, name, parent_id: parentId });
  });

  // Soft-delete folder into trash
  router.delete('/folders/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const folder = vdb.db
      .prepare('SELECT id, owner_id, name, parent_id FROM folders WHERE id = ? AND is_trashed = 0')
      .get(id) as { id: string; owner_id: string; name: string; parent_id: string | null } | undefined;
    if (!folder) {
      res.status(404).json({ error: 'Folder not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, folder.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const now = new Date().toISOString();
    const pathLabel = buildFolderPathLabel(vdb, folder.parent_id, folder.owner_id);
    vdb.tx(() => {
      vdb.db.prepare('UPDATE folders SET is_trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
      const childFiles = vdb.db
        .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS sz FROM files WHERE owner_id = ? AND folder_id = ? AND is_trashed = 0')
        .get(folder.owner_id, id) as { sz: number };
      vdb.db
        .prepare('UPDATE files SET is_trashed = 1, trashed_at = ?, original_folder_id = folder_id WHERE owner_id = ? AND folder_id = ? AND is_trashed = 0')
        .run(now, folder.owner_id, id);
      vdb.db
        .prepare(
          `INSERT INTO trash_items (id, owner_id, item_type, item_id, original_name, original_folder_id, original_path_label, size_bytes, deleted_by, deleted_at)
           VALUES (?, ?, 'folder', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(newId(), folder.owner_id, id, folder.name, folder.parent_id, pathLabel, Number(childFiles.sz || 0), req.user!.username, now);
    });
    res.json({ ok: true });
  });

  // Global search across the signed-in user's non-trashed files & folders with include/exclude filters
  router.get('/search', mw.requireAuth, (req, res) => {
    const ownerId = req.user!.id;
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const categoryGroup = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : 'all';
    const favoritesOnly = req.query.favorites === 'true';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort : 'relevance';
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));

    const GROUP_MAP: Record<string, string[]> = {
      video: ['movie', 'tv', 'video'],
      audio: ['audio'],
      image: ['image'],
      document: ['pdf', 'document'],
      other: ['archive', 'software', 'other'],
    };

    const VALID_CATEGORIES = new Set([
      'movie',
      'tv',
      'video',
      'audio',
      'image',
      'pdf',
      'document',
      'archive',
      'software',
      'other',
    ]);

    function expandTokens(raw: string): string[] {
      const out = new Set<string>();
      for (const token of raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (GROUP_MAP[token]) {
          for (const c of GROUP_MAP[token]) out.add(c);
        } else if (VALID_CATEGORIES.has(token)) {
          out.add(token);
        }
      }
      return Array.from(out);
    }

    const baseWhere: string[] = ['f.owner_id = ?', 'f.is_trashed = 0'];
    const baseParams: Array<string | number> = [ownerId];

    if (rawQ) {
      const like = `%${rawQ}%`;
      baseWhere.push(
        `(f.original_name LIKE ? OR COALESCE(m.title,'') LIKE ? OR COALESCE(m.artist,'') LIKE ? OR COALESCE(m.album,'') LIKE ? OR COALESCE(f.series_name,'') LIKE ?)`
      );
      baseParams.push(like, like, like, like, like);
    }

    // Compute per-group counts before category/favorites filtering so filter tabs stay informative
    const countRow = vdb.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN f.category IN ('movie','tv','video') THEN 1 ELSE 0 END), 0) AS video,
           COALESCE(SUM(CASE WHEN f.category = 'audio' THEN 1 ELSE 0 END), 0) AS audio,
           COALESCE(SUM(CASE WHEN f.category = 'image' THEN 1 ELSE 0 END), 0) AS image,
           COALESCE(SUM(CASE WHEN f.category IN ('pdf','document') THEN 1 ELSE 0 END), 0) AS document,
           COALESCE(SUM(CASE WHEN f.category IN ('archive','software','other') THEN 1 ELSE 0 END), 0) AS other,
           COALESCE(SUM(CASE WHEN EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) THEN 1 ELSE 0 END), 0) AS favorites
         FROM files f
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE ${baseWhere.join(' AND ')}`
      )
      .get(ownerId, ...baseParams) as Record<string, number> | undefined;

    const where = [...baseWhere];
    const params: Array<string | number> = [...baseParams];

    if (categoryGroup && categoryGroup !== 'all') {
      const included = expandTokens(categoryGroup);
      if (included.length > 0) {
        where.push(`f.category IN (${included.map(() => '?').join(',')})`);
        params.push(...included);
      }
    }

    const excludeRaw = typeof req.query.exclude === 'string' ? req.query.exclude : '';
    if (excludeRaw) {
      const excluded = expandTokens(excludeRaw);
      if (excluded.length > 0) {
        where.push(`f.category NOT IN (${excluded.map(() => '?').join(',')})`);
        params.push(...excluded);
      }
    }

    if (favoritesOnly) {
      where.push('EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id)');
      params.push(ownerId);
    }

    let orderClause = 'f.created_at DESC';
    const orderParams: Array<string | number> = [];
    if (sortBy === 'name') {
      orderClause = 'f.original_name COLLATE NOCASE ASC';
    } else if (sortBy === 'size') {
      orderClause = 'f.size_bytes DESC';
    } else if (sortBy === 'date') {
      orderClause = 'f.created_at DESC';
    } else if (rawQ) {
      const prefixLike = `${rawQ}%`;
      orderClause = `CASE WHEN LOWER(f.original_name) = LOWER(?) OR LOWER(COALESCE(m.title,'')) = LOWER(?) THEN 0
                          WHEN f.original_name LIKE ? OR COALESCE(m.title,'') LIKE ? THEN 1
                          ELSE 2 END ASC, f.created_at DESC`;
      orderParams.push(rawQ, rawQ, prefixLike, prefixLike);
    }

    const rows = vdb.db
      .prepare(
        `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes,
                f.series_name, f.season_number, f.episode_number, f.created_at, f.updated_at,
                m.duration_seconds, m.width, m.height, m.thumbnail_key, m.title, m.artist, m.album,
                EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
         FROM files f
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE ${where.join(' AND ')}
         ORDER BY ${orderClause}
         LIMIT ?`
      )
      .all(ownerId, ...params, ...orderParams, limit) as Array<Record<string, unknown>>;

    const pathCache = new Map<string, string>();
    const files = rows.map((row) => {
      const fid = typeof row.folder_id === 'string' && row.folder_id ? row.folder_id : null;
      let folderPath = 'My Files';
      if (fid) {
        if (!pathCache.has(fid)) {
          pathCache.set(fid, buildFolderPathLabel(vdb, fid, ownerId));
        }
        folderPath = pathCache.get(fid) || 'My Files';
      }
      return { ...row, folderPath };
    });

    // Include matching folders when query is non-empty and not narrowed to favorites/media-only
    let folders: Array<{ id: string; name: string; parent_id: string | null; folderPath: string }> = [];
    if (rawQ && !favoritesOnly && (!categoryGroup || categoryGroup === 'all')) {
      const rawFolders = vdb.db
        .prepare(
          `SELECT id, name, parent_id
           FROM folders WHERE owner_id = ? AND is_trashed = 0 AND name LIKE ?
           ORDER BY name COLLATE NOCASE ASC LIMIT 12`
        )
        .all(ownerId, `%${rawQ}%`) as Array<{ id: string; name: string; parent_id: string | null }>;
      folders = rawFolders.map((fo) => ({
        ...fo,
        folderPath: fo.parent_id ? buildFolderPathLabel(vdb, fo.parent_id, ownerId) : 'My Files',
      }));
    }

    res.json({
      query: rawQ,
      files,
      folders,
      counts: {
        all: Number(countRow?.total || 0),
        video: Number(countRow?.video || 0),
        audio: Number(countRow?.audio || 0),
        image: Number(countRow?.image || 0),
        document: Number(countRow?.document || 0),
        other: Number(countRow?.other || 0),
        favorites: Number(countRow?.favorites || 0),
      },
    });
  });

  // File details (metadata, subtitles, transcodes, owner path omitted for standard users)
  router.get('/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const row = vdb.db
      .prepare(
        `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes, f.sha256,
                f.series_name, f.season_number, f.episode_number, f.is_trashed, f.created_at, f.updated_at,
                m.title, m.artist, m.album, m.duration_seconds, m.width, m.height, m.video_codec, m.audio_codec,
                m.frame_rate, m.bitrate, m.container_format, m.audio_tracks_json, m.subtitle_tracks_json,
                m.thumbnail_key, m.cover_key, m.date_taken, m.extracted_at, m.extraction_error,
                EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
         FROM files f
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE f.id = ? LIMIT 1`
      )
      .get(req.user!.id, id) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, String(row.owner_id))) {
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'file_idor_denied',
        targetType: 'file',
        targetId: id,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const subtitles = vdb.db
      .prepare('SELECT id, label, language, format, created_at FROM subtitles WHERE file_id = ? ORDER BY created_at ASC')
      .all(id);
    const transcodes = vdb.db
      .prepare('SELECT id, profile, encoder, status, progress_pct, error_message, started_at, finished_at, created_at FROM transcoding_jobs WHERE file_id = ? ORDER BY created_at DESC')
      .all(id);
    const watch = vdb.db
      .prepare('SELECT position_seconds, duration_seconds, completed, last_watched_at FROM watch_history WHERE user_id = ? AND file_id = ?')
      .get(req.user!.id, id);

    let audioTracks: unknown[] = [];
    let subtitleTracks: unknown[] = [];
    try {
      audioTracks = JSON.parse(String(row.audio_tracks_json || '[]'));
    } catch {
      audioTracks = [];
    }
    try {
      subtitleTracks = JSON.parse(String(row.subtitle_tracks_json || '[]'));
    } catch {
      subtitleTracks = [];
    }

    res.json({
      file: {
        ...row,
        folderPath: buildFolderPathLabel(vdb, (row.folder_id as string | null) ?? null, String(row.owner_id)),
        audioTracks,
        embeddedSubtitleTracks: subtitleTracks,
        externalSubtitles: subtitles,
        transcodes,
        watchHistory: watch || null,
      },
    });
  });

  // Rename, move, update category or TV series metadata
  router.patch('/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const file = vdb.db
      .prepare('SELECT id, owner_id, original_name, folder_id, category, series_name, season_number, episode_number FROM files WHERE id = ? AND is_trashed = 0')
      .get(id) as
      | {
          id: string;
          owner_id: string;
          original_name: string;
          folder_id: string | null;
          category: string;
          series_name: string | null;
          season_number: number | null;
          episode_number: number | null;
        }
      | undefined;

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, file.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const originalName = req.body?.name !== undefined ? sanitizeDisplayName(String(req.body.name)) : file.original_name;
    let folderId = file.folder_id;
    if (req.body?.folderId !== undefined) {
      const next = req.body.folderId && req.body.folderId !== 'root' ? String(req.body.folderId) : null;
      if (next) {
        const dest = vdb.db
          .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
          .get(next, file.owner_id);
        if (!dest) {
          res.status(404).json({ error: 'Destination folder not found.' });
          return;
        }
      }
      folderId = next;
    }

    const allowedCats = ['movie', 'tv', 'video', 'audio', 'image', 'pdf', 'document', 'archive', 'software', 'other'];
    const category = typeof req.body?.category === 'string' && allowedCats.includes(req.body.category) ? req.body.category : file.category;
    const seriesName = req.body?.seriesName !== undefined ? (String(req.body.seriesName).trim().slice(0, 120) || null) : file.series_name;
    const seasonNumber = req.body?.seasonNumber !== undefined ? (Number.isFinite(Number(req.body.seasonNumber)) ? Number(req.body.seasonNumber) : null) : file.season_number;
    const episodeNumber = req.body?.episodeNumber !== undefined ? (Number.isFinite(Number(req.body.episodeNumber)) ? Number(req.body.episodeNumber) : null) : file.episode_number;

    const now = new Date().toISOString();
    vdb.db
      .prepare(
        `UPDATE files SET original_name = ?, folder_id = ?, category = ?, series_name = ?, season_number = ?, episode_number = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(originalName, folderId, category, seriesName, seasonNumber, episodeNumber, now, id);

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'file_updated',
      targetType: 'file',
      targetId: id,
      details: { originalName, folderId, category },
      ipAddress: req.clientIp,
    });

    res.json({ id, original_name: originalName, folder_id: folderId, category, series_name: seriesName, season_number: seasonNumber, episode_number: episodeNumber });
  });

  // Copy file (respects strict user quota + disk free space)
  router.post('/:id/copy', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const file = vdb.db
      .prepare(
        `SELECT id, owner_id, folder_id, original_name, storage_key, mime_type, category, size_bytes, sha256, series_name, season_number, episode_number
         FROM files WHERE id = ? AND is_trashed = 0`
      )
      .get(id) as
      | {
          id: string;
          owner_id: string;
          folder_id: string | null;
          original_name: string;
          storage_key: string;
          mime_type: string;
          category: string;
          size_bytes: number;
          sha256: string;
          series_name: string | null;
          season_number: number | null;
          episode_number: number | null;
        }
      | undefined;

    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, file.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const destFolderId = req.body?.folderId !== undefined ? (req.body.folderId && req.body.folderId !== 'root' ? String(req.body.folderId) : null) : file.folder_id;
    if (destFolderId) {
      const f = vdb.db
        .prepare('SELECT id FROM folders WHERE id = ? AND owner_id = ? AND is_trashed = 0')
        .get(destFolderId, file.owner_id);
      if (!f) {
        res.status(404).json({ error: 'Destination folder not found.' });
        return;
      }
    }

    const quota = getUserQuotaSummary(vdb, file.owner_id, cfg.defaultQuotaBytes);
    if (file.size_bytes > quota.remainingBytes) {
      res.status(413).json({ error: 'Insufficient storage quota to copy this file.' });
      return;
    }
    const disk = getDiskSpace(cfg.storageDir);
    const minFree = vdb.getIntSetting('min_free_disk_bytes', cfg.minFreeDiskBytes);
    if (disk.availableBytes - file.size_bytes < minFree) {
      res.status(507).json({ error: 'Insufficient physical disk space on server.' });
      return;
    }

    const srcPath = userFilePath(cfg, file.owner_id, file.storage_key);
    if (!fs.existsSync(srcPath)) {
      res.status(404).json({ error: 'Original file missing from storage.' });
      return;
    }

    const newFileId = newId();
    const newStorageKey = newId();
    const destPath = userFilePath(cfg, file.owner_id, newStorageKey);
    fs.copyFileSync(srcPath, destPath);

    const extDot = file.original_name.lastIndexOf('.');
    const copyName =
      extDot > 0
        ? `${file.original_name.slice(0, extDot)} (copy)${file.original_name.slice(extDot)}`
        : `${file.original_name} (copy)`;
    const now = new Date().toISOString();

    vdb.tx(() => {
      vdb.db
        .prepare(
          `INSERT INTO files (id, owner_id, folder_id, original_name, storage_key, mime_type, category, size_bytes, sha256, series_name, season_number, episode_number, is_trashed, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          newFileId,
          file.owner_id,
          destFolderId,
          copyName,
          newStorageKey,
          file.mime_type,
          file.category,
          file.size_bytes,
          file.sha256,
          file.series_name,
          file.season_number,
          file.episode_number,
          now,
          now
        );

      const meta = vdb.db.prepare('SELECT * FROM media_metadata WHERE file_id = ?').get(file.id) as
        | Record<string, string | number | null>
        | undefined;
      if (meta) {
        vdb.db
          .prepare(
            `INSERT INTO media_metadata (file_id, title, artist, album, duration_seconds, width, height, video_codec, audio_codec, frame_rate, bitrate, container_format, audio_tracks_json, subtitle_tracks_json, thumbnail_key, cover_key, date_taken, extracted_at, extraction_error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            newFileId,
            meta.title ?? null,
            meta.artist ?? null,
            meta.album ?? null,
            meta.duration_seconds ?? null,
            meta.width ?? null,
            meta.height ?? null,
            meta.video_codec ?? null,
            meta.audio_codec ?? null,
            meta.frame_rate ?? null,
            meta.bitrate ?? null,
            meta.container_format ?? null,
            meta.audio_tracks_json ?? '[]',
            meta.subtitle_tracks_json ?? '[]',
            null,
            null,
            meta.date_taken ?? null,
            now,
            null
          );
      }
    });

    res.status(201).json({ id: newFileId, original_name: copyName, size_bytes: file.size_bytes });
  });

  // Soft-delete file to trash
  router.delete('/:id', mw.requireAuth, (req, res) => {
    const id = req.params.id;
    const file = vdb.db
      .prepare('SELECT id, owner_id, folder_id, original_name, size_bytes FROM files WHERE id = ? AND is_trashed = 0')
      .get(id) as { id: string; owner_id: string; folder_id: string | null; original_name: string; size_bytes: number } | undefined;
    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, file.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const now = new Date().toISOString();
    const pathLabel = buildFolderPathLabel(vdb, file.folder_id, file.owner_id);
    vdb.tx(() => {
      vdb.db
        .prepare('UPDATE files SET is_trashed = 1, trashed_at = ?, original_folder_id = folder_id, updated_at = ? WHERE id = ?')
        .run(now, now, id);
      vdb.db
        .prepare(
          `INSERT INTO trash_items (id, owner_id, item_type, item_id, original_name, original_folder_id, original_path_label, size_bytes, deleted_by, deleted_at)
           VALUES (?, ?, 'file', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(newId(), file.owner_id, id, file.original_name, file.folder_id, pathLabel, file.size_bytes, req.user!.username, now);
    });
    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'file_trashed',
      targetType: 'file',
      targetId: id,
      details: { originalName: file.original_name },
      ipAddress: req.clientIp,
    });
    res.json({ ok: true });
  });

  // Upload external subtitle (SRT or VTT) attached to a video file
  router.post('/:id/subtitles', mw.requireAuth, (req, res) => {
    const fileId = req.params.id;
    const file = vdb.db
      .prepare('SELECT id, owner_id FROM files WHERE id = ? AND is_trashed = 0')
      .get(fileId) as { id: string; owner_id: string } | undefined;
    if (!file) {
      res.status(404).json({ error: 'Video file not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, file.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const label = sanitizeDisplayName(String(req.body?.label || 'Subtitle')).slice(0, 60);
    const language = String(req.body?.language || 'en').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 12) || 'en';
    const format: 'vtt' | 'srt' = req.body?.format === 'srt' ? 'srt' : 'vtt';
    const content = String(req.body?.content || '');
    if (!content.trim() || content.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Subtitle content must be non-empty and under 5 MB.' });
      return;
    }

    const subId = newId();
    const storageKey = `${subId}.${format}`;
    const dest = resolveSafePath(cfg.subtitlesDir, storageKey);
    fs.writeFileSync(dest, content, { encoding: 'utf8', mode: 0o640 });
    const now = new Date().toISOString();
    vdb.db
      .prepare(
        `INSERT INTO subtitles (id, file_id, owner_id, label, language, format, storage_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(subId, fileId, file.owner_id, label, language, format, storageKey, now);

    res.status(201).json({ id: subId, label, language, format, created_at: now });
  });

  router.delete('/:fileId/subtitles/:subId', mw.requireAuth, (req, res) => {
    const sub = vdb.db
      .prepare('SELECT id, owner_id, storage_key FROM subtitles WHERE id = ? AND file_id = ?')
      .get(req.params.subId, req.params.fileId) as { id: string; owner_id: string; storage_key: string } | undefined;
    if (!sub) {
      res.status(404).json({ error: 'Subtitle not found.' });
      return;
    }
    if (!canAccessOwner(req.user!, sub.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      fs.rmSync(resolveSafePath(cfg.subtitlesDir, sub.storage_key), { force: true });
    } catch {
      // ignore
    }
    vdb.db.prepare('DELETE FROM subtitles WHERE id = ?').run(sub.id);
    res.json({ ok: true });
  });

  // Download original file (Bearer or scoped ticket)
  router.get('/:id/download', (req, res) => {
    const user = mw.verifyScopedTicket(req, 'download', req.params.id);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const file = vdb.db
      .prepare('SELECT id, owner_id, original_name, storage_key, mime_type, size_bytes FROM files WHERE id = ?')
      .get(req.params.id) as
      | { id: string; owner_id: string; original_name: string; storage_key: string; mime_type: string; size_bytes: number }
      | undefined;
    if (!file) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!canAccessOwner(user, file.owner_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const targetPath = userFilePath(cfg, file.owner_id, file.storage_key);
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'File binary not found on disk.' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDispositionAttachment(file.original_name));
    res.setHeader('Content-Length', String(fs.statSync(targetPath).size));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(targetPath).pipe(res);
  });

  return router;
}
