import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import {
  CollisionStage,
  computeShapeConditioning,
  createStrategyDecision,
  selectCollisionStrategy,
} from '../../../packages/exojs-physics/src/3d/CollisionStrategy';
import {
  computeConservativeToi,
  ConservativeAdvancementScratch,
  type SweepMotion,
} from '../../../packages/exojs-physics/src/3d/ConservativeAdvancement';
import { ConvexSatScratch } from '../../../packages/exojs-physics/src/3d/ConvexCache';
import { computeConvexDistance } from '../../../packages/exojs-physics/src/3d/ConvexDistance';
import { convexMetadata, createConvexHull3D } from '../../../packages/exojs-physics/src/3d/ConvexHull3D';
import { evaluateConvexSat } from '../../../packages/exojs-physics/src/3d/ConvexSat';
import {
  ConvexDistanceScratch,
  createSupportShapeDesc,
  DistanceAlgorithm,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  fillSupportTriangle,
  type SupportShapeDesc,
} from '../../../packages/exojs-physics/src/3d/ConvexSupport';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

const ID_Q: Quat = { x: 0, y: 0, z: 0, w: 1 };
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

const makeRng = (seed: number) => {
  let state = seed >>> 0;

  return (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 4294967296;
  };
};

const randQuat = (rng: () => number): Quat => {
  const u1 = rng();
  const u2 = rng() * Math.PI * 2;
  const u3 = rng() * Math.PI * 2;
  const r1 = Math.sqrt(1 - u1);
  const r2 = Math.sqrt(u1);

  return { x: r1 * Math.sin(u2), y: r1 * Math.cos(u2), z: r2 * Math.sin(u3), w: r2 * Math.cos(u3) };
};

const randDir = (rng: () => number): Vec3 => {
  const z = rng() * 2 - 1;
  const phi = rng() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));

  return { x: r * Math.cos(phi), y: r * Math.sin(phi), z };
};

const makeHull = (seed: number, count: number, sx = 1, sy = 1, sz = 1) => {
  const rng = makeRng(seed);
  const pts: Vec3[] = [];

  for (let i = 0; i < count; i++) {
    const d = randDir(rng);
    const rad = 0.7 + 0.3 * rng();
    pts.push({ x: d.x * rad * sx, y: d.y * rad * sy, z: d.z * rad * sz });
  }

  return createConvexHull3D(pts);
};

const median = (vals: number[]): number => {
  const sorted = [...vals].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)]!;
};

const benchGjkVariants = () => {
  const m16 = convexMetadata(makeHull(11, 16));
  const m32 = convexMetadata(makeHull(22, 32));
  const m64 = convexMetadata(makeHull(33, 64));
  const m128 = convexMetadata(makeHull(44, 128));

  const workloads: Array<{
    name: string;
    a: SupportShapeDesc;
    b: SupportShapeDesc;
    satA?: typeof m16;
    satB?: typeof m16;
  }> = [
    {
      name: 'sphere-box',
      a: fillSupportSphere(0.5, createSupportShapeDesc()),
      b: fillSupportBox(0.8, 0.5, 0.6, createSupportShapeDesc()),
    },
    {
      name: 'box-box',
      a: fillSupportBox(0.7, 0.5, 0.4, createSupportShapeDesc()),
      b: fillSupportBox(0.5, 0.8, 0.6, createSupportShapeDesc()),
    },
    {
      name: 'convex16-convex16',
      a: fillSupportConvex(m16, createSupportShapeDesc()),
      b: fillSupportConvex(m16, createSupportShapeDesc()),
      satA: m16,
      satB: m16,
    },
    {
      name: 'convex32-convex32',
      a: fillSupportConvex(m32, createSupportShapeDesc()),
      b: fillSupportConvex(m32, createSupportShapeDesc()),
      satA: m32,
      satB: m32,
    },
    {
      name: 'convex64-convex64',
      a: fillSupportConvex(m64, createSupportShapeDesc()),
      b: fillSupportConvex(m64, createSupportShapeDesc()),
      satA: m64,
      satB: m64,
    },
    {
      name: 'convex128-convex128',
      a: fillSupportConvex(m128, createSupportShapeDesc()),
      b: fillSupportConvex(m128, createSupportShapeDesc()),
      satA: m128,
      satB: m128,
    },
    {
      name: 'convex32-triangle',
      a: fillSupportConvex(m32, createSupportShapeDesc()),
      b: fillSupportTriangle({ x: -2, y: 0, z: -2 }, { x: 2, y: 0, z: -1 }, { x: 0, y: 0, z: 2 }, createSupportShapeDesc()),
    },
  ];

  const count = 400;
  const rng = makeRng(20260417);
  const poses = Array.from({ length: count }, (_, idx) => {
    const dir = randDir(rng);
    const dist = idx % 4 === 0 ? 0.5 + 0.5 * rng() : 1.8 + 2.5 * rng();

    return {
      pA: { x: 0, y: 0, z: 0 },
      qA: randQuat(rng),
      pB: { x: dir.x * dist, y: dir.y * dist, z: dir.z * dist },
      pBWarm: { x: dir.x * (dist - 0.02), y: dir.y * (dist - 0.02), z: dir.z * (dist - 0.02) },
      qB: randQuat(rng),
    };
  });

  const scratch = new ConvexDistanceScratch();
  const satScratch = new ConvexSatScratch();
  const results: Record<string, unknown> = {};

  for (const wl of workloads) {
    const entry: Record<string, unknown> = {};

    const algs: Array<{ key: string; alg: DistanceAlgorithm; fast: boolean }> = [
      { key: 'conventional', alg: DistanceAlgorithm.conventional, fast: false },
      { key: 'signedVolume', alg: DistanceAlgorithm.signedVolume, fast: false },
      { key: 'accelerated', alg: DistanceAlgorithm.accelerated, fast: false },
      ...(wl.name === 'sphere-box' ? [{ key: 'analyticalFastPath', alg: DistanceAlgorithm.auto, fast: true }] : []),
    ];

    for (const { key, alg, fast } of algs) {
      // Warmup
      for (let r = 0; r < 4; r++) {
        for (const p of poses) {
          computeConvexDistance(wl.a, p.pA, p.qA, wl.b, p.pB, p.qB, scratch, { algorithm: alg, useFastPaths: fast });
        }
      }

      const samples: number[] = [];
      let totalIters = 0;
      let totalSupports = 0;
      let totalMomAcc = 0;
      let totalMomRej = 0;
      let totalFallback = 0;
      const repeats = 10;

      for (let round = 0; round < 5; round++) {
        const t0 = performance.now();

        for (let rep = 0; rep < repeats; rep++) {
          for (const p of poses) {
            computeConvexDistance(wl.a, p.pA, p.qA, wl.b, p.pB, p.qB, scratch, { algorithm: alg, useFastPaths: fast });

            if (round === 0 && rep === 0) {
              totalIters += scratch.iterations;
              totalSupports += scratch.supportQueries;
              totalMomAcc += scratch.i[11]!;
              totalMomRej += scratch.i[12]!;
              totalFallback += scratch.usedFallback ? 1 : 0;
            }
          }
        }

        const dtMs = performance.now() - t0;
        samples.push((dtMs * 1e6) / (count * repeats));
      }

      entry[key] = {
        nsPerQuery: Number(median(samples).toFixed(1)),
        meanIterations: Number((totalIters / count).toFixed(2)),
        meanSupports: Number((totalSupports / count).toFixed(2)),
        momentumAccepted: totalMomAcc,
        momentumRejected: totalMomRej,
        fallbacks: totalFallback,
      };
    }

    // Warm-started signed-volume GJK (simulating frame-to-frame coherence)
    const warmDirs = poses.map(p => {
      computeConvexDistance(wl.a, p.pA, p.qA, wl.b, p.pB, p.qB, scratch, {
        algorithm: DistanceAlgorithm.signedVolume,
        useFastPaths: false,
      });

      return {
        dir: { x: scratch.normalWorldX, y: scratch.normalWorldY, z: scratch.normalWorldZ },
        hintA: scratch.hintA,
        hintB: scratch.hintB,
      };
    });

    const warmSamples: number[] = [];
    let warmIters = 0;
    let warmSupports = 0;

    for (let round = 0; round < 5; round++) {
      const t0 = performance.now();

      for (let rep = 0; rep < 10; rep++) {
        for (let i = 0; i < count; i++) {
          const p = poses[i]!;
          const w = warmDirs[i]!;
          computeConvexDistance(wl.a, p.pA, p.qA, wl.b, p.pBWarm, p.qB, scratch, {
            algorithm: DistanceAlgorithm.signedVolume,
            useFastPaths: false,
            warmStartDir: w.dir,
            hintA: w.hintA,
            hintB: w.hintB,
          });

          if (round === 0 && rep === 0) {
            warmIters += scratch.iterations;
            warmSupports += scratch.supportQueries;
          }
        }
      }

      warmSamples.push(((performance.now() - t0) * 1e6) / (count * 10));
    }

    entry['signedVolumeWarm'] = {
      nsPerQuery: Number(median(warmSamples).toFixed(1)),
      meanIterations: Number((warmIters / count).toFixed(2)),
      meanSupports: Number((warmSupports / count).toFixed(2)),
    };

    if (wl.satA && wl.satB) {
      for (let r = 0; r < 3; r++) {
        for (const p of poses) {
          evaluateConvexSat(wl.satA, p.pA, p.qA, wl.satB, p.pB, p.qB, satScratch);
        }
      }

      const satSamples: number[] = [];

      for (let round = 0; round < 5; round++) {
        const t0 = performance.now();

        for (let rep = 0; rep < 10; rep++) {
          for (const p of poses) {
            evaluateConvexSat(wl.satA, p.pA, p.qA, wl.satB, p.pB, p.qB, satScratch);
          }
        }

        satSamples.push(((performance.now() - t0) * 1e6) / (count * 10));
      }

      entry['localSat'] = { nsPerQuery: Number(median(satSamples).toFixed(1)) };
    }

    results[wl.name] = entry;
  }

  return results;
};

const benchConservativeAdvancementAndStrategy = () => {
  const scratch = new ConservativeAdvancementScratch();
  const m32 = convexMetadata(makeHull(55, 32, 0.7, 0.5, 0.6));
  const m16 = convexMetadata(makeHull(66, 16, 0.5, 0.8, 0.4));

  const sSphereA = fillSupportSphere(0.5, createSupportShapeDesc());
  const sSphereB = fillSupportSphere(0.75, createSupportShapeDesc());
  const sRod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
  const sFloor = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
  const sHullA = fillSupportConvex(m32, createSupportShapeDesc());
  const sHullB = fillSupportConvex(m16, createSupportShapeDesc());
  const sTri = fillSupportTriangle({ x: -3, y: 0, z: -3 }, { x: 3, y: 0, z: -3 }, { x: 0, y: 0, z: 3 }, createSupportShapeDesc());
  const qHoriz: Quat = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

  const cases: Array<{
    name: string;
    a: SupportShapeDesc;
    mA: SweepMotion;
    b: SupportShapeDesc;
    mB: SweepMotion;
    dt: number;
  }> = [
    {
      name: 'analyticalSphereSphere',
      a: sSphereA,
      mA: { position: { x: 0, y: 0.6, z: 0 }, rotation: ID_Q, linearVelocity: { x: 20, y: 0, z: 0 }, angularVelocity: ZERO },
      b: sSphereB,
      mB: { position: { x: 5, y: 0, z: 0 }, rotation: ID_Q, linearVelocity: { x: -5, y: 0, z: 0 }, angularVelocity: ZERO },
      dt: 1,
    },
    {
      name: 'spinningRodVsFloor',
      a: sRod,
      mA: { position: { x: 0, y: 1.5, z: 0 }, rotation: qHoriz, linearVelocity: ZERO, angularVelocity: { x: 0, y: 0, z: -2 } },
      b: sFloor,
      mB: { position: ZERO, rotation: ID_Q, linearVelocity: ZERO, angularVelocity: ZERO },
      dt: 1,
    },
    {
      name: 'twoRotatingConvex32vs16',
      a: sHullA,
      mA: {
        position: { x: -2.2, y: 0.1, z: 0 },
        rotation: ID_Q,
        linearVelocity: { x: 8, y: 0.5, z: -0.3 },
        angularVelocity: { x: 1.5, y: -2, z: 1 },
      },
      b: sHullB,
      mB: {
        position: { x: 2.1, y: -0.2, z: 0.1 },
        rotation: ID_Q,
        linearVelocity: { x: -6, y: 0.2, z: 0.4 },
        angularVelocity: { x: -1, y: 1.8, z: -0.7 },
      },
      dt: 0.5,
    },
    {
      name: 'rotatingConvex32VsTriangle',
      a: sHullA,
      mA: {
        position: { x: 0, y: 2.5, z: 0 },
        rotation: ID_Q,
        linearVelocity: { x: 0, y: -10, z: 0 },
        angularVelocity: { x: 3, y: 2, z: -1 },
      },
      b: sTri,
      mB: { position: ZERO, rotation: ID_Q, linearVelocity: ZERO, angularVelocity: ZERO },
      dt: 0.5,
    },
  ];

  const caResults: Record<string, unknown> = {};

  for (const tc of cases) {
    for (let w = 0; w < 200; w++) {
      computeConservativeToi(tc.a, tc.mA, tc.b, tc.mB, { dt: tc.dt, impactTolerance: 1e-5 }, scratch);
    }

    const samples: number[] = [];
    const iters = 2000;

    for (let r = 0; r < 5; r++) {
      const t0 = performance.now();

      for (let i = 0; i < iters; i++) {
        computeConservativeToi(tc.a, tc.mA, tc.b, tc.mB, { dt: tc.dt, impactTolerance: 1e-5 }, scratch);
      }

      samples.push(((performance.now() - t0) * 1e6) / iters);
    }

    caResults[tc.name] = {
      nsPerQuery: Number(median(samples).toFixed(1)),
      status: scratch.status,
      toi: Number(scratch.toi.toFixed(6)),
      iterations: scratch.iterations,
      distanceQueries: scratch.distanceQueries,
      usedAnalyticalFastPath: scratch.usedAnalyticalFastPath,
    };
  }

  // Strategy selector throughput
  const condA = computeShapeConditioning(sHullA);
  const condB = computeShapeConditioning(sHullB);
  const decision = createStrategyDecision();
  const stratSamples: number[] = [];
  let sweptCount = 0;

  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();

    for (let i = 0; i < 50000; i++) {
      selectCollisionStrategy(
        {
          dt: 1 / 60,
          sweptBoundsOverlap: (i & 7) !== 0,
          relativeLinearTravel: (i % 10) * 0.15,
          angularTravelA: (i % 5) * 0.08,
          angularTravelB: 0,
          currentSeparation: (i % 4) * 0.1,
          hasCachedSeparatingAxis: (i & 1) === 0,
          cachedAxisClosingTravel: (i % 6) * 0.05,
          shapeA: condA,
          shapeB: condB,
          motionUncertainty: 0,
          constraintCoupled: (i & 15) === 0,
        },
        decision,
      );

      if (r === 0 && decision.stage === CollisionStage.sweptToi) {
        sweptCount++;
      }
    }

    stratSamples.push(((performance.now() - t0) * 1e6) / 50000);
  }

  return {
    conservativeAdvancement: caResults,
    strategySelection: {
      nsPerDecision: Number(median(stratSamples).toFixed(1)),
      sweptFraction: Number((sweptCount / 50000).toFixed(3)),
    },
  };
};

const benchShapeCastModule = async (modulePath: string) => {
  const mod = (await import(pathToFileURL(modulePath).href)) as {
    PhysicsWorld3D: typeof import('../../../packages/exojs-physics/src/3d').PhysicsWorld3D;
    PhysicsBody3D: typeof import('../../../packages/exojs-physics/src/3d').PhysicsBody3D;
    CharacterController3D: typeof import('../../../packages/exojs-physics/src/3d').CharacterController3D;
    BoxShape3D: typeof import('../../../packages/exojs-physics/src/3d').BoxShape3D;
    SphereShape3D: typeof import('../../../packages/exojs-physics/src/3d').SphereShape3D;
    CapsuleShape3D: typeof import('../../../packages/exojs-physics/src/3d').CapsuleShape3D;
    createConvexHull3D: typeof import('../../../packages/exojs-physics/src/3d').createConvexHull3D;
    createTriangleMesh3D: typeof import('../../../packages/exojs-physics/src/3d').createTriangleMesh3D;
    createHeightfield3D: typeof import('../../../packages/exojs-physics/src/3d').createHeightfield3D;
  };

  const makeDistHull = (seed: number, count: number) => {
    const rng = makeRng(seed);
    const pts: Vec3[] = [];

    for (let i = 0; i < count; i++) {
      const d = randDir(rng);
      const rad = 0.65 + 0.35 * rng();
      pts.push({ x: d.x * rad, y: d.y * rad, z: d.z * rad });
    }

    return mod.createConvexHull3D(pts);
  };

  const hull16 = makeDistHull(101, 16);
  const hull32 = makeDistHull(202, 32);
  const sSphere = new mod.SphereShape3D(0.4);
  const sBox = new mod.BoxShape3D({ x: 0.6, y: 0.5, z: 0.7 });
  const sCap = new mod.CapsuleShape3D(0.3, 0.5);

  const measure = (iters: number, fn: () => number): { usPerOp: number; checksum: number } => {
    for (let w = 0; w < Math.max(20, Math.floor(iters / 10)); w++) {
      fn();
    }

    const samples: number[] = [];
    let sum = 0;

    for (let r = 0; r < 5; r++) {
      const t0 = performance.now();

      for (let i = 0; i < iters; i++) {
        sum += fn();
      }

      samples.push(((performance.now() - t0) * 1000) / iters);
    }

    return { usPerOp: Number(median(samples).toFixed(3)), checksum: Number(sum.toFixed(4)) };
  };

  // 1. Primitive casts (sphere + capsule vs sphere + box + capsule)
  const wPrim = new mod.PhysicsWorld3D();
  wPrim.add(new mod.PhysicsBody3D({ type: 'static', shape: sSphere, position: { x: 4, y: 0.2, z: 0 } }));
  wPrim.add(new mod.PhysicsBody3D({ type: 'static', shape: sBox, position: { x: 4, y: 3, z: 0 } }));
  wPrim.add(new mod.PhysicsBody3D({ type: 'static', shape: sCap, position: { x: 4, y: -3, z: 0 } }));
  const primHit = measure(3000, () => {
    const h1 = wPrim.castShape({ shape: sSphere, position: { x: 0, y: 0.1, z: 0 } }, { x: 8, y: 0, z: 0 });
    const h2 = wPrim.castShape({ shape: sCap, position: { x: 0, y: 3, z: 0 } }, { x: 8, y: 0, z: 0 });
    const h3 = wPrim.castShape({ shape: sSphere, position: { x: 0, y: -3, z: 0 } }, { x: 8, y: 0, z: 0 });

    return (h1?.fraction ?? 0) + (h2?.fraction ?? 0) + (h3?.fraction ?? 0);
  });

  // 2. Convex hull casts (32v hull vs 16v & 32v hulls)
  const wConv = new mod.PhysicsWorld3D();
  wConv.add(new mod.PhysicsBody3D({ type: 'static', shape: hull16, position: { x: 3.5, y: 0.1, z: -0.1 } }));
  wConv.add(new mod.PhysicsBody3D({ type: 'static', shape: hull32, position: { x: 6, y: -0.2, z: 0.2 } }));
  const qTilt: Quat = { x: 0.2, y: 0.3, z: -0.1, w: Math.sqrt(1 - 0.14) };
  const convHit = measure(1500, () => {
    const h = wConv.castShape({ shape: hull32, position: { x: 0, y: 0, z: 0 }, rotation: qTilt }, { x: 8, y: 0.2, z: -0.1 });

    return h?.fraction ?? 0;
  });

  // 3. Casts across complex static terrain (8x8 grid = 128 triangles)
  const wMesh = new mod.PhysicsWorld3D();
  const cols = 9;
  const rows = 9;
  const heights = new Float64Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      heights[r * cols + c] = 0.25 * Math.sin(c * 0.7) * Math.cos(r * 0.6);
    }
  }

  wMesh.add(
    new mod.PhysicsBody3D({
      type: 'static',
      shape: mod.createHeightfield3D({ columns: cols, rows, heights }),
      position: { x: -4, y: 0, z: -4 },
    }),
  );
  const meshHit = measure(800, () => {
    const h1 = wMesh.castShape({ shape: hull32, position: { x: 0, y: 3, z: 0 }, rotation: qTilt }, { x: 0, y: -6, z: 0 });
    const h2 = wMesh.castShape({ shape: sCap, position: { x: -2, y: 2.5, z: 1 } }, { x: 4, y: -4, z: -2 });

    return (h1?.fraction ?? 0) + (h2?.fraction ?? 0);
  });

  // 4. Repeated controller-like casts
  const wCtrl = new mod.PhysicsWorld3D();
  wCtrl.add(
    new mod.PhysicsBody3D({ type: 'static', shape: new mod.BoxShape3D({ x: 20, y: 0.5, z: 20 }), position: { x: 0, y: -0.5, z: 0 } }),
  );
  wCtrl.add(new mod.PhysicsBody3D({ type: 'static', shape: hull16, position: { x: 2, y: 0.7, z: 0 } }));
  wCtrl.add(new mod.PhysicsBody3D({ type: 'static', shape: sBox, position: { x: 0, y: 0.5, z: 2 } }));
  const ctrl = new mod.CharacterController3D(wCtrl, { radius: 0.3, halfHeight: 0.5, position: { x: -2, y: 1, z: 0 } });
  const ctrlBench = measure(500, () => {
    ctrl.teleport({ x: -2, y: 1, z: 0 });
    ctrl.move({ x: 0, y: -0.5, z: 0 }, 1 / 60);
    ctrl.move({ x: 0.15, y: -0.01, z: 0.05 }, 1 / 60);
    ctrl.move({ x: 0.15, y: -0.01, z: 0.05 }, 1 / 60);

    return ctrl.position.x + ctrl.position.y;
  });

  // 5. Near-grazing casts (both miss and hit)
  const wGraze = new mod.PhysicsWorld3D();
  wGraze.add(new mod.PhysicsBody3D({ type: 'static', shape: hull32, position: { x: 3, y: 0, z: 0 } }));
  const grazeBench = measure(1500, () => {
    const h1 = wGraze.castShape({ shape: hull16, position: { x: 0, y: 1.95, z: 0 } }, { x: 6, y: 0, z: 0 });
    const h2 = wGraze.castShape({ shape: sSphere, position: { x: 0, y: 1.39, z: 0 } }, { x: 6, y: 0, z: 0 });

    return (h1?.fraction ?? 1) + (h2?.fraction ?? 1);
  });

  // 6. Initially overlapping casts
  const wOverlap = new mod.PhysicsWorld3D();
  wOverlap.add(new mod.PhysicsBody3D({ type: 'static', shape: hull32, position: { x: 0, y: 0, z: 0 } }));
  wOverlap.add(new mod.PhysicsBody3D({ type: 'static', shape: sSphere, position: { x: 5, y: 0, z: 0 } }));
  const overlapBench = measure(2000, () => {
    const h1 = wOverlap.castShape({ shape: hull16, position: { x: 0.25, y: 0, z: 0 } }, { x: -1, y: 0, z: 0 });
    const h2 = wOverlap.castShape({ shape: sSphere, position: { x: 5.2, y: 0, z: 0 } }, { x: 1, y: 0, z: 0 });

    return (h1?.depth ?? 0) + (h2?.depth ?? 0);
  });

  return {
    primitive3Casts: primHit,
    convexHull32vs16: convHit,
    terrainHeightfield2Casts: meshHit,
    controllerMove3Steps: ctrlBench,
    nearGrazing2Casts: grazeBench,
    initialOverlap2Casts: overlapBench,
  };
};

const main = async (): Promise<void> => {
  const mode = process.argv[2] ?? 'all';

  if (mode === 'gjk') {
    console.log(JSON.stringify(benchGjkVariants(), null, 2));

    return;
  }

  if (mode === 'ca') {
    console.log(JSON.stringify(benchConservativeAdvancementAndStrategy(), null, 2));

    return;
  }

  if (mode === 'cast') {
    const modPath = process.argv[3];

    if (!modPath) {
      throw new Error('Pass path to dist/esm/physics/3d/index.js as argv[3]');
    }

    console.log(JSON.stringify(await benchShapeCastModule(modPath), null, 2));

    return;
  }

  console.log(
    JSON.stringify(
      {
        gjk: benchGjkVariants(),
        ...benchConservativeAdvancementAndStrategy(),
      },
      null,
      2,
    ),
  );
};

await main();
