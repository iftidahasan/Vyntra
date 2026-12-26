export const AVATAR_COLORS = [
  '#0284C7',
  '#0D9488',
  '#4F46E5',
  '#7C3AED',
  '#D97706',
  '#E11D48',
  '#475569',
] as const;

const AVATAR_COLOR_SET = new Set<string>(AVATAR_COLORS);

export function isAllowedAvatarColor(color: string): boolean {
  return AVATAR_COLOR_SET.has(color.toUpperCase()) || AVATAR_COLOR_SET.has(color);
}

export function getAvatarColor(id: string, explicitColor?: string | null): string {
  if (explicitColor) {
    const match = AVATAR_COLORS.find((c) => c.toLowerCase() === explicitColor.toLowerCase());
    if (match) return match;
  }
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export function getInitials(displayName: string): string {
  const cleaned = displayName.trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
