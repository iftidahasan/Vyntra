import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  Maximize2,
  Pause,
  Play,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { downloadFileSecure, getScopedTicket } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import type { FileItem } from '../types/vyntra';

interface PhotoViewerModalProps {
  items: FileItem[];
  initialIndex: number;
  onClose: () => void;
}

export function PhotoViewerModal({ items, initialIndex, onClose }: PhotoViewerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(initialIndex);
  const [imgUrl, setImgUrl] = useState('');
  const [zoom, setZoom] = useState(1);
  const [showInfo, setShowInfo] = useState(false);
  const [slideshow, setSlideshow] = useState(false);
  const [speedSec, setSpeedSec] = useState(4);

  const current = items[index];

  useEffect(() => {
    if (!current) return;
    let active = true;
    setImgUrl('');
    setZoom(1);
    void getScopedTicket(current.id, 'stream').then((ticket) => {
      if (active) {
        setImgUrl(`/api/stream/direct/${encodeURIComponent(current.id)}?ticket=${encodeURIComponent(ticket)}`);
      }
    });
    return () => {
      active = false;
    };
  }, [current?.id]);

  useEffect(() => {
    if (!slideshow || items.length < 2) return;
    const timer = setInterval(() => {
      setIndex((i) => (i + 1) % items.length);
    }, speedSec * 1000);
    return () => clearInterval(timer);
  }, [slideshow, speedSec, items.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % items.length);
      else if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + items.length) % items.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items.length, onClose]);

  if (!current) return null;

  return (
    <div ref={containerRef} className="fixed inset-0 z-50 flex flex-col bg-[#06080B]/98" role="dialog" aria-modal="true">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3 md:px-6">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-slate-100">{current.title || current.original_name}</p>
          <p className="text-xs text-slate-400 tabular-nums">
            {index + 1} / {items.length}
            {current.width && current.height ? ` · ${current.width}×${current.height}` : ''}
            {` · ${formatBytes(current.size_bytes)}`}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setSlideshow((s) => !s)}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              slideshow ? 'bg-[#0284C7] text-white' : 'bg-white/5 text-slate-200 hover:bg-white/10'
            }`}
          >
            {slideshow ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">Slideshow</span>
          </button>
          <select
            value={speedSec}
            onChange={(e) => setSpeedSec(Number(e.target.value))}
            className="rounded-lg border border-white/10 bg-[#11161F] px-2 py-1.5 text-xs text-slate-200"
            aria-label="Slideshow speed"
          >
            <option value={2}>2s</option>
            <option value={4}>4s</option>
            <option value={6}>6s</option>
            <option value={10}>10s</option>
          </select>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
            className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
            className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowInfo((s) => !s)}
            className={`rounded-lg p-2 hover:bg-white/10 ${showInfo ? 'text-[#38BDF8]' : 'text-slate-300'}`}
            aria-label="Photo information"
          >
            <Info className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void downloadFileSecure(current.id, current.original_name)}
            className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Download original photo"
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (!document.fullscreenElement) void containerRef.current?.requestFullscreen();
              else void document.exitFullscreen();
            }}
            className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Fullscreen"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ml-1 rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Close photo viewer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main viewport */}
      <div className="relative flex flex-1 overflow-hidden">
        <div className="relative flex flex-1 items-center justify-center overflow-auto p-6">
          {items.length > 1 && (
            <button
              type="button"
              onClick={() => setIndex((i) => (i - 1 + items.length) % items.length)}
              className="absolute left-4 z-10 rounded-full bg-black/60 p-2.5 text-white hover:bg-black/80"
              aria-label="Previous photo"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}

          {imgUrl ? (
            <img
              src={imgUrl}
              alt={current.original_name}
              referrerPolicy="no-referrer"
              style={{ transform: `scale(${zoom})` }}
              className="max-h-full max-w-full rounded object-contain transition-transform duration-200"
            />
          ) : (
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-white/20 border-t-[#38BDF8]" />
          )}

          {items.length > 1 && (
            <button
              type="button"
              onClick={() => setIndex((i) => (i + 1) % items.length)}
              className="absolute right-4 z-10 rounded-full bg-black/60 p-2.5 text-white hover:bg-black/80"
              aria-label="Next photo"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}
        </div>

        {showInfo && (
          <aside className="w-72 shrink-0 border-l border-white/[0.08] bg-[#11161F] p-5 text-sm">
            <h3 className="font-semibold text-slate-100">Image details</h3>
            <dl className="mt-4 space-y-3 text-xs">
              <div>
                <dt className="text-slate-400">Filename</dt>
                <dd className="mt-0.5 break-all text-slate-100">{current.original_name}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Dimensions</dt>
                <dd className="mt-0.5 font-mono text-slate-100 tabular-nums">
                  {current.width && current.height ? `${current.width} × ${current.height} px` : 'N/A'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Format</dt>
                <dd className="mt-0.5 font-mono text-slate-100">{current.mime_type}</dd>
              </div>
              <div>
                <dt className="text-slate-400">File size</dt>
                <dd className="mt-0.5 font-mono text-slate-100 tabular-nums">{formatBytes(current.size_bytes)}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Uploaded</dt>
                <dd className="mt-0.5 text-slate-100">{formatDateTime(current.created_at)}</dd>
              </div>
              {current.date_taken && (
                <div>
                  <dt className="text-slate-400">Date captured</dt>
                  <dd className="mt-0.5 text-slate-100">{formatDateTime(current.date_taken)}</dd>
                </div>
              )}
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
}
