import { useState } from 'react';
import { AppShell } from './components/AppShell';
import { PhotoViewerModal } from './components/PhotoViewerModal';
import { ToastProvider } from './components/Toast';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import { AudioPlayerProvider } from './context/AudioPlayerContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { UploadProvider } from './context/UploadContext';
import { AuthPage } from './pages/AuthPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { FilesPage } from './pages/FilesPage';
import { HistoryPage } from './pages/HistoryPage';
import { HomePage } from './pages/HomePage';
import { MediaLibraryPage } from './pages/MediaLibraryPage';
import { PlaylistsPage } from './pages/PlaylistsPage';
import { SettingsPage } from './pages/SettingsPage';
import { TrashPage } from './pages/TrashPage';
import { AdminOverviewPage } from './pages/admin/AdminOverviewPage';
import { AuditLogsPage } from './pages/admin/AuditLogsPage';
import { BackupsPage } from './pages/admin/BackupsPage';
import { MonitoringPage } from './pages/admin/MonitoringPage';
import { StorageAdminPage } from './pages/admin/StorageAdminPage';
import { SystemSettingsPage } from './pages/admin/SystemSettingsPage';
import { UsersPage } from './pages/admin/UsersPage';
import type { AppRoute, FileItem } from './types/vyntra';

function VyntraWorkspace() {
  const { user, loading } = useAuth();
  const [route, setRoute] = useState<AppRoute>('home');
  const [activeVideo, setActiveVideo] = useState<{ item: FileItem; list: FileItem[] } | null>(null);
  const [activePhotos, setActivePhotos] = useState<{ items: FileItem[]; index: number } | null>(null);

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
    <AppShell route={effectiveRoute} onNavigate={setRoute}>
      {effectiveRoute === 'home' && (
        <HomePage onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} onNavigate={setRoute} />
      )}
      {effectiveRoute === 'videos' && (
        <MediaLibraryPage mode="videos" onPlayVideo={handlePlayVideo} onOpenPhotos={handleOpenPhotos} />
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

      {activePhotos && (
        <PhotoViewerModal
          items={activePhotos.items}
          initialIndex={activePhotos.index}
          onClose={() => setActivePhotos(null)}
        />
      )}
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
