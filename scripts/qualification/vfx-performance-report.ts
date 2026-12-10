/** Pure qualification policy and statistics, shared by the runner and its tests. */
import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../ci/browser-profiles.ts';

export const VFX_SCENARIOS = [
  'black-hole',
  'inferno',
  'living-fog',
  'arcane-portal',
  'shockwave-impact-lab',
  'energy-shield',
  'fluid-playground',
] as const;

export const VFX_QUALITIES = ['Low', 'Balanced', 'High'] as const;
export type VfxScenario = (typeof VFX_SCENARIOS)[number];
export type VfxQuality = (typeof VFX_QUALITIES)[number];
export type VfxBackend = 'webgl2' | 'webgpu';

/** Explicit software canvas recipe; the shared CI profiles and hardware launches stay unchanged. */
/** Fluid scalar transport: the native example's own choice, or forced semi-Lagrangian. */
export type VfxTransport = 'native' | 'semi-lagrangian';

export const getVfxLaunchArgs = (backend: VfxBackend, software: boolean, softwareVulkan = false): string[] => {
  if (softwareVulkan && !software) {
    throw new RangeError('--software-vulkan requires --software.');
  }

  if (!software) {
    // Without WebGPU developer features Chromium reports an empty adapter description, which
    // the hardware identity check must reject.
    return backend === 'webgl2' ? ['--enable-webgl'] : ['--enable-webgpu-developer-features'];
  }

  if (backend === 'webgl2') {
    return [...CHROMIUM_WEBGL2_ARGS];
  }

  return [
    ...CHROMIUM_WEBGPU_ARGS,
    ...(softwareVulkan
      ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-vulkan=swiftshader', '--enable-features=Vulkan']
      : []),
  ];
};

export interface AdapterIdentity {
  readonly backend: VfxBackend;
  readonly source: 'webgl-debug-renderer-info' | 'webgpu-device-adapter-info' | 'unavailable';
  readonly vendor: string;
  readonly renderer: string;
  readonly architecture: string;
  readonly device: string;
  readonly fallback: boolean | null;
}

export interface AdapterVerification {
  readonly verified: boolean;
  readonly softwareDetected: boolean;
  readonly classification: 'physical-adapter-verified' | 'software-diagnostic' | 'unverified';
  readonly reason: string;
}

/** Only information from the device actually used by ExoJS can qualify hardware. */
export const verifyVfxAdapter = (identity: AdapterIdentity, required: string, software: boolean): AdapterVerification => {
  const label = `${identity.vendor} ${identity.renderer} ${identity.architecture} ${identity.device}`;
  const softwareDetected = identity.fallback === true || /swiftshader|llvmpipe|lavapipe|\bwarp\b|software|basic render driver/i.test(label);

  if (software) {
    return {
      verified: false,
      softwareDetected,
      classification: 'software-diagnostic',
      reason: 'Explicit diagnostic run; no physical GPU performance qualification is claimed.',
    };
  }

  if (identity.source === 'unavailable' || identity.renderer.trim() === '') {
    return { verified: false, softwareDetected, classification: 'unverified', reason: 'The active device label is masked or unavailable.' };
  }

  if (softwareDetected) {
    return {
      verified: false,
      softwareDetected,
      classification: 'unverified',
      reason: 'The active device is a software or fallback adapter.',
    };
  }

  const normalize = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '');
  const expected = normalize(required);

  if (expected.length < 3) {
    return {
      verified: false,
      softwareDetected,
      classification: 'unverified',
      reason: 'The expected adapter label must contain at least three letters or digits.',
    };
  }

  if (!normalize(identity.renderer).includes(expected)) {
    return { verified: false, softwareDetected, classification: 'unverified', reason: `The active device does not identify ${required}.` };
  }

  return {
    verified: true,
    softwareDetected: false,
    classification: 'physical-adapter-verified',
    reason: `The active ExoJS device explicitly identifies ${required}.`,
  };
};

export interface NumericSummary {
  readonly count: number;
  readonly min: number;
  readonly mean: number;
  readonly median: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

/** Nearest-rank percentiles preserve real observations and do not invent sub-frame precision. */
export const summarizeVfxSamples = (values: ReadonlyArray<number | null>): NumericSummary | null => {
  const sorted = values.filter((value): value is number => value !== null && Number.isFinite(value)).toSorted((a, b) => a - b);

  if (sorted.length === 0) {
    return null;
  }

  const percentile = (fraction: number): number => sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;

  return {
    count: sorted.length,
    min: sorted[0]!,
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    median: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: sorted.at(-1)!,
  };
};

export interface VfxFrameSample {
  readonly frame: number;
  readonly observedAtMs: number;
  readonly rafTimestampMs: number;
  readonly rafDeltaMs: number | null;
  readonly rawFrameDeltaMs: number;
  readonly cpuFrameMs: number;
  readonly fluidSubmissionMs: number | null;
  /** Latest asynchronously resolved engine GPU observation; may repeat and is not aligned with this frame. */
  readonly latestAvailableGpuFrameMs: number | null;
  readonly drawCalls: number;
  readonly renderPasses: number;
  readonly renderTargetChanges: number;
  readonly batches: number;
  readonly gpuMemoryBytes: number;
  readonly textureUploadBytes: number;
  readonly bufferUploadBytes: number;
  readonly downloadBytes: number;
  readonly downloadCount: number;
  readonly fluidPasses: number | null;
  readonly fluidSteps: number | null;
  readonly fluidSimulationTime: number | null;
  readonly fluidDroppedTime: number | null;
  readonly sceneElapsed: number;
}

export const summarizeVfxFrames = (samples: readonly VfxFrameSample[]) => ({
  rafDeltaMs: summarizeVfxSamples(samples.map(sample => sample.rafDeltaMs)),
  rawFrameDeltaMs: summarizeVfxSamples(samples.map(sample => sample.rawFrameDeltaMs)),
  cpuFrameMs: summarizeVfxSamples(samples.map(sample => sample.cpuFrameMs)),
  fluidSubmissionMs: summarizeVfxSamples(samples.map(sample => sample.fluidSubmissionMs)),
  latestAvailableGpuFrameMs: summarizeVfxSamples(samples.map(sample => sample.latestAvailableGpuFrameMs)),
  drawCalls: summarizeVfxSamples(samples.map(sample => sample.drawCalls)),
  renderPasses: summarizeVfxSamples(samples.map(sample => sample.renderPasses)),
  fluidPasses: summarizeVfxSamples(samples.map(sample => sample.fluidPasses)),
  fluidSteps: summarizeVfxSamples(samples.map(sample => sample.fluidSteps)),
  gpuMemoryBytes: summarizeVfxSamples(samples.map(sample => sample.gpuMemoryBytes)),
  wallSeconds: samples.length > 1 ? (samples.at(-1)!.observedAtMs - samples[0]!.observedAtMs) / 1000 : 0,
  sceneAdvanceSeconds: samples.length > 1 ? samples.at(-1)!.sceneElapsed - samples[0]!.sceneElapsed : 0,
  simulationAdvanceSeconds:
    samples.length > 1 && samples[0]!.fluidSimulationTime !== null
      ? samples.at(-1)!.fluidSimulationTime! - samples[0]!.fluidSimulationTime
      : null,
  fluidDroppedSeconds:
    samples.length > 1 && samples[0]!.fluidDroppedTime !== null ? samples.at(-1)!.fluidDroppedTime! - samples[0]!.fluidDroppedTime : null,
  downloadBytes: samples.reduce((sum, sample) => sum + sample.downloadBytes, 0),
  downloadCount: samples.reduce((sum, sample) => sum + sample.downloadCount, 0),
});
