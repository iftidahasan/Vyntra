import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, DatabaseBackup, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../../components/ConfirmModal';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../lib/api';
import { formatBytes, formatDateTime } from '../../lib/format';
import type { BackupRecord } from '../../types/vyntra';

interface BackupsResponse {
  backups: BackupRecord[];
  schedule: {
    enabled: boolean;
    timeUtc: string;
    retentionDays: number;
    directory: string;
  };
}

export function BackupsPage() {
  const { notify } = useToast();
  const { refreshMe } = useAuth();
  const [data, setData] = useState<BackupsResponse | null>(null);
  const [creating, setCreating] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<BackupsResponse>('/api/admin/backups');
    setData(res);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runBackup = async () => {
    setCreating(true);
    try {
      const res = await apiFetch<{ backup: BackupRecord }>('/api/admin/backups', { method: 'POST' });
      notify(`Backup verified: ${res.backup.backup_name}`, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Backup failed.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const verify = async (b: BackupRecord) => {
    try {
      const res = await apiFetch<{ valid: boolean; reason?: string }>(
        `/api/admin/backups/${encodeURIComponent(b.id)}/verify`,
        { method: 'POST' }
      );
      if (res.valid) notify(`Integrity verified for ${b.backup_name}.`, 'success');
      else notify(`Verification failed: ${res.reason}`, 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Verification error.', 'error');
    }
  };

  const performRestore = async () => {
    if (!restoreTarget) return;
    try {
      const res = await apiFetch<{ safetyBackupName: string; restoredFiles: number }>(
        `/api/admin/backups/${encodeURIComponent(restoreTarget.id)}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmation: 'RESTORE' }),
        }
      );
      notify(
        `Restored ${res.restoredFiles} files. Safety backup saved as ${res.safetyBackupName}.`,
        'success'
      );
      await load();
      await refreshMe();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Restore failed.', 'error');
    }
  };

  const performDelete = async () => {
    if (!deleteTarget) return;
    await apiFetch(`/api/admin/backups/${encodeURIComponent(deleteTarget.id)}`, { method: 'DELETE' });
    notify('Backup deleted.', 'info');
    await load();
  };

  if (!data) return <div className="skeleton h-64 rounded-xl" />;

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Automatic daily backups</h2>
          <p className="mt-1 text-xs text-slate-400">
            {data.schedule.enabled
              ? `Scheduled daily at ${data.schedule.timeUtc} UTC · Retention: ${data.schedule.retentionDays} days`
              : 'Automatic schedule is currently disabled'}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-slate-500">{data.schedule.directory}</p>
        </div>
        <button
          type="button"
          disabled={creating}
          onClick={() => void runBackup()}
          className="flex items-center gap-2 rounded-lg bg-[#0284C7] px-4 py-2 text-xs font-medium text-white hover:bg-[#0EA5E9] disabled:opacity-50"
        >
          <DatabaseBackup className="h-4 w-4" />
          {creating ? 'Creating & verifying...' : 'Create backup now'}
        </button>
      </section>

      <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#11161F]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/[0.07] text-xs text-slate-400">
              <th className="px-4 py-3 font-medium">Backup</th>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="hidden px-4 py-3 text-right font-medium md:table-cell">Files / Size</th>
              <th className="hidden px-4 py-3 text-right font-medium lg:table-cell">Created</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {data.backups.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-sm text-slate-400">
                  No backups yet. Click Create backup now to snapshot the SQLite database and all user storage.
                </td>
              </tr>
            ) : (
              data.backups.map((b) => (
                <tr key={b.id}>
                  <td className="px-4 py-3">
                    <p className="font-mono text-xs text-slate-100">{b.backup_name}</p>
                    {b.error_message && <p className="mt-0.5 text-[11px] text-red-400">{b.error_message}</p>}
                  </td>
                  <td className="px-4 py-3 text-xs capitalize text-slate-300">{b.trigger_type}</td>
                  <td className="px-4 py-3 text-xs">
                    <span className="inline-flex items-center gap-1 capitalize text-slate-200">
                      {b.status === 'verified' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                      {b.status}
                    </span>
                  </td>
                  <td className="hidden px-4 py-3 text-right font-mono text-xs text-slate-300 md:table-cell tabular-nums">
                    {b.file_count} · {formatBytes(b.size_bytes)}
                  </td>
                  <td className="hidden px-4 py-3 text-right text-xs text-slate-400 lg:table-cell tabular-nums">
                    {formatDateTime(b.created_at)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => void verify(b)}
                        className="inline-flex items-center gap-1 text-slate-300 hover:text-white"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Verify
                      </button>
                      {b.status === 'verified' && (
                        <button
                          type="button"
                          onClick={() => setRestoreTarget(b)}
                          className="inline-flex items-center gap-1 text-[#38BDF8] hover:underline"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restore
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(b)}
                        className="p-1 text-slate-400 hover:text-red-400"
                        aria-label="Delete backup"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <ConfirmModal
        open={Boolean(restoreTarget)}
        title="Restore system backup?"
        description={
          restoreTarget
            ? `Vyntra will first create and verify a safety backup of your current system, validate every checksum in "${restoreTarget.backup_name}", then replace the database and user files.`
            : ''
        }
        requireText="RESTORE"
        confirmLabel="Restore backup"
        danger
        onConfirm={performRestore}
        onClose={() => setRestoreTarget(null)}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete backup?"
        description={deleteTarget ? `Delete backup archive "${deleteTarget.backup_name}" from disk?` : ''}
        confirmLabel="Delete backup"
        danger
        onConfirm={performDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
