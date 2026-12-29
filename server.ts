import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { BackupManager } from './server/backup.ts';
import { config as defaultConfig, type VyntraConfig } from './server/config.ts';
import { VyntraDB } from './server/db.ts';
import { TranscodeManager } from './server/media.ts';
import { createAuthMiddleware } from './server/middleware.ts';
import { SystemMonitor } from './server/monitoring.ts';
import { createAdminRouter } from './server/routes/admin.ts';
import { createAuthRouter } from './server/routes/auth.ts';
import { createExternalVideosRouter } from './server/routes/externalVideos.ts';
import { createFilesRouter } from './server/routes/files.ts';
import { createGoogleDriveRouter } from './server/routes/gdrive.ts';
import { createLibraryRouter } from './server/routes/library.ts';
import { createServerFilesRouter } from './server/routes/serverFiles.ts';
import { createStreamingRouter } from './server/routes/streaming.ts';
import { createTrashRouter } from './server/routes/trash.ts';
import { createUploadsRouter } from './server/routes/uploads.ts';
import { createUsersRouter } from './server/routes/users.ts';
import { cleanupExpiredUploads } from './server/storage.ts';

export function createVyntraApp(cfg: VyntraConfig = defaultConfig) {
  const vdb = new VyntraDB(cfg);
  const transcodes = new TranscodeManager(vdb, cfg);
  const monitor = new SystemMonitor(vdb, cfg, transcodes);
  const backups = new BackupManager(vdb, cfg);
  const mw = createAuthMiddleware(vdb, cfg);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(mw.securityHeaders);
  app.use(mw.attachClientIp);
  app.use(express.json({ limit: '6mb' }));

  // Lightweight public health check (no sensitive details)
  app.get('/api/health', (_req, res) => {
    const dbOk = vdb.quickCheck() === 'ok';
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      service: 'vyntra',
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.use('/api/auth', createAuthRouter(vdb, cfg, mw));
  app.use('/api/users', createUsersRouter(vdb, cfg, mw));
  app.use('/api/files', createFilesRouter(vdb, cfg, mw));
  app.use('/api/server-files', createServerFilesRouter(vdb, cfg, mw));
  app.use('/api/uploads', createUploadsRouter(vdb, cfg, mw));
  app.use('/api/stream', createStreamingRouter(vdb, cfg, mw, transcodes, monitor));
  app.use('/api/library', createLibraryRouter(vdb, cfg, mw));
  app.use('/api/external-videos', createExternalVideosRouter(vdb, cfg, mw));
  app.use('/api/trash', createTrashRouter(vdb, cfg, mw));
  app.use('/api/admin/gdrive', createGoogleDriveRouter(vdb, cfg, mw));
  app.use('/api/admin', createAdminRouter(vdb, cfg, mw, monitor, backups));

  // Unknown API route returns JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(mw.errorHandler);

  return { app, vdb, transcodes, monitor, backups };
}

async function startServer() {
  const { app, vdb, transcodes, backups } = createVyntraApp(defaultConfig);

  // Periodic abandoned upload cleanup (every 10 minutes)
  const cleanupTimer = setInterval(() => {
    try {
      cleanupExpiredUploads(vdb, defaultConfig);
    } catch {
      // ignore
    }
  }, 10 * 60 * 1000);

  backups.startScheduler();

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(defaultConfig.port, defaultConfig.host, () => {
    console.log(`[Vyntra] Running on http://${defaultConfig.host}:${defaultConfig.port}`);
    console.log(`[Vyntra] Storage root: ${defaultConfig.storageDir}`);
  });

  const gracefulShutdown = () => {
    console.log('[Vyntra] Shutting down gracefully...');
    clearInterval(cleanupTimer);
    backups.stopScheduler();
    transcodes.shutdown();
    server.close(() => {
      try {
        vdb.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

// Only start HTTP server when executed directly (allows importing createVyntraApp in tests)
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isDirectRun) {
  void startServer();
}
