-- Additive migration for Avatar-based PIN Login.
-- Preserves all existing user accounts, sessions, files, quotas, and roles.
-- Existing accounts start with pin_hash = NULL until a PIN is configured.

ALTER TABLE users ADD COLUMN pin_hash TEXT;
ALTER TABLE users ADD COLUMN avatar_color TEXT NOT NULL DEFAULT '';
