/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { SpatialFrameMetrics } from '@codexo/exojs/spatial';

import type { AdapterIdentity, NumericSummary } from '../vfx-performance-report.ts';
import { summarizeVfxSamples } from '../vfx-performance-report.ts';

export const SPATIAL_SCENARIOS = [
  'static',
  'camera',
  'sparse',
  'full-dynamic',
  'graph-static',
  'graph-sparse',
  'hierarchy',
  'multi-view',
  'culling',
  'materials',
  'texture-array',
  'sorted',
  'wboit',
  'shadows',
  'churn',
  'graph-churn',
  'hybrid',
] as const;
export const CORE2D_SCENARIOS = ['2d-static', '2d-camera', '2d-sparse', '2d-graphics-camera'] as const;
export type SpatialScenario = (typeof SPATIAL_SCENARIOS)[number];
export type Core2dScenario = (typeof CORE2D_SCENARIOS)[number];
export type QualificationScenario = SpatialScenario | Core2dScenario;
export type QualificationBackend = 'webgl2' | 'webgpu';

export interface BrowserSettings {
  readonly backend: QualificationBackend;
  readonly scenario: QualificationScenario;
  readonly count: number;
  readonly width: number;
  readonly height: number;
  readonly warmup: number;
  readonly frames: number;
  readonly gpuTiming: boolean;
  readonly comparison: boolean;
  readonly referenceMode: 'idiomatic' | 'ranges';
}

export interface FrameObservation {
  readonly frame: number;
  readonly cpuFrameMs: number;
  readonly sceneUpdateMs: number;
  readonly sceneDrawSubmissionMs: number;
  readonly rawFrameDeltaMs: number;
  readonly latestAvailableNativeGpuMs: number | null;
  readonly drawCalls: number;
  readonly bufferUploadBytes: number;
  readonly textureUploadBytes: number;
  readonly downloadBytes: number;
  readonly nativeGpuMemoryBytes: number | null;
  readonly jsHeapUsedBytes: number | null;
  readonly preparationCount: number | null;
  readonly spatial: SpatialFrameMetrics | null;
}

export interface BrowserObservation {
  status: 'starting' | 'running' | 'complete' | 'failed';
  error: string | null;
  adapter: AdapterIdentity | null;
  gpuTimingEnabled: boolean;
  startupMs: number | null;
  sceneCreationMs: number | null;
  samples: FrameObservation[];
  initialFrames: FrameObservation[];
  queueDrainWallMs: number | null;
  metadata: Record<string, unknown>;
}

export interface QualificationWindow extends Window {
  __EXO_SPATIAL_BENCHMARK__: BrowserObservation;
  __EXO_SPATIAL_SETTINGS__: BrowserSettings;
}

/** Fail qualification without clearing the raw uncaptured GPU validation evidence. */
export const assertNoUncapturedGpuErrors = (metadata: Record<string, unknown>): void => {
  if (!Object.hasOwn(metadata, 'uncapturedGpuErrors')) {
    return;
  }

  const errors = metadata['uncapturedGpuErrors'];

  if (!Array.isArray(errors) || errors.length > 0) {
    throw new Error(`Invalid or nonempty uncaptured GPU validation-error collection: ${String(JSON.stringify(errors))}`);
  }
};

export const summarizeFrames = (samples: readonly FrameObservation[]): Record<string, NumericSummary | null> => ({
  cpuFrameMs: summarizeVfxSamples(samples.map(value => value.cpuFrameMs)),
  sceneUpdateMs: summarizeVfxSamples(samples.map(value => value.sceneUpdateMs)),
  sceneDrawSubmissionMs: summarizeVfxSamples(samples.map(value => value.sceneDrawSubmissionMs)),
  rawFrameDeltaMs: summarizeVfxSamples(samples.map(value => value.rawFrameDeltaMs)),
  latestAvailableNativeGpuMs: summarizeVfxSamples(samples.map(value => value.latestAvailableNativeGpuMs)),
  drawCalls: summarizeVfxSamples(samples.map(value => value.drawCalls)),
  bufferUploadBytes: summarizeVfxSamples(samples.map(value => value.bufferUploadBytes)),
  textureUploadBytes: summarizeVfxSamples(samples.map(value => value.textureUploadBytes)),
  nativeGpuMemoryBytes: summarizeVfxSamples(samples.map(value => value.nativeGpuMemoryBytes)),
  jsHeapUsedBytes: summarizeVfxSamples(samples.map(value => value.jsHeapUsedBytes)),
  spatialDrawCalls: summarizeVfxSamples(samples.map(value => value.spatial?.drawCalls ?? null)),
  visibleInstances: summarizeVfxSamples(samples.map(value => value.spatial?.visibleInstances ?? null)),
  culledInstances: summarizeVfxSamples(samples.map(value => value.spatial?.culledInstances ?? null)),
  instanceUploadedBytes: summarizeVfxSamples(samples.map(value => value.spatial?.instanceUploadedBytes ?? null)),
  orderUploadedBytes: summarizeVfxSamples(samples.map(value => value.spatial?.orderUploadedBytes ?? null)),
  totalSpatialUploadedBytes: summarizeVfxSamples(samples.map(value => value.spatial?.totalUploadedBytes ?? null)),
});
