export function MiniAreaChart({
  values,
  max = 100,
  color = '#38BDF8',
  height = 84,
}: {
  values: number[];
  max?: number;
  color?: string;
  height?: number;
}) {
  const safeVals = values.length > 1 ? values : [0, ...values];
  const width = 320;
  const effectiveMax = Math.max(max, ...safeVals, 1);

  const points = safeVals.map((v, i) => {
    const x = (i / Math.max(1, safeVals.length - 1)) * width;
    const y = height - (Math.min(effectiveMax, Math.max(0, v)) / effectiveMax) * (height - 8) - 4;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = `M ${points.join(' L ')}`;
  const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-full w-full overflow-visible"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={areaPath} fill={color} fillOpacity={0.12} />
      <path d={linePath} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ProgressBar({
  pct,
  tone = 'accent',
  height = 'h-1.5',
}: {
  pct: number;
  tone?: 'accent' | 'warning' | 'danger' | 'success';
  height?: string;
}) {
  const clamped = Math.min(100, Math.max(0, pct));
  const fill =
    tone === 'danger'
      ? 'bg-red-500'
      : tone === 'warning'
      ? 'bg-amber-500'
      : tone === 'success'
      ? 'bg-emerald-500'
      : 'bg-[#38BDF8]';

  return (
    <div className={`w-full overflow-hidden rounded-full bg-white/[0.08] ${height}`}>
      <div className={`${height} rounded-full transition-all duration-300 ${fill}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}
