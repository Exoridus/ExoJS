export interface ConsumerSnapshot {
  complete: boolean;
  host: unknown;
  destroyed: boolean;
  errors: string[];
  features: { name: string; status: 'pass' | 'fail' | 'unsupported'; detail?: string }[];
  backendObserved: string;
  backendRequested: string;
  backendHealth: { deviceLost: boolean; contextLost: boolean };
  adapter?: {
    source?: string;
    vendor?: string;
    renderer?: string;
    architecture?: string;
    device?: string;
    description?: string;
    fallback?: boolean;
  } | null;
  metrics: Record<string, number[]> & { callbackCpuMs: number[]; rafCadenceMs: number[] };
  frozen?: boolean;
  readyFrameCount?: number;
  [name: string]: unknown;
}

/** Nearest-rank percentiles. Samples remain in the raw record for independent analysis. */
export const summarizeSamples = (values: number[]) => {
  if (!Array.isArray(values) || values.length === 0 || values.some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error('Metrics require nonempty, finite, nonnegative samples.');
  }

  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (fraction: number) => sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;

  return {
    count: values.length,
    min: sorted[0]!,
    median: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: sorted.at(-1)!,
    mean: values.reduce((total, value) => total + value, 0) / values.length,
  };
};

/** Fail closed: API presence, an OS inventory, or an unknown adapter never proves physical execution. */
export const admitPhysicalAdapter = (snapshot: ConsumerSnapshot, expected = 'RTX 5070 Ti') => {
  const adapter = snapshot?.adapter;

  if (adapter === null || typeof adapter !== 'object') {
    return { admitted: false, reason: 'Missing actual engine adapter evidence.' };
  }

  const identity = [adapter.vendor, adapter.renderer, adapter.architecture, adapter.device, adapter.description]
    .filter(value => typeof value === 'string')
    .join(' ');

  if (/swiftshader|llvmpipe|lavapipe|software|basic render|warp|microsoft remote/iu.test(identity) || adapter.fallback === true) {
    return { admitted: false, reason: 'Software, fallback, or remote adapter.', identity };
  }

  if (!['webgl2', 'webgpu'].includes(snapshot.backendObserved) || snapshot.backendObserved !== snapshot.backendRequested) {
    return { admitted: false, reason: 'The application used a different backend than requested.', identity };
  }

  if (snapshot.backendObserved === 'webgpu' && (adapter.source !== 'actual-engine-webgpu-device' || adapter.fallback !== false)) {
    return { admitted: false, reason: 'WebGPU physical adapter status is unproven.', identity };
  }

  if (snapshot.backendObserved === 'webgl2' && adapter.source !== 'actual-engine-webgl-context') {
    return { admitted: false, reason: 'WebGL identity was not read from the engine context.', identity };
  }

  const expectedText = expected.trim().toLowerCase();
  const exactRtxDevice = expectedText === 'rtx 5070 ti' && /(?:nvidia|10de)/iu.test(identity) && /(?:0x)?2c05\b/iu.test(identity);

  if (expectedText.length === 0 || (!identity.toLowerCase().includes(expectedText) && !exactRtxDevice)) {
    return { admitted: false, reason: 'The executing adapter does not prove the expected hardware identity.', identity };
  }

  return { admitted: true, reason: 'Actual engine adapter matches the required physical device.', identity };
};

export const summarizeConsumer = (snapshot: ConsumerSnapshot) => {
  if (snapshot.complete !== true || snapshot.errors?.length !== 0 || snapshot.features?.some(check => check.status === 'fail')) {
    throw new Error('An incomplete or failed workload cannot contribute performance results.');
  }
  if (snapshot.backendHealth?.deviceLost !== false || snapshot.backendHealth?.contextLost !== false) {
    throw new Error('A lost or unverified renderer cannot contribute performance results.');
  }
  if (
    !Array.isArray(snapshot.metrics?.drawCalls) ||
    snapshot.metrics.drawCalls.length === 0 ||
    !snapshot.metrics.drawCalls.every(value => value > 0)
  ) {
    throw new Error('Every sampled frame must contain actual draw calls.');
  }
  if (
    snapshot.metrics.callbackCpuMs.length !== snapshot.metrics.drawCalls.length ||
    snapshot.metrics.rafCadenceMs.length !== snapshot.metrics.drawCalls.length
  ) {
    throw new Error('Rendering and timing sample counts differ.');
  }

  const metrics: Record<string, ReturnType<typeof summarizeSamples>> = {};

  for (const [name, values] of Object.entries(snapshot.metrics ?? {})) {
    if (values.length > 0) {
      metrics[name] = summarizeSamples(values);
    }
  }

  const cadence = snapshot.metrics.rafCadenceMs;
  const validCadence = cadence.filter(value => value > 0);
  const nominal = validCadence.length > 0 ? summarizeSamples(validCadence).median : null;

  return {
    metrics,
    longCallbacksOver50Ms: snapshot.metrics.callbackCpuMs.filter(value => value > 50).length,
    rafIntervalsOverOneAndHalfMedian: nominal === null ? null : validCadence.filter(value => value > nominal * 1.5).length,
    presentationClaim: 'No visible presentation or physical input latency inference from animation callback timestamps.',
  };
};
