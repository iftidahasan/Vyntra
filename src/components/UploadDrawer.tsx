import { CheckCircle2, ChevronDown, ChevronUp, X, AlertCircle } from 'lucide-react';
import { useUploads } from '../context/UploadContext';
import { formatBytes } from '../lib/format';
import { ProgressBar } from './MiniChart';

export function UploadDrawer() {
  const { tasks, drawerOpen, setDrawerOpen, cancelUpload, clearFinished } = useUploads();
  if (tasks.length === 0) return null;

  const activeCount = tasks.filter((t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'completing').length;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-white/10 bg-[#11161F] shadow-2xl">
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-2.5">
        <button
          type="button"
          onClick={() => setDrawerOpen(!drawerOpen)}
          className="flex items-center gap-2 text-xs font-semibold text-slate-100"
        >
          <span>{activeCount > 0 ? `Uploading ${activeCount} file${activeCount > 1 ? 's' : ''}` : `${tasks.length} upload${tasks.length > 1 ? 's' : ''}`}</span>
          {drawerOpen ? <ChevronDown className="h-3.5 w-3.5 text-slate-400" /> : <ChevronUp className="h-3.5 w-3.5 text-slate-400" />}
        </button>
        <div className="flex items-center gap-2">
          {activeCount === 0 && (
            <button
              type="button"
              onClick={clearFinished}
              className="text-[11px] font-medium text-slate-400 hover:text-slate-100"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            className="text-slate-400 hover:text-slate-100"
            aria-label="Minimize upload drawer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {drawerOpen && (
        <div className="max-h-64 divide-y divide-white/[0.06] overflow-y-auto">
          {tasks.map((task) => (
            <div key={task.localId} className="px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-slate-200">{task.filename}</span>
                {task.status === 'uploading' || task.status === 'queued' ? (
                  <button
                    type="button"
                    onClick={() => void cancelUpload(task.localId)}
                    className="text-[11px] text-slate-400 hover:text-red-400 shrink-0"
                  >
                    Cancel
                  </button>
                ) : task.status === 'completed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                <span>
                  {formatBytes(task.uploadedBytes)} / {formatBytes(task.totalBytes)}
                </span>
                <span>
                  {task.status === 'completing'
                    ? 'Finalizing...'
                    : task.status === 'completed'
                    ? 'Done'
                    : task.status === 'cancelled'
                    ? 'Cancelled'
                    : task.status === 'failed'
                    ? 'Failed'
                    : `${task.progressPct}%`}
                </span>
              </div>
              {(task.status === 'uploading' || task.status === 'completing' || task.status === 'queued') && (
                <div className="mt-1.5">
                  <ProgressBar pct={task.progressPct} />
                </div>
              )}
              {task.error && <p className="mt-1 text-[11px] text-red-400">{task.error}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
