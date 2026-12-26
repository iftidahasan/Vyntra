import { useEffect, useState } from 'react';
import { MiniAreaChart, ProgressBar } from '../../components/MiniChart';
import { getScopedTicket } from '../../lib/api';
import { formatBytes, formatDateTime, formatSpeed, formatUptime } from '../../lib/format';
import type { MonitoringSnapshot } from '../../types/vyntra';

export function MonitoringPage() {
  const [snap, setSnap] = useState<MonitoringSnapshot | null>(null);
  const [cpuHist, setCpuHist] = useState<number[]>([]);
  const [memHist, setMemHist] = useState<number[]>([]);
  const [rxHist, setRxHist] = useState<number[]>([]);
  const [txHist, setTxHist] = useState<number[]>([]);
  const [intervalMs, setIntervalMs] = useState(2000);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let es: EventSource | null = null;
    let active = true;

    void getScopedTicket('monitor', 'monitor')
      .then((ticket) => {
        if (!active) return;
        const url = `/api/admin/monitoring/stream?ticket=${encodeURIComponent(ticket)}&intervalMs=${intervalMs}`;
        es = new EventSource(url);
        es.onopen = () => {
          setConnected(true);
          setError('');
        };
        es.onmessage = (event) => {
          try {
            const next = JSON.parse(event.data) as MonitoringSnapshot;
            setSnap(next);
            setCpuHist((h) => [...h.slice(-29), next.cpu.totalUtilizationPct]);
            setMemHist((h) => [...h.slice(-29), next.memory.usedPct]);
            setRxHist((h) => [...h.slice(-29), next.network.totalRxBytesPerSec]);
            setTxHist((h) => [...h.slice(-29), next.network.totalTxBytesPerSec]);
          } catch {
            // ignore parse glitch
          }
        };
        es.onerror = () => {
          setConnected(false);
          setError('Live telemetry stream disconnected. Retrying...');
        };
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to start telemetry stream.');
      });

    return () => {
      active = false;
      es?.close();
    };
  }, [intervalMs]);

  if (!snap) {
    return (
      <div className="space-y-4">
        {error ? (
          <div className="rounded-xl border border-red-500/30 bg-[#1B1214] p-4 text-sm text-red-200">{error}</div>
        ) : (
          <div className="skeleton h-64 rounded-xl" />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Live Stream Control Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <span
            className={`inline-block h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-amber-400'}`}
            aria-hidden="true"
          />
          <span>{connected ? 'Live host telemetry stream active' : 'Reconnecting'}</span>
          <span className="text-slate-500">· {snap.os.hostname}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <label htmlFor="mon-interval">Refresh interval</label>
          <select
            id="mon-interval"
            value={intervalMs}
            onChange={(e) => setIntervalMs(Number(e.target.value))}
            className="rounded-lg border border-white/10 bg-[#11161F] px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value={1000}>1s</option>
            <option value={2000}>2s</option>
            <option value={5000}>5s</option>
            <option value={10000}>10s</option>
          </select>
        </div>
      </div>

      {/* CPU & Memory */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-100">CPU</h2>
              <p className="mt-0.5 truncate text-xs text-slate-400">{snap.cpu.model}</p>
            </div>
            <span className="font-mono text-2xl font-semibold text-[#38BDF8] tabular-nums">
              {snap.cpu.totalUtilizationPct.toFixed(1)}%
            </span>
          </div>
          <div className="mt-4 h-20">
            <MiniAreaChart values={cpuHist} max={100} color="#38BDF8" height={80} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-slate-500">Architecture</dt>
              <dd className="font-mono text-slate-200">{snap.cpu.architecture}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Cores / Threads</dt>
              <dd className="font-mono text-slate-200 tabular-nums">
                {snap.cpu.coreCount} / {snap.cpu.threadCount}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Frequency</dt>
              <dd className="font-mono text-slate-200 tabular-nums">
                {snap.cpu.frequencyMhz ? `${snap.cpu.frequencyMhz} MHz` : 'N/A'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Temperature</dt>
              <dd className="font-mono text-slate-200 tabular-nums">
                {snap.cpu.temperatureC !== null ? `${snap.cpu.temperatureC} °C` : 'N/A'}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-slate-400 font-mono tabular-nums">
            Load average: {snap.cpu.loadAvg.join(' / ')}
          </p>
          {snap.cpu.perCoreUtilizationPct.length > 0 && (
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {snap.cpu.perCoreUtilizationPct.map((pct, i) => (
                <div key={i}>
                  <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                    <span>Core {i}</span>
                    <span>{pct.toFixed(0)}%</span>
                  </div>
                  <div className="mt-1">
                    <ProgressBar pct={pct} height="h-1" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Memory & Swap</h2>
              <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                {formatBytes(snap.memory.usedBytes)} / {formatBytes(snap.memory.totalBytes)}
              </p>
            </div>
            <span className="font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
              {snap.memory.usedPct.toFixed(1)}%
            </span>
          </div>
          <div className="mt-4 h-20">
            <MiniAreaChart values={memHist} max={100} color="#34D399" height={80} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-slate-500">Total RAM</dt>
              <dd className="font-mono text-slate-200 tabular-nums">{formatBytes(snap.memory.totalBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Used</dt>
              <dd className="font-mono text-slate-200 tabular-nums">{formatBytes(snap.memory.usedBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Available</dt>
              <dd className="font-mono text-slate-200 tabular-nums">{formatBytes(snap.memory.availableBytes)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Swap</dt>
              <dd className="font-mono text-slate-200 tabular-nums">
                {snap.memory.swapTotalBytes > 0
                  ? `${formatBytes(snap.memory.swapUsedBytes)} / ${formatBytes(snap.memory.swapTotalBytes)}`
                  : 'N/A'}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* GPU + OS */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <h2 className="text-sm font-semibold text-slate-100">GPU acceleration</h2>
          {!snap.gpu.available ? (
            <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#0A0D12] p-4">
              <p className="text-sm font-medium text-slate-200">No supported GPU detected</p>
              <p className="mt-1 text-xs text-slate-400">
                Running in full CPU-only mode. NVIDIA and AMD GPUs are detected automatically when installed.
              </p>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-xs text-slate-500">
                <div>Utilization: N/A</div>
                <div>VRAM: N/A</div>
                <div>Temperature: N/A</div>
                <div>Power: N/A</div>
                <div>Encoder: N/A</div>
                <div>Decoder: N/A</div>
              </dl>
            </div>
          ) : (
            <div className="mt-4">
              <p className="text-sm font-medium text-slate-100">
                {snap.gpu.vendor} — {snap.gpu.model}
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                <div>
                  <dt className="text-slate-500">Utilization</dt>
                  <dd className="font-mono text-slate-200">{snap.gpu.utilizationPct !== null ? `${snap.gpu.utilizationPct}%` : 'N/A'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">VRAM</dt>
                  <dd className="font-mono text-slate-200">
                    {snap.gpu.vramTotalBytes !== null
                      ? `${formatBytes(snap.gpu.vramUsedBytes)} / ${formatBytes(snap.gpu.vramTotalBytes)}`
                      : 'N/A'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Temperature</dt>
                  <dd className="font-mono text-slate-200">{snap.gpu.temperatureC !== null ? `${snap.gpu.temperatureC} °C` : 'N/A'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Power</dt>
                  <dd className="font-mono text-slate-200">{snap.gpu.powerWatts !== null ? `${snap.gpu.powerWatts} W` : 'N/A'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Encoder / Decoder</dt>
                  <dd className="font-mono text-slate-200">
                    {snap.gpu.encoderUtilPct !== null ? `${snap.gpu.encoderUtilPct}%` : 'N/A'} /{' '}
                    {snap.gpu.decoderUtilPct !== null ? `${snap.gpu.decoderUtilPct}%` : 'N/A'}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
          <h2 className="text-sm font-semibold text-slate-100">Operating system</h2>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-xs">
            <div>
              <dt className="text-slate-500">OS</dt>
              <dd className="mt-0.5 text-slate-200">{snap.os.name}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Kernel</dt>
              <dd className="mt-0.5 font-mono text-slate-200">{snap.os.kernel}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Hostname</dt>
              <dd className="mt-0.5 font-mono text-slate-200">{snap.os.hostname}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Health</dt>
              <dd className="mt-0.5 capitalize text-slate-200">{snap.os.health}</dd>
            </div>
            <div>
              <dt className="text-slate-500">System uptime</dt>
              <dd className="mt-0.5 font-mono text-slate-200 tabular-nums">{formatUptime(snap.os.systemUptimeSec)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Vyntra uptime</dt>
              <dd className="mt-0.5 font-mono text-slate-200 tabular-nums">{formatUptime(snap.os.appUptimeSec)}</dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Disks */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
        <h2 className="text-sm font-semibold text-slate-100">Storage volumes</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-slate-400">
                <th className="py-2 pr-4 font-medium">Volume</th>
                <th className="py-2 pr-4 text-right font-medium">Capacity</th>
                <th className="py-2 pr-4 text-right font-medium">Used / Free</th>
                <th className="py-2 pr-4 text-right font-medium">Read / Write</th>
                <th className="py-2 text-right font-medium">Health</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {snap.disks.map((d) => (
                <tr key={d.mountPoint}>
                  <td className="py-2.5 pr-4">
                    <p className="text-slate-100">{d.device}</p>
                    <p className="font-mono text-[11px] text-slate-500">{d.mountPoint}</p>
                  </td>
                  <td className="py-2.5 pr-4 text-right font-mono text-slate-200 tabular-nums">{formatBytes(d.totalBytes)}</td>
                  <td className="py-2.5 pr-4 text-right font-mono text-slate-300 tabular-nums">
                    {formatBytes(d.usedBytes)} / {formatBytes(d.freeBytes)} ({d.usedPct.toFixed(1)}%)
                  </td>
                  <td className="py-2.5 pr-4 text-right font-mono text-slate-300 tabular-nums">
                    {d.readBytesPerSec !== null ? formatSpeed(d.readBytesPerSec) : 'N/A'} /{' '}
                    {d.writeBytesPerSec !== null ? formatSpeed(d.writeBytesPerSec) : 'N/A'}
                  </td>
                  <td className="py-2.5 text-right capitalize text-slate-200">{d.health}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Network */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Network</h2>
          <p className="font-mono text-xs text-slate-300 tabular-nums">
            Down: {formatSpeed(snap.network.totalRxBytesPerSec)} · Up: {formatSpeed(snap.network.totalTxBytesPerSec)}
          </p>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-[11px] text-slate-400">Download rate</p>
            <div className="h-14">
              <MiniAreaChart values={rxHist} max={Math.max(1024, ...rxHist)} color="#38BDF8" height={56} />
            </div>
          </div>
          <div>
            <p className="mb-1 text-[11px] text-slate-400">Upload rate</p>
            <div className="h-14">
              <MiniAreaChart values={txHist} max={Math.max(1024, ...txHist)} color="#A78BFA" height={56} />
            </div>
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-slate-400">
                <th className="py-2 pr-4 font-medium">Interface</th>
                <th className="py-2 pr-4 font-medium">IP addresses</th>
                <th className="py-2 pr-4 text-right font-medium">Total RX</th>
                <th className="py-2 text-right font-medium">Total TX</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {snap.network.interfaces.map((iface) => (
                <tr key={iface.name}>
                  <td className="py-2 pr-4 font-mono text-slate-100">{iface.name}</td>
                  <td className="py-2 pr-4 font-mono text-slate-400">{iface.addresses.join(', ') || '—'}</td>
                  <td className="py-2 pr-4 text-right font-mono text-slate-300 tabular-nums">{formatBytes(iface.rxBytes)}</td>
                  <td className="py-2 text-right font-mono text-slate-300 tabular-nums">{formatBytes(iface.txBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Vyntra Service */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11161F] p-5">
        <h2 className="text-sm font-semibold text-slate-100">Vyntra service status</h2>
        <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-slate-500">Active users / sessions</dt>
            <dd className="mt-0.5 font-mono text-slate-100 tabular-nums">
              {snap.service.activeUsers} / {snap.service.activeSessions}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Active streams</dt>
            <dd className="mt-0.5 font-mono text-slate-100 tabular-nums">
              {snap.service.streamingSessions} ({formatSpeed(snap.service.streamingBytesPerSec)})
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Uploads / Transcodes</dt>
            <dd className="mt-0.5 font-mono text-slate-100 tabular-nums">
              {snap.service.activeUploads} / {snap.service.activeTranscodes}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Database / Storage</dt>
            <dd className="mt-0.5 font-mono text-slate-100">
              {snap.service.databaseStatus} / {snap.service.storageStatus}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">FFmpeg / FFprobe</dt>
            <dd className="mt-0.5 font-mono text-slate-100">
              {snap.service.ffmpegAvailable ? 'Available' : 'Missing'} / {snap.service.ffprobeAvailable ? 'Available' : 'Missing'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Backup status</dt>
            <dd className="mt-0.5 capitalize text-slate-100">{snap.service.backupStatus}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Last backup</dt>
            <dd className="mt-0.5 text-slate-200">{formatDateTime(snap.service.lastBackupAt)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Trash / Temp size</dt>
            <dd className="mt-0.5 font-mono text-slate-200 tabular-nums">
              {formatBytes(snap.service.trashBytesUsed)} / {formatBytes(snap.service.tempBytesUsed)}
            </dd>
          </div>
        </dl>

        {snap.service.recentErrors.length > 0 && (
          <div className="mt-5 border-t border-white/[0.07] pt-4">
            <h3 className="text-xs font-semibold text-red-300">Recent application errors</h3>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-300">
              {snap.service.recentErrors.map((err, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="truncate">{err.message}</span>
                  <span className="text-slate-500 shrink-0 tabular-nums">{formatDateTime(err.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
