/// <reference types="@webgpu/types" />

import { type ReadonlyRectangle, Rectangle } from '#math/Rectangle';
import type { ParticleGpuPopulation } from '#vfx/particles/gpu/ParticleGpuPopulation';
import boundsSource from '#vfx/particles/gpu/shaders/particle-bounds.wgsl';
import type { GpuTrailSettings } from '#vfx/particles/renderModes/ParticleRenderMode';

import type { GpuParticleFieldBindings } from './GpuParticleFieldBindings';
import type { GpuParticleEmissionOptions, GpuParticleProgram, GpuParticleRange } from './GpuParticleProgram';

/** An axis-aligned box in the system's simulation space. An empty box has `minX > maxX`. */
export interface GpuParticleBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Reduced-rate execution while no view shows the population. */
export interface GpuParticleHiddenPolicy {
  /** Seconds between simulation steps while hidden; `Infinity` freezes the population. Defaults to 0.25. */
  readonly interval?: number;
  /** Longest single step in seconds when a hidden or frozen population resumes; older time is dropped. Defaults to 0.5. */
  readonly maxCatchUp?: number;
  /** Fraction of emitted particles kept while hidden, from 0 through 1. Defaults to 1. */
  readonly emission?: number;
}

/** Controls culling and quality policy for GPU particles, including how to treat hidden effects. */
export interface GpuParticleAdaptationOptions {
  /**
   * Caller-declared box containing every particle, glyph and ribbon of the system for as long as the
   * adaptation is attached, in simulation space. Replaces measurement; the caller guarantees it, which
   * is the only way to bound motion the engine cannot (fields, plane collision, distance fields).
   */
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** Skip drawing the system while its provable bounds miss the view. Defaults to `false`. */
  readonly cull?: boolean;
  /**
   * Reduce simulation and emission while the provable bounds miss every view. Off when omitted. Implies
   * `cull`: the cull area is how the scene reports views to the system, and a population that no view shows
   * has nothing to draw.
   */
  readonly hidden?: GpuParticleHiddenPolicy;
  /** Fraction of emitted particles kept at all times, from 0 through 1. Defaults to 1. */
  readonly quality?: number;
}

/** Counters since attachment. */
export interface GpuParticleAdaptationStats {
  /** Simulation steps that ran. */
  steps: number;
  /** Updates that only accumulated time because the population was hidden. */
  skippedSteps: number;
  /** Particles removed from emit commands by `quality` or hidden emission scaling. */
  thinnedParticles: number;
  /** Commands dropped because a deferred step's command budget was full while hidden. */
  droppedCommands: number;
  /** Extent measurements that completed. */
  measurements: number;
}

interface Measurement {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly time: number;
  readonly steps: number;
}

/** Worst-case motion of a program, derived from its stage definitions. */
interface Reach {
  readonly depth: number;
  readonly own: readonly number[];
  readonly links: ReadonlyArray<readonly [from: number, to: number, scale: number]>;
  readonly scaleLinks: ReadonlyArray<readonly [from: number, to: number]>;
  readonly size: readonly number[];
  readonly offset: number;
}

interface Hull {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const emptyHull = (): Hull => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
const magnitude = (range: GpuParticleRange | undefined, fallback: number): number =>
  Math.abs(typeof range === 'number' ? range : (range ?? [fallback, fallback]).reduce((peak, value) => Math.max(peak, Math.abs(value)), 0));
const upper = (range: GpuParticleRange | undefined, fallback: number): number =>
  typeof range === 'number' ? range : (range?.[1] ?? fallback);

const decode = (key: number): number => {
  const bits = key >= 0x80000000 ? key ^ 0x80000000 : ~key >>> 0;

  const view = new DataView(new ArrayBuffer(4));

  view.setUint32(0, bits);

  return view.getFloat32(0);
};

const reachOf = (program: GpuParticleProgram): Reach | null => {
  const own: number[] = [];
  const size: number[] = [];
  const links: Array<[number, number, number]> = [];
  const scaleLinks: Array<[number, number]> = [];
  let offset = 0;

  for (const [index, stage] of program.stages.entries()) {
    if (stage.plane !== undefined) {
      return null;
    }

    const acceleration = Math.hypot(stage.accelerationX ?? 0, stage.accelerationY ?? 0) + 1.5 * Math.abs(stage.curl?.strength ?? 0);

    own.push(Math.hypot(magnitude(stage.velocityX, 0), magnitude(stage.velocityY, 0)) + acceleration * upper(stage.lifetime, 1));
    size.push(Math.hypot(magnitude(stage.scaleX, 1), magnitude(stage.scaleY, 1)));
    offset = Math.max(offset, Math.hypot(magnitude(stage.x, 0), magnitude(stage.y, 0)));

    for (const event of stage.events ?? []) {
      links.push([index, event.stage, Math.abs(event.inheritVelocity ?? 0)]);

      if (event.inheritScale === true) {
        scaleLinks.push([index, event.stage]);
      }
    }
  }

  return { depth: links.length > 0 ? program.maxDepth : 0, own, links, scaleLinks, size, offset };
};

/**
 * Opt-in cost control for one device-owned particle system: a device-measured, provable bound on where
 * its particles can be, used to cull drawing and to run hidden populations at a reduced rate. Create one
 * per system and pass it as `ParticleSystemOptions.gpuAdaptation`.
 *
 * **When bounds are provable.** The device reduces every live position, grown by the quad radius of its
 * scale, into one box after each step; the box reaches the CPU one or more frames late through a
 * 16-byte asynchronous copy that never stalls the step. Until the first measurement lands the bound is
 * unknown. Afterwards the box grows by the largest speed a particle can reach times the simulated time
 * since the measurement, by the stage position offsets of every event generation, by the box of
 * emit commands issued since, by the largest scale a spawned particle can have and by the reach of the
 * ribbon history. The speed comes from the program: stage velocity intervals, constant and curl
 * acceleration over the longest lifetime, velocity inherited through event links, and the largest
 * `emitGpu` velocity seen. The bound is unknown, and the population is treated as visible, when:
 * a stage has a plane; `velocity`, `exchange`, `shape`, `surface` or `distance` field bindings are or
 * were set since the last `clearParticles()`; a checkpoint was restored; the device was replaced. A
 * `bounds` option replaces all of this with the caller's guarantee. Bounds are expressed in simulation
 * space and converted with the transform the system draws with.
 *
 * Culling drops the draw through the scene's own cull test, so it also skips the frame's draw work for
 * retained plans. Simulation of a hidden system is reduced only if a collected frame showed it outside
 * every view, so a visible particle is first drawn at the old rate for at most one frame after a camera
 * jump. Borrowed `ParticleRenderOutput` nodes are never culled, but count as views.
 */
// Structurally a ParticleGpuExtension; naming the internal interface would leak it into the installed declarations.
export class GpuParticleAdaptation {
  public readonly stats: GpuParticleAdaptationStats = {
    steps: 0,
    skippedSteps: 0,
    thinnedParticles: 0,
    droppedCommands: 0,
    measurements: 0,
  };
  public readonly source = boundsSource;

  private readonly _declared: GpuParticleBounds | null;
  private readonly _cull: boolean;
  private readonly _hidden: Required<GpuParticleHiddenPolicy> | null;
  private _quality: number;
  private _reach: Reach | null = null;
  private _trail: GpuTrailSettings | null = null;
  private _tainted = false;
  private _commandSpeed = 0;
  private _time = 0;
  private _steps = 0;
  private _accumulated = 0;
  private _carry = 0;
  private _measurement: Measurement | null = null;
  private _hull = emptyHull();
  private _pendingHull = emptyHull();
  private _staging: GPUBuffer | null = null;
  private _reading = false;
  private _epoch = 0;
  private _seen = false;
  private _seenVisible = false;
  private _isHidden = false;
  private _quadRadius = 0;
  private _flip = false;
  private readonly _rectangleA = new Rectangle();
  private readonly _rectangleB = new Rectangle();

  public constructor(options: GpuParticleAdaptationOptions = {}) {
    const { bounds, hidden } = options;

    this._cull = options.cull === true;
    this._quality = GpuParticleAdaptation._fraction(options.quality ?? 1, 'quality');
    this._declared =
      bounds === undefined ? null : { minX: bounds.x, minY: bounds.y, maxX: bounds.x + bounds.width, maxY: bounds.y + bounds.height };

    if (this._declared !== null && !Object.values(this._declared).every(Number.isFinite)) {
      throw new RangeError('GpuParticleAdaptation bounds must be finite.');
    }

    if (hidden === undefined) {
      this._hidden = null;

      return;
    }

    const interval = hidden.interval ?? 0.25;
    const maxCatchUp = hidden.maxCatchUp ?? 0.5;

    if (!(interval >= 0) || !(maxCatchUp > 0 && maxCatchUp <= 60)) {
      throw new RangeError('GpuParticleAdaptation hidden interval must be at least 0 and maxCatchUp in (0, 60].');
    }

    this._hidden = { interval, maxCatchUp, emission: GpuParticleAdaptation._fraction(hidden.emission ?? 1, 'hidden emission') };
  }

  private static _fraction(value: number, name: string): number {
    if (!(value >= 0 && value <= 1)) {
      throw new RangeError(`GpuParticleAdaptation ${name} must be from 0 through 1.`);
    }

    return value;
  }

  /** Fraction of emitted particles kept; lower it under load. Takes effect for the next `emitGpu`. */
  public get quality(): number {
    return this._quality;
  }

  public set quality(value: number) {
    this._quality = GpuParticleAdaptation._fraction(value, 'quality');
  }

  /** Whether the last collected frames showed the population outside every view; always false without a hidden policy. */
  public get hidden(): boolean {
    return this._hidden !== null && this._isHidden;
  }

  /** The current provable bound in simulation space, or `null` when it is unknown. */
  public get bounds(): GpuParticleBounds | null {
    if (this._declared !== null) {
      return this._declared;
    }

    const measurement = this._measurement;
    const reach = this._reach;

    if (measurement === null || reach === null || this._tainted) {
      return null;
    }

    const speed = this._speed(reach);
    const size = this._size(reach);
    const radius = size * this._quadRadius;
    const hull = this._hull;
    let { minX, minY, maxX, maxY } = measurement;

    if (hull.minX <= hull.maxX) {
      minX = Math.min(minX, hull.minX - radius);
      minY = Math.min(minY, hull.minY - radius);
      maxX = Math.max(maxX, hull.maxX + radius);
      maxY = Math.max(maxY, hull.maxY + radius);
    }

    if (minX > maxX) {
      return { minX, minY, maxX, maxY };
    }

    if (!Number.isFinite(speed)) {
      return null;
    }

    const trail = this._trail;
    const reachTrail = trail === null ? 0 : speed * (trail.points + 1) * trail.interval + trail.width * size * 0.5;
    const peak = Math.max(Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
    // The last term covers float32 rounding of the steps since the measurement.
    const margin =
      speed * (this._time - measurement.time) +
      (reach.depth + 1) * reach.offset +
      reachTrail +
      (peak + 1) * 1e-6 * (this._steps - measurement.steps + 2);

    return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin };
  }

  /** @internal */
  public attach(program: GpuParticleProgram, trail: GpuTrailSettings | null): void {
    // A new device or population voids every measurement of the previous one.
    this.invalidate();
    this._trail = trail;
    this._reach = reachOf(program);
  }

  /** @internal */
  public invalidate(): void {
    this._epoch++;
    this._measurement = null;
    this._staging?.destroy();
    this._staging = null;
    this._reading = false;
  }

  /** @internal */
  public reset(): void {
    this._epoch++;
    this._measurement = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, time: this._time, steps: this._steps };
    this._hull = emptyHull();
    this._pendingHull = emptyHull();
    this._commandSpeed = 0;
    this._tainted = false;
    this._accumulated = 0;
  }

  /** @internal */
  public get emissionCarry(): number {
    return this._carry;
  }

  /** @internal */
  public restored(emissionCarry: number): void {
    this.invalidate();
    this._tainted = true;
    this._carry = emissionCarry;
  }

  /** @internal */
  public detach(): void {
    this.invalidate();
  }

  /** @internal */
  public noteFields(bindings: GpuParticleFieldBindings | null): void {
    if (
      bindings !== null &&
      (bindings.velocity !== undefined ||
        bindings.exchange !== undefined ||
        bindings.shape !== undefined ||
        bindings.surface !== undefined ||
        bindings.distance !== undefined)
    ) {
      this._tainted = true;
    }
  }

  /** Returns how many particles of a command to keep, or -1 when a hidden population has no budget for it. @internal */
  public admit(count: number, options: GpuParticleEmissionOptions, queueFull: boolean): number {
    if (queueFull && this.hidden) {
      this.stats.droppedCommands++;

      return -1;
    }

    const fraction = this._quality * (this._hidden !== null && this._isHidden ? this._hidden.emission : 1);
    let kept = count;

    if (fraction < 1) {
      this._carry += count * fraction;
      kept = Math.floor(this._carry);
      this._carry -= kept;
      this.stats.thinnedParticles += count - kept;
    }

    if (kept > 0) {
      const speed = Math.hypot(options.velocityX ?? 0, options.velocityY ?? 0);
      const x = options.x ?? 0;
      const y = options.y ?? 0;

      this._commandSpeed = Math.max(this._commandSpeed, speed);

      for (const hull of [this._hull, this._pendingHull]) {
        hull.minX = Math.min(hull.minX, x);
        hull.minY = Math.min(hull.minY, y);
        hull.maxX = Math.max(hull.maxX, x);
        hull.maxY = Math.max(hull.maxY, y);
      }

      if (options.fromShape === true || options.fromSurface === true) {
        this._tainted = true;
      }
    }

    return kept;
  }

  /** Returns the seconds the next step simulates, or -1 to skip it. @internal */
  public schedule(dt: number): number {
    if (this._seen) {
      this._isHidden = !this._seenVisible && this.bounds !== null;
      this._seen = false;
      this._seenVisible = false;
    }

    const hidden = this._hidden;

    if (hidden === null) {
      return dt;
    }

    if (this._isHidden) {
      this._accumulated += dt;

      if (this._accumulated < hidden.interval || hidden.interval === Infinity) {
        this.stats.skippedSteps++;

        return -1;
      }
    }

    const step = this._isHidden
      ? Math.min(this._accumulated, hidden.maxCatchUp)
      : Math.min(dt + this._accumulated, Math.max(dt, hidden.maxCatchUp));

    this._accumulated = 0;

    return step;
  }

  /** Called with the simulated seconds just before the population steps. @internal */
  public advance(dt: number, population: ParticleGpuPopulation, quad: Float32Array): void {
    this._time += dt;
    this._steps++;
    this.stats.steps++;
    this._quadRadius = Math.max(...Array.from(quad, Math.abs));
    population.setExtensionParameters(this._quadRadius);
  }

  /** @internal */
  public record(encoder: GPUCommandEncoder, population: ParticleGpuPopulation): void {
    if (this._reading) {
      return;
    }

    const device = population.device;
    const staging = (this._staging ??= device.createBuffer({
      label: 'particle-population-bounds',
      size: 16,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    }));
    const { _epoch: epoch, _time: time, _steps: steps } = this;

    population.dispatch(encoder, 'boundsReset', 1);
    population.dispatch(encoder, 'bounds', null, 96);
    encoder.copyBufferToBuffer(population.indirectBuffer, 136, staging, 0, 16);
    this._reading = true;
    this._pendingHull = emptyHull();
    // A mapped buffer may not be used by a pending submission; the copy must be submitted first.
    population.publish();
    staging.mapAsync(GPUMapMode.READ).then(
      () => {
        const keys = new Uint32Array(staging.getMappedRange().slice(0, 16));

        staging.unmap();
        this._reading = false;

        if (epoch === this._epoch) {
          const [lowX = 0, lowY = 0, highX = 0, highY = 0] = keys;
          const empty = lowX > highX || lowY > highY;

          this._measurement = {
            minX: empty ? Infinity : decode(lowX),
            minY: empty ? Infinity : decode(lowY),
            maxX: empty ? -Infinity : decode(highX),
            maxY: empty ? -Infinity : decode(highY),
            time,
            steps,
          };
          this._hull = this._pendingHull;
          this._pendingHull = emptyHull();
          this.stats.measurements++;
        }
      },
      () => {
        this._reading = false;
      },
    );
  }

  /**
   * Records whether a view sees the population; `rect` is the view's world-space cull rectangle and
   * `node` the drawing node. The system itself also gets its cull area refreshed. @internal
   */
  public observe(rect: ReadonlyRectangle, node: AdaptedNode, primary: boolean): void {
    const world = this._world(node);

    this._seen = true;
    this._seenVisible ||=
      world === null ||
      (world.width >= 0 &&
        rect.x <= world.x + world.width &&
        rect.x + rect.width >= world.x &&
        rect.y <= world.y + world.height &&
        rect.y + rect.height >= world.y);

    if (primary) {
      this.applyCull(node);
    }
  }

  /** Points the node's cull area at the current provable bound, or restores unconditional drawing. @internal */
  public applyCull(node: AdaptedNode): void {
    if (!this._cull && this._hidden === null) {
      return;
    }

    const world = this._world(node);

    if (world === null || world.width < 0) {
      node.cullable = false;
      node.cullArea = null;

      return;
    }

    const current = node.cullArea;

    const unchanged =
      node.cullable && current?.x === world.x && current.y === world.y && current.width === world.width && current.height === world.height;

    if (!unchanged) {
      // Replacing the reference is what invalidates retained plans; an in-place edit would not.
      this._flip = !this._flip;
      const next = this._flip ? this._rectangleA : this._rectangleB;

      next.set(world.x, world.y, world.width, world.height);
      node.cullArea = next;
      node.cullable = true;
    }
  }

  private _world(node: AdaptedNode): { x: number; y: number; width: number; height: number } | null {
    const bounds = this.bounds;

    if (bounds === null) {
      return null;
    }

    if (bounds.minX > bounds.maxX) {
      return { x: 0, y: 0, width: -1, height: 0 };
    }

    const { a, b, x, c, d, y } = node.getParticleTransform();
    const xs = [bounds.minX, bounds.maxX];
    const ys = [bounds.minY, bounds.maxY];
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];

    for (const px of xs) {
      for (const py of ys) {
        const wx = a * px + b * py + x;
        const wy = c * px + d * py + y;

        minX = Math.min(minX, wx);
        minY = Math.min(minY, wy);
        maxX = Math.max(maxX, wx);
        maxY = Math.max(maxY, wy);
      }
    }

    return [minX, minY, maxX, maxY].every(Number.isFinite) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
  }

  private _speed(reach: Reach): number {
    const speed = reach.own.map(own => own + this._commandSpeed);

    for (let generation = 0; generation < reach.depth; generation++) {
      for (const [from, to, scale] of reach.links) {
        speed[to] = Math.max(speed[to] ?? 0, scale * (speed[from] ?? 0) + (reach.own[to] ?? 0));
      }
    }

    return Math.max(...speed);
  }

  /** Largest scale length of any particle the program can spawn, including scale inherited through events. */
  private _size(reach: Reach): number {
    const size = [...reach.size];

    for (let generation = 0; generation < reach.depth; generation++) {
      for (const [from, to] of reach.scaleLinks) {
        size[to] = Math.max(size[to] ?? 0, (size[from] ?? 0) * (reach.size[to] ?? 0));
      }
    }

    return Math.max(...size);
  }
}

/** The node surface an adaptation reads and drives. @internal */
export interface AdaptedNode {
  cullable: boolean;
  cullArea: Rectangle | null;
  getParticleTransform(): {
    readonly a: number;
    readonly b: number;
    readonly x: number;
    readonly c: number;
    readonly d: number;
    readonly y: number;
  };
}
