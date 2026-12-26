import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_ACCOUNTS = 5;
export const GB = 1024 * 1024 * 1024;
export const MB = 1024 * 1024;

export interface VyntraConfig {
  port: number;
  host: string;
  dataDir: string;
  storageDir: string;
  sharedStorageDir: string;
  usersDir: string;
  thumbnailsDir: string;
  transcodedDir: string;
  tempDir: string;
  subtitlesDir: string;
  backupsDir: string;
  dbPath: string;
  migrationsDir: string;
  sessionSecret: string;
  tokenEncryptionKey: string;
  adminPasscodeEnv: string;
  sessionTtlHours: number;
  maxConcurrentTranscodes: number;
  maxConcurrentStreams: number;
  defaultQuotaBytes: number;
  minFreeDiskBytes: number;
  monitorIntervalMs: number;
  uploadChunkBytes: number;
}

let cachedSecret = '';

export function resolveConfig(overrides: Partial<VyntraConfig> = {}): VyntraConfig {
  const cwd = process.cwd();
  const dataDir = path.resolve(overrides.dataDir || process.env.VYNTRA_DATA_DIR || path.join(cwd, 'vyntra-data'));
  const storageDir = path.resolve(overrides.storageDir || process.env.VYNTRA_STORAGE_DIR || path.join(dataDir, 'storage'));
  const backupsDir = path.resolve(overrides.backupsDir || process.env.VYNTRA_BACKUP_DIR || path.join(dataDir, 'backups'));
  const dbPath = path.resolve(overrides.dbPath || process.env.VYNTRA_DB_PATH || path.join(dataDir, 'vyntra.db'));

  if (!cachedSecret) {
    cachedSecret = process.env.VYNTRA_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
  }

  const config: VyntraConfig = {
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host || process.env.VYNTRA_HOST || '0.0.0.0',
    dataDir,
    storageDir,
    sharedStorageDir: path.resolve(
      overrides.sharedStorageDir || process.env.VYNTRA_SHARED_STORAGE_DIR || path.join(storageDir, 'shared')
    ),
    usersDir: path.join(storageDir, 'users'),
    thumbnailsDir: path.join(storageDir, 'thumbnails'),
    transcodedDir: path.join(storageDir, 'transcoded'),
    tempDir: path.join(storageDir, 'temp'),
    subtitlesDir: path.join(storageDir, 'subtitles'),
    backupsDir,
    dbPath,
    migrationsDir: path.resolve(overrides.migrationsDir || path.join(cwd, 'migrations')),
    sessionSecret: overrides.sessionSecret || cachedSecret,
    tokenEncryptionKey:
      overrides.tokenEncryptionKey ||
      process.env.VYNTRA_TOKEN_ENCRYPTION_KEY?.trim() ||
      `vyntra-gdrive:${overrides.sessionSecret || cachedSecret}`,
    adminPasscodeEnv: overrides.adminPasscodeEnv ?? (process.env.VYNTRA_ADMIN_PASSCODE?.trim() || ''),
    sessionTtlHours: Number(overrides.sessionTtlHours ?? process.env.VYNTRA_SESSION_TTL_HOURS ?? 168),
    maxConcurrentTranscodes: Math.max(1, Number(overrides.maxConcurrentTranscodes ?? process.env.VYNTRA_MAX_CONCURRENT_TRANSCODES ?? 1)),
    maxConcurrentStreams: Math.max(1, Number(overrides.maxConcurrentStreams ?? process.env.VYNTRA_MAX_CONCURRENT_STREAMS ?? 10)),
    defaultQuotaBytes: Math.max(MB, Number(overrides.defaultQuotaBytes ?? Number(process.env.VYNTRA_DEFAULT_QUOTA_GB ?? 100) * GB)),
    minFreeDiskBytes: Math.max(16 * MB, Number(overrides.minFreeDiskBytes ?? Number(process.env.VYNTRA_MIN_FREE_DISK_MB ?? 1024) * MB)),
    monitorIntervalMs: Math.max(1000, Number(overrides.monitorIntervalMs ?? process.env.VYNTRA_MONITOR_INTERVAL_MS ?? 2000)),
    uploadChunkBytes: Math.max(1024, Math.min(32 * MB, Number(overrides.uploadChunkBytes ?? Number(process.env.VYNTRA_UPLOAD_CHUNK_MB ?? 8) * MB))),
  };

  ensureDirectories(config);
  return config;
}

export function ensureDirectories(config: VyntraConfig): void {
  const dirs = [
    config.dataDir,
    config.storageDir,
    config.sharedStorageDir,
    config.usersDir,
    config.thumbnailsDir,
    config.transcodedDir,
    config.tempDir,
    config.subtitlesDir,
    config.backupsDir,
    path.dirname(config.dbPath),
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  }
}

export const config = resolveConfig();
