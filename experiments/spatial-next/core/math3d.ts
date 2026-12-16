/**
 * Zero-allocation 3D math primitives for the spatial research prototype.
 *
 * Conventions:
 * - Right-handed Y-up world space (+X right, +Y up, -Z forward).
 * - Column-major 4x4 matrices (`Float32Array(16)`) matching both GLSL and WGSL.
 * - Explicit clip-Z projection helpers for WebGL2 NDC `[-1, 1]` and WebGPU NDC `[0, 1]`.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface Aabb3 {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface Ray3 {
  origin: Vec3;
  direction: Vec3;
}

export interface Plane3 {
  nx: number;
  ny: number;
  nz: number;
  d: number;
}

export interface Frustum3 {
  readonly planes: readonly [Plane3, Plane3, Plane3, Plane3, Plane3, Plane3];
}

export type ClipDepthMode = 'webgl2' | 'webgpu';

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });

export const vec3Set = (out: Vec3, x: number, y: number, z: number): Vec3 => {
  out.x = x;
  out.y = y;
  out.z = z;

  return out;
};

export const vec3Copy = (out: Vec3, a: Readonly<Vec3>): Vec3 => {
  out.x = a.x;
  out.y = a.y;
  out.z = a.z;

  return out;
};

export const vec3Add = (out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => {
  out.x = a.x + b.x;
  out.y = a.y + b.y;
  out.z = a.z + b.z;

  return out;
};

export const vec3Sub = (out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => {
  out.x = a.x - b.x;
  out.y = a.y - b.y;
  out.z = a.z - b.z;

  return out;
};

export const vec3Scale = (out: Vec3, a: Readonly<Vec3>, s: number): Vec3 => {
  out.x = a.x * s;
  out.y = a.y * s;
  out.z = a.z * s;

  return out;
};

export const vec3Dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a.x * b.x + a.y * b.y + a.z * b.z;

export const vec3Cross = (out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const bx = b.x;
  const by = b.y;
  const bz = b.z;

  out.x = ay * bz - az * by;
  out.y = az * bx - ax * bz;
  out.z = ax * by - ay * bx;

  return out;
};

export const vec3Length = (a: Readonly<Vec3>): number => Math.hypot(a.x, a.y, a.z);

export const vec3Normalize = (out: Vec3, a: Readonly<Vec3>): Vec3 => {
  const len = Math.hypot(a.x, a.y, a.z);

  if (len > 1e-8) {
    const inv = 1 / len;
    out.x = a.x * inv;
    out.y = a.y * inv;
    out.z = a.z * inv;
  } else {
    out.x = 0;
    out.y = 0;
    out.z = 0;
  }

  return out;
};

export const vec3Lerp = (out: Vec3, a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 => {
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;

  return out;
};

export const quatIdentity = (): Quat => ({ x: 0, y: 0, z: 0, w: 1 });

export const quatNormalize = (out: Quat, q: Readonly<Quat>): Quat => {
  const len = Math.hypot(q.x, q.y, q.z, q.w);

  if (len > 1e-8) {
    const inv = 1 / len;
    out.x = q.x * inv;
    out.y = q.y * inv;
    out.z = q.z * inv;
    out.w = q.w * inv;
  } else {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    out.w = 1;
  }

  return out;
};

export const quatFromAxisAngle = (out: Quat, axis: Readonly<Vec3>, radians: number): Quat => {
  const half = radians * 0.5;
  const s = Math.sin(half);
  const len = Math.hypot(axis.x, axis.y, axis.z);
  const inv = len > 1e-8 ? s / len : 0;

  out.x = axis.x * inv;
  out.y = axis.y * inv;
  out.z = axis.z * inv;
  out.w = Math.cos(half);

  return out;
};

/** Intrinsic YXZ (yaw, pitch, roll) Euler angles in radians to quaternion. */
export const quatFromEulerYXZ = (out: Quat, yaw: number, pitch: number, roll: number): Quat => {
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  const cx = Math.cos(pitch * 0.5);
  const sx = Math.sin(pitch * 0.5);
  const cz = Math.cos(roll * 0.5);
  const sz = Math.sin(roll * 0.5);

  out.x = sx * cy * cz + cx * sy * sz;
  out.y = cx * sy * cz - sx * cy * sz;
  out.z = cx * cy * sz - sx * sy * cz;
  out.w = cx * cy * cz + sx * sy * sz;

  return out;
};

export const quatMultiply = (out: Quat, a: Readonly<Quat>, b: Readonly<Quat>): Quat => {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const aw = a.w;
  const bx = b.x;
  const by = b.y;
  const bz = b.z;
  const bw = b.w;

  out.x = aw * bx + ax * bw + ay * bz - az * by;
  out.y = aw * by - ax * bz + ay * bw + az * bx;
  out.z = aw * bz + ax * by - ay * bx + az * bw;
  out.w = aw * bw - ax * bx - ay * by - az * bz;

  return out;
};

export const quatSlerp = (out: Quat, a: Readonly<Quat>, b: Readonly<Quat>, t: number): Quat => {
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let cosom = a.x * bx + a.y * by + a.z * bz + a.w * bw;

  if (cosom < 0) {
    cosom = -cosom;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  let scale0: number;
  let scale1: number;

  if (1 - cosom > 1e-6) {
    const omega = Math.acos(Math.min(1, cosom));
    const sinom = Math.sin(omega);
    scale0 = Math.sin((1 - t) * omega) / sinom;
    scale1 = Math.sin(t * omega) / sinom;
  } else {
    scale0 = 1 - t;
    scale1 = t;
  }

  out.x = scale0 * a.x + scale1 * bx;
  out.y = scale0 * a.y + scale1 * by;
  out.z = scale0 * a.z + scale1 * bz;
  out.w = scale0 * a.w + scale1 * bw;

  return quatNormalize(out, out);
};

export const mat4Create = (): Float32Array => {
  const out = new Float32Array(16);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;

  return out;
};

export const mat4Identity = (out: Float32Array): Float32Array => {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;

  return out;
};

export const mat4Copy = (out: Float32Array, a: Float32Array): Float32Array => {
  out.set(a);

  return out;
};

export const mat4ComposeTRS = (out: Float32Array, pos: Readonly<Vec3>, rot: Readonly<Quat>, scale: Readonly<Vec3>): Float32Array => {
  const x = rot.x;
  const y = rot.y;
  const z = rot.z;
  const w = rot.w;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const sx = scale.x;
  const sy = scale.y;
  const sz = scale.z;

  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;

  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;

  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;

  out[12] = pos.x;
  out[13] = pos.y;
  out[14] = pos.z;
  out[15] = 1;

  return out;
};

export const mat4Multiply = (out: Float32Array, a: Float32Array, b: Float32Array): Float32Array => {
  const a00 = a[0]!;
  const a01 = a[1]!;
  const a02 = a[2]!;
  const a03 = a[3]!;
  const a10 = a[4]!;
  const a11 = a[5]!;
  const a12 = a[6]!;
  const a13 = a[7]!;
  const a20 = a[8]!;
  const a21 = a[9]!;
  const a22 = a[10]!;
  const a23 = a[11]!;
  const a30 = a[12]!;
  const a31 = a[13]!;
  const a32 = a[14]!;
  const a33 = a[15]!;

  for (let col = 0; col < 4; col++) {
    const o = col * 4;
    const b0 = b[o]!;
    const b1 = b[o + 1]!;
    const b2 = b[o + 2]!;
    const b3 = b[o + 3]!;

    out[o] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[o + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[o + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[o + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  }

  return out;
};

export const mat4Invert = (out: Float32Array, m: Float32Array): boolean => {
  const a00 = m[0]!;
  const a01 = m[1]!;
  const a02 = m[2]!;
  const a03 = m[3]!;
  const a10 = m[4]!;
  const a11 = m[5]!;
  const a12 = m[6]!;
  const a13 = m[7]!;
  const a20 = m[8]!;
  const a21 = m[9]!;
  const a22 = m[10]!;
  const a23 = m[11]!;
  const a30 = m[12]!;
  const a31 = m[13]!;
  const a32 = m[14]!;
  const a33 = m[15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;

  if (Math.abs(det) < 1e-12) {
    return false;
  }

  const invDet = 1 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;

  return true;
};

export const mat4LookAt = (out: Float32Array, eye: Readonly<Vec3>, target: Readonly<Vec3>, up: Readonly<Vec3>): Float32Array => {
  let zx = eye.x - target.x;
  let zy = eye.y - target.y;
  let zz = eye.z - target.z;
  let len = Math.hypot(zx, zy, zz);

  if (len < 1e-8) {
    zz = 1;
  } else {
    zx /= len;
    zy /= len;
    zz /= len;
  }

  let xx = up.y * zz - up.z * zy;
  let xy = up.z * zx - up.x * zz;
  let xz = up.x * zy - up.y * zx;
  len = Math.hypot(xx, xy, xz);

  if (len < 1e-8) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= len;
    xy /= len;
    xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
  out[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
  out[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
  out[15] = 1;

  return out;
};

/** Right-handed perspective projection matching WebGL2 `[-1, 1]` or WebGPU `[0, 1]` clip Z. */
export const mat4Perspective = (
  out: Float32Array,
  fovYRadians: number,
  aspect: number,
  near: number,
  far: number,
  depthMode: ClipDepthMode,
): Float32Array => {
  const f = 1 / Math.tan(fovYRadians * 0.5);
  const invNf = 1 / (near - far);

  out.fill(0);
  out[0] = f / Math.max(aspect, 1e-6);
  out[5] = f;
  out[11] = -1;

  if (depthMode === 'webgpu') {
    out[10] = far * invNf;
    out[14] = far * near * invNf;
  } else {
    out[10] = (far + near) * invNf;
    out[14] = 2 * far * near * invNf;
  }

  return out;
};

/** Right-handed orthographic projection matching WebGL2 `[-1, 1]` or WebGPU `[0, 1]` clip Z. */
export const mat4Ortho = (
  out: Float32Array,
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  depthMode: ClipDepthMode,
): Float32Array => {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[15] = 1;

  if (depthMode === 'webgpu') {
    out[10] = nf;
    out[14] = near * nf;
  } else {
    out[10] = 2 * nf;
    out[14] = (far + near) * nf;
  }

  return out;
};

export const mat4TransformPoint = (out: Vec3, m: Float32Array, p: Readonly<Vec3>): Vec3 => {
  const x = p.x;
  const y = p.y;
  const z = p.z;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  const invW = Math.abs(w) > 1e-8 ? 1 / w : 1;

  out.x = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) * invW;
  out.y = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) * invW;
  out.z = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) * invW;

  return out;
};

export const aabb3Empty = (): Aabb3 => ({
  minX: Infinity,
  minY: Infinity,
  minZ: Infinity,
  maxX: -Infinity,
  maxY: -Infinity,
  maxZ: -Infinity,
});

export const aabb3Reset = (out: Aabb3): Aabb3 => {
  out.minX = Infinity;
  out.minY = Infinity;
  out.minZ = Infinity;
  out.maxX = -Infinity;
  out.maxY = -Infinity;
  out.maxZ = -Infinity;

  return out;
};

export const aabb3ExpandPoint = (out: Aabb3, x: number, y: number, z: number): Aabb3 => {
  if (x < out.minX) {
    out.minX = x;
  }

  if (y < out.minY) {
    out.minY = y;
  }

  if (z < out.minZ) {
    out.minZ = z;
  }

  if (x > out.maxX) {
    out.maxX = x;
  }

  if (y > out.maxY) {
    out.maxY = y;
  }

  if (z > out.maxZ) {
    out.maxZ = z;
  }

  return out;
};

/** Exact world-space AABB from local AABB + affine/rigid 4x4 matrix (Arvo's method). */
export const aabb3Transform = (out: Aabb3, local: Readonly<Aabb3>, m: Float32Array): Aabb3 => {
  const cx = (local.minX + local.maxX) * 0.5;
  const cy = (local.minY + local.maxY) * 0.5;
  const cz = (local.minZ + local.maxZ) * 0.5;
  const ex = (local.maxX - local.minX) * 0.5;
  const ey = (local.maxY - local.minY) * 0.5;
  const ez = (local.maxZ - local.minZ) * 0.5;

  const wx = m[0]! * cx + m[4]! * cy + m[8]! * cz + m[12]!;
  const wy = m[1]! * cx + m[5]! * cy + m[9]! * cz + m[13]!;
  const wz = m[2]! * cx + m[6]! * cy + m[10]! * cz + m[14]!;

  const rx = Math.abs(m[0]!) * ex + Math.abs(m[4]!) * ey + Math.abs(m[8]!) * ez;
  const ry = Math.abs(m[1]!) * ex + Math.abs(m[5]!) * ey + Math.abs(m[9]!) * ez;
  const rz = Math.abs(m[2]!) * ex + Math.abs(m[6]!) * ey + Math.abs(m[10]!) * ez;

  out.minX = wx - rx;
  out.minY = wy - ry;
  out.minZ = wz - rz;
  out.maxX = wx + rx;
  out.maxY = wy + ry;
  out.maxZ = wz + rz;

  return out;
};

export const frustumCreate = (): Frustum3 => ({
  planes: [
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
    { nx: 0, ny: 0, nz: 0, d: 0 },
  ],
});

const setNormalizedPlane = (plane: Plane3, a: number, b: number, c: number, d: number): void => {
  const len = Math.hypot(a, b, c);

  if (len > 1e-8) {
    const inv = 1 / len;
    plane.nx = a * inv;
    plane.ny = b * inv;
    plane.nz = c * inv;
    plane.d = d * inv;
  } else {
    plane.nx = 0;
    plane.ny = 0;
    plane.nz = 0;
    plane.d = 0;
  }
};

/**
 * Gribb-Hartmann frustum plane extraction from column-major view-projection matrix.
 * Inward-facing normals: point is inside iff `dot(n, p) + d >= 0` for all 6 planes.
 */
export const frustumFromViewProjection = (out: Frustum3, vp: Float32Array, depthMode: ClipDepthMode): Frustum3 => {
  const m0 = vp[0]!;
  const m1 = vp[1]!;
  const m2 = vp[2]!;
  const m3 = vp[3]!;
  const m4 = vp[4]!;
  const m5 = vp[5]!;
  const m6 = vp[6]!;
  const m7 = vp[7]!;
  const m8 = vp[8]!;
  const m9 = vp[9]!;
  const m10 = vp[10]!;
  const m11 = vp[11]!;
  const m12 = vp[12]!;
  const m13 = vp[13]!;
  const m14 = vp[14]!;
  const m15 = vp[15]!;

  // Left: row3 + row0
  setNormalizedPlane(out.planes[0], m3 + m0, m7 + m4, m11 + m8, m15 + m12);
  // Right: row3 - row0
  setNormalizedPlane(out.planes[1], m3 - m0, m7 - m4, m11 - m8, m15 - m12);
  // Bottom: row3 + row1
  setNormalizedPlane(out.planes[2], m3 + m1, m7 + m5, m11 + m9, m15 + m13);
  // Top: row3 - row1
  setNormalizedPlane(out.planes[3], m3 - m1, m7 - m5, m11 - m9, m15 - m13);

  // Near: WebGPU is z >= 0 (row2), WebGL2 is z >= -w (row3 + row2)
  if (depthMode === 'webgpu') {
    setNormalizedPlane(out.planes[4], m2, m6, m10, m14);
  } else {
    setNormalizedPlane(out.planes[4], m3 + m2, m7 + m6, m11 + m10, m15 + m14);
  }

  // Far: row3 - row2
  setNormalizedPlane(out.planes[5], m3 - m2, m7 - m6, m11 - m10, m15 - m14);

  return out;
};

export const frustumIntersectsAabb = (frustum: Readonly<Frustum3>, box: Readonly<Aabb3>): boolean => {
  for (let i = 0; i < 6; i++) {
    const p = frustum.planes[i]!;
    const px = p.nx >= 0 ? box.maxX : box.minX;
    const py = p.ny >= 0 ? box.maxY : box.minY;
    const pz = p.nz >= 0 ? box.maxZ : box.minZ;

    if (p.nx * px + p.ny * py + p.nz * pz + p.d < 0) {
      return false;
    }
  }

  return true;
};

export const frustumIntersectsSphere = (frustum: Readonly<Frustum3>, cx: number, cy: number, cz: number, radius: number): boolean => {
  for (let i = 0; i < 6; i++) {
    const p = frustum.planes[i]!;

    if (p.nx * cx + p.ny * cy + p.nz * cz + p.d < -radius) {
      return false;
    }
  }

  return true;
};

/** Slab ray-AABB intersection; returns hit distance `t >= 0` or `-1` on miss. */
export const rayIntersectAabb = (ray: Readonly<Ray3>, box: Readonly<Aabb3>): number => {
  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;

  let tmin = -Infinity;
  let tmax = Infinity;

  if (Math.abs(dx) > 1e-8) {
    const inv = 1 / dx;
    let t1 = (box.minX - ox) * inv;
    let t2 = (box.maxX - ox) * inv;

    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }

    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  } else if (ox < box.minX || ox > box.maxX) {
    return -1;
  }

  if (Math.abs(dy) > 1e-8) {
    const inv = 1 / dy;
    let t1 = (box.minY - oy) * inv;
    let t2 = (box.maxY - oy) * inv;

    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }

    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  } else if (oy < box.minY || oy > box.maxY) {
    return -1;
  }

  if (Math.abs(dz) > 1e-8) {
    const inv = 1 / dz;
    let t1 = (box.minZ - oz) * inv;
    let t2 = (box.maxZ - oz) * inv;

    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }

    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  } else if (oz < box.minZ || oz > box.maxZ) {
    return -1;
  }

  if (tmax < 0 || tmin > tmax) {
    return -1;
  }

  return tmin >= 0 ? tmin : tmax;
};

/** Ray intersection against horizontal ground plane `y = planeY`; returns `t >= 0` or `-1`. */
export const rayIntersectGroundPlane = (ray: Readonly<Ray3>, planeY: number, outPoint?: Vec3): number => {
  if (Math.abs(ray.direction.y) < 1e-7) {
    return -1;
  }

  const t = (planeY - ray.origin.y) / ray.direction.y;

  if (t < 0) {
    return -1;
  }

  if (outPoint !== undefined) {
    outPoint.x = ray.origin.x + ray.direction.x * t;
    outPoint.y = planeY;
    outPoint.z = ray.origin.z + ray.direction.z * t;
  }

  return t;
};
