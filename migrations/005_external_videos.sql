-- External Video Sources (YouTube embeds stored as validated references only; no raw HTML or downloads)
CREATE TABLE IF NOT EXISTS external_videos (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'youtube' CHECK (provider IN ('youtube')),
  video_id TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  embed_url TEXT NOT NULL,
  thumbnail_url TEXT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('movie', 'tutorial', 'music', 'documentary', 'gaming', 'other')),
  start_seconds INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  is_shared INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_external_videos_owner ON external_videos(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_external_videos_shared ON external_videos(is_shared, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_external_videos_unique ON external_videos(owner_id, provider, video_id);
