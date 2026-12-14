import type { Box3 } from './Box3';
import type { Matrix4 } from './Matrix4';
import type { Plane3 } from './Plane3';
import type { Sphere3 } from './Sphere3';
import { Vector3, type Vector3Like } from './Vector3';

const originScratch = new Vector3();
const directionScratch = new Vector3();
const normalScratch = new Vector3();
const axes = ['x', 'y', 'z'] as const;
const triangleScratch = new Float64Array(9);

const writeFinitePoint = (x: number, y: number, z: number, out: Vector3): Vector3 => {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError('Ray intersection exceeds the finite numerical range.');
  }

  return out.set(x, y, z);
};

// Scaling the factors before subtraction also handles finite endpoints whose difference overflows.
const differenceProduct = (a: number, b: number, multiplier: number): number => {
  const difference = a - b;

  return Number.isFinite(difference) ? difference * multiplier : a * multiplier - b * multiplier;
};

const pointOnRayPlane = (origin: Vector3Like, direction: Vector3Like, normal: Vector3Like, constant: number, out: Vector3): Vector3 => {
  const normalScale = Math.max(Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z));
  const directionScale = Math.max(Math.abs(direction.x), Math.abs(direction.y), Math.abs(direction.z));
  const nx = normal.x / normalScale;
  const ny = normal.y / normalScale;
  const nz = normal.z / normalScale;
  const dx = direction.x / directionScale;
  const dy = direction.y / directionScale;
  const dz = direction.z / directionScale;
  const offset = constant / normalScale;
  const denominator = nx * dx + ny * dy + nz * dz;
  const cx = origin.y * dz - origin.z * dy;
  const cy = origin.z * dx - origin.x * dz;
  const cz = origin.x * dy - origin.y * dx;
  let x = (ny * cz - nz * cy - dx * offset) / denominator;
  let y = (nz * cx - nx * cz - dy * offset) / denominator;
  let z = (nx * cy - ny * cx - dz * offset) / denominator;

  // n × (origin × direction) - direction * constant preserves the surface
  // offset when origin + direction * roundedDistance would cancel it away.
  // Only rescale if a cross-product intermediate overflows, retaining tiny
  // transverse coordinates in the ordinary finite-intermediate path.
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    const scale = Math.max(Math.abs(origin.x), Math.abs(origin.y), Math.abs(origin.z), Math.abs(offset));
    const ox = origin.x / scale;
    const oy = origin.y / scale;
    const oz = origin.z / scale;
    const scaledOffset = offset / scale;
    const scaledX = oy * dz - oz * dy;
    const scaledY = oz * dx - ox * dz;
    const scaledZ = ox * dy - oy * dx;
    x = ((ny * scaledZ - nz * scaledY - dx * scaledOffset) / denominator) * scale;
    y = ((nz * scaledX - nx * scaledZ - dy * scaledOffset) / denominator) * scale;
    z = ((nx * scaledY - ny * scaledX - dz * scaledOffset) / denominator) * scale;
  }

  return writeFinitePoint(x, y, z, out);
};

const shearVertex = (
  vertex: Vector3Like,
  origin: Vector3Like,
  scale: number,
  xAxis: keyof Vector3Like,
  yAxis: keyof Vector3Like,
  zAxis: keyof Vector3Like,
  shearX: number,
  shearY: number,
  offset: number,
): boolean => {
  const x = scale === 1 ? vertex[xAxis] - origin[xAxis] : vertex[xAxis] / scale - origin[xAxis] / scale;
  const y = scale === 1 ? vertex[yAxis] - origin[yAxis] : vertex[yAxis] / scale - origin[yAxis] / scale;
  const z = scale === 1 ? vertex[zAxis] - origin[zAxis] : vertex[zAxis] / scale - origin[zAxis] / scale;
  triangleScratch[offset] = x - shearX * z;
  triangleScratch[offset + 1] = y - shearY * z;
  triangleScratch[offset + 2] = z;

  return Number.isFinite(triangleScratch[offset]) && Number.isFinite(triangleScratch[offset + 1]) && Number.isFinite(z);
};

const weightedCoordinate = (wa: number, wb: number, wc: number, a: number, b: number, c: number): number => {
  const value = wa * a + wb * b + wc * c;

  if (Number.isFinite(value)) {
    return value;
  }

  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
  const x = a / scale;
  const y = b / scale;
  const z = c / scale;

  return Math.min(Math.max(x, y, z), Math.max(Math.min(x, y, z), wa * x + wb * y + wc * z)) * scale;
};

const projectTriangle = (a: Vector3Like, b: Vector3Like, c: Vector3Like, origin: Vector3Like, d: Vector3Like): number => {
  if (!Number.isFinite(d.x) || !Number.isFinite(d.y) || !Number.isFinite(d.z)) {
    throw new RangeError('Ray direction must be finite.');
  }

  const ax = Math.abs(d.x);
  const ay = Math.abs(d.y);
  const az = Math.abs(d.z);
  let major: 0 | 1 | 2 = 2;

  if (ax >= ay && ax >= az) {
    major = 0;
  } else if (ay >= az) {
    major = 1;
  }

  const zAxis = axes[major];
  const direction = d[zAxis];

  if (direction === 0) {
    return 0;
  }

  let first = (major + 1) % 3;
  let second = (major + 2) % 3;

  if (direction < 0) {
    const swapped = first;
    first = second;
    second = swapped;
  }

  const xAxis = axes[first]!;
  const yAxis = axes[second]!;
  const shearX = d[xAxis] / direction;
  const shearY = d[yAxis] / direction;
  // Project along the ray onto its dominant plane, then normalize projected
  // coordinates before edge products. No geometry-area epsilon discards tiny
  // but valid triangles, and barycentric reconstruction avoids distant-origin
  // cancellation in origin + direction * distance.
  const aFinite = shearVertex(a, origin, 1, xAxis, yAxis, zAxis, shearX, shearY, 0);
  const bFinite = shearVertex(b, origin, 1, xAxis, yAxis, zAxis, shearX, shearY, 3);
  const cFinite = shearVertex(c, origin, 1, xAxis, yAxis, zAxis, shearX, shearY, 6);

  if (!aFinite || !bFinite || !cFinite) {
    const scale = Math.max(
      Math.abs(a.x),
      Math.abs(a.y),
      Math.abs(a.z),
      Math.abs(b.x),
      Math.abs(b.y),
      Math.abs(b.z),
      Math.abs(c.x),
      Math.abs(c.y),
      Math.abs(c.z),
      Math.abs(origin.x),
      Math.abs(origin.y),
      Math.abs(origin.z),
    );

    if (!Number.isFinite(scale)) {
      throw new RangeError('Triangle intersection requires finite coordinates.');
    }

    shearVertex(a, origin, scale, xAxis, yAxis, zAxis, shearX, shearY, 0);
    shearVertex(b, origin, scale, xAxis, yAxis, zAxis, shearX, shearY, 3);
    shearVertex(c, origin, scale, xAxis, yAxis, zAxis, shearX, shearY, 6);
  }

  return direction;
};

/** Forward spatial ray. Set normalizes the direction; at(t) uses distance for a unit direction. */
export class Ray3 {
  public readonly origin = new Vector3();
  public readonly direction = new Vector3(0, 0, -1);

  public constructor(origin?: Vector3Like, direction?: Vector3Like) {
    this.set(origin ?? this.origin, direction ?? this.direction);
  }

  public set(origin: Vector3Like, direction: Vector3Like): this {
    if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) {
      throw new RangeError('A ray origin must be finite.');
    }

    directionScratch.copy(direction).normalize();

    if (directionScratch.lengthSquared === 0) {
      throw new RangeError('A ray requires a nonzero direction.');
    }

    this.origin.copy(origin);
    this.direction.copy(directionScratch);

    return this;
  }

  public copy(value: Ray3): this {
    this.origin.copy(value.origin);
    this.direction.copy(value.direction);

    return this;
  }

  public at(distance: number, out: Vector3): Vector3 {
    if (!Number.isFinite(distance)) {
      throw new RangeError('Ray distance must be finite.');
    }

    return writeFinitePoint(
      this.origin.x + distance * this.direction.x,
      this.origin.y + distance * this.direction.y,
      this.origin.z + distance * this.direction.z,
      out,
    );
  }

  public applyMatrix4(matrix: Matrix4): this {
    matrix.transformPoint(this.origin, originScratch);
    matrix.transformDirection(this.direction, directionScratch).normalize();

    if (directionScratch.lengthSquared === 0) {
      throw new RangeError('The transform collapses the ray direction.');
    }

    this.origin.copy(originScratch);
    this.direction.copy(directionScratch);

    return this;
  }

  /** Nearest forward parameter, zero for an origin inside the box, or null when disjoint. */
  public distanceToBox(box: Box3): number | null {
    if (box.empty) {
      return null;
    }

    let near = 0;
    let far = Infinity;

    for (const axis of axes) {
      const direction = this.direction[axis];
      const origin = this.origin[axis];
      const min = box.min[axis];
      const max = box.max[axis];

      if (direction === 0) {
        if (origin < min || origin > max) {
          return null;
        }

        continue;
      }

      const first = (min - origin) / direction;
      const second = (max - origin) / direction;
      near = Math.max(near, Math.min(first, second));
      far = Math.min(far, Math.max(first, second));

      if (far < near) {
        return null;
      }
    }

    return near;
  }

  /** Nearest point in the box. An unrepresentable forward parameter raises RangeError. */
  public intersectBox(box: Box3, out: Vector3): Vector3 | null {
    const distance = this.distanceToBox(box);

    if (distance === null) {
      return null;
    }

    if (!Number.isFinite(distance)) {
      throw new RangeError('Ray distance must be finite.');
    }

    if (distance === 0) {
      return out.copy(this.origin);
    }

    for (const axis of axes) {
      const direction = this.direction[axis];

      if (direction === 0) {
        continue;
      }

      const bound = direction > 0 ? box.min[axis] : box.max[axis];

      if ((bound - this.origin[axis]) / direction !== distance) {
        continue;
      }

      normalScratch.set(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
      pointOnRayPlane(this.origin, this.direction, normalScratch, -bound, originScratch);

      // The slab test has already admitted the other coordinates. Clamp only
      // their final rounding to its closed interval and preserve the exact face.
      return writeFinitePoint(
        axis === 'x' ? bound : Math.min(box.max.x, Math.max(box.min.x, originScratch.x)),
        axis === 'y' ? bound : Math.min(box.max.y, Math.max(box.min.y, originScratch.y)),
        axis === 'z' ? bound : Math.min(box.max.z, Math.max(box.min.z, originScratch.z)),
        out,
      );
    }

    throw new RangeError('Box intersection exceeds the finite numerical range.');
  }

  /** Nearest forward plane point. An unrepresentable forward parameter raises RangeError. */
  public intersectPlane(plane: Plane3, out: Vector3): Vector3 | null {
    const denominator = plane.normal.dot(this.direction);
    const numerator = -plane.distanceToPoint(this.origin);

    if (denominator === 0) {
      return numerator === 0 ? out.copy(this.origin) : null;
    }

    const distance = numerator / denominator;

    if (distance < 0) {
      return null;
    }

    if (!Number.isFinite(distance)) {
      throw new RangeError('Ray distance must be finite.');
    }

    return pointOnRayPlane(this.origin, this.direction, plane.normal, plane.constant, out);
  }

  public intersectSphere(sphere: Sphere3, out: Vector3): Vector3 | null {
    if (sphere.empty) {
      return null;
    }

    const origin = this.origin;
    const center = sphere.center;
    const radius = sphere.radius;
    const x = origin.x - center.x;
    const y = origin.y - center.y;
    const z = origin.z - center.z;

    if (Math.hypot(x, y, z) <= radius) {
      return out.copy(origin);
    }

    const scale = Math.max(
      Math.abs(origin.x),
      Math.abs(origin.y),
      Math.abs(origin.z),
      Math.abs(center.x),
      Math.abs(center.y),
      Math.abs(center.z),
      radius,
    );

    if (!Number.isFinite(scale)) {
      throw new RangeError('Sphere intersection requires finite coordinates and radius.');
    }

    directionScratch.copy(this.direction).normalize();
    const dx = directionScratch.x;
    const dy = directionScratch.y;
    const dz = directionScratch.z;

    if (directionScratch.lengthSquared === 0) {
      return null;
    }

    const sx = origin.x / scale - center.x / scale;
    const sy = origin.y / scale - center.y / scale;
    const sz = origin.z / scale - center.z / scale;
    const forward = x * dx + y * dy + z * dz;

    if ((Number.isFinite(forward) ? forward : sx * dx + sy * dy + sz * dz) >= 0) {
      return null;
    }

    // Closest approach through cross products avoids b*b - c cancellation when
    // a tiny sphere is very far away. Preserve small transverse components even
    // when the longitudinal distance is hundreds of orders of magnitude larger.
    let cx = differenceProduct(origin.y, center.y, dz) - differenceProduct(origin.z, center.z, dy);
    let cy = differenceProduct(origin.z, center.z, dx) - differenceProduct(origin.x, center.x, dz);
    let cz = differenceProduct(origin.x, center.x, dy) - differenceProduct(origin.y, center.y, dx);

    if (!Number.isFinite(cx)) {
      cx = (sy * dz - sz * dy) * scale;
    }

    if (!Number.isFinite(cy)) {
      cy = (sz * dx - sx * dz) * scale;
    }

    if (!Number.isFinite(cz)) {
      cz = (sx * dy - sy * dx) * scale;
    }

    const perpendicular = Math.hypot(cx, cy, cz);

    if (perpendicular > radius) {
      return null;
    }

    const ratio = radius === 0 ? 0 : perpendicular / radius;
    const chord = radius * Math.sqrt(Math.max(0, (1 - ratio) * (1 + ratio)));

    return writeFinitePoint(
      center.x + (dy * cz - dz * cy - dx * chord),
      center.y + (dz * cx - dx * cz - dy * chord),
      center.z + (dx * cy - dy * cx - dz * chord),
      out,
    );
  }

  /** Triangle-level geometry intersection in double precision; degenerates and backward intersections return null. */
  public intersectTriangle(a: Vector3Like, b: Vector3Like, c: Vector3Like, out: Vector3, cullBackFace = false): Vector3 | null {
    const direction = projectTriangle(a, b, c, this.origin, this.direction);

    if (direction === 0) {
      return null;
    }

    const v = triangleScratch;
    const scale = Math.max(Math.abs(v[0]!), Math.abs(v[1]!), Math.abs(v[3]!), Math.abs(v[4]!), Math.abs(v[6]!), Math.abs(v[7]!));

    if (scale === 0) {
      return null;
    }

    const aX = v[0]! / scale;
    const aY = v[1]! / scale;
    const bX = v[3]! / scale;
    const bY = v[4]! / scale;
    const cX = v[6]! / scale;
    const cY = v[7]! / scale;
    const u = cX * bY - cY * bX;
    const w = bX * aY - bY * aX;
    const q = aX * cY - aY * cX;

    if ((u < 0 || q < 0 || w < 0) && (u > 0 || q > 0 || w > 0)) {
      return null;
    }

    const determinant = u + q + w;

    if (cullBackFace ? determinant <= 0 : determinant === 0) {
      return null;
    }

    const wa = u / determinant;
    const wb = q / determinant;
    const wc = w / determinant;
    const depth = weightedCoordinate(wa, wb, wc, v[2]!, v[5]!, v[8]!);

    if (depth !== 0 && depth < 0 !== direction < 0) {
      return null;
    }

    return writeFinitePoint(
      weightedCoordinate(wa, wb, wc, a.x, b.x, c.x),
      weightedCoordinate(wa, wb, wc, a.y, b.y, c.y),
      weightedCoordinate(wa, wb, wc, a.z, b.z, c.z),
      out,
    );
  }
}
