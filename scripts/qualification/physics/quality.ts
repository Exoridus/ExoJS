import type { QuaternionLike, Vector3Like } from '@codexo/exojs/spatial';

import { createRagdoll } from '../../../examples/shared/ragdoll.ts';
import type { Physics2DModule, Physics3DModule } from './scenarios.ts';

const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });

const rotateVec = (v: Vector3Like, q: QuaternionLike): Vector3Like => {
  const x = 2 * (q.y * v.z - q.z * v.y);
  const y = 2 * (q.z * v.x - q.x * v.z);
  const z = 2 * (q.x * v.y - q.y * v.x);

  return {
    x: v.x + q.w * x + q.y * z - q.z * y,
    y: v.y + q.w * y + q.z * x - q.x * z,
    z: v.z + q.w * z + q.x * y - q.y * x,
  };
};

const invRotateVec = (v: Vector3Like, q: QuaternionLike): Vector3Like => rotateVec(v, { x: -q.x, y: -q.y, z: -q.z, w: q.w });

const worldAnchor = (body: { position: Vector3Like; rotation: QuaternionLike }, localAnchor: Vector3Like): Vector3Like => {
  const r = rotateVec(localAnchor, body.rotation);

  return { x: body.position.x + r.x, y: body.position.y + r.y, z: body.position.z + r.z };
};

const dist3 = (a: Vector3Like, b: Vector3Like): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

const bodyKineticEnergy3D = (body: {
  type: string;
  mass: number;
  inertia?: Vector3Like;
  rotation: QuaternionLike;
  linearVelocity: Vector3Like;
  angularVelocity: Vector3Like;
}): number => {
  if (body.type !== 'dynamic') {
    return 0;
  }

  const lv = body.linearVelocity;
  const av = body.angularVelocity;
  const lin = 0.5 * body.mass * (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z);

  if (!body.inertia) {
    return lin;
  }

  // Project world angular velocity into body principal frame before weighting by principal inertia.
  const wLocal = invRotateVec(av, body.rotation);
  const rot = 0.5 * (body.inertia.x * wLocal.x * wLocal.x + body.inertia.y * wLocal.y * wLocal.y + body.inertia.z * wLocal.z * wLocal.z);

  return lin + rot;
};

const bodyAngularMomentumWorld = (body: { inertia: Vector3Like; rotation: QuaternionLike; angularVelocity: Vector3Like }): Vector3Like => {
  const wLocal = invRotateVec(body.angularVelocity, body.rotation);
  const lLocal = { x: body.inertia.x * wLocal.x, y: body.inertia.y * wLocal.y, z: body.inertia.z * wLocal.z };

  return rotateVec(lLocal, body.rotation);
};

export interface QualitySuiteReport {
  readonly d1Regressions: {
    readonly ballChain: { maxAnchorErrM: number; rmsAnchorErrM: number; peakKeJ: number; passed: boolean };
    readonly fixedChain: { maxAnchorErrM: number; rmsAnchorErrM: number; peakKeJ: number; passed: boolean };
    readonly floorFixedContact: { maxAnchorErrM: number; peakKeJ: number; passed: boolean };
    readonly ragdollAnchoredHead: { maxAnchorErrM: number; peakKeJ: number; passed: boolean };
    readonly ragdollZeroGHead: { maxAnchorErrM: number; peakKeJ: number; passed: boolean };
  };
  readonly d2Regressions: {
    readonly anisotropicDynamicHinge: { maxOffAxisTiltRad: number; peakKeJ: number; passed: boolean };
    readonly anisotropicStaticHinge: { maxOffAxisTiltRad: number; peakKeJ: number; passed: boolean };
  };
  readonly d3SagittaBaseline: {
    readonly maxAnchorErrM: number;
    readonly leakedAngularSpeedRadS: number;
    readonly theoreticalSagittaM: number;
  };
  readonly m2GyroscopicBaseline: {
    readonly needleEnergyRatio: number;
    readonly needleInitialKeJ: number;
    readonly needlePeakKeJ: number;
    readonly freeTriaxialRelMomErr: number;
    readonly freeTriaxialRelKeErr: number;
    readonly dzhanibekovFlipped: boolean;
    readonly dzhanibekovMaxWyChange: number;
  };
  readonly m3TangentialSwingBaseline: {
    readonly alignedStep1SwingRad: number;
    readonly perturbedStep1SwingRad: number;
    readonly swingCapRad: number;
  };
  readonly m4RagdollDriftAndSleepBaseline: {
    readonly release: {
      readonly steps: number;
      readonly finalActiveCount: number;
      readonly leftDrift10To20Mm: number;
      readonly leftDrift20To30Mm: number;
      readonly rightDrift20To30Mm: number;
      readonly finalKeJ: number;
      readonly maxPenetrationMm: number;
      readonly maxAnchorErrMm: number;
    };
    readonly impact: {
      readonly steps: number;
      readonly finalActiveCount: number;
      readonly leftDrift20To30Mm: number;
      readonly finalKeJ: number;
      readonly maxPenetrationMm: number;
    };
  };
  readonly contactStability3D: {
    readonly stack10MaxPenetrationMm: number;
    readonly stack10TopHorizontalDriftMm: number;
    readonly stack10SettledSleepingCount: number;
    readonly stack10FinalKeJ: number;
  };
  readonly conservation3D: {
    readonly elasticCollisionLinMomRelErr: number;
    readonly elasticCollisionAngMomErr: number;
    readonly elasticCollisionKeRelErr: number;
  };
  readonly tunneling3D: {
    readonly discreteTunneled: boolean;
    readonly ccdStaticTunneled: boolean;
  };
  readonly determinismAndFiniteness: {
    readonly pileBitwiseDeterministic: boolean;
    readonly ragdollBitwiseDeterministic: boolean;
    readonly allFinite: boolean;
  };
  readonly quality2D: {
    readonly stack5MaxDriftPx: number;
    readonly stack5SleepingCount: number;
    readonly chainMaxAnchorErrPx: number;
    readonly allFinite: boolean;
  };
}

export const runQualitySuite = (
  mod3d: Physics3DModule,
  mod2d: Physics2DModule,
  quality: 'precision' | 'balanced' | 'performance' = 'precision',
): QualitySuiteReport => {
  const { PhysicsWorld3D, ConeTwistJoint3D, PhysicsBody3D, RevoluteJoint3D, SphericalJoint3D, WeldJoint3D } = mod3d;
  const { PhysicsWorld, PhysicsBody, BoxShape, RevoluteJoint } = mod2d;

  // --- Multi-joint chain (ball & fixed) ---
  const runD1Chain = (j2Type: 'ball' | 'fixed') => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 24 });
    const shape = { type: 'sphere', radius: 0.25 } as const;
    const a = world.add(new PhysicsBody3D({ type: 'static', shape, position: v3(0, 0, 0) }));
    const b = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 0.5, 0) }));
    const c = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 1.5, 0) }));
    world.addJoint(
      new ConeTwistJoint3D({
        a,
        b,
        anchorA: v3(0, 0, 0),
        anchorB: v3(0, -0.5, 0),
        axis: v3(0, 1, 0),
        swing: 0.6,
        min: -0.5,
        max: 0.5,
      }),
    );
    const Neighbor = j2Type === 'ball' ? SphericalJoint3D : WeldJoint3D;
    world.addJoint(
      new Neighbor({
        a: b,
        b: c,
        anchorA: v3(0, 0.5, 0),
        anchorB: v3(0, -0.5, 0),
      }),
    );
    // Violate J1 swing by 0.5 rad (total 1.1 rad) while preserving coincident anchors initially
    const angle = 1.1;
    const q = { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) };
    const rB = rotateVec(v3(0, 0.5, 0), q);
    b.teleport(rB, q);
    const j2Pos = worldAnchor(b, v3(0, 0.5, 0));
    c.teleport({ x: j2Pos.x, y: j2Pos.y + 0.5, z: j2Pos.z }, { x: 0, y: 0, z: 0, w: 1 });

    let maxErr = 0;
    let sumSq = 0;
    let peakKe = 0;

    for (let i = 0; i < 120; i++) {
      world.step(1 / 60);
      const p1 = worldAnchor(b, v3(0, 0.5, 0));
      const p2 = worldAnchor(c, v3(0, -0.5, 0));
      const err = dist3(p1, p2);

      if (err > maxErr) {
        maxErr = err;
      }

      sumSq += err * err;
      const ke =
        bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]) +
        bodyKineticEnergy3D(c as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);

      if (ke > peakKe) {
        peakKe = ke;
      }
    }

    world.destroy();

    return {
      maxAnchorErrM: maxErr,
      rmsAnchorErrM: Math.sqrt(sumSq / 120),
      peakKeJ: peakKe,
      passed: j2Type === 'ball' ? maxErr < 0.015 && peakKe < 0.5 : maxErr < 0.05 && peakKe < 12,
    };
  };

  // --- Floor contact + fixed joint ---
  const runD1FloorFixed = () => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 12 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(5, 0.5, 5) }, position: v3(0, -0.5, 0) }));
    const shape = { type: 'box', halfExtents: v3(0.5, 0.5, 0.5) } as const;
    const b = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 0.42, 0) })); // 8 cm floor penetration
    const c = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 1.42, 0) }));
    world.addJoint(new WeldJoint3D({ a: b, b: c, anchorA: v3(0, 0.5, 0), anchorB: v3(0, -0.5, 0) }));

    let maxErr = 0;
    let peakKe = 0;

    for (let i = 0; i < 60; i++) {
      world.step(1 / 60);
      const err = dist3(worldAnchor(b, v3(0, 0.5, 0)), worldAnchor(c, v3(0, -0.5, 0)));

      if (err > maxErr) {
        maxErr = err;
      }

      const ke =
        bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]) +
        bodyKineticEnergy3D(c as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);

      if (ke > peakKe) {
        peakKe = ke;
      }
    }

    world.destroy();

    return { maxAnchorErrM: maxErr, peakKeJ: peakKe, passed: maxErr < 1e-3 && peakKe < 0.05 };
  };

  // --- Full ragdoll zero-g head limit recovery ---
  const runD1RagdollHead = (keepPivot: boolean) => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 12 });
    const doll = createRagdoll(world, 0, mod3d);
    // Rotate head past its cone limit around X
    const angle = 1.2;
    const rotation = { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) };
    // Rotating about the head center also pulls the neck anchors apart. Preserve that separate stress case.
    const headAnchor = v3(0, 1.565 - 1.69);
    const offset = rotateVec(headAnchor, rotation);
    doll.head.teleport(keepPivot ? v3(0, 1.565 - offset.y, -offset.z) : doll.head.position, rotation);
    let maxAnc = 0;
    let peakKe = 0;
    const pelvis = doll.bodies[0]!;
    const torso = doll.bodies[1]!;

    for (let i = 0; i < 60; i++) {
      world.step(1 / 60);
      const err = keepPivot
        ? dist3(worldAnchor(doll.bodies[2]!, v3(0, 1.565 - 1.515)), worldAnchor(doll.head, headAnchor))
        : dist3(worldAnchor(pelvis, v3(0, 0.1, 0)), worldAnchor(torso, v3(0, -0.215, 0)));

      if (err > maxAnc) {
        maxAnc = err;
      }

      let ke = 0;

      for (const body of doll.bodies) {
        ke += bodyKineticEnergy3D(body as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);
      }

      if (ke > peakKe) {
        peakKe = ke;
      }
    }

    world.destroy();

    return { maxAnchorErrM: maxAnc, peakKeJ: peakKe, passed: maxAnc < 0.003 && peakKe < 0.05 };
  };

  // --- Anisotropic misaligned hinge ---
  const runD2AnisoHinge = (staticBase: boolean) => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 24 });
    const shape = { type: 'box', halfExtents: v3(1, 0.05, 0.05) } as const;
    const tilt = Math.PI / 4;
    const qBase = { x: 0, y: Math.sin(tilt / 2), z: 0, w: Math.cos(tilt / 2) };
    const a = world.add(
      new PhysicsBody3D({
        type: staticBase ? 'static' : 'dynamic',
        shape,
        mass: 1,
        position: v3(0, 0, 0),
        rotation: qBase,
      }),
    );
    const b = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 0, 0), rotation: qBase }));
    world.addJoint(
      new RevoluteJoint3D({
        a,
        b,
        axis: v3(0, 0, 1),
        min: -0.5,
        max: 0.5,
      }),
    );
    // Violate hinge limit by 0.5 rad about world Z (which is local axis rotated by qBase)
    const worldZ = rotateVec(v3(0, 0, 1), qBase);
    const over = 1;
    const s = Math.sin(over / 2);
    const dq = { x: worldZ.x * s, y: worldZ.y * s, z: worldZ.z * s, w: Math.cos(over / 2) };
    // Multiply dq * qBase
    const qViolated = {
      x: dq.w * qBase.x + dq.x * qBase.w + dq.y * qBase.z - dq.z * qBase.y,
      y: dq.w * qBase.y + dq.y * qBase.w + dq.z * qBase.x - dq.x * qBase.z,
      z: dq.w * qBase.z + dq.z * qBase.w + dq.x * qBase.y - dq.y * qBase.x,
      w: dq.w * qBase.w - (dq.x * qBase.x + dq.y * qBase.y + dq.z * qBase.z),
    };
    b.teleport(v3(0, 0, 0), qViolated);

    let maxTilt = 0;
    let peakKe = 0;

    for (let i = 0; i < 120; i++) {
      world.step(1 / 60);
      const axisA = rotateVec(v3(0, 0, 1), a.rotation);
      const axisB = rotateVec(v3(0, 0, 1), b.rotation);
      const c = Math.max(-1, Math.min(1, axisA.x * axisB.x + axisA.y * axisB.y + axisA.z * axisB.z));
      const offAxis = Math.acos(c);

      if (offAxis > maxTilt) {
        maxTilt = offAxis;
      }

      const ke =
        bodyKineticEnergy3D(a as unknown as Parameters<typeof bodyKineticEnergy3D>[0]) +
        bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);

      if (ke > peakKe) {
        peakKe = ke;
      }
    }

    world.destroy();

    return { maxOffAxisTiltRad: maxTilt, peakKeJ: peakKe, passed: staticBase ? maxTilt < 0.05 : maxTilt < 0.005 && peakKe < 0.005 };
  };

  // --- Single offset joint finite-rotation sagitta ---
  const runD3Sagitta = () => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 24 });
    const shape = { type: 'sphere', radius: 0.25 } as const;
    const a = world.add(new PhysicsBody3D({ type: 'static', shape, position: v3(0, 0, 0) }));
    const b = world.add(new PhysicsBody3D({ shape, mass: 1, position: v3(0, 0.5, 0) }));
    world.addJoint(
      new ConeTwistJoint3D({
        a,
        b,
        anchorA: v3(0, 0, 0),
        anchorB: v3(0, -0.5, 0),
        axis: v3(0, 1, 0),
        swing: 0.6,
        min: -0.5,
        max: 0.5,
      }),
    );
    const angle = 1.1;
    const q = { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) };
    b.teleport(rotateVec(v3(0, 0.5, 0), q), q);

    let maxErr = 0;
    let maxW = 0;

    for (let i = 0; i < 120; i++) {
      world.step(1 / 60);
      const err = dist3(v3(0, 0, 0), worldAnchor(b, v3(0, -0.5, 0)));

      if (err > maxErr) {
        maxErr = err;
      }

      const w = Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z);

      if (w > maxW) {
        maxW = w;
      }
    }

    world.destroy();
    const h = 1 / 240;
    const dTheta = Math.min(10, (0.22 * 0.5) / h) * h;

    return {
      maxAnchorErrM: maxErr,
      leakedAngularSpeedRadS: maxW,
      theoreticalSagittaM: 0.5 * 0.5 * dTheta * dTheta,
    };
  };

  // --- Gyroscopic integration ---
  const runM2Baseline = () => {
    // 1. Anisotropic needle with hinge
    const wNeedle = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 24, substeps: 4 });
    const needleShape = { type: 'capsule', radius: 0.001, halfHeight: 1 } as const;
    const base = wNeedle.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.1 } }));
    const needle = wNeedle.add(
      new PhysicsBody3D({
        shape: needleShape,
        mass: 1,
        position: v3(0, 0, 0),
        rotation: { x: 0, y: 0, z: Math.sin(0.3 / 2), w: Math.cos(0.3 / 2) },
        angularVelocity: v3(2, 5, 1),
      }),
    );
    wNeedle.addJoint(new RevoluteJoint3D({ a: base, b: needle, axis: v3(0, 0, 1) }));
    wNeedle.step(1 / 60); // project onto hinge
    const ke0 = Math.max(1e-12, bodyKineticEnergy3D(needle as unknown as Parameters<typeof bodyKineticEnergy3D>[0]));
    let peakKe = ke0;

    for (let i = 0; i < 180; i++) {
      wNeedle.step(1 / 60);
      const ke = bodyKineticEnergy3D(needle as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);

      if (ke > peakKe) {
        peakKe = ke;
      }
    }

    wNeedle.destroy();

    // 2. Free triaxial rigid body (Dzhanibekov intermediate-axis test)
    const wFree = new PhysicsWorld3D({ quality, gravity: v3(), substeps: 4 });
    const box = wFree.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v3(0.15, 0.5, 1.2) },
        mass: 1,
        angularVelocity: v3(0.05, 10, 0.05), // spinning near intermediate Y axis
      }),
    );
    const boxAny = box as unknown as {
      type: string;
      mass: number;
      inertia: Vector3Like;
      rotation: QuaternionLike;
      linearVelocity: Vector3Like;
      angularVelocity: Vector3Like;
    };
    const l0 = bodyAngularMomentumWorld(boxAny);
    const l0Mag = Math.hypot(l0.x, l0.y, l0.z);
    const freeKe0 = bodyKineticEnergy3D(boxAny);
    let maxRelMomErr = 0;
    let maxRelKeErr = 0;
    let minWyLocal = 10;

    for (let i = 0; i < 300; i++) {
      wFree.step(1 / 60);
      const l = bodyAngularMomentumWorld(boxAny);
      const relMom = Math.hypot(l.x - l0.x, l.y - l0.y, l.z - l0.z) / l0Mag;
      const relKe = Math.abs(bodyKineticEnergy3D(boxAny) - freeKe0) / freeKe0;

      if (relMom > maxRelMomErr) {
        maxRelMomErr = relMom;
      }

      if (relKe > maxRelKeErr) {
        maxRelKeErr = relKe;
      }

      const wLocal = invRotateVec(box.angularVelocity, box.rotation);

      if (wLocal.y < minWyLocal) {
        minWyLocal = wLocal.y;
      }
    }

    wFree.destroy();

    return {
      needleEnergyRatio: peakKe / ke0,
      needleInitialKeJ: ke0,
      needlePeakKeJ: peakKe,
      freeTriaxialRelMomErr: maxRelMomErr,
      freeTriaxialRelKeErr: maxRelKeErr,
      dzhanibekovFlipped: minWyLocal < -5,
      dzhanibekovMaxWyChange: 10 - minWyLocal,
    };
  };

  // --- Tangential swing ---
  const runM3Baseline = () => {
    const probe = (initAngle: number) => {
      const world = new PhysicsWorld3D({ quality, gravity: v3() });
      const a = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 1 } }));
      const b = world.add(new PhysicsBody3D({ shape: { type: 'sphere', radius: 1 } }));
      world.addJoint(new ConeTwistJoint3D({ a, b, axis: v3(0, 0, 1), swing: 0.6, min: -0.35, max: 0.8 }));
      b.teleport(v3(), { x: Math.sin(initAngle / 2), y: 0, z: 0, w: Math.cos(initAngle / 2) });
      b.setVelocity(v3(), v3(0, 600, 0));
      world.step(1 / 60);
      const swing = 2 * Math.asin(Math.min(1, Math.hypot(b.rotation.x, b.rotation.y)));
      world.destroy();

      return swing;
    };

    return {
      alignedStep1SwingRad: probe(0),
      perturbedStep1SwingRad: probe(1e-9),
      swingCapRad: 0.6,
    };
  };

  // --- Two-ragdoll drift and sleep convergence over 30 seconds ---
  const runM4 = (withImpact: boolean) => {
    const world = new PhysicsWorld3D({ quality, iterations: 24, substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(100, 0.25, 100) }, position: v3(0, -0.25, 0) }));
    const left = createRagdoll(world, -0.85, mod3d);
    const right = createRagdoll(world, 0.85, mod3d);

    if (withImpact) {
      left.torso.applyImpulse(v3(40, 20, 0));
      right.torso.applyImpulse(v3(-40, 20, 0));
    }

    const comX = (bodies: typeof left.bodies) => {
      let mx = 0;
      let m = 0;

      for (const b of bodies) {
        mx += b.mass * b.position.x;
        m += b.mass;
      }

      return mx / m;
    };

    let leftX10 = 0;
    let leftX20 = 0;
    let rightX20 = 0;
    let maxDepthLast600 = 0;
    let maxAnchorLast600 = 0;

    for (let step = 1; step <= 1800; step++) {
      world.step(1 / 60);

      if (step === 600) {
        leftX10 = comX(left.bodies);
      } else if (step === 1200) {
        leftX20 = comX(left.bodies);
        rightX20 = comX(right.bodies);
      }

      if (step > 1200) {
        world.forEachContact((_a, _b, _p, _n, depth) => {
          if (depth > maxDepthLast600) {
            maxDepthLast600 = depth;
          }
        });
        const pelvis = left.bodies[0]!;
        const torso = left.bodies[1]!;
        const err = dist3(worldAnchor(pelvis, v3(0, 0.1, 0)), worldAnchor(torso, v3(0, -0.215, 0)));

        if (err > maxAnchorLast600) {
          maxAnchorLast600 = err;
        }
      }
    }

    const leftX30 = comX(left.bodies);
    const rightX30 = comX(right.bodies);
    let finalKe = 0;

    for (const b of [...left.bodies, ...right.bodies]) {
      finalKe += bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);
    }

    const activeCount = world.activeCount;
    world.destroy();

    return {
      steps: 1800,
      finalActiveCount: activeCount,
      leftDrift10To20Mm: (leftX20 - leftX10) * 1000,
      leftDrift20To30Mm: (leftX30 - leftX20) * 1000,
      rightDrift20To30Mm: (rightX30 - rightX20) * 1000,
      finalKeJ: finalKe,
      maxPenetrationMm: maxDepthLast600 * 1000,
      maxAnchorErrMm: maxAnchorLast600 * 1000,
    };
  };

  // --- Contact stability: 10-box 3D stack with sleeping enabled ---
  const runStack10Stability = () => {
    const world = new PhysicsWorld3D({ quality, iterations: 10, substeps: 4, sleepTime: 0.5 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(20, 0.5, 20) }, position: v3(0, -0.5, 0) }));
    const boxes = [];

    for (let i = 0; i < 10; i++) {
      boxes.push(
        world.add(
          new PhysicsBody3D({
            shape: { type: 'box', halfExtents: v3(0.5, 0.5, 0.5) },
            position: v3(0, 0.5 + i * 1.0005, 0),
            mass: 1,
            friction: 0.6,
          }),
        ),
      );
    }

    let maxPen = 0;

    for (let i = 0; i < 360; i++) {
      world.step(1 / 60);

      if (i > 120) {
        world.forEachContact((_a, _b, _p, _n, depth) => {
          if (depth > maxPen) {
            maxPen = depth;
          }
        });
      }
    }

    const top = boxes[9]!;
    const drift = Math.hypot(top.position.x, top.position.z);
    const sleeping = boxes.filter(b => b.sleeping).length;
    let ke = 0;

    for (const b of boxes) {
      ke += bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);
    }

    world.destroy();

    return {
      stack10MaxPenetrationMm: maxPen * 1000,
      stack10TopHorizontalDriftMm: drift * 1000,
      stack10SettledSleepingCount: sleeping,
      stack10FinalKeJ: ke,
    };
  };

  // --- Conservation: Gravity-free elastic 2-sphere collision ---
  const runConservation = () => {
    const world = new PhysicsWorld3D({ quality, gravity: v3(), iterations: 16, substeps: 4, restitutionThreshold: 0 });
    const a = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.5 },
        mass: 2,
        position: v3(-1.5, 0, 0),
        linearVelocity: v3(4, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const b = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.5 },
        mass: 3,
        position: v3(1.5, 0.2, 0),
        linearVelocity: v3(-2, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const p0 = {
      x: a.mass * a.linearVelocity.x + b.mass * b.linearVelocity.x,
      y: a.mass * a.linearVelocity.y + b.mass * b.linearVelocity.y,
      z: a.mass * a.linearVelocity.z + b.mass * b.linearVelocity.z,
    };

    const angMom = () => {
      const la = {
        x: a.mass * (a.position.y * a.linearVelocity.z - a.position.z * a.linearVelocity.y),
        y: a.mass * (a.position.z * a.linearVelocity.x - a.position.x * a.linearVelocity.z),
        z: a.mass * (a.position.x * a.linearVelocity.y - a.position.y * a.linearVelocity.x),
      };
      const lb = {
        x: b.mass * (b.position.y * b.linearVelocity.z - b.position.z * b.linearVelocity.y),
        y: b.mass * (b.position.z * b.linearVelocity.x - b.position.x * b.linearVelocity.z),
        z: b.mass * (b.position.x * b.linearVelocity.y - b.position.y * b.linearVelocity.x),
      };

      return { x: la.x + lb.x, y: la.y + lb.y, z: la.z + lb.z };
    };

    const l0 = angMom();
    const ke0 =
      bodyKineticEnergy3D(a as unknown as Parameters<typeof bodyKineticEnergy3D>[0]) +
      bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);

    for (let i = 0; i < 60; i++) {
      world.step(1 / 60);
    }

    const p1 = {
      x: a.mass * a.linearVelocity.x + b.mass * b.linearVelocity.x,
      y: a.mass * a.linearVelocity.y + b.mass * b.linearVelocity.y,
      z: a.mass * a.linearVelocity.z + b.mass * b.linearVelocity.z,
    };
    const l1 = angMom();
    const ke1 =
      bodyKineticEnergy3D(a as unknown as Parameters<typeof bodyKineticEnergy3D>[0]) +
      bodyKineticEnergy3D(b as unknown as Parameters<typeof bodyKineticEnergy3D>[0]);
    world.destroy();

    return {
      elasticCollisionLinMomRelErr: dist3(p1, p0) / Math.hypot(p0.x, p0.y, p0.z),
      elasticCollisionAngMomErr: dist3(l1, l0),
      elasticCollisionKeRelErr: Math.abs(ke1 - ke0) / ke0,
    };
  };

  // --- Tunneling: Discrete vs static CCD ---
  const runTunneling = () => {
    const testMode = (ccd: 'discrete' | 'static') => {
      const world = new PhysicsWorld3D({ quality, gravity: v3(), substeps: 4 });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.025, 4, 4) }, position: v3(0, 0, 0) }));
      const bullet = world.add(
        new PhysicsBody3D({
          shape: { type: 'sphere', radius: 0.1 },
          position: v3(-1, 0, 0),
          linearVelocity: v3(180, 0, 0),
          ccd,
          restitution: 0.5,
        }),
      );

      for (let i = 0; i < 10; i++) {
        world.step(1 / 60);
      }

      const tunneled = bullet.position.x > 0;
      world.destroy();

      return tunneled;
    };

    return {
      discreteTunneled: testMode('discrete'),
      ccdStaticTunneled: testMode('static'),
    };
  };

  // --- Determinism ---
  const snapshotRagdoll = () => {
    const world = new PhysicsWorld3D({ quality, iterations: 24 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(100, 0.25, 100) }, position: v3(0, -0.25) }));
    const d = createRagdoll(world, 0, mod3d);
    d.torso.applyImpulse(v3(25, 10, -5));

    for (let i = 0; i < 120; i++) {
      world.step(1 / 60);
    }

    const out = d.bodies.map(b => [b.position.x, b.position.y, b.position.z, b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w]);
    world.destroy();

    return JSON.stringify(out);
  };

  const snapshotPile = () => {
    const world = new PhysicsWorld3D({ quality, iterations: 8 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 0.5, 6) }, position: v3(0, -0.5, 0) }));
    const list = [];

    for (let i = 0; i < 16; i++) {
      list.push(
        world.add(
          new PhysicsBody3D({
            shape: { type: 'box', halfExtents: v3(0.4, 0.4, 0.4) },
            position: v3((i % 4) * 0.85, 0.5 + Math.floor(i / 4) * 0.9, (i % 2) * 0.3),
          }),
        ),
      );
    }

    for (let i = 0; i < 120; i++) {
      world.step(1 / 60);
    }

    const out = list.map(b => [b.position.x, b.position.y, b.position.z, b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w]);
    world.destroy();

    return JSON.stringify(out);
  };

  // --- 2D Quality ---
  const run2DQuality = () => {
    const wStack = new PhysicsWorld({ gravity: { x: 0, y: 1000 }, enableSleeping: true });
    wStack.add(
      new PhysicsBody({
        type: 'static',
        position: { x: 0, y: 520 },
        colliders: [{ shape: new BoxShape(1000, 40), friction: 0.5 }],
      }),
    );
    const boxes: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [];

    for (let r = 0; r < 5; r++) {
      boxes.push(
        wStack.add(
          new PhysicsBody({
            type: 'dynamic',
            position: { x: 0, y: 492 - r * 16 },
            colliders: [{ shape: new BoxShape(16, 16), density: 1, friction: 0.5 }],
          }),
        ),
      );
    }

    for (let i = 0; i < 360; i++) {
      wStack.step(1 / 60);
    }

    const maxDrift = Math.max(...boxes.map(b => Math.abs(b.x)));
    const sleeping = boxes.filter(b => b.isSleeping).length;
    const finiteStack = boxes.every(b => Number.isFinite(b.x + b.y + b.angle));
    wStack.destroy();

    const wChain = new PhysicsWorld({ gravity: { x: 0, y: 1000 }, enableSleeping: false });
    const anchor = wChain.add(new PhysicsBody({ type: 'static', position: { x: 0, y: 0 }, colliders: [{ shape: new BoxShape(16, 16) }] }));
    const links: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [anchor];

    for (let i = 1; i <= 10; i++) {
      const link = wChain.add(
        new PhysicsBody({
          type: 'dynamic',
          position: { x: i * 24, y: 0 },
          colliders: [{ shape: new BoxShape(24, 8), density: 1 }],
        }),
      );
      wChain.addJoint(
        new RevoluteJoint({
          bodyA: links[i - 1]!,
          bodyB: link,
          anchor: { x: i * 24 - 12, y: 0 },
          collideConnected: false,
        }),
      );
      links.push(link);
    }

    let maxErr = 0;

    for (let step = 0; step < 180; step++) {
      wChain.step(1 / 60);

      for (let i = 1; i < links.length; i++) {
        const a = links[i - 1]!;
        const b = links[i]!;
        const ax = a.x + Math.cos(a.angle) * 12;
        const ay = a.y + Math.sin(a.angle) * 12;
        const bx = b.x + Math.cos(b.angle) * -12;
        const by = b.y + Math.sin(b.angle) * -12;
        const err = Math.hypot(ax - bx, ay - by);

        if (err > maxErr) {
          maxErr = err;
        }
      }
    }

    const finiteChain = links.every(b => Number.isFinite(b.x + b.y + b.angle));
    wChain.destroy();

    return {
      stack5MaxDriftPx: maxDrift,
      stack5SleepingCount: sleeping,
      chainMaxAnchorErrPx: maxErr,
      allFinite: finiteStack && finiteChain,
    };
  };

  const m4Release = runM4(false);
  const m4Impact = runM4(true);
  const pileA = snapshotPile();
  const pileB = snapshotPile();
  const dollA = snapshotRagdoll();
  const dollB = snapshotRagdoll();

  return {
    d1Regressions: {
      ballChain: runD1Chain('ball'),
      fixedChain: runD1Chain('fixed'),
      floorFixedContact: runD1FloorFixed(),
      ragdollZeroGHead: runD1RagdollHead(false),
      ragdollAnchoredHead: runD1RagdollHead(true),
    },
    d2Regressions: {
      anisotropicDynamicHinge: runD2AnisoHinge(false),
      anisotropicStaticHinge: runD2AnisoHinge(true),
    },
    d3SagittaBaseline: runD3Sagitta(),
    m2GyroscopicBaseline: runM2Baseline(),
    m3TangentialSwingBaseline: runM3Baseline(),
    m4RagdollDriftAndSleepBaseline: {
      release: m4Release,
      impact: {
        steps: m4Impact.steps,
        finalActiveCount: m4Impact.finalActiveCount,
        leftDrift20To30Mm: m4Impact.leftDrift20To30Mm,
        finalKeJ: m4Impact.finalKeJ,
        maxPenetrationMm: m4Impact.maxPenetrationMm,
      },
    },
    contactStability3D: runStack10Stability(),
    conservation3D: runConservation(),
    tunneling3D: runTunneling(),
    determinismAndFiniteness: {
      pileBitwiseDeterministic: pileA === pileB,
      ragdollBitwiseDeterministic: dollA === dollB,
      allFinite: !pileA.includes('null') && !dollA.includes('null'),
    },
    quality2D: run2DQuality(),
  };
};
