import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Heart,
  Info,
  LayoutGrid,
  LayoutList,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Subtitles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { FilePreviewTile, LayeredFolderIcon } from '../components/FilePreviewTile';
import { FileTypeIcon } from '../components/FileTypeIcon';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { apiFetch, downloadFileSecure } from '../lib/api';
import {
  categoryLabel,
  formatBitrate,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatRelativeDate,
} from '../lib/format';
import type { FileItem, FolderItem, Playlist } from '../types/vyntra';

interface FilesResponse {
  folderId: string | null;
  breadcrumbs: Array<{ id: string | null; name: string }>;
  folders: FolderItem[];
  files: FileItem[];
  allFolders: Array<{ id: string; parent_id: string | null; name: string }>;
}

type SortField = 'name' | 'size' | 'type' | 'date';
type ViewMode = 'list' | 'grid';
type ListStyle = 'table' | 'clean';
type GridStyle = 'preview' | 'icons';
type ItemSize = 1 | 2 | 3 | 4;

interface FileManagerPrefs {
  viewMode: ViewMode;
  listStyle: ListStyle;
  gridStyle: GridStyle;
  size: ItemSize;
  showSize: boolean;
  showDate: boolean;
  showPreviews: boolean;
}

const PREFS_KEY = 'vyntra_files_prefs';
const DEFAULT_PREFS: FileManagerPrefs = {
  viewMode: 'list',
  listStyle: 'table',
  gridStyle: 'preview',
  size: 2,
  showSize: true,
  showDate: true,
  showPreviews: true,
};

function readInitialPrefs(): FileManagerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FileManagerPrefs>;
      const sizeNum = Number(parsed.size);
      const safeSize: ItemSize =
        sizeNum === 1 || sizeNum === 2 || sizeNum === 3 || sizeNum === 4 ? sizeNum : DEFAULT_PREFS.size;
      return {
        viewMode: parsed.viewMode === 'grid' ? 'grid' : 'list',
        listStyle: parsed.listStyle === 'clean' ? 'clean' : 'table',
        gridStyle: parsed.gridStyle === 'icons' ? 'icons' : 'preview',
        size: safeSize,
        showSize: parsed.showSize !== false,
        showDate: parsed.showDate !== false,
        showPreviews: parsed.showPreviews !== false,
      };
    }
    const legacy = localStorage.getItem('vyntra_files_view');
    if (legacy === 'grid') {
      return { ...DEFAULT_PREFS, viewMode: 'grid' };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PREFS;
}

const SIZE_LABELS: Record<ItemSize, string> = {
  1: 'Small',
  2: 'Medium',
  3: 'Large',
  4: 'Extra Large',
};

const SIZE_SHORT_LABELS: Record<ItemSize, string> = {
  1: 'S',
  2: 'M',
  3: 'L',
  4: 'XL',
};

const TABLE_ROW_HEIGHT: Record<ItemSize, string> = {
  1: 'h-8',
  2: 'h-9',
  3: 'h-12',
  4: 'h-14',
};

const TABLE_ICON_SIZE: Record<ItemSize, string> = {
  1: 'h-3.5 w-3.5',
  2: 'h-4 w-4',
  3: 'h-6 w-6',
  4: 'h-8 w-8',
};

const TABLE_PREVIEW_BOX: Record<ItemSize, { box: string; doc: string; folder: string }> = {
  1: { box: 'h-5 w-5', doc: 'h-5 w-4', folder: 'h-4 w-5' },
  2: { box: 'h-6 w-6', doc: 'h-6 w-5', folder: 'h-5 w-6' },
  3: { box: 'h-8 w-8', doc: 'h-8 w-6', folder: 'h-7 w-8' },
  4: { box: 'h-10 w-10', doc: 'h-10 w-8', folder: 'h-8 w-10' },
};

const CLEAN_LIST_SIZE: Record<ItemSize, { pad: string; box: string; doc: string; folder: string; title: string; meta: string }> = {
  1: { pad: 'py-1.5', box: 'h-7 w-7', doc: 'h-7 w-6', folder: 'h-6 w-7', title: 'text-xs', meta: 'text-[10.5px]' },
  2: { pad: 'py-2', box: 'h-9 w-9', doc: 'h-9 w-7', folder: 'h-7 w-9', title: 'text-[13px]', meta: 'text-[11px]' },
  3: { pad: 'py-2.5', box: 'h-12 w-12', doc: 'h-11 w-9', folder: 'h-10 w-12', title: 'text-sm', meta: 'text-xs' },
  4: { pad: 'py-3', box: 'h-16 w-16', doc: 'h-14 w-11', folder: 'h-12 w-16', title: 'text-[15px]', meta: 'text-xs' },
};

const GRID_COLUMNS: Record<ItemSize, string> = {
  1: 'grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8',
  2: 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7',
  3: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6',
  4: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
};

const GRID_PREVIEW_SIZE: Record<ItemSize, { frame: string; box: string; doc: string; folder: string; title: string; meta: string; pad: string }> = {
  1: { frame: 'h-14', box: 'h-12 w-12', doc: 'h-12 w-10', folder: 'h-11 w-14', title: 'text-[11px]', meta: 'text-[10px]', pad: 'px-1.5 py-2' },
  2: { frame: 'h-20', box: 'h-16 w-16', doc: 'h-16 w-13', folder: 'h-14 w-[72px]', title: 'text-xs', meta: 'text-[10.5px]', pad: 'px-2 py-2.5' },
  3: { frame: 'h-24', box: 'h-24 w-24', doc: 'h-22 w-[70px]', folder: 'h-[72px] w-[88px]', title: 'text-[13px]', meta: 'text-[11px]', pad: 'px-2.5 py-3' },
  4: { frame: 'h-32', box: 'h-30 w-30', doc: 'h-28 w-[90px]', folder: 'h-[88px] w-[108px]', title: 'text-sm', meta: 'text-xs', pad: 'px-3 py-3.5' },
};

const GRID_COMPACT_ICON_SIZE: Record<ItemSize, { icon: string; title: string; meta: string; pad: string }> = {
  1: { icon: 'h-6 w-6', title: 'text-[11px]', meta: 'text-[10px]', pad: 'px-1.5 py-2' },
  2: { icon: 'h-8 w-8', title: 'text-[11.5px]', meta: 'text-[10.5px]', pad: 'px-2 py-2.5' },
  3: { icon: 'h-11 w-11', title: 'text-xs', meta: 'text-[11px]', pad: 'px-2.5 py-3' },
  4: { icon: 'h-14 w-14', title: 'text-[13px]', meta: 'text-xs', pad: 'px-3 py-3.5' },
};

function formatFolderCount(count?: number): string {
  if (typeof count !== 'number' || !Number.isFinite(count)) return 'Folder';
  if (count === 0) return 'Empty';
  return count === 1 ? '1 item' : `${count} items`;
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

  const [history, setHistory] = useState<Array<string | null>>([null]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const folderId = history[historyIdx] ?? null;

  const [data, setData] = useState<FilesResponse>({
    folderId: null,
    breadcrumbs: [{ id: null, name: 'My Files' }],
    folders: [],
    files: [],
    allFolders: [],
  });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortField>('name');
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');
  const [prefs, setPrefs] = useState<FileManagerPrefs>(readInitialPrefs);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [actionTarget, setActionTarget] = useState<
    { kind: 'file'; item: FileItem } | { kind: 'folder'; item: FolderItem } | null
  >(null);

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

  const viewMenuRef = useRef<HTMLDivElement>(null);

  const updatePrefs = useCallback((patch: Partial<FileManagerPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
        localStorage.setItem('vyntra_files_view', next.viewMode);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const navigateToFolder = useCallback(
    (nextId: string | null) => {
      setSearch('');
      setSelectedKey(null);
      setActionTarget(null);
      setHistory((prev) => {
        if (prev[historyIdx] === nextId) return prev;
        const sliced = prev.slice(0, historyIdx + 1);
        sliced.push(nextId);
        return sliced;
      });
      setHistoryIdx((idx) => {
        if (history[idx] === nextId) return idx;
        return idx + 1;
      });
    },
    [history, historyIdx]
  );

  const goBack = () => {
    if (historyIdx > 0) {
      setHistoryIdx((i) => i - 1);
      setSearch('');
      setSelectedKey(null);
      setActionTarget(null);
    }
  };

  const goForward = () => {
    if (historyIdx < history.length - 1) {
      setHistoryIdx((i) => i + 1);
      setSearch('');
      setSelectedKey(null);
      setActionTarget(null);
    }
  };

  useEffect(() => {
    if (!viewMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [viewMenuOpen]);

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
    const t = setTimeout(() => void load(), 120);
    return () => clearTimeout(t);
  }, [load, revision]);

  useEffect(() => {
    void apiFetch<{ playlists: Playlist[] }>('/api/library/playlists')
      .then((r) => setPlaylists(r.playlists))
      .catch(() => {});
  }, []);

  const toggleColumnSort = (field: SortField) => {
    if (sort === field) {
      setDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSort(field);
      setDir(field === 'date' || field === 'size' ? 'desc' : 'asc');
    }
  };

  const totalBytes = useMemo(
    () => data.files.reduce((sum, f) => sum + Number(f.size_bytes || 0), 0),
    [data.files]
  );

  const openDetails = async (id: string) => {
    try {
      const res = await apiFetch<{ file: FileItem }>(`/api/files/${encodeURIComponent(id)}`);
      setSelectedFile(res.file);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load details.', 'error');
    }
  };

  const handleToggleFavorite = async (item: FileItem) => {
    const isFav = Boolean(item.is_favorite);
    try {
      await apiFetch(`/api/library/favorites/${encodeURIComponent(item.id)}`, {
        method: isFav ? 'DELETE' : 'POST',
      });
      setData((prev) => ({
        ...prev,
        files: prev.files.map((f) => (f.id === item.id ? { ...f, is_favorite: isFav ? 0 : 1 } : f)),
      }));
      if (selectedFile?.id === item.id) {
        setSelectedFile({ ...selectedFile, is_favorite: isFav ? 0 : 1 });
      }
      notify(isFav ? 'Removed from favorites.' : 'Added to favorites.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update favorite.', 'error');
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
      if (selectedKey === `${trashConfirm.kind}:${trashConfirm.id}`) setSelectedKey(null);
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
        body: JSON.stringify({
          label: subLabel.trim() || file.name,
          language: subLang.trim() || 'en',
          format: ext,
          content,
        }),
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

  const SortIndicator = ({ field }: { field: SortField }) => {
    if (sort !== field) return null;
    return dir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-[#38BDF8]" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[#38BDF8]" />
    );
  };

  const selectedLabel = useMemo(() => {
    if (!selectedKey) return '';
    const [kind, id] = selectedKey.split(':');
    if (kind === 'folder') {
      const f = data.folders.find((x) => x.id === id);
      return f ? `${f.name} · ${formatFolderCount(f.item_count)}` : '';
    }
    const f = data.files.find((x) => x.id === id);
    return f ? `${f.original_name} · ${formatBytes(f.size_bytes)}` : '';
  }, [selectedKey, data.folders, data.files]);

  const itemCountSummary = search.trim()
    ? `${data.folders.length + data.files.length} match${data.folders.length + data.files.length === 1 ? '' : 'es'}`
    : `${data.folders.length} folder${data.folders.length === 1 ? '' : 's'}, ${data.files.length} file${data.files.length === 1 ? '' : 's'}${data.files.length > 0 ? ` · ${formatBytes(totalBytes)}` : ''}`;

  const activeStyleLabel =
    prefs.viewMode === 'list'
      ? prefs.listStyle === 'table'
        ? 'Table'
        : 'Clean'
      : prefs.gridStyle === 'preview'
      ? 'Preview'
      : 'Icons';

  const isPreviewGallery = prefs.viewMode === 'grid' && prefs.gridStyle === 'preview';
  const isCleanList = prefs.viewMode === 'list' && prefs.listStyle === 'clean';
  const tablePreview = TABLE_PREVIEW_BOX[prefs.size];
  const cleanSize = CLEAN_LIST_SIZE[prefs.size];
  const gridPreview = GRID_PREVIEW_SIZE[prefs.size];
  const gridIcon = GRID_COMPACT_ICON_SIZE[prefs.size];

  return (
    <div
      className={`overflow-visible rounded-xl border transition-colors ${
        isPreviewGallery || isCleanList ? 'bg-[#090C11]' : 'bg-[#11161F]'
      } ${dragOver ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/40' : 'border-white/[0.08]'}`}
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
      {/* Unified Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-t-xl border-b border-white/[0.07] bg-[#141A24] px-3 py-2">
        {/* Back / Forward History */}
        <div className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0C1017]">
          <button
            type="button"
            disabled={historyIdx <= 0}
            onClick={goBack}
            className="inline-flex h-full w-7 items-center justify-center text-slate-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            title="Back"
            aria-label="Go back"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={historyIdx >= history.length - 1}
            onClick={goForward}
            className="inline-flex h-full w-7 items-center justify-center border-l border-white/[0.08] text-slate-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
            title="Forward"
            aria-label="Go forward"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Breadcrumb Pathbar */}
        <nav
          aria-label="Folder path"
          className="flex h-7 min-w-[160px] flex-1 items-center gap-0.5 overflow-x-auto rounded-md border border-white/[0.08] bg-[#0C1017] px-2 text-xs"
        >
          {data.breadcrumbs.map((crumb, idx) => {
            const isLast = idx === data.breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.id || 'root'}>
                {idx > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-600" />}
                <button
                  type="button"
                  onClick={() => navigateToFolder(crumb.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors whitespace-nowrap ${
                    isLast
                      ? 'font-medium text-slate-100'
                      : 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100'
                  }`}
                >
                  {idx === 0 && <HardDrive className="h-3 w-3 shrink-0 text-[#38BDF8]" />}
                  <span>{crumb.name}</span>
                </button>
              </React.Fragment>
            );
          })}
        </nav>

        {/* Search */}
        <div className="relative w-full sm:w-44">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter..."
            aria-label="Filter files and folders"
            className="h-7 w-full rounded-md border border-white/[0.08] bg-[#0C1017] pl-7 pr-6 text-xs text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-slate-200"
              aria-label="Clear filter"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Sort */}
        <div className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0C1017]">
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortField)}
            className="h-full bg-transparent pl-2 pr-1 text-[11px] font-medium text-slate-200 focus:outline-none"
            aria-label="Sort by"
          >
            <option value="name" className="bg-[#11161F]">Name</option>
            <option value="size" className="bg-[#11161F]">Size</option>
            <option value="type" className="bg-[#11161F]">Type</option>
            <option value="date" className="bg-[#11161F]">Modified</option>
          </select>
          <button
            type="button"
            onClick={() => setDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex h-full w-6 items-center justify-center border-l border-white/[0.08] text-slate-300 hover:bg-white/[0.06] hover:text-white"
            title={dir === 'asc' ? 'Ascending' : 'Descending'}
            aria-label={dir === 'asc' ? 'Sort ascending' : 'Sort descending'}
          >
            {dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
          </button>
        </div>

        {/* Quick List / Grid Toggle */}
        <div
          className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border border-white/[0.08] bg-[#0C1017]"
          role="group"
          aria-label="View mode"
        >
          <button
            type="button"
            onClick={() => updatePrefs({ viewMode: 'list' })}
            className={`inline-flex h-full w-7 items-center justify-center transition-colors ${
              prefs.viewMode === 'list'
                ? 'bg-white/[0.12] text-[#38BDF8]'
                : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
            }`}
            title="List view"
            aria-label="List view"
            aria-pressed={prefs.viewMode === 'list'}
          >
            <LayoutList className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => updatePrefs({ viewMode: 'grid' })}
            className={`inline-flex h-full w-7 items-center justify-center border-l border-white/[0.08] transition-colors ${
              prefs.viewMode === 'grid'
                ? 'bg-white/[0.12] text-[#38BDF8]'
                : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
            }`}
            title="Grid view"
            aria-label="Grid view"
            aria-pressed={prefs.viewMode === 'grid'}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* View Options Popover (Layout, Style, Size, Metadata) */}
        <div ref={viewMenuRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setViewMenuOpen((v) => !v)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
              viewMenuOpen
                ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                : 'border-white/[0.10] bg-[#0C1017] text-slate-200 hover:bg-white/[0.06]'
            }`}
            title="Customize view style and size"
            aria-label="View options"
            aria-expanded={viewMenuOpen}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#38BDF8]" />
            <span className="hidden lg:inline">
              {activeStyleLabel} · {SIZE_SHORT_LABELS[prefs.size]}
            </span>
          </button>

          {viewMenuOpen && (
            <div
              role="dialog"
              aria-label="View options"
              className="absolute right-0 top-9 z-40 w-72 rounded-xl border border-white/[0.12] bg-[#141A24] p-3.5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-100">View options</h4>
                <button
                  type="button"
                  onClick={() => updatePrefs(DEFAULT_PREFS)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </button>
              </div>

              {/* Layout Choice */}
              <div className="mt-3">
                <p className="mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">Layout</p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updatePrefs({ viewMode: 'list' })}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-medium transition-colors ${
                      prefs.viewMode === 'list'
                        ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                        : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <LayoutList className="h-3.5 w-3.5" /> List
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ viewMode: 'grid' })}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-medium transition-colors ${
                      prefs.viewMode === 'grid'
                        ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                        : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" /> Grid
                  </button>
                </div>
              </div>

              {/* Style Choice */}
              <div className="mt-3">
                <p className="mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-slate-400">Style</p>
                {prefs.viewMode === 'list' ? (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => updatePrefs({ listStyle: 'table' })}
                      className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                        prefs.listStyle === 'table'
                          ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                          : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="text-xs font-medium">Table</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">Desktop columns</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => updatePrefs({ listStyle: 'clean' })}
                      className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                        prefs.listStyle === 'clean'
                          ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                          : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="text-xs font-medium">Clean</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">Minimal rows</div>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => updatePrefs({ gridStyle: 'preview' })}
                      className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                        prefs.gridStyle === 'preview'
                          ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                          : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="text-xs font-medium">Preview</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">Thumbnails & docs</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => updatePrefs({ gridStyle: 'icons' })}
                      className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                        prefs.gridStyle === 'icons'
                          ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#7DD3FC]'
                          : 'border-white/[0.08] bg-[#0C1017] text-slate-300 hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="text-xs font-medium">Icons</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">Compact glyphs</div>
                    </button>
                  </div>
                )}
              </div>

              {/* Size Slider */}
              <div className="mt-3.5">
                <div className="mb-1.5 flex items-center justify-between text-[10.5px]">
                  <span className="font-medium uppercase tracking-wider text-slate-400">Item size</span>
                  <span className="font-medium text-slate-200">{SIZE_LABELS[prefs.size]}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={4}
                  step={1}
                  value={prefs.size}
                  onChange={(e) => updatePrefs({ size: Number(e.target.value) as ItemSize })}
                  aria-label="Item size"
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-white/10 accent-[#38BDF8]"
                />
                <div className="mt-1 flex justify-between text-[10px] text-slate-500">
                  {([1, 2, 3, 4] as ItemSize[]).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => updatePrefs({ size: lvl })}
                      className={`rounded px-1 ${
                        prefs.size === lvl ? 'font-semibold text-[#38BDF8]' : 'hover:text-slate-300'
                      }`}
                    >
                      {SIZE_SHORT_LABELS[lvl]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Display Details */}
              <div className="mt-3.5 space-y-2 border-t border-white/[0.07] pt-3 text-xs text-slate-300">
                <label className="flex cursor-pointer items-center justify-between">
                  <span>Show file previews</span>
                  <input
                    type="checkbox"
                    checked={prefs.showPreviews}
                    onChange={(e) => updatePrefs({ showPreviews: e.target.checked })}
                    className="h-3.5 w-3.5 rounded accent-[#38BDF8]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between">
                  <span>Show file size</span>
                  <input
                    type="checkbox"
                    checked={prefs.showSize}
                    onChange={(e) => updatePrefs({ showSize: e.target.checked })}
                    className="h-3.5 w-3.5 rounded accent-[#38BDF8]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between">
                  <span>Show modified date</span>
                  <input
                    type="checkbox"
                    checked={prefs.showDate}
                    onChange={(e) => updatePrefs({ showDate: e.target.checked })}
                    className="h-3.5 w-3.5 rounded accent-[#38BDF8]"
                  />
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Create Folder & Upload */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setNewFolderOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.10] bg-[#0C1017] px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/[0.06] whitespace-nowrap"
            title="New folder"
          >
            <FolderPlus className="h-3.5 w-3.5 text-[#38BDF8]" />
            <span className="hidden md:inline">New folder</span>
          </button>
          <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-[#0284C7] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#0EA5E9] whitespace-nowrap">
            <Upload className="h-3.5 w-3.5" />
            <span>Upload</span>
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

      {/* Inline New Folder Bar */}
      {newFolderOpen && (
        <form
          onSubmit={(e) => void handleCreateFolder(e)}
          className="flex items-center gap-2 border-b border-white/[0.07] bg-[#0F141D] px-3 py-2"
        >
          <FileTypeIcon filename="" isFolder className="h-4 w-4 shrink-0" />
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="New folder name..."
            className="h-7 flex-1 rounded-md border border-white/[0.10] bg-[#0A0D12] px-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
          <button
            type="submit"
            className="h-7 rounded-md bg-[#0284C7] px-3 text-[11px] font-medium text-white hover:bg-[#0EA5E9]"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => {
              setNewFolderOpen(false);
              setNewFolderName('');
            }}
            className="h-7 rounded-md px-2 text-[11px] text-slate-400 hover:bg-white/[0.05] hover:text-white"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Drag Overlay Strip */}
      {dragOver && (
        <div className="border-b border-[#38BDF8]/40 bg-[#38BDF8]/10 px-4 py-2 text-center text-xs font-medium text-[#7DD3FC]">
          Drop files here to upload into {data.breadcrumbs[data.breadcrumbs.length - 1]?.name}
        </div>
      )}

      {/* Main Content + Optional Properties Drawer */}
      <div className="flex flex-col xl:flex-row">
        <div className="min-w-0 flex-1">
          {prefs.viewMode === 'list' && prefs.listStyle === 'table' ? (
            /* Desktop GNOME-style Table List View */
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="h-8 border-b border-white/[0.07] bg-[#0F141D] text-[11px] font-medium text-slate-400 select-none">
                    <th className="px-3 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleColumnSort('name')}
                        className="inline-flex items-center gap-1 hover:text-slate-100"
                      >
                        Name <SortIndicator field="name" />
                      </button>
                    </th>
                    {prefs.showSize && (
                      <th className="hidden w-24 px-3 text-right font-medium sm:table-cell">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort('size')}
                          className="inline-flex items-center gap-1 hover:text-slate-100"
                        >
                          Size <SortIndicator field="size" />
                        </button>
                      </th>
                    )}
                    <th className="hidden w-28 px-3 font-medium md:table-cell">
                      <button
                        type="button"
                        onClick={() => toggleColumnSort('type')}
                        className="inline-flex items-center gap-1 hover:text-slate-100"
                      >
                        Type <SortIndicator field="type" />
                      </button>
                    </th>
                    {prefs.showDate && (
                      <th className="hidden w-36 px-3 text-right font-medium lg:table-cell">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort('date')}
                          className="inline-flex items-center gap-1 hover:text-slate-100"
                        >
                          Modified <SortIndicator field="date" />
                        </button>
                      </th>
                    )}
                    <th className="w-36 px-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {loading && (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-xs text-slate-500">
                        Loading files...
                      </td>
                    </tr>
                  )}
                  {!loading && data.folders.length === 0 && data.files.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-10 text-center text-xs text-slate-400">
                        {search.trim()
                          ? 'No matching files or folders found.'
                          : 'This folder is empty. Drop files here or click Upload.'}
                      </td>
                    </tr>
                  )}

                  {!loading &&
                    data.folders.map((folder) => {
                      const key = `folder:${folder.id}`;
                      const isSelected = selectedKey === key;
                      return (
                        <tr
                          key={folder.id}
                          onClick={() => setSelectedKey(key)}
                          onDoubleClick={() => navigateToFolder(folder.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'folder', item: folder });
                          }}
                          className={`group ${TABLE_ROW_HEIGHT[prefs.size]} transition-colors ${
                            isSelected ? 'bg-[#38BDF8]/[0.11]' : 'hover:bg-white/[0.035]'
                          }`}
                        >
                          <td className="px-3">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigateToFolder(folder.id);
                              }}
                              className="flex max-w-[440px] items-center gap-2.5 text-left font-medium text-slate-100 hover:text-[#7DD3FC]"
                            >
                              {prefs.showPreviews && prefs.size >= 3 ? (
                                <LayeredFolderIcon className={`${tablePreview.folder} shrink-0`} />
                              ) : (
                                <FileTypeIcon filename={folder.name} isFolder className={`${TABLE_ICON_SIZE[prefs.size]} shrink-0`} />
                              )}
                              <span className="truncate">{folder.name}</span>
                            </button>
                          </td>
                          {prefs.showSize && (
                            <td className="hidden px-3 text-right text-[11.5px] text-slate-500 sm:table-cell whitespace-nowrap">
                              {typeof folder.item_count === 'number' ? formatFolderCount(folder.item_count) : '—'}
                            </td>
                          )}
                          <td className="hidden px-3 text-[11.5px] text-slate-400 md:table-cell">Folder</td>
                          {prefs.showDate && (
                            <td className="hidden px-3 text-right text-[11.5px] text-slate-400 lg:table-cell tabular-nums whitespace-nowrap">
                              {formatDateTime(folder.updated_at || folder.created_at)}
                            </td>
                          )}
                          <td className="px-3 text-right">
                            <div className="inline-flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRenameTarget({ kind: 'folder', id: folder.id, name: folder.name });
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-white"
                                title="Rename"
                                aria-label={`Rename ${folder.name}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTrashConfirm({ kind: 'folder', id: folder.id, name: folder.name });
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-red-500/15 hover:text-red-400"
                                title="Move to trash"
                                aria-label={`Move ${folder.name} to trash`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}

                  {!loading &&
                    data.files.map((file) => {
                      const key = `file:${file.id}`;
                      const isSelected = selectedKey === key || selectedFile?.id === file.id;
                      return (
                        <tr
                          key={file.id}
                          onClick={() => setSelectedKey(key)}
                          onDoubleClick={() => handleOpen(file)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'file', item: file });
                          }}
                          className={`group ${TABLE_ROW_HEIGHT[prefs.size]} transition-colors ${
                            isSelected ? 'bg-[#38BDF8]/[0.11]' : 'hover:bg-white/[0.035]'
                          }`}
                        >
                          <td className="px-3">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedKey(key);
                                handleOpen(file);
                              }}
                              className="flex max-w-[440px] items-center gap-2.5 text-left text-slate-100 hover:text-[#7DD3FC]"
                            >
                              {prefs.showPreviews && prefs.size >= 3 ? (
                                <FilePreviewTile
                                  fileId={file.id}
                                  filename={file.original_name}
                                  category={file.category}
                                  hasThumbnail={Boolean(file.thumbnail_key)}
                                  showPreview
                                  compact
                                  boxClass={tablePreview.box}
                                  docClass={tablePreview.doc}
                                />
                              ) : (
                                <FileTypeIcon
                                  filename={file.original_name}
                                  category={file.category}
                                  className={`${TABLE_ICON_SIZE[prefs.size]} shrink-0`}
                                />
                              )}
                              <span className="truncate font-normal">{file.original_name}</span>
                              {Boolean(file.is_favorite) && (
                                <Heart className="h-3 w-3 shrink-0 fill-rose-400 text-rose-400" />
                              )}
                            </button>
                          </td>
                          {prefs.showSize && (
                            <td className="hidden px-3 text-right font-mono text-[11.5px] text-slate-300 sm:table-cell tabular-nums whitespace-nowrap">
                              {formatBytes(file.size_bytes)}
                            </td>
                          )}
                          <td className="hidden px-3 text-[11.5px] text-slate-400 md:table-cell whitespace-nowrap">
                            {categoryLabel(file.category)}
                          </td>
                          {prefs.showDate && (
                            <td className="hidden px-3 text-right text-[11.5px] text-slate-400 lg:table-cell tabular-nums whitespace-nowrap">
                              {formatDateTime(file.updated_at || file.created_at)}
                            </td>
                          )}
                          <td className="px-3 text-right">
                            <div className="inline-flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openDetails(file.id);
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-[#38BDF8]"
                                title="Properties"
                                aria-label={`Properties for ${file.original_name}`}
                              >
                                <Info className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void downloadFileSecure(file.id, file.original_name);
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-white"
                                title="Download"
                                aria-label={`Download ${file.original_name}`}
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRenameTarget({ kind: 'file', id: file.id, name: file.original_name });
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-white"
                                title="Rename"
                                aria-label={`Rename ${file.original_name}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMoveTarget(file);
                                  setMoveFolderId(file.folder_id || 'root');
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-white"
                                title="Move"
                                aria-label={`Move ${file.original_name}`}
                              >
                                <FolderInput className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleCopy(file);
                                }}
                                className="hidden h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-white/[0.08] hover:text-white sm:inline-flex"
                                title="Duplicate"
                                aria-label={`Duplicate ${file.original_name}`}
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTrashConfirm({ kind: 'file', id: file.id, name: file.original_name });
                                }}
                                className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-red-500/15 hover:text-red-400"
                                title="Move to trash"
                                aria-label={`Move ${file.original_name} to trash`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          ) : prefs.viewMode === 'list' && prefs.listStyle === 'clean' ? (
            /* Minimal iOS-inspired Clean List View */
            <div className="divide-y divide-white/[0.05] px-2 py-1">
              {loading && <p className="py-10 text-center text-xs text-slate-500">Loading files...</p>}
              {!loading && data.folders.length === 0 && data.files.length === 0 && (
                <p className="py-12 text-center text-xs text-slate-400">
                  {search.trim()
                    ? 'No matching files or folders found.'
                    : 'This folder is empty. Drop files here or click Upload.'}
                </p>
              )}

              {!loading &&
                data.folders.map((folder) => {
                  const key = `folder:${folder.id}`;
                  const isSelected = selectedKey === key;
                  return (
                    <div
                      key={folder.id}
                      onClick={() => navigateToFolder(folder.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedKey(key);
                        setActionTarget({ kind: 'folder', item: folder });
                      }}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 transition-colors ${cleanSize.pad} ${
                        isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      {prefs.showPreviews ? (
                        <LayeredFolderIcon className={`${cleanSize.folder} shrink-0`} />
                      ) : (
                        <FileTypeIcon filename={folder.name} isFolder className={`${cleanSize.folder} shrink-0`} />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className={`truncate font-medium text-slate-100 ${cleanSize.title}`}>{folder.name}</p>
                        {(prefs.showDate || prefs.showSize) && (
                          <p className={`mt-0.5 truncate text-slate-500 ${cleanSize.meta}`}>
                            {[
                              prefs.showDate ? formatRelativeDate(folder.updated_at || folder.created_at) : null,
                              prefs.showSize ? formatFolderCount(folder.item_count) : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'folder', item: folder });
                        }}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-white/[0.08] hover:text-white"
                        aria-label={`More actions for ${folder.name}`}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-600" />
                    </div>
                  );
                })}

              {!loading &&
                data.files.map((file) => {
                  const key = `file:${file.id}`;
                  const isSelected = selectedKey === key || selectedFile?.id === file.id;
                  return (
                    <div
                      key={file.id}
                      onClick={() => {
                        setSelectedKey(key);
                        handleOpen(file);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedKey(key);
                        setActionTarget({ kind: 'file', item: file });
                      }}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 transition-colors ${cleanSize.pad} ${
                        isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      {prefs.showPreviews ? (
                        <FilePreviewTile
                          fileId={file.id}
                          filename={file.original_name}
                          category={file.category}
                          hasThumbnail={Boolean(file.thumbnail_key)}
                          showPreview
                          compact={prefs.size <= 2}
                          boxClass={cleanSize.box}
                          docClass={cleanSize.doc}
                        />
                      ) : (
                        <FileTypeIcon
                          filename={file.original_name}
                          category={file.category}
                          className={`${TABLE_ICON_SIZE[prefs.size]} shrink-0`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className={`truncate font-medium text-slate-100 ${cleanSize.title}`}>
                            {file.original_name}
                          </p>
                          {Boolean(file.is_favorite) && (
                            <Heart className="h-3 w-3 shrink-0 fill-rose-400 text-rose-400" />
                          )}
                        </div>
                        {(prefs.showDate || prefs.showSize) && (
                          <p className={`mt-0.5 truncate text-slate-500 tabular-nums ${cleanSize.meta}`}>
                            {[
                              prefs.showDate ? formatRelativeDate(file.updated_at || file.created_at) : null,
                              prefs.showSize ? formatBytes(file.size_bytes) : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'file', item: file });
                        }}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-white/[0.08] hover:text-white"
                        aria-label={`More actions for ${file.original_name}`}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
            </div>
          ) : prefs.viewMode === 'grid' && prefs.gridStyle === 'preview' ? (
            /* iOS Files-inspired Preview Grid View */
            <div className="p-3 sm:p-4">
              {loading && <p className="py-10 text-center text-xs text-slate-500">Loading files...</p>}
              {!loading && data.folders.length === 0 && data.files.length === 0 && (
                <p className="py-12 text-center text-xs text-slate-400">
                  {search.trim()
                    ? 'No matching files or folders found.'
                    : 'This folder is empty. Drop files here or click Upload.'}
                </p>
              )}
              {!loading && (data.folders.length > 0 || data.files.length > 0) && (
                <div className={`grid gap-x-2 gap-y-4 ${GRID_COLUMNS[prefs.size]}`}>
                  {data.folders.map((folder) => {
                    const key = `folder:${folder.id}`;
                    const isSelected = selectedKey === key;
                    return (
                      <div
                        key={folder.id}
                        onClick={() => setSelectedKey(key)}
                        onDoubleClick={() => navigateToFolder(folder.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'folder', item: folder });
                        }}
                        className={`group relative flex cursor-pointer flex-col items-center rounded-xl text-center transition-colors ${gridPreview.pad} ${
                          isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'folder', item: folder });
                          }}
                          className="absolute right-1.5 top-1.5 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-slate-200 opacity-0 transition-opacity hover:bg-black/80 hover:text-white group-hover:opacity-100"
                          aria-label={`More actions for ${folder.name}`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                        <div className={`flex w-full items-center justify-center ${gridPreview.frame}`}>
                          <LayeredFolderIcon className={`${gridPreview.folder} transition-transform group-hover:scale-[1.03]`} />
                        </div>
                        <p
                          className={`mt-2 line-clamp-2 w-full break-words [overflow-wrap:anywhere] font-medium leading-snug text-slate-100 ${gridPreview.title}`}
                        >
                          {folder.name}
                        </p>
                        {prefs.showSize && (
                          <p className={`mt-0.5 text-slate-500 ${gridPreview.meta}`}>
                            {formatFolderCount(folder.item_count)}
                          </p>
                        )}
                      </div>
                    );
                  })}

                  {data.files.map((file) => {
                    const key = `file:${file.id}`;
                    const isSelected = selectedKey === key || selectedFile?.id === file.id;
                    return (
                      <div
                        key={file.id}
                        onClick={() => setSelectedKey(key)}
                        onDoubleClick={() => handleOpen(file)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'file', item: file });
                        }}
                        className={`group relative flex cursor-pointer flex-col items-center rounded-xl text-center transition-colors ${gridPreview.pad} ${
                          isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'file', item: file });
                          }}
                          className="absolute right-1.5 top-1.5 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-slate-200 opacity-0 transition-opacity hover:bg-black/80 hover:text-white group-hover:opacity-100"
                          aria-label={`More actions for ${file.original_name}`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                        <div className={`flex w-full items-center justify-center ${gridPreview.frame}`}>
                          <FilePreviewTile
                            fileId={file.id}
                            filename={file.original_name}
                            category={file.category}
                            hasThumbnail={Boolean(file.thumbnail_key)}
                            showPreview={prefs.showPreviews}
                            compact={prefs.size === 1}
                            boxClass={gridPreview.box}
                            docClass={gridPreview.doc}
                          />
                        </div>
                        <p
                          className={`mt-2 line-clamp-2 w-full break-words [overflow-wrap:anywhere] font-medium leading-snug text-slate-100 ${gridPreview.title}`}
                        >
                          {file.original_name}
                        </p>
                        {prefs.showDate && (
                          <p className={`mt-0.5 text-slate-500 ${gridPreview.meta}`}>
                            {formatRelativeDate(file.updated_at || file.created_at)}
                          </p>
                        )}
                        {prefs.showSize && (
                          <p className={`text-slate-500 tabular-nums ${gridPreview.meta}`}>
                            {formatBytes(file.size_bytes)}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Compact Desktop Icons Grid View */
            <div className="p-2.5">
              {loading && <p className="py-8 text-center text-xs text-slate-500">Loading files...</p>}
              {!loading && data.folders.length === 0 && data.files.length === 0 && (
                <p className="py-10 text-center text-xs text-slate-400">
                  {search.trim()
                    ? 'No matching files or folders found.'
                    : 'This folder is empty. Drop files here or click Upload.'}
                </p>
              )}
              {!loading && (data.folders.length > 0 || data.files.length > 0) && (
                <div className={`grid gap-1 ${GRID_COLUMNS[prefs.size]}`}>
                  {data.folders.map((folder) => {
                    const key = `folder:${folder.id}`;
                    const isSelected = selectedKey === key;
                    return (
                      <div
                        key={folder.id}
                        onClick={() => setSelectedKey(key)}
                        onDoubleClick={() => navigateToFolder(folder.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'folder', item: folder });
                        }}
                        className={`group relative flex cursor-pointer flex-col items-center rounded-lg text-center transition-colors ${gridIcon.pad} ${
                          isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.05]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'folder', item: folder });
                          }}
                          className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100"
                          aria-label={`More actions for ${folder.name}`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                        <FileTypeIcon filename={folder.name} isFolder className={`${gridIcon.icon} shrink-0`} />
                        <p
                          className={`mt-1.5 line-clamp-2 w-full break-words [overflow-wrap:anywhere] font-medium leading-tight text-slate-100 ${gridIcon.title}`}
                        >
                          {folder.name}
                        </p>
                        {prefs.showSize && (
                          <p className={`mt-0.5 text-slate-500 ${gridIcon.meta}`}>
                            {formatFolderCount(folder.item_count)}
                          </p>
                        )}
                      </div>
                    );
                  })}

                  {data.files.map((file) => {
                    const key = `file:${file.id}`;
                    const isSelected = selectedKey === key || selectedFile?.id === file.id;
                    return (
                      <div
                        key={file.id}
                        onClick={() => setSelectedKey(key)}
                        onDoubleClick={() => handleOpen(file)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedKey(key);
                          setActionTarget({ kind: 'file', item: file });
                        }}
                        className={`group relative flex cursor-pointer flex-col items-center rounded-lg text-center transition-colors ${gridIcon.pad} ${
                          isSelected ? 'bg-[#38BDF8]/[0.14]' : 'hover:bg-white/[0.05]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedKey(key);
                            setActionTarget({ kind: 'file', item: file });
                          }}
                          className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100"
                          aria-label={`More actions for ${file.original_name}`}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                        <FileTypeIcon
                          filename={file.original_name}
                          category={file.category}
                          className={`${gridIcon.icon} shrink-0`}
                        />
                        <p
                          className={`mt-1.5 line-clamp-2 w-full break-words [overflow-wrap:anywhere] leading-tight text-slate-100 ${gridIcon.title}`}
                        >
                          {file.original_name}
                        </p>
                        {prefs.showSize && (
                          <p className={`mt-0.5 font-mono text-slate-500 tabular-nums ${gridIcon.meta}`}>
                            {formatBytes(file.size_bytes)}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact Properties Inspector */}
        {selectedFile && (
          <aside className="w-full shrink-0 border-t border-white/[0.07] bg-[#0F141D] p-3.5 xl:w-72 xl:border-l xl:border-t-0">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <FileTypeIcon
                  filename={selectedFile.original_name}
                  category={selectedFile.category}
                  className="h-4 w-4 shrink-0"
                />
                <h3 className="truncate text-xs font-semibold text-slate-100">{selectedFile.original_name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
                aria-label="Close properties"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <dl className="mt-3 space-y-1.5 text-[11.5px]">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Type</dt>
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
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Modified</dt>
                <dd className="text-slate-200 tabular-nums">
                  {formatDateTime(selectedFile.updated_at || selectedFile.created_at)}
                </dd>
              </div>
              {selectedFile.duration_seconds ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Duration</dt>
                  <dd className="font-mono text-slate-100 tabular-nums">
                    {formatDuration(selectedFile.duration_seconds)}
                  </dd>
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

            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => {
                  setMoveTarget(selectedFile);
                  setMoveFolderId(selectedFile.folder_id || 'root');
                }}
                className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/[0.06]"
              >
                Move
              </button>
              <button
                type="button"
                onClick={() => void handleToggleFavorite(selectedFile)}
                className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/[0.06]"
              >
                <Heart className={`h-3 w-3 ${selectedFile.is_favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
                {selectedFile.is_favorite ? 'Favorited' : 'Favorite'}
              </button>
              <button
                type="button"
                onClick={() => void downloadFileSecure(selectedFile.id, selectedFile.original_name)}
                className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/[0.06]"
              >
                Download
              </button>
            </div>

            {playlists.length > 0 && (
              <div className="mt-3 border-t border-white/[0.07] pt-3">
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
                  className="mt-1 h-7 w-full rounded-md border border-white/10 bg-[#0A0D12] px-2 text-[11px] text-slate-200"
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

            {['video', 'movie', 'tv'].includes(selectedFile.category) && (
              <div className="mt-3 border-t border-white/[0.07] pt-3">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <Subtitles className="h-3.5 w-3.5 text-[#38BDF8]" />
                  Subtitles ({selectedFile.externalSubtitles?.length || 0})
                </p>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={subLabel}
                    onChange={(e) => setSubLabel(e.target.value)}
                    placeholder="Label"
                    className="h-7 rounded-md border border-white/10 bg-[#0A0D12] px-2 text-[11px] text-slate-200"
                  />
                  <input
                    type="text"
                    value={subLang}
                    onChange={(e) => setSubLang(e.target.value)}
                    placeholder="en"
                    className="h-7 rounded-md border border-white/10 bg-[#0A0D12] px-2 text-[11px] text-slate-200"
                  />
                </div>
                <label className="mt-1.5 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-white/10 px-2.5 text-[11px] text-slate-200 hover:bg-white/[0.06]">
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
                  <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
                    {selectedFile.externalSubtitles.map((sub) => (
                      <li key={sub.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">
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
                          className="shrink-0 text-slate-500 hover:text-red-400"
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

      {/* Bottom Status Bar */}
      <div className="flex h-7 items-center justify-between gap-3 rounded-b-xl border-t border-white/[0.07] bg-[#0E131B] px-3 text-[11px] text-slate-400 tabular-nums">
        <span className="truncate">{itemCountSummary}</span>
        <span className="hidden truncate text-slate-500 sm:inline">
          {selectedLabel || `${prefs.viewMode === 'list' ? 'List' : 'Grid'} · ${activeStyleLabel} · ${SIZE_LABELS[prefs.size]}`}
        </span>
      </div>

      {/* Contextual Action Sheet / Menu (for Preview, Clean, Icons, and right-click) */}
      {actionTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center sm:p-4"
          onClick={() => setActionTarget(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-xs overflow-hidden rounded-2xl border border-white/[0.12] bg-[#141A24] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-3">
              {actionTarget.kind === 'folder' ? (
                <LayeredFolderIcon className="h-7 w-9 shrink-0" />
              ) : (
                <FileTypeIcon
                  filename={actionTarget.item.original_name}
                  category={actionTarget.item.category}
                  className="h-5 w-5 shrink-0"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-slate-100">
                  {actionTarget.kind === 'folder' ? actionTarget.item.name : actionTarget.item.original_name}
                </p>
                <p className="text-[10.5px] text-slate-400 tabular-nums">
                  {actionTarget.kind === 'folder'
                    ? formatFolderCount(actionTarget.item.item_count)
                    : `${formatBytes(actionTarget.item.size_bytes)} · ${formatRelativeDate(actionTarget.item.updated_at || actionTarget.item.created_at)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActionTarget(null)}
                className="rounded-full p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                aria-label="Close actions"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-1.5 text-xs">
              {actionTarget.kind === 'folder' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      navigateToFolder(actionTarget.item.id);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-100 hover:bg-white/[0.07]"
                  >
                    <FolderOpen className="h-4 w-4 text-[#38BDF8]" /> Open folder
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget({ kind: 'folder', id: actionTarget.item.id, name: actionTarget.item.name });
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Pencil className="h-4 w-4 text-slate-400" /> Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTrashConfirm({ kind: 'folder', id: actionTarget.item.id, name: actionTarget.item.name });
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-4 w-4" /> Move to trash
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      handleOpen(actionTarget.item);
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-100 hover:bg-white/[0.07]"
                  >
                    <FolderOpen className="h-4 w-4 text-[#38BDF8]" /> Open
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void openDetails(actionTarget.item.id);
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Info className="h-4 w-4 text-slate-400" /> Properties
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleToggleFavorite(actionTarget.item);
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Heart
                      className={`h-4 w-4 ${actionTarget.item.is_favorite ? 'fill-rose-400 text-rose-400' : 'text-slate-400'}`}
                    />
                    {actionTarget.item.is_favorite ? 'Remove favorite' : 'Favorite'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void downloadFileSecure(actionTarget.item.id, actionTarget.item.original_name);
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Download className="h-4 w-4 text-slate-400" /> Download
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget({ kind: 'file', id: actionTarget.item.id, name: actionTarget.item.original_name });
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Pencil className="h-4 w-4 text-slate-400" /> Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoveTarget(actionTarget.item);
                      setMoveFolderId(actionTarget.item.folder_id || 'root');
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <FolderInput className="h-4 w-4 text-slate-400" /> Move
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopy(actionTarget.item);
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-slate-200 hover:bg-white/[0.07]"
                  >
                    <Copy className="h-4 w-4 text-slate-400" /> Duplicate
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTrashConfirm({ kind: 'file', id: actionTarget.item.id, name: actionTarget.item.original_name });
                      setActionTarget(null);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-4 w-4" /> Move to trash
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rename Dialog */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="w-full max-w-sm rounded-xl border border-white/10 bg-[#11161F] p-5"
          >
            <h3 className="text-sm font-semibold text-slate-100">Rename {renameTarget.kind}</h3>
            <input
              type="text"
              autoFocus
              value={renameTarget.name}
              onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
              className="mt-3 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-xs text-slate-100 focus:border-[#38BDF8] focus:outline-none"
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
            <h3 className="text-sm font-semibold text-slate-100">Move &ldquo;{moveTarget.original_name}&rdquo;</h3>
            <select
              value={moveFolderId}
              onChange={(e) => setMoveFolderId(e.target.value)}
              className="mt-3 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-xs text-slate-100"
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
