import type { Application, Scene } from '@codexo/exojs';
import { type RenderPassDescriptor, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';

import type { AdapterIdentity } from '../vfx-performance-report.ts';
import type { LightingCpuSample, LightingObservation, LightingWindow } from './contracts.ts';
import { LightingGpuProbe } from './gpuProbe.ts';

const scope = window as unknown as LightingWindow;
export const settings = scope.__EXO_LIGHTING_SETTINGS__;
export const observation: LightingObservation = {
  status: 'starting',
  error: null,
  adapter: null,
  samples: [],
  gpuSamples: [],
  queueDrainWallMs: null,
  finalFramePng: null,
  finalFrameCaptureWallMs: null,
  metadata: {},
  errors: [],
};
scope.__EXO_LIGHTING_RESULT__ = observation;

export const fail = (error: unknown): void => {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  observation.errors.push(detail);
  observation.error ??= detail;
  observation.status = 'failed';
};

const identity = (backend: WebGl2Backend | WebGpuBackend): AdapterIdentity => {
  if (backend instanceof WebGl2Backend) {
    const gl = backend.context;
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

  const info = backend.device.adapterInfo;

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

export interface MeasuredLightingScene extends Scene {
  updateMs: number;
  drawSubmissionMs: number;
  setFrame(frame: number): void;
}

export const installMeasurement = (
  scene: MeasuredLightingScene,
  classify: (target: RenderPassDescriptor['target']) => string = () => 'lighting-and-composition',
  beforeFrame: () => void = () => undefined,
  snapshot: () => Record<string, unknown> = () => ({}),
  frameMetrics: () => LightingCpuSample['lightAssignment'] = () => undefined,
): void => {
  const app = scene.app;
  const backend = app.backend;

  if (!(backend instanceof WebGl2Backend) && !(backend instanceof WebGpuBackend)) {
    throw new Error('Lighting qualification requires a native backend.');
  }

  observation.adapter = identity(backend);
  const probe = settings.timing ? new LightingGpuProbe(backend, classify) : null;
  observation.metadata = {
    ...observation.metadata,
    actualBackbuffer: [app.canvas.width, app.canvas.height],
    logicalViewport: [app.width, app.height],
    devicePixelRatio: window.devicePixelRatio,
    timingEnabled: settings.timing,
    timestampAvailable: probe?.available ?? false,
    gpuBoundary: probe?.boundary ?? 'No instrumentation; visual evidence run.',
    instrumentationBufferBytes: probe?.instrumentationBytes ?? 0,
    finalFrameCaptureBoundary: 'Diagnostic canvas readback after the last GPU timestamp endpoint and CPU sample, before scene teardown.',
    queueDrainBoundary: 'Residual queue/query drain after synchronous final canvas readback; not the total frame completion wait.',
    note: 'Frame timings exclude startup and screenshots. Deterministic scene preparation is reported separately from Scene.update. CPU stages are inclusive nested submission spans. RAF intervals are not GPU or presentation time. No timestamp values are reused across frames.',
  };

  if (backend instanceof WebGpuBackend) {
    backend.device.addEventListener('uncapturederror', event => fail(event.error.message));
    void backend.device.lost.then(info => {
      if (observation.status !== 'complete') {
        fail(`Device lost: ${info.reason}: ${info.message}`);
      }
    });
  }

  let frame = 0;
  let framePreparationMs = 0;
  observation.status = 'running';
  scene.systems.add({
    preFrame(): void {
      if (observation.status !== 'running') {
        return;
      }

      beforeFrame();
      frame++;
      probe?.begin(frame);
      const started = performance.now();
      scene.setFrame(frame);
      framePreparationMs = performance.now() - started;
    },
    postFrame(): void {
      if (observation.status !== 'running') {
        return;
      }

      probe?.end();
      const stats = backend.stats;

      if (frame === 1) {
        observation.metadata['firstFrameCpuMs'] = stats.frameTimeMs;
        observation.metadata['firstFrameTextureUploadBytes'] = stats.textureUploadBytes;
      }

      if (frame > settings.warmup) {
        const lightAssignment = frameMetrics();
        observation.samples.push({
          frame,
          cpuFrameMs: stats.frameTimeMs,
          sceneFramePreparationMs: framePreparationMs,
          sceneUpdateMs: scene.updateMs,
          sceneDrawSubmissionMs: scene.drawSubmissionMs,
          rawFrameDeltaMs: stats.rawFrameDeltaMs,
          bufferUploadBytes: stats.bufferUploadBytes,
          textureUploadBytes: stats.textureUploadBytes,
          downloadBytes: stats.downloadBytes,
          nativeGpuMemoryBytes: stats.gpuMemoryBytes,
          jsHeapUsedBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
          drawCalls: stats.drawCalls,
          stagesMs: { ...probe?.cpuStages },
          ...(lightAssignment === undefined ? {} : { lightAssignment }),
        });
      }

      if (frame < settings.warmup + settings.frames) {
        return;
      }

      observation.metadata = { ...observation.metadata, ...snapshot() };
      // This diagnostic readback is after the final timing endpoint, before
      // scene teardown. It cannot depend on the compositor retaining old pixels.
      const captureStarted = performance.now();
      observation.finalFramePng = (app.canvas as HTMLCanvasElement).toDataURL('image/png');
      observation.finalFrameCaptureWallMs = performance.now() - captureStarted;
      observation.status = 'draining';
      const started = performance.now();
      const finished = probe?.finish() ?? Promise.resolve();
      // Stop after the frame is submitted. The query/readback owner survives scene teardown.
      app.stop();
      void finished
        .then(() => {
          observation.queueDrainWallMs = performance.now() - started;
          observation.metadata['firstFrameGpu'] = probe?.samples.find(sample => sample.frame === 1) ?? null;
          observation.gpuSamples = (probe?.samples ?? [])
            .filter(sample => sample.frame > settings.warmup)
            .sort((a, b) => a.frame - b.frame);
          observation.metadata['missingTimestampFrames'] = settings.frames - observation.gpuSamples.length;
          observation.metadata['timerErrors'] = probe?.errors ?? [];

          if ((probe?.errors.length ?? 0) > 0) {
            throw new Error(probe!.errors.join('; '));
          }

          if (observation.status !== 'failed') {
            observation.status = 'complete';
          }
        })
        .catch(fail)
        .finally(() => probe?.destroy());
    },
  });
};

export const start = async (app: Application, scene: new () => Scene): Promise<void> => {
  app.onError.add(error => {
    fail(error);
    app.stop();
  });
  app.onBackendLost.add(() => {
    fail('Native backend lost during qualification.');
    app.stop();
  });
  await app.start(scene);
};
