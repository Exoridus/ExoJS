import { pathToFileURL } from 'node:url';

import { Node3D } from '@codexo/exojs/spatial';

import { createRagdoll } from '../../../examples/shared/ragdoll.ts';
import { mulberry32 } from './harness.ts';

export type ScenarioProvenanceKind = 'reproduction' | 'new';

export interface ScenarioDescriptor {
  readonly id: string;
  readonly version: string;
  readonly dimension: '2d' | '3d';
  readonly kind: ScenarioProvenanceKind;
  readonly sourceReference: string;
  readonly description: string;
  readonly defaultWarmup: number;
  readonly defaultSteps: number;
  readonly params: Readonly<Record<string, number | string | boolean>>;
}

export interface ScenarioInstance {
  readonly descriptor: ScenarioDescriptor;
  readonly step: (stepIndex: number) => void;
  readonly getMetrics?: () => Readonly<Record<string, number>>;
  readonly getStateSummary: () => Readonly<Record<string, number | boolean>>;
  readonly destroy: () => void;
}

export type Physics3DModule = typeof import('@codexo/exojs/physics/3d');
export type Physics2DModule = typeof import('@codexo/exojs/physics/2d');

export const loadPhysics3D = async (entryPath?: string): Promise<Physics3DModule> => {
  const specifier = entryPath ? pathToFileURL(entryPath).href : '@codexo/exojs/physics/3d';

  return (await import(specifier)) as Physics3DModule;
};

export const loadPhysics2D = async (entryPath?: string): Promise<Physics2DModule> => {
  const specifier = entryPath ? pathToFileURL(entryPath).href : '@codexo/exojs/physics/2d';

  return (await import(specifier)) as Physics2DModule;
};

const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });

/** Deterministic unit-sphere Fibonacci point cloud scaled into a convex polyhedron. */
export const makeGeodesicHullPoints = (vertexCount: number, radius: number, seed: number): Array<{ x: number; y: number; z: number }> => {
  const rng = mulberry32(seed);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const points: Array<{ x: number; y: number; z: number }> = [];

  for (let i = 0; i < vertexCount; i++) {
    const y = 1 - (i / Math.max(1, vertexCount - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const jitter = 0.92 + 0.16 * rng();
    points.push({
      x: Math.cos(theta) * r * radius * jitter,
      y: y * radius * jitter,
      z: Math.sin(theta) * r * radius * jitter,
    });
  }

  return points;
};

const summarize3DWorld = (world: InstanceType<Physics3DModule['PhysicsWorld3D']>): Record<string, number | boolean> => {
  let finite = true;
  let totalKe = 0;
  let sleeping = 0;

  for (const b of world.bodies) {
    const p = b.position;
    const lv = b.linearVelocity;
    const av = b.angularVelocity;

    if (!Number.isFinite(p.x + p.y + p.z + lv.x + lv.y + lv.z + av.x + av.y + av.z)) {
      finite = false;
    }

    if (b.sleeping) {
      sleeping++;
    }

    if (b.type === 'dynamic') {
      totalKe += 0.5 * b.mass * (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z);
    }
  }

  let contacts = 0;
  let maxDepth = 0;
  world.forEachContact((_a, _b, _p, _n, depth) => {
    contacts++;

    if (depth > maxDepth) {
      maxDepth = depth;
    }
  });

  return {
    bodyCount: world.bodies.length,
    activeCount: world.activeCount,
    sleepingCount: sleeping,
    contactPoints: contacts,
    maxPenetration: maxDepth,
    linearKe: totalKe,
    allFinite: finite,
  };
};

export const SCENARIO_IDS = [
  '3d-box-stack-10',
  '3d-dynamic-pile-64',
  '3d-convex-hull-pile-24',
  '3d-chain-10',
  '3d-chain-25',
  '3d-chain-50',
  '3d-chain-100',
  '3d-ragdoll-1',
  '3d-ragdoll-4',
  '3d-ragdoll-8',
  '3d-ragdoll-16',
  '3d-mixed-ragdolls-2',
  '3d-mixed-joint-islands',
  '3d-split-inactive-25',
  '3d-split-active-10',
  '3d-mostly-sleeping-200',
  '3d-ccd-bullets-16',
  '3d-binding-sync-100',
  '2d-box-stacks-200',
  '2d-joint-chains-160',
  '2d-mostly-sleeping-500',
] as const;

export type ScenarioId = (typeof SCENARIO_IDS)[number];

export const createScenario = (
  id: ScenarioId,
  mod3d: Physics3DModule,
  mod2d: Physics2DModule,
  options: { readonly profile?: boolean; readonly quality?: 'precision' | 'balanced' | 'performance' } = {},
): ScenarioInstance => {
  const profile = options.profile ?? false;
  const quality = options.quality ?? 'precision';
  const { PhysicsWorld3D, createConvexHull3D, PhysicsBinding3D, ConeTwistJoint3D, PhysicsBody3D } = mod3d;
  const { PhysicsWorld, PhysicsBody, BoxShape, RevoluteJoint } = mod2d;

  switch (id) {
    case '3d-box-stack-10': {
      const world = new PhysicsWorld3D({ quality, iterations: 10, substeps: 4, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(20, 0.5, 20) }, position: v3(0, -0.5, 0) }));

      for (let i = 0; i < 10; i++) {
        world.add(
          new PhysicsBody3D({
            shape: { type: 'box', halfExtents: v3(0.5, 0.5, 0.5) },
            position: v3(0, 0.5 + i * 1.001, 0),
            mass: 1,
            friction: 0.6,
          }),
        );
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.1 resting box stack',
          description: '10-box vertical 3D stack on static floor (awake, sleep disabled during timing)',
          defaultWarmup: 180,
          defaultSteps: 400,
          params: { boxes: 10, iterations: 10, substeps: 4 },
        },
        step: () => world.step(1 / 60),
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-dynamic-pile-64': {
      const world = new PhysicsWorld3D({ quality, iterations: 8, substeps: 4, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 0.5, 6) }, position: v3(0, -0.5, 0) }));
      // Walled pit
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.5, 4, 6) }, position: v3(-3.5, 3.5, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.5, 4, 6) }, position: v3(3.5, 3.5, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 4, 0.5) }, position: v3(0, 3.5, -3.5) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 4, 0.5) }, position: v3(0, 3.5, 3.5) }));

      const rng = mulberry32(20261217);
      const dynamicBodies: Array<InstanceType<typeof PhysicsBody3D>> = [];

      for (let i = 0; i < 64; i++) {
        const layer = Math.floor(i / 16);
        const gx = (i % 4) - 1.5;
        const gz = Math.floor((i % 16) / 4) - 1.5;
        const shape =
          i % 3 === 0
            ? ({ type: 'capsule', radius: 0.28, halfHeight: 0.32 } as const)
            : ({ type: 'box', halfExtents: v3(0.35, 0.35, 0.35) } as const);
        const body = world.add(
          new PhysicsBody3D({
            shape,
            position: v3(gx * 0.95 + (rng() - 0.5) * 0.12, 0.6 + layer * 1.05, gz * 0.95 + (rng() - 0.5) * 0.12),
            mass: 1 + (i % 4) * 0.5,
            friction: 0.55,
          }),
        );
        dynamicBodies.push(body);
      }

      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.1 dynamic pile',
          description: '64 mixed boxes/capsules in a walled pit with periodic agitation',
          defaultWarmup: 120,
          defaultSteps: 300,
          params: { bodies: 64, iterations: 8, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 60 === 30) {
            const b = dynamicBodies[((stepIndex / 60) % dynamicBodies.length) | 0]!;
            impulse.x = (stepIndex % 120 === 30 ? 1 : -1) * 4;
            impulse.y = 6;
            impulse.z = 2;
            b.applyImpulse(impulse);
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-convex-hull-pile-24': {
      const world = new PhysicsWorld3D({ quality, iterations: 8, substeps: 4, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 0.5, 6) }, position: v3(0, -0.5, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.5, 4, 6) }, position: v3(-2.8, 3.5, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.5, 4, 6) }, position: v3(2.8, 3.5, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 4, 0.5) }, position: v3(0, 3.5, -2.8) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(6, 4, 0.5) }, position: v3(0, 3.5, 2.8) }));

      const hull16 = createConvexHull3D(makeGeodesicHullPoints(16, 0.42, 101));
      const hull32 = createConvexHull3D(makeGeodesicHullPoints(32, 0.44, 202));
      const rng = mulberry32(98765);

      for (let i = 0; i < 24; i++) {
        const layer = Math.floor(i / 6);
        const gx = (i % 3) - 1;
        const gz = Math.floor((i % 6) / 3) - 0.5;
        world.add(
          new PhysicsBody3D({
            shape: i % 2 === 0 ? hull16 : hull32,
            position: v3(gx * 1.1 + (rng() - 0.5) * 0.15, 0.7 + layer * 1.05, gz * 1.2 + (rng() - 0.5) * 0.15),
            rotation: { x: rng() - 0.5, y: rng() - 0.5, z: rng() - 0.5, w: 1 },
            mass: 2,
            friction: 0.5,
          }),
        );
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.1 complex convex-hull collisions',
          description: '24 cooked 16- and 32-vertex convex hulls colliding in a walled pit',
          defaultWarmup: 40,
          defaultSteps: 60,
          params: { bodies: 24, hullVertices: '16/32', iterations: 8, substeps: 4 },
        },
        step: () => world.step(1 / 60),
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-chain-10':
    case '3d-chain-25':
    case '3d-chain-50':
    case '3d-chain-100': {
      const links = Number(id.slice('3d-chain-'.length));
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, profile });
      const shape = { type: 'sphere', radius: 0.13 } as const;
      let a = world.add(new PhysicsBody3D({ type: 'static', shape }));

      for (let i = 1; i <= links; i++) {
        const b = world.add(new PhysicsBody3D({ shape, position: v3(0, -0.4 * i) }));
        world.addJoint(
          new ConeTwistJoint3D({
            a,
            b,
            anchorA: v3(0, -0.2),
            anchorB: v3(0, 0.2),
            axis: v3(0, 1),
            swing: 0.6,
            min: -0.5,
            max: 0.5,
          }),
        );
        a = b;
      }

      const tip = a;
      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: links > 50 ? 'new' : 'reproduction',
          sourceReference: 'scripts/qualification/articulation.ts',
          description: `${links}-link cone-twist chain driven at 60 Hz`,
          defaultWarmup: 180,
          defaultSteps: 600,
          params: { links, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 30 === 0) {
            impulse.x = (stepIndex / 30) % 2 ? 2 : -2;
            impulse.y = 0;
            tip.applyImpulse(impulse);
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-ragdoll-1':
    case '3d-ragdoll-4':
    case '3d-ragdoll-8':
    case '3d-ragdoll-16': {
      const dolls = Number(id.slice('3d-ragdoll-'.length));
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(100, 0.25, 100) }, position: v3(0, -0.25) }));
      const driven: Array<InstanceType<typeof PhysicsBody3D>> = [];

      for (let i = 0; i < dolls; i++) {
        driven.push(createRagdoll(world, (i - (dolls - 1) / 2) * 1.12, mod3d).torso);
      }

      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: dolls > 4 ? 'new' : 'reproduction',
          sourceReference: 'scripts/qualification/articulation.ts',
          description: `${dolls} ragdoll(s) driven at 60 Hz`,
          defaultWarmup: 180,
          defaultSteps: 600,
          params: { dolls, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 30 === 0) {
            for (let j = 0; j < driven.length; j++) {
              impulse.x = ((stepIndex / 30 + j) % 2 ? 1 : -1) * 30;
              impulse.y = 60;
              driven[j]!.applyImpulse(impulse);
            }
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-mixed-joint-islands': {
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, gravity: v3(), profile });
      const shape = { type: 'sphere', radius: 0.1 } as const;
      const anchor = world.add(new PhysicsBody3D({ type: 'static', shape }));
      let tip = anchor;

      for (let island = 0; island < 32; island++) {
        let parent = anchor;
        const x = 2 * island;

        for (let link = 0; link < 4; link++) {
          const body = world.add(new PhysicsBody3D({ shape, position: v3(x, -0.5 * (link + 1)), mass: link === 3 ? 5 : 1 }));
          world.addJoint(
            new mod3d.SphericalJoint3D({
              a: parent,
              b: body,
              anchorA: v3(link ? 0 : x, -0.25),
              anchorB: v3(0, 0.25),
            }),
          );
          parent = body;
        }

        tip = parent;
      }

      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'scripts/qualification/physics/scenarios.ts',
          description: 'One driven chain alongside 31 settled awake chains on a shared static anchor',
          defaultWarmup: 180,
          defaultSteps: 600,
          params: { chains: 32, links: 4, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 30 === 0) {
            impulse.x = (stepIndex / 30) % 2 ? 3 : -3;
            tip.applyImpulse(impulse);
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => ({ ...summarize3DWorld(world), tipX: tip.position.x, tipY: tip.position.y }),
        destroy: () => world.destroy(),
      };
    }

    case '3d-mixed-ragdolls-2': {
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(100, 0.25, 100) }, position: v3(0, -0.25) }));
      const driven = [createRagdoll(world, -0.56, mod3d).torso, createRagdoll(world, 0.56, mod3d).torso];
      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'reproduction',
          sourceReference: 'PHYSICS3D_REMEDIATION_III_REPORT.md §8.2 & Independent Review',
          description: '2 colliding ragdolls at +/-0.56 m with mixed contacts and joints',
          defaultWarmup: 180,
          defaultSteps: 400,
          params: { dolls: 2, spacing: 1.12, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 30 === 0) {
            for (let j = 0; j < driven.length; j++) {
              impulse.x = ((stepIndex / 30 + j) % 2 ? 1 : -1) * 30;
              impulse.y = 60;
              driven[j]!.applyImpulse(impulse);
            }
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-split-inactive-25': {
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, profile });
      const shape = { type: 'sphere', radius: 0.13 } as const;
      let a = world.add(new PhysicsBody3D({ type: 'static', shape }));

      for (let i = 1; i <= 25; i++) {
        const b = world.add(new PhysicsBody3D({ shape, position: v3(0, -0.4 * i) }));
        world.addJoint(
          new ConeTwistJoint3D({
            a,
            b,
            anchorA: v3(0, -0.2),
            anchorB: v3(0, 0.2),
            axis: v3(0, 1),
            swing: 1.4,
            min: -1.5,
            max: 1.5,
          }),
        );
        a = b;
      }

      const tip = a;
      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'reproduction',
          sourceReference: 'PHYSICS3D_REMEDIATION_III_REPORT.md §8.2',
          description: '25-link chain gently driven strictly inside limits (split-inactive)',
          defaultWarmup: 180,
          defaultSteps: 400,
          params: { links: 25, swing: 1.4, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 60 === 0) {
            impulse.x = (stepIndex / 60) % 2 ? 0.35 : -0.35;
            tip.applyImpulse(impulse);
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-split-active-10': {
      const world = new PhysicsWorld3D({ quality, iterations: 24, sleepTime: 1e6, profile });
      const shape = { type: 'sphere', radius: 0.13 } as const;
      let a = world.add(new PhysicsBody3D({ type: 'static', shape }));

      for (let i = 1; i <= 10; i++) {
        const b = world.add(new PhysicsBody3D({ shape, position: v3(0, -0.4 * i) }));
        world.addJoint(
          new ConeTwistJoint3D({
            a,
            b,
            anchorA: v3(0, -0.2),
            anchorB: v3(0, 0.2),
            axis: v3(0, 1),
            swing: 0.15,
            min: -0.15,
            max: 0.15,
          }),
        );
        a = b;
      }

      const tip = a;
      const impulse = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'reproduction',
          sourceReference: 'PHYSICS3D_REMEDIATION_III_REPORT.md §8.2',
          description: '10-link chain repeatedly hitting tight angular stops (split-active)',
          defaultWarmup: 180,
          defaultSteps: 400,
          params: { links: 10, swing: 0.15, iterations: 24, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 15 === 0) {
            impulse.x = (stepIndex / 15) % 2 ? 4 : -4;
            tip.applyImpulse(impulse);
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-mostly-sleeping-200': {
      const world = new PhysicsWorld3D({ quality, iterations: 5, substeps: 4, sleepTime: 0.25, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(60, 0.5, 60) }, position: v3(0, -0.5, 0) }));

      for (let i = 0; i < 200; i++) {
        const gx = (i % 20) * 1.4 - 14;
        const gz = Math.floor(i / 20) * 1.4 - 7;
        world.add(
          new PhysicsBody3D({
            shape: { type: 'box', halfExtents: v3(0.4, 0.4, 0.4) },
            position: v3(gx, 0.4, gz),
            mass: 1,
          }),
        );
      }

      // 4 continuously active dynamic bodies well separated from sleepers
      const active: Array<InstanceType<typeof PhysicsBody3D>> = [];

      for (let i = 0; i < 4; i++) {
        active.push(
          world.add(
            new PhysicsBody3D({
              shape: { type: 'sphere', radius: 0.4 },
              position: v3(-20 + i * 2, 1.5, 16),
              mass: 1,
              restitution: 0.9,
              allowSleep: false,
            }),
          ),
        );
      }

      // Pre-settle the 200 sleeping bodies
      for (let i = 0; i < 60; i++) {
        world.step(1 / 60);
      }

      const nudge = v3();

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.1 mostly sleeping scene',
          description: '200 settled sleeping 3D boxes + 4 active bouncing spheres',
          defaultWarmup: 60,
          defaultSteps: 400,
          params: { sleepingTarget: 200, activeBodies: 4, iterations: 5, substeps: 4 },
        },
        step: stepIndex => {
          if (stepIndex % 45 === 0) {
            for (const b of active) {
              nudge.y = 4;
              b.applyImpulse(nudge);
            }
          }

          world.step(1 / 60);
        },
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => world.destroy(),
      };
    }

    case '3d-ccd-bullets-16': {
      const world = new PhysicsWorld3D({ quality, gravity: v3(0, 0, 0), iterations: 5, substeps: 4, sleepTime: 1e6, profile });
      // Thin containment box (0.05 m thick walls)
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.025, 4, 4) }, position: v3(-4, 0, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(0.025, 4, 4) }, position: v3(4, 0, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(4, 0.025, 4) }, position: v3(0, -4, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(4, 0.025, 4) }, position: v3(0, 4, 0) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(4, 4, 0.025) }, position: v3(0, 0, -4) }));
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(4, 4, 0.025) }, position: v3(0, 0, 4) }));

      const rng = mulberry32(4242);

      for (let i = 0; i < 16; i++) {
        const b = world.add(
          new PhysicsBody3D({
            shape: { type: 'sphere', radius: 0.15 },
            position: v3((rng() - 0.5) * 4, (rng() - 0.5) * 4, (rng() - 0.5) * 4),
            ccd: 'static',
            restitution: 1,
            friction: 0,
            linearVelocity: v3((rng() - 0.5) * 160, (rng() - 0.5) * 160, (rng() - 0.5) * 160),
          }),
        );
        void b;
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.2 CCD workload',
          description: '16 high-speed static-CCD spheres bouncing inside 0.05 m thin static walls',
          defaultWarmup: 60,
          defaultSteps: 400,
          params: { bullets: 16, wallThickness: 0.05, iterations: 5, substeps: 4 },
        },
        step: () => world.step(1 / 60),
        getMetrics: () => ({ ...world.metrics }),
        getStateSummary: () => {
          const base = summarize3DWorld(world);
          let escaped = 0;

          for (const b of world.bodies) {
            if (b.type === 'dynamic' && (Math.abs(b.position.x) > 4.2 || Math.abs(b.position.y) > 4.2 || Math.abs(b.position.z) > 4.2)) {
              escaped++;
            }
          }

          return { ...base, escapedBullets: escaped };
        },
        destroy: () => world.destroy(),
      };
    }

    case '3d-binding-sync-100': {
      const world = new PhysicsWorld3D({ quality, iterations: 5, substeps: 4, sleepTime: 1e6, profile });
      world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v3(30, 0.5, 30) }, position: v3(0, -0.5, 0) }));
      const rootNode = new Node3D();
      const bindings: Array<InstanceType<Physics3DModule['PhysicsBinding3D']>> = [];

      for (let i = 0; i < 100; i++) {
        const body = world.add(
          new PhysicsBody3D({
            shape: { type: 'box', halfExtents: v3(0.4, 0.4, 0.4) },
            position: v3((i % 10) * 1.5 - 7, 1.5 + Math.floor(i / 10) * 1.1, Math.floor(i / 10) * 1.5 - 7),
            linearVelocity: v3(0.1, 0, -0.1),
            angularVelocity: v3(0.5, 0.3, 0.2),
          }),
        );
        const node = new Node3D();
        rootNode.addChild(node);
        bindings.push(new PhysicsBinding3D(body, node));
      }

      let lastStepMs = 0;
      let lastSyncMs = 0;

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '3d',
          kind: 'new',
          sourceReference: 'Workstream A.2 binding and synchronization overhead',
          description: '100 bound 3D dynamic bodies measuring step vs PhysicsBinding3D.sync(0.5) cost',
          defaultWarmup: 60,
          defaultSteps: 300,
          params: { bodies: 100, alpha: 0.5 },
        },
        step: () => {
          const t0 = performance.now();
          world.step(1 / 60);
          const t1 = performance.now();

          for (const binding of bindings) {
            binding.sync(0.5);
          }

          const t2 = performance.now();
          lastStepMs = t1 - t0;
          lastSyncMs = t2 - t1;
        },
        getMetrics: () => ({ ...world.metrics, stepMs: lastStepMs, bindingSyncMs: lastSyncMs }),
        getStateSummary: () => summarize3DWorld(world),
        destroy: () => {
          for (const binding of bindings) {
            binding.destroy();
          }

          rootNode.destroy();
          world.destroy();
        },
      };
    }

    case '2d-box-stacks-200': {
      const world = new PhysicsWorld({ gravity: { x: 0, y: 1000 }, enableSleeping: false });
      const size = 16;
      const spacing = 20;
      const floorTop = 1000;
      const width = 40 * spacing + 200;
      world.add(
        new PhysicsBody({
          type: 'static',
          position: { x: width / 2, y: floorTop + 20 },
          colliders: [{ shape: new BoxShape(width, 40), friction: 0.5 }],
        }),
      );
      const bodies: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [];

      for (let col = 0; col < 40; col++) {
        const x = 100 + col * spacing;

        for (let row = 0; row < 5; row++) {
          bodies.push(
            world.add(
              new PhysicsBody({
                type: 'dynamic',
                position: { x, y: floorTop - size / 2 - 1 - row * size },
                colliders: [{ shape: new BoxShape(size, size), density: 1, friction: 0.5 }],
              }),
            ),
          );
        }
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '2d',
          kind: 'reproduction',
          sourceReference: 'packages/exojs-physics/test/fields.ts buildField(40, 5)',
          description: '200 2D boxes in 40 5-high resting stacks (TGS-Soft contact baseline)',
          defaultWarmup: 180,
          defaultSteps: 400,
          params: { columns: 40, stackHeight: 5, bodies: 200, subStepCount: 4 },
        },
        step: () => world.step(1 / 60),
        getStateSummary: () => ({
          bodyCount: bodies.length,
          activeCount: bodies.filter(b => !b.isSleeping).length,
          allFinite: bodies.every(b => Number.isFinite(b.x + b.y + b.angle)),
        }),
        destroy: () => world.destroy(),
      };
    }

    case '2d-joint-chains-160': {
      const world = new PhysicsWorld({ gravity: { x: 0, y: 1000 }, enableSleeping: false });
      const size = 16;
      const spacing = size * 4;
      const anchorY = 200;
      const links: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [];

      for (let c = 0; c < 16; c++) {
        const x = 120 + c * spacing;
        let prev = world.add(
          new PhysicsBody({ type: 'static', position: { x, y: anchorY }, colliders: [{ shape: new BoxShape(size, size), friction: 0.5 }] }),
        );

        for (let i = 0; i < 10; i++) {
          const y = anchorY + (i + 1) * size;
          const link = world.add(
            new PhysicsBody({
              type: 'dynamic',
              position: { x, y },
              colliders: [{ shape: new BoxShape(size, size), density: 1, friction: 0.5 }],
            }),
          );
          world.addJoint(new RevoluteJoint({ bodyA: prev, bodyB: link, anchor: { x, y: y - size / 2 }, collideConnected: false }));
          links.push(link);
          prev = link;
        }
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '2d',
          kind: 'reproduction',
          sourceReference: 'packages/exojs-physics/test/fields.ts buildChains(16, 10)',
          description: '16 10-link 2D revolute joint chains (160 dynamic links, awake)',
          defaultWarmup: 120,
          defaultSteps: 400,
          params: { chains: 16, linksPerChain: 10, totalLinks: 160, subStepCount: 4 },
        },
        step: () => world.step(1 / 60),
        getStateSummary: () => ({
          bodyCount: links.length,
          activeCount: links.filter(b => !b.isSleeping).length,
          allFinite: links.every(b => Number.isFinite(b.x + b.y + b.angle)),
        }),
        destroy: () => world.destroy(),
      };
    }

    case '2d-mostly-sleeping-500': {
      const world = new PhysicsWorld({ gravity: { x: 0, y: 1000 }, enableSleeping: true });
      const size = 16;
      const spacing = 20;
      const floorTop = 1000;
      const width = 100 * spacing + 1200;
      world.add(
        new PhysicsBody({
          type: 'static',
          position: { x: width / 2 - 400, y: floorTop + 20 },
          colliders: [{ shape: new BoxShape(width, 40), friction: 0.5 }],
        }),
      );
      const bodies: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [];

      for (let col = 0; col < 100; col++) {
        const x = 100 + col * spacing;

        for (let row = 0; row < 5; row++) {
          bodies.push(
            world.add(
              new PhysicsBody({
                type: 'dynamic',
                position: { x, y: floorTop - size / 2 - 1 - row * size },
                colliders: [{ shape: new BoxShape(size, size), density: 1, friction: 0.5 }],
              }),
            ),
          );
        }
      }

      for (let i = 0; i < 360; i++) {
        world.step(1 / 60);
      }

      const movers: Array<InstanceType<Physics2DModule['PhysicsBody']>> = [];

      for (let i = 0; i < 5; i++) {
        movers.push(
          world.add(
            new PhysicsBody({
              type: 'dynamic',
              position: { x: -100 - i * 40, y: floorTop - 80 },
              colliders: [{ shape: new BoxShape(20, 20), density: 1, restitution: 0.85 }],
            }),
          ),
        );
      }

      return {
        descriptor: {
          id,
          version: '1.0.0',
          dimension: '2d',
          kind: 'reproduction',
          sourceReference: 'packages/exojs-physics/test/sleeping-perf.test.ts (scaled)',
          description: '500 settled sleeping 2D boxes + 5 active dynamic movers',
          defaultWarmup: 60,
          defaultSteps: 400,
          params: { sleepingPool: 500, activeMovers: 5 },
        },
        step: stepIndex => {
          if (stepIndex % 45 === 0) {
            for (const m of movers) {
              m.applyImpulse(0, -120000);
            }
          }

          world.step(1 / 60);
        },
        getStateSummary: () => ({
          bodyCount: bodies.length + movers.length,
          sleepingCount: bodies.filter(b => b.isSleeping).length,
          activeCount: bodies.filter(b => !b.isSleeping).length + movers.filter(b => !b.isSleeping).length,
          allFinite: bodies.every(b => Number.isFinite(b.x + b.y)),
        }),
        destroy: () => world.destroy(),
      };
    }
  }
};
