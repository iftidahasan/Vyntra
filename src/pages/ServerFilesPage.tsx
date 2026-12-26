import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronRight,
  Download,
  File as FileIcon,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Lock,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Server,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { ProgressBar } from '../components/MiniChart';
import { useToast } from '../components/Toast';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { apiFetch, downloadFileSecure, getAuthToken } from '../lib/api';
import { categoryLabel, formatBytes, formatDateTime } from '../lib/format';
import type {
  FileItem,
  FolderItem,
  QuotaSummary,
  ServerBrowseResponse,
  ServerFilesOverview,
  SharedFolderSummary,
} from '../types/vyntra';

type ActiveTarget =
  | { kind: 'user'; ownerId: string; label: string }
  | { kind: 'server'; label: string }
  | { kind: 'shared'; sharedFolderId: string; label: string };

interface UserFilesResponse {
  folderId: string | null;
  breadcrumbs: Array<{ id: string | null; name: string }>;
  folders: FolderItem[];
  files: FileItem[];
  allFolders: Array<{ id: string; parent_id: string | null; name: string }>;
  quota: QuotaSummary;
}

interface PermDetailResponse {
  folder: { id: string; name: string; relative_path: string; description: string };
  permissions: Array<{
    id: string;
    user_id: string;
    permission: 'read' | 'read_write';
    updated_at: string;
    username: string;
    display_name: string;
    role: string;
    is_active: number;
  }>;
  users: Array<{
    id: string;
    username: string;
    display_name: string;
    role: string;
    is_active: number;
  }>;
}

export function ServerFilesPage({
  onPlayVideo,
  onOpenPhotos,
}: {
  onPlayVideo: (item: FileItem, list?: FileItem[]) => void;
  onOpenPhotos: (items: FileItem[], index: number) => void;
}) {
  const { user, setQuota } = useAuth();
  const { notify } = useToast();
  const { playTrack } = useAudioPlayer();
  const { uploadFiles, revision } = useUploads();

  const [overview, setOverview] = useState<ServerFilesOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [active, setActive] = useState<ActiveTarget>({
    kind: 'user',
    ownerId: user?.id || '',
    label: 'My Files',
  });

  // Filesystem state (server / shared)
  const [fsPath, setFsPath] = useState('');
  const [fsData, setFsData] = useState<ServerBrowseResponse | null>(null);

  // User DB-backed space state (My Files / Admin inspecting a user)
  const [userFolderId, setUserFolderId] = useState<string | null>(null);
  const [userData, setUserData] = useState<UserFilesResponse | null>(null);

  const [loadingList, setLoadingList] = useState(false);
  const [search, setSearch] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showPolicy, setShowPolicy] = useState(false);
  const [showQuotas, setShowQuotas] = useState(false);

  // Dialog states
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{
    mode: 'fs' | 'db-file' | 'db-folder';
    idOrPath: string;
    name: string;
  } | null>(null);
  const [moveTarget, setMoveTarget] = useState<{
    mode: 'fs' | 'db-file' | 'db-folder';
    idOrPath: string;
    name: string;
    dest: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    mode: 'fs' | 'db-file' | 'db-folder';
    idOrPath: string;
    name: string;
    isFolder: boolean;
  } | null>(null);

  // Admin shared folder registration & permissions
  const [createShareOpen, setCreateShareOpen] = useState(false);
  const [shareForm, setShareForm] = useState({ name: '', relativePath: '', description: '' });
  const [permModalId, setPermModalId] = useState<string | null>(null);
  const [permDetail, setPermDetail] = useState<PermDetailResponse | null>(null);
  const [permUserId, setPermUserId] = useState('');
  const [permLevel, setPermLevel] = useState<'read' | 'read_write'>('read');
  const [unshareTarget, setUnshareTarget] = useState<SharedFolderSummary | null>(null);

  const isAdmin = Boolean(overview?.isAdmin || user?.role === 'admin');
  const isOwnUserSpace = active.kind === 'user' && active.ownerId === user?.id;
  const canWrite =
    active.kind === 'server'
      ? isAdmin
      : active.kind === 'shared'
        ? fsData?.permission === 'read_write'
        : isOwnUserSpace || isAdmin;

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const res = await apiFetch<ServerFilesOverview>('/api/server-files/overview');
      setOverview(res);
      if (res.myQuota) setQuota(res.myQuota);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load server storage overview.', 'error');
    } finally {
      setOverviewLoading(false);
    }
  }, [notify, setQuota]);

  const loadListing = useCallback(async () => {
    if (!active) return;
    setLoadingList(true);
    try {
      if (active.kind === 'user') {
        const qs = new URLSearchParams({ sort: 'name', dir: 'asc' });
        if (active.ownerId) qs.set('ownerId', active.ownerId);
        if (userFolderId) qs.set('folderId', userFolderId);
        if (search.trim()) qs.set('q', search.trim());
        const res = await apiFetch<UserFilesResponse>(`/api/files?${qs.toString()}`);
        setUserData(res);
        setFsData(null);
      } else {
        const qs = new URLSearchParams({ scope: active.kind });
        if (active.kind === 'shared') qs.set('sharedFolderId', active.sharedFolderId);
        if (fsPath) qs.set('path', fsPath);
        if (search.trim()) qs.set('q', search.trim());
        const res = await apiFetch<ServerBrowseResponse>(`/api/server-files/browse?${qs.toString()}`);
        setFsData(res);
        setUserData(null);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load folder contents.', 'error');
    } finally {
      setLoadingList(false);
    }
  }, [active, fsPath, userFolderId, search, notify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, revision]);

  useEffect(() => {
    const t = setTimeout(() => void loadListing(), 120);
    return () => clearTimeout(t);
  }, [loadListing, revision]);

  const switchTarget = (next: ActiveTarget) => {
    setActive(next);
    setFsPath('');
    setUserFolderId(null);
    setSearch('');
    setNewFolderOpen(false);
    setNewFolderName('');
  };

  const refreshAll = async () => {
    await Promise.all([loadOverview(), loadListing()]);
  };

  const handleUploadList = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    if (active.kind === 'user') {
      if (!isOwnUserSpace) {
        notify('Upload directly into a user account by signing in as that user, or use Server Storage.', 'info');
        return;
      }
      await uploadFiles(files, userFolderId);
      return;
    }

    if (!canWrite) {
      notify('This shared folder is read-only.', 'error');
      return;
    }

    setUploading(true);
    let successCount = 0;
    try {
      const token = getAuthToken();
      for (const file of list) {
        const qs = new URLSearchParams({
          scope: active.kind,
          filename: file.name,
        });
        if (active.kind === 'shared') qs.set('sharedFolderId', active.sharedFolderId);
        if (fsPath) qs.set('path', fsPath);

        const headers = new Headers();
        if (token) headers.set('Authorization', `Bearer ${token}`);
        headers.set('Content-Type', 'application/octet-stream');

        const res = await fetch(`/api/server-files/upload?${qs.toString()}`, {
          method: 'POST',
          headers,
          body: file,
        });
        if (!res.ok) {
          let errMsg = `Failed to upload ${file.name}`;
          try {
            const payload = (await res.json()) as { error?: string };
            if (payload.error) errMsg = payload.error;
          } catch {
            // ignore
          }
          notify(errMsg, 'error');
        } else {
          successCount++;
        }
      }
      if (successCount > 0) {
        notify(`Uploaded ${successCount} file${successCount === 1 ? '' : 's'}.`, 'success');
        await refreshAll();
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFsDownload = async (relPath: string, name: string) => {
    if (active.kind === 'user') return;
    try {
      const ticketRes = await apiFetch<{ ticket: string; filename: string; path: string }>(
        '/api/server-files/download-ticket',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: active.kind,
            sharedFolderId: active.kind === 'shared' ? active.sharedFolderId : undefined,
            path: relPath,
          }),
        }
      );
      const qs = new URLSearchParams({
        scope: active.kind,
        path: ticketRes.path,
        ticket: ticketRes.ticket,
      });
      if (active.kind === 'shared') qs.set('sharedFolderId', active.sharedFolderId);
      const a = document.createElement('a');
      a.href = `/api/server-files/download?${qs.toString()}`;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Download failed.', 'error');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    try {
      if (active.kind === 'user') {
        await apiFetch('/api/files/folders', {
          method: 'POST',
          body: JSON.stringify({ name, parentId: userFolderId }),
        });
      } else {
        await apiFetch('/api/server-files/folder', {
          method: 'POST',
          body: JSON.stringify({
            scope: active.kind,
            sharedFolderId: active.kind === 'shared' ? active.sharedFolderId : undefined,
            parentPath: fsPath,
            name,
          }),
        });
      }
      setNewFolderName('');
      setNewFolderOpen(false);
      notify('Folder created.', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create folder.', 'error');
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameTarget.name.trim()) return;
    try {
      if (renameTarget.mode === 'fs' && active.kind !== 'user') {
        await apiFetch('/api/server-files/rename', {
          method: 'PATCH',
          body: JSON.stringify({
            scope: active.kind,
            sharedFolderId: active.kind === 'shared' ? active.sharedFolderId : undefined,
            path: renameTarget.idOrPath,
            newName: renameTarget.name.trim(),
          }),
        });
      } else if (renameTarget.mode === 'db-folder') {
        await apiFetch(`/api/files/folders/${encodeURIComponent(renameTarget.idOrPath)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: renameTarget.name.trim() }),
        });
      } else {
        await apiFetch(`/api/files/${encodeURIComponent(renameTarget.idOrPath)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: renameTarget.name.trim() }),
        });
      }
      setRenameTarget(null);
      notify('Renamed successfully.', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed.', 'error');
    }
  };

  const handleMove = async () => {
    if (!moveTarget) return;
    try {
      if (moveTarget.mode === 'fs' && active.kind !== 'user') {
        await apiFetch('/api/server-files/move', {
          method: 'POST',
          body: JSON.stringify({
            scope: active.kind,
            sharedFolderId: active.kind === 'shared' ? active.sharedFolderId : undefined,
            path: moveTarget.idOrPath,
            destinationDir: moveTarget.dest,
          }),
        });
      } else if (moveTarget.mode === 'db-folder') {
        await apiFetch(`/api/files/folders/${encodeURIComponent(moveTarget.idOrPath)}`, {
          method: 'PATCH',
          body: JSON.stringify({ parentId: moveTarget.dest === 'root' ? null : moveTarget.dest }),
        });
      } else {
        await apiFetch(`/api/files/${encodeURIComponent(moveTarget.idOrPath)}`, {
          method: 'PATCH',
          body: JSON.stringify({ folderId: moveTarget.dest === 'root' ? null : moveTarget.dest }),
        });
      }
      setMoveTarget(null);
      notify('Moved successfully.', 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Move failed.', 'error');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.mode === 'fs' && active.kind !== 'user') {
        const qs = new URLSearchParams({
          scope: active.kind,
          path: deleteTarget.idOrPath,
        });
        if (active.kind === 'shared') qs.set('sharedFolderId', active.sharedFolderId);
        await apiFetch(`/api/server-files/item?${qs.toString()}`, { method: 'DELETE' });
      } else if (deleteTarget.mode === 'db-folder') {
        await apiFetch(`/api/files/folders/${encodeURIComponent(deleteTarget.idOrPath)}`, { method: 'DELETE' });
      } else {
        await apiFetch(`/api/files/${encodeURIComponent(deleteTarget.idOrPath)}`, { method: 'DELETE' });
      }
      notify(
        deleteTarget.mode === 'fs' ? `Deleted "${deleteTarget.name}".` : `Moved "${deleteTarget.name}" to Trash.`,
        'info'
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  const openPermissionsModal = async (sharedFolderId: string) => {
    setPermModalId(sharedFolderId);
    setPermDetail(null);
    try {
      const res = await apiFetch<PermDetailResponse>(
        `/api/server-files/shared-folders/${encodeURIComponent(sharedFolderId)}/permissions`
      );
      setPermDetail(res);
      setPermUserId(res.users[0]?.id || '');
      setPermLevel('read');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load folder permissions.', 'error');
      setPermModalId(null);
    }
  };

  const handleCreateSharedFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareForm.name.trim()) return;
    try {
      const res = await apiFetch<{ sharedFolder: SharedFolderSummary }>('/api/server-files/shared-folders', {
        method: 'POST',
        body: JSON.stringify({
          name: shareForm.name.trim(),
          relativePath: shareForm.relativePath.trim() || undefined,
          description: shareForm.description.trim(),
        }),
      });
      setCreateShareOpen(false);
      setShareForm({ name: '', relativePath: '', description: '' });
      notify(`Shared folder "${res.sharedFolder.name}" created.`, 'success');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create shared folder.', 'error');
    }
  };

  const handleGrantPermission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permModalId || !permUserId) return;
    try {
      await apiFetch(`/api/server-files/shared-folders/${encodeURIComponent(permModalId)}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ userId: permUserId, permission: permLevel }),
      });
      notify('Access permission saved.', 'success');
      await openPermissionsModal(permModalId);
      await loadOverview();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update permission.', 'error');
    }
  };

  const handleRevokePermission = async (userId: string) => {
    if (!permModalId) return;
    try {
      await apiFetch(
        `/api/server-files/shared-folders/${encodeURIComponent(permModalId)}/permissions/${encodeURIComponent(userId)}`,
        { method: 'DELETE' }
      );
      notify('Access revoked.', 'info');
      await openPermissionsModal(permModalId);
      await loadOverview();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not revoke access.', 'error');
    }
  };

  const handleUnshareFolder = async () => {
    if (!unshareTarget) return;
    try {
      await apiFetch(`/api/server-files/shared-folders/${encodeURIComponent(unshareTarget.id)}`, {
        method: 'DELETE',
      });
      if (active.kind === 'shared' && active.sharedFolderId === unshareTarget.id) {
        switchTarget({ kind: 'server', label: 'Server Storage' });
      }
      notify(`Stopped sharing "${unshareTarget.name}". Files remain on disk.`, 'info');
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not remove shared folder.', 'error');
    }
  };

  const handleOpenUserMedia = (item: FileItem) => {
    if (!userData) return;
    if (['movie', 'tv', 'video'].includes(item.category)) {
      onPlayVideo(item, userData.files.filter((x) => ['movie', 'tv', 'video'].includes(x.category)));
    } else if (item.category === 'audio') {
      playTrack(item, userData.files.filter((x) => x.category === 'audio'));
    } else if (item.category === 'image') {
      const imgs = userData.files.filter((x) => x.category === 'image');
      onOpenPhotos(imgs, Math.max(0, imgs.findIndex((x) => x.id === item.id)));
    } else {
      void downloadFileSecure(item.id, item.original_name);
    }
  };

  const activeQuota = active.kind === 'user' ? userData?.quota || overview?.myQuota : null;
  const activeSharedMeta =
    active.kind === 'shared' ? overview?.sharedFolders.find((sf) => sf.id === active.sharedFolderId) : null;

  return (
    <div className="space-y-5">
      {/* Top Storage Summary Banner */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-white/[0.08] bg-[#11161F] p-4 lg:col-span-2">
          {active.kind === 'server' && overview?.storage ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4 text-[#38BDF8]" />
                  <h2 className="text-sm font-semibold text-slate-100">{overview.storage.rootLabel}</h2>
                </div>
                <span className="font-mono text-xs text-slate-300 tabular-nums">
                  {formatBytes(overview.storage.disk.usedBytes)} / {formatBytes(overview.storage.disk.totalBytes)}
                </span>
              </div>
              <div className="mt-2.5">
                <ProgressBar
                  pct={overview.storage.disk.usedPct}
                  tone={
                    overview.storage.disk.usedPct >= 90
                      ? 'danger'
                      : overview.storage.disk.usedPct >= 80
                        ? 'warning'
                        : 'accent'
                  }
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                <span className="truncate font-mono">{overview.storage.rootPath}</span>
                <span className="tabular-nums">
                  Shared data: {formatBytes(overview.storage.sharedTotalBytes)} · Free:{' '}
                  {formatBytes(overview.storage.disk.availableBytes)}
                </span>
              </div>
            </>
          ) : active.kind === 'shared' && activeSharedMeta ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Share2 className="h-4 w-4 text-[#38BDF8]" />
                  <h2 className="text-sm font-semibold text-slate-100">{activeSharedMeta.name}</h2>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      activeSharedMeta.permission === 'read_write'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-slate-700/60 text-slate-300'
                    }`}
                  >
                    {activeSharedMeta.permission === 'read_write' ? 'Read & write' : 'Read-only'}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {activeSharedMeta.description || 'Permitted shared server folder'} · Folder size:{' '}
                  <span className="font-mono text-slate-200 tabular-nums">
                    {formatBytes(activeSharedMeta.sizeBytes)}
                  </span>
                </p>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => void openPermissionsModal(activeSharedMeta.id)}
                  className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5"
                >
                  <Users className="h-3.5 w-3.5 text-[#38BDF8]" />
                  Manage access
                </button>
              )}
            </div>
          ) : activeQuota ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UserIcon className="h-4 w-4 text-[#38BDF8]" />
                  <h2 className="text-sm font-semibold text-slate-100">
                    {active.kind === 'user' ? active.label : 'Storage Quota'}
                  </h2>
                </div>
                <span className="font-mono text-xs text-slate-300 tabular-nums">
                  {formatBytes(activeQuota.countedUsedBytes)} / {formatBytes(activeQuota.quotaBytes)}
                </span>
              </div>
              <div className="mt-2.5">
                <ProgressBar
                  pct={activeQuota.usedPct}
                  tone={activeQuota.isExceeded ? 'danger' : activeQuota.isWarning ? 'warning' : 'accent'}
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-4 text-[11px] text-slate-400 tabular-nums">
                <span>Active: {formatBytes(activeQuota.usedActiveBytes)}</span>
                <span>Trash: {formatBytes(activeQuota.usedTrashBytes)}</span>
                <span>Remaining: {formatBytes(activeQuota.remainingBytes)}</span>
              </div>
            </>
          ) : (
            <div className="h-12 animate-pulse rounded-lg bg-white/[0.04]" />
          )}
        </div>

        {/* Protection & Quota summary card */}
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11161F] p-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div>
              <p className="text-xs font-semibold text-slate-100">Protected Sandbox</p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                System files, app data, credentials, and symlinks are blocked on the server.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => setShowQuotas((v) => !v)}
                  className="rounded-lg border border-white/10 bg-[#0A0D12] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/5"
                >
                  {showQuotas ? 'Hide quotas' : 'User quotas'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowPolicy((v) => !v)}
                  className="rounded-lg border border-white/10 bg-[#0A0D12] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/5"
                >
                  {showPolicy ? 'Hide policy' : 'View rules'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Admin Protected Policy Collapsible */}
      {isAdmin && showPolicy && overview?.protectedPolicy && (
        <section className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] p-4 text-xs text-slate-200">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-emerald-300">Server-side protection rules</h3>
            <button type="button" onClick={() => setShowPolicy(false)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-300">
            {overview.protectedPolicy.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Admin User Quotas Collapsible */}
      {isAdmin && showQuotas && overview?.users && (
        <section className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#11161F]">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
            <h3 className="text-xs font-semibold text-slate-100">User storage quotas</h3>
            <button type="button" onClick={() => setShowQuotas(false)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.06] text-slate-400">
                <th className="px-4 py-2.5 font-medium">User</th>
                <th className="px-4 py-2.5 text-right font-medium">Active</th>
                <th className="px-4 py-2.5 text-right font-medium">Trash</th>
                <th className="px-4 py-2.5 text-right font-medium">Quota</th>
                <th className="w-40 px-4 py-2.5 font-medium">Usage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {overview.users.map((u) => (
                <tr key={u.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => switchTarget({ kind: 'user', ownerId: u.id, label: `${u.display_name}'s Files` })}
                      className="text-left hover:text-[#38BDF8]"
                    >
                      <span className="font-medium text-slate-100">{u.display_name}</span>
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        {u.username} · {u.role}
                      </span>
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-200 tabular-nums">
                    {formatBytes(u.quota.usedActiveBytes)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-400 tabular-nums">
                    {formatBytes(u.quota.usedTrashBytes)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-200 tabular-nums">
                    {formatBytes(u.quota.quotaBytes)}
                  </td>
                  <td className="px-4 py-2.5">
                    <ProgressBar
                      pct={u.quota.usedPct}
                      tone={u.quota.isExceeded ? 'danger' : u.quota.isWarning ? 'warning' : 'accent'}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Main Layout: Scope Selector + Explorer */}
      <div className="grid gap-5 lg:grid-cols-[248px_minmax(0,1fr)]">
        {/* Left Navigation Panel */}
        <aside className="space-y-4 rounded-xl border border-white/[0.08] bg-[#11161F] p-3.5 h-fit">
          <div>
            <p className="mb-1.5 px-2 text-[11px] font-medium text-slate-500">Personal</p>
            <button
              type="button"
              onClick={() => switchTarget({ kind: 'user', ownerId: user?.id || '', label: 'My Files' })}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                active.kind === 'user' && active.ownerId === user?.id
                  ? 'bg-white/[0.08] text-white'
                  : 'text-slate-300 hover:bg-white/[0.04]'
              }`}
            >
              <FolderOpen className="h-4 w-4 shrink-0 text-[#38BDF8]" />
              <span className="truncate">My Files</span>
            </button>
          </div>

          {isAdmin && (
            <div>
              <p className="mb-1.5 px-2 text-[11px] font-medium text-slate-500">Administration</p>
              <button
                type="button"
                onClick={() => switchTarget({ kind: 'server', label: 'Server Storage' })}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                  active.kind === 'server'
                    ? 'bg-white/[0.08] text-white'
                    : 'text-slate-300 hover:bg-white/[0.04]'
                }`}
              >
                <Server className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                <span className="truncate">Server Storage</span>
              </button>
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <p className="text-[11px] font-medium text-slate-500">Shared Folders</p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setShareForm({ name: '', relativePath: '', description: '' });
                    setCreateShareOpen(true);
                  }}
                  className="text-[11px] font-medium text-[#38BDF8] hover:text-[#7DD3FC]"
                >
                  + New
                </button>
              )}
            </div>
            {overviewLoading && !overview ? (
              <div className="h-10 animate-pulse rounded-lg bg-white/[0.04]" />
            ) : !overview || overview.sharedFolders.length === 0 ? (
              <p className="px-2 py-1.5 text-[11px] text-slate-500">
                {isAdmin ? 'No shared folders yet.' : 'No folders shared with you.'}
              </p>
            ) : (
              <div className="space-y-0.5">
                {overview.sharedFolders.map((sf) => {
                  const isSelected = active.kind === 'shared' && active.sharedFolderId === sf.id;
                  return (
                    <div key={sf.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => switchTarget({ kind: 'shared', sharedFolderId: sf.id, label: sf.name })}
                        className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                          isSelected
                            ? 'bg-white/[0.08] text-white'
                            : 'text-slate-300 hover:bg-white/[0.04]'
                        }`}
                      >
                        <Share2 className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-[#38BDF8]' : 'text-slate-500'}`} />
                        <span className="truncate flex-1">{sf.name}</span>
                        {sf.permission === 'read' && !isAdmin && (
                          <Lock className="h-3 w-3 shrink-0 text-slate-500" aria-label="Read-only" />
                        )}
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => void openPermissionsModal(sf.id)}
                          className="rounded p-1.5 text-slate-500 hover:bg-white/5 hover:text-[#38BDF8]"
                          title="Manage permissions"
                        >
                          <Users className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {isAdmin && overview?.users && overview.users.length > 0 && (
            <div>
              <p className="mb-1.5 px-2 text-[11px] font-medium text-slate-500">User Spaces</p>
              <div className="space-y-0.5">
                {overview.users
                  .filter((u) => u.id !== user?.id)
                  .map((u) => {
                    const isSelected = active.kind === 'user' && active.ownerId === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() =>
                          switchTarget({ kind: 'user', ownerId: u.id, label: `${u.display_name}'s Files` })
                        }
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-white/[0.08] text-white'
                            : 'text-slate-300 hover:bg-white/[0.04]'
                        }`}
                      >
                        <span className="truncate font-medium">{u.display_name}</span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500 tabular-nums">
                          {formatBytes(u.quota.countedUsedBytes)}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}
        </aside>

        {/* Right File Explorer */}
        <section
          className={`min-w-0 space-y-4 rounded-xl border bg-[#11161F] p-4 transition-colors ${
            dragOver ? 'border-[#38BDF8] bg-[#38BDF8]/[0.04]' : 'border-white/[0.08]'
          }`}
          onDragOver={(e) => {
            if (!canWrite) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (canWrite && e.dataTransfer.files?.length) {
              void handleUploadList(e.dataTransfer.files);
            }
          }}
        >
          {/* Breadcrumbs + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
              {active.kind === 'user'
                ? (userData?.breadcrumbs || [{ id: null, name: active.label }]).map((crumb, idx, arr) => (
                    <React.Fragment key={crumb.id || 'root'}>
                      {idx > 0 && <ChevronRight className="h-4 w-4 shrink-0 text-slate-600" />}
                      <button
                        type="button"
                        onClick={() => {
                          setUserFolderId(crumb.id);
                          setSearch('');
                        }}
                        className={`rounded px-1.5 py-0.5 transition-colors ${
                          idx === arr.length - 1
                            ? 'font-semibold text-slate-100'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {idx === 0 ? active.label : crumb.name}
                      </button>
                    </React.Fragment>
                  ))
                : (fsData?.breadcrumbs || [{ name: active.label, path: '' }]).map((crumb, idx, arr) => (
                    <React.Fragment key={crumb.path || 'root'}>
                      {idx > 0 && <ChevronRight className="h-4 w-4 shrink-0 text-slate-600" />}
                      <button
                        type="button"
                        onClick={() => {
                          setFsPath(crumb.path);
                          setSearch('');
                        }}
                        className={`rounded px-1.5 py-0.5 transition-colors ${
                          idx === arr.length - 1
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
                onClick={() => void refreshAll()}
                className="rounded-lg border border-white/10 bg-[#0A0D12] p-1.5 text-slate-300 hover:bg-white/5"
                title="Refresh"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              {canWrite && (active.kind !== 'user' || isOwnUserSpace) && (
                <>
                  <button
                    type="button"
                    onClick={() => setNewFolderOpen((v) => !v)}
                    className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    New folder
                  </button>
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]">
                    <Upload className="h-3.5 w-3.5" />
                    {uploading ? 'Uploading...' : 'Upload'}
                    <input
                      type="file"
                      multiple
                      disabled={uploading}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void handleUploadList(e.target.files);
                          e.target.value = '';
                        }
                      }}
                    />
                  </label>
                </>
              )}
              {!canWrite && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0A0D12] px-2.5 py-1.5 text-[11px] text-slate-400">
                  <Lock className="h-3 w-3" />
                  Read-only
                </span>
              )}
            </div>
          </div>

          {/* Filter Input */}
          <div className="relative max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter items in this folder..."
              className="w-full rounded-lg border border-white/10 bg-[#0A0D12] py-1.5 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>

          {/* Inline New Folder */}
          {newFolderOpen && (
            <form
              onSubmit={(e) => void handleCreateFolder(e)}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-[#0A0D12] p-2.5"
            >
              <input
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Folder name"
                className="flex-1 rounded-lg border border-white/10 bg-[#11161F] px-3 py-1.5 text-xs text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="rounded-lg px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
              >
                Cancel
              </button>
            </form>
          )}

          {/* Explorer Table */}
          <div className="overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0A0D12]/60">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-slate-400">
                  <th className="px-4 py-2.5 font-medium">Name</th>
                  <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Type</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">Size</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium lg:table-cell">Modified</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {loadingList && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      Loading contents...
                    </td>
                  </tr>
                )}

                {!loadingList && active.kind === 'user' && userData && (
                  <>
                    {userData.folders.length === 0 && userData.files.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                          No files or folders here yet.
                        </td>
                      </tr>
                    )}
                    {userData.folders.map((fo) => (
                      <tr key={fo.id} className="hover:bg-white/[0.03]">
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => setUserFolderId(fo.id)}
                            className="flex items-center gap-2.5 font-medium text-slate-100 hover:text-[#38BDF8]"
                          >
                            <Folder className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                            <span className="truncate">{fo.name}</span>
                          </button>
                        </td>
                        <td className="hidden px-4 py-2.5 text-slate-400 sm:table-cell">Folder</td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-500 md:table-cell">—</td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-400 lg:table-cell tabular-nums">
                          {formatDateTime(fo.updated_at || fo.created_at)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setRenameTarget({ mode: 'db-folder', idOrPath: fo.id, name: fo.name })
                              }
                              className="text-slate-400 hover:text-white"
                              title="Rename"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setMoveTarget({
                                  mode: 'db-folder',
                                  idOrPath: fo.id,
                                  name: fo.name,
                                  dest: fo.parent_id || 'root',
                                })
                              }
                              className="text-slate-400 hover:text-white"
                              title="Move"
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  mode: 'db-folder',
                                  idOrPath: fo.id,
                                  name: fo.name,
                                  isFolder: true,
                                })
                              }
                              className="text-slate-400 hover:text-red-400"
                              title="Move to trash"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {userData.files.map((fi) => (
                      <tr key={fi.id} className="hover:bg-white/[0.03]">
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => handleOpenUserMedia(fi)}
                            className="flex max-w-[300px] items-center gap-2.5 text-left font-medium text-slate-100 hover:text-[#38BDF8]"
                          >
                            {['movie', 'tv', 'video', 'audio'].includes(fi.category) ? (
                              <Play className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                            ) : (
                              <FileIcon className="h-4 w-4 shrink-0 text-slate-500" />
                            )}
                            <span className="truncate">{fi.original_name}</span>
                          </button>
                        </td>
                        <td className="hidden px-4 py-2.5 text-slate-400 sm:table-cell">
                          {categoryLabel(fi.category)}
                        </td>
                        <td className="hidden px-4 py-2.5 text-right font-mono text-slate-300 md:table-cell tabular-nums">
                          {formatBytes(fi.size_bytes)}
                        </td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-400 lg:table-cell tabular-nums">
                          {formatDateTime(fi.updated_at || fi.created_at)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void downloadFileSecure(fi.id, fi.original_name)}
                              className="text-slate-400 hover:text-white"
                              title="Download"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setRenameTarget({
                                  mode: 'db-file',
                                  idOrPath: fi.id,
                                  name: fi.original_name,
                                })
                              }
                              className="text-slate-400 hover:text-white"
                              title="Rename"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setMoveTarget({
                                  mode: 'db-file',
                                  idOrPath: fi.id,
                                  name: fi.original_name,
                                  dest: fi.folder_id || 'root',
                                })
                              }
                              className="text-slate-400 hover:text-white"
                              title="Move"
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  mode: 'db-file',
                                  idOrPath: fi.id,
                                  name: fi.original_name,
                                  isFolder: false,
                                })
                              }
                              className="text-slate-400 hover:text-red-400"
                              title="Move to trash"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </>
                )}

                {!loadingList && active.kind !== 'user' && fsData && (
                  <>
                    {fsData.folders.length === 0 && fsData.files.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                          This folder is empty.
                          {canWrite ? ' Create a folder or upload files here.' : ''}
                        </td>
                      </tr>
                    )}
                    {fsData.folders.map((fo) => (
                      <tr key={fo.path} className="hover:bg-white/[0.03]">
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => setFsPath(fo.path)}
                            className="flex items-center gap-2.5 font-medium text-slate-100 hover:text-[#38BDF8]"
                          >
                            <Folder className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                            <span className="truncate">{fo.name}</span>
                            {fo.sharedFolderId && (
                              <span className="rounded bg-[#38BDF8]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#7DD3FC]">
                                Shared ({fo.permissionCount || 0})
                              </span>
                            )}
                          </button>
                        </td>
                        <td className="hidden px-4 py-2.5 text-slate-400 sm:table-cell">Folder</td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-500 md:table-cell">—</td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-400 lg:table-cell tabular-nums">
                          {formatDateTime(fo.modifiedAt)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            {active.kind === 'server' && isAdmin && (
                              fo.sharedFolderId ? (
                                <button
                                  type="button"
                                  onClick={() => void openPermissionsModal(fo.sharedFolderId!)}
                                  className="text-slate-400 hover:text-[#38BDF8]"
                                  title="Manage access"
                                >
                                  <Users className="h-3.5 w-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShareForm({ name: fo.name, relativePath: fo.path, description: '' });
                                    setCreateShareOpen(true);
                                  }}
                                  className="text-slate-400 hover:text-[#38BDF8]"
                                  title="Share folder"
                                >
                                  <Share2 className="h-3.5 w-3.5" />
                                </button>
                              )
                            )}
                            {canWrite && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRenameTarget({ mode: 'fs', idOrPath: fo.path, name: fo.name })
                                  }
                                  className="text-slate-400 hover:text-white"
                                  title="Rename"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMoveTarget({
                                      mode: 'fs',
                                      idOrPath: fo.path,
                                      name: fo.name,
                                      dest: fsPath,
                                    })
                                  }
                                  className="text-slate-400 hover:text-white"
                                  title="Move"
                                >
                                  <FolderInput className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget({
                                      mode: 'fs',
                                      idOrPath: fo.path,
                                      name: fo.name,
                                      isFolder: true,
                                    })
                                  }
                                  className="text-slate-400 hover:text-red-400"
                                  title="Delete"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {fsData.files.map((fi) => (
                      <tr key={fi.path} className="hover:bg-white/[0.03]">
                        <td className="px-4 py-2.5">
                          <div className="flex max-w-[300px] items-center gap-2.5 font-medium text-slate-100">
                            <FileIcon className="h-4 w-4 shrink-0 text-slate-500" />
                            <span className="truncate">{fi.name}</span>
                          </div>
                        </td>
                        <td className="hidden px-4 py-2.5 text-slate-400 sm:table-cell">File</td>
                        <td className="hidden px-4 py-2.5 text-right font-mono text-slate-300 md:table-cell tabular-nums">
                          {formatBytes(fi.sizeBytes)}
                        </td>
                        <td className="hidden px-4 py-2.5 text-right text-slate-400 lg:table-cell tabular-nums">
                          {formatDateTime(fi.modifiedAt)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleFsDownload(fi.path, fi.name)}
                              className="text-slate-400 hover:text-white"
                              title="Download"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            {canWrite && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRenameTarget({ mode: 'fs', idOrPath: fi.path, name: fi.name })
                                  }
                                  className="text-slate-400 hover:text-white"
                                  title="Rename"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMoveTarget({
                                      mode: 'fs',
                                      idOrPath: fi.path,
                                      name: fi.name,
                                      dest: fsPath,
                                    })
                                  }
                                  className="text-slate-400 hover:text-white"
                                  title="Move"
                                >
                                  <FolderInput className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget({
                                      mode: 'fs',
                                      idOrPath: fi.path,
                                      name: fi.name,
                                      isFolder: false,
                                    })
                                  }
                                  className="text-slate-400 hover:text-red-400"
                                  title="Delete"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </>
                )}
              </tbody>
            </table>
          </div>

          {active.kind !== 'user' && fsData && fsData.hiddenProtectedCount > 0 && (
            <p className="text-[11px] text-slate-500">
              {fsData.hiddenProtectedCount} protected or symlink item
              {fsData.hiddenProtectedCount === 1 ? '' : 's'} hidden by server policy.
            </p>
          )}
        </section>
      </div>

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleRename(e)}
            className="w-full max-w-sm rounded-xl border border-white/10 bg-[#11161F] p-5"
          >
            <h3 className="text-base font-semibold text-slate-100">Rename item</h3>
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

      {/* Move Modal */}
      {moveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Move &ldquo;{moveTarget.name}&rdquo;</h3>
            <label className="mt-3 block text-[11px] text-slate-400">Destination folder</label>
            <select
              value={moveTarget.dest}
              onChange={(e) => setMoveTarget({ ...moveTarget, dest: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
            >
              {moveTarget.mode === 'fs' ? (
                (fsData?.allFolders || [{ path: '', name: '/ (Root)' }]).map((f) => (
                  <option key={f.path || 'root'} value={f.path}>
                    {f.name}
                  </option>
                ))
              ) : (
                <>
                  <option value="root">/ (Root)</option>
                  {(userData?.allFolders || [])
                    .filter((f) => moveTarget.mode !== 'db-folder' || f.id !== moveTarget.idOrPath)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                </>
              )}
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

      {/* Create / Register Shared Folder Modal (Admin) */}
      {createShareOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleCreateSharedFolder(e)}
            className="w-full max-w-md rounded-xl border border-white/10 bg-[#11161F] p-5"
          >
            <h3 className="text-base font-semibold text-slate-100">Create shared folder</h3>
            <p className="mt-1 text-xs text-slate-400">
              Registers a directory inside designated server storage so you can grant users access.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400">Display name</label>
                <input
                  type="text"
                  required
                  value={shareForm.name}
                  onChange={(e) => setShareForm({ ...shareForm, name: e.target.value })}
                  placeholder="e.g. Team Media"
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400">
                  Folder path inside server storage (optional)
                </label>
                <input
                  type="text"
                  value={shareForm.relativePath}
                  onChange={(e) => setShareForm({ ...shareForm, relativePath: e.target.value })}
                  placeholder="Leave blank to use display name"
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-xs text-slate-100 focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400">Description (optional)</label>
                <input
                  type="text"
                  value={shareForm.description}
                  onChange={(e) => setShareForm({ ...shareForm, description: e.target.value })}
                  placeholder="Shared documents and clips"
                  className="mt-1 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateShareOpen(false)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white">
                Create & share
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manage Shared Folder Permissions Modal (Admin) */}
      {permModalId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl border border-white/10 bg-[#11161F] p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  {permDetail?.folder.name || 'Shared folder'} access
                </h3>
                <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                  /{permDetail?.folder.relative_path || ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPermModalId(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!permDetail ? (
              <div className="mt-4 h-24 animate-pulse rounded-lg bg-white/[0.04]" />
            ) : (
              <>
                <form
                  onSubmit={(e) => void handleGrantPermission(e)}
                  className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.07] bg-[#0A0D12] p-3"
                >
                  {permDetail.users.length === 0 ? (
                    <p className="text-xs text-slate-400">No standard user accounts exist yet.</p>
                  ) : (
                    <>
                      <select
                        value={permUserId}
                        onChange={(e) => setPermUserId(e.target.value)}
                        className="flex-1 rounded-lg border border-white/10 bg-[#11161F] px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        {permDetail.users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.display_name} ({u.username})
                          </option>
                        ))}
                      </select>
                      <select
                        value={permLevel}
                        onChange={(e) => setPermLevel(e.target.value as 'read' | 'read_write')}
                        className="rounded-lg border border-white/10 bg-[#11161F] px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        <option value="read">Read-only</option>
                        <option value="read_write">Read & write</option>
                      </select>
                      <button
                        type="submit"
                        className="rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9]"
                      >
                        Grant
                      </button>
                    </>
                  )}
                </form>

                <div className="mt-4 space-y-1.5">
                  <p className="text-[11px] font-medium text-slate-400">Users with access</p>
                  {permDetail.permissions.length === 0 ? (
                    <p className="rounded-lg border border-white/[0.05] bg-[#0A0D12]/60 px-3 py-3 text-xs text-slate-500">
                      Only administrators can access this folder right now.
                    </p>
                  ) : (
                    <ul className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.07] bg-[#0A0D12]/60">
                      {permDetail.permissions.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                          <div>
                            <span className="font-medium text-slate-100">{p.display_name}</span>
                            <span className="ml-2 font-mono text-[11px] text-slate-500">{p.username}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                p.permission === 'read_write'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-slate-700/60 text-slate-300'
                              }`}
                            >
                              {p.permission === 'read_write' ? 'Read & write' : 'Read-only'}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRevokePermission(p.user_id)}
                              className="text-slate-400 hover:text-red-400"
                              title="Revoke access"
                            >
                              Revoke
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-white/[0.07] pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      const found = overview?.sharedFolders.find((x) => x.id === permModalId);
                      if (found) {
                        setPermModalId(null);
                        setUnshareTarget(found);
                      }
                    }}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    Stop sharing folder
                  </button>
                  <button
                    type="button"
                    onClick={() => setPermModalId(null)}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-200"
                  >
                    Done
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={deleteTarget?.mode === 'fs' ? 'Delete permanently?' : 'Move to trash?'}
        description={
          deleteTarget
            ? deleteTarget.mode === 'fs'
              ? `"${deleteTarget.name}"${deleteTarget.isFolder ? ' and all of its contents' : ''} will be permanently deleted from server storage.`
              : `"${deleteTarget.name}" will be moved to Trash.`
            : ''
        }
        confirmLabel={deleteTarget?.mode === 'fs' ? 'Delete permanently' : 'Move to trash'}
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />

      <ConfirmModal
        open={Boolean(unshareTarget)}
        title="Stop sharing folder?"
        description={
          unshareTarget
            ? `Users will lose access to "${unshareTarget.name}". The folder and files on disk will not be deleted.`
            : ''
        }
        confirmLabel="Stop sharing"
        danger
        onConfirm={handleUnshareFolder}
        onClose={() => setUnshareTarget(null)}
      />
    </div>
  );
}
