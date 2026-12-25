export type StereoMetrics = {
  peakL: number;
  peakR: number;
  dbL: number;
  dbR: number;
  clipL: boolean;
  clipR: boolean;
  correlation: number;
  silent: boolean;
};

const INV_SQRT2 = Math.SQRT1_2;

export const linearToDbfs = (peak: number): number => (peak <= 1e-5 ? -Infinity : 20 * Math.log10(peak));

/** Maps a dBFS value onto [0, 1] using a -60..0 dBFS meter scale. */
export const dbfsToMeterRatio = (db: number): number => (Number.isFinite(db) ? Math.max(0, Math.min(1, (db + 60) / 60)) : 0);

export const formatDbfs = (db: number): string => (Number.isFinite(db) ? `${db.toFixed(1)}` : '-∞');

export const analyzeStereo = (left: Float32Array, right: Float32Array): StereoMetrics => {
  const n = Math.min(left.length, right.length);
  let peakL = 0;
  let peakR = 0;
  let sumLL = 0;
  let sumRR = 0;
  let sumLR = 0;

  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    const al = Math.abs(l);
    const ar = Math.abs(r);

    if (al > peakL) {
      peakL = al;
    }

    if (ar > peakR) {
      peakR = ar;
    }

    sumLL += l * l;
    sumRR += r * r;
    sumLR += l * r;
  }

  const denom = Math.sqrt(sumLL * sumRR);
  const silent = peakL < 1e-5 && peakR < 1e-5;
  const correlation = denom > 1e-12 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;

  return {
    peakL,
    peakR,
    dbL: linearToDbfs(peakL),
    dbR: linearToDbfs(peakR),
    clipL: peakL >= 1,
    clipR: peakR >= 1,
    correlation,
    silent,
  };
};

/** Maps a stereo (L, R) pair onto normalized goniometer (side X, mid Y) coordinates. */
export const goniometerPoint = (l: number, r: number): [number, number] => [(r - l) * INV_SQRT2, (l + r) * INV_SQRT2];

/** Render a bounded-cost stereo Lissajous goniometer with L/R/M/S graticule. */
export const drawVectorscope = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  left: Float32Array,
  right: Float32Array,
  metrics: StereoMetrics,
  colors: { trace: string; grid: string; label: string; warn: string },
) => {
  ctx.clearRect(0, 0, width, height);
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.max(12, Math.min(cx, cy) - 10);
  const diag = radius * INV_SQRT2;

  // Graticule: outer circle, M/S axes, L/R diagonals
  ctx.save();
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  // Vertical Mid (M) and Horizontal Side (S)
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  // L (-45 deg from top) and R (+45 deg from top)
  ctx.moveTo(cx - diag, cy - diag);
  ctx.lineTo(cx + diag, cy + diag);
  ctx.moveTo(cx + diag, cy - diag);
  ctx.lineTo(cx - diag, cy + diag);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = colors.label;
  ctx.font = '600 9px Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('M', cx, cy - radius - 5);
  ctx.fillText('L', cx - diag - 6, cy - diag - 4);
  ctx.fillText('R', cx + diag + 6, cy - diag - 4);

  if (metrics.silent) {
    ctx.fillStyle = colors.trace;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return;
  }

  // Bounded point count (at most 512 samples per frame)
  const n = Math.min(left.length, right.length);
  const stride = Math.max(1, Math.floor(n / 512));
  ctx.strokeStyle = metrics.correlation < -0.25 ? colors.warn : colors.trace;
  ctx.lineWidth = 1.25;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();

  let started = false;

  for (let i = 0; i < n; i += stride) {
    const [sx, my] = goniometerPoint(left[i], right[i]);
    const amp = Math.hypot(sx, my);
    // Perceptual radial compression preserves exact L/R/M/S angle while keeping quiet passages legible.
    const gain = amp > 1e-6 ? Math.min(1, amp ** 0.48) / amp : 0;
    const px = cx + Math.max(-1, Math.min(1, sx * gain)) * radius;
    const py = cy - Math.max(-1, Math.min(1, my * gain)) * radius;

    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else {
      ctx.lineTo(px, py);
    }
  }

  ctx.stroke();
  ctx.restore();
};
