import type { AdapterIdentity, NumericSummary } from '../vfx-performance-report.ts';
import { summarizeVfxSamples } from '../vfx-performance-report.ts';
import type { LightingGpuSample } from './gpuProbe.ts';

export const lightingScenarios = [
  'interior-static',
  'interior-lights',
  'interior-geometry',
  'interior-camera',
  'outdoor-static',
  'hd2d-camera',
  'vfx-combined',
  'multi-view',
  'radiance-vector',
  'radiance-raster-sparse',
  'radiance-raster-dense',
  'radiance-mixed',
  'radiance-normals',
  'radiance-bounce',
  'radiance-field',
  'radiance-medium',
  'radiance-camera',
  'radiance-geometry',
  'radiance-lights',
  'radiance-historical',
  'direct-lightmap',
  'direct-forward',
  'direct-transmission',
] as const;
export type LightingScenario = (typeof lightingScenarios)[number];

/** The 2D bundle runs Radiance and direct 2D renderers; every other scenario is spatial. */
export const lightingScenarioKind = (scenario: LightingScenario): 'radiance' | 'spatial' =>
  scenario.startsWith('radiance-') || scenario.startsWith('direct-') ? 'radiance' : 'spatial';
export type LightingArm = 'baseline' | 'candidate' | 'direct' | 'ray-march' | 'visibility-bitmask';
export interface LightingSettings {
  backend: 'webgl2' | 'webgpu';
  scenario: LightingScenario;
  arm: LightingArm;
  width: number;
  height: number;
  warmup: number;
  frames: number;
  quality: 'low' | 'balanced' | 'high';
  resolutionScale: number;
  lights: number;
  occluders: number;
  sprites: number;
  /** Lightmap shadow rows: the CPU segment walk or the GPU march over the occluder mask (experimental). */
  shadowFiller: 'cpu' | 'gpu';
  timing: boolean;
}
export interface LightingCpuSample {
  frame: number;
  cpuFrameMs: number;
  sceneFramePreparationMs: number;
  sceneUpdateMs: number;
  sceneDrawSubmissionMs: number;
  rawFrameDeltaMs: number;
  bufferUploadBytes: number;
  textureUploadBytes: number;
  downloadBytes: number;
  nativeGpuMemoryBytes: number;
  jsHeapUsedBytes: number | null;
  drawCalls: number;
  stagesMs: Record<string, number>;
}
export interface LightingObservation {
  status: 'starting' | 'running' | 'draining' | 'complete' | 'failed';
  error: string | null;
  adapter: AdapterIdentity | null;
  samples: LightingCpuSample[];
  gpuSamples: LightingGpuSample[];
  queueDrainWallMs: number | null;
  finalFramePng: string | null;
  finalFrameCaptureWallMs: number | null;
  metadata: Record<string, unknown>;
  errors: string[];
}
export interface LightingWindow {
  __EXO_LIGHTING_SETTINGS__: LightingSettings;
  __EXO_LIGHTING_RESULT__: LightingObservation;
}
export const summarizeLighting = (observation: LightingObservation): Record<string, NumericSummary | null> => ({
  cpuFrameMs: summarizeVfxSamples(observation.samples.map(frame => frame.cpuFrameMs)),
  sceneFramePreparationMs: summarizeVfxSamples(observation.samples.map(frame => frame.sceneFramePreparationMs)),
  sceneUpdateMs: summarizeVfxSamples(observation.samples.map(frame => frame.sceneUpdateMs)),
  sceneDrawSubmissionMs: summarizeVfxSamples(observation.samples.map(frame => frame.sceneDrawSubmissionMs)),
  rafIntervalMs: summarizeVfxSamples(observation.samples.map(frame => frame.rawFrameDeltaMs)),
  gpuQueueSpanMs: summarizeVfxSamples(observation.gpuSamples.map(frame => frame.queueSpanMs)),
  gpuRenderPassSumMs: summarizeVfxSamples(observation.gpuSamples.map(frame => frame.renderPassSumMs)),
  ...Object.fromEntries(
    [...new Set(observation.gpuSamples.flatMap(frame => Object.keys(frame.stagesMs)))].map(stage => [
      `gpuStage:${stage}`,
      summarizeVfxSamples(observation.gpuSamples.map(frame => frame.stagesMs[stage] ?? 0)),
    ]),
  ),
  persistentNativeGpuBytes: summarizeVfxSamples(observation.samples.map(frame => frame.nativeGpuMemoryBytes)),
  bufferUploadBytes: summarizeVfxSamples(observation.samples.map(frame => frame.bufferUploadBytes)),
  textureUploadBytes: summarizeVfxSamples(observation.samples.map(frame => frame.textureUploadBytes)),
});
