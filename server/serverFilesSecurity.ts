import fs from 'node:fs';
import path from 'node:path';
import type { VyntraConfig } from './config.ts';

/**
 * Hardcoded Linux system directories that may NEVER be designated as or escaped into
 * by the Server File Manager.
 */
const FORBIDDEN_SYSTEM_EXACT = new Set([
  '/',
  '/var',
  '/home',
  '/mnt',
  '/media',
  '/srv',
  '/opt',
]);

const FORBIDDEN_SYSTEM_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/root',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/libx32',
  '/run',
  '/snap',
  '/lost+found',
  '/var/log',
  '/var/lib',
  '/var/backups',
  '/var/cache',
  '/var/spool',
  '/var/mail',
  '/var/run',
  '/var/lock',
];

const PROTECTED_EXACT_NAMES = new Set([
  '.env',
  '.git',
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htaccess',
  '.htpasswd',
  '.bash_history',
  '.zsh_history',
  '.profile',
  '.bashrc',
  '.zshrc',
  'id_rsa',
  'id_ed25519',
  'id_dsa',
  'id_ecdsa',
  'authorized_keys',
  'known_hosts',
  'shadow',
  'gshadow',
  'passwd',
  'sudoers',
  'master.passwd',
  'node_modules',
  'vyntra.db',
  'firebase-applet-config.json',
  'firebase_applet_config.xml',
  'serviceaccount.json',
  'credentials.json',
  'secrets.json',
  'token.json',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'bun.lockb',
]);

const PROTECTED_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.db-wal',
  '.db-shm',
  '.sqlite-wal',
  '.sqlite-shm',
]);

export class ServerPathError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status = 403, code = 'PATH_BLOCKED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isProtectedName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (PROTECTED_EXACT_NAMES.has(lower)) return true;
  if (lower.startsWith('.env.') || lower.startsWith('.env-')) return true;
  if (lower.startsWith('id_rsa.') || lower.startsWith('id_ed25519.')) return true;
  if (lower.includes('credentials') && lower.endsWith('.json')) return true;
  if (lower.includes('service-account') && lower.endsWith('.json')) return true;
  const ext = path.extname(lower);
  if (PROTECTED_EXTENSIONS.has(ext)) return true;
  return false;
}

function isSameOrInside(candidate: string, parent: string): boolean {
  const normCandidate = path.resolve(candidate);
  const normParent = path.resolve(parent);
  if (normParent === path.sep) return normCandidate.startsWith(path.sep);
  return normCandidate === normParent || normCandidate.startsWith(normParent + path.sep);
}

/**
 * Verifies the configured sharedStorageDir itself is not a Linux system directory,
 * application source directory, backup folder, DB directory, or private user folder.
 */
export function assertSafeStorageRoot(rootDir: string, cfg: VyntraConfig): string {
  const resolved = path.resolve(rootDir);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(resolved);
  } catch {
    throw new ServerPathError('Designated server storage directory is unavailable.', 500, 'STORAGE_UNAVAILABLE');
  }

  if (FORBIDDEN_SYSTEM_EXACT.has(realRoot)) {
    throw new ServerPathError('System directory access is strictly forbidden.', 403, 'PROTECTED_SYSTEM_PATH');
  }
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (isSameOrInside(realRoot, prefix)) {
      throw new ServerPathError('Linux system directory access is strictly forbidden.', 403, 'PROTECTED_SYSTEM_PATH');
    }
  }

  // Block /home/<user>/.ssh or similar hidden dot-dirs directly inside home
  if (/^\/home\/[^/]+\/\.(ssh|gnupg|aws|kube|config|local)(\/|$)/i.test(realRoot)) {
    throw new ServerPathError('Sensitive user credential directory is protected.', 403, 'PROTECTED_SYSTEM_PATH');
  }

  // Block application source / runtime root directories
  const cwd = path.resolve(process.cwd());
  const forbiddenAppDirs = [
    path.join(cwd, 'server'),
    path.join(cwd, 'src'),
    path.join(cwd, 'migrations'),
    path.join(cwd, 'node_modules'),
    path.join(cwd, '.git'),
    path.join(cwd, 'dist'),
    path.join(cwd, 'tests'),
    path.join(cwd, 'public'),
    cfg.backupsDir,
    cfg.usersDir,
    cfg.tempDir,
    cfg.thumbnailsDir,
    cfg.transcodedDir,
    cfg.subtitlesDir,
    path.dirname(cfg.dbPath) === realRoot ? realRoot : '',
  ].filter(Boolean);

  if (realRoot === cwd || realRoot === path.resolve(cfg.dataDir) || realRoot === path.resolve(cfg.storageDir)) {
    throw new ServerPathError('Designated server storage cannot point to application or database root.', 403, 'PROTECTED_APP_PATH');
  }
  for (const dir of forbiddenAppDirs) {
    let realForbidden = path.resolve(dir);
    try {
      realForbidden = fs.realpathSync(dir);
    } catch {
      // ignore non-existent
    }
    if (isSameOrInside(realRoot, realForbidden) || isSameOrInside(realForbidden, realRoot)) {
      throw new ServerPathError('Designated server storage overlaps a protected directory.', 403, 'PROTECTED_APP_PATH');
    }
  }

  return realRoot;
}

/**
 * Parses and strictly validates a user-supplied relative POSIX path.
 * Returns normalized clean segments (empty array for root).
 */
export function parseRelativeSegments(rawInput: unknown): string[] {
  if (rawInput === undefined || rawInput === null || rawInput === '') return [];
  if (typeof rawInput !== 'string') {
    throw new ServerPathError('Invalid path parameter.', 400, 'INVALID_PATH');
  }
  if (rawInput.length > 1024) {
    throw new ServerPathError('Path is too long.', 400, 'INVALID_PATH');
  }
  if (rawInput.includes('\0') || /[\u0001-\u001F\u007F]/.test(rawInput)) {
    throw new ServerPathError('Path contains invalid control characters.', 400, 'INVALID_PATH');
  }

  // Decode once safely and reject double-encoding tricks
  let decoded = rawInput;
  if (rawInput.includes('%')) {
    try {
      decoded = decodeURIComponent(rawInput);
    } catch {
      throw new ServerPathError('Malformed encoded path.', 400, 'INVALID_PATH');
    }
    if (decoded.includes('%2e') || decoded.includes('%2E') || decoded.includes('%2f') || decoded.includes('%2F') || decoded.includes('%5c') || decoded.includes('%5C')) {
      throw new ServerPathError('Encoded traversal characters are not allowed.', 403, 'PATH_TRAVERSAL');
    }
  }

  // Reject backslashes, Windows drive letters, and leading absolute paths
  if (decoded.includes('\\') || /^[a-zA-Z]:/.test(decoded)) {
    throw new ServerPathError('Absolute or backslash paths are not allowed.', 403, 'PATH_TRAVERSAL');
  }

  // Strip a single optional leading slash so UI can pass "/docs/report.pdf" or "docs/report.pdf"
  const stripped = decoded.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!stripped) return [];

  const parts = stripped.split('/');
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new ServerPathError('Path traversal segments are not allowed.', 403, 'PATH_TRAVERSAL');
    }
    if (isProtectedName(part)) {
      throw new ServerPathError('Access to protected or sensitive files is forbidden.', 403, 'PROTECTED_FILE');
    }
    clean.push(part);
  }
  if (clean.length > 24) {
    throw new ServerPathError('Maximum folder depth exceeded.', 400, 'PATH_TOO_DEEP');
  }
  return clean;
}

/**
 * Validates a single file or folder name supplied for create/rename/upload.
 */
export function validateSingleEntryName(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    throw new ServerPathError('A valid name is required.', 400, 'INVALID_NAME');
  }
  const cleaned = rawName.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new ServerPathError('Invalid file or folder name.', 400, 'INVALID_NAME');
  }
  if (cleaned.includes('/') || cleaned.includes('\\')) {
    throw new ServerPathError('Name cannot contain path separators.', 400, 'INVALID_NAME');
  }
  if (cleaned.length > 200) {
    throw new ServerPathError('Name must be 200 characters or fewer.', 400, 'INVALID_NAME');
  }
  if (isProtectedName(cleaned)) {
    throw new ServerPathError('This filename is reserved or protected.', 403, 'PROTECTED_FILE');
  }
  return cleaned;
}

export interface ConfinedPathResult {
  realBase: string;
  targetPath: string;
  relativePath: string;
  segments: string[];
}

/**
 * Resolves a relative path strictly inside realBase, checking realpath on the target
 * (or closest existing ancestor) and rejecting symlinks completely.
 */
export function resolveConfinedPath(
  baseDir: string,
  rawRelativePath: unknown,
  opts: { allowRoot?: boolean; mustExist?: boolean } = {}
): ConfinedPathResult {
  const realBase = fs.realpathSync(path.resolve(baseDir));
  const segments = parseRelativeSegments(rawRelativePath);
  if (segments.length === 0 && !opts.allowRoot) {
    throw new ServerPathError('Target path cannot be the storage root.', 400, 'INVALID_PATH');
  }

  const targetPath = segments.length === 0 ? realBase : path.resolve(realBase, ...segments);
  if (targetPath !== realBase && !targetPath.startsWith(realBase + path.sep)) {
    throw new ServerPathError('Path traversal attempt blocked.', 403, 'PATH_TRAVERSAL');
  }

  // Walk each existing segment with lstat to refuse symlinks anywhere along the chain
  let cursor = realBase;
  for (let i = 0; i < segments.length; i++) {
    cursor = path.join(cursor, segments[i]);
    let lst: fs.Stats | null = null;
    try {
      lst = fs.lstatSync(cursor);
    } catch {
      if (opts.mustExist) {
        throw new ServerPathError('Item not found.', 404, 'NOT_FOUND');
      }
      // Verify parent exists as real directory inside base
      break;
    }
    if (lst.isSymbolicLink()) {
      throw new ServerPathError('Symbolic links are not allowed inside managed storage.', 403, 'SYMLINK_BLOCKED');
    }
    const realCursor = fs.realpathSync(cursor);
    if (realCursor !== realBase && !realCursor.startsWith(realBase + path.sep)) {
      throw new ServerPathError('Path escapes designated storage boundary.', 403, 'PATH_TRAVERSAL');
    }
  }

  if (opts.mustExist && segments.length > 0 && !fs.existsSync(targetPath)) {
    throw new ServerPathError('Item not found.', 404, 'NOT_FOUND');
  }

  return {
    realBase,
    targetPath,
    relativePath: segments.join('/'),
    segments,
  };
}
