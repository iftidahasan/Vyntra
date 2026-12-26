import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Download,
  FileText,
  Film,
  Filter,
  Folder,
  Heart,
  Image as ImageIcon,
  Music,
  Play,
  Search,
  X,
} from 'lucide-react';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { apiFetch, downloadFileSecure } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import type { AppRoute, FileItem } from '../types/vyntra';
import { useToast } from './Toast';

type FilterGroup = 'all' | 'video' | 'audio' | 'image' | 'document' | 'other';
type ExcludeGroup = Exclude<FilterGroup, 'all'>;
type SortMode = 'relevance' | 'date' | 'name' | 'size';

interface SearchFolderItem {
  id: string;
  name: string;
  parent_id: string | null;
  folderPath: string;
}

interface SearchCounts {
  all: number;
  video: number;
  audio: number;
  image: number;
  document: number;
  other: number;
  favorites: number;
}

interface SearchResponse {
  query: string;
  files: FileItem[];
  folders: SearchFolderItem[];
  counts: SearchCounts;
}

const FILTER_TABS: Array<{ key: FilterGroup; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'video', label: 'Videos' },
  { key: 'audio', label: 'Music' },
  { key: 'image', label: 'Photos' },
  { key: 'document', label: 'Documents' },
  { key: 'other', label: 'Other' },
];

const EXCLUDE_OPTIONS: Array<{ key: ExcludeGroup; label: string }> = [
  { key: 'video', label: 'Videos' },
  { key: 'audio', label: 'Music' },
  { key: 'image', label: 'Photos' },
  { key: 'document', label: 'Documents' },
  { key: 'other', label: 'Other / Archives' },
];

function getCategoryMeta(file: FileItem): { icon: React.ComponentType<{ className?: string }>; label: string; color: string } {
  if (file.category === 'movie' || file.category === 'tv' || file.category === 'video') {
    return {
      icon: Film,
      label: file.category === 'tv' ? 'TV Show' : file.category === 'movie' ? 'Movie' : 'Video',
      color: 'text-sky-400',
    };
  }
  if (file.category === 'audio') {
    return { icon: Music, label: 'Music', color: 'text-violet-400' };
  }
  if (file.category === 'image') {
    return { icon: ImageIcon, label: 'Photo', color: 'text-emerald-400' };
  }
  if (file.category === 'pdf' || file.category === 'document') {
    return { icon: FileText, label: file.category === 'pdf' ? 'PDF' : 'Document', color: 'text-amber-400' };
  }
  return { icon: Archive, label: file.category === 'archive' ? 'Archive' : file.category === 'software' ? 'Software' : 'File', color: 'text-slate-400' };
}

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onOpenPhotos: (items: FileItem[], index: number) => void;
  onNavigate: (route: AppRoute) => void;
}

export function GlobalSearchModal({
  open,
  onClose,
  onPlayVideo,
  onOpenPhotos,
  onNavigate,
}: GlobalSearchModalProps) {
  const { playTrack } = useAudioPlayer();
  const { notify } = useToast();

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<FilterGroup>('all');
  const [excluded, setExcluded] = useState<ExcludeGroup[]>([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sort, setSort] = useState<SortMode>('relevance');
  const [showExcludeBar, setShowExcludeBar] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState<FileItem[]>([]);
  const [folders, setFolders] = useState<SearchFolderItem[]>([]);
  const [counts, setCounts] = useState<SearchCounts>({
    all: 0,
    video: 0,
    audio: 0,
    image: 0,
    document: 0,
    other: 0,
    favorites: 0,
  });
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20);
      setActiveIndex(0);
    }
  }, [open]);

  // Combined selectable list for arrow-key navigation
  const selectable = useMemo(() => {
    const items: Array<{ kind: 'folder'; data: SearchFolderItem } | { kind: 'file'; data: FileItem }> = [];
    for (const fo of folders) items.push({ kind: 'folder', data: fo });
    for (const fi of files) items.push({ kind: 'file', data: fi });
    return items;
  }, [files, folders]);

  const runSearch = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (category !== 'all') params.set('category', category);
      if (excluded.length > 0) params.set('exclude', excluded.join(','));
      if (favoritesOnly) params.set('favorites', 'true');
      params.set('sort', sort);
      params.set('limit', '60');

      const res = await apiFetch<SearchResponse>(`/api/files/search?${params.toString()}`);
      if (reqId !== requestIdRef.current) return;
      setFiles(res.files || []);
      setFolders(res.folders || []);
      setCounts(res.counts);
      setActiveIndex(0);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [category, excluded, favoritesOnly, query, sort]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void runSearch();
    }, 150);
    return () => clearTimeout(timer);
  }, [open, runSearch]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector(`[data-search-index="${activeIndex}"]`);
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  const toggleExclude = (key: ExcludeGroup) => {
    setExcluded((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
    if (category === key) {
      setCategory('all');
    }
  };

  const resetFilters = () => {
    setCategory('all');
    setExcluded([]);
    setFavoritesOnly(false);
    setSort('relevance');
  };

  const hasActiveFilters = category !== 'all' || excluded.length > 0 || favoritesOnly || sort !== 'relevance';

  const openFileItem = useCallback(
    (file: FileItem) => {
      if (file.category === 'movie' || file.category === 'tv' || file.category === 'video') {
        const videoList = files.filter((f) => f.category === 'movie' || f.category === 'tv' || f.category === 'video');
        onClose();
        onPlayVideo(file, videoList);
        return;
      }
      if (file.category === 'audio') {
        const audioList = files.filter((f) => f.category === 'audio');
        playTrack(file, audioList.length > 0 ? audioList : [file]);
        onClose();
        return;
      }
      if (file.category === 'image') {
        const photoList = files.filter((f) => f.category === 'image');
        const idx = Math.max(0, photoList.findIndex((f) => f.id === file.id));
        onClose();
        onOpenPhotos(photoList.length > 0 ? photoList : [file], idx);
        return;
      }
      // Documents, PDFs, archives, software, other -> secure download
      void downloadFileSecure(file.id, file.original_name)
        .then(() => notify(`Downloading "${file.original_name}".`, 'info'))
        .catch((err) => notify(err instanceof Error ? err.message : 'Download failed.', 'error'));
      onClose();
    },
    [files, notify, onClose, onOpenPhotos, onPlayVideo, playTrack]
  );

  const activateEntry = useCallback(
    (index: number) => {
      const entry = selectable[index];
      if (!entry) return;
      if (entry.kind === 'folder') {
        onClose();
        onNavigate('files');
      } else {
        openFileItem(entry.data);
      }
    },
    [onClose, onNavigate, openFileItem, selectable]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (selectable.length === 0 ? 0 : (prev + 1) % selectable.length));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (selectable.length === 0 ? 0 : (prev - 1 + selectable.length) % selectable.length));
        return;
      }
      if (e.key === 'Enter' && document.activeElement === inputRef.current && selectable.length > 0) {
        e.preventDefault();
        activateEntry(activeIndex);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activateEntry, activeIndex, onClose, open, selectable.length]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 px-4 pt-12 pb-8 backdrop-blur-sm sm:pt-20"
      role="dialog"
      aria-modal="true"
      aria-label="Global search"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#11161F] shadow-2xl">
        {/* Search Input Header */}
        <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3.5">
          <Search className="h-5 w-5 shrink-0 text-[#38BDF8]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search movies, songs, photos, documents, folders..."
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder-slate-500 focus:outline-none sm:text-[15px]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/[0.05] hover:text-slate-200"
              aria-label="Clear search query"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-white/10 bg-[#0A0D12] px-2 py-0.5 font-mono text-[10px] text-slate-400 hover:text-slate-200"
          >
            Esc
          </button>
        </div>

        {/* Filter Controls */}
        <div className="space-y-2.5 border-b border-white/[0.07] bg-[#0E131B] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by type">
              {FILTER_TABS.map((tab) => {
                const active = category === tab.key;
                const isExcluded = tab.key !== 'all' && excluded.includes(tab.key);
                const count = counts[tab.key];
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setCategory(tab.key);
                      if (tab.key !== 'all') {
                        setExcluded((prev) => prev.filter((k) => k !== tab.key));
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[#38BDF8]/60 bg-[#0284C7]/20 text-white'
                        : isExcluded
                        ? 'border-white/[0.04] bg-transparent text-slate-600 line-through'
                        : 'border-white/[0.07] bg-[#11161F] text-slate-300 hover:border-white/15 hover:text-white'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFavoritesOnly((f) => !f)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  favoritesOnly
                    ? 'border-rose-400/50 bg-rose-500/15 text-rose-200'
                    : 'border-white/[0.07] bg-[#11161F] text-slate-400 hover:border-white/15 hover:text-slate-200'
                }`}
                title="Favorites only"
              >
                <Heart className={`h-3 w-3 ${favoritesOnly ? 'fill-rose-400 text-rose-400' : ''}`} />
                <span className="hidden sm:inline">Favorites</span>
              </button>

              <button
                type="button"
                onClick={() => setShowExcludeBar((s) => !s)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  showExcludeBar || excluded.length > 0
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-white/[0.07] bg-[#11161F] text-slate-400 hover:border-white/15 hover:text-slate-200'
                }`}
                title="Exclude file types"
              >
                <Filter className="h-3 w-3" />
                <span>Exclude{excluded.length > 0 ? ` (${excluded.length})` : ''}</span>
              </button>

              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortMode)}
                aria-label="Sort results"
                className="rounded-lg border border-white/[0.07] bg-[#11161F] px-2 py-1 text-xs text-slate-300 focus:border-[#38BDF8] focus:outline-none"
              >
                <option value="relevance">Relevance</option>
                <option value="date">Newest</option>
                <option value="name">Name</option>
                <option value="size">Largest</option>
              </select>
            </div>
          </div>

          {/* Exclude / Filter-out options */}
          {(showExcludeBar || excluded.length > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] text-slate-500">Filter out:</span>
                {EXCLUDE_OPTIONS.map((opt) => {
                  const isExcluded = excluded.includes(opt.key);
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => toggleExclude(opt.key)}
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        isExcluded
                          ? 'border-red-500/40 bg-red-500/15 text-red-200'
                          : 'border-white/[0.07] bg-[#11161F] text-slate-400 hover:border-white/15 hover:text-slate-200'
                      }`}
                    >
                      {isExcluded ? `− ${opt.label}` : opt.label}
                    </button>
                  );
                })}
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-[11px] font-medium text-[#38BDF8] hover:text-sky-300"
                >
                  Reset filters
                </button>
              )}
            </div>
          )}
        </div>

        {/* Results */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          {error ? (
            <div className="p-6 text-center text-xs text-red-300">{error}</div>
          ) : loading && selectable.length === 0 ? (
            <div className="space-y-1.5 p-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton h-12 rounded-lg" />
              ))}
            </div>
          ) : selectable.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm text-slate-300">
                {query ? `No matches for "${query}"` : 'No files found'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {hasActiveFilters
                  ? 'Try adjusting or clearing your active filters.'
                  : 'Upload movies, songs, photos, or documents to search them here.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-3 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-[#38BDF8] hover:border-white/20"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {folders.length > 0 && (
                <p className="px-3 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                  Folders
                </p>
              )}
              {folders.map((fo, i) => {
                const isSelected = activeIndex === i;
                return (
                  <button
                    key={`folder:${fo.id}`}
                    data-search-index={i}
                    type="button"
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => activateEntry(i)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                      isSelected ? 'bg-white/[0.08] text-white' : 'text-slate-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{fo.name}</p>
                      <p className="truncate text-[11px] text-slate-500">{fo.folderPath}</p>
                    </div>
                    <span className="shrink-0 text-[11px] text-slate-500">Open folder</span>
                  </button>
                );
              })}

              {files.length > 0 && folders.length > 0 && (
                <p className="px-3 pt-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                  Files
                </p>
              )}
              {files.map((file, fileIdx) => {
                const idx = folders.length + fileIdx;
                const isSelected = activeIndex === idx;
                const meta = getCategoryMeta(file);
                const Icon = meta.icon;
                const isPlayable = file.category === 'movie' || file.category === 'tv' || file.category === 'video' || file.category === 'audio';
                const displayTitle = file.title || file.original_name;
                const subParts = [
                  file.artist && file.album ? `${file.artist} · ${file.album}` : file.artist || '',
                  meta.label,
                  file.folderPath || 'My Files',
                  formatBytes(file.size_bytes),
                  file.duration_seconds ? formatDuration(file.duration_seconds) : '',
                ].filter(Boolean);

                return (
                  <button
                    key={`file:${file.id}`}
                    data-search-index={idx}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateEntry(idx)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                      isSelected ? 'bg-white/[0.08] text-white' : 'text-slate-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${meta.color}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium">{displayTitle}</p>
                        {Boolean(file.is_favorite) && (
                          <Heart className="h-3 w-3 shrink-0 fill-rose-400 text-rose-400" aria-label="Favorite" />
                        )}
                      </div>
                      <p className="truncate text-[11px] text-slate-500 tabular-nums">{subParts.join(' · ')}</p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                        isSelected ? 'bg-[#0284C7]/25 text-[#38BDF8]' : 'text-slate-500'
                      }`}
                    >
                      {isPlayable ? (
                        <>
                          <Play className="h-3 w-3" />
                          <span>Play</span>
                        </>
                      ) : file.category === 'image' ? (
                        <span>View</span>
                      ) : (
                        <>
                          <Download className="h-3 w-3" />
                          <span>Download</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer keyboard hints */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] bg-[#0E131B] px-4 py-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-white/10 bg-[#0A0D12] px-1.5 py-0.5 font-mono text-[10px]">↑↓</kbd> Navigate
            </span>
            <span>
              <kbd className="rounded border border-white/10 bg-[#0A0D12] px-1.5 py-0.5 font-mono text-[10px]">Enter</kbd> Open
            </span>
            <span>
              <kbd className="rounded border border-white/10 bg-[#0A0D12] px-1.5 py-0.5 font-mono text-[10px]">Esc</kbd> Close
            </span>
          </div>
          <span className="tabular-nums">
            {selectable.length} {selectable.length === 1 ? 'result' : 'results'}
          </span>
        </div>
      </div>
    </div>
  );
}
