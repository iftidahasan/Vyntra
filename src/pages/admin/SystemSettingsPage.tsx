import React, { useEffect, useState } from 'react';
import { useToast } from '../../components/Toast';
import { apiFetch } from '../../lib/api';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

export function SystemSettingsPage() {
  const { notify } = useToast();
  const [settings, setSettings] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void apiFetch<{ settings: Record<string, string> }>('/api/admin/settings').then((r) => setSettings(r.settings));
  }, []);

  if (!settings) return <div className="skeleton h-64 rounded-xl" />;

  const set = (k: string, v: string) => setSettings((prev) => ({ ...(prev || {}), [k]: v }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ settings: Record<string, string> }>('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ settings }),
      });
      setSettings(res.settings);
      notify('System settings saved.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="max-w-3xl space-y-6">
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Storage & quotas</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs text-slate-400">Default quota for new accounts (GB)</label>
            <input
              type="number"
              min={1}
              value={Math.round(Number(settings.default_quota_bytes || 100 * GB) / GB)}
              onChange={(e) => set('default_quota_bytes', String(Math.max(1, Number(e.target.value)) * GB))}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Minimum free disk reserve (MB)</label>
            <input
              type="number"
              min={64}
              value={Math.round(Number(settings.min_free_disk_bytes || 1024 * MB) / MB)}
              onChange={(e) => set('min_free_disk_bytes', String(Math.max(64, Number(e.target.value)) * MB))}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
            />
          </div>
        </div>
        <label className="flex items-center gap-2.5 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={settings.trash_counts_toward_quota === 'true'}
            onChange={(e) => set('trash_counts_toward_quota', String(e.target.checked))}
            className="h-4 w-4 rounded accent-[#0284C7]"
          />
          Count trashed files toward individual user storage quotas
        </label>
      </section>

      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Performance & hardware</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs text-slate-400">Max concurrent transcoding jobs</label>
            <input
              type="number"
              min={1}
              max={8}
              value={settings.max_concurrent_transcodes || '1'}
              onChange={(e) => set('max_concurrent_transcodes', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Max concurrent streams</label>
            <input
              type="number"
              min={1}
              max={50}
              value={settings.max_concurrent_streams || '10'}
              onChange={(e) => set('max_concurrent_streams', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">GPU acceleration mode</label>
            <select
              value={settings.gpu_acceleration || 'auto'}
              onChange={(e) => set('gpu_acceleration', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
            >
              <option value="auto">Auto (use NVIDIA/AMD if available, fallback CPU)</option>
              <option value="cpu">CPU only</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400">Monitoring default interval (ms)</label>
            <select
              value={settings.monitor_interval_ms || '2000'}
              onChange={(e) => set('monitor_interval_ms', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100"
            >
              <option value="1000">1000 ms (1s)</option>
              <option value="2000">2000 ms (2s)</option>
              <option value="5000">5000 ms (5s)</option>
              <option value="10000">10000 ms (10s)</option>
            </select>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-100">Automatic backup schedule</h2>
        <label className="flex items-center gap-2.5 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={settings.backup_auto_enabled === 'true'}
            onChange={(e) => set('backup_auto_enabled', String(e.target.checked))}
            className="h-4 w-4 rounded accent-[#0284C7]"
          />
          Enable daily automatic backup
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs text-slate-400">Daily backup time (UTC HH:MM)</label>
            <input
              type="text"
              pattern="\d{2}:\d{2}"
              value={settings.backup_time_utc || '03:00'}
              onChange={(e) => set('backup_time_utc', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 font-mono text-sm text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Retention policy (days)</label>
            <input
              type="number"
              min={1}
              max={365}
              value={settings.backup_retention_days || '14'}
              onChange={(e) => set('backup_retention_days', e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 tabular-nums"
            />
          </div>
        </div>
      </section>

      <button
        type="submit"
        disabled={saving}
        className="rounded-lg bg-[#0284C7] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#0EA5E9] disabled:opacity-50"
      >
        {saving ? 'Saving...' : 'Save settings'}
      </button>
    </form>
  );
}
