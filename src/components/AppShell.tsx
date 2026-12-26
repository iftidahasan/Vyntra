import React, { useRef, useState } from 'react';
import {
  Activity,
  Clock,
  Cloud,
  DatabaseBackup,
  Film,
  FolderOpen,
  HardDrive,
  Heart,
  Home,
  Image as ImageIcon,
  ListMusic,
  LogOut,
  Menu,
  Music,
  ScrollText,
  Search,
  Server,
  Settings,
  Shield,
  Sliders,
  Trash2,
  Tv,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useAudioPlayer } from '../context/AudioPlayerContext';
import { useAuth } from '../context/AuthContext';
import { useUploads } from '../context/UploadContext';
import { formatBytes } from '../lib/format';
import type { AppRoute } from '../types/vyntra';
import { AudioBar } from './AudioBar';
import { BrandMark } from './BrandMark';
import { ProgressBar } from './MiniChart';
import { UploadDrawer } from './UploadDrawer';

interface NavEntry {
  route: AppRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const USER_NAV: NavEntry[] = [
  { route: 'home', label: 'Home', icon: Home },
  { route: 'videos', label: 'Movies & Videos', icon: Film },
  { route: 'tv', label: 'TV Shows', icon: Tv },
  { route: 'music', label: 'Music', icon: Music },
  { route: 'photos', label: 'Photos', icon: ImageIcon },
  { route: 'files', label: 'Files', icon: FolderOpen },
  { route: 'server-files', label: 'Server Files', icon: Server },
  { route: 'favorites', label: 'Favorites', icon: Heart },
  { route: 'playlists', label: 'Playlists', icon: ListMusic },
  { route: 'history', label: 'Continue Watching', icon: Clock },
  { route: 'trash', label: 'Trash', icon: Trash2 },
  { route: 'settings', label: 'Settings', icon: Settings },
];

const ADMIN_NAV: NavEntry[] = [
  { route: 'admin-overview', label: 'Admin Dashboard', icon: Shield },
  { route: 'admin-users', label: 'User Management', icon: Users },
  { route: 'admin-storage', label: 'Storage', icon: HardDrive },
  { route: 'admin-gdrive', label: 'Google Drive', icon: Cloud },
  { route: 'admin-monitoring', label: 'Server Monitoring', icon: Activity },
  { route: 'admin-backups', label: 'Backup & Restore', icon: DatabaseBackup },
  { route: 'admin-settings', label: 'System Settings', icon: Sliders },
  { route: 'admin-audit', label: 'Audit Logs', icon: ScrollText },
];

const ROUTE_TITLES: Record<AppRoute, string> = {
  home: 'Home',
  videos: 'Movies & Videos',
  tv: 'TV Shows',
  music: 'Music',
  photos: 'Photos',
  files: 'Files',
  'server-files': 'Server File Manager',
  favorites: 'Favorites',
  playlists: 'Playlists',
  history: 'Continue Watching',
  trash: 'Trash',
  settings: 'Settings',
  'admin-overview': 'Admin Dashboard',
  'admin-users': 'User Management',
  'admin-storage': 'Storage Management',
  'admin-gdrive': 'Google Drive',
  'admin-monitoring': 'Server Monitoring',
  'admin-backups': 'Backup & Restore',
  'admin-settings': 'System Settings',
  'admin-audit': 'Audit Logs',
};

interface AppShellProps {
  route: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onOpenSearch?: () => void;
  children: React.ReactNode;
}

export function AppShell({ route, onNavigate, onOpenSearch, children }: AppShellProps) {
  const { user, quota, logout } = useAuth();
  const { uploadFiles } = useUploads();
  const { currentTrack } = useAudioPlayer();
  const [mobileOpen, setMobileOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const navigate = (next: AppRoute) => {
    onNavigate(next);
    setMobileOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-[#0E131B]">
      {/* Brand */}
      <div className="flex h-14 items-center justify-between border-b border-white/[0.06] px-5">
        <button type="button" onClick={() => navigate('home')} className="flex items-center gap-2.5">
          <BrandMark size={26} />
          <span className="font-display text-lg font-semibold tracking-tight text-slate-100 whitespace-nowrap">
            Vyntra
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="rounded-lg p-1 text-slate-400 hover:text-white lg:hidden"
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Nav links */}
      <nav className="flex-1 overflow-y-auto px-3 py-4">
        <p className="mb-1.5 px-3 text-[11px] font-medium text-slate-500">Library</p>
        <div className="space-y-0.5">
          {USER_NAV.map((item) => {
            const Icon = item.icon;
            const active = route === item.route;
            return (
              <button
                key={item.route}
                type="button"
                onClick={() => navigate(item.route)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white/[0.08] text-white'
                    : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#38BDF8]' : 'text-slate-500'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        {user?.role === 'admin' && (
          <div className="mt-6">
            <p className="mb-1.5 px-3 text-[11px] font-medium text-slate-500">Administration</p>
            <div className="space-y-0.5">
              {ADMIN_NAV.map((item) => {
                const Icon = item.icon;
                const active = route === item.route;
                return (
                  <button
                    key={item.route}
                    type="button"
                    onClick={() => navigate(item.route)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white/[0.08] text-white'
                        : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#38BDF8]' : 'text-slate-500'}`} />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      {/* Quota footer */}
      {quota && (
        <div className="border-t border-white/[0.06] px-4 py-3.5">
          <div className="flex items-center justify-between text-xs text-slate-300 tabular-nums">
            <span>Storage</span>
            <span>{Math.min(100, quota.usedPct).toFixed(0)}%</span>
          </div>
          <div className="mt-2">
            <ProgressBar
              pct={quota.usedPct}
              tone={quota.isExceeded ? 'danger' : quota.isWarning ? 'warning' : 'accent'}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {formatBytes(quota.countedUsedBytes)} of {formatBytes(quota.quotaBytes)} used
          </p>
        </div>
      )}

      {/* User profile */}
      <div className="flex items-center justify-between border-t border-white/[0.06] px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-100">{user?.display_name}</p>
          <p className="truncate text-[11px] text-slate-500">
            {user?.username} · {user?.role === 'admin' ? 'Admin' : 'Member'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-red-400"
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#0A0D12] text-[#F1F5F9]">
      {/* Desktop Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-60 border-r border-white/[0.07] lg:block">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="w-64 max-w-[80vw] border-r border-white/[0.08] shadow-2xl">
            {renderSidebarContent()}
          </div>
          <div className="flex-1 bg-black/60" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-h-screen flex-1 flex-col lg:pl-60">
        {/* Top Bar */}
        <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-4 border-b border-white/[0.07] bg-[#0A0D12]/90 px-4 backdrop-blur-md md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/5 lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-base font-semibold text-slate-100 whitespace-nowrap">
              {ROUTE_TITLES[route]}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {onOpenSearch && (
              <button
                type="button"
                onClick={onOpenSearch}
                className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#11161F] px-2.5 py-1.5 text-xs text-slate-400 transition-colors hover:border-white/20 hover:text-slate-100 whitespace-nowrap shrink-0"
                aria-label="Search Vyntra (Ctrl+K)"
              >
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">Search...</span>
                <kbd className="hidden rounded border border-white/10 bg-[#0A0D12] px-1.5 py-0.5 font-mono text-[10px] text-slate-500 md:inline">
                  Ctrl K
                </kbd>
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void uploadFiles(e.target.files, null);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-2 rounded-lg bg-[#0284C7] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0EA5E9] whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload</span>
            </button>
          </div>
        </header>

        {/* Page Content */}
        <main className={`flex-1 px-4 py-6 md:px-8 ${currentTrack ? 'pb-28' : 'pb-12'}`}>
          <div className="mx-auto max-w-[1280px]">{children}</div>
        </main>
      </div>

      <AudioBar />
      <UploadDrawer />
    </div>
  );
}
