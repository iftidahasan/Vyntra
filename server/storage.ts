import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { VyntraConfig } from './config.ts';
import type { VyntraDB } from './db.ts';
import { resolveSafePath } from './security.ts';

export type FileCategory =
  | 'movie'
  | 'tv'
  | 'video'
  | 'audio'
  | 'image'
  | 'pdf'
  | 'document'
  | 'archive'
  | 'software'
  | 'other';

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.ogv', '.flv', '.wmv', '.ts', '.mts']);
const AUDIO_EXTS = new Set(['.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.opus', '.wma', '.aiff', '.alac']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.svg', '.avif', '.heic', '.heif', '.tiff', '.tif']);
const DOC_EXTS = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.txt', '.md', '.csv', '.rtf', '.json', '.xml', '.epub', '.srt', '.vtt']);
const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.tgz']);
const SOFTWARE_EXTS = new Set(['.exe', '.msi', '.deb', '.rpm', '.appimage', '.dmg', '.pkg', '.iso', '.bin', '.apk', '.sh', '.py', '.js', '.rs', '.wasm']);

export function detectCategory(filename: string, mimeType = '', override?: string | null): FileCategory {
  if (override && ['movie', 'tv', 'video', 'audio', 'image', 'pdf', 'document', 'archive', 'software', 'other'].includes(override)) {
    return override as FileCategory;
  }
  const ext = path.extname(filename).toLowerCase();
  const mime = mimeType.toLowerCase();

  // Simple TV episode filename pattern detection (e.g., S01E02 or 1x02)
  if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) {
    if (/[.\s_-]S\d{1,2}E\d{1,2}[.\s_-]?/i.test(filename) || /\b\d{1,2}x\d{2}\b/i.test(filename)) {
      return 'tv';
    }
    return 'video';
  }
  if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) return 'audio';
  if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) return 'image';
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (DOC_EXTS.has(ext) || mime.startsWith('text/')) return 'document';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (SOFTWARE_EXTS.has(ext)) return 'software';
  return 'other';
}

export function guessMimeType(filename: string, supplied?: string): string {
  if (supplied && supplied !== 'application/octet-stream' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(supplied)) {
    return supplied.toLowerCase();
  }
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.ogv': 'video/ogg',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/opus',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.tiff': 'image/tiff',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json',
    '.csv': 'text/csv; charset=utf-8',
    '.zip': 'application/zip',
    '.vtt': 'text/vtt; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

export interface DiskSpaceInfo {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  availableBytes: number;
  usedPct: number;
}

export function getDiskSpace(targetDir: string): DiskSpaceInfo {
  try {
    const stat = fs.statfsSync(targetDir);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    const freeBytes = Number(stat.bfree) * Number(stat.bsize);
    const availableBytes = Number(stat.bavail) * Number(stat.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPct = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0;
    return { totalBytes, usedBytes, freeBytes, availableBytes, usedPct };
  } catch {
    return { totalBytes: 0, usedBytes: 0, freeBytes: 0, availableBytes: 0, usedPct: 0 };
  }
}

export function computeDirBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += computeDirBytes(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore disappearing temp files
        }
      }
    }
  } catch {
    // ignore missing dir
  }
  return total;
}

export interface UserQuotaSummary {
  userId: string;
  quotaBytes: number;
  usedActiveBytes: number;
  usedTrashBytes: number;
  reservedBytes: number;
  countedUsedBytes: number;
  remainingBytes: number;
  usedPct: number;
  warningThresholdPct: number;
  isWarning: boolean;
  isExceeded: boolean;
  trashCountsTowardQuota: boolean;
}

export function getUserQuotaSummary(vdb: VyntraDB, userId: string, fallbackQuotaBytes: number): UserQuotaSummary {
  const trashCounts = vdb.getBoolSetting('trash_counts_toward_quota', true);

  const qRow = vdb.db
    .prepare('SELECT quota_bytes, warning_threshold_pct FROM storage_quotas WHERE user_id = ?')
    .get(userId) as { quota_bytes: number; warning_threshold_pct: number } | undefined;
  const quotaBytes = qRow ? Number(qRow.quota_bytes) : fallbackQuotaBytes;
  const warningThresholdPct = qRow ? Number(qRow.warning_threshold_pct) : 85;

  const usageRow = vdb.db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN is_trashed = 0 THEN size_bytes ELSE 0 END), 0) AS active_bytes,
        COALESCE(SUM(CASE WHEN is_trashed = 1 THEN size_bytes ELSE 0 END), 0) AS trash_bytes
       FROM files WHERE owner_id = ?`
    )
    .get(userId) as { active_bytes: number; trash_bytes: number };

  const nowIso = new Date().toISOString();
  const resRow = vdb.db
    .prepare(
      `SELECT COALESCE(SUM(reserved_bytes), 0) AS reserved_bytes
       FROM storage_reservations
       WHERE user_id = ? AND expires_at > ?`
    )
    .get(userId, nowIso) as { reserved_bytes: number };

  const usedActiveBytes = Number(usageRow.active_bytes || 0);
  const usedTrashBytes = Number(usageRow.trash_bytes || 0);
  const reservedBytes = Number(resRow.reserved_bytes || 0);
  const countedUsedBytes = usedActiveBytes + (trashCounts ? usedTrashBytes : 0) + reservedBytes;
  const remainingBytes = Math.max(0, quotaBytes - countedUsedBytes);
  const usedPct = quotaBytes > 0 ? Number(Math.min(999, (countedUsedBytes / quotaBytes) * 100).toFixed(2)) : 100;

  return {
    userId,
    quotaBytes,
    usedActiveBytes,
    usedTrashBytes,
    reservedBytes,
    countedUsedBytes,
    remainingBytes,
    usedPct,
    warningThresholdPct,
    isWarning: usedPct >= warningThresholdPct,
    isExceeded: countedUsedBytes >= quotaBytes,
    trashCountsTowardQuota: trashCounts,
  };
}

export function buildFolderPathLabel(vdb: VyntraDB, folderId: string | null, ownerId: string): string {
  if (!folderId) return '/';
  const parts: string[] = [];
  let cursor: string | null = folderId;
  let guard = 0;
  while (cursor && guard < 32) {
    const row = vdb.db
      .prepare('SELECT id, name, parent_id FROM folders WHERE id = ? AND owner_id = ?')
      .get(cursor, ownerId) as { id: string; name: string; parent_id: string | null } | undefined;
    if (!row) break;
    parts.unshift(row.name);
    cursor = row.parent_id;
    guard++;
  }
  return '/' + parts.join('/');
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function userFilePath(cfg: VyntraConfig, ownerId: string, storageKey: string): string {
  const userDir = resolveSafePath(cfg.usersDir, ownerId);
  fs.mkdirSync(userDir, { recursive: true, mode: 0o750 });
  return resolveSafePath(userDir, storageKey);
}

export function cleanupExpiredUploads(vdb: VyntraDB, cfg: VyntraConfig): number {
  const nowIso = new Date().toISOString();
  const expired = vdb.db
    .prepare(
      `SELECT u.id, u.temp_key FROM upload_sessions u
       JOIN storage_reservations r ON r.upload_session_id = u.id
       WHERE u.status = 'active' AND r.expires_at <= ?`
    )
    .all(nowIso) as { id: string; temp_key: string }[];

  for (const row of expired) {
    try {
      const tempPath = resolveSafePath(cfg.tempDir, row.temp_key);
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // ignore unlink error
    }
    vdb.tx(() => {
      vdb.db.prepare("UPDATE upload_sessions SET status = 'failed', updated_at = ? WHERE id = ?").run(nowIso, row.id);
      vdb.db.prepare('DELETE FROM storage_reservations WHERE upload_session_id = ?').run(row.id);
    });
  }
  return expired.length;
}
