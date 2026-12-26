import crypto from 'node:crypto';
import path from 'node:path';
import type { VyntraDB } from './db.ts';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString('hex');
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!password || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!salt || !expectedHex || !Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

  try {
    const derived = crypto.scryptSync(password, salt, expectedHex.length / 2, { N: n, r, p });
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const ALLOWED_AVATAR_COLORS = [
  '#0284C7',
  '#0D9488',
  '#4F46E5',
  '#7C3AED',
  '#D97706',
  '#E11D48',
  '#475569',
] as const;

export function isValidPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin);
}

export function sanitizeAvatarColor(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const match = ALLOWED_AVATAR_COLORS.find((c) => c.toLowerCase() === trimmed.toLowerCase());
  return match || '';
}

function deriveEncryptionKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptSecret(plaintext: string, secret: string): string {
  const key = deriveEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecret(encoded: string, secret: string): string | null {
  if (!encoded || typeof encoded !== 'string') return null;
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = deriveEncryptionKey(secret);
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    if (iv.length !== 12 || tag.length !== 16) return null;
    if (iv.toString('base64') !== parts[1] || tag.toString('base64') !== parts[2] || ciphertext.toString('base64') !== parts[3]) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Resolves a storage key strictly within baseDir.
 * Rejects traversal, null bytes, or nested path separators outside baseDir.
 */
export function resolveSafePath(baseDir: string, relativeKey: string): string {
  if (!relativeKey || typeof relativeKey !== 'string' || relativeKey.includes('\0')) {
    throw new Error('Invalid storage path key');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relativeKey);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolvedTarget;
}

/**
 * Validates and sanitizes a user-supplied filename for display/download.
 * Never used as a filesystem storage path.
 */
export function sanitizeDisplayName(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/]/g, '_')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'unnamed_file';
  }
  return cleaned.slice(0, 240);
}

export function contentDispositionAttachment(filename: string): string {
  const ascii = sanitizeDisplayName(filename).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(sanitizeDisplayName(filename));
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export interface StreamTicketPayload {
  uid: string;
  sid: string;
  fid: string;
  purpose: 'stream' | 'download' | 'thumb' | 'cover' | 'subtitle' | 'hls' | 'monitor' | 'server_file';
  exp: number;
}

export function signTicket(payload: StreamTicketPayload, secret: string): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyTicket(token: string, secret: string): StreamTicketPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  if (!timingSafeEqualString(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as StreamTicketPayload;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    if (!parsed.uid || !parsed.sid || !parsed.purpose) return null;
    return parsed;
  } catch {
    return null;
  }
}

export class RateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = 10, windowMs = 15 * 60 * 1000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  public check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) || []).filter((t) => t > cutoff);
    if (hits.length >= this.maxRequests) {
      const oldest = hits[0];
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)),
      };
    }
    hits.push(now);
    this.buckets.set(key, hits);
    return { allowed: true, retryAfterSec: 0 };
  }

  public reset(key: string): void {
    this.buckets.delete(key);
  }
}

export function writeAuditLog(
  vdb: VyntraDB,
  entry: {
    actorUserId?: string | null;
    actorUsername?: string;
    action: string;
    targetType?: string;
    targetId?: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
    status?: 'ok' | 'denied' | 'error';
  }
): void {
  try {
    vdb.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_user_id, actor_username, action, target_type, target_id, details_json, ip_address, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId(),
        entry.actorUserId ?? null,
        entry.actorUsername || 'anonymous',
        entry.action,
        entry.targetType || '',
        entry.targetId || '',
        JSON.stringify(entry.details || {}),
        entry.ipAddress || '',
        entry.status || 'ok',
        new Date().toISOString()
      );
  } catch {
    // Audit logging must not crash the request path
  }
}
