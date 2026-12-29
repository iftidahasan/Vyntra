import { useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { ExternalVideoPlayerModal } from './components/ExternalVideoPlayerModal';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { PhotoViewerModal } from './components/PhotoViewerModal';
import { ToastProvider, useToast } from './components/Toast';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import { AudioPlayerProvider } from './context/AudioPlayerContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { UploadProvider } from './context/UploadContext';
import { apiFetch } from './lib/api';
import { AuthPage } from './pages/AuthPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { FilesPage } from './pages/FilesPage';
import { HistoryPage } from './pages/HistoryPage';
import { HomePage } from './pages/HomePage';
import { MediaLibraryPage } from './pages/MediaLibraryPage';
import { PlaylistsPage } from './pages/PlaylistsPage';
import { ServerFilesPage } from './pages/ServerFilesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TrashPage } from './pages/TrashPage';
import { AdminOverviewPage } from './pages/admin/AdminOverviewPage';
import { AuditLogsPage } from './pages/admin/AuditLogsPage';
import { BackupsPage } from './pages/admin/BackupsPage';
import { GoogleDrivePage } from './pages/admin/GoogleDrivePage';
import { MonitoringPage } from './pages/admin/MonitoringPage';
import { StorageAdminPage } from './pages/admin/StorageAdminPage';
import { SystemSettingsPage } from './pages/admin/SystemSettingsPage';
import { UsersPage } from './pages/admin/UsersPage';
import type { AppRoute, ExternalVideoItem, FileItem } from './types/vyntra';

function VyntraWorkspace() {
  const { user, loading } = useAuth();
  const { notify } = useToast();
  const [route, setRoute] = useState<AppRoute>('home');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeVideo, setActiveVideo] = useState<{ item: FileItem; list: FileItem[] } | null>(null);
  const [activeExternalVideo, setActiveExternalVideo] = useState<{
    item: ExternalVideoItem;
    list: ExternalVideoItem[];
  } | null>(null);
  const [updatedExternalItem, setUpdatedExternalItem] = useState<ExternalVideoItem | null>(null);
  const [activePhotos, setActivePhotos] = useState<{ items: FileItem[]; index: number } | null>(null);

  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }
      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0A0D12]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-[#38BDF8]" />
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  const handlePlayVideo = (item: FileItem, list: FileItem[] = []) => {
    setActiveVideo({ item, list });
  };

  const handlePlayExternal = (item: ExternalVideoItem, list: ExternalVideoItem[] = []) => {
    setActiveExternalVideo({ item, list: list.length ? list : [item] });
  };

  const handleToggleExternalFavorite = async (item: ExternalVideoItem) => {
    try {
      const res = await apiFetch<{ item: ExternalVideoItem }>(
        `/api/external-videos/${encodeURIComponent(item.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isFavorite: !item.is_favorite }),
        }
      );
      setUpdatedExternalItem(res.item);
      setActiveExternalVideo((prev) =>
        prev
          ? {
              item: res.item,
              list: prev.list.map((x) => (x.id === res.item.id ? res.item : x)),
            }
          : prev
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update favorite.', 'error');
    }
  };

  const handleOpenPhotos = (items: FileItem[], index: number) => {
    setActivePhotos({ items, index });
  };

  const currentNextVideo = (() => {
    if (!activeVideo || activeVideo.list.length < 2) return null;
    const idx = activeVideo.list.findIndex((x) => x.id === activeVideo.item.id);
    return idx >= 0 && idx + 1 < activeVideo.list.length ? activeVideo.list[idx + 1] : null;
  })();

  const isAdmin = user.role === 'admin';
  const effectiveRoute: AppRoute = route.startsWith('admin-') && !isAdmin ? 'home' : route;

  return (
    <AppShell route={effectiveRoute} onNavigate={setRoute} onOpenSearch={() => setSearchOpen(true)}>
      {effectiveRoute === 'home' && (
        <HomePage onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} onNavigate={setRoute} />
      )}
      {effectiveRoute === 'videos' && (
        <MediaLibraryPage
          mode="videos"
          onPlayVideo={handlePlayVideo}
          onPlayExternal={handlePlayExternal}
          updatedExternalItem={updatedExternalItem}
          onOpenPhotos={handleOpenPhotos}
        />
      )}
      {effectiveRoute === 'tv' && (
        <MediaLibraryPage mode="tv" onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'music' && (
        <MediaLibraryPage mode="music" onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'photos' && (
        <MediaLibraryPage mode="photos" onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'files' && (
        <FilesPage onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'server-files' && (
        <ServerFilesPage onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'favorites' && (
        <FavoritesPage onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
      )}
      {effectiveRoute === 'playlists' && <PlaylistsPage onPlayVideo={handlePlayVideo} />}
      {effectiveRoute === 'history' && <HistoryPage onPlayVideo={handlePlayVideo} />}
      {effectiveRoute === 'trash' && <TrashPage />}
      {effectiveRoute === 'settings' && <SettingsPage />}

      {effectiveRoute === 'admin-overview' && <AdminOverviewPage onNavigate={setRoute} />}
      {effectiveRoute === 'admin-users' && <UsersPage />}
      {effectiveRoute === 'admin-storage' && <StorageAdminPage />}
      {effectiveRoute === 'admin-gdrive' && <GoogleDrivePage />}
      {effectiveRoute === 'admin-monitoring' && <MonitoringPage />}
      {effectiveRoute === 'admin-backups' && <BackupsPage />}
      {effectiveRoute === 'admin-settings' && <SystemSettingsPage />}
      {effectiveRoute === 'admin-audit' && <AuditLogsPage />}

      {activeVideo && (
        <VideoPlayerModal
          fileId={activeVideo.item.id}
          nextItem={currentNextVideo}
          onPlayNext={(nextItem) => setActiveVideo({ item: nextItem, list: activeVideo.list })}
          onClose={() => setActiveVideo(null)}
        />
      )}

      {activeExternalVideo && (
        <ExternalVideoPlayerModal
          item={activeExternalVideo.item}
          list={activeExternalVideo.list}
          canToggleFavorite={
            activeExternalVideo.item.owner_id === user.id || user.role === 'admin'
          }
          onSelect={(nextItem) =>
            setActiveExternalVideo({ item: nextItem, list: activeExternalVideo.list })
          }
          onToggleFavorite={handleToggleExternalFavorite}
          onClose={() => setActiveExternalVideo(null)}
        />
      )}

      {activePhotos && (
        <PhotoViewerModal
          items={activePhotos.items}
          initialIndex={activePhotos.index}
          onClose={() => setActivePhotos(null)}
        />
      )}

      <GlobalSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onPlayVideo={handlePlayVideo}
        onOpenPhotos={handleOpenPhotos}
        onNavigate={setRoute}
      />
    </AppShell>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <UploadProvider>
          <AudioPlayerProvider>
            <VyntraWorkspace />
          </AudioPlayerProvider>
        </UploadProvider>
      </AuthProvider>
    </ToastProvider>
  );
}
