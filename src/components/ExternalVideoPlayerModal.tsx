import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Heart, Users, X, Youtube } from 'lucide-react';
import {
  EXTERNAL_VIDEO_CATEGORY_LABELS,
  buildSafeYouTubeEmbedUrl,
  buildSafeYouTubeWatchUrl,
  formatStartTimestamp,
} from '../lib/youtube';
import type { ExternalVideoItem } from '../types/vyntra';

interface ExternalVideoPlayerModalProps {
  item: ExternalVideoItem;
  list: ExternalVideoItem[];
  canToggleFavorite?: boolean;
  onSelect: (nextItem: ExternalVideoItem) => void;
  onToggleFavorite?: (item: ExternalVideoItem) => void | Promise<void>;
  onClose: () => void;
}

export function ExternalVideoPlayerModal({
  item,
  list,
  canToggleFavorite = false,
  onSelect,
  onToggleFavorite,
  onClose,
}: ExternalVideoPlayerModalProps) {
  const currentIndex = list.findIndex((x) => x.id === item.id);
  const prevItem = currentIndex > 0 ? list[currentIndex - 1] : null;
  const nextItem = currentIndex >= 0 && currentIndex + 1 < list.length ? list[currentIndex + 1] : null;

  const embedUrl = buildSafeYouTubeEmbedUrl(item.video_id, item.start_seconds);
  const watchUrl = buildSafeYouTubeWatchUrl(item.video_id, item.start_seconds);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-xs sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0F141D] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                <Youtube className="h-3.5 w-3.5" />
                YouTube Player
              </span>
              <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-slate-300">
                {EXTERNAL_VIDEO_CATEGORY_LABELS[item.category]}
              </span>
              {item.start_seconds > 0 && (
                <span className="rounded-md bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-300 tabular-nums">
                  Starts {formatStartTimestamp(item.start_seconds)}
                </span>
              )}
              {Boolean(item.is_shared) && (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  <Users className="h-3 w-3" />
                  Shared
                </span>
              )}
            </div>
            <h2 className="mt-1.5 truncate text-base font-semibold text-slate-100 sm:text-lg">{item.title}</h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {canToggleFavorite && onToggleFavorite && (
              <button
                type="button"
                onClick={() => void onToggleFavorite(item)}
                className="rounded-lg border border-white/10 p-2 text-slate-300 transition-colors hover:bg-white/5 hover:text-rose-400"
                aria-label="Toggle favorite"
                title="Toggle favorite"
              >
                <Heart className={`h-4 w-4 ${item.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
              </button>
            )}
            {watchUrl && (
              <a
                href={watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5"
                title="Open on YouTube"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Open on YouTube</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/10 p-2 text-slate-300 transition-colors hover:bg-white/5 hover:text-white"
              aria-label="Close player"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Official YouTube Embed Frame */}
        <div className="relative aspect-video w-full bg-black">
          {embedUrl ? (
            <iframe
              key={`${item.id}-${item.video_id}-${item.start_seconds}`}
              src={embedUrl}
              title={item.title}
              className="h-full w-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
              loading="lazy"
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-400">
              Invalid YouTube video identifier.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1">
            {item.notes ? (
              <p className="line-clamp-2 text-xs leading-relaxed text-slate-300">{item.notes}</p>
            ) : (
              <p className="text-xs text-slate-500">
                Streamed via YouTube&apos;s privacy-enhanced embed player · no server storage used.
              </p>
            )}
          </div>

          {list.length > 1 && (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={!prevItem}
                onClick={() => prevItem && onSelect(prevItem)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {currentIndex >= 0 ? currentIndex + 1 : 1} / {list.length}
              </span>
              <button
                type="button"
                disabled={!nextItem}
                onClick={() => nextItem && onSelect(nextItem)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
