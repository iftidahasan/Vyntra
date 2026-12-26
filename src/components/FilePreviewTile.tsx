import { useEffect, useState } from 'react';
import { Music, Play } from 'lucide-react';
import { getScopedTicket } from '../lib/api';
import type { FileCategory } from '../types/vyntra';

const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.tgz', '.zst']);
const CODE_EXTS = new Set([
  '.py',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.html',
  '.css',
  '.scss',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.sh',
  '.rs',
  '.go',
  '.java',
  '.c',
  '.cpp',
  '.h',
  '.sql',
]);
const DB_EXTS = new Set(['.db', '.sqlite', '.sqlite3']);
const SHEET_EXTS = new Set(['.csv', '.xls', '.xlsx', '.ods']);

function getExt(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
}

function getBadgeLabel(filename: string, category?: FileCategory | string): string {
  const ext = getExt(filename).replace('.', '').toUpperCase();
  if (ext && ext.length <= 4) return ext;
  if (ext.length > 4) return ext.slice(0, 4);
  if (category === 'archive') return 'ZIP';
  if (category === 'pdf') return 'PDF';
  if (category === 'document') return 'DOC';
  if (category === 'audio') return 'AUDIO';
  if (category === 'software') return 'APP';
  return 'FILE';
}

export function LayeredFolderIcon({ className = 'h-16 w-20' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 88 72"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Back tab */}
      <path
        d="M4 15C4 10.5817 7.58172 7 12 7H31.5C34.2 7 36.7 8.3 38.2 10.5L40.6 14H76C80.4183 14 84 17.5817 84 22V58C84 62.4183 80.4183 66 76 66H12C7.58172 66 4 62.4183 4 58V15Z"
        fill="#4FA6E8"
      />
      {/* Subtle peeking white document sheet */}
      <rect x="10" y="16" width="68" height="22" rx="4" fill="#EFF6FF" fillOpacity="0.92" />
      {/* Front folder body */}
      <path
        d="M4 25C4 21.134 7.13401 18 11 18H77C80.866 18 84 21.134 84 25V58C84 62.4183 80.4183 66 76 66H12C7.58172 66 4 62.4183 4 58V25Z"
        fill="url(#vyntra-folder-grad)"
      />
      <path
        d="M11 18.5H77C80.5899 18.5 83.5 21.4101 83.5 25V26H4.5V25C4.5 21.4101 7.41015 18.5 11 18.5Z"
        fill="#BAE6FD"
        fillOpacity="0.45"
      />
      <defs>
        <linearGradient id="vyntra-folder-grad" x1="44" y1="18" x2="44" y2="66" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7DD3FC" />
          <stop offset="1" stopColor="#38A1E5" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function DocSheetIcon({
  filename,
  category,
  className = 'h-20 w-16',
}: {
  filename: string;
  category?: FileCategory | string;
  className?: string;
}) {
  const ext = getExt(filename);
  const label = getBadgeLabel(filename, category);
  const isArchive = category === 'archive' || ARCHIVE_EXTS.has(ext);
  const isCode = CODE_EXTS.has(ext);
  const isDb = DB_EXTS.has(ext);
  const isSheet = SHEET_EXTS.has(ext);
  const isPdf = category === 'pdf' || ext === '.pdf';
  const isAudio = category === 'audio';

  const accentColor = isPdf
    ? '#E11D48'
    : isSheet
    ? '#059669'
    : isDb
    ? '#0891B2'
    : isCode
    ? '#0284C7'
    : isArchive
    ? '#64748B'
    : '#475569';

  return (
    <svg
      viewBox="0 0 64 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Crisp white dog-eared paper sheet */}
      <path
        d="M8 2H42L58 18V74C58 76.2091 56.2091 78 54 78H8C5.79086 78 4 76.2091 4 74V6C4 3.79086 5.79086 2 8 2Z"
        fill="#F4F4F5"
      />
      {/* Corner fold shadow */}
      <path d="M42 2L58 18H46C43.7909 18 42 16.2091 42 14V2Z" fill="#D4D4D8" />
      {/* Border highlight */}
      <path
        d="M8 2.5H41.7929L57.5 18.2071V74C57.5 75.933 55.933 77.5 54 77.5H8C6.067 77.5 4.5 75.933 4.5 74V6C4.5 4.067 6.067 2.5 8 2.5Z"
        stroke="#000000"
        strokeOpacity="0.12"
      />

      {/* Archive zipper motif */}
      {isArchive && (
        <g opacity="0.65">
          <rect x="27" y="4" width="3" height="22" rx="1.5" fill="#71717A" />
          <rect x="24" y="10" width="9" height="2.4" rx="1" fill="#A1A1AA" />
          <rect x="24" y="15" width="9" height="2.4" rx="1" fill="#A1A1AA" />
          <rect x="24" y="20" width="9" height="2.4" rx="1" fill="#A1A1AA" />
          <rect x="25" y="26" width="7" height="10" rx="2" fill="#94A3B8" />
          <circle cx="28.5" cy="31" r="1.4" fill="#F4F4F5" />
        </g>
      )}

      {/* Code / document lines */}
      {!isArchive && !isDb && !isAudio && (
        <g opacity="0.8">
          <rect x="13" y="22" width="26" height="3" rx="1.5" fill={accentColor} fillOpacity="0.7" />
          <rect x="13" y="29" width="36" height="2.5" rx="1.25" fill="#A1A1AA" fillOpacity="0.7" />
          <rect x="13" y="35" width="31" height="2.5" rx="1.25" fill="#A1A1AA" fillOpacity="0.6" />
          <rect x="13" y="41" width="34" height="2.5" rx="1.25" fill="#A1A1AA" fillOpacity="0.55" />
          <rect x="13" y="47" width="22" height="2.5" rx="1.25" fill="#A1A1AA" fillOpacity="0.5" />
        </g>
      )}

      {/* Database stacked cylinders */}
      {isDb && (
        <g opacity="0.8">
          <ellipse cx="31" cy="27" rx="13" ry="4.5" fill="#0891B2" fillOpacity="0.28" stroke="#0891B2" strokeWidth="1.8" />
          <path d="M18 27V36C18 38.5 23.8 40.5 31 40.5C38.2 40.5 44 38.5 44 36V27" stroke="#0891B2" strokeWidth="1.8" />
          <path d="M18 36V45C18 47.5 23.8 49.5 31 49.5C38.2 49.5 44 47.5 44 45V36" stroke="#0891B2" strokeWidth="1.8" />
        </g>
      )}

      {/* Extension badge at bottom */}
      <text
        x="31"
        y="68"
        textAnchor="middle"
        fill={isArchive ? '#71717A' : accentColor}
        fontSize="11"
        fontWeight="700"
        fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
        letterSpacing="0.06em"
      >
        {label}
      </text>
    </svg>
  );
}

export function FilePreviewTile({
  fileId,
  filename,
  category,
  hasThumbnail = false,
  showPreview = true,
  boxClass = 'h-24 w-24',
  docClass = 'h-20 w-16',
  compact = false,
}: {
  fileId: string;
  filename: string;
  category: FileCategory;
  hasThumbnail?: boolean;
  showPreview?: boolean;
  boxClass?: string;
  docClass?: string;
  compact?: boolean;
}) {
  const [imgUrl, setImgUrl] = useState('');
  const [failed, setFailed] = useState(false);

  const isVideo = category === 'movie' || category === 'tv' || category === 'video';
  const canTryThumb = showPreview && (hasThumbnail || category === 'image');

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!canTryThumb) {
      setImgUrl('');
      return;
    }

    const purpose = hasThumbnail ? 'thumb' : 'stream';
    void getScopedTicket(fileId, purpose)
      .then((ticket) => {
        if (!active) return;
        const base =
          purpose === 'thumb'
            ? `/api/stream/thumb/${encodeURIComponent(fileId)}`
            : `/api/stream/direct/${encodeURIComponent(fileId)}`;
        setImgUrl(`${base}?ticket=${encodeURIComponent(ticket)}`);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [fileId, hasThumbnail, canTryThumb]);

  if (canTryThumb && imgUrl && !failed) {
    return (
      <div
        className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#0A0E14] ring-1 ring-white/[0.10] ${boxClass}`}
      >
        <img
          src={imgUrl}
          alt={filename}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
        {isVideo && (
          <span
            className={`absolute flex items-center justify-center rounded-full bg-black/65 text-white ring-1 ring-white/25 backdrop-blur-sm ${
              compact ? 'h-4 w-4' : 'h-7 w-7'
            }`}
          >
            <Play className={compact ? 'h-2.5 w-2.5 fill-white' : 'h-3.5 w-3.5 translate-x-[0.5px] fill-white'} />
          </span>
        )}
      </div>
    );
  }

  if (category === 'audio') {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#123244] to-[#0B1B28] ring-1 ring-sky-400/20 ${boxClass}`}
      >
        <Music className={compact ? 'h-4 w-4 text-sky-300' : 'h-7 w-7 text-sky-300'} />
      </div>
    );
  }

  if (isVideo) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#1e1b38] to-[#0f1120] ring-1 ring-violet-400/20 ${boxClass}`}
      >
        <Play className={compact ? 'h-4 w-4 fill-violet-300 text-violet-300' : 'h-7 w-7 fill-violet-300 text-violet-300'} />
      </div>
    );
  }

  return (
    <div className="flex shrink-0 items-center justify-center">
      <DocSheetIcon filename={filename} category={category} className={docClass} />
    </div>
  );
}
