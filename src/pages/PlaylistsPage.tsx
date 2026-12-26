import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ListMusic, Play, Plus, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { apiFetch } from '../lib/api';
import { categoryLabel, formatDuration } from '../lib/format';
import type { FileItem, Playlist } from '../types/vyntra';

export function PlaylistsPage({
  onPlayVideo,
}: {
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
}) {
  const { notify } = useToast();
  const { playTrack } = useAudioPlayer();
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<'mixed' | 'video' | 'audio'>('mixed');
  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Playlist | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ playlists: Playlist[] }>('/api/library/playlists');
      setPlaylists(res.playlists);
      setSelectedId((prev) => (prev && res.playlists.some((p) => p.id === prev) ? prev : res.playlists[0]?.id || null));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const res = await apiFetch<{ playlist: Playlist; items: FileItem[] }>(`/api/library/playlists/${encodeURIComponent(id)}`);
    setItems(res.items);
    setRenameVal(res.playlist.name);
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setItems([]);
  }, [selectedId, loadDetail]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const created = await apiFetch<Playlist>('/api/library/playlists', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), kind: newKind }),
      });
      setNewName('');
      await loadList();
      setSelectedId(created.id);
      notify('Playlist created.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create playlist.', 'error');
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !renameVal.trim()) return;
    try {
      await apiFetch(`/api/library/playlists/${encodeURIComponent(selectedId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: renameVal.trim() }),
      });
      setRenaming(false);
      await loadList();
      notify('Playlist renamed.', 'success');
    } catch {
      notify('Rename failed.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/library/playlists/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
      notify('Playlist deleted.', 'info');
      setSelectedId(null);
      await loadList();
    } catch {
      notify('Delete failed.', 'error');
    }
  };

  const moveItem = async (idx: number, delta: number) => {
    if (!selectedId) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    const copy = [...items];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    setItems(copy);
    await apiFetch(`/api/library/playlists/${encodeURIComponent(selectedId)}/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ fileIds: copy.map((i) => i.id) }),
    });
  };

  const removeItem = async (fileId: string) => {
    if (!selectedId) return;
    await apiFetch(`/api/library/playlists/${encodeURIComponent(selectedId)}/items/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
    setItems((prev) => prev.filter((x) => x.id !== fileId));
    void loadList();
  };

  const playPlaylist = (startIdx = 0) => {
    const startItem = items[startIdx];
    if (!startItem) return;
    if (startItem.category === 'audio') {
      const audioItems = items.filter((i) => i.category === 'audio');
      playTrack(startItem, audioItems);
    } else if (['movie', 'tv', 'video'].includes(startItem.category)) {
      const vidItems = items.filter((i) => ['movie', 'tv', 'video'].includes(i.category));
      onPlayVideo(startItem, vidItems);
    }
  };

  const selected = playlists.find((p) => p.id === selectedId) || null;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Left list + create */}
      <div className="space-y-4">
        <form onSubmit={(e) => void handleCreate(e)} className="rounded-xl border border-white/[0.08] bg-[#11161F] p-4 space-y-3">
          <p className="text-xs font-semibold text-slate-200">Create playlist</p>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Playlist name"
            className="w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as 'mixed' | 'video' | 'audio')}
              className="flex-1 rounded-lg border border-white/10 bg-[#0A0D12] px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="mixed">Mixed media</option>
              <option value="video">Video</option>
              <option value="audio">Audio</option>
            </select>
            <button
              type="submit"
              className="flex items-center gap-1 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
        </form>

        <div className="space-y-1.5">
          {loading ? (
            <div className="skeleton h-24 rounded-xl" />
          ) : playlists.length === 0 ? (
            <p className="px-2 py-4 text-xs text-slate-500">No playlists yet. Create your first one above.</p>
          ) : (
            playlists.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedId(p.id);
                  setRenaming(false);
                }}
                className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors ${
                  selectedId === p.id
                    ? 'border-[#38BDF8]/40 bg-[#161D29] text-white'
                    : 'border-white/[0.06] bg-[#11161F] text-slate-300 hover:bg-[#161D29]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <ListMusic className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                  <span className="truncate text-sm font-medium">{p.name}</span>
                </div>
                <span className="text-xs text-slate-500 tabular-nums shrink-0">{p.item_count}</span>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right detail */}
      <div className="lg:col-span-2">
        {!selected ? (
          <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-16 text-center text-sm text-slate-400">
            Select or create a playlist to organize videos and music.
          </div>
        ) : (
          <div className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
              {renaming ? (
                <form onSubmit={(e) => void handleRename(e)} className="flex flex-1 items-center gap-2">
                  <input
                    type="text"
                    value={renameVal}
                    onChange={(e) => setRenameVal(e.target.value)}
                    className="flex-1 rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-1.5 text-sm text-slate-100"
                    autoFocus
                  />
                  <button type="submit" className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white">
                    Save
                  </button>
                  <button type="button" onClick={() => setRenaming(false)} className="text-xs text-slate-400">
                    Cancel
                  </button>
                </form>
              ) : (
                <div>
                  <h2 className="text-lg font-semibold text-slate-100">{selected.name}</h2>
                  <p className="text-xs text-slate-400 capitalize">
                    {selected.kind} · {items.length} item{items.length === 1 ? '' : 's'}
                  </p>
                </div>
              )}

              <div className="flex items-center gap-2">
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => playPlaylist(0)}
                    className="flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Play
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRenaming(true)}
                  className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
                >
                  Rename
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(selected)}
                  className="rounded-lg border border-red-500/30 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/10"
                >
                  Delete
                </button>
              </div>
            </div>

            {items.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-400">
                Empty playlist. Add files from the Files page details panel.
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-white/[0.06]">
                {items.map((item, idx) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => playPlaylist(idx)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left hover:text-[#38BDF8]"
                    >
                      <span className="w-5 text-xs text-slate-500 tabular-nums">{idx + 1}</span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-100">{item.title || item.original_name}</p>
                        <p className="text-xs text-slate-400">
                          {categoryLabel(item.category)}
                          {item.duration_seconds ? ` · ${formatDuration(item.duration_seconds)}` : ''}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void moveItem(idx, -1)}
                        className="rounded p-1 text-slate-400 hover:text-white disabled:opacity-30"
                        aria-label="Move up"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === items.length - 1}
                        onClick={() => void moveItem(idx, 1)}
                        className="rounded p-1 text-slate-400 hover:text-white disabled:opacity-30"
                        aria-label="Move down"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeItem(item.id)}
                        className="rounded p-1 text-slate-400 hover:text-red-400"
                        aria-label="Remove item"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete playlist?"
        description={deleteTarget ? `Delete "${deleteTarget.name}"? Your media files will NOT be deleted.` : ''}
        confirmLabel="Delete"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
