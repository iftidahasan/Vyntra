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

export interface User {
  id: string;
  username: string;
  display_name: string;
  email: string;
  role: 'admin' | 'user';
  is_active: number;
  must_change_password: number;
  has_pin?: number | boolean;
  avatar_color?: string;
  last_login_at?: string | null;
  created_at?: string;
  file_count?: number;
  quota?: QuotaSummary;
}

export interface ProfileSummary {
  id: string;
  displayName: string;
  hasPin: boolean;
  avatarColor: string;
}

export interface QuotaSummary {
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

export interface FolderItem {
  id: string;
  owner_id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
  updated_at: string;
  item_count?: number;
}

export interface FileItem {
  id: string;
  owner_id?: string;
  username?: string;
  folder_id?: string | null;
  original_name: string;
  mime_type: string;
  category: FileCategory;
  size_bytes: number;
  sha256?: string;
  series_name?: string | null;
  season_number?: number | null;
  episode_number?: number | null;
  created_at: string;
  updated_at?: string;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  duration_seconds?: number | null;
  width?: number | null;
  height?: number | null;
  video_codec?: string | null;
  audio_codec?: string | null;
  frame_rate?: number | null;
  bitrate?: number | null;
  container_format?: string | null;
  thumbnail_key?: string | null;
  cover_key?: string | null;
  date_taken?: string | null;
  position_seconds?: number | null;
  watched_duration?: number | null;
  completed?: number | null;
  last_watched_at?: string | null;
  is_favorite?: number | boolean;
  folderPath?: string;
  audioTracks?: AudioTrack[];
  embeddedSubtitleTracks?: EmbeddedSubtitleTrack[];
  externalSubtitles?: ExternalSubtitle[];
  transcodes?: TranscodeJob[];
}

export interface AudioTrack {
  index: number;
  streamIndex: number;
  codec: string;
  channels: number | null;
  sampleRate: number | null;
  language: string;
  title: string;
}

export interface EmbeddedSubtitleTrack {
  index: number;
  streamIndex: number;
  codec: string;
  language: string;
  title: string;
}

export interface ExternalSubtitle {
  id: string;
  label: string;
  language: string;
  format: 'vtt' | 'srt';
  created_at: string;
}

export interface TranscodeJob {
  id: string;
  owner_id?: string;
  file_id?: string;
  original_name?: string;
  username?: string;
  profile: '480p' | '720p' | '1080p' | 'audio_mp3';
  encoder: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress_pct: number;
  error_message?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  created_at: string;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  kind: 'mixed' | 'video' | 'audio';
  item_count: number;
  created_at: string;
  updated_at: string;
}

export interface TrashItem {
  id: string;
  owner_id: string;
  item_type: 'file' | 'folder';
  item_id: string;
  original_name: string;
  original_folder_id: string | null;
  original_path_label: string;
  size_bytes: number;
  deleted_by: string;
  deleted_at: string;
}

export type ExternalVideoCategory =
  | 'movie'
  | 'tutorial'
  | 'music'
  | 'documentary'
  | 'gaming'
  | 'other';

export interface ExternalVideoItem {
  id: string;
  owner_id: string;
  owner_name?: string;
  provider: 'youtube';
  video_id: string;
  canonical_url: string;
  embed_url: string;
  thumbnail_url: string;
  title: string;
  notes: string;
  category: ExternalVideoCategory;
  start_seconds: number;
  is_favorite: number;
  is_shared: number;
  created_at: string;
  updated_at: string;
}


export interface MonitoringSnapshot {
  timestamp: string;
  cpu: {
    model: string;
    architecture: string;
    coreCount: number;
    threadCount: number;
    totalUtilizationPct: number;
    perCoreUtilizationPct: number[];
    frequencyMhz: number | null;
    loadAvg: [number, number, number];
    temperatureC: number | null;
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usedPct: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  gpu: {
    available: boolean;
    message: string;
    vendor: string | null;
    model: string | null;
    utilizationPct: number | null;
    vramTotalBytes: number | null;
    vramUsedBytes: number | null;
    temperatureC: number | null;
    powerWatts: number | null;
    encoderUtilPct: number | null;
    decoderUtilPct: number | null;
    hardwareAccelBackends: string[];
  };
  disks: Array<{
    device: string;
    mountPoint: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPct: number;
    readBytesPerSec: number | null;
    writeBytesPerSec: number | null;
    health: string;
  }>;
  network: {
    interfaces: Array<{
      name: string;
      addresses: string[];
      rxBytes: number;
      txBytes: number;
      rxBytesPerSec: number;
      txBytesPerSec: number;
    }>;
    totalRxBytes: number;
    totalTxBytes: number;
    totalRxBytesPerSec: number;
    totalTxBytesPerSec: number;
  };
  os: {
    name: string;
    kernel: string;
    hostname: string;
    systemUptimeSec: number;
    appUptimeSec: number;
    health: 'healthy' | 'degraded';
  };
  service: {
    activeUsers: number;
    activeSessions: number;
    streamingSessions: number;
    streamingBytesPerSec: number;
    activeUploads: number;
    activeTranscodes: number;
    databaseStatus: string;
    storageStatus: string;
    storageBytesUsed: number;
    trashBytesUsed: number;
    tempBytesUsed: number;
    backupStatus: string;
    lastBackupAt: string | null;
    ffmpegAvailable: boolean;
    ffprobeAvailable: boolean;
    recentErrors: Array<{ action: string; targetId: string; message: string; createdAt: string }>;
  };
}

export interface BackupRecord {
  id: string;
  backup_name: string;
  trigger_type: 'manual' | 'scheduled' | 'safety';
  status: 'running' | 'completed' | 'verified' | 'failed';
  file_count: number;
  size_bytes: number;
  db_sha256: string;
  manifest_sha256: string;
  error_message: string | null;
  created_by: string;
  created_at: string;
  completed_at: string | null;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_username: string;
  action: string;
  target_type: string;
  target_id: string;
  details_json: string;
  ip_address: string;
  status: 'ok' | 'denied' | 'error';
  created_at: string;
}

export interface GoogleDriveAccount {
  id: string;
  google_user_id: string;
  email: string;
  display_name: string;
  avatar_url: string;
  label: string;
  token_expires_at: string | null;
  quota_limit_bytes: number | null;
  quota_used_bytes: number | null;
  quota_trash_bytes: number | null;
  status: 'connected' | 'needs_reconnect';
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface GoogleDriveFile {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  size: number | null;
  modifiedTime: string | null;
  createdTime: string | null;
  trashed: boolean;
  parents: string[];
  webViewLink: string;
  canRename: boolean;
  canTrash: boolean;
  canDelete: boolean;
  canDownload: boolean;
}

export interface SharedFolderSummary {
  id: string;
  name: string;
  description: string;
  relativePath?: string;
  permission: 'read' | 'read_write';
  permissionCount?: number;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface ServerStorageInfo {
  rootLabel: string;
  rootPath: string;
  disk: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    availableBytes: number;
    usedPct: number;
  };
  sharedTotalBytes: number;
  maxUploadBytes: number;
}

export interface ServerFilesOverview {
  isAdmin: boolean;
  myQuota: QuotaSummary;
  sharedFolders: SharedFolderSummary[];
  storage?: ServerStorageInfo;
  users?: Array<{
    id: string;
    username: string;
    display_name: string;
    role: 'admin' | 'user';
    is_active: number;
    quota: QuotaSummary;
  }>;
  protectedPolicy?: string[];
}

export interface ServerFileEntry {
  name: string;
  path: string;
  sizeBytes: number;
  mimeType: string;
  modifiedAt: string;
}

export interface ServerFolderEntry {
  name: string;
  path: string;
  modifiedAt: string;
  sharedFolderId?: string;
  sharedFolderName?: string;
  permissionCount?: number;
}

export interface ServerBrowseResponse {
  scope: 'server' | 'shared';
  sharedFolderId: string | null;
  permission: 'read' | 'read_write';
  currentPath: string;
  breadcrumbs: Array<{ name: string; path: string }>;
  folders: ServerFolderEntry[];
  files: ServerFileEntry[];
  allFolders: Array<{ path: string; name: string }>;
  disk: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    availableBytes: number;
    usedPct: number;
  };
  hiddenProtectedCount: number;
}

export type AppRoute =
  | 'home'
  | 'videos'
  | 'tv'
  | 'music'
  | 'photos'
  | 'files'
  | 'server-files'
  | 'favorites'
  | 'playlists'
  | 'history'
  | 'trash'
  | 'settings'
  | 'admin-overview'
  | 'admin-users'
  | 'admin-storage'
  | 'admin-gdrive'
  | 'admin-monitoring'
  | 'admin-backups'
  | 'admin-settings'
  | 'admin-audit';
