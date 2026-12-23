import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Body } from '../../../dist/esm/physics/3d/Body.js';
import { Block, Equation } from '../../../dist/esm/physics/3d/JointBlock.js';
import { Vec } from '../../../dist/esm/physics/3d/math.js';
import { mulberry32 } from './harness.ts';

const referenceFile = process.argv[2];
assert.ok(referenceFile, 'Pass the baseline dist/esm/physics/3d/JointBlock.js path');
const { Block: Prior } = await import(pathToFileURL(resolve(referenceFile)).href);
assert.notEqual(Block, Prior, 'The reference must be an independent build');

const axes = [new Vec(1, 0, 0), new Vec(0, 1, 0), new Vec(0, 0, 1)];
const rand = mulberry32(1329);
const v = () => new Vec(rand() - 0.5, rand() - 0.5, rand() - 0.5);
const fields = ['linearVelocity', 'angularVelocity', 'push', 'turn'];
const values = body => [...fields.flatMap(field => [body[field].x, body[field].y, body[field].z]), body.split];

const sample = (Kernel, a, b, ra, rb, targets, split) => {
  const rows = axes.map((axis, i) => {
    const row = new Equation();
    row.prepare(a, b, axis, ra, rb, false, targets[i]);

    return row;
  });
  const block = new Kernel(...rows);
  block.prepare();
  block.solve(a, b, split);

  return [...values(a), ...values(b), ...rows.map(row => row._impulse)];
};

for (let i = 0; i < 4096; i++) {
  const setup = n => ({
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
  const args = [v(), v(), [rand(), rand(), rand()], !!(i & 4)];
  const current = sample(Block, copies[0][0], copies[1][0], ...args);
  const reference = sample(Prior, copies[0][1], copies[1][1], ...args);
  assert.deepEqual(current, reference, `Seed 1329, case ${i}`);
  assert.ok(current.every(x => typeof x === 'boolean' || Number.isFinite(x)));
}

process.stdout.write('4096 block comparisons passed\n');
