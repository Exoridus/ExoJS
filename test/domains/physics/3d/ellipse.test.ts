import { ConeTwistJoint3D, PhysicsBody3D, PhysicsWorld3D, type SwingEllipse3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { dot, Rot, Vec } from '../../../../src/physics/3d/math';
import { SwingEllipse } from '../../../../src/physics/3d/SwingEllipse';
import { sphere, step, v } from './fixtures';

const axis = v(0, 0, 1);
const limits = { direction: v(1), positive: 0.6, negative: 0.35, sidePositive: 0.25, sideNegative: 0.45 };

const pair = (swing: SwingEllipse3D = limits) => {
  const w = new PhysicsWorld3D({ gravity: v() });
  const a = w.add(new PhysicsBody3D({ shape: sphere(), type: 'static' }));
  const b = w.add(new PhysicsBody3D({ shape: sphere(), allowSleep: false }));
  const j = w.addJoint(new ConeTwistJoint3D({ a, b, axis, swing, min: -0.5, max: 0.5 }));

  return { w, a, b, j };
};

const error = (o: Vec) =>
  Math.hypot(
    o.x / Math.tan(o.x >= 0 ? limits.positive : limits.negative),
    o.y / Math.tan(o.y >= 0 ? limits.sidePositive : limits.sideNegative),
  ) - o.z;
const angle = (b: PhysicsBody3D) => Math.acos(new Vec().rotate(axis, b.rotation).z);

it.each([
  [0, 5, 0.6],
  [0, -5, 0.35],
  [-5, 0, 0.25],
  [5, 0, 0.45],
] as const)('respects signed swing limits at (%s,%s)', (x, y, limit) => {
  const { w, b } = pair();
  b.setVelocity(v(), v(x, y));
  step(w, 24);
  expect(angle(b)).toBeCloseTo(limit, 6);
  b.setVelocity(v(), v(-x / 5, -y / 5));
  step(w, 6);
  expect(angle(b)).toBeCloseTo(limit - 0.1, 5);
});

it('matches a finite difference of the asymmetric cone at oblique rim points', () => {
  const n = new Vec().copy(axis);
  const cone = new SwingEllipse(n, limits);
  const o = new Vec(),
    q = new Rot();

  for (let i = 0; i < 32; i++) {
    cone.rim(n, ((i + 0.5) * Math.PI) / 16, o);
    expect(error(o)).toBeCloseTo(0, 10);
    const jacobian = new Vec().cross(n, o);
    const sin = Math.sqrt(dot(jacobian, jacobian));
    jacobian.normalize();
    expect(cone.prepare(n, o, q, jacobian, sin, o.z)).toBeCloseTo(0, 10);

    const derivative = (x: number, y: number, z: number) => {
      const offset = new Vec().cross(v(x, y, z), o);

      return error(new Vec().copy(o).add(offset, 1e-6)) - error(new Vec().copy(o).add(offset, -1e-6));
    };

    const reference = new Vec(derivative(1, 0, 0), derivative(0, 1, 0), derivative(0, 0, 1)).normalize();
    expect(dot(jacobian, reference)).toBeCloseTo(1, 10);
  }
});

it('rejects degenerate axes and nonacute ellipse radii', () => {
  for (const patch of [{ direction: axis }, { positive: 0 }, { negative: NaN }, { sidePositive: Math.PI / 2 }, { sideNegative: -1 }]) {
    expect(() => pair({ ...limits, ...patch })).toThrow();
  }
});

it('bounds a transverse shock at the rim and escapes opposition with either quaternion sign', () => {
  for (const sign of [-1, 1]) {
    const { w, b } = pair();
    b.teleport(v(), { x: 0, y: sign * Math.sin(0.3), z: 0, w: sign * Math.cos(0.3) });
    b.setVelocity(v(), v(60));
    step(w, 1);
    expect(error(new Vec().rotate(axis, b.rotation))).toBeLessThan(1e-6);
    b.setVelocity(v(), v());
    b.teleport(v(), { x: 0, y: sign, z: 0, w: 0 });
    step(w, 90);
    expect(angle(b)).toBeCloseTo(0.6, 4);
  }
});
