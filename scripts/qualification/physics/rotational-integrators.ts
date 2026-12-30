import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { collectProvenance, computeStats, mulberry32, sampleAllocations, type TimingStats, writeJsonArtifact } from './harness.ts';

export type InertiaClass = 'isotropic' | 'axisymmetric-x' | 'axisymmetric-y' | 'axisymmetric-z' | 'triaxial';

export interface RigidRotBody {
  // Principal moments of inertia (body frame)
  ix: number;
  iy: number;
  iz: number;
  invIx: number;
  invIy: number;
  invIz: number;
  // Orientation quaternion (body -> world)
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  // World-space angular velocity
  wx: number;
  wy: number;
  wz: number;
  // Optional locked world/body DOF mask (bit 0=X, 1=Y, 2=Z; 1 = locked)
  lockMask: number;
  // Precomputed inertia classification
  inertiaClass: InertiaClass;
}

export const classifyInertia = (ix: number, iy: number, iz: number, relTol = 0): InertiaClass => {
  const maxI = Math.max(ix, iy, iz);
  const tol = maxI * relTol;
  const eqXY = Math.abs(ix - iy) <= tol;
  const eqYZ = Math.abs(iy - iz) <= tol;
  const eqXZ = Math.abs(ix - iz) <= tol;

  if (eqXY && eqYZ) {
    return 'isotropic';
  }

  if (eqYZ) {
    return 'axisymmetric-x';
  }

  if (eqXZ) {
    return 'axisymmetric-y';
  }

  if (eqXY) {
    return 'axisymmetric-z';
  }

  return 'triaxial';
};

export const createRotBody = (
  ix: number,
  iy: number,
  iz: number,
  wx: number,
  wy: number,
  wz: number,
  lockMask = 0,
  relTol = 0,
): RigidRotBody => ({
  ix,
  iy,
  iz,
  invIx: lockMask & 1 ? 0 : 1 / ix,
  invIy: lockMask & 2 ? 0 : 1 / iy,
  invIz: lockMask & 4 ? 0 : 1 / iz,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  wx,
  wy,
  wz,
  lockMask,
  inertiaClass: lockMask ? 'triaxial' : classifyInertia(ix, iy, iz, relTol),
});

// Zero-allocation scratch tuple for inline vector math
const _v = new Float64Array(12);

// Rotate vector v by quaternion q -> _v[out..out+2]
const quatRotate = (qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number, out: number): void => {
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  _v[out] = vx + qw * tx + (qy * tz - qz * ty);
  _v[out + 1] = vy + qw * ty + (qz * tx - qx * tz);
  _v[out + 2] = vz + qw * tz + (qx * ty - qy * tx);
};

// Rotate vector v by conjugate q* -> _v[out..out+2]
const quatInvRotate = (qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number, out: number): void => {
  quatRotate(-qx, -qy, -qz, qw, vx, vy, vz, out);
};

// Advance q <- exp(0.5 * h * w_world) * q, normalized
const integrateQuatWorld = (b: RigidRotBody, wx: number, wy: number, wz: number, h: number): void => {
  const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

  if (l === 0) {
    return;
  }

  const half = 0.5 * h * l;
  const k = Math.sin(half) / l;
  const cw = Math.cos(half);
  const { qx, qy, qz, qw } = b;
  const nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
  const ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
  const nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
  const nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
  const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  b.qx = nx * inv;
  b.qy = ny * inv;
  b.qz = nz * inv;
  b.qw = nw * inv;
};

// Advance q <- q * exp(0.5 * h * w_body), normalized
const integrateQuatBody = (b: RigidRotBody, wx: number, wy: number, wz: number, h: number): void => {
  const l = Math.sqrt(wx * wx + wy * wy + wz * wz);

  if (l === 0) {
    return;
  }

  const half = 0.5 * h * l;
  const k = Math.sin(half) / l;
  const cw = Math.cos(half);
  const dx = wx * k;
  const dy = wy * k;
  const dz = wz * k;
  const { qx, qy, qz, qw } = b;
  const nx = qw * dx + qx * cw + qy * dz - qz * dy;
  const ny = qw * dy + qy * cw + qz * dx - qx * dz;
  const nz = qw * dz + qz * cw + qx * dy - qy * dx;
  const nw = qw * cw - (qx * dx + qy * dy + qz * dz);
  const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  b.qx = nx * inv;
  b.qy = ny * inv;
  b.qz = nz * inv;
  b.qw = nw * inv;
};

export const computeEnergyAndMomentum = (b: RigidRotBody): { ke: number; lx: number; ly: number; lz: number; lMag: number } => {
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  const wbx = _v[0]!;
  const wby = _v[1]!;
  const wbz = _v[2]!;
  const lbx = b.ix * wbx;
  const lby = b.iy * wby;
  const lbz = b.iz * wbz;
  const ke = 0.5 * (wbx * lbx + wby * lby + wbz * lbz);
  quatRotate(b.qx, b.qy, b.qz, b.qw, lbx, lby, lbz, 3);
  const lx = _v[3]!;
  const ly = _v[4]!;
  const lz = _v[5]!;

  return { ke, lx, ly, lz, lMag: Math.hypot(lx, ly, lz) };
};

// ============================================================================
// Integrator 1: Current ExoJS baseline (explicit world exp map, no gyroscopic term)
// ============================================================================
export const stepExoBaseline = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => {
  if (tx !== 0 || ty !== 0 || tz !== 0) {
    quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 0);
    const dwx = _v[0]! * b.invIx * h;
    const dwy = _v[1]! * b.invIy * h;
    const dwz = _v[2]! * b.invIz * h;
    quatRotate(b.qx, b.qy, b.qz, b.qw, dwx, dwy, dwz, 3);
    b.wx += _v[3]!;
    b.wy += _v[4]!;
    b.wz += _v[5]!;
  }

  if (b.lockMask) {
    if (b.lockMask & 1) {
      b.wx = 0;
    }

    if (b.lockMask & 2) {
      b.wy = 0;
    }

    if (b.lockMask & 4) {
      b.wz = 0;
    }
  }

  integrateQuatWorld(b, b.wx, b.wy, b.wz, h);
};

// ============================================================================
// Integrator 2: Bullet / Catto Implicit Euler Body-Space Gyroscopic (1-step or N-step Newton)
// ============================================================================
const solveBulletImplicit = (b: RigidRotBody, h: number, maxNewtonIters: number, tx = 0, ty = 0, tz = 0): void => {
  // Convert world angular velocity & torque to body frame
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  let w0x = _v[0]!;
  let w0y = _v[1]!;
  let w0z = _v[2]!;

  if (tx !== 0 || ty !== 0 || tz !== 0) {
    quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 3);
    w0x += _v[3]! * b.invIx * h;
    w0y += _v[4]! * b.invIy * h;
    w0z += _v[5]! * b.invIz * h;
  }

  let wx = w0x;
  let wy = w0y;
  let wz = w0z;
  const ix = b.ix;
  const iy = b.iy;
  const iz = b.iz;

  // Solve f(w) = I*(w - w0) + h*(w x (I*w)) = 0
  for (let it = 0; it < maxNewtonIters; it++) {
    const lx = ix * wx;
    const ly = iy * wy;
    const lz = iz * wz;
    const fx = ix * (wx - w0x) + h * (wy * lz - wz * ly);
    const fy = iy * (wy - w0y) + h * (wz * lx - wx * lz);
    const fz = iz * (wz - w0z) + h * (wx * ly - wy * lx);

    if (fx * fx + fy * fy + fz * fz < 1e-28 && it > 0) {
      break;
    }

    // J = I + h * ([w]_x * I - [I*w]_x)
    // Off-diagonal entries:
    // J01 = h * (iz - iy) * wz,  J02 = h * (iy - iz) * wy ... wait let's derive carefully!
    // d/dw [ wy*(iz*wz) - wz*(iy*wy) ] = [ 0, (iz - iy)*wz, (iz - iy)*wy ]
    // d/dw [ wz*(ix*wx) - wx*(iz*wz) ] = [ (ix - iz)*wz, 0, (ix - iz)*wx ]
    // d/dw [ wx*(iy*wy) - wy*(ix*wx) ] = [ (iy - ix)*wy, (iy - ix)*wx, 0 ]
    const a00 = ix;
    const a01 = h * (iz - iy) * wz;
    const a02 = h * (iz - iy) * wy;
    const a10 = h * (ix - iz) * wz;
    const a11 = iy;
    const a12 = h * (ix - iz) * wx;
    const a20 = h * (iy - ix) * wy;
    const a21 = h * (iy - ix) * wx;
    const a22 = iz;

    // 3x3 Cramer / cofactor inverse solve: J * dw = f
    const c00 = a11 * a22 - a12 * a21;
    const c01 = -(a10 * a22 - a12 * a20);
    const c02 = a10 * a21 - a11 * a20;
    const det = a00 * c00 + a01 * c01 + a02 * c02;

    if (Math.abs(det) < 1e-30) {
      break;
    }

    const invDet = 1 / det;
    const c10 = -(a01 * a22 - a02 * a21);
    const c11 = a00 * a22 - a02 * a20;
    const c12 = -(a00 * a21 - a01 * a20);
    const c20 = a01 * a12 - a02 * a11;
    const c21 = -(a00 * a12 - a02 * a10);
    const c22 = a00 * a11 - a01 * a10;

    wx -= (c00 * fx + c10 * fy + c20 * fz) * invDet;
    wy -= (c01 * fx + c11 * fy + c21 * fz) * invDet;
    wz -= (c02 * fx + c12 * fy + c22 * fz) * invDet;
  }

  integrateQuatBody(b, wx, wy, wz, h);
  // Rotate updated body angular velocity into the new world orientation
  quatRotate(b.qx, b.qy, b.qz, b.qw, wx, wy, wz, 0);
  b.wx = _v[0]!;
  b.wy = _v[1]!;
  b.wz = _v[2]!;
};

export const stepBulletImplicit1 = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => solveBulletImplicit(b, h, 1, tx, ty, tz);

export const stepBulletImplicitNewton = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void =>
  solveBulletImplicit(b, h, 8, tx, ty, tz);

// ============================================================================
// Integrator 3: Jolt-style Angular Momentum Preservation (1st-order & 2nd-order Midpoint)
// ============================================================================
export const stepJoltMomentum = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => {
  // Compute world angular momentum L_w = q * (I * (q* w_w)) + h * tau_w
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  const lbx = b.ix * _v[0]!;
  const lby = b.iy * _v[1]!;
  const lbz = b.iz * _v[2]!;
  quatRotate(b.qx, b.qy, b.qz, b.qw, lbx, lby, lbz, 3);
  const lwx = _v[3]! + h * tx;
  const lwy = _v[4]! + h * ty;
  const lwz = _v[5]! + h * tz;

  // Compute current omega with torque applied for orientation advance
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, lwx, lwy, lwz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  integrateQuatWorld(b, _v[3]!, _v[4]!, _v[5]!, h);

  // Recover omega_{n+1} = I_w(q_{n+1})^{-1} * L_w (exact world L conservation!)
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, lwx, lwy, lwz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  b.wx = _v[3]!;
  b.wy = _v[4]!;
  b.wz = _v[5]!;
};

export const stepJoltMidpoint = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => {
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, b.ix * _v[0]!, b.iy * _v[1]!, b.iz * _v[2]!, 3);
  const lwx = _v[3]! + 0.5 * h * tx;
  const lwy = _v[4]! + 0.5 * h * ty;
  const lwz = _v[5]! + 0.5 * h * tz;

  const q0x = b.qx;
  const q0y = b.qy;
  const q0z = b.qz;
  const q0w = b.qw;

  // Half-step to predict q_mid
  quatInvRotate(q0x, q0y, q0z, q0w, lwx, lwy, lwz, 0);
  quatRotate(q0x, q0y, q0z, q0w, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  integrateQuatWorld(b, _v[3]!, _v[4]!, _v[5]!, 0.5 * h);

  // Evaluate midpoint omega_mid = I_w(q_mid)^{-1} L_mid
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, lwx, lwy, lwz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  const wmx = _v[3]!;
  const wmy = _v[4]!;
  const wmz = _v[5]!;

  // Full step from q0 using midpoint angular velocity
  b.qx = q0x;
  b.qy = q0y;
  b.qz = q0z;
  b.qw = q0w;
  integrateQuatWorld(b, wmx, wmy, wmz, h);

  // Second half of external torque + recover omega_{n+1}
  const l1x = lwx + 0.5 * h * tx;
  const l1y = lwy + 0.5 * h * ty;
  const l1z = lwz + 0.5 * h * tz;
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, l1x, l1y, l1z, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  b.wx = _v[3]!;
  b.wy = _v[4]!;
  b.wz = _v[5]!;
};

// ============================================================================
// Integrator 4: Dullweber-Leimkuhler-McLachlan (DLML) Symplectic Rotational Splitting
// ============================================================================
// Each elementary rotation R_k(dt) about principal axis k updates q <- q * exp(0.5*theta*e_k)
// and L_body <- R_k(-theta) * L_body, leaving L_world = q * L_body * q* identically constant.
export const stepDlmlSymplectic = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => {
  // Body angular momentum
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  let lx = b.ix * _v[0]!;
  let ly = b.iy * _v[1]!;
  let lz = b.iz * _v[2]!;

  // First half-kick for external torque (Strang symmetry)
  if (tx !== 0 || ty !== 0 || tz !== 0) {
    quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 3);
    lx += 0.5 * h * _v[3]!;
    ly += 0.5 * h * _v[4]!;
    lz += 0.5 * h * _v[5]!;
  }

  let { qx, qy, qz, qw } = b;
  const halfH = 0.5 * h;
  const invIx = b.invIx;
  const invIy = b.invIy;
  const invIz = b.invIz;

  // Stage 1: R_1(h/2) about body X
  {
    const th = halfH * lx * invIx;

    if (th !== 0) {
      const c2 = Math.cos(0.5 * th);
      const s2 = Math.sin(0.5 * th);
      const nqx = qx * c2 + qw * s2;
      const nqy = qy * c2 + qz * s2;
      const nqz = qz * c2 - qy * s2;
      const nqw = qw * c2 - qx * s2;
      qx = nqx;
      qy = nqy;
      qz = nqz;
      qw = nqw;
      const c = c2 * c2 - s2 * s2;
      const s = 2 * s2 * c2;
      const nly = c * ly + s * lz;
      const nlz = -s * ly + c * lz;
      ly = nly;
      lz = nlz;
    }
  }

  // Stage 2: R_2(h/2) about body Y
  {
    const th = halfH * ly * invIy;

    if (th !== 0) {
      const c2 = Math.cos(0.5 * th);
      const s2 = Math.sin(0.5 * th);
      const nqx = qx * c2 - qz * s2;
      const nqy = qy * c2 + qw * s2;
      const nqz = qz * c2 + qx * s2;
      const nqw = qw * c2 - qy * s2;
      qx = nqx;
      qy = nqy;
      qz = nqz;
      qw = nqw;
      const c = c2 * c2 - s2 * s2;
      const s = 2 * s2 * c2;
      const nlx = c * lx - s * lz;
      const nlz = s * lx + c * lz;
      lx = nlx;
      lz = nlz;
    }
  }

  // Stage 3: R_3(h) about body Z
  {
    const th = h * lz * invIz;

    if (th !== 0) {
      const c2 = Math.cos(0.5 * th);
      const s2 = Math.sin(0.5 * th);
      const nqx = qx * c2 + qy * s2;
      const nqy = qy * c2 - qx * s2;
      const nqz = qz * c2 + qw * s2;
      const nqw = qw * c2 - qz * s2;
      qx = nqx;
      qy = nqy;
      qz = nqz;
      qw = nqw;
      const c = c2 * c2 - s2 * s2;
      const s = 2 * s2 * c2;
      const nlx = c * lx + s * ly;
      const nly = -s * lx + c * ly;
      lx = nlx;
      ly = nly;
    }
  }

  // Stage 4: R_2(h/2) about body Y
  {
    const th = halfH * ly * invIy;

    if (th !== 0) {
      const c2 = Math.cos(0.5 * th);
      const s2 = Math.sin(0.5 * th);
      const nqx = qx * c2 - qz * s2;
      const nqy = qy * c2 + qw * s2;
      const nqz = qz * c2 + qx * s2;
      const nqw = qw * c2 - qy * s2;
      qx = nqx;
      qy = nqy;
      qz = nqz;
      qw = nqw;
      const c = c2 * c2 - s2 * s2;
      const s = 2 * s2 * c2;
      const nlx = c * lx - s * lz;
      const nlz = s * lx + c * lz;
      lx = nlx;
      lz = nlz;
    }
  }

  // Stage 5: R_1(h/2) about body X
  {
    const th = halfH * lx * invIx;

    if (th !== 0) {
      const c2 = Math.cos(0.5 * th);
      const s2 = Math.sin(0.5 * th);
      const nqx = qx * c2 + qw * s2;
      const nqy = qy * c2 + qz * s2;
      const nqz = qz * c2 - qy * s2;
      const nqw = qw * c2 - qx * s2;
      qx = nqx;
      qy = nqy;
      qz = nqz;
      qw = nqw;
      const c = c2 * c2 - s2 * s2;
      const s = 2 * s2 * c2;
      const nly = c * ly + s * lz;
      const nlz = -s * ly + c * lz;
      ly = nly;
      lz = nlz;
    }
  }

  // Normalize quaternion
  const invQ = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  b.qx = qx * invQ;
  b.qy = qy * invQ;
  b.qz = qz * invQ;
  b.qw = qw * invQ;

  // Second half-kick for external torque
  if (tx !== 0 || ty !== 0 || tz !== 0) {
    quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 3);
    lx += 0.5 * h * _v[3]!;
    ly += 0.5 * h * _v[4]!;
    lz += 0.5 * h * _v[5]!;
  }

  quatRotate(b.qx, b.qy, b.qz, b.qw, lx * invIx, ly * invIy, lz * invIz, 0);
  b.wx = _v[0]!;
  b.wy = _v[1]!;
  b.wz = _v[2]!;
};

// ============================================================================
// Integrator 5: Implicit Midpoint (Lie-group / angular momentum conserving reference)
// ============================================================================
export const stepImplicitMidpoint = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0): void => {
  // Solve q_mid = exp(0.25*h*w_mid)*q0, w_mid = I_w(q_mid)^{-1} * L_mid
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, b.ix * _v[0]!, b.iy * _v[1]!, b.iz * _v[2]!, 3);
  const lmx = _v[3]! + 0.5 * h * tx;
  const lmy = _v[4]! + 0.5 * h * ty;
  const lmz = _v[5]! + 0.5 * h * tz;

  const q0x = b.qx;
  const q0y = b.qy;
  const q0z = b.qz;
  const q0w = b.qw;
  let wmx = b.wx;
  let wmy = b.wy;
  let wmz = b.wz;

  for (let it = 0; it < 20; it++) {
    b.qx = q0x;
    b.qy = q0y;
    b.qz = q0z;
    b.qw = q0w;
    integrateQuatWorld(b, wmx, wmy, wmz, 0.5 * h);
    quatInvRotate(b.qx, b.qy, b.qz, b.qw, lmx, lmy, lmz, 0);
    quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
    const nx = _v[3]!;
    const ny = _v[4]!;
    const nz = _v[5]!;
    const err = Math.hypot(nx - wmx, ny - wmy, nz - wmz);
    wmx = nx;
    wmy = ny;
    wmz = nz;

    if (err < 1e-14) {
      break;
    }
  }

  b.qx = q0x;
  b.qy = q0y;
  b.qz = q0z;
  b.qw = q0w;
  integrateQuatWorld(b, wmx, wmy, wmz, h);
  const l1x = lmx + 0.5 * h * tx;
  const l1y = lmy + 0.5 * h * ty;
  const l1z = lmz + 0.5 * h * tz;
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, l1x, l1y, l1z, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  b.wx = _v[3]!;
  b.wy = _v[4]!;
  b.wz = _v[5]!;
};

// ============================================================================
// Integrator 6: Exact Analytical Free Rotation for Isotropic & Axisymmetric Bodies
// ============================================================================
export const stepAnalyticalAxisymmetric = (b: RigidRotBody, h: number, symAxis: 0 | 1 | 2): void => {
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  const wbx = _v[0]!;
  const wby = _v[1]!;
  const wbz = _v[2]!;
  const lbx = b.ix * wbx;
  const lby = b.iy * wby;
  const lbz = b.iz * wbz;
  quatRotate(b.qx, b.qy, b.qz, b.qw, lbx, lby, lbz, 3);
  const lwx = _v[3]!;
  const lwy = _v[4]!;
  const lwz = _v[5]!;

  // Exact Euler-Poinsot solution: q(t+h) = exp(0.5*h*(L_w / I_perp)) * q(t) * exp(0.5*h*((I_perp - I_sym)/I_perp * w_sym * e_sym))
  const iPerp = symAxis === 0 ? b.iy : symAxis === 1 ? b.ix : b.ix;
  const iSym = symAxis === 0 ? b.ix : symAxis === 1 ? b.iy : b.iz;
  const wSym = symAxis === 0 ? wbx : symAxis === 1 ? wby : wbz;
  const invPerp = 1 / iPerp;

  // Left-multiply by world precession exp(0.5 * h * L_w / I_perp)
  integrateQuatWorld(b, lwx * invPerp, lwy * invPerp, lwz * invPerp, h);

  // Right-multiply by body spin exp(0.5 * h * omega_s * e_sym)
  const spinRate = (iPerp - iSym) * invPerp * wSym;

  if (symAxis === 0) {
    integrateQuatBody(b, spinRate, 0, 0, h);
  } else if (symAxis === 1) {
    integrateQuatBody(b, 0, spinRate, 0, h);
  } else {
    integrateQuatBody(b, 0, 0, spinRate, h);
  }

  // Exact updated world angular velocity
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, lwx, lwy, lwz, 0);
  quatRotate(b.qx, b.qy, b.qz, b.qw, _v[0]! * b.invIx, _v[1]! * b.invIy, _v[2]! * b.invIz, 3);
  b.wx = _v[3]!;
  b.wy = _v[4]!;
  b.wz = _v[5]!;
};

// ============================================================================
// Automatic Hybrid Dispatcher (Precomputed Inertia Class + Fast Paths + Adaptive Subdiv)
// ============================================================================
export const stepHybridAuto = (b: RigidRotBody, h: number, tx = 0, ty = 0, tz = 0, maxAnglePerStep = 0.5): void => {
  const hasTorque = tx !== 0 || ty !== 0 || tz !== 0;

  if (!hasTorque && b.wx === 0 && b.wy === 0 && b.wz === 0) {
    return;
  }

  // Fast path 1: Isotropic inertia (spheres, cubes, regular polyhedra) -> zero gyroscopic torque!
  if (b.inertiaClass === 'isotropic') {
    if (hasTorque) {
      b.wx += tx * b.invIx * h;
      b.wy += ty * b.invIy * h;
      b.wz += tz * b.invIz * h;
    }

    integrateQuatWorld(b, b.wx, b.wy, b.wz, h);

    return;
  }

  // Fast path 2: Axisymmetric inertia (capsules, cylinders) -> exact analytical free step (+ Strang torque kick)
  if (b.inertiaClass === 'axisymmetric-x' || b.inertiaClass === 'axisymmetric-y' || b.inertiaClass === 'axisymmetric-z') {
    const axis: 0 | 1 | 2 = b.inertiaClass === 'axisymmetric-x' ? 0 : b.inertiaClass === 'axisymmetric-y' ? 1 : 2;

    if (hasTorque) {
      quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 0);
      quatRotate(b.qx, b.qy, b.qz, b.qw, 0.5 * h * _v[0]! * b.invIx, 0.5 * h * _v[1]! * b.invIy, 0.5 * h * _v[2]! * b.invIz, 3);
      b.wx += _v[3]!;
      b.wy += _v[4]!;
      b.wz += _v[5]!;
    }

    stepAnalyticalAxisymmetric(b, h, axis);

    if (hasTorque) {
      quatInvRotate(b.qx, b.qy, b.qz, b.qw, tx, ty, tz, 0);
      quatRotate(b.qx, b.qy, b.qz, b.qw, 0.5 * h * _v[0]! * b.invIx, 0.5 * h * _v[1]! * b.invIy, 0.5 * h * _v[2]! * b.invIz, 3);
      b.wx += _v[3]!;
      b.wy += _v[4]!;
      b.wz += _v[5]!;
    }

    return;
  }

  // General triaxial body -> DLML symplectic splitting with adaptive subdivision for extreme rotation rates
  const wMag = Math.sqrt(b.wx * b.wx + b.wy * b.wy + b.wz * b.wz);
  const dTheta = wMag * h;

  if (dTheta <= maxAnglePerStep) {
    stepDlmlSymplectic(b, h, tx, ty, tz);
  } else {
    const sub = Math.min(16, Math.ceil(dTheta / maxAnglePerStep));
    const sh = h / sub;

    for (let s = 0; s < sub; s++) {
      stepDlmlSymplectic(b, sh, tx, ty, tz);
    }
  }
};

// ============================================================================
// High-order Ground-Truth Reference (RK4 on quaternion + body angular momentum, 100 micro-steps)
// ============================================================================
export const stepRk4Reference = (
  b: RigidRotBody,
  h: number,
  torqueFn?: (qx: number, qy: number, qz: number, qw: number) => readonly [number, number, number],
  microSteps = 100,
): void => {
  const dt = h / microSteps;
  quatInvRotate(b.qx, b.qy, b.qz, b.qw, b.wx, b.wy, b.wz, 0);
  let lx = b.ix * _v[0]!;
  let ly = b.iy * _v[1]!;
  let lz = b.iz * _v[2]!;
  let qx = b.qx;
  let qy = b.qy;
  let qz = b.qz;
  let qw = b.qw;
  const invIx = b.invIx;
  const invIy = b.invIy;
  const invIz = b.invIz;

  const deriv = (
    cQx: number,
    cQy: number,
    cQz: number,
    cQw: number,
    cLx: number,
    cLy: number,
    cLz: number,
  ): [number, number, number, number, number, number, number] => {
    const wx = cLx * invIx;
    const wy = cLy * invIy;
    const wz = cLz * invIz;
    // qdot = 0.5 * q * (wx, wy, wz, 0)
    const dqx = 0.5 * (cQw * wx + cQy * wz - cQz * wy);
    const dqy = 0.5 * (cQw * wy + cQz * wx - cQx * wz);
    const dqz = 0.5 * (cQw * wz + cQx * wy - cQy * wx);
    const dqw = 0.5 * (-cQx * wx - cQy * wy - cQz * wz);
    // Euler eq in body frame: dL/dt = L x w + tau_body
    let tbx = 0;
    let tby = 0;
    let tbz = 0;

    if (torqueFn) {
      const [twx, twy, twz] = torqueFn(cQx, cQy, cQz, cQw);
      quatInvRotate(cQx, cQy, cQz, cQw, twx, twy, twz, 6);
      tbx = _v[6]!;
      tby = _v[7]!;
      tbz = _v[8]!;
    }

    const dlx = cLy * wz - cLz * wy + tbx;
    const dly = cLz * wx - cLx * wz + tby;
    const dlz = cLx * wy - cLy * wx + tbz;

    return [dqx, dqy, dqz, dqw, dlx, dly, dlz];
  };

  for (let s = 0; s < microSteps; s++) {
    const k1 = deriv(qx, qy, qz, qw, lx, ly, lz);
    const k2 = deriv(
      qx + 0.5 * dt * k1[0],
      qy + 0.5 * dt * k1[1],
      qz + 0.5 * dt * k1[2],
      qw + 0.5 * dt * k1[3],
      lx + 0.5 * dt * k1[4],
      ly + 0.5 * dt * k1[5],
      lz + 0.5 * dt * k1[6],
    );
    const k3 = deriv(
      qx + 0.5 * dt * k2[0],
      qy + 0.5 * dt * k2[1],
      qz + 0.5 * dt * k2[2],
      qw + 0.5 * dt * k2[3],
      lx + 0.5 * dt * k2[4],
      ly + 0.5 * dt * k2[5],
      lz + 0.5 * dt * k2[6],
    );
    const k4 = deriv(qx + dt * k3[0], qy + dt * k3[1], qz + dt * k3[2], qw + dt * k3[3], lx + dt * k3[4], ly + dt * k3[5], lz + dt * k3[6]);

    qx += (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    qy += (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    qz += (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    qw += (dt / 6) * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
    lx += (dt / 6) * (k1[4] + 2 * k2[4] + 2 * k3[4] + k4[4]);
    ly += (dt / 6) * (k1[5] + 2 * k2[5] + 2 * k3[5] + k4[5]);
    lz += (dt / 6) * (k1[6] + 2 * k2[6] + 2 * k3[6] + k4[6]);
    const inv = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
    qx *= inv;
    qy *= inv;
    qz *= inv;
    qw *= inv;
  }

  b.qx = qx;
  b.qy = qy;
  b.qz = qz;
  b.qw = qw;
  quatRotate(qx, qy, qz, qw, lx * invIx, ly * invIy, lz * invIz, 0);
  b.wx = _v[0]!;
  b.wy = _v[1]!;
  b.wz = _v[2]!;
};

const quatAngleError = (a: RigidRotBody, b: RigidRotBody): number => {
  const d = Math.min(1, Math.abs(a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw));

  return 2 * Math.acos(d);
};

// ============================================================================
// Qualification Suite (C.4) + Runtime / Fast-Path Benchmarks (C.3)
// ============================================================================
type IntegratorName =
  | 'exojs-baseline'
  | 'bullet-implicit-1'
  | 'bullet-implicit-newton'
  | 'jolt-momentum'
  | 'jolt-midpoint'
  | 'dlml-symplectic'
  | 'implicit-midpoint'
  | 'hybrid-auto';

const INTEGRATORS: Record<IntegratorName, (b: RigidRotBody, h: number, tx?: number, ty?: number, tz?: number) => void> = {
  'exojs-baseline': stepExoBaseline,
  'bullet-implicit-1': stepBulletImplicit1,
  'bullet-implicit-newton': stepBulletImplicitNewton,
  'jolt-momentum': stepJoltMomentum,
  'jolt-midpoint': stepJoltMidpoint,
  'dlml-symplectic': stepDlmlSymplectic,
  'implicit-midpoint': stepImplicitMidpoint,
  'hybrid-auto': stepHybridAuto,
};

interface RotScenarioSpec {
  readonly id: string;
  readonly description: string;
  readonly ix: number;
  readonly iy: number;
  readonly iz: number;
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly h: number;
  readonly steps: number;
  readonly lockMask?: number;
  readonly torqueFn?: (qx: number, qy: number, qz: number, qw: number) => readonly [number, number, number];
  readonly impulseSchedule?: (step: number) => readonly [number, number, number] | null;
}

const evalScenario = (spec: RotScenarioSpec) => {
  const ref = createRotBody(spec.ix, spec.iy, spec.iz, spec.wx, spec.wy, spec.wz, spec.lockMask ?? 0);
  const initState = computeEnergyAndMomentum(ref);
  const isTorqueFree = !spec.torqueFn && !spec.impulseSchedule;

  // Precompute reference trajectory snapshots
  const refSnapshots: Array<{ qx: number; qy: number; qz: number; qw: number; wx: number; wy: number; wz: number; ke: number }> = [];

  for (let s = 0; s < spec.steps; s++) {
    if (spec.impulseSchedule) {
      const imp = spec.impulseSchedule(s);

      if (imp) {
        quatInvRotate(ref.qx, ref.qy, ref.qz, ref.qw, imp[0], imp[1], imp[2], 0);
        quatRotate(ref.qx, ref.qy, ref.qz, ref.qw, _v[0]! * ref.invIx, _v[1]! * ref.invIy, _v[2]! * ref.invIz, 3);
        ref.wx += _v[3]!;
        ref.wy += _v[4]!;
        ref.wz += _v[5]!;
      }
    }

    stepRk4Reference(ref, spec.h, spec.torqueFn, 80);
    const em = computeEnergyAndMomentum(ref);
    refSnapshots.push({ qx: ref.qx, qy: ref.qy, qz: ref.qz, qw: ref.qw, wx: ref.wx, wy: ref.wy, wz: ref.wz, ke: em.ke });
  }

  const refFinalEm = computeEnergyAndMomentum(ref);
  const results: Record<string, Record<string, number | boolean>> = {};

  for (const [name, stepFn] of Object.entries(INTEGRATORS) as Array<[IntegratorName, (typeof INTEGRATORS)[IntegratorName]]>) {
    const body = createRotBody(spec.ix, spec.iy, spec.iz, spec.wx, spec.wy, spec.wz, spec.lockMask ?? 0);
    let maxRelKeErr = 0;
    let maxRelMomErr = 0;
    let maxOriErr = 0;
    let maxOmegaRelErr = 0;
    let finalOriErr = 0;
    let flipCount = 0;
    let prevSignY = Math.sign(spec.wy || 1);
    let stable = true;

    for (let s = 0; s < spec.steps; s++) {
      if (spec.impulseSchedule) {
        const imp = spec.impulseSchedule(s);

        if (imp) {
          quatInvRotate(body.qx, body.qy, body.qz, body.qw, imp[0], imp[1], imp[2], 0);
          quatRotate(body.qx, body.qy, body.qz, body.qw, _v[0]! * body.invIx, _v[1]! * body.invIy, _v[2]! * body.invIz, 3);
          body.wx += _v[3]!;
          body.wy += _v[4]!;
          body.wz += _v[5]!;
        }
      }

      const torque = spec.torqueFn ? spec.torqueFn(body.qx, body.qy, body.qz, body.qw) : null;
      stepFn(body, spec.h, torque ? torque[0] : 0, torque ? torque[1] : 0, torque ? torque[2] : 0);

      if (!Number.isFinite(body.wx + body.wy + body.wz + body.qx + body.qy + body.qz + body.qw)) {
        stable = false;
        break;
      }

      const em = computeEnergyAndMomentum(body);
      const snap = refSnapshots[s]!;

      if (isTorqueFree) {
        maxRelKeErr = Math.max(maxRelKeErr, Math.abs(em.ke - initState.ke) / Math.max(1e-30, initState.ke));
        maxRelMomErr = Math.max(
          maxRelMomErr,
          Math.hypot(em.lx - initState.lx, em.ly - initState.ly, em.lz - initState.lz) / Math.max(1e-30, initState.lMag),
        );
      } else {
        maxRelKeErr = Math.max(maxRelKeErr, Math.abs(em.ke - snap.ke) / Math.max(1e-12, snap.ke));
      }

      const d = Math.min(1, Math.abs(body.qx * snap.qx + body.qy * snap.qy + body.qz * snap.qz + body.qw * snap.qw));
      const oriErr = 2 * Math.acos(d);

      if (oriErr > maxOriErr) {
        maxOriErr = oriErr;
      }

      finalOriErr = oriErr;

      const wErr =
        Math.hypot(body.wx - snap.wx, body.wy - snap.wy, body.wz - snap.wz) / Math.max(1e-12, Math.hypot(snap.wx, snap.wy, snap.wz));

      if (wErr > maxOmegaRelErr) {
        maxOmegaRelErr = wErr;
      }

      // Track body-frame Y sign flips for Dzhanibekov
      quatInvRotate(body.qx, body.qy, body.qz, body.qw, body.wx, body.wy, body.wz, 9);
      const wby = _v[10]!;

      if (Math.abs(wby) > 5 && Math.sign(wby) !== prevSignY) {
        flipCount++;
        prevSignY = Math.sign(wby);
      }
    }

    const finalEm = computeEnergyAndMomentum(body);
    results[name] = {
      stable,
      maxRelKeErr,
      finalRelKeErr: isTorqueFree
        ? Math.abs(finalEm.ke - initState.ke) / Math.max(1e-30, initState.ke)
        : Math.abs(finalEm.ke - refFinalEm.ke) / Math.max(1e-12, refFinalEm.ke),
      maxRelMomErr,
      maxOriErrRad: maxOriErr,
      finalOriErrRad: finalOriErr,
      maxOmegaRelErr,
      flipCount,
    };
  }

  // Also count reference flips
  let refFlips = 0;
  let refSign = Math.sign(spec.wy || 1);

  for (const snap of refSnapshots) {
    quatInvRotate(snap.qx, snap.qy, snap.qz, snap.qw, snap.wx, snap.wy, snap.wz, 9);

    if (Math.abs(_v[10]!) > 5 && Math.sign(_v[10]!) !== refSign) {
      refFlips++;
      refSign = Math.sign(_v[10]!);
    }
  }

  return {
    id: spec.id,
    description: spec.description,
    inertia: [spec.ix, spec.iy, spec.iz],
    inertiaClass: classifyInertia(spec.ix, spec.iy, spec.iz),
    h: spec.h,
    steps: spec.steps,
    refKeDriftRel: isTorqueFree ? Math.abs(refFinalEm.ke - initState.ke) / Math.max(1e-30, initState.ke) : 0,
    refMomDriftRel: isTorqueFree
      ? Math.hypot(refFinalEm.lx - initState.lx, refFinalEm.ly - initState.ly, refFinalEm.lz - initState.lz) /
        Math.max(1e-30, initState.lMag)
      : 0,
    refFlipCount: refFlips,
    integrators: results,
  };
};

// Near-isotropic tolerance error bound evaluation (C.3)
const evalNearIsotropicBounds = () => {
  const epsilons = [1e-6, 1e-4, 1e-3, 1e-2, 5e-2];
  const h = 1 / 240;
  const steps = 1200; // 5 s

  return epsilons.map(eps => {
    const ref = createRotBody(1, 1 + eps, 1 + 2 * eps, 4, 7, 3);
    const iso = createRotBody(1, 1 + eps, 1 + 2 * eps, 4, 7, 3, 0, eps * 3);

    for (let s = 0; s < steps; s++) {
      stepRk4Reference(ref, h, undefined, 20);
      stepHybridAuto(iso, h);
    }

    return {
      anisotropyEps: eps,
      classifiedAs: iso.inertiaClass,
      oriErrAfter5sRad: quatAngleError(ref, iso),
      omegaRelErr: Math.hypot(ref.wx - iso.wx, ref.wy - iso.wy, ref.wz - iso.wz) / Math.hypot(ref.wx, ref.wy, ref.wz),
    };
  });
};

// Split-impulse & fractional TOI interaction test (C.2)
const evalSplitAndToiInteraction = () => {
  // 1. Artificial split-impulse turn must NOT inject kinetic energy into physical angular momentum
  const b = createRotBody(0.2, 1.5, 2.8, 3, 5, 2);
  const emBefore = computeEnergyAndMomentum(b);
  // Apply pure split pseudo-rotation (orientation only, transforming world omega consistently with body frame or preserving body-frame KE)
  // Notice: if split rotates q by dq_split and leaves world omega untouched on an anisotropic body, body-frame KE CHANGES!
  // Let's measure BOTH naive world-omega preservation vs rotating L_w / w_b with q!
  const bNaive = { ...b };
  const bBodyPreserved = { ...b };
  const splitWx = 4;
  const splitWy = -2;
  const splitWz = 1;
  const h = 1 / 240;
  // Naive: rotate q by split, keep world omega fixed
  integrateQuatWorld(bNaive, splitWx, splitWy, splitWz, h);
  const emNaive = computeEnergyAndMomentum(bNaive);
  // Energy-preserving split: keep body-frame omega invariant while applying pure pose correction
  quatInvRotate(
    bBodyPreserved.qx,
    bBodyPreserved.qy,
    bBodyPreserved.qz,
    bBodyPreserved.qw,
    bBodyPreserved.wx,
    bBodyPreserved.wy,
    bBodyPreserved.wz,
    0,
  );
  const wbx = _v[0]!;
  const wby = _v[1]!;
  const wbz = _v[2]!;
  integrateQuatWorld(bBodyPreserved, splitWx, splitWy, splitWz, h);
  quatRotate(bBodyPreserved.qx, bBodyPreserved.qy, bBodyPreserved.qz, bBodyPreserved.qw, wbx, wby, wbz, 3);
  bBodyPreserved.wx = _v[3]!;
  bBodyPreserved.wy = _v[4]!;
  bBodyPreserved.wz = _v[5]!;
  const emPreserved = computeEnergyAndMomentum(bBodyPreserved);

  // 2. Fractional TOI interval: split h into f*h + (1-f)*h vs single step h
  const f = 0.273;
  const bFull = createRotBody(0.5, 1.2, 2.5, 4, 8, -3);
  const bFrac = createRotBody(0.5, 1.2, 2.5, 4, 8, -3);
  const bRef = createRotBody(0.5, 1.2, 2.5, 4, 8, -3);
  stepDlmlSymplectic(bFull, h);
  stepDlmlSymplectic(bFrac, f * h);
  stepDlmlSymplectic(bFrac, (1 - f) * h);
  stepRk4Reference(bRef, h, undefined, 100);

  return {
    splitImpulseInteraction: {
      initialKeJ: emBefore.ke,
      naiveWorldOmegaFixedKeErrRel: Math.abs(emNaive.ke - emBefore.ke) / emBefore.ke,
      bodyOmegaPreservedKeErrRel: Math.abs(emPreserved.ke - emBefore.ke) / emBefore.ke,
    },
    fractionalToiStep: {
      fraction: f,
      dlmlFullStepOriErrRad: quatAngleError(bFull, bRef),
      dlmlSplitStepOriErrRad: quatAngleError(bFrac, bRef),
      dlmlSplitVsFullDiffRad: quatAngleError(bFull, bFrac),
    },
  };
};

// Runtime & allocation microbenchmark (C.3 & C.4)
const benchIntegrators = async () => {
  const nBodies = 1024;
  const rng = mulberry32(8080);

  const makePopulation = (mix: 'all-triaxial' | 'realistic-mix') => {
    const arr: RigidRotBody[] = [];

    for (let i = 0; i < nBodies; i++) {
      let ix: number;
      let iy: number;
      let iz: number;

      if (mix === 'all-triaxial') {
        ix = 0.3 + rng() * 2;
        iy = 0.3 + rng() * 2;
        iz = 0.3 + rng() * 2;
      } else {
        // Realistic game world: 25% zero-omega/sleeping, 25% isotropic (spheres/cubes), 25% axisymmetric (capsules/limbs), 25% triaxial (boxes/hulls)
        const bucket = i % 4;

        if (bucket === 0) {
          ix = iy = iz = 1;
        } else if (bucket === 1) {
          ix = iy = iz = 0.5 + rng();
        } else if (bucket === 2) {
          const r = 0.2 + rng();
          ix = iz = r;
          iy = r * 0.25;
        } else {
          ix = 0.3 + rng() * 2;
          iy = 0.3 + rng() * 2;
          iz = 0.3 + rng() * 2;
        }
      }

      const zeroW = mix === 'realistic-mix' && i % 4 === 0;
      arr.push(createRotBody(ix, iy, iz, zeroW ? 0 : (rng() - 0.5) * 12, zeroW ? 0 : (rng() - 0.5) * 12, zeroW ? 0 : (rng() - 0.5) * 12));
    }

    return arr;
  };

  const results: Record<string, { triaxial: TimingStats; realisticMix: TimingStats; allocBytesPerBatch: number }> = {};
  const h = 1 / 240;

  for (const [name, stepFn] of Object.entries(INTEGRATORS) as Array<[IntegratorName, (typeof INTEGRATORS)[IntegratorName]]>) {
    const timePop = (mix: 'all-triaxial' | 'realistic-mix') => {
      const pop = makePopulation(mix);

      for (let w = 0; w < 60; w++) {
        for (let i = 0; i < nBodies; i++) {
          stepFn(pop[i]!, h);
        }
      }

      if (typeof global.gc === 'function') {
        global.gc();
      }

      const samples = new Float64Array(200);

      for (let it = 0; it < 200; it++) {
        const t0 = performance.now();

        for (let i = 0; i < nBodies; i++) {
          stepFn(pop[i]!, h);
        }

        samples[it] = performance.now() - t0;
      }

      return computeStats(samples);
    };

    const popAlloc = makePopulation('all-triaxial');
    const alloc = await sampleAllocations(
      () => {
        for (let i = 0; i < nBodies; i++) {
          stepFn(popAlloc[i]!, h);
        }
      },
      { warmupSteps: 40, steps: 200, samplingInterval: 512 },
    );

    results[name] = {
      triaxial: timePop('all-triaxial'),
      realisticMix: timePop('realistic-mix'),
      allocBytesPerBatch: alloc.bytesPerStep,
    };
  }

  return { bodiesPerBatch: nBodies, results };
};

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const worktreeRoot = resolve(import.meta.dirname, '../../..');

const main = async () => {
  // Heavy spinning top torque: pivot at origin, COM at local (0, L, 0), gravity (0, -mg, 0)
  // tau_world = r_world x F_g = (q * (0, L, 0)) x (0, -mg, 0)
  const topTorque = (qx: number, qy: number, qz: number, qw: number): readonly [number, number, number] => {
    quatRotate(qx, qy, qz, qw, 0, 0.35, 0, 9);
    const rx = _v[9]!;
    const rz = _v[11]!;
    const mg = 2 * 9.81;

    return [rz * mg, 0, -rx * mg] as const;
  };

  const scenarios: RotScenarioSpec[] = [
    {
      id: 'isotropic-free',
      description: 'Torque-free isotropic sphere (I = [1, 1, 1])',
      ix: 1,
      iy: 1,
      iz: 1,
      wx: 4,
      wy: -7,
      wz: 3,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'axisymmetric-free',
      description: 'Torque-free axisymmetric spinning capsule (I = [4, 0.2, 4])',
      ix: 4,
      iy: 0.2,
      iz: 4,
      wx: 3,
      wy: 25,
      wz: 2,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'triaxial-free-240hz',
      description: 'Torque-free triaxial box at 240 Hz (I = [1, 2.5, 5])',
      ix: 1,
      iy: 2.5,
      iz: 5,
      wx: 4,
      wy: 6,
      wz: 3,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'triaxial-free-60hz',
      description: 'Torque-free triaxial box at coarse 60 Hz (substeps=1, I = [1, 2.5, 5])',
      ix: 1,
      iy: 2.5,
      iz: 5,
      wx: 4,
      wy: 6,
      wz: 3,
      h: 1 / 60,
      steps: 300,
    },
    {
      id: 'dzhanibekov-flip',
      description: 'Intermediate-axis Dzhanibekov instability over 10 s (I = [1, 2, 4], w0 = [0.05, 10, 0.05])',
      ix: 1,
      iy: 2,
      iz: 4,
      wx: 0.05,
      wy: 10,
      wz: 0.05,
      h: 1 / 240,
      steps: 2400,
    },
    {
      id: 'elongated-rod',
      description: 'Elongated rod/capsule (r=0.05, hh=1, kappa ~ 267)',
      ix: 0.334,
      iy: 0.00125,
      iz: 0.334,
      wx: 2,
      wy: 15,
      wz: 1,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'm2-extreme-needle',
      description: 'M2 extreme needle (r=0.001, hh=1, kappa ~ 6.67e5)',
      ix: 0.333333,
      iy: 5e-7,
      iz: 0.333333,
      wx: 2,
      wy: 5,
      wz: 1,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'm2-extreme-triaxial',
      description: 'Extreme triaxial needle (I = [0.5, 1e-4, 0.45], kappa = 5000)',
      ix: 0.5,
      iy: 1e-4,
      iz: 0.45,
      wx: 2,
      wy: 10,
      wz: 1.5,
      h: 1 / 240,
      steps: 1200,
    },
    {
      id: 'spinning-top-precession',
      description: 'Heavy tilted spinning top under gravity torque (5 s)',
      ix: 0.08,
      iy: 0.04,
      iz: 0.08,
      wx: 1.5,
      wy: 45,
      wz: 0.5,
      h: 1 / 240,
      steps: 1200,
      torqueFn: topTorque,
    },
    {
      id: 'high-angular-velocity-300',
      description: 'High angular velocity triaxial body (|w| ~ 300 rad/s -> 1.25 rad/substep)',
      ix: 1,
      iy: 2.5,
      iz: 5,
      wx: 120,
      wy: 220,
      wz: 160,
      h: 1 / 240,
      steps: 480,
    },
    {
      id: 'impulsed-triaxial',
      description: 'Triaxial body with periodic constraint-like angular impulses',
      ix: 0.6,
      iy: 1.8,
      iz: 3.4,
      wx: 3,
      wy: -4,
      wz: 2,
      h: 1 / 240,
      steps: 960,
      impulseSchedule: step => (step % 40 === 20 ? [0.8, -0.5, 0.3] : null),
    },
    {
      id: 'locked-xz-character',
      description: 'Locked X/Z rotational DOFs (upright capsule rotating only around Y)',
      ix: 1,
      iy: 0.4,
      iz: 1,
      wx: 0,
      wy: 12,
      wz: 0,
      h: 1 / 240,
      steps: 480,
      lockMask: 1 | 4,
    },
  ];

  const scenarioResults = scenarios.map(evalScenario);
  const nearIso = evalNearIsotropicBounds();
  const splitAndToi = evalSplitAndToiInteraction();
  const perf = await benchIntegrators();

  const payload = {
    provenance: collectProvenance(worktreeRoot),
    scenarios: scenarioResults,
    nearIsotropicBounds: nearIso,
    splitAndToiInteraction: splitAndToi,
    performance: perf,
  };

  const outPath = values.out ? resolve(values.out) : resolve(worktreeRoot, '.workspace/physics-modernization-results/rotational.json');
  writeJsonArtifact(outPath, payload);
  console.log(JSON.stringify({ ok: true, outPath, scenarios: scenarioResults.length }));
};

await main();
