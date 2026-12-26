#!/usr/bin/env bash
set -euo pipefail

# Standalone integrity verification helper for Vyntra backup directories.
BACKUP_DIR="${1:-}"
if [[ -z "${BACKUP_DIR}" || ! -f "${BACKUP_DIR}/manifest.json" || ! -f "${BACKUP_DIR}/vyntra.db" ]]; then
  echo "Usage: $0 /path/to/vyntra-backup-folder"
  exit 1
fi

EXPECTED_DB_SHA="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).dbSha256)" "${BACKUP_DIR}/manifest.json")"
ACTUAL_DB_SHA="$(sha256sum "${BACKUP_DIR}/vyntra.db" | awk '{print $1}')"

if [[ "${EXPECTED_DB_SHA}" != "${ACTUAL_DB_SHA}" ]]; then
  echo "FAIL: vyntra.db SHA-256 mismatch!"
  exit 2
fi

echo "OK: vyntra.db checksum verified (${ACTUAL_DB_SHA})"
sqlite3 "${BACKUP_DIR}/vyntra.db" "PRAGMA integrity_check;" | grep -qx "ok" && echo "OK: SQLite integrity_check passed"
