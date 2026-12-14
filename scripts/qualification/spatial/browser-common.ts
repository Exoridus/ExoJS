import type { Application, Scene } from '@codexo/exojs';
import type { RenderBackend, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import type { SpatialFrameMetrics } from '@codexo/exojs/spatial';

import type { AdapterIdentity } from '../vfx-performance-report.ts';
import { finishMeasuredFrames } from './completion.ts';
import type { BrowserObservation, BrowserSettings, QualificationWindow } from './contracts.ts';

export const settings = (window as unknown as QualificationWindow).__EXO_SPATIAL_SETTINGS__;
export const observation: BrowserObservation = {
  status: 'starting',
  error: null,
  adapter: null,
  gpuTimingEnabled: false,
  startupMs: null,
  sceneCreationMs: null,
  samples: [],
  initialFrames: [],
  queueDrainWallMs: null,
  metadata: {},
};
(window as unknown as QualificationWindow).__EXO_SPATIAL_BENCHMARK__ = observation;

export const fail = (error: unknown): void => {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const errors = observation.metadata['errors'] as string[] | undefined;

  if (errors === undefined) {
    observation.metadata['errors'] = [detail];
  } else {
    errors.push(detail);
  }

  observation.error ??= detail;
  observation.status = 'failed';
};

export const adapterIdentity = (backend: RenderBackend): AdapterIdentity => {
  if (backend.backendType === 'webgl2') {
    const gl = (backend as WebGl2Backend).context;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');

    return {
      backend: 'webgl2',
      source: extension === null ? 'unavailable' : 'webgl-debug-renderer-info',
      vendor: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)),
      renderer: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)),
      architecture: '',
      device: '',
      fallback: null,
    };
  }

  const info = (backend as WebGpuBackend).device.adapterInfo;

  return {
    backend: 'webgpu',
    source: info === undefined ? 'unavailable' : 'webgpu-device-adapter-info',
    vendor: info?.vendor ?? '',
    renderer: info?.description ?? '',
    architecture: info?.architecture ?? '',
    device: info?.device ?? '',
    fallback: (info as (GPUAdapterInfo & { isFallbackAdapter?: boolean }) | undefined)?.isFallbackAdapter ?? null,
  };
};

export interface SceneMeasurements {
  updateMs: number;
  drawMs: number;
  preparationCount: number | null;
  spatial: SpatialFrameMetrics | null;
}

export const installMeasurement = (scene: Scene, metrics: SceneMeasurements, config: BrowserSettings): void => {
  const app = scene.app;
  const backend = app.backend;
  observation.adapter = adapterIdentity(backend);

  if (backend.backendType === 'webgpu') {
    const device = (backend as WebGpuBackend).device;
    const errors: string[] = [];
    observation.metadata['uncapturedGpuErrors'] = errors;
    device.addEventListener('uncapturederror', event => {
      errors.push(event.error.message);
    });
    void device.lost.then(info => {
      observation.metadata['deviceLost'] = { reason: info.reason, message: info.message };
    });
  }

  observation.gpuTimingEnabled = config.gpuTiming && backend.setGpuTimingEnabled(true);
  observation.metadata['completionBoundary'] = 'submitted-frame-before-scene-stop';
  observation.status = 'running';
  let frame = 0;
  scene.systems.add({
    postFrame(): void {
      if (observation.status !== 'running') {
        return;
      }

      const stats = backend.stats;
      const sample = {
        frame: ++frame,
        cpuFrameMs: stats.frameTimeMs,
        sceneUpdateMs: metrics.updateMs,
        sceneDrawSubmissionMs: metrics.drawMs,
        rawFrameDeltaMs: stats.rawFrameDeltaMs,
        latestAvailableNativeGpuMs: stats.gpuFrameTimeMs,
        drawCalls: stats.drawCalls,
        bufferUploadBytes: stats.bufferUploadBytes,
        textureUploadBytes: stats.textureUploadBytes,
        downloadBytes: stats.downloadBytes,
        nativeGpuMemoryBytes: stats.gpuMemoryBytes,
        jsHeapUsedBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
        preparationCount: metrics.preparationCount,
        spatial: metrics.spatial === null ? null : { ...metrics.spatial },
      };

      if (frame <= Math.min(config.warmup, 8)) {
        observation.initialFrames.push(sample);
      }

      if (frame > config.warmup) {
        observation.samples.push(sample);
      }

      if (frame < config.warmup + config.frames) {
        return;
      }

      void finishMeasuredFrames(backend, () => app.stop(), observation, fail);
    },
  });
};

export const bindApplicationErrors = (app: Application): void => {
  app.onError.add(error => {
    fail(error);
    app.stop();
  });
  app.onBackendLost.add(() => {
    fail(new Error('The active GPU backend was lost during measurement.'));
    app.stop();
  });
};

/** The timestamp precedes Application construction; module loading is excluded in both engine arms. */
export const startScene = async (app: Application, scene: new () => Scene, startupStarted: number): Promise<void> => {
  bindApplicationErrors(app);
  await app.start(scene);
  observation.startupMs = performance.now() - startupStarted;
};
