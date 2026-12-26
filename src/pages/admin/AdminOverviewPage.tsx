import { useCallback, useEffect, useState } from 'react';
import { Activity, HardDrive, Search, Shield, Users } from 'lucide-react';
import { ProgressBar } from '../../components/MiniChart';
import { apiFetch } from '../../lib/api';
import { categoryLabel, formatBytes, formatDateTime, formatSpeed } from '../../lib/format';
import type { AppRoute, AuditLogRow, FileItem, MonitoringSnapshot } from '../../types/vyntra';

interface AdminOverviewData {
  accounts: { total: number; active: number; disabled: number; max: number };
  disk: { totalBytes: number; usedBytes: number; availableBytes: number; usedPct: number };
  monitoring: MonitoringSnapshot;
  recentUploads: Array<{ id: string; original_name: string; category: string; size_bytes: number; created_at: string; username: string }>;
  recentEvents: AuditLogRow[];
}

export function AdminOverviewPage({ onNavigate }: { onNavigate: (r: AppRoute) => void }) {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [globalMedia, setGlobalMedia] = useState<FileItem[]>([]);
  const [mediaQuery, setMediaQuery] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [ov, gm] = await Promise.all([
        apiFetch<AdminOverviewData>('/api/admin/overview'),
        apiFetch<{ items: FileItem[] }>(`/api/admin/media${mediaQuery.trim() ? `?q=${encodeURIComponent(mediaQuery.trim())}` : ''}`),
      ]);
      setData(ov);
      setGlobalMedia(gm.items);
    } finally {
      setLoading(false);
    }
  }, [mediaQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading || !data) {
    return <div className="skeleton h-64 rounded-xl" />;
  }

  const { accounts, disk, monitoring, recentUploads, recentEvents } = data;

  return (
    <div className="space-y-6">
      {/* Top summary row */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate('admin-users')}
          className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5 text-left hover:border-white/15"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Accounts</span>
            <Users className="h-4 w-4" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-slate-100 tabular-nums">
            {accounts.total} / {accounts.max}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {accounts.active} active · {accounts.disabled} disabled
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-storage')}
          className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5 text-left hover:border-white/15"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Physical disk</span>
            <HardDrive className="h-4 w-4" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-slate-100 tabular-nums">
            {disk.usedPct.toFixed(1)}%
          </p>
          <div className="mt-2">
            <ProgressBar pct={disk.usedPct} tone={disk.usedPct >= 90 ? 'danger' : disk.usedPct >= 80 ? 'warning' : 'accent'} />
          </div>
          <p className="mt-1.5 text-xs text-slate-400 tabular-nums">{formatBytes(disk.availableBytes)} free</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-monitoring')}
          className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5 text-left hover:border-white/15"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Live activity</span>
            <Activity className="h-4 w-4" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-slate-100 tabular-nums">
            {monitoring.service.activeSessions} session{monitoring.service.activeSessions === 1 ? '' : 's'}
          </p>
          <p className="mt-1 text-xs text-slate-400 tabular-nums">
            {monitoring.service.streamingSessions} streams · {formatSpeed(monitoring.service.streamingBytesPerSec)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('admin-backups')}
          className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5 text-left hover:border-white/15"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Health & backup</span>
            <Shield className="h-4 w-4" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold capitalize text-slate-100">
            {monitoring.os.health}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Backup: {monitoring.service.backupStatus} · DB: {monitoring.service.databaseStatus}
          </p>
        </button>
      </section>

      {/* Global Media Browser */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-100">All users’ media</h2>
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={mediaQuery}
              onChange={(e) => setMediaQuery(e.target.value)}
              placeholder="Filter by filename or user..."
              className="w-full rounded-lg border border-white/10 bg-[#0A0D12] py-1.5 pl-8 pr-3 text-xs text-slate-100 focus:border-[#38BDF8] focus:outline-none"
            />
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-slate-400">
                <th className="py-2 pr-4 font-medium">File</th>
                <th className="py-2 pr-4 font-medium">Owner</th>
                <th className="py-2 pr-4 font-medium">Category</th>
                <th className="py-2 pr-4 text-right font-medium">Size</th>
                <th className="py-2 text-right font-medium">Uploaded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {globalMedia.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    No files found.
                  </td>
                </tr>
              ) : (
                globalMedia.slice(0, 20).map((item) => (
                  <tr key={item.id}>
                    <td className="max-w-[260px] truncate py-2 pr-4 text-slate-100">{item.original_name}</td>
                    <td className="py-2 pr-4 font-mono text-slate-400">{item.username}</td>
                    <td className="py-2 pr-4 text-slate-400">{categoryLabel(item.category)}</td>
                    <td className="py-2 pr-4 text-right font-mono text-slate-300 tabular-nums">{formatBytes(item.size_bytes)}</td>
                    <td className="py-2 text-right text-slate-400 tabular-nums">{formatDateTime(item.created_at)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Recent Uploads */}
        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <h3 className="text-sm font-semibold text-slate-100">Recent uploads</h3>
          <div className="mt-3 divide-y divide-white/[0.06] text-xs">
            {recentUploads.length === 0 ? (
              <p className="py-6 text-center text-slate-500">No uploads yet.</p>
            ) : (
              recentUploads.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-slate-100">{u.original_name}</p>
                    <p className="text-slate-500">
                      {u.username} · {categoryLabel(u.category)}
                    </p>
                  </div>
                  <span className="font-mono text-slate-300 tabular-nums shrink-0">{formatBytes(u.size_bytes)}</span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Recent System Events */}
        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Recent system events</h3>
            <button
              type="button"
              onClick={() => onNavigate('admin-audit')}
              className="text-xs text-[#38BDF8] hover:underline"
            >
              View logs
            </button>
          </div>
          <div className="mt-3 divide-y divide-white/[0.06] text-xs">
            {recentEvents.slice(0, 8).map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-slate-200">{ev.action}</p>
                  <p className="text-slate-500">
                    {ev.actor_username} · {ev.status}
                  </p>
                </div>
                <span className="text-slate-500 tabular-nums shrink-0">{formatDateTime(ev.created_at)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
