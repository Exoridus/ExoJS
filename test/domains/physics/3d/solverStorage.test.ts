import { expect, it } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { SolverVelocities, velocityStride } from '../../../../src/physics/3d/SolverVelocities';
import { sphere, v } from './fixtures';

it('gathers active order, skips locked writes and never replaces public velocity views', () => {
  const s = new SolverVelocities();
  const a = new Body({ shape: sphere(1), linearVelocity: v(1 + Number.EPSILON) });
  const b = new Body({ type: 'kinematic', shape: sphere(1), linearVelocity: v(2) });
  const view = a.linearVelocity;
  s.gather([b, a]);
  expect(s.data[velocityStride]).toBe(1 + Number.EPSILON);
  expect(s.data[7]).toBe(0);
  expect(() => s.gather([a])).toThrow();
  const storage = s.data;
  storage[0] = 10;
  storage[velocityStride] = 4;
  storage[velocityStride + 4] = 3;
  expect(view.x).not.toBe(4);
  s.scatter();
  expect(a.linearVelocity).toBe(view);
  expect(view.x).toBe(4);
  expect(a.angularVelocity.y).toBe(3);
  expect(b.linearVelocity.x).toBe(2);
  s.gather([a]);
  expect(s.data).toBe(storage);
  s.scatter();
  s.gather([a, b, new Body({ shape: sphere(2) })]);
  expect(s.data.length).toBeGreaterThanOrEqual(3 * velocityStride);
  s.scatter();
});

it('keeps exact principal symmetries distinct from close moments after edits', () => {
  const a = new Body({ shape: { type: 'box', halfExtents: v(1, 1, 2) } });
  expect(a.inertiaClass).toBe('axisymmetric-z');
  const child = a.addCollider({ shape: sphere(1), offset: v(2) });
  expect(a.inertiaClass).toBe('triaxial');
  child.destroy();
  expect(a.inertiaClass).toBe('axisymmetric-z');
  const near = new Body({ shape: { type: 'box', halfExtents: v(1, 1.0000001, 2) } });
  expect(near.inertiaClass).toBe('triaxial');
});
