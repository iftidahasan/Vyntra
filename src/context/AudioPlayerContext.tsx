import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getScopedTicket } from '../lib/api';
import type { FileItem } from '../types/vyntra';

type RepeatMode = 'off' | 'all' | 'one';

interface AudioPlayerContextValue {
  queue: FileItem[];
  currentTrack: FileItem | null;
  currentIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  playTrack: (track: FileItem, newQueue?: FileItem[]) => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  enqueue: (track: FileItem) => void;
  removeFromQueue: (index: number) => void;
  closePlayer: () => void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue | null>(null);

export function AudioPlayerProvider({ children }: { children: React.ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<FileItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [streamUrl, setStreamUrl] = useState<string>('');

  const currentTrack = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  useEffect(() => {
    let active = true;
    if (!currentTrack) {
      setStreamUrl('');
      return;
    }
    void getScopedTicket(currentTrack.id, 'stream').then((ticket) => {
      if (!active) return;
      setStreamUrl(`/api/stream/direct/${encodeURIComponent(currentTrack.id)}?ticket=${encodeURIComponent(ticket)}`);
    });
    return () => {
      active = false;
    };
  }, [currentTrack?.id]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !streamUrl) return;
    el.src = streamUrl;
    el.volume = muted ? 0 : volume;
    void el.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
  }, [streamUrl]);

  const next = useCallback(() => {
    if (queue.length === 0) return;
    if (repeat === 'one') {
      const el = audioRef.current;
      if (el) {
        el.currentTime = 0;
        void el.play();
      }
      return;
    }
    if (shuffle && queue.length > 1) {
      let rand = Math.floor(Math.random() * queue.length);
      if (rand === currentIndex) rand = (rand + 1) % queue.length;
      setCurrentIndex(rand);
      return;
    }
    if (currentIndex + 1 < queue.length) {
      setCurrentIndex(currentIndex + 1);
    } else if (repeat === 'all') {
      setCurrentIndex(0);
    } else {
      setIsPlaying(false);
    }
  }, [queue.length, repeat, shuffle, currentIndex]);

  const previous = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      return;
    }
    if (queue.length === 0) return;
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1);
    else setCurrentIndex(queue.length - 1);
  }, [queue.length, currentIndex]);

  const playTrack = useCallback((track: FileItem, newQueue?: FileItem[]) => {
    if (newQueue && newQueue.length > 0) {
      setQueue(newQueue);
      const idx = newQueue.findIndex((t) => t.id === track.id);
      setCurrentIndex(idx >= 0 ? idx : 0);
    } else {
      setQueue((prev) => {
        const existing = prev.findIndex((t) => t.id === track.id);
        if (existing >= 0) {
          setCurrentIndex(existing);
          return prev;
        }
        setCurrentIndex(prev.length);
        return [...prev, track];
      });
    }
  }, []);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    if (el.paused) {
      void el.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      el.pause();
      setIsPlaying(false);
    }
  }, [currentTrack]);

  const seek = useCallback((seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = seconds;
    setCurrentTime(seconds);
  }, []);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setVolumeState(clamped);
    setMuted(clamped === 0);
    if (audioRef.current) audioRef.current.volume = clamped;
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      const nextMuted = !m;
      if (audioRef.current) audioRef.current.volume = nextMuted ? 0 : volume;
      return nextMuted;
    });
  }, [volume]);

  const enqueue = useCallback((track: FileItem) => {
    setQueue((prev) => (prev.some((t) => t.id === track.id) ? prev : [...prev, track]));
  }, []);

  const removeFromQueue = useCallback((idx: number) => {
    setQueue((prev) => {
      const nextQ = prev.filter((_, i) => i !== idx);
      setCurrentIndex((ci) => {
        if (nextQ.length === 0) return -1;
        if (idx < ci) return ci - 1;
        if (idx === ci) return Math.min(ci, nextQ.length - 1);
        return ci;
      });
      return nextQ;
    });
  }, []);

  const closePlayer = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setQueue([]);
    setCurrentIndex(-1);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title || currentTrack.original_name,
      artist: currentTrack.artist || 'Vyntra Music',
      album: currentTrack.album || '',
    });
    navigator.mediaSession.setActionHandler('play', togglePlay);
    navigator.mediaSession.setActionHandler('pause', togglePlay);
    navigator.mediaSession.setActionHandler('nexttrack', next);
    navigator.mediaSession.setActionHandler('previoustrack', previous);
  }, [currentTrack, togglePlay, next, previous]);

  return (
    <AudioPlayerContext.Provider
      value={{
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
        toggleShuffle: () => setShuffle((s) => !s),
        cycleRepeat: () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
        enqueue,
        removeFromQueue,
        closePlayer,
      }}
    >
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrentTime((e.target as HTMLAudioElement).currentTime)}
        onLoadedMetadata={(e) => setDuration((e.target as HTMLAudioElement).duration || 0)}
        onEnded={next}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
      {children}
    </AudioPlayerContext.Provider>
  );
}

export function useAudioPlayer(): AudioPlayerContextValue {
  const ctx = useContext(AudioPlayerContext);
  if (!ctx) throw new Error('useAudioPlayer must be used inside AudioPlayerProvider');
  return ctx;
}
