/// <reference types="@webgpu/types" />
import { type RenderPassDescriptor, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';

export interface LightingGpuSample {
  readonly frame: number;
  readonly queueSpanMs: number | null;
  readonly renderPassSumMs: number | null;
  readonly stagesMs: Readonly<Record<string, number>>;
}

interface TimestampFrame {
  readonly queries: GPUQuerySet;
  readonly resolve: GPUBuffer;
  readonly readback: GPUBuffer;
  readonly labels: string[];
  frame: number;
  count: number;
  busy: boolean;
}

const capacity = 512;
const bytes = capacity * 8;
// Heavy frames keep several readbacks mapping at once; fewer slots than frames in flight drop samples.
const slots = 8;

/** Diagnostic only. Ordinary rendering never allocates queries or reads their results. */
export class LightingGpuProbe {
  public readonly samples: LightingGpuSample[] = [];
  public readonly errors: string[] = [];
  public readonly available: boolean;
  public readonly boundary: string;
  public readonly instrumentationBytes: number;
  public missedFrames = 0;
  public readonly cpuStages: Record<string, number> = {};
  private readonly _backend: WebGl2Backend | WebGpuBackend;
  private readonly _frames: TimestampFrame[] = [];
  private readonly _pending = new Set<Promise<void>>();
  private readonly _glPending: Array<{ frame: number; query: WebGLQuery }> = [];
  private _active: TimestampFrame | null = null;
  private _glQuery: WebGLQuery | null = null;
  private _frame = 0;
  private _label = 'other';
  private readonly _glExtension: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly _restore: () => void;

  public constructor(backend: WebGl2Backend | WebGpuBackend, classify: (target: RenderPassDescriptor['target']) => string) {
    this._backend = backend;
    backend.setGpuTimingEnabled(false);
    const coordinator = backend.passCoordinator;
    const withChildPass = coordinator.withChildPass.bind(coordinator);

    coordinator.withChildPass = (descriptor, body): void => {
      const previous = this._label;
      this._label = classify(descriptor.target);
      const label = this._label;
      const started = performance.now();

      try {
        withChildPass(descriptor, body);
      } finally {
        this.cpuStages[label] = (this.cpuStages[label] ?? 0) + performance.now() - started;
        this._label = previous;
      }
    };

    this._restore = (): void => {
      coordinator.withChildPass = withChildPass;

      if (backend instanceof WebGpuBackend) {
        backend.passCoordinator.gpuTimer = null;
      }
    };

    this._glExtension = backend instanceof WebGl2Backend ? backend.context.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this.available = backend instanceof WebGpuBackend ? backend.device.features.has('timestamp-query') : this._glExtension !== null;
    this.boundary =
      backend instanceof WebGpuBackend
        ? 'GPU queue span between two empty compute timestamp sentinels, including queued uploads, all render passes and inter-submit gaps; renderPassSum excludes uploads. Sentinels perturb submission. No presentation timing.'
        : 'One asynchronous disjoint-checked TIME_ELAPSED query covering the full native frame command stream, including uploads. No presentation timing.';
    this.instrumentationBytes = backend instanceof WebGpuBackend && this.available ? slots * bytes * 2 : 0;

    if (backend instanceof WebGpuBackend && this.available) {
      for (let index = 0; index < slots; index++) {
        this._frames.push({
          queries: backend.device.createQuerySet({ type: 'timestamp', count: capacity }),
          resolve: backend.device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
          readback: backend.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
          labels: [],
          frame: 0,
          count: 0,
          busy: false,
        });
      }

      backend.passCoordinator.gpuTimer = { acquirePassWrites: () => this._passWrites() };
    }
  }

  public begin(frame: number): void {
    this._frame = frame;

    for (const key of Object.keys(this.cpuStages)) {
      delete this.cpuStages[key];
    }

    if (!this.available) {
      return;
    }

    if (this._backend instanceof WebGl2Backend) {
      this._pollGl();
      const gl = this._backend.context;
      this._glQuery = gl.createQuery();

      if (this._glQuery !== null) {
        gl.beginQuery(this._glExtension!.TIME_ELAPSED_EXT, this._glQuery);
      }

      return;
    }

    const slot = this._frames.find(value => !value.busy);

    if (slot === undefined) {
      this.missedFrames++;

      return;
    }

    slot.busy = true;
    slot.frame = frame;
    slot.count = 2;
    slot.labels.length = 0;
    this._active = slot;
    const encoder = this._backend.device.createCommandEncoder();
    encoder.beginComputePass({ timestampWrites: { querySet: slot.queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }).end();
    this._backend.device.queue.submit([encoder.finish()]);
  }

  public end(): void {
    if (!this.available) {
      return;
    }

    if (this._backend instanceof WebGl2Backend) {
      if (this._glQuery !== null) {
        this._backend.context.endQuery(this._glExtension!.TIME_ELAPSED_EXT);
        this._glPending.push({ frame: this._frame, query: this._glQuery });
        this._glQuery = null;
      }

      return;
    }

    const slot = this._active;
    this._active = null;

    if (slot === null) {
      return;
    }

    const end = slot.count;
    const encoder = this._backend.device.createCommandEncoder();
    encoder
      .beginComputePass({ timestampWrites: { querySet: slot.queries, beginningOfPassWriteIndex: end, endOfPassWriteIndex: end + 1 } })
      .end();
    encoder.resolveQuerySet(slot.queries, 0, end + 2, slot.resolve, 0);
    encoder.copyBufferToBuffer(slot.resolve, 0, slot.readback, 0, (end + 2) * 8);
    this._backend.device.queue.submit([encoder.finish()]);
    const pending = slot.readback
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        try {
          const values = new BigUint64Array(slot.readback.getMappedRange());
          const stages: Record<string, number> = {};
          let sum = 0;

          for (let index = 2; index < end; index += 2) {
            const ms = Number(values[index + 1] - values[index]) / 1e6;

            if (!Number.isFinite(ms) || ms < 0) {
              throw new Error(`Invalid GPU pass timestamp duration at frame ${slot.frame}, query ${index}: ${ms}.`);
            }

            const label = slot.labels[(index - 2) / 2];
            stages[label] = (stages[label] ?? 0) + ms;
            sum += ms;
          }

          const queueSpanMs = Number(values[end] - values[1]) / 1e6;

          if (!Number.isFinite(queueSpanMs) || queueSpanMs < 0) {
            throw new Error(`Invalid GPU queue timestamp duration at frame ${slot.frame}: ${queueSpanMs}.`);
          }

          this.samples.push({ frame: slot.frame, queueSpanMs, renderPassSumMs: sum, stagesMs: stages });
        } finally {
          slot.readback.unmap();
        }
      })
      .catch(error => {
        this.errors.push(String(error));
      })
      .finally(() => {
        slot.busy = false;
        this._pending.delete(pending);
      });
    this._pending.add(pending);
  }

  public async finish(): Promise<void> {
    if (this._backend instanceof WebGpuBackend) {
      await this._backend.device.queue.onSubmittedWorkDone();
      await Promise.all(this._pending);
    } else if (this._glExtension !== null) {
      const deadline = performance.now() + 10000;
      this._backend.context.flush();

      while (this._glPending.length > 0 && performance.now() < deadline) {
        this._pollGl();
        await new Promise<void>(resolve => setTimeout(resolve, 1));
      }

      if (this._glPending.length > 0) {
        this.errors.push('GPU timer queries did not resolve within 10 seconds.');
      }
    }
  }

  public destroy(): void {
    this._restore();

    for (const slot of this._frames) {
      slot.queries.destroy();
      slot.resolve.destroy();
      slot.readback.destroy();
    }

    if (this._backend instanceof WebGl2Backend) {
      for (const pending of this._glPending) {
        this._backend.context.deleteQuery(pending.query);
      }
    }
  }

  private _passWrites(): GPURenderPassTimestampWrites | undefined {
    const slot = this._active;

    if (slot === null) {
      return undefined;
    }

    if (slot.count + 4 > capacity) {
      this.errors.push('GPU pass query capacity exhausted; timing qualification failed.');

      return undefined;
    }

    const index = slot.count;
    slot.count += 2;
    slot.labels.push(this._label);

    return { querySet: slot.queries, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 };
  }

  private _pollGl(): void {
    if (!(this._backend instanceof WebGl2Backend) || this._glExtension === null) {
      return;
    }

    const gl = this._backend.context;
    let readyCount = 0;

    for (const pending of this._glPending) {
      if (!gl.getQueryParameter(pending.query, gl.QUERY_RESULT_AVAILABLE)) {
        break;
      }

      readyCount++;
    }

    // Test completion before reading the flag: a clock interruption can happen
    // while a final query becomes available. One disjoint invalidates the run.
    if (gl.getParameter(this._glExtension.GPU_DISJOINT_EXT)) {
      this.errors.push('GPU clock was disjoint; all pending timestamps were discarded.');
      this.missedFrames += this._glPending.length;

      for (const pending of this._glPending) {
        gl.deleteQuery(pending.query);
      }

      this._glPending.length = 0;

      return;
    }

    for (let index = 0; index < readyCount; index++) {
      const { frame, query } = this._glPending.shift()!;
      const queueSpanMs = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6;

      if (!Number.isFinite(queueSpanMs) || queueSpanMs < 0) {
        this.errors.push(`Invalid GPU timer duration at frame ${frame}: ${queueSpanMs}.`);
      } else {
        this.samples.push({ frame, queueSpanMs, renderPassSumMs: null, stagesMs: {} });
      }

      gl.deleteQuery(query);
    }
  }
}
