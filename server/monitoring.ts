import fs from 'node:fs';
import os from 'node:os';
import type { VyntraConfig } from './config.ts';
import type { VyntraDB } from './db.ts';
import { checkMediaBinaries, detectGpu, type GpuInfo, type TranscodeManager } from './media.ts';
import { computeDirBytes, getDiskSpace } from './storage.ts';

interface CpuTimes {
  idle: number;
  total: number;
}

interface NetCounters {
  rxBytes: number;
  txBytes: number;
}

interface DiskCounters {
  readSectors: number;
  writeSectors: number;
}

function readCpuTimes(): { total: CpuTimes; cores: CpuTimes[] } {
  const cores: CpuTimes[] = [];
  let total: CpuTimes = { idle: 0, total: 0 };
  try {
    const content = fs.readFileSync('/proc/stat', 'utf8');
    const lines = content.split('\n');
    for (const line of lines) {
      if (!line.startsWith('cpu')) continue;
      const parts = line.trim().split(/\s+/);
      const name = parts[0];
      const nums = parts.slice(1).map((n) => Number(n) || 0);
      const idle = (nums[3] || 0) + (nums[4] || 0);
      const sum = nums.reduce((acc, n) => acc + n, 0);
      if (name === 'cpu') {
        total = { idle, total: sum };
      } else if (/^cpu\d+$/.test(name)) {
        cores.push({ idle, total: sum });
      }
    }
  } catch {
    const cpus = os.cpus();
    let tIdle = 0;
    let tAll = 0;
    for (const c of cpus) {
      const idle = c.times.idle;
      const all = c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
      cores.push({ idle, total: all });
      tIdle += idle;
      tAll += all;
    }
    total = { idle: tIdle, total: tAll };
  }
  return { total, cores };
}

function readCpuInfoDetails(): { model: string; freqMhz: number | null; temperatureC: number | null } {
  const cpus = os.cpus();
  let model = cpus[0]?.model || 'Unknown CPU';
  let freqMhz: number | null = cpus[0]?.speed || null;
  let temperatureC: number | null = null;

  try {
    const txt = fs.readFileSync('/proc/cpuinfo', 'utf8');
    const m = /^model name\s*:\s*(.+)$/m.exec(txt);
    if (m) model = m[1].trim();
    const f = /^cpu MHz\s*:\s*([\d.]+)$/m.exec(txt);
    if (f) {
      const n = Number(f[1]);
      if (Number.isFinite(n) && n > 0) freqMhz = Math.round(n);
    }
  } catch {
    // fallback already set
  }

  // Linux thermal zones if exposed
  try {
    const zones = fs.readdirSync('/sys/class/thermal').filter((z) => z.startsWith('thermal_zone'));
    for (const zone of zones) {
      const tPath = `/sys/class/thermal/${zone}/temp`;
      const typePath = `/sys/class/thermal/${zone}/type`;
      if (!fs.existsSync(tPath)) continue;
      const type = fs.existsSync(typePath) ? fs.readFileSync(typePath, 'utf8').trim().toLowerCase() : '';
      if (!type || type.includes('pkg') || type.includes('cpu') || type.includes('x86') || type.includes('core') || type.includes('acpitz')) {
        const raw = Number(fs.readFileSync(tPath, 'utf8').trim());
        if (Number.isFinite(raw) && raw > 0 && raw < 150000) {
          temperatureC = Number((raw > 1000 ? raw / 1000 : raw).toFixed(1));
          break;
        }
      }
    }
  } catch {
    temperatureC = null;
  }

  return { model, freqMhz, temperatureC };
}

function readMemInfo(): {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPct: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
} {
  try {
    const txt = fs.readFileSync('/proc/meminfo', 'utf8');
    const getKb = (key: string): number => {
      const re = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm');
      const m = re.exec(txt);
      return m ? Number(m[1]) * 1024 : 0;
    };
    const totalBytes = getKb('MemTotal') || os.totalmem();
    const availableBytes = getKb('MemAvailable') || os.freemem();
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const swapTotalBytes = getKb('SwapTotal');
    const swapFreeBytes = getKb('SwapFree');
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
    const usedPct = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0;
    return { totalBytes, usedBytes, availableBytes, usedPct, swapTotalBytes, swapUsedBytes };
  } catch {
    const totalBytes = os.totalmem();
    const availableBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    return {
      totalBytes,
      usedBytes,
      availableBytes,
      usedPct: totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(2)) : 0,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    };
  }
}

function readNetDev(): Map<string, NetCounters> {
  const map = new Map<string, NetCounters>();
  try {
    const lines = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
    for (const line of lines) {
      if (!line.includes(':')) continue;
      const [ifaceRaw, rest] = line.split(':');
      const iface = ifaceRaw.trim();
      const nums = rest.trim().split(/\s+/).map((n) => Number(n) || 0);
      map.set(iface, { rxBytes: nums[0] || 0, txBytes: nums[8] || 0 });
    }
  } catch {
    // unsupported container/os
  }
  return map;
}

function readDiskStats(): Map<string, DiskCounters> {
  const map = new Map<string, DiskCounters>();
  try {
    const lines = fs.readFileSync('/proc/diskstats', 'utf8').split('\n');
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 14) continue;
      const name = parts[2];
      map.set(name, {
        readSectors: Number(parts[5]) || 0,
        writeSectors: Number(parts[9]) || 0,
      });
    }
  } catch {
    // unavailable
  }
  return map;
}

function readOsRelease(): string {
  try {
    const txt = fs.readFileSync('/etc/os-release', 'utf8');
    const m = /^PRETTY_NAME="?(.*?)"?$/m.exec(txt);
    if (m && m[1]) return m[1];
  } catch {
    // ignore
  }
  return `${os.type()} ${os.release()}`;
}

export interface MonitoringSnapshot {
  timestamp: string;
  cpu: {
    model: string;
    architecture: string;
    coreCount: number;
    threadCount: number;
    totalUtilizationPct: number;
    perCoreUtilizationPct: number[];
    frequencyMhz: number | null;
    loadAvg: [number, number, number];
    temperatureC: number | null;
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usedPct: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  gpu: GpuInfo;
  disks: Array<{
    device: string;
    mountPoint: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPct: number;
    readBytesPerSec: number | null;
    writeBytesPerSec: number | null;
    health: string;
  }>;
  network: {
    interfaces: Array<{
      name: string;
      addresses: string[];
      rxBytes: number;
      txBytes: number;
      rxBytesPerSec: number;
      txBytesPerSec: number;
    }>;
    totalRxBytes: number;
    totalTxBytes: number;
    totalRxBytesPerSec: number;
    totalTxBytesPerSec: number;
  };
  os: {
    name: string;
    kernel: string;
    hostname: string;
    systemUptimeSec: number;
    appUptimeSec: number;
    health: 'healthy' | 'degraded';
  };
  service: {
    activeUsers: number;
    activeSessions: number;
    streamingSessions: number;
    streamingBytesPerSec: number;
    activeUploads: number;
    activeTranscodes: number;
    databaseStatus: string;
    storageStatus: string;
    storageBytesUsed: number;
    trashBytesUsed: number;
    tempBytesUsed: number;
    backupStatus: string;
    lastBackupAt: string | null;
    ffmpegAvailable: boolean;
    ffprobeAvailable: boolean;
    recentErrors: Array<{ action: string; targetId: string; message: string; createdAt: string }>;
  };
}

export class SystemMonitor {
  private prevCpu: { total: CpuTimes; cores: CpuTimes[]; at: number };
  private prevNet: { map: Map<string, NetCounters>; at: number };
  private prevDisk: { map: Map<string, DiskCounters>; at: number };
  private cachedGpu: { info: GpuInfo; at: number } | null = null;
  private cachedStorageSizes: { user: number; trash: number; temp: number; at: number } | null = null;
  private readonly streamingByteTracker = new Map<string, number>();
  private lastStreamSampleAt = Date.now();
  private lastStreamBytes = 0;

  constructor(
    private readonly vdb: VyntraDB,
    private readonly cfg: VyntraConfig,
    private readonly transcodes: TranscodeManager
  ) {
    const now = Date.now();
    this.prevCpu = { ...readCpuTimes(), at: now };
    this.prevNet = { map: readNetDev(), at: now };
    this.prevDisk = { map: readDiskStats(), at: now };
  }

  public recordStreamBytes(sessionId: string, bytes: number): void {
    this.streamingByteTracker.set(sessionId, (this.streamingByteTracker.get(sessionId) || 0) + bytes);
    this.lastStreamBytes += bytes;
  }

  private sampleStreamBandwidth(): number {
    const now = Date.now();
    const dt = Math.max(0.25, (now - this.lastStreamSampleAt) / 1000);
    const rate = this.lastStreamBytes / dt;
    this.lastStreamBytes = 0;
    this.lastStreamSampleAt = now;
    return Math.round(rate);
  }

  public async collect(): Promise<MonitoringSnapshot> {
    const now = Date.now();
    const currCpu = readCpuTimes();
    const totalDiff = Math.max(1, currCpu.total.total - this.prevCpu.total.total);
    const idleDiff = Math.max(0, currCpu.total.idle - this.prevCpu.total.idle);
    const totalPct = Number(Math.min(100, Math.max(0, ((totalDiff - idleDiff) / totalDiff) * 100)).toFixed(1));
    const perCore = currCpu.cores.map((c, idx) => {
      const prev = this.prevCpu.cores[idx];
      if (!prev) return 0;
      const dAll = Math.max(1, c.total - prev.total);
      const dIdle = Math.max(0, c.idle - prev.idle);
      return Number(Math.min(100, Math.max(0, ((dAll - dIdle) / dAll) * 100)).toFixed(1));
    });
    this.prevCpu = { ...currCpu, at: now };

    const cpuDetails = readCpuInfoDetails();
    const load = os.loadavg() as [number, number, number];
    const memory = readMemInfo();

    // Cache GPU detection for 15s (cheap & avoids spamming nvidia-smi)
    if (!this.cachedGpu || now - this.cachedGpu.at > 15000) {
      this.cachedGpu = { info: await detectGpu(), at: now };
    }

    // Network rate deltas
    const currNet = readNetDev();
    const netDt = Math.max(0.2, (now - this.prevNet.at) / 1000);
    const ifacesInfo = os.networkInterfaces();
    const interfaces: MonitoringSnapshot['network']['interfaces'] = [];
    let totalRx = 0;
    let totalTx = 0;
    let totalRxRate = 0;
    let totalTxRate = 0;

    for (const [name, addrs] of Object.entries(ifacesInfo)) {
      if (!addrs) continue;
      const ipv4s = addrs.filter((a) => a.family === 'IPv4').map((a) => a.address);
      const counters = currNet.get(name) || { rxBytes: 0, txBytes: 0 };
      const prev = this.prevNet.map.get(name);
      const rxRate = prev ? Math.max(0, Math.round((counters.rxBytes - prev.rxBytes) / netDt)) : 0;
      const txRate = prev ? Math.max(0, Math.round((counters.txBytes - prev.txBytes) / netDt)) : 0;
      if (name !== 'lo') {
        totalRx += counters.rxBytes;
        totalTx += counters.txBytes;
        totalRxRate += rxRate;
        totalTxRate += txRate;
      }
      interfaces.push({
        name,
        addresses: ipv4s,
        rxBytes: counters.rxBytes,
        txBytes: counters.txBytes,
        rxBytesPerSec: rxRate,
        txBytesPerSec: txRate,
      });
    }
    this.prevNet = { map: currNet, at: now };

    // Disk capacity + optional diskstats speed delta
    const currDisk = readDiskStats();
    const diskDt = Math.max(0.2, (now - this.prevDisk.at) / 1000);
    const storageDisk = getDiskSpace(this.cfg.storageDir);
    let readRate: number | null = null;
    let writeRate: number | null = null;
    if (currDisk.size > 0 && this.prevDisk.map.size > 0) {
      let rSum = 0;
      let wSum = 0;
      for (const [name, c] of currDisk.entries()) {
        if (/^loop\d+|^ram\d+/.test(name)) continue;
        const p = this.prevDisk.map.get(name);
        if (!p) continue;
        rSum += Math.max(0, c.readSectors - p.readSectors) * 512;
        wSum += Math.max(0, c.writeSectors - p.writeSectors) * 512;
      }
      readRate = Math.round(rSum / diskDt);
      writeRate = Math.round(wSum / diskDt);
    }
    this.prevDisk = { map: currDisk, at: now };

    const disks = [
      {
        device: 'Primary Storage Volume',
        mountPoint: this.cfg.storageDir,
        totalBytes: storageDisk.totalBytes,
        usedBytes: storageDisk.usedBytes,
        freeBytes: storageDisk.availableBytes,
        usedPct: storageDisk.usedPct,
        readBytesPerSec: readRate,
        writeBytesPerSec: writeRate,
        health: storageDisk.totalBytes === 0 ? 'unavailable' : storageDisk.usedPct >= 95 ? 'critical' : storageDisk.usedPct >= 85 ? 'warning' : 'healthy',
      },
    ];

    // Cache recursive directory scan for 30s
    if (!this.cachedStorageSizes || now - this.cachedStorageSizes.at > 30000) {
      const trashRow = this.vdb.db
        .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM files WHERE is_trashed = 1')
        .get() as { total: number };
      this.cachedStorageSizes = {
        user: computeDirBytes(this.cfg.usersDir),
        trash: Number(trashRow.total || 0),
        temp: computeDirBytes(this.cfg.tempDir),
        at: now,
      };
    }

    const nowIso = new Date().toISOString();
    const activeSessionsRow = this.vdb.db
      .prepare('SELECT COUNT(*) AS cnt, COUNT(DISTINCT user_id) AS users FROM sessions WHERE revoked_at IS NULL AND expires_at > ?')
      .get(nowIso) as { cnt: number; users: number };
    const activeUploadsRow = this.vdb.db
      .prepare("SELECT COUNT(*) AS cnt FROM upload_sessions WHERE status = 'active'")
      .get() as { cnt: number };
    const streamCutoff = new Date(now - 60_000).toISOString();
    const streamingRow = this.vdb.db
      .prepare('SELECT COUNT(*) AS cnt FROM streaming_sessions WHERE ended_at IS NULL AND last_active_at > ?')
      .get(streamCutoff) as { cnt: number };
    const lastBackup = this.vdb.db
      .prepare('SELECT status, completed_at, created_at FROM backup_records ORDER BY created_at DESC LIMIT 1')
      .get() as { status: string; completed_at: string | null; created_at: string } | undefined;

    const recentErrorsRaw = this.vdb.db
      .prepare("SELECT action, target_id, details_json, created_at FROM audit_logs WHERE status = 'error' ORDER BY created_at DESC LIMIT 8")
      .all() as Array<{ action: string; target_id: string; details_json: string; created_at: string }>;

    const recentErrors = recentErrorsRaw.map((e) => {
      let msg = e.action;
      try {
        const parsed = JSON.parse(e.details_json) as { message?: string };
        if (parsed.message) msg = parsed.message;
      } catch {
        // ignore
      }
      return { action: e.action, targetId: e.target_id, message: msg, createdAt: e.created_at };
    });

    const dbCheck = this.vdb.quickCheck();
    const bins = await checkMediaBinaries();

    return {
      timestamp: nowIso,
      cpu: {
        model: cpuDetails.model,
        architecture: os.arch(),
        coreCount: Math.max(1, currCpu.cores.length || os.cpus().length),
        threadCount: Math.max(1, os.cpus().length),
        totalUtilizationPct: totalPct,
        perCoreUtilizationPct: perCore,
        frequencyMhz: cpuDetails.freqMhz,
        loadAvg: [
          Number(load[0].toFixed(2)),
          Number(load[1].toFixed(2)),
          Number(load[2].toFixed(2)),
        ],
        temperatureC: cpuDetails.temperatureC,
      },
      memory,
      gpu: this.cachedGpu.info,
      disks,
      network: {
        interfaces,
        totalRxBytes: totalRx,
        totalTxBytes: totalTx,
        totalRxBytesPerSec: totalRxRate,
        totalTxBytesPerSec: totalTxRate,
      },
      os: {
        name: readOsRelease(),
        kernel: os.release(),
        hostname: os.hostname(),
        systemUptimeSec: Math.round(os.uptime()),
        appUptimeSec: Math.round(process.uptime()),
        health: dbCheck === 'ok' && storageDisk.usedPct < 95 ? 'healthy' : 'degraded',
      },
      service: {
        activeUsers: Number(activeSessionsRow.users || 0),
        activeSessions: Number(activeSessionsRow.cnt || 0),
        streamingSessions: Number(streamingRow.cnt || 0),
        streamingBytesPerSec: this.sampleStreamBandwidth(),
        activeUploads: Number(activeUploadsRow.cnt || 0),
        activeTranscodes: this.transcodes.getActiveCount(),
        databaseStatus: dbCheck === 'ok' ? 'ok' : `error: ${dbCheck}`,
        storageStatus: fs.existsSync(this.cfg.storageDir) ? 'accessible' : 'missing',
        storageBytesUsed: this.cachedStorageSizes.user,
        trashBytesUsed: this.cachedStorageSizes.trash,
        tempBytesUsed: this.cachedStorageSizes.temp,
        backupStatus: lastBackup ? lastBackup.status : 'none',
        lastBackupAt: lastBackup ? lastBackup.completed_at || lastBackup.created_at : null,
        ffmpegAvailable: bins.ffmpeg,
        ffprobeAvailable: bins.ffprobe,
        recentErrors,
      },
    };
  }
}
