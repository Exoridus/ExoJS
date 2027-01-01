/* eslint-disable @typescript-eslint/no-non-null-assertion -- Fixed-capacity typed-array indices and copied path indices are bounded by validated counts. */
import { Color } from '#core/Color';
import { Matrix4 } from '#math/Matrix4';
import { Vector3, type Vector3Like } from '#math/Vector3';
import { Node3D } from '#rendering/3d/Node3D';

import { Ribbon3D, type RibbonOptions3D } from './Ribbon3D';

/** Shapes a beam with segments and branches. The seed lets the same displacement pattern be reproduced. */
export interface EnergyBeamOptions3D extends Omit<RibbonOptions3D, 'capacity'> {
  /** Segments per arc, from 2 through 256. Default 48. */
  readonly segments?: number;
  /** Bounded secondary arcs, from 0 through 16. Default 2. */
  readonly branches?: number;
  /** Maximum displacement from the unperturbed arc in local units. Default 0.3. */
  readonly amplitude?: number;
  /** Analytic noise keyframes per second; interpolated continuously. Default 12. */
  readonly frequency?: number;
  readonly seed?: number;
}

/**
 * A deterministic spatial beam with continuous noise, bounded branches and native ribbon rendering.
 *
 * evaluate(time) supports arbitrary scrubbing and reversal without history. Endpoints remain exact.
 * Local copied points or borrowed Node3D origins share one contract; bone/socket nodes can use the
 * same attachment interface. It does not evaluate skeletal deformation. Full hierarchy transforms,
 * nonuniform scale and mirrors are resolved before path construction. Singular transforms hide the
 * connection until valid again. Destroying an attachment immediately clears and disconnects the beam.
 */
export class EnergyBeam3D extends Ribbon3D {
  public readonly segments: number;
  public readonly branches: number;
  public readonly seed: number;
  public amplitude: number;
  public frequency: number;
  private readonly _points: Array<{ x: number; y: number; z: number }>;
  private readonly _pathBreaks: number[];
  private readonly _local = new Matrix4();
  private readonly _startPoint = new Vector3();
  private readonly _endPoint = new Vector3(1, 0, 0);
  private _start: Node3D | null = null;
  private _end: Node3D | null = null;
  private _releaseStart: (() => void) | null = null;
  private _releaseEnd: (() => void) | null = null;
  private _attachmentsGone = false;
  private readonly _disconnectDestroyed = (): void => {
    this._releaseAttachments();
    this._attachmentsGone = true;
    this.clear();
  };

  public constructor(options: EnergyBeamOptions3D = {}) {
    const segments = options.segments ?? 48;
    const branches = options.branches ?? 2;
    const seed = options.seed ?? 1;
    const amplitude = options.amplitude ?? 0.3;
    const frequency = options.frequency ?? 12;

    validateBeam(segments, branches, seed, amplitude, frequency);

    super({
      ...options,
      capacity: (segments + 1) * (branches + 1),
      color: options.color ?? new Color(90, 170, 255),
      thickness: options.thickness ?? 0.04,
    });
    this.segments = segments;
    this.branches = branches;
    this.seed = seed;
    this.amplitude = amplitude;
    this.frequency = frequency;
    this._points = Array.from({ length: this.capacity }, () => ({ x: 0, y: 0, z: 0 }));
    this._pathBreaks = Array.from({ length: branches }, (_, index) => (index + 1) * (segments + 1));

    if (options.material === undefined) {
      this.material.emissive = 2;
    }

    this.evaluate(0);
  }

  /** Copy local endpoints and release any previously borrowed attachment nodes. */
  public connect(start: Vector3Like, end: Vector3Like): this {
    if (![start.x, start.y, start.z, end.x, end.y, end.z].every(value => Number.isFinite(value) && Math.abs(value) <= 1e12)) {
      throw new RangeError('EnergyBeam3D endpoints must be finite and within +/-1e12.');
    }

    this._releaseAttachments();
    this._attachmentsGone = false;
    this._startPoint.copy(start);
    this._endPoint.copy(end);

    return this;
  }

  /** Borrow spatial node origins; their complete transforms are evaluated on every evaluate call. */
  public connectAttachments(start: Node3D, end: Node3D): this {
    if (!(start instanceof Node3D) || !(end instanceof Node3D) || start.destroyed || end.destroyed || this.destroyed) {
      throw new TypeError('EnergyBeam3D requires live spatial attachments.');
    }

    this._releaseAttachments();
    this._attachmentsGone = false;
    this._start = start;
    this._end = end;
    this._releaseStart = start.onDestroy.subscribe(this._disconnectDestroyed);
    this._releaseEnd = end.onDestroy.subscribe(this._disconnectDestroyed);

    return this;
  }

  /** Pure evaluation for a finite timestamp. No hidden clock, simulation loop or GPU readback. */
  public evaluate(time: number): this {
    if (this.destroyed) {
      return this;
    }

    if (
      !Number.isFinite(time) ||
      Math.abs(time) > 1e9 ||
      !Number.isFinite(this.amplitude) ||
      this.amplitude < 0 ||
      this.amplitude > 1e6 ||
      !Number.isFinite(this.frequency) ||
      this.frequency < 0 ||
      this.frequency > 1000
    ) {
      throw new RangeError('EnergyBeam3D time, amplitude and frequency must be finite and bounded.');
    }

    if (!this._resolveAttachments()) {
      this.clear();

      return this;
    }

    const a = this._startPoint;
    const b = this._endPoint;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dy, dz);

    if (length <= 1e-12) {
      this.clear();

      return this;
    }

    const tx = dx / length;
    const ty = dy / length;
    const tz = dz / length;
    let nx = Math.abs(ty) < 0.9 ? tz : 0;
    let ny = Math.abs(ty) < 0.9 ? 0 : -tz;
    let nz = Math.abs(ty) < 0.9 ? -tx : ty;
    const normalLength = Math.hypot(nx, ny, nz);
    nx /= normalLength;
    ny /= normalLength;
    nz /= normalLength;
    const bx = ty * nz - tz * ny;
    const by = tz * nx - tx * nz;
    const bz = tx * ny - ty * nx;
    const tick = time * this.frequency;
    this._writeArc(0, a.x, a.y, a.z, b.x, b.y, b.z, nx, ny, nz, bx, by, bz, this.amplitude, tick);

    for (let branch = 1; branch <= this.branches; branch++) {
      const point = Math.max(1, Math.min(this.segments - 1, Math.floor((0.2 + hash(this.seed, branch, 1) * 0.55) * this.segments)));
      const source = this._points[point]!;
      const fraction = 0.12 + hash(this.seed, branch, 2) * 0.25;
      const side = (hash(this.seed, branch, 3) * 2 - 1) * this.amplitude * 3;
      const elevation = (hash(this.seed, branch, 4) * 2 - 1) * this.amplitude * 3;
      this._writeArc(
        branch,
        source.x,
        source.y,
        source.z,
        source.x + dx * fraction + nx * side + bx * elevation,
        source.y + dy * fraction + ny * side + by * elevation,
        source.z + dz * fraction + nz * side + bz * elevation,
        nx,
        ny,
        nz,
        bx,
        by,
        bz,
        this.amplitude * 0.6,
        tick,
      );
    }

    this.setPath(this._points, this._pathBreaks);

    return this;
  }

  public override destroy(): void {
    this._releaseAttachments();
    super.destroy();
  }

  private _releaseAttachments(): void {
    this._releaseStart?.();
    this._releaseEnd?.();
    this._releaseStart = this._releaseEnd = null;
    this._start = this._end = null;
  }

  private _resolveAttachments(): boolean {
    if (this._attachmentsGone) {
      return false;
    }

    if (this._start === null || this._end === null) {
      return true;
    }

    if (this._start.destroyed || this._end.destroyed) {
      this._disconnectDestroyed();

      return false;
    }

    const start = this._start.getWorldMatrix().elements;
    const end = this._end.getWorldMatrix().elements;

    try {
      this._local.copy(this.getWorldMatrix()).invert();
    } catch (error) {
      if (error instanceof RangeError) {
        return false;
      }

      throw error;
    }

    this._startPoint.set(start[12]!, start[13]!, start[14]!);
    this._endPoint.set(end[12]!, end[13]!, end[14]!);
    this._local.transformPoint(this._startPoint, this._startPoint);
    this._local.transformPoint(this._endPoint, this._endPoint);

    return true;
  }

  private _writeArc(
    branch: number,
    ax: number,
    ay: number,
    az: number,
    ex: number,
    ey: number,
    ez: number,
    nx: number,
    ny: number,
    nz: number,
    bx: number,
    by: number,
    bz: number,
    amplitude: number,
    tick: number,
  ): void {
    const frame = Math.floor(tick);
    const fraction = tick - frame;
    const blend = fraction * fraction * (3 - 2 * fraction);
    const identity = this.seed ^ Math.imul(branch, 0x9e3779b9);

    for (let index = 0; index <= this.segments; index++) {
      const t = index / this.segments;
      const endpoint = index === 0 || index === this.segments;
      const envelope = endpoint ? 0 : Math.sin(Math.PI * t) * amplitude;
      const noiseX = ((hash(identity, frame, index * 2) * (1 - blend) + hash(identity, frame + 1, index * 2) * blend) * 2 - 1) * envelope;
      const noiseY =
        ((hash(identity, frame, index * 2 + 1) * (1 - blend) + hash(identity, frame + 1, index * 2 + 1) * blend) * 2 - 1) * envelope;
      const target = this._points[branch * (this.segments + 1) + index]!;
      target.x = ax + (ex - ax) * t + nx * noiseX + bx * noiseY;
      target.y = ay + (ey - ay) * t + ny * noiseX + by * noiseY;
      target.z = az + (ez - az) * t + nz * noiseX + bz * noiseY;
    }
  }
}

const hash = (seed: number, tick: number, index: number): number => {
  let value = (seed ^ Math.imul(tick, 0x9e3779b9) ^ Math.imul(index + 1, 0x85ebca6b)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
};

const validateBeam = (segments: number, branches: number, seed: number, amplitude: number, frequency: number): void => {
  if (!Number.isInteger(segments) || segments < 2 || segments > 256 || !Number.isInteger(branches) || branches < 0 || branches > 16) {
    throw new RangeError('EnergyBeam3D requires 2..256 segments and 0..16 branches.');
  }

  if (
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    !Number.isFinite(amplitude) ||
    amplitude < 0 ||
    amplitude > 1e6 ||
    !Number.isFinite(frequency) ||
    frequency < 0 ||
    frequency > 1000
  ) {
    throw new RangeError('EnergyBeam3D requires a uint32 seed and finite bounded amplitude/frequency.');
  }
};
