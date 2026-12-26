import {
  Database,
  File,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Music,
  Package,
} from 'lucide-react';
import type { FileCategory } from '../types/vyntra';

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

const SHEET_EXTS = new Set(['.csv', '.xls', '.xlsx', '.ods']);
const DB_EXTS = new Set(['.db', '.sqlite', '.sqlite3']);
const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.tgz', '.zst']);

function getExt(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
}

export function FileTypeIcon({
  filename,
  category,
  isFolder = false,
  className = 'h-4 w-4 shrink-0',
}: {
  filename: string;
  category?: FileCategory | string;
  isFolder?: boolean;
  className?: string;
}) {
  if (isFolder) {
    return <Folder className={`${className} text-[#38BDF8] fill-[#38BDF8]/15`} />;
  }

  const ext = getExt(filename);

  if (category === 'movie' || category === 'tv' || category === 'video') {
    return <Film className={`${className} text-violet-400`} />;
  }
  if (category === 'audio') {
    return <Music className={`${className} text-emerald-400`} />;
  }
  if (category === 'image') {
    return <ImageIcon className={`${className} text-amber-400`} />;
  }
  if (category === 'pdf' || ext === '.pdf') {
    return <FileText className={`${className} text-rose-400`} />;
  }
  if (SHEET_EXTS.has(ext)) {
    return <FileSpreadsheet className={`${className} text-emerald-400`} />;
  }
  if (DB_EXTS.has(ext)) {
    return <Database className={`${className} text-cyan-400`} />;
  }
  if (CODE_EXTS.has(ext)) {
    return <FileCode2 className={`${className} text-sky-400`} />;
  }
  if (category === 'archive' || ARCHIVE_EXTS.has(ext)) {
    return <FileArchive className={`${className} text-orange-400`} />;
  }
  if (category === 'software') {
    return <Package className={`${className} text-indigo-300`} />;
  }
  if (category === 'document') {
    return <FileText className={`${className} text-sky-300`} />;
  }
  return <File className={`${className} text-slate-400`} />;
}
