import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  Heart,
  Info,
  Pencil,
  Play,
  Search,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { apiFetch, downloadFileSecure } from '../lib/api';
import { categoryLabel, formatBitrate, formatBytes, formatDateTime, formatDuration } from '../lib/format';
import type { FileItem, FolderItem, Playlist } from '../types/vyntra';

interface FilesResponse {
  folderId: string | null;
  breadcrumbs: Array<{ id: string | null; name: string }>;
  folders: FolderItem[];
  files: FileItem[];
  allFolders: Array<{ id: string; parent_id: string | null; name: string }>;
}

export function FilesPage({
  onPlayVideo,
  onOpenPhotos,
}: {
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onOpenPhotos: (items: FileItem[], index: number) => void;
}) {
  const { notify } = useToast();
  const { playTrack } = useAudioPlayer();
  const { setQuota } = useAuth();
  const { uploadFiles, revision } = useUploads();

  const [folderId, setFolderId] = useState<string | null>(null);
  const [data, setData] = useState<FilesResponse>({
    folderId: null,
    breadcrumbs: [{ id: null, name: 'My Files' }],
    folders: [],
    files: [],
    allFolders: [],
  });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'date' | 'name' | 'size' | 'type'>('date');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [dragOver, setDragOver] = useState(false);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ kind: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [moveTarget, setMoveTarget] = useState<FileItem | null>(null);
  const [moveFolderId, setMoveFolderId] = useState<string>('root');
  const [trashConfirm, setTrashConfirm] = useState<{ kind: 'file' | 'folder'; id: string; name: string } | null>(null);

  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [subLabel, setSubLabel] = useState('English');
  const [subLang, setSubLang] = useState('en');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ sort, dir });
      if (folderId) qs.set('folderId', folderId);
      if (search.trim()) qs.set('q', search.trim());
      const res = await apiFetch<FilesResponse & { quota?: never }>(`/api/files?${qs.toString()}`);
      setData(res);
      if ('quota' in res && res.quota) setQuota(res.quota as never);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load files.', 'error');
    } finally {
      setLoading(false);
    }
  }, [folderId, search, sort, dir, notify, setQuota]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [load, revision]);

  useEffect(() => {
    void apiFetch<{ playlists: Playlist[] }>('/api/library/playlists')
      .then((r) => setPlaylists(r.playlists))
      .catch(() => {});
  }, []);

  const openDetails = async (id: string) => {
    try {
      const res = await apiFetch<{ file: FileItem }>(`/api/files/${encodeURIComponent(id)}`);
      setSelectedFile(res.file);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load details.', 'error');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      await apiFetch('/api/files/folders', {
        method: 'POST',
        body: JSON.stringify({ name: newFolderName.trim(), parentId: folderId }),
      });
      setNewFolderName('');
      setNewFolderOpen(false);
      notify('Folder created.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create folder.', 'error');
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameTarget.name.trim()) return;
    try {
      const url =
        renameTarget.kind === 'folder'
          ? `/api/files/folders/${encodeURIComponent(renameTarget.id)}`
          : `/api/files/${encodeURIComponent(renameTarget.id)}`;
      await apiFetch(url, { method: 'PATCH', body: JSON.stringify({ name: renameTarget.name.trim() }) });
      setRenameTarget(null);
      notify('Renamed successfully.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed.', 'error');
    }
  };

  const handleMove = async () => {
    if (!moveTarget) return;
    try {
      await apiFetch(`/api/files/${encodeURIComponent(moveTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ folderId: moveFolderId === 'root' ? null : moveFolderId }),
      });
      setMoveTarget(null);
      notify('File moved.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Move failed.', 'error');
    }
  };

  const handleCopy = async (item: FileItem) => {
    try {
      await apiFetch(`/api/files/${encodeURIComponent(item.id)}/copy`, {
        method: 'POST',
        body: JSON.stringify({ folderId: item.folder_id ?? null }),
      });
      notify('File copied.', 'success');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Copy failed.', 'error');
    }
  };

  const handleTrash = async () => {
    if (!trashConfirm) return;
    const url =
      trashConfirm.kind === 'folder'
        ? `/api/files/folders/${encodeURIComponent(trashConfirm.id)}`
        : `/api/files/${encodeURIComponent(trashConfirm.id)}`;
    try {
      await apiFetch(url, { method: 'DELETE' });
      if (selectedFile?.id === trashConfirm.id) setSelectedFile(null);
      notify(`Moved "${trashConfirm.name}" to Trash.`, 'info');
      void load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete item.', 'error');
    }
  };

  const handleSubtitleUpload = async (file: File) => {
    if (!selectedFile) return;
    const ext = file.name.toLowerCase().endsWith('.srt') ? 'srt' : 'vtt';
    const content = await file.text();
    try {
      await apiFetch(`/api/files/${encodeURIComponent(selectedFile.id)}/subtitles`, {
        method: 'POST',
        body: JSON.stringify({ label: subLabel.trim() || file.name, language: subLang.trim() || 'en', format: ext, content }),
      });
      notify('Subtitle track attached.', 'success');
      void openDetails(selectedFile.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Subtitle upload failed.', 'error');
    }
  };

  const handleOpen = (item: FileItem) => {
    if (['movie', 'tv', 'video'].includes(item.category)) {
      onPlayVideo(item, data.files.filter((x) => ['movie', 'tv', 'video'].includes(x.category)));
    } else if (item.category === 'audio') {
      playTrack(item, data.files.filter((x) => x.category === 'audio'));
    } else if (item.category === 'image') {
      const imgs = data.files.filter((x) => x.category === 'image');
      onOpenPhotos(imgs, Math.max(0, imgs.findIndex((x) => x.id === item.id)));
    } else {
      void openDetails(item.id);
    }
  };

  return (
    <div
      className="space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          void uploadFiles(e.dataTransfer.files, folderId);
        }
      }}
    >
      {/* Breadcrumbs & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 text-sm">
          {data.breadcrumbs.map((crumb, idx) => (
            <React.Fragment key={crumb.id || 'root'}>
              {idx > 0 && <ChevronRight className="h-4 w-4 text-slate-600" />}
              <button
                type="button"
                onClick={() => {
                  setFolderId(crumb.id);
                  setSearch('');
                }}
                className={`rounded px-1.5 py-0.5 transition-colors ${
                  idx === data.breadcrumbs.length - 1
                    ? 'font-semibold text-slate-100'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {crumb.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setNewFolderOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#11161F] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New folder
          </button>
          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]">
            <Upload className="h-3.5 w-3.5" />
            Upload here
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void uploadFiles(e.target.files, folderId);
                  e.target.value = '';
                }
              }}
            />
          </label>
        </div>
      </div>

      {/* Search & Sort Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files and folders..."
            className="w-full rounded-lg border border-white/10 bg-[#11161F] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as 'date' | 'name' | 'size' | 'type')}
            className="rounded-lg border border-white/10 bg-[#11161F] px-3 py-2 text-xs text-slate-200"
            aria-label="Sort by"
          >
            <option value="date">Sort: Date</option>
            <option value="name">Sort: Name</option>
            <option value="size">Sort: Size</option>
            <option value="type">Sort: Type</option>
          </select>
          <button
            type="button"
            onClick={() => setDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            className="rounded-lg border border-white/10 bg-[#11161F] px-3 py-2 text-xs text-slate-200 hover:bg-white/5"
          >
            {dir === 'asc' ? 'Asc' : 'Desc'}
          </button>
        </div>
      </div>

      {/* Drop Zone Indicator */}
      {dragOver && (
        <div className="rounded-xl border-2 border-dashed border-[#38BDF8] bg-[#38BDF8]/10 px-6 py-8 text-center text-sm font-medium text-[#38BDF8]">
          Drop files here to upload into {data.breadcrumbs[data.breadcrumbs.length - 1]?.name}
        </div>
      )}

      {/* New folder inline form */}
      {newFolderOpen && (
        <form
          onSubmit={(e) => void handleCreateFolder(e)}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#11161F] p-3"
        >
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Folder name"
            className="flex-1 rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-1.5 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
          />
          <button type="submit" className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white">
            Create
          </button>
          <button
            type="button"
            onClick={() => setNewFolderOpen(false)}
            className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-white"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Table + Optional Details Sidebar */}
      <div className="flex flex-col gap-5 xl:flex-row">
        <div className="min-w-0 flex-1 overflow-x-auto rounded-xl border border-white/[0.07] bg-[#11161F]">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] text-xs text-slate-400">
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="hidden px-4 py-3 font-medium sm:table-cell">Type</th>
                <th className="hidden px-4 py-3 text-right font-medium md:table-cell">Size</th>
                <th className="hidden px-4 py-3 text-right font-medium lg:table-cell">Added</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {loading && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                    Loading files...
                  </td>
                </tr>
              )}
              {!loading && data.folders.length === 0 && data.files.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-400">
                    This folder is empty. Drag files here or click Upload here.
                  </td>
                </tr>
              )}
              {data.folders.map((folder) => (
                <tr key={folder.id} className="hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => setFolderId(folder.id)}
                      className="flex items-center gap-2.5 font-medium text-slate-100 hover:text-[#38BDF8]"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs text-slate-400 sm:table-cell">Folder</td>
                  <td className="hidden px-4 py-2.5 text-right text-xs text-slate-500 md:table-cell">—</td>
                  <td className="hidden px-4 py-2.5 text-right text-xs text-slate-400 lg:table-cell tabular-nums">
                    {formatDateTime(folder.created_at)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setRenameTarget({ kind: 'folder', id: folder.id, name: folder.name })}
                        className="text-slate-400 hover:text-white"
                        title="Rename"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setTrashConfirm({ kind: 'folder', id: folder.id, name: folder.name })}
                        className="text-slate-400 hover:text-red-400"
                        title="Move to trash"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {data.files.map((file) => (
                <tr key={file.id} className="hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => handleOpen(file)}
                      className="flex max-w-[320px] items-center gap-2.5 text-left font-medium text-slate-100 hover:text-[#38BDF8]"
                    >
                      {['movie', 'tv', 'video', 'audio'].includes(file.category) ? (
                        <Play className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                      ) : (
                        <FileIcon className="h-4 w-4 shrink-0 text-slate-500" />
                      )}
                      <span className="truncate">{file.original_name}</span>
                    </button>
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs text-slate-400 sm:table-cell">
                    {categoryLabel(file.category)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-right font-mono text-xs text-slate-300 md:table-cell tabular-nums">
                    {formatBytes(file.size_bytes)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-right text-xs text-slate-400 lg:table-cell tabular-nums">
                    {formatDateTime(file.created_at)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void openDetails(file.id)}
                        className="text-slate-400 hover:text-[#38BDF8]"
                        title="Details"
                      >
                        <Info className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void downloadFileSecure(file.id, file.original_name)}
                        className="text-slate-400 hover:text-white"
                        title="Download"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenameTarget({ kind: 'file', id: file.id, name: file.original_name })}
                        className="text-slate-400 hover:text-white"
                        title="Rename"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy(file)}
                        className="text-slate-400 hover:text-white"
                        title="Duplicate"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setTrashConfirm({ kind: 'file', id: file.id, name: file.original_name })}
                        className="text-slate-400 hover:text-red-400"
                        title="Move to trash"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* File Details Drawer */}
        {selectedFile && (
          <aside className="w-full shrink-0 rounded-xl border border-white/[0.08] bg-[#11161F] p-5 xl:w-80">
            <div className="flex items-start justify-between gap-2">
              <h3 className="break-all text-sm font-semibold text-slate-100">{selectedFile.original_name}</h3>
              <button type="button" onClick={() => setSelectedFile(null)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="mt-4 space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Category</dt>
                <dd className="text-slate-100">{categoryLabel(selectedFile.category)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Size</dt>
                <dd className="font-mono text-slate-100 tabular-nums">{formatBytes(selectedFile.size_bytes)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Location</dt>
                <dd className="truncate font-mono text-slate-200">{selectedFile.folderPath || '/'}</dd>
              </div>
              {selectedFile.duration_seconds ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Duration</dt>
                  <dd className="font-mono text-slate-100 tabular-nums">{formatDuration(selectedFile.duration_seconds)}</dd>
                </div>
              ) : null}
              {selectedFile.width && selectedFile.height ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Dimensions</dt>
                  <dd className="font-mono text-slate-100 tabular-nums">
                    {selectedFile.width}×{selectedFile.height}
                  </dd>
                </div>
              ) : null}
              {selectedFile.video_codec && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Video codec</dt>
                  <dd className="font-mono text-slate-100">{selectedFile.video_codec}</dd>
                </div>
              )}
              {selectedFile.audio_codec && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Audio codec</dt>
                  <dd className="font-mono text-slate-100">{selectedFile.audio_codec}</dd>
                </div>
              )}
              {selectedFile.bitrate ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Bitrate</dt>
                  <dd className="font-mono text-slate-100 tabular-nums">{formatBitrate(selectedFile.bitrate)}</dd>
                </div>
              ) : null}
            </dl>

            <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.07] pt-4">
              <button
                type="button"
                onClick={() => {
                  setMoveTarget(selectedFile);
                  setMoveFolderId(selectedFile.folder_id || 'root');
                }}
                className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/5"
              >
                Move
              </button>
              <button
                type="button"
                onClick={async () => {
                  const isFav = Boolean(selectedFile.is_favorite);
                  await apiFetch(`/api/library/favorites/${encodeURIComponent(selectedFile.id)}`, {
                    method: isFav ? 'DELETE' : 'POST',
                  });
                  setSelectedFile({ ...selectedFile, is_favorite: isFav ? 0 : 1 });
                  notify(isFav ? 'Removed from favorites.' : 'Added to favorites.', 'success');
                }}
                className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/5"
              >
                <Heart className={`h-3 w-3 ${selectedFile.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
                {selectedFile.is_favorite ? 'Favorited' : 'Favorite'}
              </button>
              <button
                type="button"
                onClick={() => void downloadFileSecure(selectedFile.id, selectedFile.original_name)}
                className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/5"
              >
                Download
              </button>
            </div>

            {playlists.length > 0 && (
              <div className="mt-4 border-t border-white/[0.07] pt-4">
                <label className="block text-[11px] font-medium text-slate-400">Add to playlist</label>
                <select
                  defaultValue=""
                  onChange={async (e) => {
                    const pid = e.target.value;
                    if (!pid) return;
                    try {
                      await apiFetch(`/api/library/playlists/${encodeURIComponent(pid)}/items`, {
                        method: 'POST',
                        body: JSON.stringify({ fileId: selectedFile.id }),
                      });
                      notify('Added to playlist.', 'success');
                    } catch {
                      notify('Could not add to playlist.', 'error');
                    }
                    e.target.value = '';
                  }}
                  className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="">Select playlist...</option>
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Subtitle attach for videos */}
            {['video', 'movie', 'tv'].includes(selectedFile.category) && (
              <div className="mt-4 border-t border-white/[0.07] pt-4">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <Subtitles className="h-3.5 w-3.5 text-[#38BDF8]" />
                  Subtitles ({selectedFile.externalSubtitles?.length || 0})
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={subLabel}
                    onChange={(e) => setSubLabel(e.target.value)}
                    placeholder="Label"
                    className="rounded border border-white/10 bg-[#0A0D12] px-2 py-1 text-xs text-slate-200"
                  />
                  <input
                    type="text"
                    value={subLang}
                    onChange={(e) => setSubLang(e.target.value)}
                    placeholder="en"
                    className="rounded border border-white/10 bg-[#0A0D12] px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/5">
                  Attach SRT / VTT
                  <input
                    type="file"
                    accept=".srt,.vtt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleSubtitleUpload(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {selectedFile.externalSubtitles && selectedFile.externalSubtitles.length > 0 && (
                  <ul className="mt-2 space-y-1 text-xs text-slate-400">
                    {selectedFile.externalSubtitles.map((sub) => (
                      <li key={sub.id} className="flex items-center justify-between">
                        <span>
                          {sub.label} ({sub.language})
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(
                              `/api/files/${encodeURIComponent(selectedFile.id)}/subtitles/${encodeURIComponent(sub.id)}`,
                              { method: 'DELETE' }
                            );
                            void openDetails(selectedFile.id);
                          }}
                          className="text-slate-500 hover:text-red-400"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Rename Dialog */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="w-full max-w-sm rounded-xl border border-white/10 bg-[#11161F] p-5"
          >
            <h3 className="text-base font-semibold text-slate-100">Rename {renameTarget.kind}</h3>
            <input
              type="text"
              autoFocus
              value={renameTarget.name}
              onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
              className="mt-3 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white">
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Move Dialog */}
      {moveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Move "{moveTarget.original_name}"</h3>
            <select
              value={moveFolderId}
              onChange={(e) => setMoveFolderId(e.target.value)}
              className="mt-3 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
            >
              <option value="root">/ (Root)</option>
              {data.allFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTarget(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleMove()}
                className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white"
              >
                Move
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(trashConfirm)}
        title="Move to trash?"
        description={
          trashConfirm
            ? `"${trashConfirm.name}" will be moved to Trash. You can restore it or permanently delete it later.`
            : ''
        }
        confirmLabel="Move to trash"
        danger
        onConfirm={handleTrash}
        onClose={() => setTrashConfirm(null)}
      />
    </div>
  );
}
