import { useState } from 'react';
import {
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { formatDuration } from '../lib/format';
import { MediaPoster } from './MediaPoster';

export function AudioBar() {
  const {
    queue,
    currentTrack,
    currentIndex,
    isPlaying,
    currentTime,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    playTrack,
    togglePlay,
    next,
    previous,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    removeFromQueue,
    closePlayer,
  } = useAudioPlayer();
  const [showQueue, setShowQueue] = useState(false);

  if (!currentTrack) return null;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-white/[0.08] bg-[#0E131B]/95 backdrop-blur-md">
      {showQueue && (
        <div className="border-b border-white/[0.08] bg-[#11161F] px-4 py-3 md:px-6">
          <div className="mx-auto max-w-4xl">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-200">Playback queue ({queue.length})</h4>
              <button type="button" onClick={() => setShowQueue(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-44 divide-y divide-white/[0.06] overflow-y-auto">
              {queue.map((track, idx) => (
                <div key={`${track.id}-${idx}`} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => playTrack(track, queue)}
                    className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                      idx === currentIndex ? 'text-[#38BDF8] font-medium' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <span className="w-5 tabular-nums text-slate-500">{idx + 1}</span>
                    <span className="truncate">{track.title || track.original_name}</span>
                    {track.artist && <span className="truncate text-slate-500">· {track.artist}</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeFromQueue(idx)}
                    className="text-slate-500 hover:text-red-400"
                    aria-label="Remove from queue"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 md:flex-nowrap md:px-6">
        {/* Track info */}
        <div className="flex min-w-0 flex-1 items-center gap-3 md:max-w-[280px]">
          <MediaPoster
            fileId={currentTrack.id}
            category="audio"
            title={currentTrack.title || currentTrack.original_name}
            hasThumbnail={Boolean(currentTrack.thumbnail_key || currentTrack.cover_key)}
            aspect="square"
            className="h-11 w-11 shrink-0"
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-slate-100">{currentTrack.title || currentTrack.original_name}</p>
            <p className="truncate text-xs text-slate-400">
              {currentTrack.artist || 'Unknown artist'}
              {currentTrack.album ? ` · ${currentTrack.album}` : ''}
            </p>
          </div>
        </div>

        {/* Transport & scrubber */}
        <div className="flex w-full flex-col items-center gap-1 md:max-w-xl md:flex-1">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={toggleShuffle}
              className={`transition-colors ${shuffle ? 'text-[#38BDF8]' : 'text-slate-400 hover:text-white'}`}
              aria-label="Shuffle"
            >
              <Shuffle className="h-4 w-4" />
            </button>
            <button type="button" onClick={previous} className="text-slate-200 hover:text-white" aria-label="Previous track">
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-[#0A0D12] hover:bg-white"
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
            </button>
            <button type="button" onClick={next} className="text-slate-200 hover:text-white" aria-label="Next track">
              <SkipForward className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={cycleRepeat}
              className={`transition-colors ${repeat !== 'off' ? 'text-[#38BDF8]' : 'text-slate-400 hover:text-white'}`}
              aria-label="Repeat mode"
            >
              {repeat === 'one' ? <Repeat1 className="h-4 w-4" /> : <Repeat className="h-4 w-4" />}
            </button>
          </div>
          <div className="flex w-full items-center gap-2 text-[11px] text-slate-400 tabular-nums">
            <span className="w-10 text-right">{formatDuration(currentTime)}</span>
            <input
              type="range"
              min={0}
              max={duration || 1}
              step={0.5}
              value={Math.min(currentTime, duration || 1)}
              onChange={(e) => seek(Number(e.target.value))}
              className="vyntra-range flex-1"
              aria-label="Seek audio"
            />
            <span className="w-10">{formatDuration(duration)}</span>
          </div>
        </div>

        {/* Volume & queue */}
        <div className="hidden items-center gap-3 md:flex">
          <button
            type="button"
            onClick={() => setShowQueue((s) => !s)}
            className={`text-slate-400 hover:text-white ${showQueue ? 'text-[#38BDF8]' : ''}`}
            aria-label="Toggle queue"
          >
            <ListMusic className="h-4 w-4" />
          </button>
          <button type="button" onClick={toggleMute} className="text-slate-400 hover:text-white" aria-label="Toggle mute">
            {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            className="vyntra-range w-20"
            aria-label="Volume"
          />
          <button type="button" onClick={closePlayer} className="ml-1 text-slate-400 hover:text-white" aria-label="Close audio player">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
