#!/usr/bin/env bash
set -euo pipefail

# Vyntra Kali Linux Installation Script
# Installs prerequisites, sets up a dedicated non-root user, configures storage paths, builds frontend, and prepares systemd.

VYNTRA_USER="vyntra"
APP_DIR="/opt/vyntra"
DATA_DIR="/var/lib/vyntra"
BACKUP_DIR="/var/backups/vyntra"
ENV_FILE="/etc/vyntra/vyntra.env"

if [[ $EUID -ne 0 ]]; then
  echo "Run this installer with sudo (it configures a non-root 'vyntra' service account)."
  exit 1
fi

echo "[1/6] Installing system packages (ffmpeg, nodejs, sqlite3, curl)..."
apt-get update -y
apt-get install -y ffmpeg sqlite3 curl ca-certificates

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 22 ]]; then
  echo "Node.js 22+ is required for built-in node:sqlite support. Install Node.js 22 LTS and re-run."
  exit 1
fi

echo "[2/6] Creating dedicated non-root service account '${VYNTRA_USER}'..."
if ! id "${VYNTRA_USER}" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "${VYNTRA_USER}"
fi

echo "[3/6] Creating configurable storage and backup directories..."
mkdir -p "${APP_DIR}" "${DATA_DIR}/storage/"{users,thumbnails,transcoded,temp,subtitles} "${BACKUP_DIR}" /etc/vyntra
chown -R "${VYNTRA_USER}:${VYNTRA_USER}" "${DATA_DIR}" "${BACKUP_DIR}"
chmod 750 "${DATA_DIR}" "${BACKUP_DIR}"

echo "[4/6] Copying application and installing production build..."
cp -a . "${APP_DIR}/"
chown -R "${VYNTRA_USER}:${VYNTRA_USER}" "${APP_DIR}"
su -s /bin/bash "${VYNTRA_USER}" -c "cd '${APP_DIR}' && npm ci && npm run build"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[5/6] Generating ${ENV_FILE} with random session secret..."
  SECRET="$(openssl rand -hex 32)"
  cat > "${ENV_FILE}" <<EOF
PORT=3000
VYNTRA_HOST=0.0.0.0
VYNTRA_DATA_DIR=${DATA_DIR}
VYNTRA_STORAGE_DIR=${DATA_DIR}/storage
VYNTRA_BACKUP_DIR=${BACKUP_DIR}
VYNTRA_DB_PATH=${DATA_DIR}/vyntra.db
VYNTRA_SESSION_SECRET=${SECRET}
VYNTRA_MAX_CONCURRENT_TRANSCODES=1
VYNTRA_DEFAULT_QUOTA_GB=100
VYNTRA_MIN_FREE_DISK_MB=1024
EOF
  chown root:"${VYNTRA_USER}" "${ENV_FILE}"
  chmod 640 "${ENV_FILE}"
else
  echo "[5/6] Existing ${ENV_FILE} preserved."
fi

echo "[6/6] Installing systemd unit..."
cp "${APP_DIR}/deploy/vyntra.service" /etc/systemd/system/vyntra.service
systemctl daemon-reload
systemctl enable vyntra.service

echo ""
echo "Vyntra installed cleanly!"
echo "Start service:   sudo systemctl start vyntra"
echo "Check logs:      sudo journalctl -u vyntra -f"
echo "Local LAN URL:   http://$(hostname -I | awk '{print $1}'):3000"
echo "First run:       Open the URL above to claim the administrator account."
