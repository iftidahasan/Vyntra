import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Settings2,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch, getScopedTicket } from '../lib/api';
import { formatDuration } from '../lib/format';
import type { FileItem } from '../types/vyntra';
import { useToast } from './Toast';

interface VideoPlayerModalProps {
  fileId: string;
  onClose: () => void;
  nextItem?: FileItem | null;
  onPlayNext?: (item: FileItem) => void;
}

export function VideoPlayerModal({ fileId, onClose, nextItem, onPlayNext }: VideoPlayerModalProps) {
  const { notify } = useToast();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSavedRef = useRef(0);

  const [details, setDetails] = useState<FileItem | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [subtitleUrls, setSubtitleUrls] = useState<Array<{ id: string; label: string; language: string; url: string }>>([]);
  const [activeSubId, setActiveSubId] = useState<string>('off');
  const [activeQuality, setActiveQuality] = useState<string>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSubs, setShowSubs] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [resumeBanner, setResumeBanner] = useState<number | null>(null);
  const [transcodeBusy, setTranscodeBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveProgress = useCallback(
    async (pos: number, dur: number, force = false) => {
      if (!fileId || !Number.isFinite(pos) || pos < 1) return;
      if (!force && Math.abs(pos - lastSavedRef.current) < 8) return;
      lastSavedRef.current = pos;
      try {
        await apiFetch('/api/library/history', {
          method: 'POST',
          body: JSON.stringify({ fileId, positionSeconds: pos, durationSeconds: dur }),
        });
      } catch {
        // silent
      }
    },
    [fileId]
  );

  // Load details + direct stream ticket + subtitle tickets
  useEffect(() => {
    let active = true;
    setDetails(null);
    setStreamUrl('');
    setSubtitleUrls([]);
    setActiveSubId('off');
    setActiveQuality('original');
    setErrorMsg('');
    setResumeBanner(null);

    void (async () => {
      try {
        const [detailRes, streamTicket] = await Promise.all([
          apiFetch<{ file: FileItem & { watchHistory?: { position_seconds: number; completed: number } | null } }>(
            `/api/files/${encodeURIComponent(fileId)}`
          ),
          getScopedTicket(fileId, 'stream'),
        ]);
        if (!active) return;
        setDetails(detailRes.file);
        setStreamUrl(`/api/stream/direct/${encodeURIComponent(fileId)}?ticket=${encodeURIComponent(streamTicket)}`);

        const wh = detailRes.file.watchHistory;
        if (wh && wh.completed === 0 && wh.position_seconds > 5) {
          setResumeBanner(wh.position_seconds);
        }

        const extSubs = detailRes.file.externalSubtitles || [];
        const loadedSubs = await Promise.all(
          extSubs.map(async (sub) => {
            const st = await getScopedTicket(sub.id, 'subtitle');
            return {
              id: sub.id,
              label: sub.label,
              language: sub.language,
              url: `/api/stream/subtitle/${encodeURIComponent(sub.id)}?ticket=${encodeURIComponent(st)}`,
            };
          })
        );
        if (active) setSubtitleUrls(loadedSubs);
      } catch (err) {
        if (active) setErrorMsg(err instanceof Error ? err.message : 'Unable to load video stream.');
      }
    })();

    return () => {
      active = false;
      void apiFetch('/api/stream/end', { method: 'POST', body: JSON.stringify({ fileId }) }).catch(() => {});
    };
  }, [fileId]);

  // Activate selected HTML5 text track
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    for (let i = 0; i < v.textTracks.length; i++) {
      const track = v.textTracks[i];
      track.mode = track.id === activeSubId ? 'showing' : 'disabled';
    }
  }, [activeSubId, subtitleUrls]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const v = videoRef.current;
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          void document.exitFullscreen();
        } else {
          if (v) void saveProgress(v.currentTime, v.duration || 0, true);
          onClose();
        }
        return;
      }
      if (!v) return;
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (v.paused) void v.play();
        else v.pause();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        v.currentTime = Math.min(v.duration || 0, v.currentTime + 10);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nv = Math.min(1, volume + 0.1);
        setVolume(nv);
        v.volume = nv;
        setMuted(false);
        v.muted = false;
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nv = Math.max(0, volume - 0.1);
        setVolume(nv);
        v.volume = nv;
      } else if (e.key.toLowerCase() === 'm') {
        setMuted((prev) => {
          v.muted = !prev;
          return !prev;
        });
      } else if (e.key.toLowerCase() === 'f') {
        if (!document.fullscreenElement) void containerRef.current?.requestFullscreen();
        else void document.exitFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saveProgress, volume]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const revealControls = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (isPlaying && !showSettings && !showSubs) setControlsVisible(false);
    }, 2800);
  };

  const handleClose = () => {
    const v = videoRef.current;
    if (v) void saveProgress(v.currentTime, v.duration || 0, true);
    onClose();
  };

  const switchQuality = async (profileOrOriginal: string) => {
    const v = videoRef.current;
    const savedPos = v ? v.currentTime : 0;
    if (profileOrOriginal === 'original') {
      const ticket = await getScopedTicket(fileId, 'stream');
      setStreamUrl(`/api/stream/direct/${encodeURIComponent(fileId)}?ticket=${encodeURIComponent(ticket)}`);
      setActiveQuality('original');
    } else {
      const completed = (details?.transcodes || []).find((t) => t.id === profileOrOriginal && t.status === 'completed');
      if (!completed) return;
      const ticket = await getScopedTicket(completed.id, 'hls');
      setStreamUrl(`/api/stream/hls/${encodeURIComponent(completed.id)}/master.m3u8?ticket=${encodeURIComponent(ticket)}`);
      setActiveQuality(completed.id);
    }
    setTimeout(() => {
      if (videoRef.current && savedPos > 1) {
        videoRef.current.currentTime = savedPos;
      }
    }, 250);
    setShowSettings(false);
  };

  const startOptionalTranscode = async (profile: '480p' | '720p' | '1080p') => {
    setTranscodeBusy(true);
    try {
      await apiFetch('/api/stream/transcode', {
        method: 'POST',
        body: JSON.stringify({ fileId, profile }),
      });
      notify(`Started optional ${profile} HLS transcoding job.`, 'success');
      const detailRes = await apiFetch<{ file: FileItem }>(`/api/files/${encodeURIComponent(fileId)}`);
      setDetails(detailRes.file);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to start transcode.', 'error');
    } finally {
      setTranscodeBusy(false);
    }
  };

  const handlePip = async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      notify('Picture-in-Picture is unavailable in this browser.', 'info');
    }
  };

  const completedHlsJobs = (details?.transcodes || []).filter((t) => t.status === 'completed' && t.profile !== 'audio_mp3');
  const realAudioTracks = details?.audioTracks || [];
  const realEmbeddedSubs = details?.embeddedSubtitleTracks || [];

  return (
    <div
      ref={containerRef}
      onMouseMove={revealControls}
      className="fixed inset-0 z-50 flex flex-col bg-black"
      role="dialog"
      aria-modal="true"
    >
      {/* Top Bar */}
      <div
        className={`absolute left-0 right-0 top-0 z-20 flex items-center justify-between gap-4 bg-gradient-to-b from-black/80 to-transparent px-5 py-4 transition-opacity duration-200 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-white">
            {details?.title || details?.original_name || 'Loading...'}
          </h2>
          <p className="truncate text-xs text-slate-300">
            {activeQuality === 'original' ? 'Direct original quality' : 'Adaptive HLS stream'}
            {details?.width && details?.height ? ` · ${details.width}×${details.height}` : ''}
            {details?.video_codec ? ` · ${details.video_codec.toUpperCase()}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {nextItem && onPlayNext && (
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) void saveProgress(videoRef.current.currentTime, videoRef.current.duration || 0, true);
                onPlayNext(nextItem);
              }}
              className="flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
            >
              <SkipForward className="h-3.5 w-3.5" />
              Next
            </button>
          )}
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg bg-white/10 p-2 text-white hover:bg-white/20"
            aria-label="Close video player"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Video Surface */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        {errorMsg ? (
          <div className="max-w-md rounded-xl border border-red-500/30 bg-[#1B1214] p-6 text-center">
            <p className="text-sm font-medium text-red-200">{errorMsg}</p>
            <button
              type="button"
              onClick={handleClose}
              className="mt-4 rounded-lg bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/20"
            >
              Close
            </button>
          </div>
        ) : streamUrl ? (
          <video
            ref={videoRef}
            src={streamUrl}
            playsInline
            autoPlay
            crossOrigin="anonymous"
            onClick={() => {
              const v = videoRef.current;
              if (!v) return;
              if (v.paused) void v.play();
              else v.pause();
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={(e) => {
              setIsPlaying(false);
              const v = e.target as HTMLVideoElement;
              void saveProgress(v.currentTime, v.duration || 0, true);
            }}
            onTimeUpdate={(e) => {
              const v = e.target as HTMLVideoElement;
              setCurrentTime(v.currentTime);
              void saveProgress(v.currentTime, v.duration || 0, false);
            }}
            onLoadedMetadata={(e) => {
              const v = e.target as HTMLVideoElement;
              setDuration(v.duration || 0);
              v.volume = volume;
              v.muted = muted;
              v.playbackRate = speed;
            }}
            onEnded={(e) => {
              const v = e.target as HTMLVideoElement;
              void saveProgress(v.duration || v.currentTime, v.duration || 0, true);
              if (nextItem && onPlayNext) onPlayNext(nextItem);
            }}
            onError={() => {
              setErrorMsg(
                'Your browser cannot natively decode this container/codec in Direct mode. Try downloading the original or starting an optional HLS transcode.'
              );
            }}
            className="max-h-full max-w-full object-contain"
          >
            {subtitleUrls.map((s) => (
              <track key={s.id} id={s.id} kind="subtitles" src={s.url} srcLang={s.language} label={s.label} />
            ))}
          </video>
        ) : (
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-[#38BDF8]" />
        )}

        {/* Resume prompt */}
        {resumeBanner !== null && (
          <div className="absolute bottom-24 left-5 z-20 flex items-center gap-3 rounded-lg border border-white/15 bg-[#11161F]/95 px-4 py-2.5 text-xs text-slate-100 shadow-xl">
            <span>Resume from {formatDuration(resumeBanner)}?</span>
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) videoRef.current.currentTime = resumeBanner;
                setResumeBanner(null);
              }}
              className="rounded bg-[#0284C7] px-2.5 py-1 font-medium text-white hover:bg-[#0EA5E9]"
            >
              Resume
            </button>
            <button
              type="button"
              onClick={() => setResumeBanner(null)}
              className="text-slate-400 hover:text-white"
            >
              Start over
            </button>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div
        className={`absolute bottom-0 left-0 right-0 z-20 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-5 pb-4 pt-8 transition-opacity duration-200 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="flex items-center gap-3 text-xs text-slate-300 tabular-nums">
          <span className="w-12">{formatDuration(currentTime)}</span>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.25}
            value={Math.min(currentTime, duration || 1)}
            onChange={(e) => {
              const t = Number(e.target.value);
              if (videoRef.current) videoRef.current.currentTime = t;
              setCurrentTime(t);
            }}
            className="vyntra-range flex-1"
            aria-label="Seek video"
          />
          <span className="w-12 text-right">{formatDuration(duration)}</span>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                if (!v) return;
                if (v.paused) void v.play();
                else v.pause();
              }}
              className="rounded-lg p-1.5 text-white hover:bg-white/10"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
            </button>

            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                setMuted((m) => {
                  if (v) v.muted = !m;
                  return !m;
                });
              }}
              className="rounded-lg p-1.5 text-white hover:bg-white/10"
              aria-label="Toggle mute"
            >
              {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const nv = Number(e.target.value);
                setVolume(nv);
                setMuted(nv === 0);
                if (videoRef.current) {
                  videoRef.current.volume = nv;
                  videoRef.current.muted = nv === 0;
                }
              }}
              className="vyntra-range w-20"
              aria-label="Volume"
            />
          </div>

          <div className="relative flex items-center gap-2">
            {/* Subtitles menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowSubs((s) => !s);
                  setShowSettings(false);
                }}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs hover:bg-white/10 ${
                  activeSubId !== 'off' ? 'text-[#38BDF8]' : 'text-slate-200'
                }`}
                aria-label="Subtitles"
              >
                <Subtitles className="h-4 w-4" />
                <span className="hidden sm:inline">Subtitles</span>
              </button>
              {showSubs && (
                <div className="absolute bottom-10 right-0 w-60 rounded-xl border border-white/15 bg-[#11161F] p-2 shadow-2xl">
                  <p className="px-2 py-1 text-[11px] font-semibold text-slate-400">External subtitles</p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSubId('off');
                      setShowSubs(false);
                    }}
                    className={`w-full rounded-lg px-2 py-1.5 text-left text-xs ${
                      activeSubId === 'off' ? 'bg-white/10 text-[#38BDF8]' : 'text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    Off
                  </button>
                  {subtitleUrls.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setActiveSubId(s.id);
                        setShowSubs(false);
                      }}
                      className={`w-full rounded-lg px-2 py-1.5 text-left text-xs ${
                        activeSubId === s.id ? 'bg-white/10 text-[#38BDF8]' : 'text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      {s.label} ({s.language})
                    </button>
                  ))}
                  {subtitleUrls.length === 0 && (
                    <p className="px-2 py-1.5 text-[11px] text-slate-500">
                      No external SRT/VTT files attached. Upload one from the file details panel.
                    </p>
                  )}
                  {realEmbeddedSubs.length > 0 && (
                    <>
                      <p className="mt-2 border-t border-white/[0.08] px-2 pt-2 text-[11px] font-semibold text-slate-400">
                        Embedded tracks detected
                      </p>
                      {realEmbeddedSubs.map((t) => (
                        <p key={t.streamIndex} className="px-2 py-1 text-[11px] text-slate-400">
                          {t.title} · {t.language} · {t.codec}
                        </p>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Settings (speed, quality, audio tracks) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowSettings((s) => !s);
                  setShowSubs(false);
                }}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                aria-label="Player settings"
              >
                <Settings2 className="h-4 w-4" />
                <span className="hidden sm:inline">{speed}×</span>
              </button>
              {showSettings && (
                <div className="absolute bottom-10 right-0 w-64 rounded-xl border border-white/15 bg-[#11161F] p-3 shadow-2xl">
                  <p className="text-[11px] font-semibold text-slate-400">Playback speed</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {[0.5, 0.75, 1, 1.25, 1.5, 2].map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => {
                          setSpeed(sp);
                          if (videoRef.current) videoRef.current.playbackRate = sp;
                        }}
                        className={`rounded px-2 py-1 text-xs tabular-nums ${
                          speed === sp ? 'bg-[#0284C7] text-white' : 'bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        {sp}×
                      </button>
                    ))}
                  </div>

                  <p className="mt-3 border-t border-white/[0.08] pt-2.5 text-[11px] font-semibold text-slate-400">
                    Stream quality
                  </p>
                  <div className="mt-1 space-y-1">
                    <button
                      type="button"
                      onClick={() => void switchQuality('original')}
                      className={`w-full rounded-lg px-2 py-1.5 text-left text-xs ${
                        activeQuality === 'original' ? 'bg-white/10 text-[#38BDF8]' : 'text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      Original (Direct)
                    </button>
                    {completedHlsJobs.map((j) => (
                      <button
                        key={j.id}
                        type="button"
                        onClick={() => void switchQuality(j.id)}
                        className={`w-full rounded-lg px-2 py-1.5 text-left text-xs ${
                          activeQuality === j.id ? 'bg-white/10 text-[#38BDF8]' : 'text-slate-200 hover:bg-white/5'
                        }`}
                      >
                        HLS {j.profile} ({j.encoder})
                      </button>
                    ))}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(['480p', '720p', '1080p'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        disabled={transcodeBusy}
                        onClick={() => void startOptionalTranscode(p)}
                        className="rounded border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/5 disabled:opacity-50"
                      >
                        Transcode {p}
                      </button>
                    ))}
                  </div>

                  {realAudioTracks.length > 0 && (
                    <div className="mt-3 border-t border-white/[0.08] pt-2.5">
                      <p className="text-[11px] font-semibold text-slate-400">Audio tracks (source)</p>
                      <div className="mt-1 space-y-1">
                        {realAudioTracks.map((a) => (
                          <p key={a.streamIndex} className="text-[11px] text-slate-300">
                            {a.title} · {a.language} · {a.codec}
                            {a.channels ? ` · ${a.channels}ch` : ''}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={() => void handlePip()}
                className="rounded-lg p-1.5 text-slate-200 hover:bg-white/10"
                aria-label="Picture in Picture"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (!document.fullscreenElement) void containerRef.current?.requestFullscreen();
                else void document.exitFullscreen();
              }}
              className="rounded-lg p-1.5 text-slate-200 hover:bg-white/10"
              aria-label="Toggle fullscreen"
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
