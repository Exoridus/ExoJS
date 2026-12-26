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

export type VectorscopeState = {
  gain: number;
  trails: Array<{ points: Float32Array; count: number; warn: boolean }>;
};

export const createVectorscopeState = (): VectorscopeState => ({
  gain: 1,
  trails: [],
});

/** Render a bounded-cost stereo Lissajous goniometer with adaptive display gain, trails, and L/R/M/S graticule. */
export const drawVectorscope = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  left: Float32Array,
  right: Float32Array,
  metrics: StereoMetrics,
  colors: { trace: string; grid: string; label: string; warn: string },
  state?: VectorscopeState,
) => {
  ctx.clearRect(0, 0, width, height);
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.max(12, Math.min(cx, cy) - 10);
  const diag = radius * INV_SQRT2;

  // Graticule: outer circle, inner -6 dB reference ring, M/S axes, L/R diagonals
  ctx.save();
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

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
  ctx.globalAlpha = 0.65;
  ctx.fillText('S', cx + radius + 5, cy);
  ctx.globalAlpha = 1;

  if (metrics.silent) {
    if (state) {
      state.gain = Math.max(1, state.gain * 0.92);
      state.trails.length = 0;
    }

    ctx.fillStyle = colors.trace;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    return;
  }

  // Bounded point count (at most 512 samples per frame)
  const n = Math.min(left.length, right.length);
  const stride = Math.max(1, Math.floor(n / 512));

  // Measure RMS and frame vector peak for stable, expressive adaptive display gain (preserving exact L/R/M/S angles).
  let maxVec = 0;
  let sumSq = 0;
  let samples = 0;

  for (let i = 0; i < n; i += stride) {
    const [sx, my] = goniometerPoint(left[i], right[i]);
    const sq = sx * sx + my * my;
    const amp = Math.sqrt(sq);
    sumSq += sq;
    samples++;

    if (amp > maxVec) {
      maxVec = amp;
    }
  }

  const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
  const refLevel = Math.max(rms, maxVec * 0.35);
  const targetGain = refLevel > 1e-5 ? Math.max(1, Math.min(32, 0.48 / refLevel)) : 1;
  let displayGain = targetGain;

  if (state) {
    // Fast attack on louder peaks, smooth release during swells so stereo dynamics breathe without pumping.
    const alpha = targetGain < state.gain ? 0.3 : 0.06;
    state.gain = state.gain + (targetGain - state.gain) * alpha;
    displayGain = state.gain;
  }

  const pointCount = Math.ceil(n / stride);
  const currentPts = new Float32Array(pointCount * 2);
  let idx = 0;

  for (let i = 0; i < n; i += stride) {
    const [sx, my] = goniometerPoint(left[i], right[i]);
    const gx = sx * displayGain;
    const gy = my * displayGain;
    const rad = Math.hypot(gx, gy);
    // Soft radial knee near the rim preserves exact phase angle while keeping peaks legible inside the circle.
    const scaledRad = rad > 0.9 ? 0.9 + 0.08 * Math.tanh((rad - 0.9) * 2.5) : rad;
    const k = rad > 1e-9 ? scaledRad / rad : 0;
    currentPts[idx++] = cx + gx * k * radius;
    currentPts[idx++] = cy - gy * k * radius;
  }

  const warn = metrics.correlation < -0.25;

  // Draw 5-frame translucent phosphor persistence trails (oldest faintest) so Lissajous geometry stays readable.
  if (state) {
    for (let t = 0; t < state.trails.length; t++) {
      const trail = state.trails[t];
      const alpha = ((t + 1) / (state.trails.length + 1)) * 0.22;
      ctx.strokeStyle = trail.warn ? colors.warn : colors.trace;
      ctx.lineWidth = 0.75;
      ctx.globalAlpha = alpha;
      ctx.beginPath();

      for (let p = 0; p < trail.count; p++) {
        const px = trail.points[p * 2];
        const py = trail.points[p * 2 + 1];

        if (p === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }

      ctx.stroke();
    }

    state.trails.push({ points: currentPts, count: pointCount, warn });

    if (state.trails.length > 5) {
      state.trails.shift();
    }
  }

  // Translucent fine vector filament + crisp luminous phosphor points prevent opaque blob overdraw.
  const activeColor = warn ? colors.warn : colors.trace;
  ctx.strokeStyle = activeColor;
  ctx.lineWidth = 0.85;
  ctx.globalAlpha = 0.36;
  ctx.beginPath();

  for (let p = 0; p < pointCount; p++) {
    const px = currentPts[p * 2];
    const py = currentPts[p * 2 + 1];

    if (p === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }

  ctx.stroke();

  ctx.fillStyle = activeColor;
  ctx.globalAlpha = 0.82;

  for (let p = 0; p < pointCount; p++) {
    ctx.fillRect(currentPts[p * 2] - 0.75, currentPts[p * 2 + 1] - 0.75, 1.5, 1.5);
  }

  // Subtle adaptive scale readout in bottom-right corner when gain boost is active.
  const gainDb = 20 * Math.log10(Math.max(1, displayGain));

  if (gainDb >= 1) {
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = colors.label;
    ctx.font = '600 8.5px Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`+${Math.round(gainDb)}dB`, width - 4, height - 3);
  }

  ctx.restore();
};
