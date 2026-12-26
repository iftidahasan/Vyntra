// In-memory bearer token only (never written to localStorage or sessionStorage)
let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && onUnauthorized && !url.includes('/api/auth/login') && !url.includes('/api/auth/setup-admin')) {
    onUnauthorized();
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }

  if (!res.ok) {
    throw new ApiError(String(data.error || `Request failed (${res.status})`), res.status);
  }
  return data as T;
}

const ticketCache = new Map<string, { ticket: string; exp: number }>();

export function clearTicketCache(): void {
  ticketCache.clear();
}

export async function getScopedTicket(
  fileId: string,
  purpose: 'stream' | 'download' | 'thumb' | 'cover' | 'subtitle' | 'hls' | 'monitor'
): Promise<string> {
  const key = `${purpose}:${fileId}`;
  const cached = ticketCache.get(key);
  if (cached && cached.exp > Date.now() + 60_000) {
    return cached.ticket;
  }
  const res = await apiFetch<{ ticket: string; expiresInSeconds: number }>('/api/stream/ticket', {
    method: 'POST',
    body: JSON.stringify({ fileId, purpose }),
  });
  ticketCache.set(key, { ticket: res.ticket, exp: Date.now() + res.expiresInSeconds * 1000 });
  return res.ticket;
}

export async function downloadFileSecure(fileId: string, filename: string): Promise<void> {
  const ticket = await getScopedTicket(fileId, 'download');
  const a = document.createElement('a');
  a.href = `/api/files/${encodeURIComponent(fileId)}/download?ticket=${encodeURIComponent(ticket)}`;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
