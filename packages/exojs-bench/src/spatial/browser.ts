import { drain, identify, observeGpu, observeUploads } from './observe';
import type { CreateAdapter, Observation, Settings } from './types';
import { observeWebGpu, observeWebGpuUploads, requestTimestampFeature } from './webgpuObservation';
import { mutator } from './workload';

declare global {
  var spatialSettings: Settings;
  var spatialObservation: Observation;
  var beginSpatialProfile: (() => void) | undefined;
  var finishSpatialCell: (() => Promise<void>) | undefined;
}

export const run = async (create: CreateAdapter): Promise<void> => {
  const { workload, backend, warmup, frames, visual, instrumentation } = globalThis.spatialSettings;
  const state: Observation = {
    identity: null,
    surface: null,
    status: 'starting',
    error: null,
    samples: [],
    gpuSamples: [],
    uploads: [],
    initializationMs: null,
    firstRenderMs: null,
    queueDrainMs: null,
    destructionMs: null,
    gpuStatus: instrumentation === 'gpu' ? 'unavailable' : 'disabled',
  };
  globalThis.spatialObservation = state;
  const canvas = document.createElement('canvas');
  canvas.width = workload.width;
  canvas.height = workload.height;
  document.body.append(canvas);
  let device: GPUDevice | undefined;
  let destroyed = false;

  const fail = (error: unknown): void => {
    state.error ??= error instanceof Error ? (error.stack ?? error.message) : String(error);
    state.status = 'failed';
  };

  globalThis.addEventListener('unhandledrejection', event => fail(event.reason));
  canvas.addEventListener('webglcontextlost', () => {
    if (!destroyed) {
      fail(new Error('WebGL2 context lost.'));
    }
  });

  try {
    let monitoringContext: GPUCanvasContext | null = null;
    let originalConfigure: GPUCanvasContext['configure'] | undefined;

    if (backend === 'webgpu') {
      monitoringContext = canvas.getContext('webgpu');

      if (!monitoringContext) {
        throw new Error('WebGPU canvas context unavailable.');
      }

      originalConfigure = monitoringContext.configure;

      monitoringContext.configure = function (configuration) {
        device = configuration.device;
        originalConfigure!.call(this, configuration);
      };
    }

    const restoreFeatures = backend === 'webgpu' && instrumentation === 'gpu' ? requestTimestampFeature() : undefined;
    const started = performance.now();
    const adapter = await create(canvas, workload, backend).finally(() => {
      restoreFeatures?.();

      if (monitoringContext) {
        delete (monitoringContext as Partial<GPUCanvasContext>).configure;
      }
    });
    state.initializationMs = performance.now() - started;

    if (adapter.backend !== backend || adapter.canvas !== canvas) {
      throw new Error('Adapter initialized a different backend or canvas.');
    }

    const gl = backend === 'webgl2' ? canvas.getContext('webgl2') : null;
    state.identity = identify(backend, gl, device);
    state.surface = {
      width: gl?.drawingBufferWidth ?? canvas.width,
      height: gl?.drawingBufferHeight ?? canvas.height,
      dpr: devicePixelRatio,
    };
    device?.addEventListener('uncapturederror', event => fail(event.error));
    void device?.lost.then(info => {
      if (!destroyed) {
        fail(new Error(info.message));
      }
    });
    let gpu: ReturnType<typeof observeGpu> | ReturnType<typeof observeWebGpu> = null;
    let uploads: ReturnType<typeof observeUploads> | ReturnType<typeof observeWebGpuUploads> | null = null;

    if (instrumentation === 'gpu') {
      gpu = gl ? observeGpu(gl, state) : observeWebGpu(device!, state, fail);
    } else if (instrumentation === 'uploads') {
      uploads = gl ? observeUploads(gl) : observeWebGpuUploads(device!);
    }

    const mutate = mutator(workload, adapter.population);
    state.status = 'running';

    const finish = async (): Promise<void> => {
      state.queueDrainMs = await drain(gl, device);
      gpu?.poll();
      await gpu?.close();
      destroyed = true;
      const teardown = performance.now();
      state.indirectDraws = adapter.indirectDraws?.() ?? null;
      const native = adapter.nativeResources?.();

      if (native) {
        state.nativeResources = native;
      }

      await adapter.destroy();
      state.destructionMs = performance.now() - teardown;

      if (state.error === null) {
        state.status = 'complete';
      }
    };

    let frame = 0;
    let previous = 0;
    const total = visual ? frames : warmup + frames;
    const profiling = instrumentation === 'cpu-profile' || instrumentation === 'allocation';

    const tick = (timestamp: number): void => {
      if (state.status !== 'running') {
        return;
      }

      try {
        frame++;
        const measured = !visual && frame > warmup;

        if (measured) {
          gpu?.poll();
          uploads?.reset();
        }

        const query = measured && gpu?.begin(frame);
        const start = performance.now();
        mutate(frame);
        const submit = performance.now();
        adapter.render(timestamp);
        const end = performance.now();

        if (query) {
          gpu?.end();
        }

        if (frame === 1) {
          state.firstRenderMs = end - start;
        }

        if (measured) {
          state.samples.push({
            frame,
            cpuMs: end - start,
            mutationMs: submit - start,
            renderMs: end - submit,
            rafMs: timestamp - previous,
          });

          if (uploads) {
            state.uploads.push(uploads.sample(frame));
          }
        }

        previous = timestamp;

        if (profiling && frame === warmup) {
          globalThis.beginSpatialProfile = () => {
            state.status = 'running';
            // Reset the RAF clock after the host arms CDP outside the measured window.
            requestAnimationFrame(anchor => {
              previous = anchor;
              requestAnimationFrame(tick);
            });
          };

          state.status = 'profile-ready';
        } else if (frame < total) {
          requestAnimationFrame(tick);
        } else if (profiling || visual) {
          globalThis.finishSpatialCell = () => finish().catch(fail);

          if (profiling) {
            state.status = 'ready';
          } else {
            void drain(gl, device).then(() => {
              if (state.error === null) {
                state.status = 'ready';
              }
            }, fail);
          }
        } else {
          void finish().catch(fail);
        }
      } catch (error) {
        fail(error);
      }
    };

    requestAnimationFrame(tick);
  } catch (error) {
    fail(error);
  }
};
