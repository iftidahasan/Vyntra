import { useCallback, useEffect, useMemo, useState } from 'react';
import { Disc3, Film, Heart, ListPlus, Play, Plus, Search, Shuffle, User as UserIcon } from 'lucide-react';
import { ExternalVideosSection } from '../components/ExternalVideosSection';
import { MediaPoster } from '../components/MediaPoster';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useUploads } from '../context/UploadContext';
import { apiFetch } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import type { ExternalVideoItem, FileItem } from '../types/vyntra';

interface MediaLibraryPageProps {
  mode: 'videos' | 'tv' | 'music' | 'photos';
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onPlayExternal?: (item: ExternalVideoItem, list?: ExternalVideoItem[]) => void;
  updatedExternalItem?: ExternalVideoItem | null;
  onOpenPhotos: (items: FileItem[], index: number) => void;
}

export function MediaLibraryPage({
  mode,
  onPlayVideo,
  onPlayExternal,
  updatedExternalItem,
  onOpenPhotos,
}: MediaLibraryPageProps) {
  const { notify } = useToast();
  const { playTrack, enqueue } = useAudioPlayer();
  const { revision } = useUploads();
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [musicView, setMusicView] = useState<'tracks' | 'albums' | 'artists'>('tracks');
  const [videoSource, setVideoSource] = useState<'all' | 'local' | 'youtube'>('all');
  const [addExternalSignal, setAddExternalSignal] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ type: mode });
      if (query.trim()) qs.set('q', query.trim());
      const res = await apiFetch<{ items: FileItem[] }>(`/api/library/media?${qs.toString()}`);
      setItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load library.', 'error');
    } finally {
      setLoading(false);
    }
  }, [mode, query, notify]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 180);
    return () => clearTimeout(t);
  }, [load, revision]);

  const toggleFavorite = async (item: FileItem, e: React.MouseEvent) => {
    e.stopPropagation();
    const isFav = Boolean(item.is_favorite);
    try {
      await apiFetch(`/api/library/favorites/${encodeURIComponent(item.id)}`, {
        method: isFav ? 'DELETE' : 'POST',
      });
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, is_favorite: isFav ? 0 : 1 } : x)));
    } catch {
      notify('Could not update favorite.', 'error');
    }
  };

  // Group TV episodes by series
  const tvSeriesGroups = useMemo(() => {
    if (mode !== 'tv') return [];
    const map = new Map<string, FileItem[]>();
    for (const item of items) {
      const key = item.series_name || 'Unassigned Series';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return [...map.entries()].map(([series, eps]) => ({
      series,
      episodes: eps.sort(
        (a, b) =>
          (a.season_number ?? 999) - (b.season_number ?? 999) ||
          (a.episode_number ?? 999) - (b.episode_number ?? 999)
      ),
    }));
  }, [mode, items]);

  // Group music by album or artist
  const musicGroups = useMemo(() => {
    if (mode !== 'music' || musicView === 'tracks') return [];
    const map = new Map<string, FileItem[]>();
    for (const t of items) {
      const key = musicView === 'albums' ? t.album || 'Unknown Album' : t.artist || 'Unknown Artist';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return [...map.entries()];
  }, [mode, musicView, items]);

  const emptyLabel =
    mode === 'videos'
      ? 'No movies or videos yet. Upload MP4, WebM, MKV, or MOV files to start streaming.'
      : mode === 'tv'
      ? 'No TV episodes detected. Name files with S01E01 or assign a series in file details.'
      : mode === 'music'
      ? 'No music tracks uploaded yet. Upload MP3, FLAC, WAV, OGG, or M4A audio files.'
      : 'No photos uploaded yet. Upload JPG, PNG, WebP, or GIF images.';

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${mode}...`}
            className="w-full rounded-lg border border-white/10 bg-[#11161F] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
        </div>

        {mode === 'videos' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-white/10 bg-[#11161F] p-1">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'local', label: 'Local' },
                  { id: 'youtube', label: 'YouTube' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setVideoSource(tab.id)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                    videoSource === tab.id ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                if (videoSource === 'local') setVideoSource('all');
                setAddExternalSignal((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0EA5E9]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add YouTube
            </button>
          </div>
        )}

        {mode === 'music' && (
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-white/10 bg-[#11161F] p-1">
              {(['tracks', 'albums', 'artists'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setMusicView(tab)}
                  className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                    musicView === tab ? 'bg-white/10 text-white' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const shuffled = [...items].sort(() => Math.random() - 0.5);
                  playTrack(shuffled[0], shuffled);
                }}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#11161F] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5"
              >
                <Shuffle className="h-3.5 w-3.5" />
                Shuffle all
              </button>
            )}
          </div>
        )}
      </div>

      {mode === 'videos' ? (
        <div className="space-y-8">
          {videoSource !== 'youtube' && (
            <section className="space-y-4">
              {videoSource === 'all' && (
                <div className="flex items-center gap-2">
                  <Film className="h-5 w-5 text-[#38BDF8]" />
                  <h3 className="text-base font-semibold text-slate-100">Local Videos</h3>
                  <span className="rounded bg-white/[0.06] px-2 py-0.5 text-xs text-slate-400 tabular-nums">
                    {items.length}
                  </span>
                </div>
              )}

              {loading ? (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="skeleton aspect-video rounded-lg" />
                  ))}
                </div>
              ) : items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-10 text-center text-sm text-slate-400">
                  {emptyLabel}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
                  {items.map((item) => (
                    <div key={item.id} className="group flex flex-col">
                      <button type="button" onClick={() => onPlayVideo(item, items)} className="relative text-left">
                        <MediaPoster
                          fileId={item.id}
                          category={item.category}
                          title={item.title || item.original_name}
                          hasThumbnail={Boolean(item.thumbnail_key)}
                        />
                        <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/0 transition-colors group-hover:bg-black/35">
                          <Play className="h-9 w-9 fill-white text-white opacity-0 transition-opacity group-hover:opacity-100" />
                        </div>
                        {item.duration_seconds ? (
                          <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                            {formatDuration(item.duration_seconds)}
                          </span>
                        ) : null}
                      </button>
                      <div className="mt-2 flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-100">{item.title || item.original_name}</p>
                          <p className="text-xs text-slate-400 tabular-nums">
                            {item.width && item.height ? `${item.width}×${item.height} · ` : ''}
                            {formatBytes(item.size_bytes)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => void toggleFavorite(item, e)}
                          className="shrink-0 p-1 text-slate-500 hover:text-rose-400"
                          aria-label="Toggle favorite"
                        >
                          <Heart className={`h-4 w-4 ${item.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {videoSource !== 'local' && onPlayExternal && (
            <ExternalVideosSection
              query={query}
              showHeading={videoSource === 'all'}
              openAddSignal={addExternalSignal}
              updatedItem={updatedExternalItem}
              onPlayExternal={(item, list) => onPlayExternal(item, list)}
            />
          )}
        </div>
      ) : loading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <div key={n} className="skeleton aspect-video rounded-lg" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-16 text-center text-sm text-slate-400">
          {emptyLabel}
        </div>
      ) : mode === 'tv' ? (
        <div className="space-y-8">
          {tvSeriesGroups.map((group) => (
            <section key={group.series}>
              <h3 className="mb-3 text-lg font-semibold text-slate-100">{group.series}</h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {group.episodes.map((ep) => (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => onPlayVideo(ep, group.episodes)}
                    className="group text-left"
                  >
                    <MediaPoster
                      fileId={ep.id}
                      category="tv"
                      title={ep.title || ep.original_name}
                      hasThumbnail={Boolean(ep.thumbnail_key)}
                    />
                    <p className="mt-2 truncate text-sm font-medium text-slate-100">{ep.title || ep.original_name}</p>
                    <p className="text-xs text-slate-400 tabular-nums">
                      {ep.season_number != null && ep.episode_number != null
                        ? `S${String(ep.season_number).padStart(2, '0')}E${String(ep.episode_number).padStart(2, '0')} · `
                        : ''}
                      {ep.duration_seconds ? `${formatDuration(ep.duration_seconds)} · ` : ''}
                      {formatBytes(ep.size_bytes)}
                    </p>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : mode === 'photos' ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenPhotos(items, idx)}
              className="group text-left"
            >
              <MediaPoster
                fileId={item.id}
                category="image"
                title={item.original_name}
                hasThumbnail={Boolean(item.thumbnail_key)}
                aspect="square"
              />
              <p className="mt-1.5 truncate text-xs text-slate-300">{item.original_name}</p>
            </button>
          ))}
        </div>
      ) : musicView === 'tracks' ? (
        <div className="overflow-x-auto rounded-xl border border-white/[0.07] bg-[#11161F]">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] text-xs text-slate-400">
                <th className="px-4 py-3 font-medium">Title</th>
                <th className="hidden px-4 py-3 font-medium sm:table-cell">Artist</th>
                <th className="hidden px-4 py-3 font-medium md:table-cell">Album</th>
                <th className="px-4 py-3 text-right font-medium">Duration</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {items.map((track) => (
                <tr key={track.id} className="hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => playTrack(track, items)}
                      className="flex items-center gap-3 text-left font-medium text-slate-100 hover:text-[#38BDF8]"
                    >
                      <Play className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="max-w-[260px] truncate">{track.title || track.original_name}</span>
                    </button>
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-400 sm:table-cell">{track.artist || 'Unknown'}</td>
                  <td className="hidden px-4 py-2.5 text-slate-400 md:table-cell">{track.album || '—'}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-400 tabular-nums">
                    {track.duration_seconds ? formatDuration(track.duration_seconds) : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          enqueue(track);
                          notify('Added to queue.', 'info');
                        }}
                        className="text-slate-400 hover:text-white"
                        aria-label="Add to queue"
                        title="Add to queue"
                      >
                        <ListPlus className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => void toggleFavorite(track, e)}
                        className="text-slate-400 hover:text-rose-400"
                        aria-label="Toggle favorite"
                      >
                        <Heart className={`h-4 w-4 ${track.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {musicGroups.map(([name, groupTracks]) => (
            <button
              key={name}
              type="button"
              onClick={() => playTrack(groupTracks[0], groupTracks)}
              className="flex items-center gap-4 rounded-xl border border-white/[0.07] bg-[#11161F] p-4 text-left hover:bg-[#161D29]"
            >
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#38BDF8]">
                {musicView === 'albums' ? <Disc3 className="h-6 w-6" /> : <UserIcon className="h-6 w-6" />}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-100">{name}</p>
                <p className="text-xs text-slate-400 tabular-nums">
                  {groupTracks.length} track{groupTracks.length === 1 ? '' : 's'}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
