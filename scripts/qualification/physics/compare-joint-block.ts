import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Body as BodyState } from '../../../packages/exojs-physics/src/3d/Body';
import type { Vec as Vector } from '../../../packages/exojs-physics/src/3d/math';
import { mulberry32 } from './harness.ts';

const build = new URL('../../../dist/esm/physics/3d/', import.meta.url);
const { Body }: typeof import('../../../packages/exojs-physics/src/3d/Body') = await import(new URL('Body.js', build).href);
const { Vec }: typeof import('../../../packages/exojs-physics/src/3d/math') = await import(new URL('math.js', build).href);
const { Block, Equation }: typeof import('../../../packages/exojs-physics/src/3d/JointBlock') = await import(
  new URL('JointBlock.js', build).href
);
const referenceFile = process.argv[2];
assert.ok(referenceFile, 'Pass the baseline dist/esm/physics/3d/JointBlock.js path');
const { Block: Prior }: { Block: typeof Block } = await import(pathToFileURL(resolve(referenceFile)).href);
assert.notEqual(Block, Prior, 'The reference must be an independent build');

const axes = [new Vec(1, 0, 0), new Vec(0, 1, 0), new Vec(0, 0, 1)];
const rand = mulberry32(1329);
const v = () => new Vec(rand() - 0.5, rand() - 0.5, rand() - 0.5);
const fields = ['linearVelocity', 'angularVelocity', 'push', 'turn'] as const;
const values = (body: BodyState) => [...fields.flatMap(field => [body[field].x, body[field].y, body[field].z]), body.split];

const sample = (Kernel: typeof Block, a: BodyState, b: BodyState, ra: Vector, rb: Vector, targets: readonly number[], split: boolean) => {
  const rows = axes.map((axis, i) => {
    const row = new Equation();
    row.prepare(a, b, axis, ra, rb, false, targets[i]);

    return row;
  });
  const block = new Kernel(rows[0], rows[1], rows[2]);
  block.prepare();
  block.solve(a, b, split);

  return [...values(a), ...values(b), ...rows.map(row => row._impulse)];
};

for (let i = 0; i < 4096; i++) {
  const setup = (n: number): ConstructorParameters<typeof Body>[0] => ({
    type: i % 4 === n ? 'kinematic' : 'dynamic',
    shape: { type: 'box', halfExtents: new Vec(0.1 + rand(), 0.1 + rand(), 0.1 + rand()) },
    mass: 10 ** (rand() * 6 - 3),
  });
  const a = setup(0),
    b = setup(1);
  const copies = [a, b].map(options => {
    const bodies = [new Body(options), new Body(options)];

    for (const field of fields) {
      const vector = v();

      for (const body of bodies) {
        body[field].copy(vector);
      }
    }

    return bodies;
  });
  const args = [v(), v(), [rand(), rand(), rand()], !!(i & 4)] as const;
  const current = sample(Block, copies[0][0], copies[1][0], ...args);
  const reference = sample(Prior, copies[0][1], copies[1][1], ...args);
  assert.deepEqual(current, reference, `Seed 1329, case ${i}`);
  assert.ok(current.every(x => typeof x === 'boolean' || Number.isFinite(x)));
}

process.stdout.write('4096 block comparisons passed\n');
