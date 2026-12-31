import type { Application } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';

import { LightingGpuProbe } from '../qualification/lighting/gpuProbe.ts';

interface ApplicationSample {
  readonly frame: number;
  readonly cpuFrameMs: number;
  readonly rafIntervalMs: number;
  readonly drawCalls: number;
  readonly bufferUploadBytes: number;
  readonly textureUploadBytes: number;
  readonly downloadBytes: number;
  readonly gpuMemoryBytes: number;
  readonly jsHeapBytes: number | null;
}

export const measureApplication = async (app: Application, warmup: number, frames: number, gpu: boolean) => {
  const backend = app.backend;

  if (!(backend instanceof WebGl2Backend || backend instanceof WebGpuBackend)) {
    throw new TypeError('Expected a native rendering backend.');
  }

  const probe = gpu ? new LightingGpuProbe(backend, () => 'application') : null;
  const samples: ApplicationSample[] = [];
  let removeHooks: (() => void) | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      let frame = 0;
      const onLost = (): void => reject(new Error('Native backend lost during measurement.'));
      const hooks = {
        preFrame: (): void => {
          if (++frame > warmup) {
            probe?.begin(frame - warmup);
          }
        },
        postFrame: (): void => {
          if (frame <= warmup) {
            return;
          }

          probe?.end();
          const stats = backend.stats;
          samples.push({
            frame: frame - warmup,
            cpuFrameMs: stats.frameTimeMs,
            rafIntervalMs: stats.rawFrameDeltaMs,
            drawCalls: stats.drawCalls,
            bufferUploadBytes: stats.bufferUploadBytes,
            textureUploadBytes: stats.textureUploadBytes,
            downloadBytes: stats.downloadBytes,
            gpuMemoryBytes: stats.gpuMemoryBytes,
            jsHeapBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
          });

          if (samples.length === frames) {
            resolve();
          }
        },
      };
      app.onError.add(reject);
      app.onBackendLost.add(onLost);
      app.systems.add(hooks);

      removeHooks = () => {
        app.systems.remove(hooks);
        app.onError.remove(reject);
        app.onBackendLost.remove(onLost);
      };
    });

    app.stop();
    await probe?.finish();

    return {
      samples,
      gpu:
        probe === null
          ? null
          : {
              available: probe.available,
              boundary: probe.boundary,
              instrumentationBytes: probe.instrumentationBytes,
              missedFrames: probe.missedFrames,
              samples: probe.samples,
              errors: probe.errors,
            },
    };
  } finally {
    removeHooks?.();
    probe?.destroy();
  }
};
