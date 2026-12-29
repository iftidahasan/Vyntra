import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Heart,
  Pencil,
  Play,
  Plus,
  Trash2,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { useToast } from './Toast';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import {
  EXTERNAL_VIDEO_CATEGORIES,
  EXTERNAL_VIDEO_CATEGORY_LABELS,
  buildSafeYouTubeWatchUrl,
  formatStartTimestamp,
  isSafeYouTubeVideoId,
  parseClientStartSeconds,
  parseClientYouTubeInput,
} from '../lib/youtube';
import type { ExternalVideoCategory, ExternalVideoItem } from '../types/vyntra';

interface ExternalVideosSectionProps {
  query: string;
  showHeading?: boolean;
  openAddSignal: number;
  updatedItem?: ExternalVideoItem | null;
  onPlayExternal: (item: ExternalVideoItem, list: ExternalVideoItem[]) => void;
}

interface FormState {
  url: string;
  title: string;
  category: ExternalVideoCategory;
  startInput: string;
  notes: string;
  isShared: boolean;
}

const DEFAULT_FORM: FormState = {
  url: '',
  title: '',
  category: 'other',
  startInput: '',
  notes: '',
  isShared: false,
};

export function ExternalVideosSection({
  query,
  showHeading = false,
  openAddSignal,
  updatedItem,
  onPlayExternal,
}: ExternalVideosSectionProps) {
  const { user } = useAuth();
  const { notify } = useToast();
  const isAdmin = user?.role === 'admin';

  const [items, setItems] = useState<ExternalVideoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ExternalVideoCategory>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ExternalVideoItem | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ExternalVideoItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (query.trim()) qs.set('q', query.trim());
      if (categoryFilter !== 'all') qs.set('category', categoryFilter);
      if (favoritesOnly) qs.set('favorites', '1');
      const suffix = qs.toString();
      const res = await apiFetch<{ items: ExternalVideoItem[] }>(
        `/api/external-videos${suffix ? `?${suffix}` : ''}`
      );
      setItems(res.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load YouTube videos.', 'error');
    } finally {
      setLoading(false);
    }
  }, [query, categoryFilter, favoritesOnly, notify]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 180);
    return () => clearTimeout(t);
  }, [load]);

  // Reflect favorite toggles performed inside the player modal
  useEffect(() => {
    if (!updatedItem) return;
    setItems((prev) => prev.map((x) => (x.id === updatedItem.id ? updatedItem : x)));
  }, [updatedItem]);

  // Open the Add modal when the parent toolbar button increments openAddSignal
  useEffect(() => {
    if (openAddSignal <= 0) return;
    setEditingItem(null);
    setForm(DEFAULT_FORM);
    setModalOpen(true);
  }, [openAddSignal]);

  const parsedPreview = useMemo(() => parseClientYouTubeInput(form.url), [form.url]);
  const effectiveStartPreview = useMemo(() => {
    if (form.startInput.trim()) return parseClientStartSeconds(form.startInput);
    return parsedPreview?.startSeconds ?? 0;
  }, [form.startInput, parsedPreview]);

  const openEdit = (item: ExternalVideoItem, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingItem(item);
    setForm({
      url: item.canonical_url,
      title: item.title,
      category: item.category,
      startInput: item.start_seconds > 0 ? String(item.start_seconds) : '',
      notes: item.notes,
      isShared: Boolean(item.is_shared),
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedPreview) {
      notify('Enter a valid YouTube URL or Share → Embed iframe snippet.', 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        url: form.url.trim(),
        title: form.title.trim(),
        category: form.category,
        startSeconds: form.startInput.trim() ? parseClientStartSeconds(form.startInput) : parsedPreview.startSeconds,
        notes: form.notes.trim(),
        ...(isAdmin ? { isShared: form.isShared } : {}),
      };

      if (editingItem) {
        const res = await apiFetch<{ item: ExternalVideoItem }>(
          `/api/external-videos/${encodeURIComponent(editingItem.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          }
        );
        setItems((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
        notify('YouTube video updated.', 'success');
      } else {
        const res = await apiFetch<{ item: ExternalVideoItem }>('/api/external-videos', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setItems((prev) => [res.item, ...prev]);
        notify('YouTube video added.', 'success');
      }
      setModalOpen(false);
      setEditingItem(null);
      setForm(DEFAULT_FORM);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save YouTube video.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleFavorite = async (item: ExternalVideoItem, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextFav = !item.is_favorite;
    try {
      const res = await apiFetch<{ item: ExternalVideoItem }>(
        `/api/external-videos/${encodeURIComponent(item.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isFavorite: nextFav }),
        }
      );
      setItems((prev) => {
        const mapped = prev.map((x) => (x.id === res.item.id ? res.item : x));
        return favoritesOnly ? mapped.filter((x) => Boolean(x.is_favorite)) : mapped;
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update favorite.', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/external-videos/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      });
      setItems((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      notify('YouTube video removed.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not remove video.', 'error');
    }
  };

  const canManage = (item: ExternalVideoItem) => Boolean(user && (item.owner_id === user.id || user.role === 'admin'));

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {showHeading ? (
          <div className="flex items-center gap-2">
            <Youtube className="h-5 w-5 text-rose-400" />
            <h3 className="text-base font-semibold text-slate-100">YouTube Videos</h3>
            <span className="rounded bg-white/[0.06] px-2 py-0.5 text-xs text-slate-400 tabular-nums">
              {items.length}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Youtube className="h-4 w-4 text-rose-400" />
            <span>Embedded YouTube videos stream directly from YouTube without using server storage.</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              categoryFilter === 'all'
                ? 'bg-white/12 text-white'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
            }`}
          >
            All
          </button>
          {EXTERNAL_VIDEO_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                categoryFilter === cat
                  ? 'bg-white/12 text-white'
                  : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
              }`}
            >
              {EXTERNAL_VIDEO_CATEGORY_LABELS[cat]}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              favoritesOnly
                ? 'bg-rose-500/20 text-rose-300'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
            }`}
          >
            <Heart className={`h-3 w-3 ${favoritesOnly ? 'fill-rose-400 text-rose-400' : ''}`} />
            Favorites
          </button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="skeleton aspect-video rounded-lg" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-12 text-center">
          <Youtube className="h-8 w-8 text-rose-400/80" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-200">
              {query.trim() || categoryFilter !== 'all' || favoritesOnly
                ? 'No matching YouTube videos found.'
                : 'No YouTube videos added yet.'}
            </p>
            <p className="text-xs text-slate-400">
              Paste any YouTube watch link, Shorts link, youtu.be link, or Share → Embed iframe snippet.
            </p>
          </div>
          {!query.trim() && categoryFilter === 'all' && !favoritesOnly && (
            <button
              type="button"
              onClick={() => {
                setEditingItem(null);
                setForm(DEFAULT_FORM);
                setModalOpen(true);
              }}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0EA5E9]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add YouTube Video
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((item) => {
            const manageable = canManage(item);
            const safeThumb = isSafeYouTubeVideoId(item.video_id)
              ? `https://i.ytimg.com/vi/${item.video_id}/hqdefault.jpg`
              : '';
            const safeWatchUrl = buildSafeYouTubeWatchUrl(item.video_id, item.start_seconds);

            return (
              <div key={item.id} className="group flex flex-col">
                <button
                  type="button"
                  onClick={() => onPlayExternal(item, items)}
                  className="relative aspect-video w-full overflow-hidden rounded-lg border border-white/[0.07] bg-[#11161F] text-left"
                >
                  {safeThumb ? (
                    <img
                      src={safeThumb}
                      alt={item.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-slate-500">
                      <Youtube className="h-8 w-8" />
                    </div>
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/35">
                    <Play className="h-9 w-9 fill-white text-white opacity-0 transition-opacity group-hover:opacity-100" />
                  </div>
                  <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                    <Youtube className="h-3 w-3" />
                    YouTube
                  </span>
                  {Boolean(item.is_shared) && (
                    <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                      <Users className="h-2.5 w-2.5" />
                      Shared
                    </span>
                  )}
                  {item.start_seconds > 0 && (
                    <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white tabular-nums">
                      @{formatStartTimestamp(item.start_seconds)}
                    </span>
                  )}
                </button>

                <div className="mt-2 flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-100">{item.title}</p>
                    <p className="truncate text-xs text-slate-400">
                      {EXTERNAL_VIDEO_CATEGORY_LABELS[item.category]}
                      {item.owner_name && item.owner_id !== user?.id ? ` · ${item.owner_name}` : ''}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {safeWatchUrl && (
                      <a
                        href={safeWatchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded p-1 text-slate-500 hover:text-slate-200"
                        title="Open on YouTube"
                        aria-label="Open on YouTube"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    {manageable && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => void handleToggleFavorite(item, e)}
                          className="rounded p-1 text-slate-500 hover:text-rose-400"
                          aria-label="Toggle favorite"
                          title="Toggle favorite"
                        >
                          <Heart
                            className={`h-3.5 w-3.5 ${item.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => openEdit(item, e)}
                          className="rounded p-1 text-slate-500 hover:text-[#38BDF8]"
                          aria-label="Edit video"
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteTarget(item);
                          }}
                          className="rounded p-1 text-slate-500 hover:text-red-400"
                          aria-label="Delete video"
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit YouTube Video Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={editingItem ? 'Edit YouTube Video' : 'Add YouTube Video'}
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setModalOpen(false);
          }}
        >
          <form
            onSubmit={(e) => void handleSave(e)}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/10 bg-[#11161F] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
              <div className="flex items-center gap-2">
                <Youtube className="h-5 w-5 text-rose-400" />
                <h3 className="text-base font-semibold text-slate-100">
                  {editingItem ? 'Edit YouTube Video' : 'Add YouTube Video'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-white/5 hover:text-slate-100"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[75vh] space-y-4 overflow-y-auto px-5 py-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  YouTube Link or Share → Embed Code
                </label>
                <textarea
                  rows={2}
                  value={form.url}
                  onChange={(e) => setForm((prev) => ({ ...prev, url: e.target.value }))}
                  placeholder='https://www.youtube.com/watch?v=... or paste <iframe src="https://www.youtube.com/embed/..."></iframe>'
                  required
                  className="w-full resize-none rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
                />
                {form.url.trim().length > 0 && (
                  parsedPreview ? (
                    <div className="mt-2.5 flex items-center gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5">
                      <img
                        src={parsedPreview.thumbnailUrl}
                        alt="YouTube preview"
                        className="h-14 w-24 shrink-0 rounded object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>Valid YouTube embed</span>
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-slate-300">
                          ID: {parsedPreview.videoId}
                          {effectiveStartPreview > 0 ? ` · starts at ${formatStartTimestamp(effectiveStartPreview)}` : ''}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1.5 text-xs text-rose-400">
                      Only valid YouTube links or YouTube iframe embed codes are supported.
                    </p>
                  )
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Title</label>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                  placeholder="Optional title (defaults to YouTube Video ID)"
                  maxLength={200}
                  className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">Category</label>
                  <select
                    value={form.category}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, category: e.target.value as ExternalVideoCategory }))
                    }
                    className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
                  >
                    {EXTERNAL_VIDEO_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {EXTERNAL_VIDEO_CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">Start Time (optional)</label>
                  <input
                    type="text"
                    value={form.startInput}
                    onChange={(e) => setForm((prev) => ({ ...prev, startInput: e.target.value }))}
                    placeholder="e.g. 90 or 1m30s"
                    className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Notes (optional)</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                  maxLength={2000}
                  placeholder="Add a short note or description..."
                  className="w-full resize-none rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
                />
              </div>

              {isAdmin && (
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={form.isShared}
                    onChange={(e) => setForm((prev) => ({ ...prev, isShared: e.target.checked }))}
                    className="h-4 w-4 rounded border-white/20 bg-[#0A0D12] text-[#0284C7] focus:ring-[#38BDF8]"
                  />
                  <span>Share with all Vyntra users</span>
                </label>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !parsedPreview}
                className="rounded-lg bg-[#0284C7] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0EA5E9] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {saving ? 'Saving...' : editingItem ? 'Save Changes' : 'Add Video'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Remove YouTube Video"
        description={`Remove "${deleteTarget?.title ?? ''}" from Vyntra? This only removes the saved embed link.`}
        confirmLabel="Remove"
        danger
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </section>
  );
}
