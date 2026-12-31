import {
  createSpatialAnimationController,
  LimbAnchor3D,
  PoseModifierStack3D,
  SpatialAnimationClip,
  SpatialModelAnimationTarget,
  TwoBoneIk3D,
} from '@codexo/exojs/animation';
import { Quaternion, Vector3 } from '@codexo/exojs/math';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const window = { slot: 'grip', begin: 0, hold: 0.2, release: 0.8, end: 1 };

const setup = () => {
  const parent = new Node3D();
  const a = new Node3D(),
    b = new Node3D().setPosition(1, 0, 0),
    c = new Node3D().setPosition(1, 0, 0);
  parent.addChild(a);
  a.addChild(b);
  b.addChild(c);
  const solver = new TwoBoneIk3D(a, b, c);
  const anchor = new LimbAnchor3D('grip', solver, [window]);
  const stack = new PoseModifierStack3D([a, b, c], [{ stage: 'contact', modifier: anchor }]);

  return { a, b, c, parent, anchor, solver, stack };
};

const idle = () => undefined;

describe('authored contacts', () => {
  it('pins a copied world point through ordinary masked layer samples and seeks', () => {
    const { parent, a, b, c, anchor, stack } = setup();
    const point = v(1, 1);
    anchor.bind({ point, pole: v(0, 0, 1), endRotation: new Quaternion().setFromEuler(1) });
    point.x = 8;
    const clip = new SpatialAnimationClip({
      loop: true,
      channels: [{ nodeIndex: 0, path: 'translation', itemSize: 3, times: [0, 1], values: [0, 0, 0, 0.2, 0, 0] }],
    });
    const ctrl = createSpatialAnimationController({
      target: new SpatialModelAnimationTarget([a]),
      states: { base: clip },
      layers: { upper: { initial: 'raise', states: { raise: clip }, mask: ['nodes/0'], weight: 0.4 } },
    });
    const sample = () => ctrl.evaluate();
    ctrl.evaluate();

    for (const time of [0.2, 0.4, 0.8, 0.36, 0.36]) {
      parent.position.x = time * 0.5;
      ctrl.seek(time).seek(time, 'upper');
      stack.evaluate(time, 0, sample);
      expect(anchor.residual).toBeLessThan(1e-8);
      expect(c.rotation.y).toBeCloseTo(Math.sin(0.5));
      expect(a.position.x).toBeCloseTo(time * 0.2);
    }

    stack.evaluate(0.1, 0, sample);
    const q = b.rotation.clone();

    for (let i = 0; i < 100; i++) {
      stack.evaluate(0.1, 0, sample);
    }

    expect(anchor.influence).toBeCloseTo(0.5);
    expect(b.rotation.clone()).toEqual(q);
    stack.evaluate(0.9, 0, sample);
    expect(anchor.influence).toBeCloseTo(0.5);
    stack.evaluate(0, 0, sample);
    expect(b.rotation.w).toBe(1);
    expect(c.rotation.w).toBe(1);
    expect(anchor.residual).toBeNull();
  });
  it('returns to the same contact and FK positions across native loop wraps', () => {
    const { parent, anchor, stack, c } = setup();
    const clip = new SpatialAnimationClip({
      loop: true,
      channels: [{ nodeIndex: 0, path: 'translation', itemSize: 3, times: [0, 0.5, 1], values: [0, 0, 0, 0.4, 0, 0, 0, 0, 0] }],
    });
    const ctrl = createSpatialAnimationController({ target: new SpatialModelAnimationTarget([parent]), states: { clip } });
    anchor.bind({ point: v(1, 1) });
    const baseline: Vector3[] = [];
    let drift = 0;

    for (let i = 0; i < 640; i++) {
      const j = (i + 1) % 64;
      stack.evaluate(j / 64, 1 / 64, () => ctrl.update(1 / 64));
      const point = c.transform.toWorld(v(), v());

      if (i < 64) {
        baseline[j] = point;
      }

      drift = Math.max(drift, point.distanceTo(baseline[j]!));
    }

    expect(ctrl.info()?.loops).toBe(10);
    expect(drift).toBeLessThan(1e-10);
  });
  it('follows a moving local frame and retires a destroyed anchor', () => {
    const { stack, anchor, c } = setup();
    const frame = new Node3D();
    anchor.bind({ frame, point: v(0.5) });

    for (let i = 0; i < 60; i++) {
      frame.setPosition(i / 120, 0.5, 0).setRotationEuler(i / 60);
      stack.evaluate(0.5, 1 / 60, idle);
      expect(c.transform.toWorld(v(), v()).distanceTo(frame.transform.toWorld(v(0.5), v()))).toBeLessThan(1e-8);
    }

    frame.destroy();
    stack.evaluate(0.5, 0, idle);
    expect(anchor.influence).toBe(0);
    expect(c.transform.toWorld(v(), v()).x).toBe(2);
    anchor.bind({ point: v(5), minBend: Math.PI / 2 });
    stack.evaluate(0.5, 0, idle);
    expect(anchor.residual).toBeCloseTo(5 - Math.SQRT2);
  });
  it('orders passes, rolls back failures and restarts inertia from the published result', () => {
    const joint = new Node3D();
    const pass = (n: number) => ({
      apply: (_: number, w: number) => {
        joint.position.x = joint.position.x * 10 + n * w;
      },
    });
    const stack = new PoseModifierStack3D(
      [joint],
      [
        { stage: 'finish', modifier: pass(4) },
        { stage: 'pose', modifier: pass(1) },
        { stage: 'contact', modifier: pass(6), weight: 0.5 },
        { stage: 'pose', modifier: pass(2) },
      ],
    );
    stack.evaluate(0, 0, idle);
    expect(joint.position.x).toBe(1234);
    stack.reset();
    expect(joint.position.x).toBe(0);
    const blend = new PoseModifierStack3D([joint], []);
    const next = () => joint.setPosition(2, 0, 0).setRotationEuler(1);
    blend.evaluate(0, 0, idle);
    blend.evaluate(0.1, 0.1, () => joint.setPosition(0.1, 0, 0));
    blend.transition(0.4);
    blend.evaluate(0, 0, next);
    expect(joint.position.x).toBe(0.1);
    blend.evaluate(0.1, 0.1, next);
    const x = joint.position.x,
      y = joint.rotation.y;
    expect(x).toBeGreaterThan(0.4);
    expect(x).toBeLessThan(1);
    blend.transition(0.2);
    blend.evaluate(0, 0, () => joint.setPosition(-1, 0, 0));
    expect(joint.position.x).toBeCloseTo(x);
    expect(joint.rotation.y).toBeCloseTo(y);
    blend.evaluate(0.2, 0.2, next);
    expect(joint.position.x).toBe(2);
    expect(() => blend.evaluate(0, 0, () => blend.reset())).toThrow();
    expect(joint.position.x).toBe(2);
  });
  it('rejects invalid windows, times, points and weights', () => {
    const { anchor, solver, stack, a } = setup();
    expect(() => new LimbAnchor3D('grip', solver, [window, window])).toThrow();
    expect(() => new LimbAnchor3D('grip', solver, [{ ...window, hold: NaN }])).toThrow();
    expect(() => anchor.bind({ point: v(Infinity) })).toThrow();
    expect(() => anchor.apply(0, -1)).toThrow();
    expect(() => stack.evaluate(NaN, 0, idle)).toThrow();
    expect(() => new PoseModifierStack3D([a, a], [])).toThrow();
  });
});
