import type { ExternalVideoCategory } from '../types/vyntra';

export const EXTERNAL_VIDEO_CATEGORY_LABELS: Record<ExternalVideoCategory, string> = {
  movie: 'Movie',
  tutorial: 'Tutorial',
  music: 'Music',
  documentary: 'Documentary',
  gaming: 'Gaming',
  other: 'Other',
};

export const EXTERNAL_VIDEO_CATEGORIES: ExternalVideoCategory[] = [
  'movie',
  'tutorial',
  'music',
  'documentary',
  'gaming',
  'other',
];

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const IFRAME_SRC_RE = /<iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i;

export interface ClientParsedYouTube {
  videoId: string;
  startSeconds: number;
  thumbnailUrl: string;
  canonicalUrl: string;
}

export function isSafeYouTubeVideoId(videoId: string): boolean {
  return YOUTUBE_ID_RE.test(videoId);
}

export function parseClientStartSeconds(raw: string | number | null | undefined): number {
  if (raw == null) return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return Math.min(864_000, Math.floor(raw));
  }
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Math.min(864_000, Number.parseInt(s, 10));
  const hms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    const h = hms[1] ? Number.parseInt(hms[1], 10) : 0;
    const m = hms[2] ? Number.parseInt(hms[2], 10) : 0;
    const sec = hms[3] ? Number.parseInt(hms[3], 10) : 0;
    return Math.min(864_000, h * 3600 + m * 60 + sec);
  }
  return 0;
}

export function parseClientYouTubeInput(rawInput: string): ClientParsedYouTube | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 4096) return null;

  let candidate = trimmed;
  if (/<iframe\b/i.test(trimmed)) {
    const match = trimmed.match(IFRAME_SRC_RE);
    candidate = (match?.[1] ?? match?.[2] ?? '').trim().replaceAll('&amp;', '&');
  } else if (trimmed.length > 2048 || /[<>\s]/.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  let videoId = '';
  if (host === 'youtu.be') {
    videoId = segments[0] ?? '';
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam) {
      videoId = vParam;
    } else if (
      segments.length >= 2 &&
      (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'v')
    ) {
      videoId = segments[1];
    }
  }

  if (!YOUTUBE_ID_RE.test(videoId)) return null;
  if ((host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com') && segments[0] !== 'embed') {
    return null;
  }

  const startSeconds = parseClientStartSeconds(parsed.searchParams.get('start') ?? parsed.searchParams.get('t'));
  return {
    videoId,
    startSeconds,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    canonicalUrl:
      startSeconds > 0
        ? `https://www.youtube.com/watch?v=${videoId}&t=${startSeconds}s`
        : `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export function buildSafeYouTubeEmbedUrl(videoId: string, startSeconds = 0): string | null {
  if (!YOUTUBE_ID_RE.test(videoId)) return null;
  const params = new URLSearchParams({ rel: '0', modestbranding: '1' });
  const safeStart = parseClientStartSeconds(startSeconds);
  if (safeStart > 0) params.set('start', String(safeStart));
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.toString()}`;
}

export function buildSafeYouTubeWatchUrl(videoId: string, startSeconds = 0): string | null {
  if (!YOUTUBE_ID_RE.test(videoId)) return null;
  const safeStart = parseClientStartSeconds(startSeconds);
  return safeStart > 0
    ? `https://www.youtube.com/watch?v=${videoId}&t=${safeStart}s`
    : `https://www.youtube.com/watch?v=${videoId}`;
}

export function formatStartTimestamp(seconds: number): string {
  const s = parseClientStartSeconds(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}
