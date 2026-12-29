export const EXTERNAL_VIDEO_CATEGORIES = [
  'movie',
  'tutorial',
  'music',
  'documentary',
  'gaming',
  'other',
] as const;

export type ExternalVideoCategory = (typeof EXTERNAL_VIDEO_CATEGORIES)[number];

export interface ParsedYouTubeSource {
  provider: 'youtube';
  videoId: string;
  canonicalUrl: string;
  embedUrl: string;
  thumbnailUrl: string;
  startSeconds: number;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const MAX_INPUT_LENGTH = 4096;
const MAX_URL_LENGTH = 2048;
const MAX_START_SECONDS = 864_000;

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

export function isValidExternalVideoCategory(value: unknown): value is ExternalVideoCategory {
  return typeof value === 'string' && (EXTERNAL_VIDEO_CATEGORIES as readonly string[]).includes(value);
}

export function parseStartSeconds(raw: string | number | null | undefined): number {
  if (raw == null) return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return 0;
    return Math.min(MAX_START_SECONDS, Math.floor(raw));
  }
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  if (/^\d+$/.test(s)) {
    return Math.min(MAX_START_SECONDS, Number.parseInt(s, 10));
  }
  const hms = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    const h = hms[1] ? Number.parseInt(hms[1], 10) : 0;
    const m = hms[2] ? Number.parseInt(hms[2], 10) : 0;
    const sec = hms[3] ? Number.parseInt(hms[3], 10) : 0;
    return Math.min(MAX_START_SECONDS, h * 3600 + m * 60 + sec);
  }
  return 0;
}

function extractUrlCandidate(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) return null;

  if (/<iframe\b/i.test(trimmed)) {
    const match = trimmed.match(IFRAME_SRC_RE);
    const src = (match?.[1] ?? match?.[2] ?? '').trim().replaceAll('&amp;', '&');
    if (!src || src.length > MAX_URL_LENGTH) return null;
    return src;
  }

  // Reject arbitrary HTML/script snippets or multiline junk when not pasting an iframe
  if (trimmed.length > MAX_URL_LENGTH || /[<>\s]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function buildYouTubeUrls(videoId: string, startSeconds = 0): {
  canonicalUrl: string;
  embedUrl: string;
  thumbnailUrl: string;
} {
  const safeStart = parseStartSeconds(startSeconds);
  const canonicalUrl =
    safeStart > 0
      ? `https://www.youtube.com/watch?v=${videoId}&t=${safeStart}s`
      : `https://www.youtube.com/watch?v=${videoId}`;
  const embedUrl =
    safeStart > 0
      ? `https://www.youtube-nocookie.com/embed/${videoId}?start=${safeStart}`
      : `https://www.youtube-nocookie.com/embed/${videoId}`;
  const thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return { canonicalUrl, embedUrl, thumbnailUrl };
}

export function parseYouTubeSource(rawInput: string): ParsedYouTubeSource | null {
  if (typeof rawInput !== 'string') return null;
  const candidate = extractUrlCandidate(rawInput);
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  let videoId = '';
  const segments = parsed.pathname.split('/').filter(Boolean);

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

  if (!YOUTUBE_ID_RE.test(videoId)) {
    return null;
  }

  // Only allow youtube-nocookie.com for embed URLs
  if ((host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com') && segments[0] !== 'embed') {
    return null;
  }

  const startSeconds = parseStartSeconds(parsed.searchParams.get('start') ?? parsed.searchParams.get('t'));
  const { canonicalUrl, embedUrl, thumbnailUrl } = buildYouTubeUrls(videoId, startSeconds);

  return {
    provider: 'youtube',
    videoId,
    canonicalUrl,
    embedUrl,
    thumbnailUrl,
    startSeconds,
  };
}
