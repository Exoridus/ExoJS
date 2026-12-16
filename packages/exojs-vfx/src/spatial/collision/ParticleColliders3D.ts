/* eslint-disable @typescript-eslint/no-non-null-assertion -- Fixed-capacity typed-array indices and copied path indices are bounded by validated counts. */
import type { Vector3Like } from '@codexo/exojs/spatial';

/** A bounded visual response, independent of gameplay physics. */
export interface ParticleCollisionOptions3D {
  readonly response?: 'bounce' | 'kill' | 'trigger';
  /** Retained inward normal speed after a bounce, in [0, 1]. Default 0.5. */
  readonly restitution?: number;
  /** Fraction of tangential velocity removed on inward contact, in [0, 1]. Default 0. */
  readonly friction?: number;
}

/** Caller-owned mutable particle coordinates. */
export interface ParticleCollisionVector3 {
  x: number;
  y: number;
  z: number;
}

/** Optional caller-owned contact output. The last contact wins; flags aggregate all contacts. */
export interface ParticleCollisionContact3D {
  collider: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  contacts: number;
}

/** CPU/GPU wire stride: parameters, primitive A, primitive B, each one vec4. */
export const PARTICLE_COLLIDER3D_FLOATS = 12;
/** Bit flags returned by the CPU and GPU contact functions. */
export enum ParticleCollisionFlag3D {
  Contact = 1,
  Kill = 2,
  Trigger = 4,
}

interface Contact {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * A small bounded list of visual obstacles in particle simulation space.
 *
 * Plane, sphere and expanded-box contacts sweep the observed straight segment, stopping at its first
 * contact. Box expansion is conservative at corners. Capsule contacts resolve endpoint penetration;
 * fast particles can tunnel through a capsule. A bounce reflects the inward velocity for the next
 * step, discarding the remainder of this step. This is a visual approximation, not rigid-body physics.
 *
 * GPU consumers upload `data` when `version` changes and execute the same bounded order, without
 * particle readback. The packed array is borrowed read-only. Slot numbers remain stable until clear.
 */
export class ParticleColliders3D {
  public readonly capacity: number;
  private readonly _data: Float32Array;
  private _count = 0;
  private _version = 1;
  private readonly _contact: Contact = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };

  public constructor(capacity = 16) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 64) {
      throw new RangeError('ParticleColliders3D capacity must be an integer in [1, 64].');
    }

    this.capacity = capacity;
    this._data = new Float32Array(capacity * PARTICLE_COLLIDER3D_FLOATS);
  }

  public get count(): number {
    return this._count;
  }

  public get version(): number {
    return this._version;
  }

  /** Fixed-capacity storage. Only the first count * PARTICLE_COLLIDER3D_FLOATS values are active. */
  public get data(): Float32Array {
    return this._data;
  }

  /** Copy the published configuration; later edits to either list remain independent. */
  public clone(): ParticleColliders3D {
    const copy = new ParticleColliders3D(this.capacity);
    copy._data.set(this._data);
    copy._count = this._count;
    copy._version = this._version;

    return copy;
  }

  /** Allowed half-space is dot(position, normal) >= offset + particle radius. */
  public addPlane(normal: Vector3Like, offset = 0, options: ParticleCollisionOptions3D = {}): number {
    return this._plane(this._count, normal, offset, options);
  }

  public setPlane(index: number, normal: Vector3Like, offset = 0, options: ParticleCollisionOptions3D = {}): this {
    this._existing(index);
    this._plane(index, normal, offset, options);

    return this;
  }

  public addSphere(center: Vector3Like, radius: number, options: ParticleCollisionOptions3D = {}): number {
    return this._sphere(this._count, center, radius, options);
  }

  public setSphere(index: number, center: Vector3Like, radius: number, options: ParticleCollisionOptions3D = {}): this {
    this._existing(index);
    this._sphere(index, center, radius, options);

    return this;
  }

  public addBox(min: Vector3Like, max: Vector3Like, options: ParticleCollisionOptions3D = {}): number {
    return this._box(this._count, min, max, options);
  }

  public setBox(index: number, min: Vector3Like, max: Vector3Like, options: ParticleCollisionOptions3D = {}): this {
    this._existing(index);
    this._box(index, min, max, options);

    return this;
  }

  public addCapsule(a: Vector3Like, b: Vector3Like, radius: number, options: ParticleCollisionOptions3D = {}): number {
    return this._capsule(this._count, a, b, radius, options);
  }

  public setCapsule(index: number, a: Vector3Like, b: Vector3Like, radius: number, options: ParticleCollisionOptions3D = {}): this {
    this._existing(index);
    this._capsule(index, a, b, radius, options);

    return this;
  }

  public clear(): void {
    this._count = 0;
    this._data.fill(0);
    this._version++;
  }

  /** Resolve one integrated segment; no allocations and no event callbacks. */
  public resolve(
    previous: Vector3Like,
    position: ParticleCollisionVector3,
    velocity: ParticleCollisionVector3,
    radius = 0,
    out?: ParticleCollisionContact3D,
  ): number {
    if (!Number.isFinite(radius) || radius < 0) {
      throw new RangeError('Particle collision radius must be finite and nonnegative.');
    }

    if (out !== undefined) {
      out.collider = -1;
      out.contacts = 0;
      out.normalX = out.normalY = out.normalZ = 0;
    }

    let flags = 0;
    const data = this._data;
    const contact = this._contact;

    for (let index = 0; index < this._count; index++) {
      const offset = index * PARTICLE_COLLIDER3D_FLOATS;
      const kind = data[offset]!;
      let hit: boolean;

      if (kind === 0) {
        hit = collidePlane(data, offset, previous, position, radius, contact);
      } else if (kind === 1) {
        hit = collideSphere(data, offset, previous, position, radius, contact);
      } else if (kind === 2) {
        hit = collideBox(data, offset, previous, position, radius, contact);
      } else {
        hit = collideCapsule(data, offset, position, radius, contact);
      }

      if (!hit) {
        continue;
      }

      flags |= ParticleCollisionFlag3D.Contact;

      if (out !== undefined) {
        out.collider = index;
        out.contacts++;
        out.normalX = contact.nx;
        out.normalY = contact.ny;
        out.normalZ = contact.nz;
      }

      const response = data[offset + 1]!;

      if (response === 2) {
        flags |= ParticleCollisionFlag3D.Trigger;

        continue;
      }

      position.x = contact.x;
      position.y = contact.y;
      position.z = contact.z;

      if (response === 1) {
        flags |= ParticleCollisionFlag3D.Kill;

        break;
      }

      const inward = velocity.x * contact.nx + velocity.y * contact.ny + velocity.z * contact.nz;

      if (inward < 0) {
        const restitution = data[offset + 2]!;
        const tangent = data[offset + 3]!;
        velocity.x = (velocity.x - contact.nx * inward) * tangent - contact.nx * inward * restitution;
        velocity.y = (velocity.y - contact.ny * inward) * tangent - contact.ny * inward * restitution;
        velocity.z = (velocity.z - contact.nz * inward) * tangent - contact.nz * inward * restitution;
      }
    }

    return flags;
  }

  private _existing(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this._count) {
      throw new RangeError('Particle collider slot is not active.');
    }
  }

  private _plane(index: number, normal: Vector3Like, offset: number, options: ParticleCollisionOptions3D): number {
    const length = Math.hypot(normal.x, normal.y, normal.z);

    if (!(length > 0) || !Number.isFinite(length)) {
      throw new RangeError('Particle plane normal must be finite and nonzero.');
    }

    return this._write(index, 0, normal.x / length, normal.y / length, normal.z / length, offset / length, 0, 0, 0, options);
  }

  private _sphere(index: number, center: Vector3Like, radius: number, options: ParticleCollisionOptions3D): number {
    validateRadius(radius);

    return this._write(index, 1, center.x, center.y, center.z, radius, 0, 0, 0, options);
  }

  private _box(index: number, min: Vector3Like, max: Vector3Like, options: ParticleCollisionOptions3D): number {
    if (!(Math.fround(max.x) > Math.fround(min.x) && Math.fround(max.y) > Math.fround(min.y) && Math.fround(max.z) > Math.fround(min.z))) {
      throw new RangeError('Particle collision box extents must have positive volume in float32 storage.');
    }

    return this._write(index, 2, min.x, min.y, min.z, 0, max.x, max.y, max.z, options);
  }

  private _capsule(index: number, a: Vector3Like, b: Vector3Like, radius: number, options: ParticleCollisionOptions3D): number {
    validateRadius(radius);

    return this._write(index, 3, a.x, a.y, a.z, radius, b.x, b.y, b.z, options);
  }

  private _write(
    index: number,
    kind: number,
    ax: number,
    ay: number,
    az: number,
    aw: number,
    bx: number,
    by: number,
    bz: number,
    options: ParticleCollisionOptions3D,
  ): number {
    const restitution = options.restitution ?? 0.5;
    const friction = options.friction ?? 0;
    const response = options.response ?? 'bounce';

    if (index >= this.capacity) {
      throw new RangeError('Particle collider capacity exceeded.');
    }

    if (
      ![ax, ay, az, aw, bx, by, bz].every(value => Number.isFinite(value) && Math.abs(value) <= 1e12) ||
      !Number.isFinite(restitution) ||
      restitution < 0 ||
      restitution > 1 ||
      !Number.isFinite(friction) ||
      friction < 0 ||
      friction > 1 ||
      !['bounce', 'kill', 'trigger'].includes(response)
    ) {
      throw new RangeError('Invalid spatial particle collider parameters.');
    }

    const data = this._data;
    const offset = index * PARTICLE_COLLIDER3D_FLOATS;
    data[offset] = kind;
    data[offset + 1] = 0;

    if (response === 'kill') {
      data[offset + 1] = 1;
    } else if (response === 'trigger') {
      data[offset + 1] = 2;
    }

    data[offset + 2] = restitution;
    data[offset + 3] = 1 - friction;
    data[offset + 4] = ax;
    data[offset + 5] = ay;
    data[offset + 6] = az;
    data[offset + 7] = aw;
    data[offset + 8] = bx;
    data[offset + 9] = by;
    data[offset + 10] = bz;
    data[offset + 11] = 0;
    this._count = Math.max(this._count, index + 1);
    this._version++;

    return index;
  }
}

const validateRadius = (radius: number): void => {
  if (!(Math.fround(radius) > 0) || !Number.isFinite(Math.fround(radius))) {
    throw new RangeError('Particle obstacle radius must be finite and positive in float32 storage.');
  }
};

const collidePlane = (
  data: Float32Array,
  offset: number,
  previous: Vector3Like,
  position: Vector3Like,
  radius: number,
  out: Contact,
): boolean => {
  const nx = data[offset + 4]!;
  const ny = data[offset + 5]!;
  const nz = data[offset + 6]!;
  const boundary = data[offset + 7]! + radius;
  const start = previous.x * nx + previous.y * ny + previous.z * nz - boundary;
  const end = position.x * nx + position.y * ny + position.z * nz - boundary;

  if (end >= 0) {
    return false;
  }

  const t = start > 0 ? start / (start - end) : 1;
  out.x = start > 0 ? previous.x + (position.x - previous.x) * t : position.x - nx * end;
  out.y = start > 0 ? previous.y + (position.y - previous.y) * t : position.y - ny * end;
  out.z = start > 0 ? previous.z + (position.z - previous.z) * t : position.z - nz * end;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;

  return true;
};

const collideSphere = (
  data: Float32Array,
  offset: number,
  previous: Vector3Like,
  position: Vector3Like,
  radius: number,
  out: Contact,
): boolean => {
  const cx = data[offset + 4]!;
  const cy = data[offset + 5]!;
  const cz = data[offset + 6]!;
  const expanded = data[offset + 7]! + radius;
  const sx = previous.x - cx;
  const sy = previous.y - cy;
  const sz = previous.z - cz;
  const dx = position.x - previous.x;
  const dy = position.y - previous.y;
  const dz = position.z - previous.z;
  const start = sx * sx + sy * sy + sz * sz - expanded * expanded;
  const speed = dx * dx + dy * dy + dz * dz;
  const dot = sx * dx + sy * dy + sz * dz;
  const discriminant = dot * dot - speed * start;

  if (start >= 0 && speed > 1e-20 && dot < 0 && discriminant >= 0) {
    const t = start / (-dot + Math.sqrt(discriminant));

    if (t >= 0 && t <= 1) {
      const x = sx + dx * t;
      const y = sy + dy * t;
      const z = sz + dz * t;
      const length = Math.hypot(x, y, z);
      out.nx = length > 1e-10 ? x / length : 0;
      out.ny = length > 1e-10 ? y / length : 1;
      out.nz = length > 1e-10 ? z / length : 0;
      out.x = cx + out.nx * expanded;
      out.y = cy + out.ny * expanded;
      out.z = cz + out.nz * expanded;

      return true;
    }
  }

  const x = position.x - cx;
  const y = position.y - cy;
  const z = position.z - cz;
  const length = Math.hypot(x, y, z);

  if (length >= expanded) {
    return false;
  }

  out.nx = length > 1e-10 ? x / length : 0;
  out.ny = length > 1e-10 ? y / length : 1;
  out.nz = length > 1e-10 ? z / length : 0;
  out.x = cx + out.nx * expanded;
  out.y = cy + out.ny * expanded;
  out.z = cz + out.nz * expanded;

  return true;
};

const pointAxis = (point: Vector3Like, axis: number): number => {
  if (axis === 0) {
    return point.x;
  }

  return axis === 1 ? point.y : point.z;
};

const insideBox = (data: Float32Array, offset: number, position: Vector3Like, radius: number): boolean => {
  for (let axis = 0; axis < 3; axis++) {
    const value = pointAxis(position, axis);

    if (value <= data[offset + 4 + axis]! - radius || value >= data[offset + 8 + axis]! + radius) {
      return false;
    }
  }

  return true;
};

const resolveBoxPenetration = (data: Float32Array, offset: number, position: Vector3Like, radius: number, out: Contact): boolean => {
  if (!insideBox(data, offset, position, radius)) {
    return false;
  }

  let nearest = Infinity;
  let nearestAxis = 0;
  let nearestSign = 1;

  for (let axis = 0; axis < 3; axis++) {
    const end = pointAxis(position, axis);
    const lower = end - data[offset + 4 + axis]! + radius;
    const upper = data[offset + 8 + axis]! + radius - end;

    if (lower < nearest) {
      nearest = lower;
      nearestAxis = axis;
      nearestSign = -1;
    }

    if (upper < nearest) {
      nearest = upper;
      nearestAxis = axis;
      nearestSign = 1;
    }
  }

  out.nx = nearestAxis === 0 ? nearestSign : 0;
  out.ny = nearestAxis === 1 ? nearestSign : 0;
  out.nz = nearestAxis === 2 ? nearestSign : 0;
  out.x = position.x + out.nx * nearest;
  out.y = position.y + out.ny * nearest;
  out.z = position.z + out.nz * nearest;

  return true;
};

const collideBox = (
  data: Float32Array,
  offset: number,
  previous: Vector3Like,
  position: Vector3Like,
  radius: number,
  out: Contact,
): boolean => {
  let entry = -Infinity;
  let exit = Infinity;
  let normalAxis = 0;
  let normalSign = 1;

  for (let axis = 0; axis < 3; axis++) {
    const min = data[offset + 4 + axis]! - radius;
    const max = data[offset + 8 + axis]! + radius;
    const start = pointAxis(previous, axis);
    const direction = pointAxis(position, axis) - start;

    if (Math.abs(direction) <= 1e-10) {
      if (start < min || start > max) {
        return false;
      }
    } else {
      const a = (min - start) / direction;
      const b = (max - start) / direction;
      const enter = Math.min(a, b);

      if (enter > entry) {
        entry = enter;
        normalAxis = axis;
        normalSign = direction > 0 ? -1 : 1;
      }

      exit = Math.min(exit, Math.max(a, b));
    }
  }

  if (!insideBox(data, offset, previous, radius) && entry >= 0 && entry <= 1 && exit >= entry) {
    out.x = previous.x + (position.x - previous.x) * entry;
    out.y = previous.y + (position.y - previous.y) * entry;
    out.z = previous.z + (position.z - previous.z) * entry;
    out.nx = normalAxis === 0 ? normalSign : 0;
    out.ny = normalAxis === 1 ? normalSign : 0;
    out.nz = normalAxis === 2 ? normalSign : 0;

    return true;
  }

  return resolveBoxPenetration(data, offset, position, radius, out);
};

const collideCapsule = (data: Float32Array, offset: number, position: Vector3Like, radius: number, out: Contact): boolean => {
  const ax = data[offset + 4]!;
  const ay = data[offset + 5]!;
  const az = data[offset + 6]!;
  const dx = data[offset + 8]! - ax;
  const dy = data[offset + 9]! - ay;
  const dz = data[offset + 10]! - az;
  const squared = dx * dx + dy * dy + dz * dz;
  const t =
    squared > 1e-20 ? Math.min(1, Math.max(0, ((position.x - ax) * dx + (position.y - ay) * dy + (position.z - az) * dz) / squared)) : 0;
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  const cz = az + dz * t;
  const x = position.x - cx;
  const y = position.y - cy;
  const z = position.z - cz;
  const length = Math.hypot(x, y, z);
  const expanded = data[offset + 7]! + radius;

  if (length >= expanded) {
    return false;
  }

  if (length > 1e-10) {
    out.nx = x / length;
    out.ny = y / length;
    out.nz = z / length;
  } else {
    // Choose a deterministic perpendicular when the point lies exactly on the axis.
    const normalLength = Math.hypot(dx, dy);
    out.nx = normalLength > 1e-10 ? -dy / normalLength : 1;
    out.ny = normalLength > 1e-10 ? dx / normalLength : 0;
    out.nz = 0;
  }

  out.x = cx + out.nx * expanded;
  out.y = cy + out.ny * expanded;
  out.z = cz + out.nz * expanded;

  return true;
};
