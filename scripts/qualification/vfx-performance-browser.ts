/** Browser-side observer, bundled separately and injected without changing native example scheduling. */
import type { AdapterIdentity, VfxBackend, VfxFrameSample, VfxQuality, VfxTransport } from './vfx-performance-report.ts';

interface NativeStats {
  readonly frame: number;
  readonly frameTimeMs: number;
  readonly rawFrameDeltaMs: number;
  readonly gpuFrameTimeMs: number | null;
  readonly drawCalls: number;
  readonly renderPasses: number;
  readonly renderTargetChanges: number;
  readonly batches: number;
  readonly gpuMemoryBytes: number;
  readonly textureUploadBytes: number;
  readonly bufferUploadBytes: number;
  readonly downloadBytes: number;
  readonly downloadCount: number;
}

interface NativeBridge {
  readonly mode: string;
  readonly app: {
    readonly backend: {
      readonly backendType: VfxBackend;
      readonly stats: NativeStats;
      readonly device?: {
        readonly lost: Promise<{ readonly reason: string; readonly message: string }>;
        readonly adapterInfo?: {
          readonly vendor: string;
          readonly architecture: string;
          readonly device: string;
          readonly description: string;
          readonly isFallbackAdapter?: boolean;
        };
      };
      readonly context?: WebGL2RenderingContext;
      setGpuTimingEnabled(enabled: boolean): boolean;
    };
    readonly recentErrors: ReadonlyArray<{ readonly error: unknown }>;
    readonly onError: { add(callback: (error: unknown) => void): unknown };
    readonly onBackendLost: { add(callback: () => void): unknown };
    readonly onBackendRestored: { add(callback: () => void): unknown };
  };
  readonly scene: {
    readonly panel: { readonly values: Readonly<Record<string, unknown>>; set(key: string, value: string): void };
    readonly elapsed: number;
    readonly fluid: {
      readonly width: number;
      readonly height: number;
      readonly pressureIterations: number;
      readonly fixedStep: number;
      readonly maxSubsteps: number;
      readonly stats: {
        readonly cpuSubmissionMs: number;
        readonly lastPasses: number;
        readonly lastSteps: number;
        readonly simulationTime: number;
        readonly droppedTime: number;
        readonly memoryBytes: number;
        readonly renderTextures: number;
      };
      advection: unknown;
    } | null;
    playing: boolean;
    reset(): void;
    getQualificationMetrics(): Readonly<Record<string, number>>;
    setQualificationSourceCount(count: number | null): void;
  };
}

export interface VfxBrowserObservation {
  ready: boolean;
  done: boolean;
  failure: string | null;
  bridgeReadyMs: number | null;
  firstFrameObservedMs: number | null;
  firstFrames: VfxFrameSample[];
  warmupObserved: number;
  samples: VfxFrameSample[];
  errors: string[];
  adapter: AdapterIdentity | null;
  gpuTimerEnabled: boolean;
  metadata: Record<string, unknown>;
}

export interface VfxObserverOptions {
  readonly backend: VfxBackend;
  readonly quality: VfxQuality;
  readonly warmupFrames: number;
  readonly frames: number;
  readonly timeoutMs: number;
  readonly sourceCount: number | null;
  readonly transport: VfxTransport;
}

export const installVfxObserver = (options: VfxObserverOptions): void => {
  const target = window as unknown as {
    __EXO_VFX_EXAMPLE__?: NativeBridge;
    __EXAMPLE_RENDERER_STATUS__?: unknown;
    __VFX_QUALIFICATION__: VfxBrowserObservation;
  };
  const state: VfxBrowserObservation = {
    ready: false,
    done: false,
    failure: null,
    bridgeReadyMs: null,
    firstFrameObservedMs: null,
    firstFrames: [],
    warmupObserved: 0,
    samples: [],
    errors: [],
    adapter: null,
    gpuTimerEnabled: false,
    metadata: {},
  };

  target.__VFX_QUALIFICATION__ = state;

  if (options.backend === 'webgl2') {
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
  }

  const message = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

  const fail = (error: unknown): void => {
    state.failure = message(error);
    state.done = true;
  };

  const timeout = setTimeout(
    () => fail('The native example did not finish the requested frame inventory before the deadline.'),
    options.timeoutMs,
  );
  let bridge: NativeBridge | undefined;
  let activeBackend: NativeBridge['app']['backend'] | undefined;
  let previousFrame = -1;
  let previousRaf: number | null = null;
  let observed = 0;

  const observe = (timestamp: number): void => {
    if (state.done || bridge === undefined) {
      return;
    }

    try {
      const { backend } = bridge.app;

      if (backend !== activeBackend || backend.backendType !== options.backend) {
        throw new Error('The active backend changed during measurement.');
      }

      const stats = backend.stats;

      // This RAF observer reads the completed previous engine frame, including
      // flush and CPU frame timing. Application.onFrame fires before both.
      if (stats.frame > 0 && stats.frame !== previousFrame) {
        const fluid = bridge.scene.fluid;
        const sample: VfxFrameSample = {
          frame: stats.frame,
          observedAtMs: performance.now(),
          rafTimestampMs: timestamp,
          rafDeltaMs: previousRaf === null ? null : timestamp - previousRaf,
          rawFrameDeltaMs: stats.rawFrameDeltaMs,
          cpuFrameMs: stats.frameTimeMs,
          fluidSubmissionMs: fluid?.stats.cpuSubmissionMs ?? null,
          latestAvailableGpuFrameMs: stats.gpuFrameTimeMs,
          drawCalls: stats.drawCalls,
          renderPasses: stats.renderPasses,
          renderTargetChanges: stats.renderTargetChanges,
          batches: stats.batches,
          gpuMemoryBytes: stats.gpuMemoryBytes,
          textureUploadBytes: stats.textureUploadBytes,
          bufferUploadBytes: stats.bufferUploadBytes,
          downloadBytes: stats.downloadBytes,
          downloadCount: stats.downloadCount,
          fluidPasses: fluid?.stats.lastPasses ?? null,
          fluidSteps: fluid?.stats.lastSteps ?? null,
          fluidSimulationTime: fluid?.stats.simulationTime ?? null,
          fluidDroppedTime: fluid?.stats.droppedTime ?? null,
          sceneElapsed: bridge.scene.elapsed,
        };

        if (state.firstFrameObservedMs === null) {
          state.firstFrameObservedMs = sample.observedAtMs;
        }

        if (observed < 5) {
          state.firstFrames.push(sample);
        }

        if (observed < options.warmupFrames) {
          state.warmupObserved++;
        } else {
          state.samples.push(sample);
        }

        previousFrame = stats.frame;
        previousRaf = timestamp;
        observed++;

        if (state.samples.length >= options.frames) {
          state.metadata['ownedResourcesAtEnd'] = bridge.scene.getQualificationMetrics();
          state.metadata['controlsAtEnd'] = { ...bridge.scene.panel.values };
          state.metadata['engineErrorsAtEnd'] = bridge.app.recentErrors.map(entry => message(entry.error));
          state.metadata['rendererStatus'] = target.__EXAMPLE_RENDERER_STATUS__ ?? null;
          state.done = true;
          clearTimeout(timeout);

          return;
        }
      }

      requestAnimationFrame(observe);
    } catch (error) {
      fail(error);
    }
  };

  Object.defineProperty(target, '__EXO_VFX_EXAMPLE__', {
    configurable: true,
    get: () => bridge,
    set: (value: NativeBridge) => {
      if (bridge !== undefined) {
        fail('The native scene was replaced during measurement.');

        return;
      }

      bridge = value;

      try {
        // The native bridge is assigned in scene.init, before its first draw.
        // Set the native controls here so startup belongs to the selected quality.
        value.scene.panel.set('quality', options.quality);
        value.scene.panel.set('view', 'Showcase');
        value.scene.reset();

        if (options.transport === 'semi-lagrangian') {
          if (value.scene.fluid === null) {
            throw new Error('A forced fluid transport requires a fluid example.');
          }

          value.scene.fluid.advection = null;
        }

        state.metadata['transport'] =
          value.scene.fluid === null ? null : value.scene.fluid.advection === null ? 'semi-lagrangian' : 'maccormack';

        if (options.sourceCount !== null) {
          value.scene.setQualificationSourceCount(options.sourceCount);
        }

        value.scene.playing = true;
        value.app.onError.add(error => state.errors.push(message(error)));
        value.app.onBackendLost.add(() => fail('Backend loss invalidated the measurement.'));
        value.app.onBackendRestored.add(() => fail('Backend recovery invalidated the measurement.'));
        const backend = value.app.backend;

        activeBackend = backend;

        if (backend.backendType !== options.backend) {
          throw new Error(`Requested ${options.backend}, but ExoJS selected ${backend.backendType}.`);
        }

        state.gpuTimerEnabled = backend.setGpuTimingEnabled(true);
        const identity: AdapterIdentity = {
          backend: backend.backendType,
          source: 'unavailable',
          vendor: '',
          renderer: '',
          architecture: '',
          device: '',
          fallback: null,
        };

        if (backend.backendType === 'webgl2') {
          const gl = backend.context!;
          const debug = gl.getExtension('WEBGL_debug_renderer_info');

          state.adapter = debug
            ? {
                ...identity,
                source: 'webgl-debug-renderer-info',
                vendor: String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)),
                renderer: String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
              }
            : identity;
        } else {
          const device = backend.device;
          const info = device?.adapterInfo;

          // Observe the actual device promise without waiting for or flushing
          // GPU work. Application.onBackendLost carries no failure details.
          void device?.lost.then(loss => {
            state.metadata['deviceLoss'] = {
              reason: loss.reason,
              message: loss.message,
              observedAtMs: performance.now(),
              lastObservedEngineFrame: previousFrame,
            };

            if (!state.done) {
              fail(`WebGPU device lost (${loss.reason}): ${loss.message}`);
            }
          });

          state.adapter = info
            ? {
                ...identity,
                source: 'webgpu-device-adapter-info',
                vendor: info.vendor,
                renderer: info.description,
                architecture: info.architecture,
                device: info.device,
                fallback: info.isFallbackAdapter ?? null,
              }
            : identity;
        }

        const fluid = value.scene.fluid;
        const canvas = document.querySelector('canvas');

        state.metadata = {
          mode: value.mode,
          quality: value.scene.panel.values['quality'],
          controls: { ...value.scene.panel.values },
          userAgent: navigator.userAgent,
          hardwareConcurrency: navigator.hardwareConcurrency,
          devicePixelRatio,
          viewport: { width: innerWidth, height: innerHeight },
          canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
          ownedResourcesAtStart: value.scene.getQualificationMetrics(),
          fluid: fluid
            ? {
                width: fluid.width,
                height: fluid.height,
                pressureIterations: fluid.pressureIterations,
                fixedStep: fluid.fixedStep,
                maxSubsteps: fluid.maxSubsteps,
                memoryBytes: fluid.stats.memoryBytes,
                renderTextures: fluid.stats.renderTextures,
              }
            : null,
          engineErrorsAtStart: value.app.recentErrors.map(entry => message(entry.error)),
        };
        state.bridgeReadyMs = performance.now();
        previousFrame = backend.stats.frame;
        state.ready = true;
        requestAnimationFrame(observe);
      } catch (error) {
        fail(error);
      }
    },
  });
};
