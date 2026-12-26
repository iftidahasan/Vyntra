import { useCallback, useEffect, useState } from 'react';
import { Heart, Play } from 'lucide-react';
import { MediaPoster } from '../components/MediaPoster';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { apiFetch } from '../lib/api';
import { categoryLabel, formatBytes } from '../lib/format';
import type { FileItem } from '../types/vyntra';

export function FavoritesPage({
  onPlayVideo,
  onOpenPhotos,
}: {
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onOpenPhotos: (items: FileItem[], index: number) => void;
}) {
  const { notify } = useToast();
  const { playTrack } = useAudioPlayer();
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: FileItem[] }>('/api/library/favorites');
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    try {
      await apiFetch(`/api/library/favorites/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((x) => x.id !== id));
    } catch {
      notify('Could not remove favorite.', 'error');
    }
  };

  const openItem = (item: FileItem) => {
    if (['movie', 'tv', 'video'].includes(item.category)) {
      onPlayVideo(item, items.filter((x) => ['movie', 'tv', 'video'].includes(x.category)));
    } else if (item.category === 'audio') {
      playTrack(item, items.filter((x) => x.category === 'audio'));
    } else if (item.category === 'image') {
      const imgs = items.filter((x) => x.category === 'image');
      onOpenPhotos(imgs, Math.max(0, imgs.findIndex((x) => x.id === item.id)));
    }
  };

  if (loading) return <div className="skeleton h-48 rounded-xl" />;

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-16 text-center text-sm text-slate-400">
        No favorites saved yet. Click the heart icon on any media item to pin it here.
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.id} className="group">
          <button type="button" onClick={() => openItem(item)} className="relative w-full text-left">
            <MediaPoster
              fileId={item.id}
              category={item.category}
              title={item.title || item.original_name}
              hasThumbnail={Boolean(item.thumbnail_key)}
            />
            {['movie', 'tv', 'video', 'audio'].includes(item.category) && (
              <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/0 transition-colors group-hover:bg-black/35">
                <Play className="h-9 w-9 text-white opacity-0 transition-opacity group-hover:opacity-100 fill-white" />
              </div>
            )}
          </button>
          <div className="mt-2 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-100">{item.title || item.original_name}</p>
              <p className="text-xs text-slate-400">
                {categoryLabel(item.category)} · {formatBytes(item.size_bytes)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void remove(item.id)}
              className="shrink-0 p-1 text-rose-400 hover:text-rose-300"
              aria-label="Remove from favorites"
            >
              <Heart className="h-4 w-4 fill-current" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
