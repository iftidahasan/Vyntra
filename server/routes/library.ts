import { Router } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import { newId, sanitizeDisplayName } from '../security.ts';
import { getUserQuotaSummary } from '../storage.ts';

export function createLibraryRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();
  router.use(mw.requireAuth);

  // Personal dashboard overview (strictly authenticated user only)
  router.get('/dashboard', (req, res) => {
    const uid = req.user!.id;
    const quota = getUserQuotaSummary(vdb, uid, cfg.defaultQuotaBytes);

    const counts = vdb.db
      .prepare(
        `SELECT
          COUNT(*) AS total_files,
          SUM(CASE WHEN category IN ('movie','video') THEN 1 ELSE 0 END) AS videos,
          SUM(CASE WHEN category = 'tv' THEN 1 ELSE 0 END) AS tv_episodes,
          SUM(CASE WHEN category = 'audio' THEN 1 ELSE 0 END) AS audio,
          SUM(CASE WHEN category = 'image' THEN 1 ELSE 0 END) AS photos,
          SUM(CASE WHEN category IN ('pdf','document','archive','software','other') THEN 1 ELSE 0 END) AS other_files
         FROM files WHERE owner_id = ? AND is_trashed = 0`
      )
      .get(uid) as Record<string, number>;

    const continueWatching = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.mime_type, f.size_bytes, f.series_name, f.season_number, f.episode_number,
                m.title, m.duration_seconds, m.width, m.height, m.thumbnail_key,
                w.position_seconds, w.duration_seconds AS watched_duration, w.completed, w.last_watched_at
         FROM watch_history w
         JOIN files f ON f.id = w.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE w.user_id = ? AND f.owner_id = ? AND f.is_trashed = 0 AND w.completed = 0 AND w.position_seconds > 1
         ORDER BY w.last_watched_at DESC LIMIT 10`
      )
      .all(uid, uid);

    const recentUploads = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.mime_type, f.size_bytes, f.created_at,
                m.title, m.artist, m.album, m.duration_seconds, m.width, m.height, m.thumbnail_key,
                EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
         FROM files f
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE f.owner_id = ? AND f.is_trashed = 0
         ORDER BY f.created_at DESC LIMIT 12`
      )
      .all(uid, uid);

    const favorites = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.mime_type, f.size_bytes, f.created_at,
                m.title, m.artist, m.album, m.duration_seconds, m.width, m.height, m.thumbnail_key,
                1 AS is_favorite
         FROM favorites fav
         JOIN files f ON f.id = fav.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE fav.user_id = ? AND f.owner_id = ? AND f.is_trashed = 0
         ORDER BY fav.created_at DESC LIMIT 12`
      )
      .all(uid, uid);

    const recentlyWatched = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.mime_type, f.size_bytes,
                m.title, m.duration_seconds, m.thumbnail_key,
                w.position_seconds, w.completed, w.last_watched_at
         FROM watch_history w
         JOIN files f ON f.id = w.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE w.user_id = ? AND f.owner_id = ? AND f.is_trashed = 0
         ORDER BY w.last_watched_at DESC LIMIT 8`
      )
      .all(uid, uid);

    res.json({
      quota,
      counts: {
        totalFiles: Number(counts.total_files || 0),
        videos: Number(counts.videos || 0),
        tvEpisodes: Number(counts.tv_episodes || 0),
        audio: Number(counts.audio || 0),
        photos: Number(counts.photos || 0),
        otherFiles: Number(counts.other_files || 0),
      },
      continueWatching,
      recentUploads,
      favorites,
      recentlyWatched,
    });
  });

  // Media library browse by type (strict owner isolation)
  router.get('/media', (req, res) => {
    const uid = req.user!.id;
    const type = String(req.query.type || 'all');
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    let categoryFilter = '';
    if (type === 'videos') categoryFilter = "AND f.category IN ('movie', 'video')";
    else if (type === 'tv') categoryFilter = "AND f.category = 'tv'";
    else if (type === 'music') categoryFilter = "AND f.category = 'audio'";
    else if (type === 'photos') categoryFilter = "AND f.category = 'image'";
    else categoryFilter = "AND f.category IN ('movie', 'tv', 'video', 'audio', 'image')";

    const searchSql = q ? "AND (f.original_name LIKE ? OR COALESCE(m.title,'') LIKE ? OR COALESCE(m.artist,'') LIKE ? OR COALESCE(m.album,'') LIKE ? OR COALESCE(f.series_name,'') LIKE ?)" : '';
    const params: (string | number)[] = [uid, uid];
    if (q) {
      const like = `%${q}%`;
      params.push(like, like, like, like, like);
    }

    const items = vdb.db
      .prepare(
        `SELECT f.id, f.owner_id, f.folder_id, f.original_name, f.mime_type, f.category, f.size_bytes,
                f.series_name, f.season_number, f.episode_number, f.created_at, f.updated_at,
                m.title, m.artist, m.album, m.duration_seconds, m.width, m.height, m.video_codec, m.audio_codec,
                m.frame_rate, m.bitrate, m.thumbnail_key, m.cover_key, m.date_taken,
                w.position_seconds, w.completed, w.last_watched_at,
                EXISTS(SELECT 1 FROM favorites fav WHERE fav.user_id = ? AND fav.file_id = f.id) AS is_favorite
         FROM files f
         LEFT JOIN media_metadata m ON m.file_id = f.id
         LEFT JOIN watch_history w ON w.file_id = f.id AND w.user_id = f.owner_id
         WHERE f.owner_id = ? AND f.is_trashed = 0 ${categoryFilter} ${searchSql}
         ORDER BY f.created_at DESC LIMIT 500`
      )
      .all(...params);

    res.json({ items });
  });

  // Watch history & Continue Watching
  router.get('/history', (req, res) => {
    const uid = req.user!.id;
    const rows = vdb.db
      .prepare(
        `SELECT w.id, w.file_id, w.position_seconds, w.duration_seconds, w.completed, w.last_watched_at,
                f.original_name, f.category, f.mime_type, f.size_bytes, f.series_name, f.season_number, f.episode_number,
                m.title, m.duration_seconds AS meta_duration, m.thumbnail_key, m.width, m.height
         FROM watch_history w
         JOIN files f ON f.id = w.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE w.user_id = ? AND f.owner_id = ? AND f.is_trashed = 0
         ORDER BY w.last_watched_at DESC LIMIT 100`
      )
      .all(uid, uid);
    res.json({ history: rows });
  });

  router.post('/history', (req, res) => {
    const uid = req.user!.id;
    const fileId = String(req.body?.fileId || '');
    const positionSeconds = Math.max(0, Number(req.body?.positionSeconds || 0));
    const durationSeconds = Math.max(0, Number(req.body?.durationSeconds || 0));

    const file = vdb.db
      .prepare('SELECT id, owner_id FROM files WHERE id = ? AND is_trashed = 0')
      .get(fileId) as { id: string; owner_id: string } | undefined;
    if (!file || (file.owner_id !== uid && req.user!.role !== 'admin')) {
      res.status(404).json({ error: 'Media item not found.' });
      return;
    }

    const completed = durationSeconds > 0 && positionSeconds / durationSeconds >= 0.92 ? 1 : req.body?.completed ? 1 : 0;
    const now = new Date().toISOString();
    vdb.db
      .prepare(
        `INSERT INTO watch_history (id, user_id, file_id, position_seconds, duration_seconds, completed, last_watched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, file_id) DO UPDATE SET
           position_seconds = excluded.position_seconds,
           duration_seconds = CASE WHEN excluded.duration_seconds > 0 THEN excluded.duration_seconds ELSE watch_history.duration_seconds END,
           completed = excluded.completed,
           last_watched_at = excluded.last_watched_at`
      )
      .run(newId(), uid, fileId, positionSeconds, durationSeconds, completed, now);

    res.json({ ok: true, completed: Boolean(completed) });
  });

  router.delete('/history', (req, res) => {
    vdb.db.prepare('DELETE FROM watch_history WHERE user_id = ?').run(req.user!.id);
    res.json({ ok: true });
  });

  router.delete('/history/:fileId', (req, res) => {
    vdb.db.prepare('DELETE FROM watch_history WHERE user_id = ? AND file_id = ?').run(req.user!.id, req.params.fileId);
    res.json({ ok: true });
  });

  // Favorites
  router.get('/favorites', (req, res) => {
    const uid = req.user!.id;
    const items = vdb.db
      .prepare(
        `SELECT f.id, f.original_name, f.category, f.mime_type, f.size_bytes, f.series_name, f.season_number, f.episode_number, f.created_at,
                m.title, m.artist, m.album, m.duration_seconds, m.width, m.height, m.thumbnail_key,
                1 AS is_favorite, fav.created_at AS favorited_at
         FROM favorites fav
         JOIN files f ON f.id = fav.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE fav.user_id = ? AND f.owner_id = ? AND f.is_trashed = 0
         ORDER BY fav.created_at DESC`
      )
      .all(uid, uid);
    res.json({ items });
  });

  router.post('/favorites/:fileId', (req, res) => {
    const uid = req.user!.id;
    const fileId = req.params.fileId;
    const file = vdb.db
      .prepare('SELECT id, owner_id FROM files WHERE id = ? AND is_trashed = 0')
      .get(fileId) as { id: string; owner_id: string } | undefined;
    if (!file || (file.owner_id !== uid && req.user!.role !== 'admin')) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    vdb.db
      .prepare('INSERT OR IGNORE INTO favorites (user_id, file_id, created_at) VALUES (?, ?, ?)')
      .run(uid, fileId, new Date().toISOString());
    res.json({ ok: true, isFavorite: true });
  });

  router.delete('/favorites/:fileId', (req, res) => {
    vdb.db.prepare('DELETE FROM favorites WHERE user_id = ? AND file_id = ?').run(req.user!.id, req.params.fileId);
    res.json({ ok: true, isFavorite: false });
  });

  // Playlists (strictly isolated per owner)
  router.get('/playlists', (req, res) => {
    const uid = req.user!.id;
    const playlists = vdb.db
      .prepare(
        `SELECT p.id, p.name, p.description, p.kind, p.created_at, p.updated_at,
                (SELECT COUNT(*) FROM playlist_items pi JOIN files f ON f.id = pi.file_id WHERE pi.playlist_id = p.id AND f.is_trashed = 0) AS item_count
         FROM playlists p WHERE p.owner_id = ? ORDER BY p.updated_at DESC`
      )
      .all(uid);
    res.json({ playlists });
  });

  router.get('/playlists/:id', (req, res) => {
    const uid = req.user!.id;
    const pl = vdb.db
      .prepare('SELECT id, owner_id, name, description, kind, created_at, updated_at FROM playlists WHERE id = ?')
      .get(req.params.id) as { id: string; owner_id: string; name: string; description: string; kind: string } | undefined;
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (pl.owner_id !== uid) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const items = vdb.db
      .prepare(
        `SELECT pi.id AS playlist_item_id, pi.position, pi.added_at,
                f.id, f.original_name, f.category, f.mime_type, f.size_bytes,
                m.title, m.artist, m.album, m.duration_seconds, m.thumbnail_key
         FROM playlist_items pi
         JOIN files f ON f.id = pi.file_id
         LEFT JOIN media_metadata m ON m.file_id = f.id
         WHERE pi.playlist_id = ? AND f.owner_id = ? AND f.is_trashed = 0
         ORDER BY pi.position ASC, pi.added_at ASC`
      )
      .all(pl.id, uid);
    res.json({ playlist: pl, items });
  });

  router.post('/playlists', (req, res) => {
    const name = sanitizeDisplayName(String(req.body?.name || '')).slice(0, 100);
    const description = String(req.body?.description || '').trim().slice(0, 300);
    const kind: 'mixed' | 'video' | 'audio' = ['video', 'audio'].includes(req.body?.kind) ? req.body.kind : 'mixed';
    if (!name || name === 'unnamed_file') {
      res.status(400).json({ error: 'Playlist name is required.' });
      return;
    }
    const id = newId();
    const now = new Date().toISOString();
    vdb.db
      .prepare(
        'INSERT INTO playlists (id, owner_id, name, description, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(id, req.user!.id, name, description, kind, now, now);
    res.status(201).json({ id, name, description, kind, item_count: 0, created_at: now, updated_at: now });
  });

  router.patch('/playlists/:id', (req, res) => {
    const pl = vdb.db
      .prepare('SELECT id, owner_id, name, description FROM playlists WHERE id = ?')
      .get(req.params.id) as { id: string; owner_id: string; name: string; description: string } | undefined;
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (pl.owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const name = req.body?.name !== undefined ? sanitizeDisplayName(String(req.body.name)).slice(0, 100) : pl.name;
    const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 300) : pl.description;
    vdb.db
      .prepare('UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?')
      .run(name, description, new Date().toISOString(), pl.id);
    res.json({ id: pl.id, name, description });
  });

  router.delete('/playlists/:id', (req, res) => {
    const pl = vdb.db
      .prepare('SELECT id, owner_id FROM playlists WHERE id = ?')
      .get(req.params.id) as { id: string; owner_id: string } | undefined;
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (pl.owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    vdb.db.prepare('DELETE FROM playlists WHERE id = ?').run(pl.id);
    res.json({ ok: true });
  });

  router.post('/playlists/:id/items', (req, res) => {
    const uid = req.user!.id;
    const fileId = String(req.body?.fileId || '');
    const pl = vdb.db.prepare('SELECT id, owner_id FROM playlists WHERE id = ?').get(req.params.id) as { id: string; owner_id: string } | undefined;
    if (!pl || pl.owner_id !== uid) {
      res.status(403).json({ error: 'Playlist not found or access denied.' });
      return;
    }
    const file = vdb.db.prepare('SELECT id, owner_id FROM files WHERE id = ? AND is_trashed = 0').get(fileId) as { id: string; owner_id: string } | undefined;
    if (!file || file.owner_id !== uid) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    const maxPosRow = vdb.db.prepare('SELECT COALESCE(MAX(position), -1) AS mp FROM playlist_items WHERE playlist_id = ?').get(pl.id) as { mp: number };
    const now = new Date().toISOString();
    vdb.tx(() => {
      vdb.db
        .prepare('INSERT OR IGNORE INTO playlist_items (id, playlist_id, file_id, position, added_at) VALUES (?, ?, ?, ?, ?)')
        .run(newId(), pl.id, fileId, Number(maxPosRow.mp) + 1, now);
      vdb.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, pl.id);
    });
    res.status(201).json({ ok: true });
  });

  router.delete('/playlists/:id/items/:fileId', (req, res) => {
    const pl = vdb.db.prepare('SELECT id, owner_id FROM playlists WHERE id = ?').get(req.params.id) as { id: string; owner_id: string } | undefined;
    if (!pl || pl.owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Playlist not found or access denied.' });
      return;
    }
    vdb.db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND file_id = ?').run(pl.id, req.params.fileId);
    res.json({ ok: true });
  });

  router.put('/playlists/:id/reorder', (req, res) => {
    const pl = vdb.db.prepare('SELECT id, owner_id FROM playlists WHERE id = ?').get(req.params.id) as { id: string; owner_id: string } | undefined;
    if (!pl || pl.owner_id !== req.user!.id) {
      res.status(403).json({ error: 'Playlist not found or access denied.' });
      return;
    }
    const orderedFileIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds.map(String) : [];
    const now = new Date().toISOString();
    vdb.tx(() => {
      const stmt = vdb.db.prepare('UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND file_id = ?');
      orderedFileIds.forEach((fid: string, idx: number) => {
        stmt.run(idx, pl.id, fid);
      });
      vdb.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, pl.id);
    });
    res.json({ ok: true });
  });

  return router;
}
