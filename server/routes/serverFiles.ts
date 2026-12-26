import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { AuthUser, createAuthMiddleware } from '../middleware.ts';
import {
  contentDispositionAttachment,
  newId,
  sha256Hex,
  signTicket,
  writeAuditLog,
} from '../security.ts';
import {
  ServerPathError,
  assertSafeStorageRoot,
  isProtectedName,
  parseRelativeSegments,
  resolveConfinedPath,
  validateSingleEntryName,
} from '../serverFilesSecurity.ts';
import { computeDirBytes, getDiskSpace, getUserQuotaSummary, guessMimeType } from '../storage.ts';

const MAX_DIRECT_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB
const MAX_LIST_ENTRIES = 500;
const MAX_SUBFOLDER_SCAN = 200;

interface SharedFolderRow {
  id: string;
  name: string;
  relative_path: string;
  description: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface SharedFolderPermRow {
  id: string;
  shared_folder_id: string;
  user_id: string;
  permission: 'read' | 'read_write';
  granted_by: string | null;
  created_at: string;
  updated_at: string;
}

interface ResolvedScope {
  scope: 'server' | 'shared';
  baseDir: string;
  rootLabel: string;
  permission: 'read' | 'read_write';
  sharedFolder: SharedFolderRow | null;
}

function sendError(res: Response, err: unknown, vdb: VyntraDB, req: Request, action = 'server_file_error'): void {
  if (err instanceof ServerPathError) {
    if (err.status === 403) {
      writeAuditLog(vdb, {
        actorUserId: req.user?.id ?? null,
        actorUsername: req.user?.username ?? 'anonymous',
        action: err.code === 'PATH_TRAVERSAL' ? 'server_file_path_blocked' : 'server_file_access_denied',
        targetType: 'server_file',
        targetId: `${req.method} ${req.path}`,
        details: { code: err.code, reason: err.message },
        ipAddress: req.clientIp,
        status: 'denied',
      });
    }
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server file error.';
  writeAuditLog(vdb, {
    actorUserId: req.user?.id ?? null,
    actorUsername: req.user?.username ?? 'anonymous',
    action,
    targetType: 'server_file',
    targetId: `${req.method} ${req.path}`,
    details: { message: msg },
    ipAddress: req.clientIp,
    status: 'error',
  });
  res.status(500).json({ error: 'Server file operation failed.' });
}

function computeDirSizeBounded(dirPath: string, maxEntries = 2000): number {
  let total = 0;
  let visited = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0 && visited < maxEntries) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited >= maxEntries) break;
      visited++;
      if (entry.isSymbolicLink() || isProtectedName(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore disappearing file
        }
      }
    }
  }
  return total;
}

function containsSymlink(dirPath: string): boolean {
  const stack: string[] = [dirPath];
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited++;
      if (entry.isSymbolicLink()) return true;
      if (entry.isDirectory()) {
        stack.push(path.join(current, entry.name));
      }
    }
  }
  return false;
}

function listSubfoldersForMove(baseDir: string): Array<{ path: string; name: string }> {
  const out: Array<{ path: string; name: string }> = [{ path: '', name: '/ (Root)' }];
  const stack: Array<{ abs: string; rel: string; depth: number }> = [{ abs: baseDir, rel: '', depth: 0 }];
  while (stack.length > 0 && out.length < MAX_SUBFOLDER_SCAN) {
    const cur = stack.shift()!;
    if (cur.depth >= 6) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_SUBFOLDER_SCAN) break;
      if (!entry.isDirectory() || entry.isSymbolicLink() || isProtectedName(entry.name)) continue;
      const rel = cur.rel ? `${cur.rel}/${entry.name}` : entry.name;
      out.push({ path: rel, name: `/${rel}` });
      stack.push({ abs: path.join(cur.abs, entry.name), rel, depth: cur.depth + 1 });
    }
  }
  return out;
}

function makeTicketFid(scope: string, sharedFolderId: string, relPath: string): string {
  return sha256Hex(`sf:${scope}:${sharedFolderId}:${relPath}`);
}

export function createServerFilesRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();

  function getSafeSharedRoot(): string {
    fs.mkdirSync(cfg.sharedStorageDir, { recursive: true, mode: 0o750 });
    return assertSafeStorageRoot(cfg.sharedStorageDir, cfg);
  }

  function resolveScopeAccess(
    user: AuthUser,
    scopeRaw: unknown,
    sharedFolderIdRaw: unknown,
    requireWrite: boolean
  ): ResolvedScope {
    const scope = typeof scopeRaw === 'string' ? scopeRaw.trim() : '';
    const realSharedRoot = getSafeSharedRoot();

    if (scope === 'server') {
      if (user.role !== 'admin') {
        throw new ServerPathError('Only administrators can browse server storage directly.', 403, 'ADMIN_REQUIRED');
      }
      return {
        scope: 'server',
        baseDir: realSharedRoot,
        rootLabel: 'Server Storage',
        permission: 'read_write',
        sharedFolder: null,
      };
    }

    if (scope === 'shared') {
      const sharedFolderId = typeof sharedFolderIdRaw === 'string' ? sharedFolderIdRaw.trim() : '';
      if (!sharedFolderId) {
        throw new ServerPathError('Shared folder ID is required.', 400, 'INVALID_SCOPE');
      }
      const row = vdb.db
        .prepare('SELECT * FROM shared_folders WHERE id = ? LIMIT 1')
        .get(sharedFolderId) as unknown as SharedFolderRow | undefined;
      if (!row) {
        throw new ServerPathError('Shared folder not found.', 404, 'NOT_FOUND');
      }

      let permission: 'read' | 'read_write' = 'read';
      if (user.role === 'admin') {
        permission = 'read_write';
      } else {
        const perm = vdb.db
          .prepare('SELECT permission FROM shared_folder_permissions WHERE shared_folder_id = ? AND user_id = ? LIMIT 1')
          .get(row.id, user.id) as unknown as Pick<SharedFolderPermRow, 'permission'> | undefined;
        if (!perm) {
          throw new ServerPathError('You do not have permission to access this shared folder.', 403, 'ACCESS_DENIED');
        }
        permission = perm.permission === 'read_write' ? 'read_write' : 'read';
      }

      if (requireWrite && permission !== 'read_write') {
        throw new ServerPathError('You have read-only access to this shared folder.', 403, 'READ_ONLY');
      }

      const confined = resolveConfinedPath(realSharedRoot, row.relative_path, { allowRoot: false, mustExist: true });
      const stat = fs.lstatSync(confined.targetPath);
      if (!stat.isDirectory()) {
        throw new ServerPathError('Shared folder target is unavailable.', 404, 'NOT_FOUND');
      }

      return {
        scope: 'shared',
        baseDir: confined.targetPath,
        rootLabel: row.name,
        permission,
        sharedFolder: row,
      };
    }

    throw new ServerPathError('Invalid storage scope.', 400, 'INVALID_SCOPE');
  }

  function moveFileSafely(srcPath: string, destPath: string): void {
    try {
      fs.renameSync(srcPath, destPath);
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'EXDEV') {
        fs.copyFileSync(srcPath, destPath);
        fs.unlinkSync(srcPath);
        return;
      }
      throw err;
    }
  }

  function getMountedPaths(): Map<string, { id: string; name: string; permissionCount: number }> {
    const rows = vdb.db
      .prepare(
        `SELECT sf.id, sf.name, sf.relative_path,
                (SELECT COUNT(*) FROM shared_folder_permissions p WHERE p.shared_folder_id = sf.id) AS perm_count
         FROM shared_folders sf`
      )
      .all() as unknown as Array<{ id: string; name: string; relative_path: string; perm_count: number }>;
    const map = new Map<string, { id: string; name: string; permissionCount: number }>();
    for (const r of rows) {
      map.set(r.relative_path, { id: r.id, name: r.name, permissionCount: Number(r.perm_count || 0) });
    }
    return map;
  }

  function isPathMountedOrParentOfMount(relPath: string): SharedFolderRow | null {
    const rows = vdb.db.prepare('SELECT * FROM shared_folders').all() as unknown as SharedFolderRow[];
    for (const r of rows) {
      if (r.relative_path === relPath || r.relative_path.startsWith(relPath + '/')) {
        return r;
      }
    }
    return null;
  }

  function updateDescendantMountPaths(oldRel: string, newRel: string): void {
    const rows = vdb.db.prepare('SELECT id, relative_path FROM shared_folders').all() as unknown as Array<{
      id: string;
      relative_path: string;
    }>;
    const now = new Date().toISOString();
    const stmt = vdb.db.prepare('UPDATE shared_folders SET relative_path = ?, updated_at = ? WHERE id = ?');
    for (const r of rows) {
      if (r.relative_path === oldRel) {
        stmt.run(newRel, now, r.id);
      } else if (r.relative_path.startsWith(oldRel + '/')) {
        stmt.run(`${newRel}${r.relative_path.slice(oldRel.length)}`, now, r.id);
      }
    }
  }

  // Scoped download endpoint (supports Bearer header OR short-lived HMAC ticket)
  router.get('/download', (req, res) => {
    try {
      const scopeRaw = typeof req.query.scope === 'string' ? req.query.scope.trim() : '';
      const sharedFolderIdRaw = typeof req.query.sharedFolderId === 'string' ? req.query.sharedFolderId.trim() : '';
      const pathRaw = typeof req.query.path === 'string' ? req.query.path : '';

      const dummyScope = scopeRaw === 'shared' ? 'shared' : 'server';
      const relPrecheck = parseRelativeSegments(pathRaw).join('/');
      const fid = makeTicketFid(dummyScope, sharedFolderIdRaw, relPrecheck);

      const user = mw.verifyScopedTicket(req, 'server_file', fid);
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const resolved = resolveScopeAccess(user, scopeRaw, sharedFolderIdRaw, false);
      const confined = resolveConfinedPath(resolved.baseDir, pathRaw, { allowRoot: false, mustExist: true });
      const lst = fs.lstatSync(confined.targetPath);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        throw new ServerPathError('Only regular files can be downloaded.', 400, 'NOT_A_FILE');
      }

      const fileName = path.basename(confined.targetPath);
      if (isProtectedName(fileName)) {
        throw new ServerPathError('Access to protected files is forbidden.', 403, 'PROTECTED_FILE');
      }

      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'server_file_downloaded',
        targetType: 'server_file',
        targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${confined.relativePath}`,
        details: { sizeBytes: lst.size },
        ipAddress: req.clientIp,
      });

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDispositionAttachment(fileName));
      res.setHeader('Content-Length', String(lst.size));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      fs.createReadStream(confined.targetPath).pipe(res);
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_download_error');
    }
  });

  // All remaining routes require Bearer authentication
  router.use(mw.requireAuth);

  // Overview: user quota, visible shared folders, and admin-only server storage + all user quotas
  router.get('/overview', (req, res) => {
    try {
      const user = req.user!;
      const realSharedRoot = getSafeSharedRoot();
      const isAdmin = user.role === 'admin';

      const myQuota = getUserQuotaSummary(vdb, user.id, cfg.defaultQuotaBytes);

      let sharedFolders: Array<Record<string, unknown>> = [];
      if (isAdmin) {
        const rows = vdb.db
          .prepare(
            `SELECT sf.*,
                    (SELECT COUNT(*) FROM shared_folder_permissions p WHERE p.shared_folder_id = sf.id) AS permission_count
             FROM shared_folders sf
             ORDER BY sf.name COLLATE NOCASE ASC`
          )
          .all() as unknown as Array<SharedFolderRow & { permission_count: number }>;

        sharedFolders = rows.map((r) => {
          let sizeBytes = 0;
          try {
            const confined = resolveConfinedPath(realSharedRoot, r.relative_path, { allowRoot: false, mustExist: true });
            sizeBytes = computeDirSizeBounded(confined.targetPath);
          } catch {
            sizeBytes = 0;
          }
          return {
            id: r.id,
            name: r.name,
            description: r.description,
            relativePath: r.relative_path,
            permission: 'read_write',
            permissionCount: Number(r.permission_count || 0),
            sizeBytes,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        });
      } else {
        const rows = vdb.db
          .prepare(
            `SELECT sf.id, sf.name, sf.description, sf.relative_path, sf.created_at, sf.updated_at, p.permission
             FROM shared_folder_permissions p
             JOIN shared_folders sf ON sf.id = p.shared_folder_id
             WHERE p.user_id = ?
             ORDER BY sf.name COLLATE NOCASE ASC`
          )
          .all(user.id) as unknown as Array<SharedFolderRow & { permission: 'read' | 'read_write' }>;

        sharedFolders = rows.map((r) => {
          let sizeBytes = 0;
          try {
            const confined = resolveConfinedPath(realSharedRoot, r.relative_path, { allowRoot: false, mustExist: true });
            sizeBytes = computeDirSizeBounded(confined.targetPath);
          } catch {
            sizeBytes = 0;
          }
          return {
            id: r.id,
            name: r.name,
            description: r.description,
            permission: r.permission === 'read_write' ? 'read_write' : 'read',
            sizeBytes,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        });
      }

      if (!isAdmin) {
        res.json({
          isAdmin: false,
          myQuota,
          sharedFolders,
        });
        return;
      }

      const disk = getDiskSpace(realSharedRoot);
      const sharedTotalBytes = computeDirBytes(realSharedRoot);
      const usersRaw = vdb.db
        .prepare('SELECT id, username, display_name, role, is_active FROM users ORDER BY created_at ASC')
        .all() as unknown as Array<{ id: string; username: string; display_name: string; role: string; is_active: number }>;

      const users = usersRaw.map((u) => ({
        ...u,
        quota: getUserQuotaSummary(vdb, u.id, cfg.defaultQuotaBytes),
      }));

      res.json({
        isAdmin: true,
        myQuota,
        sharedFolders,
        storage: {
          rootLabel: 'Designated Server Storage',
          rootPath: realSharedRoot,
          disk,
          sharedTotalBytes,
          maxUploadBytes: MAX_DIRECT_UPLOAD_BYTES,
        },
        users,
        protectedPolicy: [
          'Linux system directories (/etc, /proc, /sys, /dev, /boot, /root, /usr, /bin, /sbin, /lib, /var/log, /run)',
          'Application code, SQLite databases, backups, and internal cache directories',
          'Credentials, SSH keys, .env files, private certificates, and symbolic links',
        ],
      });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_overview_error');
    }
  });

  // Browse directory contents inside designated server storage or permitted shared folder
  router.get('/browse', (req, res) => {
    try {
      const user = req.user!;
      const resolved = resolveScopeAccess(user, req.query.scope, req.query.sharedFolderId, false);
      const confined = resolveConfinedPath(resolved.baseDir, req.query.path, { allowRoot: true, mustExist: true });
      const lst = fs.lstatSync(confined.targetPath);
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new ServerPathError('Target is not a directory.', 400, 'NOT_A_DIRECTORY');
      }

      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
      const rawEntries = fs.readdirSync(confined.targetPath, { withFileTypes: true });
      const mountedMap = resolved.scope === 'server' && user.role === 'admin' ? getMountedPaths() : null;

      const folders: Array<{
        name: string;
        path: string;
        modifiedAt: string;
        sharedFolderId?: string;
        sharedFolderName?: string;
        permissionCount?: number;
      }> = [];
      const files: Array<{
        name: string;
        path: string;
        sizeBytes: number;
        mimeType: string;
        modifiedAt: string;
      }> = [];

      let hiddenProtectedCount = 0;

      for (const entry of rawEntries) {
        if (folders.length + files.length >= MAX_LIST_ENTRIES) break;
        if (entry.isSymbolicLink() || isProtectedName(entry.name)) {
          hiddenProtectedCount++;
          continue;
        }
        if (q && !entry.name.toLowerCase().includes(q)) continue;

        const childAbs = path.join(confined.targetPath, entry.name);
        const childRel = confined.relativePath ? `${confined.relativePath}/${entry.name}` : entry.name;
        let st: fs.Stats;
        try {
          st = fs.lstatSync(childAbs);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          hiddenProtectedCount++;
          continue;
        }
        if (st.isDirectory()) {
          const mount = mountedMap?.get(childRel);
          folders.push({
            name: entry.name,
            path: childRel,
            modifiedAt: st.mtime.toISOString(),
            ...(mount
              ? {
                  sharedFolderId: mount.id,
                  sharedFolderName: mount.name,
                  permissionCount: mount.permissionCount,
                }
              : {}),
          });
        } else if (st.isFile()) {
          files.push({
            name: entry.name,
            path: childRel,
            sizeBytes: st.size,
            mimeType: guessMimeType(entry.name),
            modifiedAt: st.mtime.toISOString(),
          });
        }
      }

      folders.sort((a, b) => a.name.localeCompare(b.name));
      files.sort((a, b) => a.name.localeCompare(b.name));

      const breadcrumbs: Array<{ name: string; path: string }> = [{ name: resolved.rootLabel, path: '' }];
      let running = '';
      for (const seg of confined.segments) {
        running = running ? `${running}/${seg}` : seg;
        breadcrumbs.push({ name: seg, path: running });
      }

      res.json({
        scope: resolved.scope,
        sharedFolderId: resolved.sharedFolder?.id || null,
        permission: resolved.permission,
        currentPath: confined.relativePath,
        breadcrumbs,
        folders,
        files,
        allFolders: resolved.permission === 'read_write' ? listSubfoldersForMove(resolved.baseDir) : [],
        disk: getDiskSpace(resolved.baseDir),
        hiddenProtectedCount,
      });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_browse_error');
    }
  });

  // Create directory inside designated server storage or read_write shared folder
  router.post('/folder', (req, res) => {
    try {
      const user = req.user!;
      const resolved = resolveScopeAccess(user, req.body?.scope, req.body?.sharedFolderId, true);
      const name = validateSingleEntryName(req.body?.name);
      const parent = resolveConfinedPath(resolved.baseDir, req.body?.parentPath, { allowRoot: true, mustExist: true });
      const parentStat = fs.lstatSync(parent.targetPath);
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        throw new ServerPathError('Parent directory not found.', 404, 'NOT_FOUND');
      }

      const relTarget = parent.relativePath ? `${parent.relativePath}/${name}` : name;
      const dest = resolveConfinedPath(resolved.baseDir, relTarget, { allowRoot: false, mustExist: false });
      if (fs.existsSync(dest.targetPath)) {
        res.status(409).json({ error: 'A file or folder with that name already exists.' });
        return;
      }

      fs.mkdirSync(dest.targetPath, { mode: 0o750 });

      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'server_file_mkdir',
        targetType: 'server_file',
        targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${dest.relativePath}`,
        ipAddress: req.clientIp,
      });

      res.status(201).json({ ok: true, name, path: dest.relativePath });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_mkdir_error');
    }
  });

  // Raw streaming upload into designated server storage or read_write shared folder
  router.post('/upload', (req, res) => {
    let resolved: ResolvedScope;
    let fileName: string;
    let destPath: string;
    let destRel: string;
    try {
      const user = req.user!;
      resolved = resolveScopeAccess(user, req.query.scope, req.query.sharedFolderId, true);
      fileName = validateSingleEntryName(req.query.filename);
      const dirConfined = resolveConfinedPath(resolved.baseDir, req.query.path, { allowRoot: true, mustExist: true });
      if (!fs.lstatSync(dirConfined.targetPath).isDirectory()) {
        throw new ServerPathError('Target upload directory does not exist.', 404, 'NOT_FOUND');
      }
      const targetRel = dirConfined.relativePath ? `${dirConfined.relativePath}/${fileName}` : fileName;
      const targetConfined = resolveConfinedPath(resolved.baseDir, targetRel, { allowRoot: false, mustExist: false });
      destPath = targetConfined.targetPath;
      destRel = targetConfined.relativePath;

      if (fs.existsSync(destPath)) {
        res.status(409).json({ error: `A file named "${fileName}" already exists here.` });
        return;
      }
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_upload_error');
      return;
    }

    const declaredSize = Number(req.headers['content-length'] || 0);
    if (declaredSize > MAX_DIRECT_UPLOAD_BYTES) {
      res.status(413).json({ error: `File exceeds maximum upload size of ${Math.round(MAX_DIRECT_UPLOAD_BYTES / (1024 * 1024))} MB.` });
      return;
    }

    const disk = getDiskSpace(resolved.baseDir);
    const minFree = vdb.getIntSetting('min_free_disk_bytes', cfg.minFreeDiskBytes);
    if (disk.totalBytes > 0 && disk.availableBytes - declaredSize < minFree) {
      res.status(507).json({ error: 'Insufficient physical disk space on the server.' });
      return;
    }

    const tempPath = path.join(cfg.tempDir, `sf-${newId()}.part`);
    let writeStream: fs.WriteStream | null = null;
    let received = 0;
    let aborted = false;

    const cleanupTemp = () => {
      try {
        writeStream?.destroy();
      } catch {
        // ignore
      }
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        // ignore
      }
    };

    try {
      writeStream = fs.createWriteStream(tempPath, { mode: 0o640 });
    } catch (err) {
      cleanupTemp();
      sendError(res, err, vdb, req, 'server_file_upload_error');
      return;
    }

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > MAX_DIRECT_UPLOAD_BYTES) {
        aborted = true;
        cleanupTemp();
        if (!res.headersSent) {
          res.status(413).json({ error: `File exceeds maximum upload size of ${Math.round(MAX_DIRECT_UPLOAD_BYTES / (1024 * 1024))} MB.` });
        }
        req.destroy();
        return;
      }
      if (!writeStream!.write(chunk)) {
        req.pause();
        writeStream!.once('drain', () => req.resume());
      }
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
      if (!res.headersSent) {
        res.status(400).json({ error: 'Upload stream interrupted.' });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      writeStream!.end(() => {
        try {
          if (fs.existsSync(destPath)) {
            cleanupTemp();
            res.status(409).json({ error: `A file named "${fileName}" already exists here.` });
            return;
          }
          const latestDisk = getDiskSpace(resolved.baseDir);
          if (latestDisk.totalBytes > 0 && latestDisk.availableBytes < minFree) {
            cleanupTemp();
            res.status(507).json({ error: 'Insufficient physical disk space on the server.' });
            return;
          }
          moveFileSafely(tempPath, destPath);
          fs.chmodSync(destPath, 0o640);

          writeAuditLog(vdb, {
            actorUserId: req.user!.id,
            actorUsername: req.user!.username,
            action: 'server_file_uploaded',
            targetType: 'server_file',
            targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${destRel}`,
            details: { sizeBytes: received },
            ipAddress: req.clientIp,
          });

          res.status(201).json({
            ok: true,
            name: fileName,
            path: destRel,
            sizeBytes: received,
          });
        } catch (err) {
          cleanupTemp();
          sendError(res, err, vdb, req, 'server_file_upload_error');
        }
      });
    });
  });

  // Issue short-lived HMAC download ticket for streaming large files safely
  router.post('/download-ticket', (req, res) => {
    try {
      const user = req.user!;
      const resolved = resolveScopeAccess(user, req.body?.scope, req.body?.sharedFolderId, false);
      const confined = resolveConfinedPath(resolved.baseDir, req.body?.path, { allowRoot: false, mustExist: true });
      const lst = fs.lstatSync(confined.targetPath);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        throw new ServerPathError('Only regular files can be downloaded.', 400, 'NOT_A_FILE');
      }
      const fid = makeTicketFid(resolved.scope, resolved.sharedFolder?.id || '', confined.relativePath);
      const expiresInSeconds = 120;
      const ticket = signTicket(
        {
          uid: user.id,
          sid: user.session_id,
          fid,
          purpose: 'server_file',
          exp: Date.now() + expiresInSeconds * 1000,
        },
        cfg.sessionSecret
      );
      res.json({ ticket, expiresInSeconds, filename: path.basename(confined.targetPath), path: confined.relativePath });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_ticket_error');
    }
  });

  // Rename file or folder inside designated server storage or read_write shared folder
  router.patch('/rename', (req, res) => {
    try {
      const user = req.user!;
      const resolved = resolveScopeAccess(user, req.body?.scope, req.body?.sharedFolderId, true);
      const src = resolveConfinedPath(resolved.baseDir, req.body?.path, { allowRoot: false, mustExist: true });
      const newName = validateSingleEntryName(req.body?.newName);

      const parentRel = src.segments.slice(0, -1).join('/');
      const destRel = parentRel ? `${parentRel}/${newName}` : newName;
      const dest = resolveConfinedPath(resolved.baseDir, destRel, { allowRoot: false, mustExist: false });

      if (src.relativePath === dest.relativePath) {
        res.json({ ok: true, path: dest.relativePath, name: newName });
        return;
      }
      if (fs.existsSync(dest.targetPath)) {
        res.status(409).json({ error: 'An item with that name already exists.' });
        return;
      }

      fs.renameSync(src.targetPath, dest.targetPath);

      if (resolved.scope === 'server' && user.role === 'admin') {
        updateDescendantMountPaths(src.relativePath, dest.relativePath);
      }

      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'server_file_renamed',
        targetType: 'server_file',
        targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${src.relativePath}`,
        details: { newPath: dest.relativePath },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true, path: dest.relativePath, name: newName });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_rename_error');
    }
  });

  // Move file or folder within the same authorized storage scope
  router.post('/move', (req, res) => {
    try {
      const user = req.user!;
      const resolved = resolveScopeAccess(user, req.body?.scope, req.body?.sharedFolderId, true);
      const src = resolveConfinedPath(resolved.baseDir, req.body?.path, { allowRoot: false, mustExist: true });
      const destDir = resolveConfinedPath(resolved.baseDir, req.body?.destinationDir, { allowRoot: true, mustExist: true });
      if (!fs.lstatSync(destDir.targetPath).isDirectory()) {
        throw new ServerPathError('Destination must be an existing folder.', 400, 'NOT_A_DIRECTORY');
      }

      const name = path.basename(src.targetPath);
      const destRel = destDir.relativePath ? `${destDir.relativePath}/${name}` : name;
      const dest = resolveConfinedPath(resolved.baseDir, destRel, { allowRoot: false, mustExist: false });

      if (src.relativePath === dest.relativePath) {
        res.json({ ok: true, path: dest.relativePath });
        return;
      }
      if (destDir.relativePath === src.relativePath || destDir.relativePath.startsWith(src.relativePath + '/')) {
        res.status(400).json({ error: 'Cannot move a folder into itself or a subfolder.' });
        return;
      }
      if (fs.existsSync(dest.targetPath)) {
        res.status(409).json({ error: 'An item with the same name already exists in the destination folder.' });
        return;
      }

      fs.renameSync(src.targetPath, dest.targetPath);

      if (resolved.scope === 'server' && user.role === 'admin') {
        updateDescendantMountPaths(src.relativePath, dest.relativePath);
      }

      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'server_file_moved',
        targetType: 'server_file',
        targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${src.relativePath}`,
        details: { destination: dest.relativePath },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true, path: dest.relativePath });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_move_error');
    }
  });

  // Delete file or folder inside designated server storage or read_write shared folder
  router.delete('/item', (req, res) => {
    try {
      const user = req.user!;
      const scopeRaw = req.query.scope ?? req.body?.scope;
      const sharedFolderIdRaw = req.query.sharedFolderId ?? req.body?.sharedFolderId;
      const pathRaw = req.query.path ?? req.body?.path;

      const resolved = resolveScopeAccess(user, scopeRaw, sharedFolderIdRaw, true);
      const target = resolveConfinedPath(resolved.baseDir, pathRaw, { allowRoot: false, mustExist: true });
      const lst = fs.lstatSync(target.targetPath);
      if (lst.isSymbolicLink()) {
        throw new ServerPathError('Symbolic links cannot be managed through Vyntra.', 403, 'SYMLINK_BLOCKED');
      }

      if (resolved.scope === 'server') {
        const mounted = isPathMountedOrParentOfMount(target.relativePath);
        if (mounted) {
          res.status(409).json({
            error: `Remove the shared folder registration for "${mounted.name}" before deleting this directory.`,
          });
          return;
        }
      }

      if (lst.isDirectory()) {
        if (containsSymlink(target.targetPath)) {
          throw new ServerPathError('Refusing to delete a folder containing symbolic links.', 403, 'SYMLINK_BLOCKED');
        }
        fs.rmSync(target.targetPath, { recursive: true, force: false });
      } else {
        fs.unlinkSync(target.targetPath);
      }

      writeAuditLog(vdb, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'server_file_deleted',
        targetType: 'server_file',
        targetId: `${resolved.scope}:${resolved.sharedFolder?.id || 'root'}:${target.relativePath}`,
        details: { kind: lst.isDirectory() ? 'folder' : 'file' },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, vdb, req, 'server_file_delete_error');
    }
  });

  // ---- Admin-only Shared Folder & Permission Management ----

  router.post('/shared-folders', mw.requireAdmin, (req, res) => {
    try {
      const realSharedRoot = getSafeSharedRoot();
      const name = validateSingleEntryName(req.body?.name);
      const description = String(req.body?.description || '').trim().slice(0, 240);
      const rawRel = typeof req.body?.relativePath === 'string' && req.body.relativePath.trim()
        ? req.body.relativePath.trim()
        : name;

      const confined = resolveConfinedPath(realSharedRoot, rawRel, { allowRoot: false, mustExist: false });
      const existing = vdb.db
        .prepare('SELECT id FROM shared_folders WHERE relative_path = ? LIMIT 1')
        .get(confined.relativePath);
      if (existing) {
        res.status(409).json({ error: 'This folder is already registered as a shared folder.' });
        return;
      }

      if (!fs.existsSync(confined.targetPath)) {
        fs.mkdirSync(confined.targetPath, { recursive: true, mode: 0o750 });
      } else {
        const lst = fs.lstatSync(confined.targetPath);
        if (lst.isSymbolicLink() || !lst.isDirectory()) {
          throw new ServerPathError('Shared folder target must be a real directory.', 400, 'NOT_A_DIRECTORY');
        }
      }

      const id = newId();
      const now = new Date().toISOString();
      vdb.db
        .prepare(
          `INSERT INTO shared_folders (id, name, relative_path, description, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, name, confined.relativePath, description, req.user!.id, now, now);

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'shared_folder_created',
        targetType: 'shared_folder',
        targetId: id,
        details: { name, relativePath: confined.relativePath },
        ipAddress: req.clientIp,
      });

      res.status(201).json({
        sharedFolder: {
          id,
          name,
          relativePath: confined.relativePath,
          description,
          permission: 'read_write',
          permissionCount: 0,
          createdAt: now,
          updatedAt: now,
        },
      });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_create_error');
    }
  });

  router.patch('/shared-folders/:id', mw.requireAdmin, (req, res) => {
    try {
      const existing = vdb.db
        .prepare('SELECT * FROM shared_folders WHERE id = ? LIMIT 1')
        .get(req.params.id) as unknown as SharedFolderRow | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }
      const name = req.body?.name !== undefined ? validateSingleEntryName(req.body.name) : existing.name;
      const description =
        req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 240) : existing.description;
      const now = new Date().toISOString();

      vdb.db
        .prepare('UPDATE shared_folders SET name = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(name, description, now, existing.id);

      res.json({ ok: true, id: existing.id, name, description });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_update_error');
    }
  });

  router.delete('/shared-folders/:id', mw.requireAdmin, (req, res) => {
    try {
      const existing = vdb.db
        .prepare('SELECT * FROM shared_folders WHERE id = ? LIMIT 1')
        .get(req.params.id) as unknown as SharedFolderRow | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }
      vdb.db.prepare('DELETE FROM shared_folders WHERE id = ?').run(existing.id);
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'shared_folder_unshared',
        targetType: 'shared_folder',
        targetId: existing.id,
        details: { name: existing.name, relativePath: existing.relative_path },
        ipAddress: req.clientIp,
      });
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_delete_error');
    }
  });

  router.get('/shared-folders/:id/permissions', mw.requireAdmin, (req, res) => {
    try {
      const folder = vdb.db
        .prepare('SELECT id, name, relative_path, description FROM shared_folders WHERE id = ? LIMIT 1')
        .get(req.params.id) as unknown as Pick<SharedFolderRow, 'id' | 'name' | 'relative_path' | 'description'> | undefined;
      if (!folder) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }
      const permissions = vdb.db
        .prepare(
          `SELECT p.id, p.user_id, p.permission, p.updated_at, u.username, u.display_name, u.role, u.is_active
           FROM shared_folder_permissions p
           JOIN users u ON u.id = p.user_id
           WHERE p.shared_folder_id = ?
           ORDER BY u.display_name COLLATE NOCASE ASC`
        )
        .all(folder.id);

      const users = vdb.db
        .prepare('SELECT id, username, display_name, role, is_active FROM users WHERE role != ? ORDER BY display_name COLLATE NOCASE ASC')
        .all('admin');

      res.json({ folder, permissions, users });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_perms_error');
    }
  });

  router.put('/shared-folders/:id/permissions', mw.requireAdmin, (req, res) => {
    try {
      const folder = vdb.db
        .prepare('SELECT id, name FROM shared_folders WHERE id = ? LIMIT 1')
        .get(req.params.id) as unknown as Pick<SharedFolderRow, 'id' | 'name'> | undefined;
      if (!folder) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }
      const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
      const permission = req.body?.permission === 'read_write' ? 'read_write' : req.body?.permission === 'read' ? 'read' : '';
      if (!userId || !permission) {
        res.status(400).json({ error: 'Valid userId and permission (read or read_write) are required.' });
        return;
      }

      const targetUser = vdb.db
        .prepare('SELECT id, username, role FROM users WHERE id = ? LIMIT 1')
        .get(userId) as unknown as { id: string; username: string; role: string } | undefined;
      if (!targetUser) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      const now = new Date().toISOString();
      vdb.db
        .prepare(
          `INSERT INTO shared_folder_permissions (id, shared_folder_id, user_id, permission, granted_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(shared_folder_id, user_id) DO UPDATE SET permission = excluded.permission, granted_by = excluded.granted_by, updated_at = excluded.updated_at`
        )
        .run(newId(), folder.id, userId, permission, req.user!.id, now, now);

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'shared_folder_permission_updated',
        targetType: 'shared_folder',
        targetId: folder.id,
        details: { userId, username: targetUser.username, permission },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true, sharedFolderId: folder.id, userId, permission });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_perms_update_error');
    }
  });

  router.delete('/shared-folders/:id/permissions/:userId', mw.requireAdmin, (req, res) => {
    try {
      const folder = vdb.db
        .prepare('SELECT id FROM shared_folders WHERE id = ? LIMIT 1')
        .get(req.params.id);
      if (!folder) {
        res.status(404).json({ error: 'Shared folder not found.' });
        return;
      }
      vdb.db
        .prepare('DELETE FROM shared_folder_permissions WHERE shared_folder_id = ? AND user_id = ?')
        .run(req.params.id, req.params.userId);

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'shared_folder_permission_revoked',
        targetType: 'shared_folder',
        targetId: req.params.id,
        details: { userId: req.params.userId },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, vdb, req, 'shared_folder_perms_delete_error');
    }
  });

  return router;
}
