-- Admin-only connected Google Drive storage accounts.
-- OAuth access tokens are AES-256-GCM encrypted at rest and never returned to the browser.

CREATE TABLE IF NOT EXISTS google_drive_accounts (
  id TEXT PRIMARY KEY,
  google_user_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  encrypted_access_token TEXT NOT NULL,
  token_expires_at TEXT,
  quota_limit_bytes INTEGER,
  quota_used_bytes INTEGER,
  quota_trash_bytes INTEGER,
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect')),
  connected_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gdrive_accounts_email ON google_drive_accounts(email);
