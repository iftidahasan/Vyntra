import { useCallback, useEffect, useState } from 'react';
import { Clock, Film, FolderOpen, Heart, Image as ImageIcon, Music, Play, Tv, Upload } from 'lucide-react';
import { MediaPoster } from '../components/MediaPoster';
import { ProgressBar } from '../components/MiniChart';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { apiFetch } from '../lib/api';
import { categoryLabel, formatBytes, formatDate, formatDuration } from '../lib/format';
import type { AppRoute, FileItem, QuotaSummary } from '../types/vyntra';

interface DashboardData {
  quota: QuotaSummary;
  counts: {
    totalFiles: number;
    videos: number;
    tvEpisodes: number;
    audio: number;
    photos: number;
    otherFiles: number;
  };
  continueWatching: FileItem[];
  recentUploads: FileItem[];
  favorites: FileItem[];
  recentlyWatched: FileItem[];
}

export function HomePage({
  onPlayVideo,
  onOpenPhotos,
  onNavigate,
}: {
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onOpenPhotos: (items: FileItem[], index: number) => void;
  onNavigate: (route: AppRoute) => void;
}) {
  const { user, setQuota } = useAuth();
  const { playTrack } = useAudioPlayer();
  const { revision, uploadFiles } = useUploads();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<DashboardData>('/api/library/dashboard');
      setData(res);
      setQuota(res.quota);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [setQuota]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const openItem = (item: FileItem, list: FileItem[]) => {
    if (['movie', 'tv', 'video'].includes(item.category)) {
      onPlayVideo(item, list.filter((x) => ['movie', 'tv', 'video'].includes(x.category)));
    } else if (item.category === 'audio') {
      playTrack(item, list.filter((x) => x.category === 'audio'));
    } else if (item.category === 'image') {
      const imgs = list.filter((x) => x.category === 'image');
      const idx = Math.max(0, imgs.findIndex((x) => x.id === item.id));
      onOpenPhotos(imgs, idx);
    } else {
      onNavigate('files');
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="skeleton h-32 rounded-xl" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-24 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-[#1B1214] p-6 text-sm text-red-200">
        {error || 'Unable to load dashboard data.'}
      </div>
    );
  }

  const { quota, counts, continueWatching, recentUploads, favorites } = data;
  const isEmpty = counts.totalFiles === 0;

  return (
    <div className="space-y-8">
      {/* Greeting & Storage Summary */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-slate-100">
              Welcome back, {user?.display_name}
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Your private media library and file vault.
            </p>
          </div>
          <div className="text-right tabular-nums">
            <p className="text-xs text-slate-400">Personal storage quota</p>
            <p className="mt-0.5 text-lg font-semibold text-slate-100">
              {formatBytes(quota.countedUsedBytes)}{' '}
              <span className="text-sm font-normal text-slate-400">/ {formatBytes(quota.quotaBytes)}</span>
            </p>
          </div>
        </div>

        <div className="mt-4">
          <ProgressBar
            pct={quota.usedPct}
            tone={quota.isExceeded ? 'danger' : quota.isWarning ? 'warning' : 'accent'}
            height="h-2"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 tabular-nums">
            <span>
              {formatBytes(quota.remainingBytes)} remaining · {quota.usedPct.toFixed(1)}% used
              {quota.reservedBytes > 0 ? ` · ${formatBytes(quota.reservedBytes)} reserved for active uploads` : ''}
            </span>
            <span>
              {quota.usedTrashBytes > 0
                ? `${formatBytes(quota.usedTrashBytes)} in Trash${quota.trashCountsTowardQuota ? ' (counted)' : ' (excluded)'}`
                : 'Trash empty'}
            </span>
          </div>
          {quota.isWarning && (
            <p className={`mt-2 text-xs font-medium ${quota.isExceeded ? 'text-red-400' : 'text-amber-400'}`}>
              {quota.isExceeded
                ? 'Storage quota reached. Delete files or contact your administrator to raise your limit.'
                : `Storage warning: you have exceeded ${quota.warningThresholdPct}% of your quota.`}
            </p>
          )}
        </div>
      </section>

      {/* Library Counts */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'Videos', value: counts.videos, icon: Film, route: 'videos' as AppRoute },
          { label: 'TV Episodes', value: counts.tvEpisodes, icon: Tv, route: 'tv' as AppRoute },
          { label: 'Music Tracks', value: counts.audio, icon: Music, route: 'music' as AppRoute },
          { label: 'Photos', value: counts.photos, icon: ImageIcon, route: 'photos' as AppRoute },
          { label: 'Other Files', value: counts.otherFiles, icon: FolderOpen, route: 'files' as AppRoute },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => onNavigate(card.route)}
              className="flex flex-col items-start rounded-xl border border-white/[0.07] bg-[#11161F] p-4 text-left transition-colors hover:border-white/15 hover:bg-[#161D29]"
            >
              <Icon className="h-4 w-4 text-slate-400" />
              <span className="mt-3 font-display text-2xl font-semibold text-slate-100 tabular-nums">
                {card.value}
              </span>
              <span className="mt-0.5 text-xs text-slate-400">{card.label}</span>
            </button>
          );
        })}
      </section>

      {isEmpty && (
        <section className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/60 px-6 py-12 text-center">
          <Upload className="mx-auto h-8 w-8 text-slate-500" />
          <h3 className="mt-3 text-base font-semibold text-slate-100">Your vault is ready</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            Upload videos, TV episodes, music, photos, PDFs, archives, or any other file type. Original files are preserved untouched.
          </p>
          <label className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#0284C7] px-4 py-2 text-sm font-medium text-white hover:bg-[#0EA5E9]">
            <Upload className="h-4 w-4" />
            <span>Upload first file</span>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void uploadFiles(e.target.files, null);
                  e.target.value = '';
                }
              }}
            />
          </label>
        </section>
      )}

      {/* Continue Watching */}
      {continueWatching.length > 0 && (
        <section>
          <div className="mb-4 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <Clock className="h-4 w-4 text-[#38BDF8]" />
              Continue Watching
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-medium text-slate-400 hover:text-slate-100"
            >
              View all
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {continueWatching.map((item) => {
              const dur = item.watched_duration || item.duration_seconds || 1;
              const pct = Math.min(100, Math.round(((item.position_seconds || 0) / dur) * 100));
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openItem(item, continueWatching)}
                  className="group text-left"
                >
                  <div className="relative">
                    <MediaPoster
                      fileId={item.id}
                      category={item.category}
                      title={item.title || item.original_name}
                      hasThumbnail={Boolean(item.thumbnail_key)}
                      aspect="video"
                    />
                    <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/0 transition-colors group-hover:bg-black/35">
                      <Play className="h-9 w-9 text-white opacity-0 transition-opacity group-hover:opacity-100 fill-white" />
                    </div>
                    <div className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden rounded-b-lg bg-black/60">
                      <div className="h-full bg-[#38BDF8]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <p className="mt-2 truncate text-sm font-medium text-slate-100">
                    {item.title || item.original_name}
                  </p>
                  <p className="text-xs text-slate-400 tabular-nums">
                    {formatDuration(item.position_seconds)} / {formatDuration(dur)}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Uploads */}
      {recentUploads.length > 0 && (
        <section>
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-100">Recent uploads</h3>
            <button
              type="button"
              onClick={() => onNavigate('files')}
              className="text-xs font-medium text-slate-400 hover:text-slate-100"
            >
              Browse files
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {recentUploads.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openItem(item, recentUploads)}
                className="group text-left"
              >
                <MediaPoster
                  fileId={item.id}
                  category={item.category}
                  title={item.title || item.original_name}
                  hasThumbnail={Boolean(item.thumbnail_key)}
                  aspect="video"
                />
                <p className="mt-2 truncate text-sm font-medium text-slate-100">
                  {item.title || item.original_name}
                </p>
                <p className="truncate text-xs text-slate-400 tabular-nums">
                  {categoryLabel(item.category)} · {formatBytes(item.size_bytes)} · {formatDate(item.created_at)}
                </p>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Favorites */}
      {favorites.length > 0 && (
        <section>
          <div className="mb-4 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <Heart className="h-4 w-4 text-rose-400" />
              Favorites
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('favorites')}
              className="text-xs font-medium text-slate-400 hover:text-slate-100"
            >
              View all
            </button>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {favorites.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openItem(item, favorites)}
                className="group text-left"
              >
                <MediaPoster
                  fileId={item.id}
                  category={item.category}
                  title={item.title || item.original_name}
                  hasThumbnail={Boolean(item.thumbnail_key)}
                  aspect="video"
                />
                <p className="mt-2 truncate text-sm font-medium text-slate-100">
                  {item.title || item.original_name}
                </p>
                <p className="text-xs text-slate-400">
                  {categoryLabel(item.category)} · {formatBytes(item.size_bytes)}
                </p>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
