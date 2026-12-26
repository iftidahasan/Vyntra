import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Cloud,
  Download,
  Edit2,
  ExternalLink,
  File as FileIcon,
  Folder,
  FolderPlus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import { ConfirmModal } from '../../components/ConfirmModal';
import { ProgressBar } from '../../components/MiniChart';
import { useToast } from '../../components/Toast';
import { ApiError, apiFetch, getAuthToken } from '../../lib/api';
import { formatBytes, formatDateTime } from '../../lib/format';
import { requestGoogleDriveToken } from '../../lib/googleOAuth';
import type { GoogleDriveAccount, GoogleDriveFile } from '../../types/vyntra';

interface Crumb {
  id: string;
  name: string;
}

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function GoogleLogo() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

export function GoogleDrivePage() {
  const { notify } = useToast();

  const [accounts, setAccounts] = useState<GoogleDriveAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [labelEdit, setLabelEdit] = useState<{ account: GoogleDriveAccount; label: string } | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<GoogleDriveAccount | null>(null);

  // Per-account Drive browser state
  const [breadcrumbs, setBreadcrumbs] = useState<Crumb[]>([{ id: 'root', name: 'My Drive' }]);
  const [showTrash, setShowTrash] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [files, setFiles] = useState<GoogleDriveFile[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [reauthNeeded, setReauthNeeded] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{ file: GoogleDriveFile; name: string } | null>(null);
  const [trashTarget, setTrashTarget] = useState<GoogleDriveFile | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<GoogleDriveFile | null>(null);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const selectedAccount = accounts.find((a) => a.id === selectedId) || null;
  const currentFolderId = breadcrumbs[breadcrumbs.length - 1]?.id || 'root';

  const loadAccounts = useCallback(async (preferredId?: string) => {
    setLoadingAccounts(true);
    try {
      const res = await apiFetch<{ accounts: GoogleDriveAccount[] }>('/api/admin/gdrive/accounts');
      setAccounts(res.accounts);
      setSelectedId((prev) => {
        if (preferredId && res.accounts.some((a) => a.id === preferredId)) return preferredId;
        if (prev && res.accounts.some((a) => a.id === prev)) return prev;
        return res.accounts[0]?.id ?? null;
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load Google Drive accounts.', 'error');
    } finally {
      setLoadingAccounts(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const loadFiles = useCallback(
    async (opts?: { pageToken?: string | null; append?: boolean }) => {
      if (!selectedId) {
        setFiles([]);
        setNextPageToken(null);
        return;
      }
      setLoadingFiles(true);
      setFilesError('');
      setReauthNeeded(false);
      try {
        const params = new URLSearchParams({
          folderId: currentFolderId,
          trashed: showTrash ? 'true' : 'false',
        });
        if (searchQuery) params.set('q', searchQuery);
        if (opts?.pageToken) params.set('pageToken', opts.pageToken);

        const res = await apiFetch<{ files: GoogleDriveFile[]; nextPageToken: string | null }>(
          `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files?${params.toString()}`
        );
        setFiles((prev) => (opts?.append ? [...prev, ...res.files] : res.files));
        setNextPageToken(res.nextPageToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not load Google Drive files.';
        setFilesError(msg);
        if (err instanceof ApiError && err.status === 409) {
          setReauthNeeded(true);
          setAccounts((prev) =>
            prev.map((a) => (a.id === selectedId ? { ...a, status: 'needs_reconnect' } : a))
          );
        }
      } finally {
        setLoadingFiles(false);
      }
    },
    [currentFolderId, searchQuery, selectedId, showTrash]
  );

  useEffect(() => {
    if (selectedId) {
      void loadFiles();
    } else {
      setFiles([]);
      setNextPageToken(null);
    }
  }, [selectedId, currentFolderId, showTrash, searchQuery, loadFiles]);

  const handleSelectAccount = (account: GoogleDriveAccount) => {
    if (account.id === selectedId) return;
    setSelectedId(account.id);
    setBreadcrumbs([{ id: 'root', name: 'My Drive' }]);
    setShowTrash(false);
    setSearchInput('');
    setSearchQuery('');
    setFilesError('');
    setReauthNeeded(account.status === 'needs_reconnect');
  };

  const handleConnectAccount = async (loginHint?: string) => {
    if (connecting) return;
    setConnecting(true);
    try {
      const { accessToken, expiresInSec } = await requestGoogleDriveToken(loginHint);
      const res = await apiFetch<{ account: GoogleDriveAccount; reconnected: boolean }>(
        '/api/admin/gdrive/accounts',
        {
          method: 'POST',
          body: JSON.stringify({ accessToken, expiresInSec }),
        }
      );
      notify(
        res.reconnected
          ? `Reconnected ${res.account.email}.`
          : `Connected Google Drive account ${res.account.email}.`,
        'success'
      );
      await loadAccounts(res.account.id);
      if (res.account.id === selectedId) {
        void loadFiles();
      } else {
        setBreadcrumbs([{ id: 'root', name: 'My Drive' }]);
        setShowTrash(false);
        setSearchInput('');
        setSearchQuery('');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Google Drive connection was cancelled or failed.';
      if (!message.includes('popup-closed-by-user')) {
        notify(message, 'error');
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleRefreshQuota = async (account: GoogleDriveAccount) => {
    try {
      const res = await apiFetch<{ account: GoogleDriveAccount }>(
        `/api/admin/gdrive/accounts/${encodeURIComponent(account.id)}/refresh-quota`,
        { method: 'POST' }
      );
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? res.account : a)));
      notify(`Updated storage usage for ${account.email}.`, 'success');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setAccounts((prev) =>
          prev.map((a) => (a.id === account.id ? { ...a, status: 'needs_reconnect' } : a))
        );
      }
      notify(err instanceof Error ? err.message : 'Failed to refresh quota.', 'error');
    }
  };

  const handleSaveLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!labelEdit) return;
    try {
      const res = await apiFetch<{ account: GoogleDriveAccount }>(
        `/api/admin/gdrive/accounts/${encodeURIComponent(labelEdit.account.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ label: labelEdit.label.trim() }),
        }
      );
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      setLabelEdit(null);
      notify('Account label updated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update label.', 'error');
    }
  };

  const handleDisconnect = async () => {
    if (!disconnectTarget) return;
    const removed = disconnectTarget;
    try {
      await apiFetch(`/api/admin/gdrive/accounts/${encodeURIComponent(removed.id)}`, {
        method: 'DELETE',
      });
      notify(`Disconnected ${removed.email}.`, 'info');
      setSelectedId((prev) => (prev === removed.id ? null : prev));
      await loadAccounts();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to disconnect account.', 'error');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !newFolderName.trim()) return;
    try {
      await apiFetch(`/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/folders`, {
        method: 'POST',
        body: JSON.stringify({ name: newFolderName.trim(), parentId: currentFolderId }),
      });
      setFolderModalOpen(false);
      setNewFolderName('');
      notify('Folder created in Google Drive.', 'success');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not create folder.', 'error');
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!selectedId) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      notify('Direct uploads through Vyntra are limited to 50 MB per file.', 'error');
      return;
    }
    setUploading(true);
    try {
      const token = getAuthToken();
      const headers = new Headers();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      headers.set('Content-Type', file.type || 'application/octet-stream');
      headers.set('X-File-Name', encodeURIComponent(file.name));
      headers.set('X-Mime-Type', file.type || 'application/octet-stream');
      headers.set('X-Parent-Id', currentFolderId);

      const res = await fetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/upload`,
        {
          method: 'POST',
          headers,
          body: file,
        }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        if (res.status === 409) setReauthNeeded(true);
        throw new Error(json.error || `Upload failed (${res.status}).`);
      }
      notify(`Uploaded "${file.name}" to Google Drive.`, 'success');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !renameTarget || !renameTarget.name.trim()) return;
    try {
      await apiFetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files/${encodeURIComponent(renameTarget.file.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name: renameTarget.name.trim() }),
        }
      );
      setRenameTarget(null);
      notify('Renamed in Google Drive.', 'success');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rename failed.', 'error');
    }
  };

  const handleMoveToTrash = async () => {
    if (!selectedId || !trashTarget) return;
    try {
      await apiFetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files/${encodeURIComponent(trashTarget.id)}?permanent=false`,
        { method: 'DELETE' }
      );
      notify(`Moved "${trashTarget.name}" to Google Drive trash.`, 'info');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not move item to trash.', 'error');
    }
  };

  const handleRestoreFromTrash = async (file: GoogleDriveFile) => {
    if (!selectedId) return;
    try {
      await apiFetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files/${encodeURIComponent(file.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ trashed: false }),
        }
      );
      notify(`Restored "${file.name}".`, 'success');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not restore item.', 'error');
    }
  };

  const handlePermanentDelete = async () => {
    if (!selectedId || !deleteTarget) return;
    try {
      await apiFetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files/${encodeURIComponent(deleteTarget.id)}?permanent=true`,
        { method: 'DELETE' }
      );
      notify(`Permanently deleted "${deleteTarget.name}".`, 'info');
      void loadFiles();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete item.', 'error');
    }
  };

  const handleDownload = async (file: GoogleDriveFile) => {
    if (!selectedId) return;
    try {
      const token = getAuthToken();
      const res = await fetch(
        `/api/admin/gdrive/accounts/${encodeURIComponent(selectedId)}/files/${encodeURIComponent(file.id)}/download`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 409) setReauthNeeded(true);
        throw new Error(json.error || `Download failed (${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Download failed.', 'error');
    }
  };

  const enterFolder = (folder: GoogleDriveFile) => {
    setShowTrash(false);
    setSearchInput('');
    setSearchQuery('');
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
  };

  const jumpToBreadcrumb = (index: number) => {
    setShowTrash(false);
    setSearchInput('');
    setSearchQuery('');
    setBreadcrumbs((prev) => prev.slice(0, index + 1));
  };

  if (loadingAccounts) {
    return <div className="skeleton h-64 rounded-xl" />;
  }

  return (
    <div className="space-y-6">
      {/* Header & Connect Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-slate-200">
            {accounts.length === 0
              ? 'No Google Drive accounts connected'
              : `${accounts.length} connected Google Drive ${accounts.length === 1 ? 'account' : 'accounts'}`}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Admin-only storage source. Credentials stay encrypted on the server and are never visible to regular users.
          </p>
        </div>

        <button
          type="button"
          disabled={connecting}
          onClick={() => void handleConnectAccount()}
          className="inline-flex items-center gap-2.5 rounded-lg border border-white/15 bg-[#161C27] px-4 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-white/25 hover:bg-[#1E2634] disabled:opacity-50"
        >
          <GoogleLogo />
          <span>{connecting ? 'Connecting...' : 'Connect Google Drive'}</span>
        </button>
      </div>

      {/* Empty State */}
      {accounts.length === 0 ? (
        <section className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#11161F] px-6 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/[0.05] text-[#38BDF8]">
            <Cloud className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-100">
            Connect Google Drive storage
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
            Link one or more Google Drive accounts to browse folders, upload and download files, and manage cloud storage right inside the Admin Panel. Regular Vyntra users will never see these drives.
          </p>
          <button
            type="button"
            disabled={connecting}
            onClick={() => void handleConnectAccount()}
            className="mt-6 inline-flex items-center gap-2.5 rounded-lg border border-white/15 bg-white px-5 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-50"
          >
            <GoogleLogo />
            <span>{connecting ? 'Connecting...' : 'Sign in with Google'}</span>
          </button>
        </section>
      ) : (
        <>
          {/* Connected Accounts Grid */}
          <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {accounts.map((acc) => {
              const isSelected = acc.id === selectedId;
              const used = acc.quota_used_bytes ?? 0;
              const limit = acc.quota_limit_bytes;
              const usedPct = limit && limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
              return (
                <div
                  key={acc.id}
                  className={`flex flex-col rounded-xl border p-4 transition-colors ${
                    isSelected
                      ? 'border-[#38BDF8]/60 bg-[#141B26]'
                      : 'border-white/[0.08] bg-[#11161F] hover:border-white/15'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => handleSelectAccount(acc)}
                      className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    >
                      {acc.avatar_url ? (
                        <img
                          src={acc.avatar_url}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="h-9 w-9 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0284C7]/20 text-xs font-semibold text-[#38BDF8]">
                          {(acc.display_name || acc.email).slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-100">
                          {acc.label || acc.display_name || acc.email}
                        </p>
                        <p className="truncate font-mono text-[11px] text-slate-400">{acc.email}</p>
                        <p
                          className={`mt-1 text-[11px] ${
                            acc.status === 'connected' ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {acc.status === 'connected' ? 'Connected' : 'Authorization expired — reconnect'}
                        </p>
                      </div>
                    </button>
                  </div>

                  {/* Quota bar */}
                  <div className="mt-4">
                    <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                      <span>{formatBytes(used)} used</span>
                      <span>{limit ? formatBytes(limit) : 'Unlimited'}</span>
                    </div>
                    {limit && limit > 0 && (
                      <div className="mt-1.5">
                        <ProgressBar
                          pct={usedPct}
                          tone={usedPct >= 90 ? 'danger' : usedPct >= 80 ? 'warning' : 'accent'}
                        />
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectAccount(acc)}
                        className="font-medium text-[#38BDF8] hover:text-sky-300"
                      >
                        {isSelected ? 'Viewing' : 'Browse'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLabelEdit({ account: acc, label: acc.label })}
                        className="text-slate-400 hover:text-slate-200"
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRefreshQuota(acc)}
                        className="text-slate-400 hover:text-slate-200"
                        title="Refresh quota"
                        aria-label={`Refresh quota for ${acc.email}`}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-3">
                      {acc.status === 'needs_reconnect' && (
                        <button
                          type="button"
                          disabled={connecting}
                          onClick={() => void handleConnectAccount(acc.email)}
                          className="font-medium text-amber-400 hover:text-amber-300"
                        >
                          Reconnect
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDisconnectTarget(acc)}
                        className="inline-flex items-center gap-1 text-slate-400 hover:text-red-400"
                        title="Disconnect account"
                        aria-label={`Disconnect ${acc.email}`}
                      >
                        <Unplug className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>

          {/* File Browser for Selected Account */}
          {selectedAccount && (
            <section className="rounded-xl border border-white/[0.08] bg-[#11161F]">
              {/* Browser Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] px-4 py-3.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
                  {showTrash ? (
                    <span className="font-medium text-slate-100">Trash — {selectedAccount.label || selectedAccount.email}</span>
                  ) : (
                    breadcrumbs.map((crumb, idx) => (
                      <React.Fragment key={crumb.id}>
                        {idx > 0 && <ChevronRight className="h-4 w-4 text-slate-500" />}
                        <button
                          type="button"
                          onClick={() => jumpToBreadcrumb(idx)}
                          className={`truncate max-w-[200px] ${
                            idx === breadcrumbs.length - 1
                              ? 'font-medium text-slate-100'
                              : 'text-slate-400 hover:text-slate-100'
                          }`}
                        >
                          {crumb.name}
                        </button>
                      </React.Fragment>
                    ))
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setSearchQuery(searchInput.trim());
                    }}
                    className="relative"
                  >
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Search Drive..."
                      className="w-44 rounded-lg border border-white/10 bg-[#0A0D12] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none sm:w-52"
                    />
                  </form>

                  <button
                    type="button"
                    onClick={() => {
                      setShowTrash((t) => !t);
                      setSearchInput('');
                      setSearchQuery('');
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      showTrash
                        ? 'border-[#38BDF8]/50 bg-[#0284C7]/15 text-[#38BDF8]'
                        : 'border-white/10 text-slate-300 hover:border-white/20 hover:text-white'
                    }`}
                  >
                    Trash
                  </button>

                  {!showTrash && !reauthNeeded && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setNewFolderName('');
                          setFolderModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-white/20 hover:text-white"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                        <span>New folder</span>
                      </button>

                      <input
                        ref={uploadInputRef}
                        type="file"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handleUploadFile(file);
                            e.target.value = '';
                          }
                        }}
                      />
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => uploadInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0EA5E9] disabled:opacity-50"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>{uploading ? 'Uploading...' : 'Upload'}</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void loadFiles()}
                    className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:border-white/20 hover:text-white"
                    aria-label="Refresh files"
                    title="Refresh files"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Error / Re-auth Banner */}
              {filesError ? (
                <div className="p-8 text-center">
                  <p className="text-sm text-red-200">{filesError}</p>
                  <div className="mt-4 flex justify-center gap-3">
                    {reauthNeeded ? (
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => void handleConnectAccount(selectedAccount.email)}
                        className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white px-4 py-2 text-xs font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <GoogleLogo />
                        <span>Reconnect {selectedAccount.email}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void loadFiles()}
                        className="rounded-lg border border-white/10 px-4 py-2 text-xs font-medium text-slate-200 hover:border-white/20"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              ) : loadingFiles && files.length === 0 ? (
                <div className="space-y-2 p-4">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="skeleton h-10 rounded-lg" />
                  ))}
                </div>
              ) : files.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-400">
                  {searchQuery
                    ? `No files matched "${searchQuery}".`
                    : showTrash
                    ? 'Trash is empty in this Google Drive account.'
                    : 'This folder is empty.'}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-white/[0.06] text-xs text-slate-400">
                        <th className="px-4 py-2.5 font-medium">Name</th>
                        <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Modified</th>
                        <th className="px-4 py-2.5 text-right font-medium">Size</th>
                        <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {files.map((file) => (
                        <tr key={file.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (file.isFolder && !showTrash) {
                                  enterFolder(file);
                                }
                              }}
                              className={`flex max-w-[380px] items-center gap-2.5 text-left ${
                                file.isFolder && !showTrash ? 'cursor-pointer hover:text-white' : 'cursor-default'
                              }`}
                            >
                              {file.isFolder ? (
                                <Folder className="h-4 w-4 shrink-0 text-[#38BDF8]" />
                              ) : (
                                <FileIcon className="h-4 w-4 shrink-0 text-slate-400" />
                              )}
                              <span className="truncate text-sm text-slate-100">{file.name}</span>
                            </button>
                          </td>
                          <td className="hidden px-4 py-2.5 text-xs text-slate-400 sm:table-cell tabular-nums">
                            {formatDateTime(file.modifiedTime)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-400 tabular-nums">
                            {file.isFolder || file.size === null ? '—' : formatBytes(file.size)}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {file.webViewLink && (
                                <a
                                  href={file.webViewLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-white"
                                  title="Open in Google Drive"
                                  aria-label={`Open ${file.name} in Google Drive`}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              )}
                              {!file.isFolder && file.canDownload && (
                                <button
                                  type="button"
                                  onClick={() => void handleDownload(file)}
                                  className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-white"
                                  title="Download"
                                  aria-label={`Download ${file.name}`}
                                >
                                  <Download className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {file.canRename && !showTrash && (
                                <button
                                  type="button"
                                  onClick={() => setRenameTarget({ file, name: file.name })}
                                  className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-white"
                                  title="Rename"
                                  aria-label={`Rename ${file.name}`}
                                >
                                  <Edit2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {showTrash ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleRestoreFromTrash(file)}
                                    className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-emerald-400"
                                    title="Restore"
                                    aria-label={`Restore ${file.name}`}
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  </button>
                                  {file.canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => setDeleteTarget(file)}
                                      className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-red-400"
                                      title="Delete permanently"
                                      aria-label={`Permanently delete ${file.name}`}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </>
                              ) : (
                                file.canTrash && (
                                  <button
                                    type="button"
                                    onClick={() => setTrashTarget(file)}
                                    className="rounded p-1.5 text-slate-400 hover:bg-white/[0.05] hover:text-red-400"
                                    title="Move to trash"
                                    aria-label={`Move ${file.name} to trash`}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {nextPageToken && (
                    <div className="border-t border-white/[0.06] p-3 text-center">
                      <button
                        type="button"
                        disabled={loadingFiles}
                        onClick={() => void loadFiles({ pageToken: nextPageToken, append: true })}
                        className="rounded-lg border border-white/10 px-4 py-1.5 text-xs font-medium text-slate-300 hover:border-white/20 hover:text-white disabled:opacity-50"
                      >
                        {loadingFiles ? 'Loading...' : 'Load more'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* Edit Account Label Modal */}
      {labelEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void handleSaveLabel(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Label Google Drive account</h3>
            <div>
              <label className="block text-xs text-slate-400">Display label for {labelEdit.account.email}</label>
              <input
                type="text"
                maxLength={80}
                value={labelEdit.label}
                onChange={(e) => setLabelEdit({ ...labelEdit, label: e.target.value })}
                placeholder="e.g. Archive Drive, Media Backup"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLabelEdit(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Save label
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Folder Modal */}
      {folderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void handleCreateFolder(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">New folder in Google Drive</h3>
            <div>
              <label className="block text-xs text-slate-400">Folder name</label>
              <input
                type="text"
                required
                maxLength={120}
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Untitled folder"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Create folder
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename File/Folder Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <form onSubmit={(e) => void handleRename(e)} className="w-full max-w-sm space-y-4 rounded-xl border border-white/10 bg-[#11161F] p-5">
            <h3 className="text-base font-semibold text-slate-100">Rename item</h3>
            <div>
              <label className="block text-xs text-slate-400">New name</label>
              <input
                type="text"
                required
                maxLength={200}
                value={renameTarget.name}
                onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:border-[#38BDF8] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#0284C7] px-4 py-1.5 text-xs font-medium text-white">
                Rename
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Explicit Confirmation Modals */}
      <ConfirmModal
        open={Boolean(disconnectTarget)}
        title="Disconnect Google Drive account?"
        description={
          disconnectTarget
            ? `Disconnect "${disconnectTarget.email}" from Vyntra? This removes its stored server credentials and revokes access without deleting any files in Google Drive.`
            : ''
        }
        confirmLabel="Disconnect"
        danger
        onConfirm={handleDisconnect}
        onClose={() => setDisconnectTarget(null)}
      />

      <ConfirmModal
        open={Boolean(trashTarget)}
        title="Move item to Google Drive trash?"
        description={
          trashTarget
            ? `Move "${trashTarget.name}" to the Google Drive trash for ${selectedAccount?.email || 'this account'}? You can restore it from the Trash view.`
            : ''
        }
        confirmLabel="Move to trash"
        danger
        onConfirm={handleMoveToTrash}
        onClose={() => setTrashTarget(null)}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Permanently delete from Google Drive?"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.name}" from ${selectedAccount?.email || 'this Google Drive'}? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete permanently"
        danger
        onConfirm={handlePermanentDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
