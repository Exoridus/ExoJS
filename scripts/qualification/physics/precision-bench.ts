import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { collectProvenance, mulberry32, writeJsonArtifact } from './harness.ts';

const f32 = Math.fround;

// Exact outward 1-ULP rounding in Float32 so conservative bounds never exclude a Float64 value.
const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);

export const nextF32Up = (x: number): number => {
  const r = f32(x);

  if (r >= x || !Number.isFinite(r)) {
    return r;
  }

  if (r === 0) {
    return 1.401298464324817e-45; // smallest positive f32 subnormal
  }

  f32View[0] = r;
  u32View[0] = r > 0 ? u32View[0]! + 1 : u32View[0]! - 1;

  return f32View[0]!;
};

export const nextF32Down = (x: number): number => {
  const r = f32(x);

  if (r <= x || !Number.isFinite(r)) {
    return r;
  }

  if (r === 0) {
    return -1.401298464324817e-45;
  }

  f32View[0] = r;
  u32View[0] = r > 0 ? u32View[0]! - 1 : u32View[0]! + 1;

  return f32View[0]!;
};

/** 1. Large world coordinates with small displacements & small objects. */
const evalLargeWorldCoords = () => {
  const distances = [10, 100, 1_000, 10_000, 100_000, 1_000_000];
  const h = 1 / 240;
  const speed = 0.05; // 5 cm/s slow creeping object -> dx = 2.083e-4 m per substep
  const steps = 2400; // 10 seconds -> exact displacement = 0.5 m
  const exactDelta = speed * h * steps;

  return distances.map(origin => {
    let p64 = origin;
    let p32 = f32(origin);

    for (let i = 0; i < steps; i++) {
      p64 = p64 + speed * h;
      p32 = f32(p32 + f32(speed) * f32(h));
    }

    const d64 = p64 - origin;
    const d32 = p32 - f32(origin);
    // Relative position error between two touching 1 cm objects at `origin`
    const a64 = origin;
    const b64 = origin + 0.02;
    const sep64 = b64 - a64;
    const sep32 = f32(b64) - f32(a64);
    const ulp32 = nextF32Up(origin + 1e-12) - f32(origin);

    return {
      originM: origin,
      f32UlpM: ulp32,
      exactDisplacementM: exactDelta,
      f64DisplacementM: d64,
      f32DisplacementM: d32,
      f64RelError: Math.abs(d64 - exactDelta) / exactDelta,
      f32RelError: Math.abs(d32 - exactDelta) / exactDelta,
      f32Stagnated: d32 === 0,
      smallObj2cmSepErr32M: Math.abs(sep32 - sep64),
    };
  });
};

/** 2. Quaternion orientation drift under repeated incremental rotations. */
const evalOrientations = () => {
  const steps = 10_000;
  const h = 1 / 240;
  const wx = 1.7;
  const wy = -2.3;
  const wz = 0.9;
  const l = Math.hypot(wx, wy, wz);
  const half = 0.5 * h * l;
  const k = Math.sin(half) / l;
  const cw = Math.cos(half);

  const stepQ = (q: [number, number, number, number], round32: boolean) => {
    const [qx, qy, qz, qw] = q;
    let nx = cw * qx + k * (qw * wx + wy * qz - wz * qy);
    let ny = cw * qy + k * (qw * wy + wz * qx - wx * qz);
    let nz = cw * qz + k * (qw * wz + wx * qy - wy * qx);
    let nw = cw * qw - k * (qx * wx + qy * wy + qz * wz);
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    nx *= inv;
    ny *= inv;
    nz *= inv;
    nw *= inv;

    if (round32) {
      q[0] = f32(nx);
      q[1] = f32(ny);
      q[2] = f32(nz);
      q[3] = f32(nw);
    } else {
      q[0] = nx;
      q[1] = ny;
      q[2] = nz;
      q[3] = nw;
    }
  };

  const q64: [number, number, number, number] = [0, 0, 0, 1];
  const q32: [number, number, number, number] = [0, 0, 0, 1];

  for (let i = 0; i < steps; i++) {
    stepQ(q64, false);
    stepQ(q32, true);
  }

  // Exact analytical rotation after `steps * h`
  const totalHalf = 0.5 * steps * h * l;
  const ek = Math.sin(totalHalf) / l;
  const exact: [number, number, number, number] = [wx * ek, wy * ek, wz * ek, Math.cos(totalHalf)];

  const angErr = (a: [number, number, number, number], b: [number, number, number, number]) => {
    const d = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));

    return 2 * Math.acos(d);
  };

  return {
    steps,
    f64AngleErrRad: angErr(q64, exact),
    f32AngleErrRad: angErr(q32, exact),
    f32NormDrift: Math.abs(Math.hypot(q32[0], q32[1], q32[2], q32[3]) - 1),
  };
};

/** 3. Extreme inertia ratios in factored inverse inertia R D R^T v & quadratic form. */
const evalExtremeInertiaRatios = () => {
  const ratios = [1e2, 1e4, 1e6, 1e8, 1e10];
  const rng = mulberry32(31415);

  return ratios.map(kappa => {
    let maxRelMassErr32 = 0;
    let maxRelVecErr32 = 0;
    let nonPositive32 = 0;
    let maxRelMassErrNaive32 = 0;
    let nonPositiveNaive32 = 0;

    for (let s = 0; s < 256; s++) {
      // Random orthonormal basis
      let qx = rng() - 0.5;
      let qy = rng() - 0.5;
      let qz = rng() - 0.5;
      let qw = rng() - 0.5;
      const qi = 1 / Math.hypot(qx, qy, qz, qw);
      qx *= qi;
      qy *= qi;
      qz *= qi;
      qw *= qi;
      const ax = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qw * qz), 2 * (qx * qz - qw * qy)];
      const ay = [2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx)];
      const az = [2 * (qx * qz + qw * qy), 2 * (qy * qz - qw * qx), 1 - 2 * (qx * qx + qy * qy)];

      // Probe vector nearly aligned with stiffest axis (worst case for cancellation!)
      const eps = 1 / Math.sqrt(kappa);
      const vx = az[0]! + eps * ax[0]!;
      const vy = az[1]! + eps * ax[1]!;
      const vz = az[2]! + eps * ax[2]!;

      const dx = 1;
      const dy = 1;
      const dz = 1 / kappa;

      // Exact f64 factored
      const ux64 = ax[0]! * vx + ax[1]! * vy + ax[2]! * vz;
      const uy64 = ay[0]! * vx + ay[1]! * vy + ay[2]! * vz;
      const uz64 = az[0]! * vx + az[1]! * vy + az[2]! * vz;
      const mass64 = ux64 * ux64 * dx + uy64 * uy64 * dy + uz64 * uz64 * dz;
      const r64x = ax[0]! * ux64 * dx + ay[0]! * uy64 * dy + az[0]! * uz64 * dz;
      const r64y = ax[1]! * ux64 * dx + ay[1]! * uy64 * dy + az[1]! * uz64 * dz;
      const r64z = ax[2]! * ux64 * dx + ay[2]! * uy64 * dy + az[2]! * uz64 * dz;

      // f32 stored axes & inverse inertia (factored form)
      const ux32 = f32(ax[0]!) * f32(vx) + f32(ax[1]!) * f32(vy) + f32(ax[2]!) * f32(vz);
      const uy32 = f32(ay[0]!) * f32(vx) + f32(ay[1]!) * f32(vy) + f32(ay[2]!) * f32(vz);
      const uz32 = f32(az[0]!) * f32(vx) + f32(az[1]!) * f32(vy) + f32(az[2]!) * f32(vz);
      const mass32 = f32(ux32 * ux32 * f32(dx) + uy32 * uy32 * f32(dy) + uz32 * uz32 * f32(dz));
      const r32x = f32(ax[0]!) * f32(ux32 * dx) + f32(ay[0]!) * f32(uy32 * dy) + f32(az[0]!) * f32(uz32 * dz);
      const r32y = f32(ax[1]!) * f32(ux32 * dx) + f32(ay[1]!) * f32(uy32 * dy) + f32(az[1]!) * f32(uz32 * dz);
      const r32z = f32(ax[2]!) * f32(ux32 * dx) + f32(ay[2]!) * f32(uy32 * dy) + f32(az[2]!) * f32(uz32 * dz);

      if (mass32 <= 0) {
        nonPositive32++;
      }

      maxRelMassErr32 = Math.max(maxRelMassErr32, Math.abs(mass32 - mass64) / mass64);
      maxRelVecErr32 = Math.max(
        maxRelVecErr32,
        Math.hypot(r32x - r64x, r32y - r64y, r32z - r64z) / Math.max(1e-30, Math.hypot(r64x, r64y, r64z)),
      );

      // Naive assembled world 3x3 matrix in f32 (like classical engines)
      const m00 = f32(ax[0]! * ax[0]! * dx + ay[0]! * ay[0]! * dy + az[0]! * az[0]! * dz);
      const m01 = f32(ax[0]! * ax[1]! * dx + ay[0]! * ay[1]! * dy + az[0]! * az[1]! * dz);
      const m02 = f32(ax[0]! * ax[2]! * dx + ay[0]! * ay[2]! * dy + az[0]! * az[2]! * dz);
      const m11 = f32(ax[1]! * ax[1]! * dx + ay[1]! * ay[1]! * dy + az[1]! * az[1]! * dz);
      const m12 = f32(ax[1]! * ax[2]! * dx + ay[1]! * ay[2]! * dy + az[1]! * az[2]! * dz);
      const m22 = f32(ax[2]! * ax[2]! * dx + ay[2]! * ay[2]! * dy + az[2]! * az[2]! * dz);
      const mx = f32(m00 * f32(vx) + m01 * f32(vy) + m02 * f32(vz));
      const my = f32(m01 * f32(vx) + m11 * f32(vy) + m12 * f32(vz));
      const mz = f32(m02 * f32(vx) + m12 * f32(vy) + m22 * f32(vz));
      const massNaive32 = f32(f32(vx) * mx + f32(vy) * my + f32(vz) * mz);

      if (massNaive32 <= 0) {
        nonPositiveNaive32++;
      }

      maxRelMassErrNaive32 = Math.max(maxRelMassErrNaive32, Math.abs(massNaive32 - mass64) / mass64);
    }

    return {
      inertiaRatio: kappa,
      factoredF32MaxRelMassErr: maxRelMassErr32,
      factoredF32MaxRelVecErr: maxRelVecErr32,
      factoredF32NonPositive: nonPositive32,
      assembledMatrixF32MaxRelMassErr: maxRelMassErrNaive32,
      assembledMatrixF32NonPositive: nonPositiveNaive32,
    };
  });
};

/** 4. Long-running resting contact & repeated warm starting (10,000 steps). */
const evalRestingContactWarmStart = () => {
  const steps = 10_000;
  const h = 1 / 240;
  const g = 9.81;
  const m = 1000; // heavy 1000 kg block resting on floor
  const invM = 1 / m;

  const sim = (roundImp32: boolean, roundPos32: boolean) => {
    let y = 0;
    let v = 0;
    let imp = 0;
    let maxPen = 0;
    let maxDrift = 0;

    for (let s = 0; s < steps; s++) {
      v -= g * h;
      // Warm start
      v += imp * invM;
      // 4 solver iterations
      const bias = Math.max(0, -y - 1e-4) * (0.2 / h);

      for (let it = 0; it < 4; it++) {
        const next = Math.max(0, imp + (bias - v) / invM);
        const stored = roundImp32 ? f32(next) : next;
        const delta = stored - imp;
        imp = stored;
        v += delta * invM;
      }

      y = roundPos32 ? f32(y + v * h) : y + v * h;

      if (-y > maxPen) {
        maxPen = -y;
      }

      if (Math.abs(y) > maxDrift) {
        maxDrift = Math.abs(y);
      }
    }

    return { finalY: y, finalV: v, finalImp: imp, maxPen, maxDrift };
  };

  return {
    steps,
    allF64: sim(false, false),
    f32ImpulseF64Pos: sim(true, false),
    f64ImpulseF32Pos: sim(false, true),
    allF32: sim(true, true),
  };
};

/** 5. High mass ratio & long 50-link chain PGS convergence (f64 vs f32 storage). */
const evalHighMassRatioAndChain = () => {
  const solveChain = (links: number, massRatio: number, round32: boolean) => {
    const invM = new Float64Array(links + 1);
    invM[0] = 0; // static anchor

    for (let i = 1; i <= links; i++) {
      const m = i === links ? massRatio : 1;
      invM[i] = round32 ? f32(1 / m) : 1 / m;
    }

    const v = new Float64Array(links + 1);
    const imp = new Float64Array(links);
    const h = 1 / 240;
    const g = 9.81;

    for (let i = 1; i <= links; i++) {
      v[i] = round32 ? f32(-g * h) : -g * h;
    }

    for (let it = 0; it < 60; it++) {
      for (let j = 0; j < links; j++) {
        const eff = invM[j]! + invM[j + 1]!;
        const invEff = round32 ? f32(1 / eff) : 1 / eff;
        const dv = v[j + 1]! - v[j]!;
        const d = round32 ? f32(-dv * invEff) : -dv * invEff;
        imp[j] = round32 ? f32(imp[j]! + d) : imp[j]! + d;
        v[j] = round32 ? f32(v[j]! - d * invM[j]!) : v[j]! - d * invM[j]!;
        v[j + 1] = round32 ? f32(v[j + 1]! + d * invM[j + 1]!) : v[j + 1]! + d * invM[j + 1]!;
      }
    }

    let maxRelVel = 0;

    for (let j = 0; j < links; j++) {
      maxRelVel = Math.max(maxRelVel, Math.abs(v[j + 1]! - v[j]!));
    }

    return { maxResidualRelVel: maxRelVel, tipVelocity: v[links]! };
  };

  return [
    { case: 'chain50_1to1', f64: solveChain(50, 1, false), f32: solveChain(50, 1, true) },
    { case: 'chain50_1to100', f64: solveChain(50, 100, false), f32: solveChain(50, 100, true) },
    { case: 'chain50_1to1000', f64: solveChain(50, 1000, false), f32: solveChain(50, 1000, true) },
    { case: 'chain20_1to10000', f64: solveChain(20, 10000, false), f32: solveChain(20, 10000, true) },
  ];
};

/** 6. Broadphase AABB conservative rounding (naive f32 vs outward 1-ULP f32). */
const evalBroadphaseConservativeRounding = () => {
  const rng = mulberry32(9001);
  const scales = [1, 100, 10_000, 1_000_000];

  return scales.map(worldScale => {
    const trials = 10_000;
    let naiveFalseNegatives = 0;
    let conservativeFalseNegatives = 0;
    let maxConservativeBloatM = 0;

    for (let i = 0; i < trials; i++) {
      // Exact Float64 touching/overlapping bodies tested against stored Float32 BVH bounds.
      // Because Math.fround is monotone, f32-vs-f32 preserves inequality, but an exact f64 query
      // (raycast, swept shape, or f64 body AABB) against a naively rounded f32 BVH node misses
      // whenever aMax rounds down below exact bMin (or aMin rounds up above exact bMax)!
      const boundary = (rng() - 0.5) * 2 * worldScale;
      const ulp = Math.max(1e-7, nextF32Up(Math.abs(boundary) + 1e-12) - f32(Math.abs(boundary)));
      const half = 0.05 + rng() * 0.5;
      const aMin = boundary - 2 * half;
      const aMax = boundary + 0.25 * ulp; // rounds DOWN in naive f32
      const bMin = boundary + 0.1 * ulp; // genuinely overlaps aMax by 0.15 * ulp in f64
      const bMax = boundary + 2 * half;

      // Exact f64 query (bMin..bMax) against naively rounded f32 BVH node (f32(aMin)..f32(aMax))
      const naMax = f32(aMax);

      if (naMax < bMin) {
        naiveFalseNegatives++;
      }

      // Exact f64 query against conservatively rounded outward f32 BVH node
      const caMin = nextF32Down(aMin);
      const caMax = nextF32Up(aMax);

      if (caMax < bMin || bMax < caMin) {
        conservativeFalseNegatives++;
      }

      maxConservativeBloatM = Math.max(maxConservativeBloatM, caMax - aMax, aMin - caMin);
    }

    return {
      worldScaleM: worldScale,
      trials,
      naiveF32FalseNegatives: naiveFalseNegatives,
      conservativeF32FalseNegatives: conservativeFalseNegatives,
      maxConservativeBloatM,
    };
  });
};

/** 7. Degenerate / nearly singular 2x2 block contact matrix conditioning. */
const evalDegenerateConstraints = () => {
  const epsilons = [1e-2, 1e-4, 1e-6, 1e-8, 1e-10];

  return epsilons.map(eps => {
    // Two nearly coincident contact points separated by `eps`
    const m = 1;
    const invI = 3;
    const r1 = 0.5;
    const r2 = 0.5 + eps;
    const k11_64 = m + invI * r1 * r1;
    const k22_64 = m + invI * r2 * r2;
    const k12_64 = m + invI * r1 * r2;
    const det64 = k11_64 * k22_64 - k12_64 * k12_64;

    const k11_32 = f32(k11_64);
    const k22_32 = f32(k22_64);
    const k12_32 = f32(k12_64);
    const det32 = f32(f32(k11_32 * k22_32) - f32(k12_32 * k12_32));

    return {
      pointSeparationM: eps,
      det64,
      det32,
      f32SingularOrNegative: det32 <= 0,
      f32RelDetErr: det64 > 0 ? Math.abs(det32 - det64) / det64 : 0,
    };
  });
};

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
  },
});

const worktreeRoot = resolve(import.meta.dirname, '../../..');

const payload = {
  provenance: collectProvenance(worktreeRoot),
  largeWorldCoords: evalLargeWorldCoords(),
  orientations: evalOrientations(),
  extremeInertiaRatios: evalExtremeInertiaRatios(),
  restingContactWarmStart: evalRestingContactWarmStart(),
  highMassRatioAndChain: evalHighMassRatioAndChain(),
  broadphaseConservativeRounding: evalBroadphaseConservativeRounding(),
  degenerateConstraints: evalDegenerateConstraints(),
};

const outPath = values.out ? resolve(values.out) : resolve(worktreeRoot, '.workspace/physics-modernization-results/precision.json');
writeJsonArtifact(outPath, payload);
console.log(JSON.stringify({ ok: true, outPath }));
