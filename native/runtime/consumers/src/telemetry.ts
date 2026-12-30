import { BrowserPlatform } from '@codexo/exojs/platform';
import { type Application } from '@codexo/exojs';

export interface FeatureCheck {
  name: string;
  status: 'pass' | 'fail' | 'unsupported';
  detail: string;
}

const query = new URLSearchParams(location.search);
const boundedInteger = (name: string, fallback: number, min: number, max: number): number => {
  const parsed = Number(query.get(name) ?? fallback);

  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export const runOptions = {
  fixture: query.get('fixture') ?? 'minimal',
  backend: (['webgl2', 'webgpu'].includes(query.get('backend') ?? '') ? query.get('backend') : 'auto') as 'auto' | 'webgl2' | 'webgpu',
  warmup: boundedInteger('warmup', 60, 0, 6000),
  samples: boundedInteger('samples', 240, 1, 20000),
  population: boundedInteger('population', 4000, 1, 100000),
  fixedSimulation: query.get('deterministic') !== '0',
  freezeAfterSamples: query.get('freezeAfterSamples') === '1',
  manualStart: query.get('manualStart') === '1',
  pixelRatio: boundedInteger('dpr', 1, 1, 4),
};

export const telemetry = {
  protocolVersion: 1,
  fixture: runOptions.fixture,
  backendRequested: runOptions.backend,
  backendObserved: '',
  host: null as unknown,
  adapter: null as unknown,
  startup: { entryMs: performance.now(), assetsReadyMs: 0, applicationStartedMs: 0, firstCompletedFrameMs: 0, interactiveMs: 0 },
  browser: {
    userAgent: navigator.userAgent,
    secureContext: isSecureContext,
    crossOriginIsolated,
    devicePixelRatio,
    width: 960,
    height: 600,
  },
  features: [] as FeatureCheck[],
  errors: [] as string[],
  pendingInputTimestamp: null as number | null,
  inputToCallbackEndMs: [] as number[],
  inputDeliveryMs: [] as number[],
  sceneUpdateMs: 0,
  sceneDrawMs: 0,
  gpuTimingAvailable: false,
  gpuTimingLastMs: null as number | null,
  ready: false,
  measurementStarted: !runOptions.manualStart,
  complete: false,
  destroyed: false,
  frozen: false,
  readyFrameCount: 0,
  gpuLifecycle: { webglLosses: 0, webglRestorations: 0, webgpuLosses: 0 },
  input: {
    keyDown: 0,
    keyUp: 0,
    pointerDown: 0,
    pointerUp: 0,
    pointerMove: 0,
    wheel: 0,
    gamepadConnected: 0,
    gamepadDisconnected: 0,
    gamepadButton: 0,
    gamepadAxis: 0,
  },
};

export const recordFeature = (name: string, status: FeatureCheck['status'], detail: string): void => {
  const previous = telemetry.features.findIndex(item => item.name === name);
  const value = { name, status, detail };

  if (previous < 0) {
    telemetry.features.push(value);
  } else {
    telemetry.features[previous] = value;
  }

  const list = document.querySelector('#checks');

  if (list !== null) {
    list.replaceChildren(
      ...telemetry.features.map(check => {
        const item = document.createElement('li');
        item.dataset.status = check.status;
        item.textContent = check.name;
        item.title = check.detail;

        return item;
      }),
    );
  }
};

/** Times the complete engine callback, including postFrame and final cleanup. */
export class MeasuredBrowserPlatform extends BrowserPlatform {
  public app: Application | null = null;
  private frames = 0;
  private samples = 0;
  private previousTimestamp: number | null = null;
  private simulationStartTimestamp: number | null = null;
  private readonly callbackMs = new Float64Array(runOptions.samples);
  private readonly engineMs = new Float64Array(runOptions.samples);
  private readonly updateMs = new Float64Array(runOptions.samples);
  private readonly drawMs = new Float64Array(runOptions.samples);
  private readonly cadenceMs = new Float64Array(runOptions.samples);
  private readonly drawCalls = new Uint32Array(runOptions.samples);
  private readonly uploadBytes = new Float64Array(runOptions.samples);
  private readonly gpuAccountedBytes = new Float64Array(runOptions.samples);
  private initialFrameResolve: (() => void) | null = null;
  public readonly initialFrame = new Promise<void>(resolve => {
    this.initialFrameResolve = resolve;
  });

  /** Visual-only capture boundary. Reload to resume; ordinary destroy still owns teardown. */
  public freeze(): void {
    telemetry.frozen = true;
  }

  /** Begins a manual window once; repeated calls never reset collected work. */
  public startMeasurement(): void {
    if (!telemetry.ready || telemetry.frozen || telemetry.destroyed) {
      throw new Error('The application must be ready and running before starting measurement.');
    }

    telemetry.measurementStarted = true;
  }

  public override requestFrame(callback: (timestamp: number) => void): number {
    return super.requestFrame(timestamp => {
      if (telemetry.frozen) {
        return;
      }

      const start = performance.now();
      const measuring = telemetry.ready && telemetry.measurementStarted;

      if (measuring && this.simulationStartTimestamp === null) {
        this.simulationStartTimestamp = timestamp;
      }

      const simulationTimestamp = !measuring
        ? 0
        : runOptions.fixedSimulation
          ? (this.frames + 1) * (1000 / 60)
          : timestamp - this.simulationStartTimestamp! + 1000 / 60;

      try {
        callback(simulationTimestamp);
      } finally {
        const end = performance.now();

        if (telemetry.startup.firstCompletedFrameMs === 0 && this.app?.backend.stats.frame !== 0) {
          telemetry.startup.firstCompletedFrameMs = end;
        }

        if (telemetry.pendingInputTimestamp !== null) {
          if (telemetry.inputToCallbackEndMs.length < 1024) {
            telemetry.inputToCallbackEndMs.push(end - telemetry.pendingInputTimestamp);
          }

          telemetry.pendingInputTimestamp = null;
        }

        if (measuring && this.frames++ >= runOptions.warmup && this.samples < runOptions.samples) {
          const index = this.samples++;
          const stats = this.app!.backend.stats;
          this.callbackMs[index] = end - start;
          this.engineMs[index] = stats.frameTimeMs;
          this.updateMs[index] = telemetry.sceneUpdateMs;
          this.drawMs[index] = telemetry.sceneDrawMs;
          this.cadenceMs[index] = this.previousTimestamp === null ? 0 : timestamp - this.previousTimestamp;
          this.drawCalls[index] = stats.drawCalls;
          this.uploadBytes[index] = stats.bufferUploadBytes + stats.textureUploadBytes;
          this.gpuAccountedBytes[index] = stats.gpuMemoryBytes;
          telemetry.gpuTimingLastMs = stats.gpuFrameTimeMs;
          telemetry.complete = this.samples === runOptions.samples;

          if (telemetry.complete && runOptions.freezeAfterSamples) {
            this.freeze();
          }
        }

        telemetry.readyFrameCount = this.frames;
        this.previousTimestamp = timestamp;
        this.initialFrameResolve?.();
        this.initialFrameResolve = null;
      }
    });
  }

  public snapshot(): unknown {
    return {
      options: runOptions,
      ...telemetry,
      metrics: {
        callbackCpuMs: Array.from(this.callbackMs.subarray(0, this.samples)),
        engineCpuThroughFlushMs: Array.from(this.engineMs.subarray(0, this.samples)),
        sceneUpdateMs: Array.from(this.updateMs.subarray(0, this.samples)),
        sceneDrawMs: Array.from(this.drawMs.subarray(0, this.samples)),
        rafCadenceMs: Array.from(this.cadenceMs.subarray(0, this.samples)),
        drawCalls: Array.from(this.drawCalls.subarray(0, this.samples)),
        uploadBytes: Array.from(this.uploadBytes.subarray(0, this.samples)),
        engineAccountedGpuBytes: Array.from(this.gpuAccountedBytes.subarray(0, this.samples)),
      },
      boundaries: {
        callbackCpuMs:
          'Elapsed wall time around one complete ExoJS PlatformAdapter frame callback; excludes native UI/compositor and profiler recording.',
        engineCpuThroughFlushMs: 'Existing ExoJS frameTimeMs through backend flush; excludes postFrame.',
        sceneDrawMs: 'Scene draw calls and collection; backend flush is outside this phase.',
        rafCadenceMs: 'Animation callback timestamp intervals; not visible presentation or physical display latency.',
        gpuTimingLastMs:
          'Last asynchronously reported timer result. WebGL2 whole GL stream; WebGPU render passes only. Not a per-sample distribution.',
        inputToCallbackEndMs: 'Browser event timestamp to completed engine callback; excludes device sampling and display scanout.',
        engineAccountedGpuBytes: 'Engine resource accounting; not driver VRAM or total GPU process memory.',
        simulation: runOptions.fixedSimulation
          ? 'Fixed 60 Hz simulation timestamps for matched workloads; CPU timings and RAF cadence use real monotonic time.'
          : 'Browser callback timestamp intervals drive simulation after a zero-time readiness gate.',
      },
    };
  }
}
