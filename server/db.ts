import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { VyntraConfig } from './config.ts';

export class VyntraDB {
  public db: DatabaseSync;
  public readonly dbPath: string;
  private readonly migrationsDir: string;

  constructor(cfg: VyntraConfig) {
    this.dbPath = cfg.dbPath;
    this.migrationsDir = cfg.migrationsDir;
    this.db = new DatabaseSync(this.dbPath);
    this.initPragmas();
    this.runMigrations();
    this.seedDefaultSettings();
  }

  private initPragmas(): void {
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    if (!fs.existsSync(this.migrationsDir)) return;
    const files = fs
      .readdirSync(this.migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const appliedRows = this.db.prepare('SELECT filename FROM _schema_migrations').all() as { filename: string }[];
    const applied = new Set(appliedRows.map((r) => r.filename));

    for (const filename of files) {
      if (applied.has(filename)) continue;
      const sql = fs.readFileSync(path.join(this.migrationsDir, filename), 'utf8');
      this.db.exec(sql);
      this.db
        .prepare('INSERT INTO _schema_migrations (filename, applied_at) VALUES (?, ?)')
        .run(filename, new Date().toISOString());
    }
  }

  private seedDefaultSettings(): void {
    const defaults: Record<string, string> = {
      trash_counts_toward_quota: 'true',
      backup_auto_enabled: 'true',
      backup_time_utc: '03:00',
      backup_retention_days: '14',
      max_concurrent_transcodes: '1',
      max_concurrent_streams: '10',
      max_concurrent_uploads: '3',
      monitor_interval_ms: '2000',
      gpu_acceleration: 'auto',
      default_quota_bytes: String(100 * 1024 * 1024 * 1024),
      min_free_disk_bytes: String(1024 * 1024 * 1024),
    };
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)'
    );
    for (const [k, v] of Object.entries(defaults)) {
      stmt.run(k, v, now);
    }
  }

  public getSetting(key: string, fallback = ''): string {
    const row = this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : fallback;
  }

  public getBoolSetting(key: string, fallback = false): boolean {
    const val = this.getSetting(key, String(fallback)).toLowerCase();
    return val === 'true' || val === '1' || val === 'yes';
  }

  public getIntSetting(key: string, fallback = 0): number {
    const n = Number(this.getSetting(key, String(fallback)));
    return Number.isFinite(n) ? n : fallback;
  }

  public setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      )
      .run(key, value, new Date().toISOString());
  }

  public getAllSettings(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM system_settings ORDER BY key ASC').all() as { key: string; value: string }[];
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  public tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure if already aborted
      }
      throw err;
    }
  }

  public quickCheck(): string {
    const row = this.db.prepare('PRAGMA quick_check;').get() as Record<string, string> | undefined;
    return row ? Object.values(row)[0] : 'unknown';
  }

  public reopen(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initPragmas();
  }

  public close(): void {
    this.db.close();
  }
}
