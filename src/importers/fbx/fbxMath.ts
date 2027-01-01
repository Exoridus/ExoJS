import { Matrix4 } from '#math/Matrix4';
import { Quaternion } from '#math/Quaternion';

import { failFbx } from './fbxLimits';

/** Official Autodesk FBX 7.4 KTime ticks per second (`46,186,158,000`). */
export const FBX_KTIME_PER_SECOND = 46_186_158_000n;
const FBX_KTIME_PER_SECOND_NUM = 46_186_158_000;
const DEG_TO_RAD = Math.PI / 180;

export type Vec3 = readonly [number, number, number];
export type Quat4 = readonly [number, number, number, number];

export interface FbxTransformParams {
  readonly lclTranslation: Vec3;
  readonly lclRotation: Vec3;
  readonly lclScaling: Vec3;
  readonly rotationOrder: number;
  readonly rotationOffset: Vec3;
  readonly rotationPivot: Vec3;
  readonly preRotation: Vec3;
  readonly postRotation: Vec3;
  readonly scalingOffset: Vec3;
  readonly scalingPivot: Vec3;
}

export interface FbxGeometricParams {
  readonly translation: Vec3;
  readonly rotation: Vec3;
  readonly scaling: Vec3;
}

export const ZERO_VEC3: Vec3 = Object.freeze([0, 0, 0]);
export const ONE_VEC3: Vec3 = Object.freeze([1, 1, 1]);
export const IDENTITY_QUAT: Quat4 = Object.freeze([0, 0, 0, 1]);

export const isZeroVec3 = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;
export const isOneVec3 = (v: Vec3): boolean => v[0] === 1 && v[1] === 1 && v[2] === 1;

const at = (arr: ArrayLike<number>, index: number): number => arr[index] ?? 0;

export const ktimeToSeconds = (ticks: bigint): number => {
  const wholeSeconds = ticks / FBX_KTIME_PER_SECOND;
  const remainder = ticks % FBX_KTIME_PER_SECOND;

  return Number(wholeSeconds) + Number(remainder) / FBX_KTIME_PER_SECOND_NUM;
};

export const multiplyMat3 = (a: ArrayLike<number>, b: ArrayLike<number>): Float64Array => {
  const out = new Float64Array(9);

  for (let c = 0; c < 3; c++) {
    const co = c * 3;

    for (let r = 0; r < 3; r++) {
      out[co + r] = at(a, r) * at(b, co) + at(a, r + 3) * at(b, co + 1) + at(a, r + 6) * at(b, co + 2);
    }
  }

  return out;
};

/** Build a 3x3 column-major rotation matrix (length 9) from Euler angles in degrees and FBX RotationOrder (0..5). */
export const eulerDegreesToMat3 = (deg: Vec3, order: number, path = 'RotationOrder'): Float64Array => {
  const rx = deg[0] * DEG_TO_RAD;
  const ry = deg[1] * DEG_TO_RAD;
  const rz = deg[2] * DEG_TO_RAD;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  const mx = [1, 0, 0, 0, cx, sx, 0, -sx, cx];
  const my = [cy, 0, -sy, 0, 1, 0, sy, 0, cy];
  const mz = [cz, sz, 0, -sz, cz, 0, 0, 0, 1];

  switch (order) {
    case 0:
      return multiplyMat3(mz, multiplyMat3(my, mx));
    case 1:
      return multiplyMat3(my, multiplyMat3(mz, mx));
    case 2:
      return multiplyMat3(mx, multiplyMat3(mz, my));
    case 3:
      return multiplyMat3(mz, multiplyMat3(mx, my));
    case 4:
      return multiplyMat3(my, multiplyMat3(mx, mz));
    case 5:
      return multiplyMat3(mx, multiplyMat3(my, mz));
    default:
      return failFbx(path, `unsupported FBX RotationOrder ${order}.`, 'unsupported');
  }
};

export const transposeMat3 = (m: Float64Array): Float64Array =>
  new Float64Array([at(m, 0), at(m, 3), at(m, 6), at(m, 1), at(m, 4), at(m, 7), at(m, 2), at(m, 5), at(m, 8)]);

export const transformVec3ByMat3 = (m: Float64Array, v: Vec3): [number, number, number] => [
  at(m, 0) * v[0] + at(m, 3) * v[1] + at(m, 6) * v[2],
  at(m, 1) * v[0] + at(m, 4) * v[1] + at(m, 7) * v[2],
  at(m, 2) * v[0] + at(m, 5) * v[1] + at(m, 8) * v[2],
];

/** Convert a proper right-handed 3x3 column-major rotation matrix to a unit quaternion `[x, y, z, w]`. */
export const mat3ToQuaternion = (m: Float64Array): Quat4 => {
  const q = new Quaternion().setFromBasis(
    { x: at(m, 0), y: at(m, 1), z: at(m, 2) },
    { x: at(m, 3), y: at(m, 4), z: at(m, 5) },
    { x: at(m, 6), y: at(m, 7), z: at(m, 8) },
  );

  return [q.x, q.y, q.z, q.w];
};

/**
 * Evaluate the official Autodesk FBX local transform chain:
 * `M = T * Roff * Rpiv * Rpre * R * Rpost^-1 * Rpiv^-1 * Soff * Spiv * S * Spiv^-1`
 */
export const evaluateFbxLocalTrs = (
  params: FbxTransformParams,
  path = 'Model',
): { readonly translation: Vec3; readonly rotation: Quat4; readonly scale: Vec3 } => {
  const rPre = isZeroVec3(params.preRotation) ? null : eulerDegreesToMat3(params.preRotation, 0, `${path}.PreRotation`);
  const rLcl = isZeroVec3(params.lclRotation)
    ? null
    : eulerDegreesToMat3(params.lclRotation, params.rotationOrder, `${path}.RotationOrder`);
  const rPostInv = isZeroVec3(params.postRotation)
    ? null
    : transposeMat3(eulerDegreesToMat3(params.postRotation, 0, `${path}.PostRotation`));

  let rTotal = rPre;

  if (rLcl !== null) {
    rTotal = rTotal === null ? rLcl : multiplyMat3(rTotal, rLcl);
  }

  if (rPostInv !== null) {
    rTotal = rTotal === null ? rPostInv : multiplyMat3(rTotal, rPostInv);
  }

  const [sx, sy, sz] = params.lclScaling;
  const sp = params.scalingPivot;
  const so = params.scalingOffset;
  const rp = params.rotationPivot;
  const ro = params.rotationOffset;
  const t = params.lclTranslation;

  let px = so[0] + sp[0] * (1 - sx) - rp[0];
  let py = so[1] + sp[1] * (1 - sy) - rp[1];
  let pz = so[2] + sp[2] * (1 - sz) - rp[2];

  if (rTotal !== null) {
    const rotated = transformVec3ByMat3(rTotal, [px, py, pz]);
    px = rotated[0];
    py = rotated[1];
    pz = rotated[2];
  }

  const tx = t[0] + ro[0] + rp[0] + px;
  const ty = t[1] + ro[1] + rp[1] + py;
  const tz = t[2] + ro[2] + rp[2] + pz;

  if (
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tz) ||
    !Number.isFinite(sx) ||
    !Number.isFinite(sy) ||
    !Number.isFinite(sz)
  ) {
    return failFbx(path, 'FBX local transform produced non-finite values.');
  }

  return {
    translation: [tx, ty, tz],
    rotation: rTotal === null ? IDENTITY_QUAT : mat3ToQuaternion(rTotal),
    scale: [sx, sy, sz],
  };
};

/** Compose column-major 4x4 matrix from TRS. */
export const composeTrsMatrix4 = (translation: Vec3, rotation: Quat4, scale: Vec3): Matrix4 =>
  new Matrix4().compose(
    { x: translation[0], y: translation[1], z: translation[2] },
    { x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] },
    { x: scale[0], y: scale[1], z: scale[2] },
  );

/** Evaluate geometric transform `Tg * Rg * Sg` (always XYZ rotation order in FBX). */
export const evaluateFbxGeometricTrs = (
  geom: FbxGeometricParams,
): {
  readonly isIdentity: boolean;
  readonly translation: Vec3;
  readonly rotation: Quat4;
  readonly scale: Vec3;
  readonly matrix: Matrix4;
} => {
  const isIdentity = isZeroVec3(geom.translation) && isZeroVec3(geom.rotation) && isOneVec3(geom.scaling);

  if (isIdentity) {
    return {
      isIdentity: true,
      translation: ZERO_VEC3,
      rotation: IDENTITY_QUAT,
      scale: ONE_VEC3,
      matrix: new Matrix4(),
    };
  }

  const rMat = isZeroVec3(geom.rotation) ? null : eulerDegreesToMat3(geom.rotation, 0, 'GeometricRotation');
  const rotation = rMat === null ? IDENTITY_QUAT : mat3ToQuaternion(rMat);

  return {
    isIdentity: false,
    translation: geom.translation,
    rotation,
    scale: geom.scaling,
    matrix: composeTrsMatrix4(geom.translation, rotation, geom.scaling),
  };
};

export type AxisLabel = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

export interface FbxCoordinateSystem {
  readonly upAxis: number;
  readonly upAxisSign: number;
  readonly frontAxis: number;
  readonly frontAxisSign: number;
  readonly coordAxis: number;
  readonly coordAxisSign: number;
  readonly unitScaleFactor: number;
}

const axisVector = (axis: number, sign: number): [number, number, number] => {
  const s = sign < 0 ? -1 : 1;

  if (axis === 0) {
    return [s, 0, 0];
  }

  if (axis === 1) {
    return [0, s, 0];
  }

  return [0, 0, s];
};

export const axisLabel = (axis: number, sign: number): AxisLabel => {
  const prefix = sign < 0 ? '-' : '+';

  if (axis === 0) {
    return `${prefix}X` as AxisLabel;
  }

  if (axis === 1) {
    return `${prefix}Y` as AxisLabel;
  }

  return `${prefix}Z` as AxisLabel;
};

const isMat3Identity = (a: Float64Array): boolean => {
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) {
      const expected = c === r ? 1 : 0;

      if (Math.abs(at(a, c * 3 + r) - expected) >= 1e-12) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Compute root conversion TRS from FBX GlobalSettings `(UpAxis, FrontAxis, CoordAxis, UnitScaleFactor)`
 * to ExoJS right-handed `+Y up, +Z front, meters` coordinate space.
 */
export const computeAxisUnitRootTransform = (
  cs: FbxCoordinateSystem,
): {
  readonly isIdentity: boolean;
  readonly rotation: Quat4;
  readonly scale: Vec3;
  readonly unitScaleMeters: number;
  readonly leftHanded: boolean;
} => {
  const distinct =
    [0, 1, 2].includes(cs.upAxis) &&
    [0, 1, 2].includes(cs.frontAxis) &&
    [0, 1, 2].includes(cs.coordAxis) &&
    cs.upAxis !== cs.frontAxis &&
    cs.upAxis !== cs.coordAxis &&
    cs.frontAxis !== cs.coordAxis;

  if (!distinct) {
    return failFbx('GlobalSettings', 'FBX coordinate axes (UpAxis, FrontAxis, CoordAxis) must be three distinct axes.');
  }

  if (!Number.isFinite(cs.unitScaleFactor) || cs.unitScaleFactor <= 0) {
    return failFbx('GlobalSettings.UnitScaleFactor', 'UnitScaleFactor must be finite and positive.');
  }

  const unitScaleMeters = cs.unitScaleFactor * 0.01;
  const srcRight = axisVector(cs.coordAxis, cs.coordAxisSign);
  const srcUp = axisVector(cs.upAxis, cs.upAxisSign);
  const srcFront = axisVector(cs.frontAxis, cs.frontAxisSign);

  const a = new Float64Array([srcRight[0], srcUp[0], srcFront[0], srcRight[1], srcUp[1], srcFront[1], srcRight[2], srcUp[2], srcFront[2]]);

  const det =
    at(a, 0) * (at(a, 4) * at(a, 8) - at(a, 7) * at(a, 5)) -
    at(a, 3) * (at(a, 1) * at(a, 8) - at(a, 7) * at(a, 2)) +
    at(a, 6) * (at(a, 1) * at(a, 5) - at(a, 4) * at(a, 2));
  const leftHanded = det < 0;

  if (leftHanded) {
    a[0] = -at(a, 0);
    a[1] = -at(a, 1);
    a[2] = -at(a, 2);
  }

  const isRotIdentity = isMat3Identity(a);
  const rotation = isRotIdentity ? IDENTITY_QUAT : mat3ToQuaternion(a);
  const sx = leftHanded ? -unitScaleMeters : unitScaleMeters;
  const scale: Vec3 = [sx, unitScaleMeters, unitScaleMeters];
  const isIdentity = isRotIdentity && !leftHanded && Math.abs(unitScaleMeters - 1) < 1e-12;

  return { isIdentity, rotation, scale, unitScaleMeters, leftHanded };
};

const INTERP_CONSTANT = 0x00000002;
const INTERP_LINEAR = 0x00000004;
const INTERP_CUBIC = 0x00000008;
const CONSTANT_NEXT = 0x00000100;
const TANGENT_USER = 0x00000400;
const TANGENT_BREAK = 0x00000800;
const TANGENT_TIME_INDEPENDENT = 0x00004000;

export interface FbxCurveData {
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly flags: Int32Array;
  readonly data: Float64Array;
  readonly defaultValue: number;
}

const finiteOrZero = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) ? v : 0);

const expandCurveAttributes = (
  count: number,
  attrFlags: Int32Array,
  attrData: Float64Array | undefined,
  attrRefCount: Int32Array | undefined,
  path: string,
): { readonly flags: Int32Array; readonly data: Float64Array } => {
  const flags = new Int32Array(count);
  const data = new Float64Array(count * 4);

  if (attrRefCount === undefined || attrRefCount.length === 0) {
    for (let i = 0; i < count; i++) {
      const entry = Math.min(i, attrFlags.length - 1);
      flags[i] = attrFlags[entry] ?? INTERP_LINEAR;
      data[i * 4] = finiteOrZero(attrData?.[entry * 4]);
      data[i * 4 + 1] = finiteOrZero(attrData?.[entry * 4 + 1]);
      data[i * 4 + 2] = finiteOrZero(attrData?.[entry * 4 + 2]);
      data[i * 4 + 3] = finiteOrZero(attrData?.[entry * 4 + 3]);
    }

    return { flags, data };
  }

  let keyCursor = 0;

  for (let entry = 0; entry < attrRefCount.length && keyCursor < count; entry++) {
    const repeat = attrRefCount[entry] ?? 0;

    if (repeat < 0) {
      return failFbx(path, 'negative KeyAttrRefCount in AnimationCurve.');
    }

    const flag = attrFlags[entry] ?? INTERP_LINEAR;
    const d0 = finiteOrZero(attrData?.[entry * 4]);
    const d1 = finiteOrZero(attrData?.[entry * 4 + 1]);
    const d2 = finiteOrZero(attrData?.[entry * 4 + 2]);
    const d3 = finiteOrZero(attrData?.[entry * 4 + 3]);

    for (let r = 0; r < repeat && keyCursor < count; r++) {
      flags[keyCursor] = flag;
      data[keyCursor * 4] = d0;
      data[keyCursor * 4 + 1] = d1;
      data[keyCursor * 4 + 2] = d2;
      data[keyCursor * 4 + 3] = d3;
      keyCursor++;
    }
  }

  return { flags, data };
};

/** Expand run-length encoded KeyAttrFlags / KeyAttrDataFloat using KeyAttrRefCount. */
export const buildFbxCurveData = (
  keyTime: BigInt64Array,
  keyValue: Float64Array,
  attrFlags: Int32Array | undefined,
  attrData: Float64Array | undefined,
  attrRefCount: Int32Array | undefined,
  defaultValue: number,
  path: string,
): FbxCurveData => {
  if (keyTime.length !== keyValue.length) {
    return failFbx(path, `AnimationCurve KeyTime (${keyTime.length}) and KeyValueFloat (${keyValue.length}) length mismatch.`);
  }

  const count = keyTime.length;
  const times = new Float64Array(count);
  const values = new Float64Array(count);

  for (let i = 0; i < count; i++) {
    const t = ktimeToSeconds(keyTime[i] ?? 0n);
    const v = at(keyValue, i);

    if (!Number.isFinite(t) || !Number.isFinite(v)) {
      return failFbx(path, 'AnimationCurve contains non-finite key time or value.');
    }

    if (i > 0 && t < at(times, i - 1)) {
      return failFbx(path, 'AnimationCurve KeyTime must be non-decreasing.');
    }

    times[i] = t;
    values[i] = v;
  }

  if (attrFlags === undefined || attrFlags.length === 0 || count === 0) {
    return { times, values, flags: new Int32Array(0), data: new Float64Array(0), defaultValue };
  }

  const expanded = expandCurveAttributes(count, attrFlags, attrData, attrRefCount, path);

  return { times, values, flags: expanded.flags, data: expanded.data, defaultValue };
};

const computeAutoSlope = (times: Float64Array, values: Float64Array, index: number): number => {
  const n = times.length;

  if (index <= 0 || index >= n - 1) {
    return 0;
  }

  const dvPrev = at(values, index) - at(values, index - 1);
  const dvNext = at(values, index + 1) - at(values, index);

  if (dvPrev * dvNext <= 0) {
    return 0;
  }

  const dtSpan = at(times, index + 1) - at(times, index - 1);

  return dtSpan > 0 ? (at(values, index + 1) - at(values, index - 1)) / dtSpan : 0;
};

/** Evaluate an FBX animation curve at `time` (seconds), supporting Constant, Linear, and Cubic Hermite/Auto curves. */
export const evaluateFbxCurve = (curve: FbxCurveData, time: number): number => {
  const { times, values, flags, data } = curve;
  const n = times.length;

  if (n === 0) {
    return curve.defaultValue;
  }

  if (n === 1 || time <= at(times, 0)) {
    return at(values, 0);
  }

  if (time >= at(times, n - 1)) {
    return at(values, n - 1);
  }

  let low = 0;
  let high = n - 1;

  while (low + 1 < high) {
    const mid = (low + high) >>> 1;

    if (at(times, mid) <= time) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const t0 = at(times, low);
  const t1 = at(times, low + 1);
  const v0 = at(values, low);
  const v1 = at(values, low + 1);
  const dt = t1 - t0;

  if (dt <= 0) {
    return v1;
  }

  const flag = flags.length > low ? (flags[low] ?? INTERP_LINEAR) : INTERP_LINEAR;

  if ((flag & INTERP_CONSTANT) !== 0) {
    return (flag & CONSTANT_NEXT) !== 0 ? v1 : v0;
  }

  const u = (time - t0) / dt;

  if ((flag & INTERP_CUBIC) === 0 || (flag & INTERP_LINEAR) !== 0) {
    return v0 + (v1 - v0) * u;
  }

  const hasExplicitTangents = (flag & (TANGENT_USER | TANGENT_BREAK)) !== 0;
  let m0: number;
  let m1: number;

  if (hasExplicitTangents && data.length >= (low + 1) * 4) {
    const slopeScale = (flag & TANGENT_TIME_INDEPENDENT) !== 0 ? dt : dt * 30;
    m0 = at(data, low * 4) * slopeScale;
    m1 = at(data, low * 4 + 1) * slopeScale;
  } else {
    m0 = computeAutoSlope(times, values, low) * dt;
    m1 = computeAutoSlope(times, values, low + 1) * dt;
  }

  const u2 = u * u;
  const u3 = u2 * u;

  return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * m1;
};
