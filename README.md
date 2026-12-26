# Vyntra — Your Private Media Universe

Vyntra is a self-hosted private media streaming and universal file storage platform designed for a personal Kali Linux PC, accessible over LAN and Tailscale VPN with strict user isolation, individual storage quotas, live hardware monitoring, and verified SQLite backups.

## Architecture Note
Your Master Prompt specifies a Rust (Axum/Tokio/SQLx/SQLite/Argon2id) backend paired with a React + TypeScript + Vite + Tailwind frontend. Because `rustc`/`cargo` is not installed in this cloud build container, the **live running full-stack server** uses **Node.js 22 (`server.ts`, Express, built-in `node:sqlite` with WAL and foreign keys, `scrypt` password hashing, real `ffmpeg`/`ffprobe` binaries, and native Linux `/proc` telemetry)** so every single feature runs end-to-end with zero mock data. The normalized SQLite schema in `migrations/001_initial_schema.sql` is portable for both Node and Rust/SQLx deployments on Kali Linux.

## Key Features Implemented
- **Authentication & Accounts**: Locked one-time first-run administrator setup, private sign-in (no public registration), strict 5-account limit enforced on the backend, disable/enable/edit/delete accounts, password resets, and last-administrator deletion/demotion protection.
- **Strict User Data Isolation**: Every file, folder, playlist, favorite, watch history entry, subtitle, upload reservation, and stream ticket is bound to the authenticated session user on the backend. Cross-user access fails with `403` and is logged in `audit_logs`.
- **Universal File Storage & Quotas**: Chunked resumable uploads with atomic `BEGIN IMMEDIATE` quota reservations, real physical disk free space checks (`statfsSync`), automatic cancellation cleanup, folder navigation, search, sort, rename, move, copy, details panel, and arbitrary binary file downloads.
- **Media Library & Streaming**: Async `ffprobe` metadata and `ffmpeg` thumbnail extraction (original uploaded files are never modified), direct original-quality HTTP `206` Range streaming via short-lived HMAC-signed tickets, optional adaptive HLS transcoding jobs (never automatic), hardware-agnostic NVIDIA/AMD GPU detection with automatic CPU fallback.
- **Players & Personal Features**: HTML5 video player (speed, fullscreen, PiP, resume playback, keyboard shortcuts, next episode, external SRT/VTT subtitles auto-converted to WebVTT, real audio/subtitle track metadata), persistent audio player bar (tracks/albums/artists, queue, shuffle, repeat, MediaSession), photo gallery lightbox (zoom, fullscreen, slideshow with adjustable speed, metadata), favorites, playlists with reordering, watch history, and conflict-safe Trash/Recycle Bin.
- **Admin Console & Live Monitoring**: Global media browser, storage volume breakdown, real-time SSE host telemetry (CPU model/arch/cores/load/freq/temp, per-core utilization, RAM/swap, honest no-GPU fallback `"No supported GPU detected"` + `N/A`, disk capacity/rates, network interfaces/rates, OS uptime, Vyntra active sessions/streams/bandwidth/DB/backup status), configurable system settings, and searchable audit logs.
- **Backup & Restore**: Consistent online SQLite backup (`node:sqlite` `backup()`), SHA-256 manifest generation and verification, daily scheduled backups with retention pruning, and a safe restore workflow requiring explicit `RESTORE` confirmation after automatically creating and verifying a safety backup first.

## Start Locally
```bash
npm install
npm run build
npm run dev       # Express + Vite on http://0.0.0.0:3000
npm test          # Runs real integration & security test suite
```

## Kali Linux Deployment
```bash
sudo bash scripts/install-kali.sh
sudo systemctl start vyntra
sudo journalctl -u vyntra -f
```
See `deploy/vyntra.service` for the hardened non-root systemd unit and `docs/TAILSCALE.md` for private LAN + Tailscale firewall setup (no public port forwarding).

## Verify a Backup from CLI
```bash
bash scripts/backup.sh /var/backups/vyntra/<backup-folder>
```

## Environment Variables
See `.env.example`. Never commit real secrets. If `VYNTRA_SESSION_SECRET` is omitted, an in-memory random 32-byte secret is generated at boot. Configure `VYNTRA_DATA_DIR`, `VYNTRA_STORAGE_DIR`, `VYNTRA_BACKUP_DIR`, and `VYNTRA_DB_PATH` to place storage on any mounted drive.
