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
const TANGENT_AUTO = 0x00000100;
const TANGENT_TCB = 0x00000200;
const TANGENT_USER = 0x00000400;
const TANGENT_GENERIC_CLAMP = 0x00001000;
const TANGENT_GENERIC_TIME_INDEPENDENT = 0x00002000;
const TANGENT_GENERIC_CLAMP_PROGRESSIVE = 0x00004000;
const WEIGHTED_RIGHT = 0x01000000;
const WEIGHTED_NEXT_LEFT = 0x02000000;
const VELOCITY_RIGHT = 0x10000000;
const VELOCITY_NEXT_LEFT = 0x20000000;

export const FBX_CURVE_INTERP_CONSTANT = INTERP_CONSTANT;
export const FBX_CURVE_CONSTANT_NEXT = CONSTANT_NEXT;

export interface FbxCurveData {
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly flags: Int32Array;
  readonly data: Float64Array;
  readonly dataBits: Uint32Array;
  readonly defaultValue: number;
  readonly hasConstantKeys: boolean;
  readonly hasConstantNext: boolean;
  readonly hasNonConstantKeys: boolean;
  readonly hasUnsupportedTangents: boolean;
}

const finiteOrZero = (v: number | undefined): number => (v !== undefined && Number.isFinite(v) ? v : 0);

const floatToBits = (v: number): number => {
  const f = new Float32Array(1);
  f[0] = v;

  return new Uint32Array(f.buffer, f.byteOffset, 1)[0] ?? 0;
};

const expandCurveAttributes = (
  count: number,
  attrFlags: Int32Array,
  attrData: Float64Array | undefined,
  attrDataBits: Uint32Array | undefined,
  attrRefCount: Int32Array | undefined,
  path: string,
): { readonly flags: Int32Array; readonly data: Float64Array; readonly dataBits: Uint32Array } => {
  const flags = new Int32Array(count);
  const data = new Float64Array(count * 4);
  const dataBits = new Uint32Array(count * 4);

  const bitAt = (idx: number): number => {
    if (attrDataBits !== undefined && idx < attrDataBits.length) {
      return attrDataBits[idx] ?? 0;
    }

    return floatToBits(finiteOrZero(attrData?.[idx]));
  };

  if (attrRefCount === undefined || attrRefCount.length === 0) {
    for (let i = 0; i < count; i++) {
      const entry = Math.min(i, attrFlags.length - 1);
      flags[i] = attrFlags[entry] ?? INTERP_LINEAR;

      for (let k = 0; k < 4; k++) {
        data[i * 4 + k] = finiteOrZero(attrData?.[entry * 4 + k]);
        dataBits[i * 4 + k] = bitAt(entry * 4 + k);
      }
    }

    return { flags, data, dataBits };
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
    const b0 = bitAt(entry * 4);
    const b1 = bitAt(entry * 4 + 1);
    const b2 = bitAt(entry * 4 + 2);
    const b3 = bitAt(entry * 4 + 3);

    for (let r = 0; r < repeat && keyCursor < count; r++) {
      flags[keyCursor] = flag;
      data[keyCursor * 4] = d0;
      data[keyCursor * 4 + 1] = d1;
      data[keyCursor * 4 + 2] = d2;
      data[keyCursor * 4 + 3] = d3;
      dataBits[keyCursor * 4] = b0;
      dataBits[keyCursor * 4 + 1] = b1;
      dataBits[keyCursor * 4 + 2] = b2;
      dataBits[keyCursor * 4 + 3] = b3;
      keyCursor++;
    }
  }

  return { flags, data, dataBits };
};

const isCubicAutoFlag = (flag: number): boolean =>
  (flag & INTERP_CUBIC) !== 0 && (flag & TANGENT_AUTO) !== 0 && (flag & TANGENT_USER) === 0;

const scanCurveFlags = (
  count: number,
  flags: Int32Array,
  data: Float64Array,
): {
  readonly hasConstantKeys: boolean;
  readonly hasConstantNext: boolean;
  readonly hasNonConstantKeys: boolean;
  readonly hasUnsupportedTangents: boolean;
} => {
  let hasConstantKeys = false;
  let hasConstantNext = false;
  let hasNonConstantKeys = false;
  let hasUnsupportedTangents = false;

  for (let i = 0; i < count; i++) {
    const f = flags[i] ?? INTERP_LINEAR;

    if ((f & INTERP_CONSTANT) !== 0) {
      hasConstantKeys = true;
      hasConstantNext ||= (f & CONSTANT_NEXT) !== 0;
    } else if (i < count - 1) {
      hasNonConstantKeys = true;
    }

    if ((f & INTERP_CUBIC) !== 0) {
      const fNext = i + 1 < count ? (flags[i + 1] ?? INTERP_LINEAR) : 0;
      const hasRightAutoBias = isCubicAutoFlag(f) && Math.abs(data[i * 4] ?? 0) > 1e-6;
      const hasNextLeftAutoBias = isCubicAutoFlag(fNext) && Math.abs(data[i * 4 + 1] ?? 0) > 1e-6;

      if ((f & (TANGENT_TCB | VELOCITY_RIGHT | VELOCITY_NEXT_LEFT)) !== 0 || hasRightAutoBias || hasNextLeftAutoBias) {
        hasUnsupportedTangents = true;
      }
    }
  }

  return { hasConstantKeys, hasConstantNext, hasNonConstantKeys, hasUnsupportedTangents };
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
  attrDataBits?: Uint32Array,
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
    return {
      times,
      values,
      flags: new Int32Array(0),
      data: new Float64Array(0),
      dataBits: new Uint32Array(0),
      defaultValue,
      hasConstantKeys: false,
      hasConstantNext: false,
      hasNonConstantKeys: count > 1,
      hasUnsupportedTangents: false,
    };
  }

  const expanded = expandCurveAttributes(count, attrFlags, attrData, attrDataBits, attrRefCount, path);
  const summary = scanCurveFlags(count, expanded.flags, expanded.data);

  return {
    times,
    values,
    flags: expanded.flags,
    data: expanded.data,
    dataBits: expanded.dataBits,
    defaultValue,
    ...summary,
  };
};

const solveWeightedBezierParam = (u: number, w0: number, w1: number): number => {
  const c0 = Math.max(0, Math.min(1, w0));
  const c1 = Math.max(0, Math.min(1, 1 - w1));
  let lo = 0;
  let hi = 1;
  let s = u;

  for (let iter = 0; iter < 10; iter++) {
    const inv = 1 - s;
    const x = 3 * inv * inv * s * c0 + 3 * inv * s * s * c1 + s * s * s;
    const err = x - u;

    if (Math.abs(err) < 1e-7) {
      return s;
    }

    if (err < 0) {
      lo = s;
    } else {
      hi = s;
    }

    const dx = 3 * inv * inv * c0 + 6 * inv * s * (c1 - c0) + 3 * s * s * (1 - c1);

    if (dx > 1e-6) {
      const next = s - err / dx;
      s = next > lo && next < hi ? next : 0.5 * (lo + hi);
    } else {
      s = 0.5 * (lo + hi);
    }
  }

  return s;
};

/**
 * Invert an FBX 2D texture transform (`M_tex_to_uv = T * Rp * R * Rp^-1 * Sp * S * Sp^-1`)
 * and conjugate from FBX bottom-left UV to ExoJS top-left UV (`v_exo = 1 - v_fbx`),
 * decomposing into ExoJS `PbrTextureBinding` `{ offset, rotation, scale }`.
 */
export const computeFbxUvTransform = (
  translation: Vec3,
  rotationDeg: Vec3,
  scaling: Vec3,
  rotationPivot: Vec3,
  scalingPivot: Vec3,
): {
  readonly offset: readonly [number, number];
  readonly rotation: number;
  readonly scale: readonly [number, number];
  readonly sheared: boolean;
} => {
  const sx = Math.abs(scaling[0]) > 1e-9 ? scaling[0] : 1;
  const sy = Math.abs(scaling[1]) > 1e-9 ? scaling[1] : 1;
  const rad = rotationDeg[2] * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Forward M_tex_to_uv: p1 = sp + S*(p - sp); p2 = rp + R*(p1 - rp); out = p2 + t
  // Linear part L = R * S = [[cos*sx, -sin*sy], [sin*sx, cos*sy]]
  const l00 = cos * sx;
  const l01 = -sin * sy;
  const l10 = sin * sx;
  const l11 = cos * sy;
  // Constant shift c = t + rp + R*(sp - S*sp - rp)
  const dx = scalingPivot[0] * (1 - sx) - rotationPivot[0];
  const dy = scalingPivot[1] * (1 - sy) - rotationPivot[1];
  const cx = translation[0] + rotationPivot[0] + cos * dx - sin * dy;
  const cy = translation[1] + rotationPivot[1] + sin * dx + cos * dy;

  // Invert M_tex_to_uv -> M_uv_to_tex: A = L^-1, b = -A * c
  const det = l00 * l11 - l01 * l10;
  const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1;
  const a00 = l11 * invDet;
  const a01 = -l01 * invDet;
  const a10 = -l10 * invDet;
  const a11 = l00 * invDet;
  const bx = -(a00 * cx + a01 * cy);
  const by = -(a10 * cx + a11 * cy);

  // Conjugate by F(u, v) = (u, 1 - v):
  // s_exo =  a00 * u_exo - a01 * v_exo + (a01 + bx)
  // t_exo = -a10 * u_exo + a11 * v_exo + (1 - a11 - by)
  const m00 = a00;
  const m01 = -a01;
  const m10 = -a10;
  const m11 = a11;
  const offX = a01 + bx;
  const offY = 1 - a11 - by;

  // Decompose M_exo against pbrMapUv: [[cos(r)*ux, -sin(r)*uy], [sin(r)*ux, cos(r)*uy]]
  const ux = Math.hypot(m00, m10);
  const mDet = m00 * m11 - m01 * m10;
  const uy = Math.hypot(m01, m11) * (mDet < 0 ? -1 : 1);
  const rot = Math.atan2(m10, m00);
  const rCos = Math.cos(rot);
  const rSin = Math.sin(rot);
  const shearErr = Math.hypot(-rSin * uy - m01, rCos * uy - m11);

  return {
    offset: [offX, offY],
    rotation: rot,
    scale: [ux, uy],
    sheared: shearErr > 1e-4,
  };
};

const computeEndpointAutoSlope = (
  times: Float64Array,
  values: Float64Array,
  isStart: boolean,
  progressive: boolean,
  clampFlat: boolean,
): number => {
  if (progressive || times.length < 2) {
    return 0;
  }

  const i0 = isStart ? 0 : times.length - 2;
  const i1 = i0 + 1;
  const dt = at(times, i1) - at(times, i0);
  const dv = at(values, i1) - at(values, i0);

  return dt > 0 && !(clampFlat && dv === 0) ? dv / dt : 0;
};

const computeRawAutoSlope = (dtL: number, dtR: number, dvL: number, dvR: number, flag: number): number => {
  const dtSpan = dtL + dtR;

  if (dtSpan <= 0) {
    return 0;
  }

  const chord = (dvL + dvR) / dtSpan;

  if ((flag & TANGENT_GENERIC_TIME_INDEPENDENT) !== 0) {
    return chord;
  }

  const sL = dtL > 0 ? dvL / dtL : 0;
  const sR = dtR > 0 ? dvR / dtR : 0;
  const delta = dtL / dtSpan;

  return 0.5 * chord + 0.5 * (sL * (1 - delta) + sR * delta);
};

const computeAutoSlope = (
  times: Float64Array,
  values: Float64Array,
  index: number,
  flag: number,
  wLeft: number,
  wRight: number,
): number => {
  const n = times.length;
  const progressive = (flag & TANGENT_GENERIC_CLAMP_PROGRESSIVE) !== 0;
  const clampFlat = (flag & TANGENT_GENERIC_CLAMP) !== 0;

  if (index <= 0 || index >= n - 1) {
    return computeEndpointAutoSlope(times, values, index <= 0, progressive, clampFlat);
  }

  const dtL = at(times, index) - at(times, index - 1);
  const dtR = at(times, index + 1) - at(times, index);
  const dvL = at(values, index) - at(values, index - 1);
  const dvR = at(values, index + 1) - at(values, index);

  if (clampFlat && (dvL === 0 || dvR === 0)) {
    return 0;
  }

  const raw = computeRawAutoSlope(dtL, dtR, dvL, dvR, flag);

  if (!progressive) {
    return raw;
  }

  if (dvL * dvR <= 0) {
    return 0;
  }

  const maxL = dtL > 0 && wLeft > 0 ? Math.abs(dvL) / (dtL * wLeft) : Infinity;
  const maxR = dtR > 0 && wRight > 0 ? Math.abs(dvR) / (dtR * wRight) : Infinity;

  return Math.sign(raw) * Math.min(Math.abs(raw), maxL, maxR);
};

const getKeySideWeights = (flags: Int32Array, dataBits: Uint32Array, index: number): readonly [number, number] => {
  let wLeft = 1 / 3;

  if (index > 0 && dataBits.length >= index * 4) {
    const prevFlag = flags[index - 1] ?? 0;

    if ((prevFlag & WEIGHTED_NEXT_LEFT) !== 0) {
      wLeft = ((dataBits[(index - 1) * 4 + 2] ?? 0) >>> 16) * 0.0001;
    }
  }

  let wRight = 1 / 3;

  if (dataBits.length >= (index + 1) * 4) {
    const curFlag = flags[index] ?? 0;

    if ((curFlag & WEIGHTED_RIGHT) !== 0) {
      wRight = ((dataBits[index * 4 + 2] ?? 0) & 0xffff) * 0.0001;
    }
  }

  return [wLeft, wRight];
};

const evaluateCubicSegment = (curve: FbxCurveData, low: number, u: number, dt: number, v0: number, v1: number, flag: number): number => {
  const { times, values, flags, data, dataBits } = curve;
  const flagNext = flags.length > low + 1 ? (flags[low + 1] ?? INTERP_LINEAR) : 0;
  const isWeighted = (flag & (WEIGHTED_RIGHT | WEIGHTED_NEXT_LEFT)) !== 0 && dataBits.length >= (low + 1) * 4;
  const packed = isWeighted ? (dataBits[low * 4 + 2] ?? 0) : 0;
  const w0 = isWeighted && (flag & WEIGHTED_RIGHT) !== 0 ? (packed & 0xffff) * 0.0001 : 1 / 3;
  const w1 = isWeighted && (flag & WEIGHTED_NEXT_LEFT) !== 0 ? (packed >>> 16) * 0.0001 : 1 / 3;

  const hasData = data.length >= (low + 1) * 4;
  const useAuto0 = isCubicAutoFlag(flag) || !hasData;
  const useAuto1 = isCubicAutoFlag(flagNext) || !hasData;
  const [k0Left, k0Right] = useAuto0 ? getKeySideWeights(flags, dataBits, low) : [1 / 3, w0];
  const [k1Left, k1Right] = useAuto1 ? getKeySideWeights(flags, dataBits, low + 1) : [w1, 1 / 3];
  const slope0 = useAuto0 ? computeAutoSlope(times, values, low, flag, k0Left, k0Right) : at(data, low * 4);
  const slope1 = useAuto1 ? computeAutoSlope(times, values, low + 1, flagNext, k1Left, k1Right) : at(data, low * 4 + 1);

  if (isWeighted) {
    const s = solveWeightedBezierParam(u, w0, w1);
    const inv = 1 - s;
    const y1 = v0 + slope0 * dt * w0;
    const y2 = v1 - slope1 * dt * w1;

    return inv * inv * inv * v0 + 3 * inv * inv * s * y1 + 3 * inv * s * s * y2 + s * s * s * v1;
  }

  const m0 = slope0 * dt;
  const m1 = slope1 * dt;
  const u2 = u * u;
  const u3 = u2 * u;

  return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * m1;
};

/** Evaluate an FBX animation curve at `time` (seconds), supporting Constant, Linear, and Cubic Hermite/Weighted Bezier curves. */
export const evaluateFbxCurve = (curve: FbxCurveData, time: number): number => {
  const { times, values, flags } = curve;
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

  return evaluateCubicSegment(curve, low, u, dt, v0, v1, flag);
};
