/** Experimental spatial math: column-major matrices, column vectors, right-handed Y-up space, camera forward -Z. */
export type Mat4 = Float32Array;
export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];
export type DepthRange = 'webgl' | 'webgpu';

export interface Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  /** Raw normalized-device depth: [-1, 1] for WebGL2 or [0, 1] for WebGPU. */
  readonly depth: number;
  readonly w: number;
  readonly visible: boolean;
}

const checkRange = (range: DepthRange): void => {
  if (range !== 'webgl' && range !== 'webgpu') {
    throw new RangeError('Unknown experimental clip-depth range.');
  }
};

const checkSurface = (width: number, height: number): void => {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width + height)) {
    throw new RangeError('Projection requires finite positive surface dimensions.');
  }
};

const checkVector = (v: readonly number[], length: number): void => {
  if (v.length !== length) throw new RangeError(`Expected ${length} finite components.`);
  for (let index = 0; index < length; index++) {
    if (!Number.isFinite(v[index])) throw new RangeError(`Expected ${length} finite components.`);
  }
};

export const identity = (out: Mat4 = new Float32Array(16)): Mat4 => {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
};

/** out = a * b; the right operand is applied first. Both input/output aliases are supported. */
export const multiply = (a: Mat4, b: Mat4, out: Mat4 = new Float32Array(16)): Mat4 => {
  const a00 = a[0]!;
  const a10 = a[1]!;
  const a20 = a[2]!;
  const a30 = a[3]!;
  const a01 = a[4]!;
  const a11 = a[5]!;
  const a21 = a[6]!;
  const a31 = a[7]!;
  const a02 = a[8]!;
  const a12 = a[9]!;
  const a22 = a[10]!;
  const a32 = a[11]!;
  const a03 = a[12]!;
  const a13 = a[13]!;
  const a23 = a[14]!;
  const a33 = a[15]!;

  for (let column = 0; column < 4; column++) {
    const offset = column * 4;
    const x = b[offset]!;
    const y = b[offset + 1]!;
    const z = b[offset + 2]!;
    const w = b[offset + 3]!;
    out[offset] = a00 * x + a01 * y + a02 * z + a03 * w;
    out[offset + 1] = a10 * x + a11 * y + a12 * z + a13 * w;
    out[offset + 2] = a20 * x + a21 * y + a22 * z + a23 * w;
    out[offset + 3] = a30 * x + a31 * y + a32 * z + a33 * w;
  }
  return out;
};

export const perspective = (
  fovYRadians: number,
  aspect: number,
  near: number,
  far: number,
  depthRange: DepthRange,
  out: Mat4 = new Float32Array(16),
): Mat4 => {
  checkRange(depthRange);
  if (
    !(fovYRadians > 0 && fovYRadians < Math.PI) ||
    !(aspect > 0) ||
    !(near > 0 && far > near) ||
    !Number.isFinite(fovYRadians + aspect + near + far)
  ) {
    throw new RangeError('Perspective requires 0 < fovY < pi, aspect > 0 and finite 0 < near < far.');
  }
  const scale = 1 / Math.tan(fovYRadians / 2);
  out.fill(0);
  out[0] = scale / aspect;
  out[5] = scale;
  out[10] = depthRange === 'webgl' ? -(far + near) / (far - near) : -far / (far - near);
  out[11] = -1;
  out[14] = depthRange === 'webgl' ? (-2 * far * near) / (far - near) : (-far * near) / (far - near);
  return out;
};

export const orthographic = (
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  depthRange: DepthRange,
  out: Mat4 = new Float32Array(16),
): Mat4 => {
  checkRange(depthRange);
  if (!(right > left && top > bottom && far > near) || !Number.isFinite(left + right + bottom + top + near + far)) {
    throw new RangeError('Orthographic requires finite increasing horizontal, vertical and depth bounds.');
  }
  out.fill(0);
  out[0] = 2 / (right - left);
  out[5] = 2 / (top - bottom);
  out[10] = depthRange === 'webgl' ? -2 / (far - near) : -1 / (far - near);
  out[12] = -(right + left) / (right - left);
  out[13] = -(top + bottom) / (top - bottom);
  out[14] = depthRange === 'webgl' ? -(far + near) / (far - near) : -near / (far - near);
  out[15] = 1;
  return out;
};

/** World-to-view transform; coincident eye/target or parallel up vectors are rejected. */
export const lookAt = (eye: Vec3, target: Vec3, up: Vec3, out: Mat4 = new Float32Array(16)): Mat4 => {
  checkVector(eye, 3);
  checkVector(target, 3);
  checkVector(up, 3);
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  const zLength = Math.hypot(zx, zy, zz);
  if (!(zLength > 0)) throw new RangeError('Eye and target must differ.');
  zx /= zLength;
  zy /= zLength;
  zz /= zLength;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  const xLength = Math.hypot(xx, xy, xz);
  if (!(xLength > 1e-12 * Math.hypot(...up))) throw new RangeError('Up must not be zero or parallel to view direction.');
  xx /= xLength;
  xy /= xLength;
  xz /= xLength;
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
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
};

/** Invert with cofactors. Returns null without modifying out for a singular/non-finite/unrepresentable inverse. */
export const invert = (matrix: Mat4, out: Mat4 = new Float32Array(16)): Mat4 | null => {
  const a = matrix[0]!;
  const b = matrix[4]!;
  const c = matrix[8]!;
  const d = matrix[12]!;
  const e = matrix[1]!;
  const f = matrix[5]!;
  const g = matrix[9]!;
  const h = matrix[13]!;
  const i = matrix[2]!;
  const j = matrix[6]!;
  const k = matrix[10]!;
  const l = matrix[14]!;
  const m = matrix[3]!;
  const n = matrix[7]!;
  const o = matrix[11]!;
  const p = matrix[15]!;
  const kpLo = k * p - l * o;
  const jpLn = j * p - l * n;
  const joKn = j * o - k * n;
  const ipLm = i * p - l * m;
  const ioKm = i * o - k * m;
  const inJm = i * n - j * m;
  const gpHo = g * p - h * o;
  const fpHn = f * p - h * n;
  const foGn = f * o - g * n;
  const epHm = e * p - h * m;
  const eoGm = e * o - g * m;
  const enFm = e * n - f * m;
  const glHk = g * l - h * k;
  const flHj = f * l - h * j;
  const fkGj = f * k - g * j;
  const elHi = e * l - h * i;
  const ekGi = e * k - g * i;
  const ejFi = e * j - f * i;
  const aC = f * kpLo - g * jpLn + h * joKn;
  const bC = -(e * kpLo - g * ipLm + h * ioKm);
  const cC = e * jpLn - f * ipLm + h * inJm;
  const dC = -(e * joKn - f * ioKm + g * inJm);
  const determinant = a * aC + b * bC + c * cC + d * dC;
  if (determinant === 0 || !Number.isFinite(determinant)) return null;
  const eC = -(b * kpLo - c * jpLn + d * joKn);
  const fC = a * kpLo - c * ipLm + d * ioKm;
  const gC = -(a * jpLn - b * ipLm + d * inJm);
  const hC = a * joKn - b * ioKm + c * inJm;
  const iC = b * gpHo - c * fpHn + d * foGn;
  const jC = -(a * gpHo - c * epHm + d * eoGm);
  const kC = a * fpHn - b * epHm + d * enFm;
  const lC = -(a * foGn - b * eoGm + c * enFm);
  const mC = -(b * glHk - c * flHj + d * fkGj);
  const nC = a * glHk - c * elHi + d * ekGi;
  const oC = -(a * flHj - b * elHi + d * ejFi);
  const pC = a * fkGj - b * ekGi + c * ejFi;
  const inv = 1 / determinant;
  const largest =
    Math.max(
      Math.abs(aC),
      Math.abs(bC),
      Math.abs(cC),
      Math.abs(dC),
      Math.abs(eC),
      Math.abs(fC),
      Math.abs(gC),
      Math.abs(hC),
      Math.abs(iC),
      Math.abs(jC),
      Math.abs(kC),
      Math.abs(lC),
      Math.abs(mC),
      Math.abs(nC),
      Math.abs(oC),
      Math.abs(pC),
    ) * Math.abs(inv);
  if (!Number.isFinite(largest) || largest > 3.4028234663852886e38) return null;
  out[0] = aC * inv;
  out[1] = bC * inv;
  out[2] = cC * inv;
  out[3] = dC * inv;
  out[4] = eC * inv;
  out[5] = fC * inv;
  out[6] = gC * inv;
  out[7] = hC * inv;
  out[8] = iC * inv;
  out[9] = jC * inv;
  out[10] = kC * inv;
  out[11] = lC * inv;
  out[12] = mC * inv;
  out[13] = nC * inv;
  out[14] = oC * inv;
  out[15] = pC * inv;
  return out;
};

/** Local-to-parent T * R * S. A nonzero quaternion is normalized without changing the caller's tuple. */
export const compose = (position: Vec3, rotation: Quat, scale: Vec3, out: Mat4 = new Float32Array(16)): Mat4 => {
  checkVector(position, 3);
  checkVector(rotation, 4);
  checkVector(scale, 3);
  const [x, y, z, w] = rotation;
  const lengthSquared = x * x + y * y + z * z + w * w;
  if (!(lengthSquared > 0) || !Number.isFinite(lengthSquared)) throw new RangeError('Rotation quaternion must be nonzero and finite.');
  const factor = 2 / lengthSquared;
  const xx = x * x * factor;
  const yy = y * y * factor;
  const zz = z * z * factor;
  const xy = x * y * factor;
  const xz = x * z * factor;
  const yz = y * z * factor;
  const wx = w * x * factor;
  const wy = w * y * factor;
  const wz = w * z * factor;
  out[0] = (1 - yy - zz) * scale[0];
  out[1] = (xy + wz) * scale[0];
  out[2] = (xz - wy) * scale[0];
  out[3] = 0;
  out[4] = (xy - wz) * scale[1];
  out[5] = (1 - xx - zz) * scale[1];
  out[6] = (yz + wx) * scale[1];
  out[7] = 0;
  out[8] = (xz + wy) * scale[2];
  out[9] = (yz - wx) * scale[2];
  out[10] = (1 - xx - yy) * scale[2];
  out[11] = 0;
  out[12] = position[0];
  out[13] = position[1];
  out[14] = position[2];
  out[15] = 1;
  return out;
};

/** Screen XY is top-left-origin in the same logical units as width/height. */
export const project = (
  point: Vec3,
  viewProjection: Mat4,
  width: number,
  height: number,
  depthRange: DepthRange = 'webgpu',
): ProjectedPoint => {
  checkSurface(width, height);
  checkRange(depthRange);
  const [x, y, z] = point;
  const m = viewProjection;
  const clipX = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  const clipY = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  const clipZ = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  if (w === 0 || !Number.isFinite(clipX + clipY + clipZ + w)) return { x: Number.NaN, y: Number.NaN, depth: Number.NaN, w, visible: false };
  const tolerance = 1e-6 * Math.max(1, Math.abs(w));
  const near = depthRange === 'webgl' ? -w : 0;
  return {
    x: ((clipX / w) * 0.5 + 0.5) * width,
    y: (0.5 - (clipY / w) * 0.5) * height,
    depth: clipZ / w,
    w,
    visible:
      w > 0 &&
      clipX >= -w - tolerance &&
      clipX <= w + tolerance &&
      clipY >= -w - tolerance &&
      clipY <= w + tolerance &&
      clipZ >= near - tolerance &&
      clipZ <= w + tolerance,
  };
};

export const unproject = (
  x: number,
  y: number,
  depth: number,
  inverseViewProjection: Mat4,
  width: number,
  height: number,
): [number, number, number] | null => {
  checkSurface(width, height);
  const nx = (2 * x) / width - 1;
  const ny = 1 - (2 * y) / height;
  const m = inverseViewProjection;
  const wx = m[0]! * nx + m[4]! * ny + m[8]! * depth + m[12]!;
  const wy = m[1]! * nx + m[5]! * ny + m[9]! * depth + m[13]!;
  const wz = m[2]! * nx + m[6]! * ny + m[10]! * depth + m[14]!;
  const w = m[3]! * nx + m[7]! * ny + m[11]! * depth + m[15]!;
  if (w === 0 || !Number.isFinite(wx + wy + wz + w)) return null;
  const result: [number, number, number] = [wx / w, wy / w, wz / w];
  return result.every(Number.isFinite) ? result : null;
};

/** The ray starts on the near plane, so returned intersection distances are measured from there. */
export const screenRay = (
  x: number,
  y: number,
  inverseViewProjection: Mat4,
  width: number,
  height: number,
  depthRange: DepthRange,
): Ray | null => {
  checkRange(depthRange);
  const origin = unproject(x, y, depthRange === 'webgl' ? -1 : 0, inverseViewProjection, width, height);
  const far = unproject(x, y, 1, inverseViewProjection, width, height);
  if (origin === null || far === null) return null;
  const dx = far[0] - origin[0];
  const dy = far[1] - origin[1];
  const dz = far[2] - origin[2];
  const length = Math.hypot(dx, dy, dz);
  if (!(length > 0) || !Number.isFinite(length)) return null;
  return { origin, direction: [dx / length, dy / length, dz / length] };
};

/** Nonnegative ray parameter t; null for a parallel plane or intersection behind the ray. */
export const rayPlane = (ray: Ray, point: Vec3, normal: Vec3): number | null => {
  const d = ray.direction;
  const o = ray.origin;
  const denominator = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
  const magnitude = Math.hypot(...d) * Math.hypot(...normal);
  if (!(magnitude > 0) || !Number.isFinite(magnitude) || Math.abs(denominator) <= magnitude * 1e-12) return null;
  const t = ((point[0] - o[0]) * normal[0] + (point[1] - o[1]) * normal[1] + (point[2] - o[2]) * normal[2]) / denominator;
  return t >= 0 && Number.isFinite(t) ? t : null;
};

/** Slab intersection. Returns zero when the origin is inside the box. */
export const rayBox = (ray: Ray, minimum: Vec3, maximum: Vec3): number | null => {
  let enter = 0;
  let leave = Infinity;
  let moving = false;
  for (let axis = 0; axis < 3; axis++) {
    const low = minimum[axis]!;
    const high = maximum[axis]!;
    const origin = ray.origin[axis]!;
    const direction = ray.direction[axis]!;
    if (low > high || !Number.isFinite(low + high + origin + direction))
      throw new RangeError('Ray and box must contain finite values and ordered bounds.');
    if (direction === 0) {
      if (origin < low || origin > high) return null;
      continue;
    }
    moving = true;
    const first = (low - origin) / direction;
    const second = (high - origin) / direction;
    enter = Math.max(enter, Math.min(first, second));
    leave = Math.min(leave, Math.max(first, second));
    if (leave < enter) return null;
  }
  return moving ? enter : null;
};

const outsidePlane = (x: number, y: number, z: number, w: number, center: Vec3, radius: number): boolean => {
  const cx = x * center[0];
  const cy = y * center[1];
  const cz = z * center[2];
  const extent = radius * Math.hypot(x, y, z);
  // Projection coefficients are float32. Retain boundary tangencies under their
  // rounding error; the tolerance scales with the actual plane evaluation.
  const tolerance = 1e-6 * (Math.abs(cx) + Math.abs(cy) + Math.abs(cz) + Math.abs(w) + extent);
  return cx + cy + cz + w < -extent - tolerance;
};

/** Conservative sphere/frustum test using homogeneous clip planes; tangency is retained. */
export const sphereInFrustum = (center: Vec3, radius: number, viewProjection: Mat4, depthRange: DepthRange): boolean => {
  checkVector(center, 3);
  checkRange(depthRange);
  if (!(radius >= 0) || !Number.isFinite(radius)) throw new RangeError('Sphere radius must be finite and nonnegative.');
  const m = viewProjection;
  for (let axis = 0; axis < 2; axis++) {
    for (let sign = -1; sign <= 1; sign += 2) {
      if (
        outsidePlane(
          m[3]! + sign * m[axis]!,
          m[7]! + sign * m[axis + 4]!,
          m[11]! + sign * m[axis + 8]!,
          m[15]! + sign * m[axis + 12]!,
          center,
          radius,
        )
      )
        return false;
    }
  }
  const nearScale = depthRange === 'webgl' ? 1 : 0;
  return (
    !outsidePlane(
      nearScale * m[3]! + m[2]!,
      nearScale * m[7]! + m[6]!,
      nearScale * m[11]! + m[10]!,
      nearScale * m[15]! + m[14]!,
      center,
      radius,
    ) && !outsidePlane(m[3]! - m[2]!, m[7]! - m[6]!, m[11]! - m[10]!, m[15]! - m[14]!, center, radius)
  );
};
