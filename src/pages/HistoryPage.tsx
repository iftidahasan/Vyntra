import { useCallback, useEffect, useState } from 'react';
import { Play, Trash2 } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { MediaPoster } from '../components/MediaPoster';
import { useToast } from '../components/Toast';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatDuration } from '../lib/format';
import type { FileCategory, FileItem } from '../types/vyntra';

interface HistoryEntry {
  id: string;
  file_id: string;
  position_seconds: number;
  duration_seconds: number;
  meta_duration: number | null;
  completed: number;
  last_watched_at: string;
  original_name: string;
  category: FileCategory;
  mime_type: string;
  size_bytes: number;
  title: string | null;
  thumbnail_key: string | null;
}

export function HistoryPage({ onPlayVideo }: { onPlayVideo: (item: FileItem) => void }) {
  const { notify } = useToast();
  const [rows, setRows] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearConfirm, setClearConfirm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ history: HistoryEntry[] }>('/api/library/history');
      setRows(res.history);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clearAll = async () => {
    await apiFetch('/api/library/history', { method: 'DELETE' });
    setRows([]);
    notify('Watch history cleared.', 'info');
  };

  if (loading) return <div className="skeleton h-48 rounded-xl" />;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-400">
          {rows.length} watched item{rows.length === 1 ? '' : 's'} (private to your account)
        </p>
        {rows.length > 0 && (
          <button
            type="button"
            onClick={() => setClearConfirm(true)}
            className="flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear history
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-[#11161F]/50 px-6 py-16 text-center text-sm text-slate-400">
          No watch history recorded yet. Start streaming a video to track resume position.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((r) => {
            const dur = r.duration_seconds || r.meta_duration || 1;
            const pct = r.completed ? 100 : Math.min(100, Math.round((r.position_seconds / dur) * 100));
            return (
              <div key={r.id} className="rounded-xl border border-white/[0.07] bg-[#11161F] p-3">
                <button
                  type="button"
                  onClick={() =>
                    onPlayVideo({
                      id: r.file_id,
                      original_name: r.original_name,
                      category: r.category,
                      mime_type: r.mime_type,
                      size_bytes: r.size_bytes,
                      created_at: r.last_watched_at,
                      title: r.title,
                      thumbnail_key: r.thumbnail_key,
                    })
                  }
                  className="group relative block w-full text-left"
                >
                  <MediaPoster
                    fileId={r.file_id}
                    category={r.category}
                    title={r.title || r.original_name}
                    hasThumbnail={Boolean(r.thumbnail_key)}
                  />
                  <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/0 transition-colors group-hover:bg-black/35">
                    <Play className="h-9 w-9 text-white opacity-0 transition-opacity group-hover:opacity-100 fill-white" />
                  </div>
                  <div className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden rounded-b-lg bg-black/70">
                    <div className="h-full bg-[#38BDF8]" style={{ width: `${pct}%` }} />
                  </div>
                </button>
                <div className="mt-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-100">{r.title || r.original_name}</p>
                    <p className="text-xs text-slate-400 tabular-nums">
                      {r.completed ? 'Completed' : `${formatDuration(r.position_seconds)} / ${formatDuration(dur)}`} ·{' '}
                      {formatDateTime(r.last_watched_at)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/library/history/${encodeURIComponent(r.file_id)}`, { method: 'DELETE' });
                      setRows((prev) => prev.filter((x) => x.id !== r.id));
                    }}
                    className="text-slate-500 hover:text-red-400"
                    aria-label="Remove history entry"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={clearConfirm}
        title="Clear watch history?"
        description="This removes all playback progress and resume points for your account."
        confirmLabel="Clear history"
        danger
        onConfirm={clearAll}
        onClose={() => setClearConfirm(false)}
      />
    </div>
  );
}
