import type { Seconds } from '#core/units';
import type { PointLike } from '#math/PointLike';
import { Mesh, type MeshOptions } from '#rendering/mesh/Mesh';

import type { ColorGradient } from '#vfx/particles/distributions/ColorGradient';
import type { LifetimeFunction } from '#vfx/particles/distributions/Distribution';

import { multiplyTrailColor } from './trailStyle';

const sampleStride = 6;

/** Construction options for {@link SweptTrail}. */
export interface SweptTrailOptions {
  /** Maximum recorded cross-sections, at least two. The live head is additional. @default 64 */
  readonly capacity?: number;
  /** Seconds until a recorded section disappears. @default 0.3 */
  readonly duration?: number;
  /** Distance travelled by the faster endpoint between samples. @default 2 */
  readonly distance?: number;
  /** Width multiplier along retained age (zero at the head, one at the tail). */
  readonly widthCurve?: LifetimeFunction<number>;
  /** Authored sRGB tint along retained age. Multiplied by the mesh tint when rendering. */
  readonly colorGradient?: ColorGradient;
  /** Local distance per texture repetition; omit to stretch once across the visible trail. */
  readonly textureLength?: number;
  /** Initial offset along the texture's U axis, measured in repetitions. @default 0 */
  readonly uvOffset?: number;
  /** The caller owns the texture and material. Use a repeating texture sampler for repetition. */
  readonly texture?: MeshOptions['texture'];
  readonly material?: MeshOptions['material'];
}

/**
 * A bounded ribbon swept between two moving attachment points, rendered by the native Mesh renderer.
 *
 * Call `update(dt)` once per simulation step, then `sample(base, tip)`. The points are copied in this
 * drawable's local space. Keep the trail under an unmoving world parent for a weapon's detached wake;
 * transform socket positions into that space before sampling. Moving or reparenting the trail moves
 * its existing geometry just like an ordinary Mesh. Call {@link clear} to break a teleport or a cut.
 *
 * Samples interpolate linearly between observed endpoint poses, using the faster endpoint's travel
 * distance. Work and memory are bounded by capacity even after a large step. Rotation between samples
 * is a chord, so callers should still sample each simulation step. History advances without rendering,
 * expires when sampling stops, and never requires a GPU readback. Geometry is built on the CPU and uses
 * the ordinary WebGL2/WebGPU mesh paths. Texture, material and attachment nodes remain caller-owned.
 */
export class SweptTrail extends Mesh {
  public readonly capacity: number;
  public readonly duration: number;
  public readonly distance: number;
  /** Texture phase in repetitions. Change it before `update` or `sample` to scroll the trail. */
  public uvOffset: number;

  private readonly _history: Float64Array;
  private readonly _path: Float64Array;
  private readonly _widthCurve: LifetimeFunction<number> | undefined;
  private readonly _colorGradient: ColorGradient | undefined;
  private readonly _textureLength: number | undefined;
  private _head = 0;
  private _count = 0;
  private _clock = 0;
  private _sampleTime = 0;
  private _liveTime = 0;
  private _travelled = 0;
  private _remainder = 0;
  private _hasSample = false;
  private _baseX = 0;
  private _baseY = 0;
  private _tipX = 0;
  private _tipY = 0;
  private _drawCount = 0;

  public constructor(options: SweptTrailOptions = {}) {
    const capacity = options.capacity ?? 64;
    const duration = options.duration ?? 0.3;
    const distance = options.distance ?? 2;

    if (!Number.isSafeInteger(capacity) || capacity < 2 || capacity > 1_000_000) {
      throw new RangeError('SweptTrail capacity must be an integer between 2 and 1000000.');
    }

    if (!(duration > 0) || !Number.isFinite(duration) || !(distance > 0) || !Number.isFinite(distance)) {
      throw new RangeError('SweptTrail duration and distance must be finite and positive.');
    }

    if (options.textureLength !== undefined && (!(options.textureLength > 0) || !Number.isFinite(options.textureLength))) {
      throw new RangeError('SweptTrail textureLength must be finite and positive.');
    }

    super({
      vertices: new Float32Array(capacity * 12),
      uvs: new Float32Array(capacity * 12),
      colors: new Uint32Array(capacity * 6),
      texture: options.texture ?? null,
      ...(options.material === undefined ? {} : { material: options.material }),
    });

    this.capacity = capacity;
    this.duration = duration;
    this.distance = distance;
    this.uvOffset = options.uvOffset ?? 0;
    this._widthCurve = options.widthCurve;
    this._colorGradient = options.colorGradient;
    this._textureLength = options.textureLength;
    this._history = new Float64Array(capacity * sampleStride);
    this._path = new Float64Array((capacity + 1) * sampleStride);
  }

  /** Number of active triangle-list vertices; inactive capacity is neither uploaded nor drawn. */
  public override get vertexCount(): number {
    return this._drawCount;
  }

  /** Current number of recorded cross-sections, excluding the live head. */
  public get sampleCount(): number {
    return this._count;
  }

  /** Advance the history clock and fade a wake even when no new points arrive. */
  public update(dt: Seconds): void {
    if (this.destroyed) {
      return;
    }

    if (!Number.isFinite(dt) || dt < 0) {
      if (__DEV__) {
        throw new RangeError('SweptTrail update requires finite, non-negative seconds.');
      }

      return;
    }

    this._clock += dt;
    this._rebuild();
  }

  /** Copy one observed attachment pose at the current history clock. */
  public sample(base: PointLike, tip: PointLike): void {
    if (this.destroyed) {
      return;
    }

    const bx = base.x;
    const by = base.y;
    const tx = tip.x;
    const ty = tip.y;

    if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(tx) || !Number.isFinite(ty)) {
      if (__DEV__) {
        throw new RangeError('SweptTrail attachment positions must be finite.');
      }

      return;
    }

    if (!this._hasSample) {
      this.clear();
      this._push(bx, by, tx, ty, this._clock, 0);
      this._hasSample = true;
      this._liveTime = this._clock;
    } else {
      const travel = Math.max(Math.hypot(bx - this._baseX, by - this._baseY), Math.hypot(tx - this._tipX, ty - this._tipY));

      if (travel > 0) {
        this._liveTime = this._clock;

        if (this._count === 0) {
          this._push(this._baseX, this._baseY, this._tipX, this._tipY, this._sampleTime, this._travelled);
        }
      }

      const complete = this._remainder + travel;

      if (!Number.isFinite(complete) || !Number.isFinite(this._travelled + travel)) {
        this.clear();

        return;
      }

      const samples = Math.min(this.capacity, Math.floor(complete / this.distance));
      const remaining = complete % this.distance;

      // Samples older than the bounded ring would be immediately overwritten.
      // Skipping them keeps a teleport O(capacity), never O(distance travelled).
      // Bounded ordinals also progress when the unbounded rank exceeds 2^53.
      for (let sample = 0; sample < samples; sample++) {
        const travelled = travel - remaining - (samples - 1 - sample) * this.distance;
        const ratio = Math.max(0, Math.min(1, travelled / travel));

        this._push(
          this._baseX + (bx - this._baseX) * ratio,
          this._baseY + (by - this._baseY) * ratio,
          this._tipX + (tx - this._tipX) * ratio,
          this._tipY + (ty - this._tipY) * ratio,
          this._sampleTime + (this._clock - this._sampleTime) * ratio,
          this._travelled + travelled,
        );
      }

      this._travelled += travel;
      this._remainder = remaining;
    }

    this._baseX = bx;
    this._baseY = by;
    this._tipX = tx;
    this._tipY = ty;
    this._sampleTime = this._clock;
    this._rebuild();
  }

  /** Remove the wake and disconnect the next sample from the previous attachment pose. */
  public clear(): void {
    this._head = 0;
    this._count = 0;
    this._drawCount = 0;
    this._hasSample = false;
    this._travelled = 0;
    this._remainder = 0;

    if (!this.destroyed) {
      this.setLocalBounds(0, 0, 0, 0);
      this.invalidateCache();
    }
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.clear();
    super.destroy();
  }

  private _push(bx: number, by: number, tx: number, ty: number, time: number, distance: number): void {
    const offset = this._head * sampleStride;
    const history = this._history;

    history[offset] = bx;
    history[offset + 1] = by;
    history[offset + 2] = tx;
    history[offset + 3] = ty;
    history[offset + 4] = time;
    history[offset + 5] = distance;
    this._head = (this._head + 1) % this.capacity;
    this._count = Math.min(this.capacity, this._count + 1);
  }

  /* eslint-disable @typescript-eslint/no-non-null-assertion -- Every typed-array index below is bounded by the fixed capacity; constructor supplies both UV and color buffers. */
  private _rebuild(): void {
    if (!this._hasSample || this._clock - this._liveTime >= this.duration) {
      this._count = 0;
      this._drawCount = 0;
      this.setLocalBounds(0, 0, 0, 0);
      this.invalidateCache();

      return;
    }

    const path = this._path;
    const history = this._history;
    const cutoff = this._clock - this.duration;

    path[0] = this._baseX;
    path[1] = this._baseY;
    path[2] = this._tipX;
    path[3] = this._tipY;
    path[4] = this._liveTime;
    path[5] = this._travelled;

    let count = 1;

    for (let i = 0; i < this._count; i++) {
      const source = ((this._head - 1 - i + this.capacity) % this.capacity) * sampleStride;
      const previous = (count - 1) * sampleStride;
      const target = count * sampleStride;

      if (history[source + 5] === path[previous + 5]) {
        continue;
      }

      const time = history[source + 4]!;
      const ratio = time < cutoff ? (path[previous + 4]! - cutoff) / (path[previous + 4]! - time) : 1;

      for (let field = 0; field < sampleStride; field++) {
        path[target + field] = path[previous + field]! + (history[source + field]! - path[previous + field]!) * ratio;
      }

      count++;

      if (time <= cutoff) {
        break;
      }
    }

    this._drawCount = (count - 1) * 6;

    if (count < 2) {
      this.setLocalBounds(this._baseX, this._baseY, 0, 0);
      this.invalidateCache();

      return;
    }

    const fullLength = path[5] - path[(count - 1) * sampleStride + 5]!;

    for (let section = 0; section < count; section++) {
      const offset = section * sampleStride;
      const age = Math.max(0, Math.min(1, (this._clock - path[offset + 4]!) / this.duration));
      const width = Math.max(0, this._widthCurve?.evaluate(age) ?? 1);
      const midX = (path[offset]! + path[offset + 2]!) / 2;
      const midY = (path[offset + 1]! + path[offset + 3]!) / 2;
      const halfX = ((path[offset + 2]! - path[offset]!) * width) / 2;
      const halfY = ((path[offset + 3]! - path[offset + 1]!) * width) / 2;
      const tint = multiplyTrailColor(this._colorGradient?.evaluateRgba(age) ?? 0xffffffff, 0xffffffff, 1 - age);
      const u =
        this.uvOffset +
        (this._textureLength === undefined ? (path[5] - path[offset + 5]!) / fullLength : path[offset + 5]! / this._textureLength);

      // Each cross-section appears in the preceding and following quad. Writing
      // directly into those triangles avoids indices and per-frame allocations.
      if (section > 0) {
        const start = (section - 1) * 6;

        this._writeVertex(start + 2, midX - halfX, midY - halfY, u, 0, tint);
        this._writeVertex(start + 4, midX + halfX, midY + halfY, u, 1, tint);
        this._writeVertex(start + 5, midX - halfX, midY - halfY, u, 0, tint);
      }

      if (section < count - 1) {
        const start = section * 6;

        this._writeVertex(start, midX - halfX, midY - halfY, u, 0, tint);
        this._writeVertex(start + 1, midX + halfX, midY + halfY, u, 1, tint);
        this._writeVertex(start + 3, midX + halfX, midY + halfY, u, 1, tint);
      }
    }

    this.recomputeLocalBounds();
    this.invalidateCache();
  }

  private _writeVertex(index: number, x: number, y: number, u: number, v: number, color: number): void {
    this._vertices[index * 2] = x;
    this._vertices[index * 2 + 1] = y;
    this._uvs![index * 2] = u;
    this._uvs![index * 2 + 1] = v;
    this._colors![index] = color;
  }

  public override recomputeLocalBounds(): this {
    const count = this.vertexCount;

    if (!(count > 0)) {
      this.setLocalBounds(0, 0, 0, 0);

      return this;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let index = 0; index < count * 2; index += 2) {
      const x = this._vertices[index]!;
      const y = this._vertices[index + 1]!;

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }

    this.setLocalBounds(minX, minY, maxX - minX, maxY - minY);

    return this;
  }
  /* eslint-enable @typescript-eslint/no-non-null-assertion */
}
