import { useEffect, useState } from 'react';
import { Archive, File as FileIcon, FileText, Film, Image as ImageIcon, Music, Terminal, Tv } from 'lucide-react';
import { getScopedTicket } from '../lib/api';
import type { FileCategory } from '../types/vyntra';

interface MediaPosterProps {
  fileId: string;
  category: FileCategory;
  title: string;
  hasThumbnail?: boolean;
  aspect?: 'video' | 'square' | 'poster';
  className?: string;
}

export function MediaPoster({
  fileId,
  category,
  title,
  hasThumbnail = false,
  aspect = 'video',
  className = '',
}: MediaPosterProps) {
  const [imgUrl, setImgUrl] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    const shouldFetch = hasThumbnail || category === 'image';
    if (!shouldFetch) {
      setImgUrl('');
      return;
    }

    const purpose = hasThumbnail ? 'thumb' : 'stream';
    void getScopedTicket(fileId, purpose)
      .then((ticket) => {
        if (!active) return;
        const base = purpose === 'thumb' ? `/api/stream/thumb/${encodeURIComponent(fileId)}` : `/api/stream/direct/${encodeURIComponent(fileId)}`;
        setImgUrl(`${base}?ticket=${encodeURIComponent(ticket)}`);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [fileId, hasThumbnail, category]);

  const aspectClass =
    aspect === 'square' ? 'aspect-square' : aspect === 'poster' ? 'aspect-[2/3]' : 'aspect-video';

  const Icon =
    category === 'movie' || category === 'video'
      ? Film
      : category === 'tv'
      ? Tv
      : category === 'audio'
      ? Music
      : category === 'image'
      ? ImageIcon
      : category === 'pdf' || category === 'document'
      ? FileText
      : category === 'archive'
      ? Archive
      : category === 'software'
      ? Terminal
      : FileIcon;

  const toneClass =
    category === 'movie' || category === 'video'
      ? 'from-[#101c2d] to-[#0c121b]'
      : category === 'tv'
      ? 'from-[#141c2c] to-[#0d121a]'
      : category === 'audio'
      ? 'from-[#13222b] to-[#0d141c]'
      : category === 'image'
      ? 'from-[#18202c] to-[#0f141c]'
      : 'from-[#141923] to-[#0d1118]';

  return (
    <div
      className={`relative overflow-hidden rounded-lg bg-gradient-to-br ${toneClass} border border-white/[0.06] ${aspectClass} ${className}`}
    >
      {imgUrl && !failed ? (
        <img
          src={imgUrl}
          alt={title}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center">
          <Icon className="h-7 w-7 text-slate-500" strokeWidth={1.6} />
          <span className="line-clamp-2 text-[11px] font-medium text-slate-400">{title}</span>
        </div>
      )}
    </div>
  );
}
