import type { NextFunction, Request, Response } from 'express';
import type { VyntraConfig } from './config.ts';
import type { VyntraDB } from './db.ts';
import { sha256Hex, verifyTicket, writeAuditLog } from './security.ts';

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  email: string;
  role: 'admin' | 'user';
  is_active: number;
  must_change_password: number;
  has_pin: number;
  avatar_color: string;
  session_id: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      clientIp?: string;
    }
  }
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

export function lookupActiveSession(
  vdb: VyntraDB,
  sessionId?: string,
  tokenHash?: string
): AuthUser | null {
  const sql = sessionId
    ? `SELECT u.id, u.username, u.display_name, u.email, u.role, u.is_active, u.must_change_password,
              CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END AS has_pin,
              COALESCE(u.avatar_color, '') AS avatar_color,
              s.id AS session_id, s.expires_at, s.revoked_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ? LIMIT 1`
    : `SELECT u.id, u.username, u.display_name, u.email, u.role, u.is_active, u.must_change_password,
              CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END AS has_pin,
              COALESCE(u.avatar_color, '') AS avatar_color,
              s.id AS session_id, s.expires_at, s.revoked_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? LIMIT 1`;

  const key = sessionId || tokenHash || '';
  if (!key) return null;
  const row = vdb.db.prepare(sql).get(key) as (AuthUser & { expires_at: string; revoked_at: string | null }) | undefined;
  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.is_active !== 1) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    email: row.email,
    role: row.role,
    is_active: row.is_active,
    must_change_password: row.must_change_password,
    has_pin: row.has_pin === 1 ? 1 : 0,
    avatar_color: row.avatar_color || '',
    session_id: row.session_id,
  };
}

export function createAuthMiddleware(vdb: VyntraDB, cfg: VyntraConfig) {
  function attachClientIp(req: Request, _res: Response, next: NextFunction): void {
    req.clientIp = getClientIp(req);
    next();
  }

  function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    // Note: intentionally omit X-Frame-Options so AI Studio iframe preview works cleanly.
    next();
  }

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const user = lookupActiveSession(vdb, undefined, sha256Hex(token));
    if (!user) {
      res.status(401).json({ error: 'Session expired or revoked' });
      return;
    }
    req.user = user;
    next();
  }

  function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role !== 'admin') {
      writeAuditLog(vdb, {
        actorUserId: req.user.id,
        actorUsername: req.user.username,
        action: 'admin_access_denied',
        targetType: 'route',
        targetId: `${req.method} ${req.originalUrl}`,
        ipAddress: req.clientIp,
        status: 'denied',
      });
      res.status(403).json({ error: 'Administrator privileges required' });
      return;
    }
    next();
  }

  function verifyScopedTicket(
    req: Request,
    expectedPurpose: 'stream' | 'download' | 'thumb' | 'cover' | 'subtitle' | 'hls' | 'monitor' | 'server_file',
    expectedFileId?: string
  ): AuthUser | null {
    // Allow normal Bearer header as well (used by fetch calls / automated tests)
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const user = lookupActiveSession(vdb, undefined, sha256Hex(token));
      if (user) return user;
    }

    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    if (!ticket) return null;
    const payload = verifyTicket(ticket, cfg.sessionSecret);
    if (!payload) return null;
    if (payload.purpose !== expectedPurpose) return null;
    if (expectedFileId && payload.fid !== expectedFileId) return null;

    const user = lookupActiveSession(vdb, payload.sid);
    if (!user || user.id !== payload.uid) return null;
    return user;
  }

  function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (req.user) {
      writeAuditLog(vdb, {
        actorUserId: req.user.id,
        actorUsername: req.user.username,
        action: 'server_error',
        targetType: 'route',
        targetId: `${req.method} ${req.originalUrl}`,
        details: { message },
        ipAddress: req.clientIp,
        status: 'error',
      });
    }
    console.error('[vyntra-api-error]', req.method, req.originalUrl, message);
    if (res.headersSent) return;
    res.status(500).json({ error: 'An internal server error occurred.' });
  }

  return {
    attachClientIp,
    securityHeaders,
    requireAuth,
    requireAdmin,
    verifyScopedTicket,
    errorHandler,
  };
}
