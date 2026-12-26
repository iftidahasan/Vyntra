import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import type { AuditLogRow } from '../../types/vyntra';

export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (status) qs.set('status', status);
      const res = await apiFetch<{ logs: AuditLogRow[] }>(`/api/admin/audit-logs?${qs.toString()}`);
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  }, [q, status]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search action, user, or target..."
            className="w-full rounded-lg border border-white/10 bg-[#11161F] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-[#38BDF8] focus:outline-none"
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-white/10 bg-[#11161F] px-3 py-2 text-xs text-slate-200"
        >
          <option value="">All statuses</option>
          <option value="ok">OK</option>
          <option value="denied">Denied</option>
          <option value="error">Error</option>
        </select>
      </div>

      <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#11161F]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.07] text-slate-400">
              <th className="px-4 py-3 font-medium">Time</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Outcome</th>
              <th className="hidden px-4 py-3 font-medium md:table-cell">IP</th>
              <th className="hidden px-4 py-3 font-medium lg:table-cell">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Loading audit logs...
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                  No matching audit log events.
                </td>
              </tr>
            ) : (
              logs.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2.5 text-slate-400 tabular-nums whitespace-nowrap">
                    {formatDateTime(row.created_at)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-200">{row.actor_username}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-100">{row.action}</td>
                  <td
                    className={`px-4 py-2.5 capitalize ${
                      row.status === 'denied'
                        ? 'text-amber-400'
                        : row.status === 'error'
                        ? 'text-red-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {row.status}
                  </td>
                  <td className="hidden px-4 py-2.5 font-mono text-slate-400 md:table-cell">{row.ip_address || '—'}</td>
                  <td className="hidden max-w-[200px] truncate px-4 py-2.5 font-mono text-slate-500 lg:table-cell">
                    {row.target_id || '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
