/// <reference lib="dom" />

import type { ParticleDiagnostics3D } from '@codexo/exojs/vfx/3d';

import { type AdapterIdentity, summarizeVfxSamples } from '../vfx-performance-report.ts';

export const SCENARIOS = [
  'dense',
  'sparse',
  'churn',
  'shared',
  'independent',
  'moving',
  'world',
  'camera',
  'invisible',
  'multi-view',
  'morph',
  'surface',
  'collisions',
  'sub-emission',
  'soft',
  'mesh',
  'trails',
  'distortion',
  'atmosphere',
  'hybrid',
] as const;
export type Scenario = (typeof SCENARIOS)[number];
export type Backend = 'webgl2' | 'webgpu';
export type Execution = 'auto' | 'cpu' | 'gpu';

export interface Settings {
  readonly backend: Backend;
  readonly execution: Execution;
  readonly scenario: Scenario;
  readonly capacity: number;
  readonly emitters: number;
  readonly width: number;
  readonly height: number;
  readonly warmup: number;
  readonly frames: number;
  readonly particleSize: number;
  readonly gpuTiming: boolean;
}

export interface FrameSample {
  readonly frame: number;
  readonly simulationSeconds: number;
  readonly rafDeltaMs: number;
  readonly cpuFrameMs: number;
  readonly authoringMs: number;
  readonly simulationUpdateMs: number;
  readonly drawSubmissionMs: number;
  readonly latestNativeGpuMs: number | null;
  readonly drawCalls: number;
  readonly renderPasses: number;
  readonly uploadedBufferBytes: number;
  readonly uploadedTextureBytes: number;
  readonly downloadedBytes: number;
  readonly accountedGpuBytes: number | null;
  readonly jsHeapBytes: number | null;
}

export interface Observation {
  status: 'starting' | 'running' | 'collecting' | 'complete' | 'failed';
  error: string | null;
  adapter: AdapterIdentity | null;
  gpuTimingEnabled: boolean;
  startupMs: number | null;
  sceneCreationMs: number | null;
  queueCompletionWallMs: number | null;
  diagnosticReadbackWallMs: number | null;
  diagnostics: ParticleDiagnostics3D[];
  samples: FrameSample[];
  initialFrames: FrameSample[];
  metadata: Record<string, unknown>;
  gpuErrors: string[];
}

export interface QualificationWindow extends Window {
  __EXO_SPATIAL_VFX_SETTINGS__: Settings;
  __EXO_SPATIAL_VFX_OBSERVATION__: Observation;
  __EXO_SPATIAL_VFX_DESTROY__: () => Promise<void>;
}

export const summarize = (samples: readonly FrameSample[]): Record<string, ReturnType<typeof summarizeVfxSamples>> => {
  const keys = [
    'rafDeltaMs',
    'cpuFrameMs',
    'authoringMs',
    'simulationUpdateMs',
    'drawSubmissionMs',
    'latestNativeGpuMs',
    'drawCalls',
    'renderPasses',
    'uploadedBufferBytes',
    'uploadedTextureBytes',
    'downloadedBytes',
    'accountedGpuBytes',
    'jsHeapBytes',
  ] as const;

  return Object.fromEntries(keys.map(key => [key, summarizeVfxSamples(samples.map(sample => sample[key]))]));
};
