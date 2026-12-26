import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { VyntraConfig } from './config.ts';
import type { VyntraDB } from './db.ts';
import { newId, resolveSafePath } from './security.ts';

export interface GpuInfo {
  available: boolean;
  message: string;
  vendor: string | null;
  model: string | null;
  utilizationPct: number | null;
  vramTotalBytes: number | null;
  vramUsedBytes: number | null;
  temperatureC: number | null;
  powerWatts: number | null;
  encoderUtilPct: number | null;
  decoderUtilPct: number | null;
  hardwareAccelBackends: string[];
}

function runCapture(cmd: string, args: string[], timeoutMs = 4000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      resolve({ code, stdout, stderr });
    };

    try {
      const child = spawn(cmd, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(-1);
      }, timeoutMs);
      child.stdout.on('data', (d) => {
        if (stdout.length < 512 * 1024) stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        if (stderr.length < 64 * 1024) stderr += d.toString('utf8');
      });
      child.on('error', () => {
        clearTimeout(timer);
        finish(-1);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        finish(code ?? -1);
      });
    } catch {
      finish(-1);
    }
  });
}

let cachedBinaryStatus: { ffmpeg: boolean; ffprobe: boolean; hwaccels: string[] } | null = null;

export async function checkMediaBinaries(): Promise<{ ffmpeg: boolean; ffprobe: boolean; hwaccels: string[] }> {
  if (cachedBinaryStatus) return cachedBinaryStatus;
  const [ff, fp, hw] = await Promise.all([
    runCapture('ffmpeg', ['-version'], 3000),
    runCapture('ffprobe', ['-version'], 3000),
    runCapture('ffmpeg', ['-hide_banner', '-hwaccels'], 3000),
  ]);
  const hwaccels =
    hw.code === 0
      ? hw.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.toLowerCase().includes('hardware acceleration'))
      : [];
  cachedBinaryStatus = { ffmpeg: ff.code === 0, ffprobe: fp.code === 0, hwaccels };
  return cachedBinaryStatus;
}

export async function detectGpu(): Promise<GpuInfo> {
  const bins = await checkMediaBinaries();

  // 1. Check NVIDIA GPU via nvidia-smi
  const nv = await runCapture(
    'nvidia-smi',
    [
      '--query-gpu=name,utilization.gpu,memory.total,memory.used,temperature.gpu,power.draw,utilization.encoder,utilization.decoder',
      '--format=csv,noheader,nounits',
    ],
    2500
  );
  if (nv.code === 0 && nv.stdout.trim()) {
    const first = nv.stdout.trim().split('\n')[0].split(',').map((s) => s.trim());
    const numOrNull = (v?: string) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const vramTotalMb = numOrNull(first[2]);
    const vramUsedMb = numOrNull(first[3]);
    return {
      available: true,
      message: 'NVIDIA GPU detected',
      vendor: 'NVIDIA',
      model: first[0] || 'NVIDIA GPU',
      utilizationPct: numOrNull(first[1]),
      vramTotalBytes: vramTotalMb !== null ? vramTotalMb * 1024 * 1024 : null,
      vramUsedBytes: vramUsedMb !== null ? vramUsedMb * 1024 * 1024 : null,
      temperatureC: numOrNull(first[4]),
      powerWatts: numOrNull(first[5]),
      encoderUtilPct: numOrNull(first[6]),
      decoderUtilPct: numOrNull(first[7]),
      hardwareAccelBackends: bins.hwaccels.filter((b) => ['cuda', 'nvenc', 'nvdec'].includes(b.toLowerCase())),
    };
  }

  // 2. Check Linux DRM render nodes for AMD / Intel GPUs
  try {
    const drmPath = '/sys/class/drm';
    if (fs.existsSync(drmPath)) {
      const cards = fs.readdirSync(drmPath).filter((d) => /^card\d+$/.test(d));
      for (const card of cards) {
        const vendorPath = path.join(drmPath, card, 'device', 'vendor');
        if (!fs.existsSync(vendorPath)) continue;
        const vendorId = fs.readFileSync(vendorPath, 'utf8').trim().toLowerCase();
        if (vendorId === '0x1002' || vendorId === '0x10de') {
          const isAmd = vendorId === '0x1002';
          let util: number | null = null;
          const busyPath = path.join(drmPath, card, 'device', 'gpu_busy_percent');
          if (fs.existsSync(busyPath)) {
            const n = Number(fs.readFileSync(busyPath, 'utf8').trim());
            if (Number.isFinite(n)) util = n;
          }
          let vramTotal: number | null = null;
          let vramUsed: number | null = null;
          const vtPath = path.join(drmPath, card, 'device', 'mem_info_vram_total');
          const vuPath = path.join(drmPath, card, 'device', 'mem_info_vram_used');
          if (fs.existsSync(vtPath)) {
            const n = Number(fs.readFileSync(vtPath, 'utf8').trim());
            if (Number.isFinite(n)) vramTotal = n;
          }
          if (fs.existsSync(vuPath)) {
            const n = Number(fs.readFileSync(vuPath, 'utf8').trim());
            if (Number.isFinite(n)) vramUsed = n;
          }
          return {
            available: true,
            message: isAmd ? 'AMD GPU detected' : 'NVIDIA GPU detected',
            vendor: isAmd ? 'AMD' : 'NVIDIA',
            model: isAmd ? `AMD DRM Device (${card})` : `NVIDIA DRM Device (${card})`,
            utilizationPct: util,
            vramTotalBytes: vramTotal,
            vramUsedBytes: vramUsed,
            temperatureC: null,
            powerWatts: null,
            encoderUtilPct: null,
            decoderUtilPct: null,
            hardwareAccelBackends: bins.hwaccels.filter((b) => ['vaapi', 'vulkan', 'amf'].includes(b.toLowerCase())),
          };
        }
      }
    }
  } catch {
    // ignore DRM read errors
  }

  return {
    available: false,
    message: 'No supported GPU detected',
    vendor: null,
    model: null,
    utilizationPct: null,
    vramTotalBytes: null,
    vramUsedBytes: null,
    temperatureC: null,
    powerWatts: null,
    encoderUtilPct: null,
    decoderUtilPct: null,
    hardwareAccelBackends: [],
  };
}

function parseFrameRate(raw?: string): number | null {
  if (!raw || raw === '0/0') return null;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (b > 0 && Number.isFinite(a / b)) return Number((a / b).toFixed(3));
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function extractAndSaveMetadata(
  vdb: VyntraDB,
  cfg: VyntraConfig,
  fileId: string,
  filePath: string,
  category: string
): Promise<void> {
  const now = new Date().toISOString();
  if (!['video', 'movie', 'tv', 'audio', 'image'].includes(category)) {
    return;
  }

  const bins = await checkMediaBinaries();
  if (!bins.ffprobe) {
    vdb.db
      .prepare(
        `INSERT INTO media_metadata (file_id, extracted_at, extraction_error)
         VALUES (?, ?, ?)
         ON CONFLICT(file_id) DO UPDATE SET extracted_at = excluded.extracted_at, extraction_error = excluded.extraction_error`
      )
      .run(fileId, now, 'ffprobe is not installed on this host');
    return;
  }

  try {
    const probe = await runCapture(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      12000
    );
    if (probe.code !== 0 || !probe.stdout.trim()) {
      throw new Error('ffprobe could not parse this media file');
    }

    const data = JSON.parse(probe.stdout) as {
      format?: {
        duration?: string;
        bit_rate?: string;
        format_name?: string;
        tags?: Record<string, string>;
      };
      streams?: Array<{
        index: number;
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        channels?: number;
        sample_rate?: string;
        disposition?: { attached_pic?: number };
        tags?: Record<string, string>;
      }>;
    };

    const streams = data.streams || [];
    const format = data.format || {};
    const tags = Object.fromEntries(
      Object.entries(format.tags || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
    );

    const videoStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
    const audioStreams = streams.filter((s) => s.codec_type === 'audio');
    const subStreams = streams.filter((s) => s.codec_type === 'subtitle');

    const audioTracks = audioStreams.map((s, idx) => ({
      index: idx,
      streamIndex: s.index,
      codec: s.codec_name || 'unknown',
      channels: s.channels || null,
      sampleRate: s.sample_rate ? Number(s.sample_rate) : null,
      language: s.tags?.language || s.tags?.LANGUAGE || 'und',
      title: s.tags?.title || s.tags?.TITLE || `Audio ${idx + 1}`,
    }));

    const subtitleTracks = subStreams.map((s, idx) => ({
      index: idx,
      streamIndex: s.index,
      codec: s.codec_name || 'unknown',
      language: s.tags?.language || s.tags?.LANGUAGE || 'und',
      title: s.tags?.title || s.tags?.TITLE || `Subtitle ${idx + 1}`,
    }));

    const duration = format.duration ? Number(format.duration) : null;
    const bitrate = format.bit_rate ? Math.round(Number(format.bit_rate)) : null;

    let thumbnailKey: string | null = null;
    let coverKey: string | null = null;

    if (bins.ffmpeg) {
      if (['video', 'movie', 'tv'].includes(category) && videoStream) {
        const key = `${fileId}.jpg`;
        const outPath = resolveSafePath(cfg.thumbnailsDir, key);
        const seekSec = duration && duration > 4 ? Math.min(Math.floor(duration * 0.12), 180) : 0;
        const thumbRes = await runCapture(
          'ffmpeg',
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            String(seekSec),
            '-i',
            filePath,
            '-frames:v',
            '1',
            '-vf',
            'scale=640:-2',
            '-q:v',
            '4',
            outPath,
          ],
          15000
        );
        if (thumbRes.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
          thumbnailKey = key;
        }
      } else if (category === 'image') {
        const key = `${fileId}.jpg`;
        const outPath = resolveSafePath(cfg.thumbnailsDir, key);
        const thumbRes = await runCapture(
          'ffmpeg',
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            filePath,
            '-vf',
            "scale='min(480,iw)':-2",
            '-q:v',
            '4',
            outPath,
          ],
          10000
        );
        if (thumbRes.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
          thumbnailKey = key;
        }
      } else if (category === 'audio') {
        const attachedPic = streams.find((s) => s.disposition?.attached_pic === 1);
        if (attachedPic) {
          const key = `${fileId}_cover.jpg`;
          const outPath = resolveSafePath(cfg.thumbnailsDir, key);
          const covRes = await runCapture(
            'ffmpeg',
            [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              filePath,
              '-an',
              '-vcodec',
              'mjpeg',
              '-frames:v',
              '1',
              outPath,
            ],
            8000
          );
          if (covRes.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
            coverKey = key;
            thumbnailKey = key;
          }
        }
      }
    }

    vdb.db
      .prepare(
        `INSERT INTO media_metadata (
          file_id, title, artist, album, duration_seconds, width, height,
          video_codec, audio_codec, frame_rate, bitrate, container_format,
          audio_tracks_json, subtitle_tracks_json, thumbnail_key, cover_key,
          date_taken, extracted_at, extraction_error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(file_id) DO UPDATE SET
          title = excluded.title,
          artist = excluded.artist,
          album = excluded.album,
          duration_seconds = excluded.duration_seconds,
          width = excluded.width,
          height = excluded.height,
          video_codec = excluded.video_codec,
          audio_codec = excluded.audio_codec,
          frame_rate = excluded.frame_rate,
          bitrate = excluded.bitrate,
          container_format = excluded.container_format,
          audio_tracks_json = excluded.audio_tracks_json,
          subtitle_tracks_json = excluded.subtitle_tracks_json,
          thumbnail_key = excluded.thumbnail_key,
          cover_key = excluded.cover_key,
          date_taken = excluded.date_taken,
          extracted_at = excluded.extracted_at,
          extraction_error = NULL`
      )
      .run(
        fileId,
        tags.title || null,
        tags.artist || tags.album_artist || null,
        tags.album || null,
        duration && Number.isFinite(duration) ? duration : null,
        videoStream?.width || null,
        videoStream?.height || null,
        videoStream?.codec_name || null,
        audioStreams[0]?.codec_name || null,
        parseFrameRate(videoStream?.avg_frame_rate || videoStream?.r_frame_rate),
        bitrate && Number.isFinite(bitrate) ? bitrate : null,
        format.format_name || null,
        JSON.stringify(audioTracks),
        JSON.stringify(subtitleTracks),
        thumbnailKey,
        coverKey,
        tags.creation_time || tags.date || null,
        now
      );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Metadata extraction failed';
    try {
      vdb.db
        .prepare(
          `INSERT INTO media_metadata (file_id, extracted_at, extraction_error)
           VALUES (?, ?, ?)
           ON CONFLICT(file_id) DO UPDATE SET extracted_at = excluded.extracted_at, extraction_error = excluded.extraction_error`
        )
        .run(fileId, now, msg);
    } catch {
      // DB may have closed during restore or shutdown
    }
  }
}

export class TranscodeManager {
  private readonly activeProcesses = new Map<string, ChildProcess>();
  private readonly vdb: VyntraDB;
  private readonly cfg: VyntraConfig;

  constructor(vdb: VyntraDB, cfg: VyntraConfig) {
    this.vdb = vdb;
    this.cfg = cfg;
    // Mark any leftover running jobs from a previous crash as failed
    this.vdb.db
      .prepare("UPDATE transcoding_jobs SET status = 'failed', error_message = 'Server restarted during transcode', finished_at = ? WHERE status = 'running'")
      .run(new Date().toISOString());
  }

  public getActiveCount(): number {
    return this.activeProcesses.size;
  }

  public async enqueue(
    ownerId: string,
    fileId: string,
    sourcePath: string,
    profile: '480p' | '720p' | '1080p' | 'audio_mp3',
    durationSeconds: number | null
  ): Promise<{ id: string; status: string; encoder: string }> {
    const maxJobs = Math.max(1, this.vdb.getIntSetting('max_concurrent_transcodes', this.cfg.maxConcurrentTranscodes));
    if (this.activeProcesses.size >= maxJobs) {
      throw new Error(`Maximum concurrent transcoding jobs reached (${maxJobs}). Cancel or wait for an existing job.`);
    }

    const bins = await checkMediaBinaries();
    if (!bins.ffmpeg) {
      throw new Error('FFmpeg is not installed on this server');
    }

    const gpu = await detectGpu();
    const accelSetting = this.vdb.getSetting('gpu_acceleration', 'auto');
    let encoder = profile === 'audio_mp3' ? 'libmp3lame' : 'libx264';
    if (profile !== 'audio_mp3' && accelSetting !== 'cpu' && gpu.available) {
      if (gpu.vendor === 'NVIDIA' && gpu.hardwareAccelBackends.includes('nvenc')) {
        encoder = 'h264_nvenc';
      } else if (gpu.vendor === 'AMD' && gpu.hardwareAccelBackends.includes('vaapi')) {
        encoder = 'h264_vaapi';
      }
    }

    const id = newId();
    const outputKey = id;
    const outDir = resolveSafePath(this.cfg.transcodedDir, outputKey);
    fs.mkdirSync(outDir, { recursive: true, mode: 0o750 });

    const now = new Date().toISOString();
    this.vdb.db
      .prepare(
        `INSERT INTO transcoding_jobs (id, owner_id, file_id, profile, encoder, status, progress_pct, output_key, started_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'running', 0, ?, ?, ?)`
      )
      .run(id, ownerId, fileId, profile, encoder, outputKey, now, now);

    const args = this.buildArgs(sourcePath, outDir, profile, encoder);
    const child = spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    this.activeProcesses.set(id, child);

    let lastUpdate = 0;
    let errTail = '';

    child.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      errTail = (errTail + txt).slice(-1200);
      if (durationSeconds && durationSeconds > 0) {
        const match = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(txt);
        if (match) {
          const secs = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
          const pct = Math.min(99, Math.max(0, Number(((secs / durationSeconds) * 100).toFixed(1))));
          const nowMs = Date.now();
          if (nowMs - lastUpdate > 1000) {
            lastUpdate = nowMs;
            this.vdb.db.prepare('UPDATE transcoding_jobs SET progress_pct = ? WHERE id = ?').run(pct, id);
          }
        }
      }
    });

    child.on('error', (err) => {
      this.activeProcesses.delete(id);
      this.vdb.db
        .prepare("UPDATE transcoding_jobs SET status = 'failed', error_message = ?, finished_at = ? WHERE id = ?")
        .run(err.message, new Date().toISOString(), id);
    });

    child.on('close', (code) => {
      this.activeProcesses.delete(id);
      const current = this.vdb.db
        .prepare('SELECT status FROM transcoding_jobs WHERE id = ?')
        .get(id) as { status: string } | undefined;
      if (!current || current.status === 'cancelled') return;

      if (code === 0) {
        this.vdb.db
          .prepare("UPDATE transcoding_jobs SET status = 'completed', progress_pct = 100, finished_at = ? WHERE id = ?")
          .run(new Date().toISOString(), id);
      } else {
        this.vdb.db
          .prepare("UPDATE transcoding_jobs SET status = 'failed', error_message = ?, finished_at = ? WHERE id = ?")
          .run(errTail.trim().slice(-400) || `FFmpeg exited with code ${code}`, new Date().toISOString(), id);
      }
    });

    return { id, status: 'running', encoder };
  }

  private buildArgs(sourcePath: string, outDir: string, profile: string, encoder: string): string[] {
    if (profile === 'audio_mp3') {
      return [
        '-y',
        '-hide_banner',
        '-i',
        sourcePath,
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        path.join(outDir, 'audio.mp3'),
      ];
    }

    const scaleMap: Record<string, string> = {
      '480p': 'scale=-2:480',
      '720p': 'scale=-2:720',
      '1080p': 'scale=-2:1080',
    };
    const bitrateMap: Record<string, string> = {
      '480p': '1200k',
      '720p': '2800k',
      '1080p': '5000k',
    };
    const vf = scaleMap[profile] || 'scale=-2:720';
    const bv = bitrateMap[profile] || '2500k';
    const playlist = path.join(outDir, 'master.m3u8');
    const segPattern = path.join(outDir, 'seg_%03d.ts');

    const base = ['-y', '-hide_banner', '-i', sourcePath, '-vf', vf, '-c:v', encoder];
    if (encoder === 'libx264') {
      base.push('-preset', 'veryfast', '-crf', '23');
    }
    base.push(
      '-b:v',
      bv,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ac',
      '2',
      '-hls_time',
      '4',
      '-hls_list_size',
      '0',
      '-hls_segment_filename',
      segPattern,
      '-f',
      'hls',
      playlist
    );
    return base;
  }

  public cancel(jobId: string): boolean {
    const proc = this.activeProcesses.get(jobId);
    if (proc) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.activeProcesses.delete(jobId);
    }
    const job = this.vdb.db
      .prepare('SELECT output_key FROM transcoding_jobs WHERE id = ?')
      .get(jobId) as { output_key: string | null } | undefined;
    if (!job) return false;
    this.vdb.db
      .prepare("UPDATE transcoding_jobs SET status = 'cancelled', finished_at = ? WHERE id = ?")
      .run(new Date().toISOString(), jobId);
    if (job.output_key) {
      try {
        const dir = resolveSafePath(this.cfg.transcodedDir, job.output_key);
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    return true;
  }

  public removeJobOutput(jobId: string): void {
    this.cancel(jobId);
    const job = this.vdb.db
      .prepare('SELECT output_key FROM transcoding_jobs WHERE id = ?')
      .get(jobId) as { output_key: string | null } | undefined;
    if (job?.output_key) {
      try {
        fs.rmSync(resolveSafePath(this.cfg.transcodedDir, job.output_key), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    this.vdb.db.prepare('DELETE FROM transcoding_jobs WHERE id = ?').run(jobId);
  }

  public shutdown(): void {
    for (const [, proc] of this.activeProcesses) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.activeProcesses.clear();
  }
}
