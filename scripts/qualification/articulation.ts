/// <reference lib="dom" />
/// <reference types="@webgpu/types" />

import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { JointOptions3D, PhysicsBody3D } from '@codexo/exojs/physics/3d';

import { createRagdoll } from '../../examples/shared/ragdoll.ts';

const { values } = parseArgs({ options: { ball: { type: 'boolean' }, entry: { type: 'string' } } });
const entry = values.entry ? pathToFileURL(values.entry).href : '@codexo/exojs/physics/3d';
const { PhysicsWorld3D }: typeof import('@codexo/exojs/physics/3d') = await import(entry);

// Only substitute the sockets. Keep hinges, masses, collider geometry and input schedule identical.
class Trial extends PhysicsWorld3D {
  public override createJoint(options: JointOptions3D) {
    return super.createJoint(values.ball && options.type === 'cone-twist' ? { ...options, type: 'ball' } : options);
  }
}

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const run = (links: number, dolls: number) => {
  const world = new Trial({ iterations: 24, sleepTime: 1e6 });
  const driven: PhysicsBody3D[] = [];
  const shape = { type: 'sphere', radius: 0.13 } as const;

  if (links) {
    let a = world.createBody({ type: 'static', shape });

    for (let i = 1; i <= links; i++) {
      const b = world.createBody({ shape, position: v(0, -0.4 * i) });
      world.createJoint({
        type: 'cone-twist',
        a,
        b,
        anchorA: v(0, -0.2),
        anchorB: v(0, 0.2),
        axis: v(0, 1),
        swing: 0.6,
        min: -0.5,
        max: 0.5,
      });
      a = b;
    }

    driven.push(a);
  } else {
    world.createBody({ type: 'static', shape: { type: 'box', halfExtents: v(100, 0.25, 100) }, position: v(0, -0.25) });

    for (let i = 0; i < dolls; i++) {
      driven.push(createRagdoll(world, (i - (dolls - 1) / 2) * 1.12).torso);
    }
  }

  const steps = 600;
  const samples = new Float64Array(steps);
  const impulse = v();

  const tick = (i: number) => {
    if (i % 30 === 0) {
      for (let j = 0; j < driven.length; j++) {
        impulse.x = ((i / 30 + j) % 2 ? 1 : -1) * (links ? 2 : 30);
        impulse.y = links ? 0 : 60;
        driven[j].applyImpulse(impulse);
      }
    }

    world.step();
  };

  for (let i = 0; i < 180; i++) {
    tick(i);
  }

  const count = links || 12 * dolls;
  assert.equal(world.activeCount, count);
  assert(global.gc, 'Run with --expose-gc');
  global.gc();
  writeSync(1, 'BEGIN\n');

  for (let i = 0; i < steps; i++) {
    const start = performance.now();
    tick(i);
    samples[i] = performance.now() - start;
  }

  writeSync(1, 'END\n');
  global.gc();
  assert.equal(world.activeCount, count);

  for (const body of world.bodies) {
    const { x, y, z } = body.position;
    assert(Number.isFinite(x + y + z) && y > -(links * 0.45 + 1), 'Body escaped fixture');
  }

  const sorted = samples.slice().sort();
  console.log(
    JSON.stringify({
      entry,
      node: process.version,
      mode: values.ball ? 'ball' : 'cone',
      links,
      dolls,
      steps,
      iterations: world.iterations,
      substeps: world.substeps,
      medianMs: (sorted[299] + sorted[300]) / 2,
      p95Ms: sorted[569],
      samplesMs: Array.from(samples),
    }),
  );
  world.destroy();
};

for (const links of [10, 25, 50]) {
  run(links, 0);
}

for (const dolls of [1, 4]) {
  run(0, dolls);
}
