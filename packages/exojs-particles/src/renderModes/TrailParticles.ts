import type { Material } from '@codexo/exojs';
import { Shader } from '@codexo/exojs';
import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';

import type { ColorGradient } from '#distributions/ColorGradient';
import type { LifetimeFunction } from '#distributions/Distribution';
import type { ParticleBatch } from '#ParticleStorage';
import type { ParticleSystem } from '#ParticleSystem';
import { multiplyTrailColor } from '#trails/trailStyle';

import { ParticleBufferLayout } from './ParticleBufferLayout';
import { ParticleMaterial } from './ParticleMaterial';
import { ParticleRenderMode } from './ParticleRenderMode';
import fragmentSource from './shaders/trail.frag';
import vertexSourceModule from './shaders/trail.vert';
import trailParticleWgslModule from './shaders/trail-particles.wgsl';

const vertexSource = spliceGlslPrologue(vertexSourceModule, colorShaderSourcesGlsl);

const vertexStrideBytes = 20;
const wordsPerVertex = vertexStrideBytes / Float32Array.BYTES_PER_ELEMENT;
const defaultWidth = 1;
const defaultPoints = 8;
const defaultInterval = 1 / 30;
const defaultFade = 0;

/** Construction options for {@link TrailParticles}. */
export interface TrailParticlesOptions {
  /**
   * Width of the trail in simulation units, before per-particle scaling.
   * The half-width actually emitted is `width * scaleX[i] / 2`.
   *
   * @default 1
   */
  readonly width?: number;

  /**
   * Recorded positions kept behind each particle, rounded down to a whole
   * number and at least one. Together with {@link interval} this fixes how far
   * back a trail reaches: `points * interval` seconds of travel.
   *
   * Costs `capacity * points * 3` floats for positions and timestamps, plus
   * bounded per-particle bookkeeping, for the system this mode is attached to.
   *
   * @default 8
   */
  readonly points?: number;

  /**
   * Seconds between two recorded positions, measured on each particle's own
   * age so the trail spans the same amount of travel at any frame rate.
   *
   * A floor rather than a guarantee: a frame longer than the interval records
   * one position, not several, because the positions in between were never
   * simulated.
   *
   * @default 1 / 30
   */
  readonly interval?: number;

  /**
   * Alpha multiplier at the oldest end of a trail, interpolated from `1` at
   * the particle itself. A trail carries one particle's tint from end to end,
   * so this is what separates head from tail; `1` draws it as a solid band.
   *
   * @default 0
   */
  readonly fade?: number;

  /**
   * Record at this travelled distance instead of `interval`. Interpolates the
   * observed segment, with at most `points` samples per build. Simulation units.
   */
  readonly distance?: number;

  /** Maximum retained seconds. The oldest segment is clipped to this age. */
  readonly duration?: number;

  /** Width multiplier from head (0) to tail (1), sampled by path length. */
  readonly widthCurve?: LifetimeFunction<number>;

  /** Authored sRGB gradient multiplied by each particle's tint from head to tail. */
  readonly colorGradient?: ColorGradient;

  /** Simulation distance per U repetition. Omit to stretch once; use a repeating sampler. */
  readonly textureLength?: number;

  /** Initial texture phase in repetitions. @default 0 */
  readonly uvOffset?: number;

  /** Maximum miter length as a multiple of half-width. @default 4 */
  readonly miterLimit?: number;
}

/**
 * WGSL counterpart of `shaders/trail.vert` + `shaders/trail.frag`. Vertex and
 * fragment entry points share one source per WGSL convention, and the
 * per-vertex attributes bind by `@location`, matching the declaration order and
 * byte offsets of {@link TrailParticles.dataLayout}.
 *
 * The uniform struct is the one the WebGPU particle renderer writes for every
 * mode, so `localBounds` and `uvBounds` are declared but unused here: the
 * trails carry their own final positions and UVs, and only the projection, the
 * system transform and the premultiply flag are read.
 */
export const trailParticleWgsl = `${colorShaderSourcesWgsl}${trailParticleWgslModule}`;

/**
 * A motion trail behind every particle: each one drags a strip through the
 * positions it recently occupied, and all of them are drawn in a single
 * non-instanced draw.
 *
 * Where `RibbonParticles` connects the particles of one system into one band,
 * this connects each particle to its own past - the shape a swarm of sparks,
 * tracer rounds or comet debris wants, where every element needs its own
 * streak.
 *
 * Layout of the per-vertex buffer {@link build} fills (20 bytes, 3 attributes):
 *
 * ```
 *   a_position   f32x2  (offset  0,  8 bytes)  strip vertex (simulation space)
 *   a_texcoord   f32x2  (offset  8,  8 bytes)  u along the trail, v across it
 *   a_color      u8x4   (offset 16,  4 bytes)  RGBA tint, alpha faded by age
 * ```
 *
 * **History is recorded on the particle's own clock.** Interval sampling keeps
 * observed positions; optional `distance` sampling interpolates each observed
 * segment onto a distance grid. Neither invents curvature between updates.
 * `duration` clips the tail by time. The live position remains attached between
 * samples; bounded miters avoid spikes at acute turns and reversals. Widths are
 * in simulation units and follow camera scaling, rather than screen pixels.
 *
 * History is observed when the system is rendered. Applications that need to
 * sample moving attachments independently of visibility should use SweptTrail.
 *
 * **One instance per system.** The history is per-particle state carried
 * across frames and addressed by simulation slot, so two systems sharing one
 * instance would overwrite each other's trails.
 *
 * **The strips are built on the CPU**, so this mode is not GPU-eligible and a
 * system using it stays on the CPU simulation path (observable through
 * `ParticleSystem.gpuMode`). That is also what lets the history survive a
 * death: CPU-mode slots are dense and compaction copies survivors forward
 * stably, which is what {@link build} re-aligns the history rows against. It
 * tracks each particle across slot reuse, so a replacement starts a new trail.
 * An update module that rewrites a live particle's lifetime also restarts its trail.
 *
 * @example
 * const sparks = new ParticleSystem(sparkTexture, {
 *     capacity: 256,
 *     render: new TrailParticles({ width: 3, points: 12 }),
 * });
 */
export class TrailParticles extends ParticleRenderMode {
  public readonly instanced = false;

  /**
   * Floats spanned by one vertex. Exposed so callers reading {@link data} can
   * step through it without hard-coding the stride.
   */
  public readonly floatsPerVertex = wordsPerVertex;

  /**
   * The draw covers whatever {@link build} emitted this frame. Non-indexed by
   * construction: the strip's own vertex order is its topology, and an index
   * list would pin the draw to a fixed index count.
   */
  public readonly dataLayout = new ParticleBufferLayout({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    ],
    stride: vertexStrideBytes,
    topology: 'triangle-strip',
    usage: 'stream',
  });

  private readonly _width: number;
  private readonly _points: number;
  private readonly _interval: number;
  private readonly _fade: number;
  private readonly _distance: number | undefined;
  private readonly _duration: number;
  private readonly _widthCurve: LifetimeFunction<number> | undefined;
  private readonly _colorGradient: ColorGradient | undefined;
  private readonly _textureLength: number | undefined;
  private readonly _miterLimit: number;

  /** Texture phase in repetitions, read on each build. */
  public uvOffset: number;

  private readonly _pathX: Float32Array;
  private readonly _pathY: Float32Array;
  private readonly _pathDistance: Float64Array;
  private readonly _pathAge: Float32Array;

  private _material: ParticleMaterial | null = null;
  private _float32 = new Float32Array(this.data);
  private _uint32 = new Uint32Array(this.data);

  private _historyCapacity = 0;
  private _ring = new Float32Array(0);
  private _ringAge = new Float32Array(0);
  private _lastX = new Float32Array(0);
  private _lastY = new Float32Array(0);
  private _lastAge = new Float32Array(0);
  private _lastMovementAge = new Float32Array(0);
  private _distanceRemainder = new Float64Array(0);
  private _ringHead = new Int32Array(0);
  private _ringCount = new Int32Array(0);
  private _lastSample = new Float32Array(0);
  private _lastSpawnId = new Float64Array(0);
  private _lastLifetime = new Float32Array(0);
  private _rows = 0;

  public constructor(options: TrailParticlesOptions = {}) {
    super();

    this._width = options.width ?? defaultWidth;
    this._points = Math.max(1, Math.floor(options.points ?? defaultPoints));
    this._interval = options.interval ?? defaultInterval;
    this._fade = options.fade ?? defaultFade;
    this._distance = options.distance;
    this._duration = options.duration ?? Infinity;
    this._widthCurve = options.widthCurve;
    this._colorGradient = options.colorGradient;
    this._textureLength = options.textureLength;
    this._miterLimit = options.miterLimit ?? 4;
    this.uvOffset = options.uvOffset ?? 0;

    this._validateOptions(options);

    this._pathX = new Float32Array(this._points + 1);
    this._pathY = new Float32Array(this._points + 1);
    this._pathDistance = new Float64Array(this._points + 1);
    this._pathAge = new Float32Array(this._points + 1);
  }

  private _validateOptions(options: TrailParticlesOptions): void {
    if (!Number.isSafeInteger(this._points) || this._points > 1_000_000) {
      throw new RangeError('TrailParticles points must be finite and at most 1000000.');
    }

    if (!(this._interval > 0) || !Number.isFinite(this._interval)) {
      throw new RangeError('TrailParticles interval must be finite and positive.');
    }

    if (this._distance !== undefined && (!(this._distance > 0) || !Number.isFinite(this._distance))) {
      throw new RangeError('TrailParticles distance must be finite and positive.');
    }

    if (!(this._duration > 0) || (options.duration !== undefined && !Number.isFinite(this._duration))) {
      throw new RangeError('TrailParticles duration must be finite and positive.');
    }

    if (this._textureLength !== undefined && (!(this._textureLength > 0) || !Number.isFinite(this._textureLength))) {
      throw new RangeError('TrailParticles textureLength must be finite and positive.');
    }

    if (!(this._miterLimit >= 1) || !Number.isFinite(this._miterLimit)) {
      throw new RangeError('TrailParticles miterLimit must be finite and at least one.');
    }
  }

  /**
   * Built on first read rather than in the constructor: a system may be
   * simulated without ever being drawn, and the shader pair is only needed
   * once a backend actually compiles it.
   */
  public get material(): Material {
    this._material ??= new ParticleMaterial({
      shader: new Shader({
        glsl: { vertex: vertexSource, fragment: fragmentSource },
        wgsl: trailParticleWgsl,
      }),
    });

    return this._material;
  }

  public build(system: ParticleSystem, particles: ParticleBatch): void {
    const limit = particles.count;

    if (limit === 0) {
      this._rows = 0;
      this._setCount(0);

      return;
    }

    this._growHistory(particles.capacity);
    this._record(particles, system._storage.spawnIds, limit);

    // Worst case: every particle contributes its full ring plus the live head,
    // and every strip after the first is opened by two degenerate vertices.
    this._ensureCapacity(limit * (2 * (this._points + 1) + 2) * vertexStrideBytes);
    this._setCount(this._expand(particles, limit));
  }

  public override destroy(): void {
    this._material?.destroy();
    this._material = null;
  }

  protected override _onBufferGrown(data: ArrayBuffer): void {
    this._float32 = new Float32Array(data);
    this._uint32 = new Uint32Array(data);
  }

  private _growHistory(capacity: number): void {
    if (this._historyCapacity >= capacity) {
      return;
    }

    this._historyCapacity = capacity;
    this._ring = new Float32Array(capacity * this._points * 2);
    this._ringAge = new Float32Array(capacity * this._points);
    this._lastX = new Float32Array(capacity);
    this._lastY = new Float32Array(capacity);
    this._lastAge = new Float32Array(capacity);
    this._lastMovementAge = new Float32Array(capacity);
    this._distanceRemainder = new Float64Array(capacity);
    this._ringHead = new Int32Array(capacity);
    this._ringCount = new Int32Array(capacity);
    this._lastSample = new Float32Array(capacity);
    this._lastSpawnId = new Float64Array(capacity);
    this._lastLifetime = new Float32Array(capacity);
    this._rows = 0;
  }

  /**
   * Re-align the history rows carried from the last frame with this frame's
   * slots, then append a sample to each.
   */
  private _record(particles: ParticleBatch, spawnIds: Float64Array, limit: number): void {
    const { x: posX, y: posY } = particles.position;
    const { elapsed, lifetime } = particles.timing;
    const lastSpawnId = this._lastSpawnId;
    const lastLifetime = this._lastLifetime;
    const rows = this._rows;

    let source = 0;

    for (let i = 0; i < limit; i++) {
      const age = elapsed[i]!;
      const life = lifetime[i]!;
      const spawnId = spawnIds[i]!;

      // Stable compaction preserves spawn order; age and lifetime alone cannot
      // distinguish a survivor from a replacement that reused its slot.
      while (source < rows && lastSpawnId[source] !== spawnId) {
        source++;
      }

      if (source < rows && lastLifetime[source] === life && age >= this._lastAge[source]!) {
        this._moveRow(source, i);
        this._sample(i, posX[i]!, posY[i]!, age);
      } else {
        this._restartRow(i, posX[i]!, posY[i]!, age);
      }

      if (source < rows) {
        source++;
      }

      lastSpawnId[i] = spawnId;
      lastLifetime[i] = life;
    }

    this._rows = limit;
  }

  private _moveRow(from: number, to: number): void {
    if (from === to) {
      return;
    }

    const span = this._points * 2;

    // Compaction only ever moves a survivor towards zero, so the destination
    // row is always below the source and the overlapping copy is safe.
    this._ring.copyWithin(to * span, from * span, from * span + span);
    this._ringHead[to] = this._ringHead[from]!;
    this._ringCount[to] = this._ringCount[from]!;
    this._lastSample[to] = this._lastSample[from]!;
    this._ringAge.copyWithin(to * this._points, from * this._points, (from + 1) * this._points);
    this._lastX[to] = this._lastX[from]!;
    this._lastY[to] = this._lastY[from]!;
    this._lastAge[to] = this._lastAge[from]!;
    this._lastMovementAge[to] = this._lastMovementAge[from]!;
    this._distanceRemainder[to] = this._distanceRemainder[from]!;
  }

  private _restartRow(row: number, x: number, y: number, age: number): void {
    this._ringHead[row] = 0;
    this._ringCount[row] = 0;
    this._lastSample[row] = age;
    this._lastX[row] = x;
    this._lastY[row] = y;
    this._lastAge[row] = age;
    this._lastMovementAge[row] = age;
    this._distanceRemainder[row] = 0;
    this._push(row, x, y, age);
  }

  private _sample(row: number, x: number, y: number, age: number): void {
    const oldX = this._lastX[row]!;
    const oldY = this._lastY[row]!;
    const oldAge = this._lastAge[row]!;
    const travelled = Math.hypot(x - oldX, y - oldY);

    if (travelled > 0) {
      this._lastMovementAge[row] = age;
    }

    if (this._distance !== undefined) {
      const spacing = this._distance;
      const remainder = this._distanceRemainder[row]!;
      const complete = remainder + travelled;

      if (Number.isFinite(complete)) {
        // The quotient can exceed the exact-integer range or overflow even
        // while both operands are finite. Iterate bounded ordinals and work
        // backwards from the last sample, never increment an enormous rank.
        const samples = Math.min(this._points, Math.floor(complete / spacing));
        const remaining = complete % spacing;

        for (let sample = 0; sample < samples; sample++) {
          const distance = travelled - remaining - (samples - 1 - sample) * spacing;
          const ratio = Math.max(0, Math.min(1, distance / travelled));

          this._push(row, oldX + (x - oldX) * ratio, oldY + (y - oldY) * ratio, oldAge + (age - oldAge) * ratio);
        }

        this._distanceRemainder[row] = remaining;
      } else {
        this._ringHead[row] = 0;
        this._ringCount[row] = 0;
        this._distanceRemainder[row] = 0;
      }
    } else {
      const last = this._lastSample[row]!;
      const steps = Math.floor((age - last) / this._interval);

      if (steps > 0) {
        // Preserve the interval mode's observed-pose contract. Distance mode
        // explicitly opts into linearly interpolated intermediate positions.
        this._lastSample[row] = last + steps * this._interval;
        this._push(row, x, y, age);
      }
    }

    this._lastX[row] = x;
    this._lastY[row] = y;
    this._lastAge[row] = age;
  }

  private _push(row: number, x: number, y: number, age: number): void {
    const points = this._points;
    const head = this._ringHead[row]!;
    const count = this._ringCount[row]!;
    const offset = (row * points + head) * 2;

    this._ring[offset] = x;
    this._ring[offset + 1] = y;
    this._ringAge[row * points + head] = age;
    this._ringHead[row] = head + 1 === points ? 0 : head + 1;

    if (count < points) {
      this._ringCount[row] = count + 1;
    }
  }

  /** Expand every particle's recorded path into one triangle strip. */
  private _expand(particles: ParticleBatch, limit: number): number {
    const { x: posX, y: posY } = particles.position;
    const { x: scaleX } = particles.scale;
    const { color } = particles;
    const points = this._points;
    const ring = this._ring;
    const pathX = this._pathX;
    const pathY = this._pathY;
    const pathDistance = this._pathDistance;

    let vertexCount = 0;

    for (let i = 0; i < limit; i++) {
      // Newest first: the live position, then the ring walked backwards from
      // the most recent sample. The live head keeps the strip attached to the
      // particle between two samples.
      pathX[0] = posX[i]!;
      pathY[0] = posY[i]!;
      pathDistance[0] = 0;
      this._pathAge[0] = this._lastMovementAge[i]!;

      const age = particles.timing.elapsed[i]!;
      const cutoff = age - this._duration;

      if (this._lastMovementAge[i]! <= cutoff) {
        continue;
      }

      const head = this._ringHead[i]!;
      const recorded = this._ringCount[i]!;

      let length = 1;
      let travelled = 0;

      for (let k = 0; k < recorded; k++) {
        const offset = (i * points + ((head - 1 - k + points) % points)) * 2;
        let x = ring[offset]!;
        let y = ring[offset + 1]!;

        const sampleAge = this._ringAge[offset / 2]!;
        const previousAge = this._pathAge[length - 1]!;

        if (sampleAge < cutoff && previousAge > sampleAge) {
          const ratio = Math.max(0, (previousAge - cutoff) / (previousAge - sampleAge));

          x = pathX[length - 1]! + (x - pathX[length - 1]!) * ratio;
          y = pathY[length - 1]! + (y - pathY[length - 1]!) * ratio;
        }

        const segment = Math.hypot(x - pathX[length - 1]!, y - pathY[length - 1]!);

        // On the frame a position is recorded it is the live one, and a
        // particle that stood still records the same spot repeatedly; either
        // way the duplicate would only contribute a zero-length segment.
        if (segment === 0) {
          continue;
        }

        travelled += segment;
        pathX[length] = x;
        pathY[length] = y;
        pathDistance[length] = travelled;
        this._pathAge[length] = Math.max(sampleAge, cutoff);
        length++;

        if (sampleAge <= cutoff) {
          break;
        }
      }

      // A strip needs a segment, and a segment needs two positions that are
      // not the same point.
      if (travelled === 0) {
        continue;
      }

      // Two degenerate vertices open a new strip inside the single draw without
      // joining it to the previous particle's. Both strips span an even number
      // of vertices, so the winding survives the restart. They are written
      // afterwards, once the vertices they duplicate exist.
      const stripStart = vertexCount === 0 ? 0 : vertexCount + 2;
      const written = this._expandPath(length, travelled, (this._width * scaleX[i]!) / 2, color[i]!, stripStart);

      if (written === 0) {
        continue;
      }

      if (stripStart !== vertexCount) {
        this._copyVertex(vertexCount - 1, vertexCount);
        this._copyVertex(stripStart, vertexCount + 1);
      }

      vertexCount = stripStart + written;
    }

    return vertexCount;
  }

  /**
   * Write one particle's path as a pair of vertices per position, starting at
   * `start`, and report how many vertices that produced.
   */
  private _expandPath(length: number, travelled: number, halfWidth: number, packed: number, start: number): number {
    const pathX = this._pathX;
    const pathY = this._pathY;
    const pathDistance = this._pathDistance;
    const fade = this._fade;
    const f32 = this._float32;
    const u32 = this._uint32;

    let vertexCount = 0;

    for (let k = 0; k < length; k++) {
      const before = k === 0 ? 0 : k - 1;
      const after = k === length - 1 ? k : k + 1;
      let inX = pathX[k]! - pathX[before]!;
      let inY = pathY[k]! - pathY[before]!;
      let outX = pathX[after]! - pathX[k]!;
      let outY = pathY[after]! - pathY[k]!;
      const inLength = pathDistance[k]! - pathDistance[before]!;
      const outLength = pathDistance[after]! - pathDistance[k]!;

      if (inLength > 0) {
        inX /= inLength;
        inY /= inLength;
      }

      if (outLength > 0) {
        outX /= outLength;
        outY /= outLength;
      }

      if (inLength === 0) {
        inX = outX;
        inY = outY;
      }

      if (outLength === 0) {
        outX = inX;
        outY = inY;
      }

      let directionX = inX + outX;
      let directionY = inY + outY;
      const directionLength = Math.hypot(directionX, directionY);

      if (directionLength > 1e-6) {
        directionX /= directionLength;
        directionY /= directionLength;
      } else {
        // A reversal has no finite miter. Use the incoming normal instead of
        // magnifying noise or producing infinities.
        directionX = inX;
        directionY = inY;
      }

      const ratio = pathDistance[k]! / travelled;
      const width = halfWidth * Math.max(0, this._widthCurve?.evaluate(ratio) ?? 1);
      const projection = Math.abs(directionX * inX + directionY * inY);
      const miter = Math.min(this._miterLimit, 1 / Math.max(projection, 1e-6));
      const offsetX = -directionY * width * miter;
      const offsetY = directionX * width * miter;
      const u = this.uvOffset + (this._textureLength === undefined ? ratio : pathDistance[k]! / this._textureLength);
      const tint = multiplyTrailColor(packed, this._colorGradient?.evaluateRgba(ratio) ?? 0xffffffff, fade + (1 - fade) * (1 - ratio));

      let offset = (start + vertexCount) * wordsPerVertex;

      f32[offset + 0] = pathX[k]! - offsetX;
      f32[offset + 1] = pathY[k]! - offsetY;
      f32[offset + 2] = u;
      f32[offset + 3] = 0;
      u32[offset + 4] = tint;

      offset += wordsPerVertex;

      f32[offset + 0] = pathX[k]! + offsetX;
      f32[offset + 1] = pathY[k]! + offsetY;
      f32[offset + 2] = u;
      f32[offset + 3] = 1;
      u32[offset + 4] = tint;

      vertexCount += 2;
    }

    return vertexCount;
  }

  private _copyVertex(from: number, to: number): void {
    const source = from * wordsPerVertex;

    this._uint32.copyWithin(to * wordsPerVertex, source, source + wordsPerVertex);
  }
}
