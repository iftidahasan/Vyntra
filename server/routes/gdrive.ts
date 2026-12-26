import { Readable } from 'node:stream';
import express, { Router, type Response } from 'express';
import type { VyntraConfig } from '../config.ts';
import type { VyntraDB } from '../db.ts';
import type { createAuthMiddleware } from '../middleware.ts';
import {
  contentDispositionAttachment,
  decryptSecret,
  encryptSecret,
  newId,
  sanitizeDisplayName,
  sha256Hex,
  writeAuditLog,
} from '../security.ts';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_PROXY_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

const SAFE_ACCOUNT_COLUMNS = `
  id, google_user_id, email, display_name, avatar_url, label,
  token_expires_at, quota_limit_bytes, quota_used_bytes, quota_trash_bytes,
  status, last_synced_at, created_at, updated_at
`;

interface SafeAccountRow {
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

interface DriveAboutResponse {
  user?: {
    permissionId?: string;
    emailAddress?: string;
    displayName?: string;
    photoLink?: string;
  };
  storageQuota?: {
    limit?: string;
    usage?: string;
    usageInDrive?: string;
    usageInDriveTrash?: string;
  };
}

interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  trashed?: boolean;
  parents?: string[];
  iconLink?: string;
  thumbnailLink?: string;
  webViewLink?: string;
  capabilities?: {
    canRename?: boolean;
    canTrash?: boolean;
    canDelete?: boolean;
    canDownload?: boolean;
  };
}

const GOOGLE_EXPORT_MAP: Record<string, { mimeType: string; ext: string }> = {
  'application/vnd.google-apps.document': { mimeType: 'application/pdf', ext: '.pdf' },
  'application/vnd.google-apps.spreadsheet': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: '.xlsx',
  },
  'application/vnd.google-apps.presentation': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ext: '.pptx',
  },
  'application/vnd.google-apps.drawing': { mimeType: 'image/png', ext: '.png' },
};

function isValidDriveId(id: string): boolean {
  return id === 'root' || /^[a-zA-Z0-9_-]{3,200}$/.test(id);
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function safeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function parseNullableInt(val: string | undefined): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function createGoogleDriveRouter(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  mw: ReturnType<typeof createAuthMiddleware>
): Router {
  const router = Router();

  // Strictly Admin-only for every single route under /api/admin/gdrive
  router.use(mw.requireAuth, mw.requireAdmin);

  function markNeedsReconnect(accountId: string): void {
    try {
      vdb.db
        .prepare("UPDATE google_drive_accounts SET status = 'needs_reconnect', updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), accountId);
    } catch {
      // ignore
    }
  }

  function loadAccountToken(accountId: string): { account: SafeAccountRow; accessToken: string } | { errorStatus: number; error: string; code?: string } {
    if (!/^[a-zA-Z0-9_-]{8,100}$/.test(accountId)) {
      return { errorStatus: 400, error: 'Invalid account ID.' };
    }
    const row = vdb.db
      .prepare(`SELECT ${SAFE_ACCOUNT_COLUMNS}, encrypted_access_token FROM google_drive_accounts WHERE id = ? LIMIT 1`)
      .get(accountId) as (SafeAccountRow & { encrypted_access_token: string }) | undefined;

    if (!row) {
      return { errorStatus: 404, error: 'Google Drive account not found.' };
    }

    const token = decryptSecret(row.encrypted_access_token, cfg.tokenEncryptionKey);
    if (!token) {
      markNeedsReconnect(accountId);
      return {
        errorStatus: 409,
        code: 'GDRIVE_REAUTH_REQUIRED',
        error: 'Stored Google Drive credentials can no longer be used. Please reconnect this account.',
      };
    }

    const { encrypted_access_token: _ignored, ...account } = row;
    return { account, accessToken: token };
  }

  async function driveRequest(
    accountId: string,
    accessToken: string,
    url: string,
    init: RequestInit = {}
  ): Promise<globalThis.Response | { handled: true; status: number; body: Record<string, unknown> }> {
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${accessToken}`);
    const response = await fetch(url, { ...init, headers });

    if (response.status === 401) {
      markNeedsReconnect(accountId);
      return {
        handled: true,
        status: 409,
        body: {
          code: 'GDRIVE_REAUTH_REQUIRED',
          error: 'Google Drive authorization expired. Please reconnect this account.',
        },
      };
    }
    return response;
  }

  async function readDriveError(response: globalThis.Response): Promise<string> {
    try {
      const json = (await response.json()) as { error?: { message?: string } | string };
      if (typeof json.error === 'string') return json.error;
      if (json.error?.message) return json.error.message;
    } catch {
      // ignore
    }
    return `Google Drive request failed (${response.status}).`;
  }

  function sendHandled(res: Response, result: { status: number; body: Record<string, unknown> }): void {
    res.status(result.status).json(result.body);
  }

  // List all connected Google Drive accounts (never exposes OAuth tokens)
  router.get('/accounts', (_req, res) => {
    const rows = vdb.db
      .prepare(`SELECT ${SAFE_ACCOUNT_COLUMNS} FROM google_drive_accounts ORDER BY created_at ASC`)
      .all() as unknown as SafeAccountRow[];
    res.json({ accounts: rows });
  });

  // Connect or reconnect a Google Drive account (encrypts & stores OAuth access token server-side only)
  router.post('/accounts', async (req, res, next) => {
    try {
      const rawToken = String(req.body?.accessToken || '').trim();
      const customLabel = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : '';
      const rawExpiresIn = Number(req.body?.expiresInSec);
      const expiresInSec =
        Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? Math.min(86400, Math.round(rawExpiresIn)) : 3500;

      if (!rawToken || rawToken.length < 20 || rawToken.length > 4096) {
        res.status(400).json({ error: 'A valid Google access token is required.' });
        return;
      }

      // Verify token directly with Google Drive API and retrieve account identity + storage quota
      const aboutRes = await fetch(
        `${DRIVE_API_BASE}/about?fields=${encodeURIComponent('user(permissionId,emailAddress,displayName,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)')}`,
        { headers: { Authorization: `Bearer ${rawToken}` } }
      );

      if (!aboutRes.ok) {
        const message = await readDriveError(aboutRes);
        res.status(aboutRes.status === 401 ? 400 : 502).json({
          error: aboutRes.status === 401 ? 'Google rejected the authorization token. Please try connecting again.' : message,
        });
        return;
      }

      const about = (await aboutRes.json()) as DriveAboutResponse;
      const email = String(about.user?.emailAddress || '').trim().toLowerCase();
      if (!email) {
        res.status(502).json({ error: 'Google Drive did not return an account email address.' });
        return;
      }

      const googleUserId = about.user?.permissionId?.trim() || `email:${sha256Hex(email).slice(0, 32)}`;
      const displayName = String(about.user?.displayName || email).trim().slice(0, 120);
      const avatarUrl = safeHttpsUrl(about.user?.photoLink);
      const quotaLimit = parseNullableInt(about.storageQuota?.limit);
      const quotaUsed = parseNullableInt(about.storageQuota?.usage);
      const quotaTrash = parseNullableInt(about.storageQuota?.usageInDriveTrash);
      const encryptedToken = encryptSecret(rawToken, cfg.tokenEncryptionKey);
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

      const existing = vdb.db
        .prepare('SELECT id, label FROM google_drive_accounts WHERE google_user_id = ? LIMIT 1')
        .get(googleUserId) as { id: string; label: string } | undefined;

      const id = existing ? existing.id : newId();
      const finalLabel = customLabel || existing?.label || '';

      if (existing) {
        vdb.db
          .prepare(
            `UPDATE google_drive_accounts
             SET email = ?, display_name = ?, avatar_url = ?, label = ?,
                 encrypted_access_token = ?, token_expires_at = ?,
                 quota_limit_bytes = ?, quota_used_bytes = ?, quota_trash_bytes = ?,
                 status = 'connected', connected_by = ?, last_synced_at = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            email,
            displayName,
            avatarUrl,
            finalLabel,
            encryptedToken,
            expiresAt,
            quotaLimit,
            quotaUsed,
            quotaTrash,
            req.user!.id,
            now,
            now,
            id
          );
      } else {
        vdb.db
          .prepare(
            `INSERT INTO google_drive_accounts (
              id, google_user_id, email, display_name, avatar_url, label,
              encrypted_access_token, token_expires_at,
              quota_limit_bytes, quota_used_bytes, quota_trash_bytes,
              status, connected_by, last_synced_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?, ?)`
          )
          .run(
            id,
            googleUserId,
            email,
            displayName,
            avatarUrl,
            finalLabel,
            encryptedToken,
            expiresAt,
            quotaLimit,
            quotaUsed,
            quotaTrash,
            req.user!.id,
            now,
            now,
            now
          );
      }

      const saved = vdb.db
        .prepare(`SELECT ${SAFE_ACCOUNT_COLUMNS} FROM google_drive_accounts WHERE id = ? LIMIT 1`)
        .get(id) as unknown as SafeAccountRow;

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: existing ? 'gdrive_account_reconnected' : 'gdrive_account_connected',
        targetType: 'gdrive_account',
        targetId: id,
        details: { email },
        ipAddress: req.clientIp,
      });

      res.status(existing ? 200 : 201).json({ account: saved, reconnected: Boolean(existing) });
    } catch (err) {
      next(err);
    }
  });

  // Update friendly label for a connected Google Drive account
  router.patch('/accounts/:id', (req, res) => {
    const id = req.params.id;
    const label = String(req.body?.label ?? '').trim().slice(0, 80);
    const existing = vdb.db.prepare('SELECT id, email FROM google_drive_accounts WHERE id = ? LIMIT 1').get(id) as
      | { id: string; email: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Google Drive account not found.' });
      return;
    }
    vdb.db
      .prepare('UPDATE google_drive_accounts SET label = ?, updated_at = ? WHERE id = ?')
      .run(label, new Date().toISOString(), id);

    const updated = vdb.db
      .prepare(`SELECT ${SAFE_ACCOUNT_COLUMNS} FROM google_drive_accounts WHERE id = ? LIMIT 1`)
      .get(id) as unknown as SafeAccountRow;

    writeAuditLog(vdb, {
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'gdrive_account_updated',
      targetType: 'gdrive_account',
      targetId: id,
      details: { email: existing.email, label },
      ipAddress: req.clientIp,
    });

    res.json({ account: updated });
  });

  // Refresh quota & profile info from Google Drive API
  router.post('/accounts/:id/refresh-quota', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const result = await driveRequest(
        loaded.account.id,
        loaded.accessToken,
        `${DRIVE_API_BASE}/about?fields=${encodeURIComponent('user(emailAddress,displayName,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)')}`
      );
      if ('handled' in result) {
        sendHandled(res, result);
        return;
      }
      if (!result.ok) {
        res.status(result.status).json({ error: await readDriveError(result) });
        return;
      }

      const about = (await result.json()) as DriveAboutResponse;
      const now = new Date().toISOString();
      vdb.db
        .prepare(
          `UPDATE google_drive_accounts
           SET display_name = ?, avatar_url = ?, quota_limit_bytes = ?, quota_used_bytes = ?,
               quota_trash_bytes = ?, status = 'connected', last_synced_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          String(about.user?.displayName || loaded.account.display_name).trim().slice(0, 120),
          safeHttpsUrl(about.user?.photoLink) || loaded.account.avatar_url,
          parseNullableInt(about.storageQuota?.limit),
          parseNullableInt(about.storageQuota?.usage),
          parseNullableInt(about.storageQuota?.usageInDriveTrash),
          now,
          now,
          loaded.account.id
        );

      const updated = vdb.db
        .prepare(`SELECT ${SAFE_ACCOUNT_COLUMNS} FROM google_drive_accounts WHERE id = ? LIMIT 1`)
        .get(loaded.account.id) as unknown as SafeAccountRow;

      res.json({ account: updated });
    } catch (err) {
      next(err);
    }
  });

  // Disconnect Google Drive account (best-effort token revoke + delete server-side record)
  router.delete('/accounts/:id', async (req, res, next) => {
    try {
      const id = req.params.id;
      const row = vdb.db
        .prepare('SELECT id, email, encrypted_access_token FROM google_drive_accounts WHERE id = ? LIMIT 1')
        .get(id) as { id: string; email: string; encrypted_access_token: string } | undefined;

      if (!row) {
        res.status(404).json({ error: 'Google Drive account not found.' });
        return;
      }

      // Best-effort OAuth revocation (never blocks disconnecting if Google token is already expired)
      const token = decryptSecret(row.encrypted_access_token, cfg.tokenEncryptionKey);
      if (token) {
        try {
          await fetch(OAUTH_REVOKE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token }),
          });
        } catch {
          // ignore network errors during best-effort revoke
        }
      }

      vdb.db.prepare('DELETE FROM google_drive_accounts WHERE id = ?').run(id);

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'gdrive_account_disconnected',
        targetType: 'gdrive_account',
        targetId: id,
        details: { email: row.email },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Browse files & folders inside a connected Google Drive account
  router.get('/accounts/:id/files', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const folderId = typeof req.query.folderId === 'string' && req.query.folderId.trim() ? req.query.folderId.trim() : 'root';
      if (!isValidDriveId(folderId)) {
        res.status(400).json({ error: 'Invalid folder ID.' });
        return;
      }

      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const trashed = req.query.trashed === 'true';
      const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : '';

      const clauses: string[] = [`trashed = ${trashed ? 'true' : 'false'}`];
      if (q) {
        clauses.push(`name contains '${escapeDriveQueryValue(q)}'`);
      } else if (!trashed) {
        clauses.push(`'${folderId}' in parents`);
      }

      const params = new URLSearchParams({
        q: clauses.join(' and '),
        pageSize: '100',
        orderBy: 'folder,name_natural',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        fields:
          'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,trashed,parents,iconLink,thumbnailLink,webViewLink,capabilities(canRename,canTrash,canDelete,canDownload))',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const result = await driveRequest(loaded.account.id, loaded.accessToken, `${DRIVE_API_BASE}/files?${params.toString()}`);
      if ('handled' in result) {
        sendHandled(res, result);
        return;
      }
      if (!result.ok) {
        res.status(result.status).json({ error: await readDriveError(result) });
        return;
      }

      const data = (await result.json()) as { files?: DriveFileMeta[]; nextPageToken?: string };
      res.json({
        files: (data.files || []).map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          isFolder: f.mimeType === DRIVE_FOLDER_MIME,
          size: f.size ? Number(f.size) : null,
          modifiedTime: f.modifiedTime || null,
          createdTime: f.createdTime || null,
          trashed: Boolean(f.trashed),
          parents: f.parents || [],
          webViewLink: safeHttpsUrl(f.webViewLink),
          canRename: f.capabilities?.canRename !== false,
          canTrash: f.capabilities?.canTrash !== false,
          canDelete: f.capabilities?.canDelete !== false,
          canDownload: f.capabilities?.canDownload !== false,
        })),
        nextPageToken: data.nextPageToken || null,
        folderId,
      });
    } catch (err) {
      next(err);
    }
  });

  // Create a folder inside a connected Google Drive account
  router.post('/accounts/:id/folders', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const name = sanitizeDisplayName(String(req.body?.name || '')).slice(0, 120);
      const parentId = typeof req.body?.parentId === 'string' && req.body.parentId.trim() ? req.body.parentId.trim() : 'root';
      if (!name || name === 'unnamed_file') {
        res.status(400).json({ error: 'Folder name is required.' });
        return;
      }
      if (!isValidDriveId(parentId)) {
        res.status(400).json({ error: 'Invalid parent folder ID.' });
        return;
      }

      const result = await driveRequest(loaded.account.id, loaded.accessToken, `${DRIVE_API_BASE}/files?supportsAllDrives=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          mimeType: DRIVE_FOLDER_MIME,
          parents: [parentId],
        }),
      });
      if ('handled' in result) {
        sendHandled(res, result);
        return;
      }
      if (!result.ok) {
        res.status(result.status).json({ error: await readDriveError(result) });
        return;
      }

      const created = (await result.json()) as DriveFileMeta;
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'gdrive_folder_created',
        targetType: 'gdrive_file',
        targetId: created.id,
        details: { accountEmail: loaded.account.email, name, parentId },
        ipAddress: req.clientIp,
      });

      res.status(201).json({ folder: created });
    } catch (err) {
      next(err);
    }
  });

  // Upload a file into a connected Google Drive account (up to 50 MB via server proxy)
  router.post(
    '/accounts/:id/upload',
    express.raw({ type: '*/*', limit: MAX_PROXY_UPLOAD_BYTES }),
    async (req, res, next) => {
      try {
        const loaded = loadAccountToken(req.params.id);
        if ('error' in loaded) {
          res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
          return;
        }

        const rawNameHeader = req.headers['x-file-name'];
        const fileName = sanitizeDisplayName(
          typeof rawNameHeader === 'string' ? decodeURIComponent(rawNameHeader) : 'upload.bin'
        );
        const mimeHeader = req.headers['x-mime-type'];
        const mimeType =
          typeof mimeHeader === 'string' && /^[a-zA-Z0-9.+/-]{3,120}$/.test(mimeHeader)
            ? mimeHeader
            : 'application/octet-stream';
        const parentHeader = req.headers['x-parent-id'];
        const parentId = typeof parentHeader === 'string' && parentHeader.trim() ? parentHeader.trim() : 'root';

        if (!isValidDriveId(parentId)) {
          res.status(400).json({ error: 'Invalid target folder ID.' });
          return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'File payload is empty.' });
          return;
        }

        const boundary = `vyntra_drive_${newId().replace(/-/g, '')}`;
        const metadata = JSON.stringify({
          name: fileName,
          parents: [parentId],
        });

        const preamble = Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
            `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
          'utf8'
        );
        const closing = Buffer.from(`\r\n--${boundary}--`, 'utf8');
        const multipartBody = Buffer.concat([preamble, req.body, closing]);

        const result = await driveRequest(
          loaded.account.id,
          loaded.accessToken,
          `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime`,
          {
            method: 'POST',
            headers: {
              'Content-Type': `multipart/related; boundary=${boundary}`,
              'Content-Length': String(multipartBody.length),
            },
            body: multipartBody,
          }
        );

        if ('handled' in result) {
          sendHandled(res, result);
          return;
        }
        if (!result.ok) {
          res.status(result.status).json({ error: await readDriveError(result) });
          return;
        }

        const uploaded = (await result.json()) as DriveFileMeta;
        writeAuditLog(vdb, {
          actorUserId: req.user!.id,
          actorUsername: req.user!.username,
          action: 'gdrive_file_uploaded',
          targetType: 'gdrive_file',
          targetId: uploaded.id,
          details: { accountEmail: loaded.account.email, fileName, sizeBytes: req.body.length, parentId },
          ipAddress: req.clientIp,
        });

        res.status(201).json({ file: uploaded });
      } catch (err) {
        next(err);
      }
    }
  );

  // Rename a file/folder or toggle trash status
  router.patch('/accounts/:id/files/:fileId', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const fileId = req.params.fileId;
      if (!isValidDriveId(fileId) || fileId === 'root') {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }

      const patch: Record<string, unknown> = {};
      if (typeof req.body?.name === 'string') {
        const cleaned = sanitizeDisplayName(req.body.name).slice(0, 200);
        if (!cleaned || cleaned === 'unnamed_file') {
          res.status(400).json({ error: 'A valid file name is required.' });
          return;
        }
        patch.name = cleaned;
      }
      if (typeof req.body?.trashed === 'boolean') {
        patch.trashed = req.body.trashed;
      }

      if (Object.keys(patch).length === 0) {
        res.status(400).json({ error: 'Provide a name or trashed state to update.' });
        return;
      }

      const result = await driveRequest(
        loaded.account.id,
        loaded.accessToken,
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,trashed`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }
      );

      if ('handled' in result) {
        sendHandled(res, result);
        return;
      }
      if (!result.ok) {
        res.status(result.status).json({ error: await readDriveError(result) });
        return;
      }

      const updated = (await result.json()) as DriveFileMeta;
      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'gdrive_file_updated',
        targetType: 'gdrive_file',
        targetId: fileId,
        details: { accountEmail: loaded.account.email, ...patch },
        ipAddress: req.clientIp,
      });

      res.json({ file: updated });
    } catch (err) {
      next(err);
    }
  });

  // Delete a file/folder permanently (default) or move to Drive trash (?permanent=false)
  router.delete('/accounts/:id/files/:fileId', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const fileId = req.params.fileId;
      if (!isValidDriveId(fileId) || fileId === 'root') {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }

      const moveToTrashOnly = req.query.permanent === 'false';
      const result = moveToTrashOnly
        ? await driveRequest(
            loaded.account.id,
            loaded.accessToken,
            `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ trashed: true }),
            }
          )
        : await driveRequest(
            loaded.account.id,
            loaded.accessToken,
            `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
            { method: 'DELETE' }
          );

      if ('handled' in result) {
        sendHandled(res, result);
        return;
      }
      if (!result.ok && result.status !== 204) {
        res.status(result.status).json({ error: await readDriveError(result) });
        return;
      }

      writeAuditLog(vdb, {
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: moveToTrashOnly ? 'gdrive_file_trashed' : 'gdrive_file_deleted',
        targetType: 'gdrive_file',
        targetId: fileId,
        details: { accountEmail: loaded.account.email, permanent: !moveToTrashOnly },
        ipAddress: req.clientIp,
      });

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Stream a file download through the server (keeps OAuth token off the client)
  router.get('/accounts/:id/files/:fileId/download', async (req, res, next) => {
    try {
      const loaded = loadAccountToken(req.params.id);
      if ('error' in loaded) {
        res.status(loaded.errorStatus).json({ error: loaded.error, code: loaded.code });
        return;
      }

      const fileId = req.params.fileId;
      if (!isValidDriveId(fileId) || fileId === 'root') {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }

      const metaResult = await driveRequest(
        loaded.account.id,
        loaded.accessToken,
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,name,mimeType,size`
      );
      if ('handled' in metaResult) {
        sendHandled(res, metaResult);
        return;
      }
      if (!metaResult.ok) {
        res.status(metaResult.status).json({ error: await readDriveError(metaResult) });
        return;
      }

      const meta = (await metaResult.json()) as DriveFileMeta;
      if (meta.mimeType === DRIVE_FOLDER_MIME) {
        res.status(400).json({ error: 'Folders cannot be downloaded directly.' });
        return;
      }

      const exportSpec = GOOGLE_EXPORT_MAP[meta.mimeType];
      const downloadUrl = exportSpec
        ? `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportSpec.mimeType)}`
        : `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;

      const dlResult = await driveRequest(loaded.account.id, loaded.accessToken, downloadUrl);
      if ('handled' in dlResult) {
        sendHandled(res, dlResult);
        return;
      }
      if (!dlResult.ok) {
        res.status(dlResult.status).json({ error: await readDriveError(dlResult) });
        return;
      }

      const baseName = sanitizeDisplayName(meta.name || 'download');
      const finalName = exportSpec && !baseName.toLowerCase().endsWith(exportSpec.ext) ? `${baseName}${exportSpec.ext}` : baseName;
      res.setHeader('Content-Disposition', contentDispositionAttachment(finalName));
      res.setHeader('Content-Type', exportSpec ? exportSpec.mimeType : dlResult.headers.get('content-type') || 'application/octet-stream');
      const contentLen = dlResult.headers.get('content-length');
      if (contentLen) {
        res.setHeader('Content-Length', contentLen);
      }

      if (dlResult.body) {
        Readable.fromWeb(dlResult.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
      } else {
        const buf = Buffer.from(await dlResult.arrayBuffer());
        res.send(buf);
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}
