import { type LimbGoal3D, MultiLimbIk3D, PoseModifierStack3D, TwoBoneIk3D } from '@codexo/exojs/animation';
import { Quaternion, Vector3 } from '@codexo/exojs/math';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const world = (node: Node3D) => node.transform.toWorld(v(), v());
const idle = () => undefined;

const leg = (parent: Node3D, x: number) => {
  const root = new Node3D().setPosition(x, 0, 0);
  const middle = new Node3D().setPosition(0, -1, 0);
  const end = new Node3D().setPosition(0, -1, 0);
  parent.addChild(root);
  root.addChild(middle);
  middle.addChild(end);

  return { root, middle, end, target: v(x, -2.2), pole: v(x, 0, 2), weight: 1 };
};

const rig = (iterations = 32, maxShift = 0.4) => {
  const owner = new Node3D();
  const pelvis = new Node3D();
  owner.addChild(pelvis);
  const left = leg(pelvis, -0.3);
  const right = leg(pelvis, 0.3);
  right.target.y = -1.65;
  const hand = leg(pelvis, 0.6);
  hand.root.position.y = 1;
  hand.target.set(2.7, 0.8, 0);
  const goals = [left, right, hand];
  const solver = new MultiLimbIk3D(pelvis, goals, { maxShift, iterations, tolerance: 1e-10 });
  const pass = { stage: 'pose' as const, modifier: solver, weight: 1 };
  const stack = new PoseModifierStack3D(solver.joints, [pass]);
  const evaluate = () => stack.evaluate(0, 0, idle);

  return { owner, pelvis, left, right, hand, goals, solver, pass, stack, evaluate };
};

const flexion = ({ root, middle, end }: LimbGoal3D) =>
  Math.acos(
    world(middle)
      .subtract(world(root))
      .normalize()
      .dot(world(end).subtract(world(middle)).normalize()),
  );

describe('shared pelvis IK', () => {
  it('improves on independent solves with bounded work and preserves both feet and the owner', () => {
    const errors = [1, 4, 12, 32, 64].map(iterations => {
      const { solver, evaluate, goals, owner, pelvis } = rig(iterations);
      evaluate();
      expect(solver.steps).toBeLessThanOrEqual(iterations);
      expect(world(owner)).toEqual(v());
      expect(world(pelvis).length).toBeLessThanOrEqual(0.4);

      for (const { root, middle, end } of goals) {
        expect(world(root).distanceTo(world(middle))).toBeCloseTo(1, 10);
        expect(world(middle).distanceTo(world(end))).toBeCloseTo(1, 10);
      }

      return solver.residual;
    });
    const { goals } = rig();
    const baseline = Math.max(...goals.map(g => new TwoBoneIk3D(g.root, g.middle, g.end).solve(g)));
    expect(baseline).toBeCloseTo(0.2);
    expect(errors).toEqual([...errors].sort((a, b) => b - a));
    expect(errors[0]).toBeLessThan(baseline);
    expect(errors[4]).toBeLessThan(1e-6);
  });

  it('matches analytic rotations and residuals with a locked pelvis and a single blend', () => {
    const { goals, pass, solver, evaluate } = rig(1, 0);
    pass.weight = 0.5;
    goals[1]!.weight = 0.7;
    const expected = rig().goals;
    let residual = 0;

    for (const [i, g] of expected.entries()) {
      residual = Math.max(residual, new TwoBoneIk3D(g.root, g.middle, g.end).solve({ ...g, weight: goals[i]!.weight * 0.5 }));
    }

    evaluate();
    expect(solver.steps).toBe(0);
    expect(solver.residual).toBe(residual);

    for (const [i, g] of goals.entries()) {
      expect(g.middle.rotation.clone()).toEqual(expected[i]!.middle.rotation.clone());
      expect(g.root.rotation.clone()).toEqual(expected[i]!.root.rotation.clone());
    }
  });

  it('uses world distances and end orientation below rotated and scaled parents', () => {
    const owner = new Node3D().setPosition(3, 4, 1).setRotationEuler(0.7, -0.2).setScale(2);
    const pelvis = new Node3D().setRotationEuler(0.3);
    owner.addChild(pelvis);
    const g = leg(pelvis, 0);
    const worldRotation = new Quaternion().setFromEuler(-0.2, 0.3, 1);
    g.target.copy(world(pelvis)).add(v(4.5));
    const solver = new MultiLimbIk3D(pelvis, [{ ...g, worldRotation }], { maxShift: 0.6 });
    solver.apply(0);
    expect(world(pelvis).distanceTo(world(owner))).toBeCloseTo(0.5, 10);
    expect(solver.residual).toBeLessThan(1e-9);
    const q = owner.rotation
      .clone()
      .multiply(pelvis.rotation)
      .multiply(g.root.rotation)
      .multiply(g.middle.rotation)
      .multiply(g.end.rotation);
    expect(Math.abs(q.invert().multiply(worldRotation).w)).toBeCloseTo(1, 10);
  });

  it('respects flexion at both reach bounds, pole direction and coincident targets', () => {
    const pelvis = new Node3D();
    const g = leg(pelvis, 0);
    const solver = new MultiLimbIk3D(pelvis, [{ ...g, minBend: 0.3, maxBend: 2.1 }], { maxShift: 0.1 });
    const stack = new PoseModifierStack3D(solver.joints, [{ stage: 'pose', modifier: solver }]);

    for (const y of [-100, -1.5, 0, -1e-14, -100]) {
      g.target.y = y;
      stack.evaluate(0, 0, idle);
      expect(flexion(g)).toBeCloseTo(y === -100 ? 0.3 : y === -1.5 ? 2 * Math.acos(0.75) : 2.1, 8);
      expect(world(g.middle).z).toBeGreaterThan(0);
      expect(pelvis.position.length).toBeLessThanOrEqual(0.100001);
      expect(solver.residual).toBeCloseTo(world(g.end).distanceTo(g.target), 9);
    }
  });

  it('bounds impossible opposing goals and responds deterministically to goal release and interruption', () => {
    const { left, right, hand, pelvis, solver, stack, pass, evaluate } = rig();
    left.target.set(-8, 0, 0);
    right.target.set(8, 0, 0);
    hand.weight = 0;
    evaluate();
    expect(pelvis.position.length).toBe(0);
    expect(solver.residual).toBeCloseTo(5.7);
    right.weight = 0;
    evaluate();
    expect(pelvis.position.x).toBeCloseTo(-0.4);

    for (let i = 0; i < 10; i++) {
      stack.transition(0.3);
      stack.evaluate(0, 0, idle);
      expect(pelvis.position.x).toBeCloseTo(-0.4);
      stack.evaluate(0.1, 0.1, idle);
      expect(pelvis.position.x).toBeCloseTo(-0.4);
    }

    stack.transition(0.2);
    stack.evaluate(0.2, 0.3, idle);
    expect(pelvis.position.x).toBeCloseTo(-0.4);
    stack.reset();
    pass.weight = 0;
    evaluate();
    expect(world(left.end)).toEqual(v(-0.3, -2));
    expect(solver.steps).toBe(0);
    pass.weight = 0.5;
    evaluate();
    expect(pelvis.position.x).toBeCloseTo(-0.2);
  });

  it('replays a moving platform without feedback, discontinuities or accumulated stretch', () => {
    const { right, evaluate, stack, solver } = rig();
    const frame = new Node3D();

    const sequence = () => {
      const samples: Vector3[] = [];

      for (let i = 0; i < 240; i++) {
        frame.setPosition(0.3, -1.6 + 0.15 * Math.sin(i / 30), 0).setRotationEuler(i / 60);
        frame.transform.toWorld(v(0.1), right.target);
        evaluate();
        const point = world(right.middle);

        if (i) {
          expect(point.distanceTo(samples[i - 1]!)).toBeLessThan(0.02);
        }

        expect(world(right.end).distanceTo(right.target)).toBeLessThan(1e-9);
        expect(solver.residual).toBeLessThan(0.0001);
        samples.push(point);
      }

      return samples;
    };

    const first = sequence();
    stack.reset();
    expect(sequence()).toEqual(first);
  });

  it('rejects invalid budgets, overlapping chains, reparenting and failed samples without leaking corrections', () => {
    const { left, right, pelvis, goals, evaluate } = rig();

    for (const iterations of [0, 1.5, 65, Number.NaN]) {
      expect(() => new MultiLimbIk3D(pelvis, goals, { maxShift: 1, iterations })).toThrow();
    }

    expect(() => new MultiLimbIk3D(pelvis, [left, left], { maxShift: 1 })).toThrow();
    right.pole.x = Number.NaN;
    expect(evaluate).toThrow();
    expect(world(left.end)).toEqual(v(-0.3, -2));
    expect(pelvis.position.length).toBe(0);
    right.pole.x = 0;
    left.end.addChild(right.root);
    expect(evaluate).toThrow();
  });

  it.each(['two', 'multi'])('keeps short lower bones within bend limits under export noise (%s)', kind => {
    for (const length of [0.001, 0.00001, 1e-8]) {
      for (const distance of [0.5, 2]) {
        const pelvis = new Node3D().setScale(1, 1.000014, 1);
        const limb = leg(pelvis, 0);
        limb.middle.setPosition(1, 0, 0);
        limb.end.setPosition(length, 0, 0);
        const goal = { ...limb, target: v(0, distance), pole: v(1), minBend: 0.14, maxBend: 2.35 };
        const { root, middle, end, target } = goal;
        let residual: number;

        if (kind === 'two') {
          residual = new TwoBoneIk3D(root, middle, end).solve(goal);
        } else {
          const solver = new MultiLimbIk3D(pelvis, [goal], { maxShift: 0 });
          solver.apply(0);
          residual = solver.residual;
        }

        expect(flexion(goal)).toBeCloseTo(distance < 1 ? goal.maxBend : goal.minBend, 4);
        expect(world(middle).x).toBeGreaterThan(0);
        expect(world(middle).distanceTo(world(end)) / length).toBeCloseTo(1, 4);
        expect(residual).toBeCloseTo(world(end).distanceTo(target), 10);
      }
    }
  });

  it('rechecks sampled scales before moving any limb and preserves the noisy FK input', () => {
    const { owner, right, pelvis, solver, stack, evaluate } = rig();
    right.root.name = 'Thigh';
    const sample = () => right.root.setScale(1, 1.000014, 1);
    stack.evaluate(0, 0, sample);
    const point = world(right.end);
    expect(solver.residual).toBeLessThan(0.00002);
    expect(right.root.scale.y).toBe(1.000014);
    stack.reset();
    stack.evaluate(0, 0, sample);
    expect(world(right.end)).toEqual(point);
    expect(() => stack.evaluate(0, 0, () => right.root.setScale(1, 0.986, 1))).toThrow(/Thigh.*0.986/);
    expect(right.root.scale.y).toBe(0.986);
    expect(pelvis.position.length).toBe(0);
    right.root.setScale(1);

    for (const scale of [0, -1]) {
      owner.setScale(scale, 1, 1);
      expect(evaluate).toThrow(/positive uniform/);
    }
  });

  it('fades a lone goal once and ignores inactive targets without carrying stale shifts', () => {
    const { left, right, hand, pelvis, evaluate } = rig();
    right.weight = 0;
    hand.weight = 0;
    hand.target.x = Number.NaN;

    for (const weight of [1, 0.5, 0.01, 0, 1]) {
      left.weight = weight;
      evaluate();
      expect(pelvis.position.y).toBeCloseTo(-0.2 * weight, 10);
    }
  });

  it('keeps the sampled bend branch across near-coincident goals in either direction', () => {
    const pelvis = new Node3D();
    const g = leg(pelvis, 0);
    const solver = new MultiLimbIk3D(pelvis, [{ ...g, maxBend: 2.1 }], { maxShift: 0.1 });
    const stack = new PoseModifierStack3D(solver.joints, [{ stage: 'pose', modifier: solver }]);

    for (const y of [-1e-8, 0, 1e-8]) {
      g.target.y = y;
      stack.evaluate(0, 0, idle);
      expect(pelvis.position.y).toBeCloseTo(0.1, 10);
      expect(world(g.middle).z).toBeGreaterThan(0);
    }
  });

  it('keeps writes on the bound joints if an input record is reused', () => {
    const pelvis = new Node3D();
    const goal = { ...leg(pelvis, 0), worldRotation: new Quaternion().setFromEuler(1) };
    const other = leg(pelvis, 1);
    const solver = new MultiLimbIk3D(pelvis, [goal], { maxShift: 0 });
    Object.assign(goal, other);
    solver.apply(0);
    expect(other.end.rotation.clone()).toEqual(new Quaternion());
    expect(other.middle.rotation.clone()).toEqual(new Quaternion());
  });

  it('accepts a binding supplied through class accessors', () => {
    const pelvis = new Node3D();
    const g = leg(pelvis, 0);

    class Goal implements LimbGoal3D {
      public get root() {
        return g.root;
      }

      public get middle() {
        return g.middle;
      }

      public get end() {
        return g.end;
      }

      public get target() {
        return g.target;
      }
    }

    const solver = new MultiLimbIk3D(pelvis, [new Goal()], { maxShift: 0.4 });
    solver.apply(0);
    expect(solver.residual).toBeLessThan(1e-8);
  });
});
