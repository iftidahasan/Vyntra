import { useEffect, useState } from 'react';
import { ProgressBar } from '../../components/MiniChart';
import { apiFetch } from '../../lib/api';
import { formatBytes } from '../../lib/format';
import type { QuotaSummary } from '../../types/vyntra';

interface StorageOverview {
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; availableBytes: number; usedPct: number };
  breakdown: {
    mediaBytes: number;
    otherFilesBytes: number;
    trashBytes: number;
    tempBytes: number;
    thumbnailsBytes: number;
    transcodedBytes: number;
    backupsBytes: number;
  };
  users: Array<{ id: string; username: string; display_name: string; role: string; quota: QuotaSummary }>;
  paths: { storageDir: string; backupsDir: string; dbPath: string };
}

export function StorageAdminPage() {
  const [data, setData] = useState<StorageOverview | null>(null);

  useEffect(() => {
    void apiFetch<StorageOverview>('/api/admin/storage').then(setData);
  }, []);

  if (!data) return <div className="skeleton h-64 rounded-xl" />;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Physical disk capacity</h2>
            <p className="mt-1 font-mono text-xs text-slate-400">{data.paths.storageDir}</p>
          </div>
          <p className="font-mono text-lg font-semibold text-slate-100 tabular-nums">
            {formatBytes(data.disk.usedBytes)}{' '}
            <span className="text-sm font-normal text-slate-400">/ {formatBytes(data.disk.totalBytes)}</span>
          </p>
        </div>
        <div className="mt-4">
          <ProgressBar
            pct={data.disk.usedPct}
            tone={data.disk.usedPct >= 90 ? 'danger' : data.disk.usedPct >= 80 ? 'warning' : 'accent'}
            height="h-2.5"
          />
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4 lg:grid-cols-7">
          {[
            ['Available', data.disk.availableBytes],
            ['Media library', data.breakdown.mediaBytes],
            ['Other files', data.breakdown.otherFilesBytes],
            ['Trash', data.breakdown.trashBytes],
            ['Temp uploads', data.breakdown.tempBytes],
            ['Thumbnails', data.breakdown.thumbnailsBytes],
            ['Backups', data.breakdown.backupsBytes],
          ].map(([label, bytes]) => (
            <div key={String(label)}>
              <dt className="text-slate-400">{label}</dt>
              <dd className="mt-1 font-mono text-sm text-slate-100 tabular-nums">{formatBytes(Number(bytes))}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#11161F]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/[0.07] text-xs text-slate-400">
              <th className="px-4 py-3 font-medium">User</th>
              <th className="px-4 py-3 text-right font-medium">Active</th>
              <th className="px-4 py-3 text-right font-medium">Trash</th>
              <th className="px-4 py-3 text-right font-medium">Reserved</th>
              <th className="px-4 py-3 text-right font-medium">Quota</th>
              <th className="px-4 py-3 font-medium w-44">Usage</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {data.users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3">
                  <p className="font-medium text-slate-100">{u.display_name}</p>
                  <p className="font-mono text-xs text-slate-500">{u.username}</p>
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs text-slate-200 tabular-nums">
                  {formatBytes(u.quota.usedActiveBytes)}
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs text-slate-400 tabular-nums">
                  {formatBytes(u.quota.usedTrashBytes)}
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs text-slate-400 tabular-nums">
                  {formatBytes(u.quota.reservedBytes)}
                </td>
                <td className="px-4 py-3 text-right font-mono text-xs text-slate-200 tabular-nums">
                  {formatBytes(u.quota.quotaBytes)}
                </td>
                <td className="px-4 py-3">
                  <ProgressBar
                    pct={u.quota.usedPct}
                    tone={u.quota.isExceeded ? 'danger' : u.quota.isWarning ? 'warning' : 'accent'}
                  />
                  <p className="mt-1 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                    {u.quota.usedPct.toFixed(1)}%
                  </p>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
