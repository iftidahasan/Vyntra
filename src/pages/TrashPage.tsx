import { useCallback, useEffect, useState } from 'react';
import { Folder, File as FileIcon, RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import type { TrashItem } from '../types/vyntra';

export function TrashPage() {
  const { notify } = useToast();
  const { refreshMe } = useAuth();
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<TrashItem | null>(null);
  const [emptyConfirm, setEmptyConfirm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: TrashItem[] }>('/api/trash');
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const restore = async (item: TrashItem) => {
    try {
      const res = await apiFetch<{ restoredName: string; conflictRenamed: boolean }>(
        `/api/trash/${encodeURIComponent(item.id)}/restore`,
        { method: 'POST' }
      );
      if (res.conflictRenamed) {
        notify(`Restored as "${res.restoredName}" to avoid overwriting an existing file.`, 'info');
      } else {
        notify(`Restored "${res.restoredName}".`, 'success');
      }
      await load();
      await refreshMe();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Restore failed.', 'error');
    }
  };

  const permanentDelete = async () => {
    if (!deleteTarget) return;
    await apiFetch(`/api/trash/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
    notify(`Permanently deleted "${deleteTarget.original_name}".`, 'info');
    await load();
    await refreshMe();
  };

  const emptyTrash = async () => {
    await apiFetch('/api/trash', { method: 'DELETE' });
    notify('Trash emptied.', 'info');
    await load();
    await refreshMe();
  };

  if (loading) return <div className="skeleton h-48 rounded-xl" />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-400">
          Deleted items stay here until permanently removed. Restoring never overwrites an existing file.
        </p>
        {items.length > 0 && (
          <button
            type="button"
            onClick={() => setEmptyConfirm(true)}
            className="flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Empty trash
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-16 text-center text-sm text-slate-400">
          Trash is empty.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-white/[0.07] bg-[#11161F]">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.07] text-xs text-slate-400">
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="hidden px-4 py-3 font-medium sm:table-cell">Original location</th>
                <th className="hidden px-4 py-3 text-right font-medium md:table-cell">Size</th>
                <th className="hidden px-4 py-3 text-right font-medium lg:table-cell">Deleted</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      {item.item_type === 'folder' ? (
                        <Folder className="h-4 w-4 text-[#38BDF8]" />
                      ) : (
                        <FileIcon className="h-4 w-4 text-slate-500" />
                      )}
                      <span className="max-w-[240px] truncate text-slate-100">{item.original_name}</span>
                    </div>
                  </td>
                  <td className="hidden px-4 py-2.5 font-mono text-xs text-slate-400 sm:table-cell">
                    {item.original_path_label}
                  </td>
                  <td className="hidden px-4 py-2.5 text-right font-mono text-xs text-slate-300 md:table-cell tabular-nums">
                    {formatBytes(item.size_bytes)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-right text-xs text-slate-400 lg:table-cell tabular-nums">
                    {formatDateTime(item.deleted_at)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void restore(item)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[#38BDF8] hover:bg-white/5"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(item)}
                        className="rounded p-1 text-slate-400 hover:text-red-400"
                        title="Delete permanently"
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
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Permanently delete?"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.original_name}"? This cannot be undone and removes the file from disk.`
            : ''
        }
        confirmLabel="Delete forever"
        danger
        onConfirm={permanentDelete}
        onClose={() => setDeleteTarget(null)}
      />

      <ConfirmModal
        open={emptyConfirm}
        title="Empty trash?"
        description="Every item in your Trash will be permanently erased from disk. This cannot be undone."
        confirmLabel="Empty trash"
        danger
        onConfirm={emptyTrash}
        onClose={() => setEmptyConfirm(false)}
      />
    </div>
  );
}
