-- Server File Manager: Admin-designated shared folders and per-user permissions.
-- Physical paths are always confined strictly inside Vyntra's designated sharedStorageDir.

CREATE TABLE IF NOT EXISTS shared_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_folder_permissions (
  id TEXT PRIMARY KEY,
  shared_folder_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'read_write')) DEFAULT 'read',
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (shared_folder_id, user_id),
  FOREIGN KEY (shared_folder_id) REFERENCES shared_folders(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_shared_folder_perms_user ON shared_folder_permissions(user_id);
CREATE INDEX IF NOT EXISTS idx_shared_folder_perms_folder ON shared_folder_permissions(shared_folder_id);
