import type { Backend, Population, Workload } from './workload';

export interface Adapter {
  readonly canvas: HTMLCanvasElement;
  readonly backend: Backend;
  readonly population: Population;
  render(timestamp: number): void;
  destroy(): void | Promise<void>;
  indirectDraws?(): number | null;
  nativeResources?(): { storageBytes: number | null; preparations: number | null };
}

export type CreateAdapter = (canvas: HTMLCanvasElement, workload: Workload, backend: Backend) => Promise<Adapter>;

export interface AdapterIdentity {
  readonly backend: Backend;
  readonly vendor: string;
  readonly renderer: string;
  readonly device: string;
  readonly architecture: string;
  readonly fallback: boolean | null;
}

export interface Settings {
  readonly workload: Workload;
  readonly backend: Backend;
  readonly warmup: number;
  readonly frames: number;
  readonly visual: boolean;
  readonly instrumentation: 'timing' | 'gpu' | 'uploads' | 'allocation' | 'cpu-profile';
}

export interface Frame {
  readonly frame: number;
  readonly cpuMs: number;
  readonly mutationMs: number;
  readonly renderMs: number;
  readonly rafMs: number;
}

export interface Observation {
  identity: AdapterIdentity | null;
  surface: { width: number; height: number; dpr: number } | null;
  status: 'starting' | 'running' | 'profile-ready' | 'ready' | 'complete' | 'failed';
  error: string | null;
  samples: Frame[];
  gpuSamples: Array<{ frame: number; ms: number; renderMs?: number; computeMs?: number }>;
  gpuStatus: 'disabled' | 'unavailable' | 'available' | 'disjoint';
  uploads: Array<{
    frame: number;
    bufferBytes: number;
    calls: number;
    draws: number;
    dispatches?: number;
    textureBytes?: number;
    textureCalls?: number;
    uncountedTextureCalls?: number;
  }>;
  initializationMs: number | null;
  firstRenderMs: number | null;
  queueDrainMs: number | null;
  destructionMs: number | null;
  indirectDraws?: number | null;
  nativeResources?: { storageBytes: number | null; preparations: number | null };
}
