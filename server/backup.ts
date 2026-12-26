import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { backup as sqliteBackup } from 'node:sqlite';
import type { VyntraConfig } from './config.ts';
import type { VyntraDB } from './db.ts';
import { newId, resolveSafePath, sha256Hex } from './security.ts';
import { sha256File } from './storage.ts';

export interface BackupManifestEntry {
  relPath: string;
  sizeBytes: number;
  sha256: string;
}

export interface BackupManifest {
  version: number;
  backupName: string;
  triggerType: 'manual' | 'scheduled' | 'safety';
  createdAt: string;
  dbSha256: string;
  dbSizeBytes: number;
  settingsCount: number;
  userCount: number;
  fileCount: number;
  totalBytes: number;
  entries: BackupManifestEntry[];
}

function collectFilesRecursively(baseDir: string, currentDir: string, out: string[]): void {
  if (!fs.existsSync(currentDir)) return;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(baseDir, full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full));
    }
  }
}

export class BackupManager {
  private isRunning = false;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private lastScheduledDate = '';

  constructor(private readonly vdb: VyntraDB, private readonly cfg: VyntraConfig) {}

  public startScheduler(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.tickScheduler();
    }, 60_000);
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private async tickScheduler(): Promise<void> {
    if (!this.vdb.getBoolSetting('backup_auto_enabled', true)) return;
    if (this.isRunning) return;
    const targetTime = this.vdb.getSetting('backup_time_utc', '03:00');
    const now = new Date();
    const hh = String(now.getUTCHours()).padStart(2, '0');
    const mm = String(now.getUTCMinutes()).padStart(2, '0');
    const today = now.toISOString().slice(0, 10);
    if (`${hh}:${mm}` === targetTime && this.lastScheduledDate !== today) {
      this.lastScheduledDate = today;
      try {
        await this.createBackup('scheduled', 'scheduler');
        this.pruneExpiredBackups();
      } catch (err) {
        console.error('[vyntra-backup] Scheduled backup failed:', err);
      }
    }
  }

  public async createBackup(triggerType: 'manual' | 'scheduled' | 'safety', createdBy: string) {
    if (this.isRunning && triggerType !== 'safety') {
      throw new Error('Another backup operation is currently running');
    }
    this.isRunning = true;

    const id = newId();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupName = `vyntra-${triggerType}-${stamp}-${id.slice(0, 6)}`;
    const backupDir = resolveSafePath(this.cfg.backupsDir, backupName);
    const createdAt = new Date().toISOString();

    this.vdb.db
      .prepare(
        `INSERT INTO backup_records (id, backup_name, trigger_type, status, path_key, created_by, created_at)
         VALUES (?, ?, ?, 'running', ?, ?, ?)`
      )
      .run(id, backupName, triggerType, backupName, createdBy, createdAt);

    try {
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o750 });
      const dbBackupPath = path.join(backupDir, 'vyntra.db');

      // 1. Consistent online SQLite backup via node:sqlite native backup()
      await sqliteBackup(this.vdb.db, dbBackupPath);
      const dbStat = fs.statSync(dbBackupPath);
      const dbSha256 = await sha256File(dbBackupPath);

      // 2. Copy storage trees (users, thumbnails, subtitles) — skip temp & transcoded caches
      const subdirs = [
        { src: this.cfg.usersDir, label: 'users' },
        { src: this.cfg.thumbnailsDir, label: 'thumbnails' },
        { src: this.cfg.subtitlesDir, label: 'subtitles' },
      ];
      const entries: BackupManifestEntry[] = [];
      let totalBytes = dbStat.size;

      for (const { src, label } of subdirs) {
        const relFiles: string[] = [];
        collectFilesRecursively(src, src, relFiles);
        for (const rel of relFiles) {
          const srcFile = resolveSafePath(src, rel);
          const destFile = resolveSafePath(backupDir, path.join('storage', label, rel));
          fs.mkdirSync(path.dirname(destFile), { recursive: true, mode: 0o750 });
          fs.copyFileSync(srcFile, destFile);
          const st = fs.statSync(destFile);
          const sha = await sha256File(destFile);
          entries.push({
            relPath: path.join('storage', label, rel).replace(/\\/g, '/'),
            sizeBytes: st.size,
            sha256: sha,
          });
          totalBytes += st.size;
        }
      }

      const userCount = Number((this.vdb.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt || 0);
      const settingsCount = Number((this.vdb.db.prepare('SELECT COUNT(*) AS cnt FROM system_settings').get() as { cnt: number }).cnt || 0);

      // Note: secrets (sessionSecret, adminPasscodeEnv) are NEVER written into backup manifest or logs.
      const manifest: BackupManifest = {
        version: 1,
        backupName,
        triggerType,
        createdAt,
        dbSha256,
        dbSizeBytes: dbStat.size,
        settingsCount,
        userCount,
        fileCount: entries.length,
        totalBytes,
        entries,
      };

      const manifestStr = JSON.stringify(manifest, null, 2);
      const manifestPath = path.join(backupDir, 'manifest.json');
      fs.writeFileSync(manifestPath, manifestStr, { encoding: 'utf8', mode: 0o640 });
      const manifestSha256 = sha256Hex(manifestStr);

      // 3. Verify integrity immediately after writing
      const verification = await this.verifyBackupDir(backupDir);
      if (!verification.valid) {
        throw new Error(`Backup verification failed: ${verification.reason}`);
      }

      const completedAt = new Date().toISOString();
      this.vdb.db
        .prepare(
          `UPDATE backup_records
           SET status = 'verified', file_count = ?, size_bytes = ?, db_sha256 = ?, manifest_sha256 = ?, completed_at = ?
           WHERE id = ?`
        )
        .run(entries.length, totalBytes, dbSha256, manifestSha256, completedAt, id);

      return this.getBackupRecord(id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backup failed';
      this.vdb.db
        .prepare("UPDATE backup_records SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?")
        .run(msg, new Date().toISOString(), id);
      throw err;
    } finally {
      this.isRunning = false;
    }
  }

  public getBackupRecord(id: string) {
    return this.vdb.db.prepare('SELECT * FROM backup_records WHERE id = ?').get(id) as
      | {
          id: string;
          backup_name: string;
          trigger_type: string;
          status: string;
          file_count: number;
          size_bytes: number;
          db_sha256: string;
          manifest_sha256: string;
          path_key: string;
          error_message: string | null;
          created_by: string;
          created_at: string;
          completed_at: string | null;
        }
      | undefined;
  }

  public listBackups() {
    return this.vdb.db.prepare('SELECT * FROM backup_records ORDER BY created_at DESC').all();
  }

  public async verifyBackupDir(backupDir: string): Promise<{ valid: boolean; reason?: string; manifest?: BackupManifest }> {
    const manifestPath = path.join(backupDir, 'manifest.json');
    const dbPath = path.join(backupDir, 'vyntra.db');
    if (!fs.existsSync(manifestPath)) return { valid: false, reason: 'manifest.json missing' };
    if (!fs.existsSync(dbPath)) return { valid: false, reason: 'vyntra.db missing' };

    let manifest: BackupManifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
    } catch {
      return { valid: false, reason: 'manifest.json is corrupted' };
    }

    const dbStat = fs.statSync(dbPath);
    if (dbStat.size !== manifest.dbSizeBytes) return { valid: false, reason: 'Database size mismatch' };
    const actualDbSha = await sha256File(dbPath);
    if (actualDbSha !== manifest.dbSha256) return { valid: false, reason: 'Database SHA-256 mismatch' };

    for (const entry of manifest.entries) {
      let target: string;
      try {
        target = resolveSafePath(backupDir, entry.relPath);
      } catch {
        return { valid: false, reason: `Unsafe manifest path: ${entry.relPath}` };
      }
      if (!fs.existsSync(target)) return { valid: false, reason: `Missing file: ${entry.relPath}` };
      const st = fs.statSync(target);
      if (st.size !== entry.sizeBytes) return { valid: false, reason: `Size mismatch for ${entry.relPath}` };
      const sha = await sha256File(target);
      if (sha !== entry.sha256) return { valid: false, reason: `Checksum mismatch for ${entry.relPath}` };
    }

    return { valid: true, manifest };
  }

  public async verifyBackupById(id: string): Promise<{ valid: boolean; reason?: string; manifest?: BackupManifest }> {
    const record = this.getBackupRecord(id);
    if (!record) throw new Error('Backup record not found');
    const backupDir = resolveSafePath(this.cfg.backupsDir, record.path_key);
    const result = await this.verifyBackupDir(backupDir);
    if (result.valid) {
      const manifestRaw = fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8');
      const actualManifestHash = sha256Hex(manifestRaw);
      if (record.manifest_sha256 && actualManifestHash !== record.manifest_sha256) {
        return { valid: false, reason: 'Manifest hash does not match recorded digest' };
      }
    }
    return result;
  }

  public async restoreBackup(id: string, actorUsername: string): Promise<{ safetyBackupName: string; restoredFiles: number }> {
    const record = this.getBackupRecord(id);
    if (!record) throw new Error('Backup record not found');
    const backupDir = resolveSafePath(this.cfg.backupsDir, record.path_key);

    // 1. Validate target backup BEFORE touching any live data
    const check = await this.verifyBackupById(id);
    if (!check.valid || !check.manifest) {
      throw new Error(`Restore aborted: selected backup failed verification (${check.reason})`);
    }

    // 2. Create mandatory safety backup of the current system first
    const safety = await this.createBackup('safety', actorUsername);
    if (!safety || safety.status !== 'verified') {
      throw new Error('Restore aborted: could not create verified safety backup first');
    }

    // 3. Stage restore cleanly under a temporary folder inside storage parent
    const stageId = crypto.randomBytes(6).toString('hex');
    const stageDir = resolveSafePath(this.cfg.dataDir, `restore-stage-${stageId}`);
    fs.mkdirSync(stageDir, { recursive: true, mode: 0o750 });

    try {
      const stagedUsers = path.join(stageDir, 'users');
      const stagedThumbs = path.join(stageDir, 'thumbnails');
      const stagedSubs = path.join(stageDir, 'subtitles');
      fs.mkdirSync(stagedUsers, { recursive: true, mode: 0o750 });
      fs.mkdirSync(stagedThumbs, { recursive: true, mode: 0o750 });
      fs.mkdirSync(stagedSubs, { recursive: true, mode: 0o750 });

      for (const entry of check.manifest.entries) {
        const src = resolveSafePath(backupDir, entry.relPath);
        const dest = resolveSafePath(stageDir, entry.relPath.replace(/^storage\//, ''));
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o750 });
        fs.copyFileSync(src, dest);
      }

      const stagedDb = path.join(stageDir, 'vyntra.db');
      fs.copyFileSync(path.join(backupDir, 'vyntra.db'), stagedDb);

      // 4. Atomic swap of directories + SQLite DB
      this.vdb.close();

      // Remove WAL/SHM remnants so the restored snapshot starts clean
      for (const suffix of ['-wal', '-shm']) {
        const p = `${this.cfg.dbPath}${suffix}`;
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      fs.copyFileSync(stagedDb, this.cfg.dbPath);

      const swaps = [
        { live: this.cfg.usersDir, staged: stagedUsers },
        { live: this.cfg.thumbnailsDir, staged: stagedThumbs },
        { live: this.cfg.subtitlesDir, staged: stagedSubs },
      ];
      for (const { live, staged } of swaps) {
        fs.rmSync(live, { recursive: true, force: true });
        fs.renameSync(staged, live);
      }

      this.vdb.reopen();
      return { safetyBackupName: safety.backup_name, restoredFiles: check.manifest.entries.length };
    } catch (err) {
      try {
        this.vdb.reopen();
      } catch {
        // ignore
      }
      throw err;
    } finally {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  public pruneExpiredBackups(): number {
    const retentionDays = Math.max(1, this.vdb.getIntSetting('backup_retention_days', 14));
    const cutoff = Date.now() - retentionDays * 86_400_000;
    const old = this.vdb.db
      .prepare("SELECT id, path_key, created_at FROM backup_records WHERE trigger_type = 'scheduled'")
      .all() as { id: string; path_key: string; created_at: string }[];

    let pruned = 0;
    for (const row of old) {
      if (new Date(row.created_at).getTime() >= cutoff) continue;
      try {
        const dir = resolveSafePath(this.cfg.backupsDir, row.path_key);
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      this.vdb.db.prepare('DELETE FROM backup_records WHERE id = ?').run(row.id);
      pruned++;
    }
    return pruned;
  }

  public deleteBackup(id: string): boolean {
    const record = this.getBackupRecord(id);
    if (!record) return false;
    try {
      const dir = resolveSafePath(this.cfg.backupsDir, record.path_key);
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    this.vdb.db.prepare('DELETE FROM backup_records WHERE id = ?').run(id);
    return true;
  }
}
