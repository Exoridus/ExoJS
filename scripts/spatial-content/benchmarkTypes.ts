import type { AdapterIdentity } from '../qualification/vfx-performance-report.ts';

export const CONTENT_SCENARIOS = [
  'assets',
  'characters',
  'layers',
  'morph',
  'hidden',
  'shadows',
  'multi-view',
  'unlit',
  'lit',
  'pbr',
  'textured',
  'normal',
  'environment',
  'emissive',
  'cutout',
  'blend',
] as const;
export type ContentScenario = (typeof CONTENT_SCENARIOS)[number];

export interface ContentSettings {
  backend: 'webgl2' | 'webgpu';
  scenario: ContentScenario;
  poseMode: 'off' | 'individual' | 'atlas';
  count: number;
  width: number;
  height: number;
  warmup: number;
  frames: number;
  asset: string;
}

export interface ContentSample {
  frame: number;
  cpuFrameMs: number;
  animationMs: number;
  skeletonMs: number;
  paletteMs: number;
  changedPoseTextures: number;
  poseBytes: number;
  submissionMs: number;
  latestAvailableNativeGpuMs: number | null;
  drawCalls: number;
  bufferUploadBytes: number;
  textureUploadBytes: number;
  downloadBytes: number;
  gpuMemoryBytes: number;
  jsHeapBytes: number | null;
}

export interface ContentResult {
  status: 'starting' | 'running' | 'complete' | 'failed';
  error: string | null;
  adapter: AdapterIdentity | null;
  gpuTiming: boolean;
  modelReadyMs: number | null;
  instantiateMs: number | null;
  queueDrainWallMs: number | null;
  metadata: Record<string, unknown>;
  samples: ContentSample[];
  initialFrames: ContentSample[];
}

export interface ContentWindow extends Window {
  __CONTENT_SETTINGS__: ContentSettings;
  __CONTENT_RESULT__: ContentResult;
  __CONTENT_DESTROY__?: () => Promise<void>;
}
