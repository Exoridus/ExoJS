import { Time } from '@codexo/exojs';
import { AnimationController, AnimationSystem } from '@codexo/exojs/animation';
import { describe, expect, test } from 'vitest';

import { createSpatialAnimationController } from '#animation/3d/createSpatialAnimationController';
import { type SpatialAnimationChannel, SpatialAnimationClip } from '#animation/3d/SpatialAnimationClip';
import { SpatialModelAnimationTarget } from '#animation/3d/SpatialModelAnimationTarget';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { Node3D } from '#rendering/3d/Node3D';

const channel = (
  path: SpatialAnimationChannel['path'],
  times: number[],
  values: number[],
  itemSize: number,
  interpolation: SpatialAnimationChannel['interpolation'] = 'LINEAR',
  nodeIndex = 0,
): SpatialAnimationChannel => ({ nodeIndex, path, times, values, itemSize, interpolation });
const rotation = (radians: number): number[] => [0, 0, Math.sin(radians / 2), Math.cos(radians / 2)];

describe('imported spatial clips use the native animation runtime', () => {
  test('STEP and LINEAR sample exact keys, independent ranges, and preserve unanimated properties', () => {
    const node = new Node3D().setPosition(2, 3, 4).setScale(2, 3, 4);
    const morph = new MorphWeights3D(2, [0.2, 0.4]);
    const clip = new SpatialAnimationClip({
      channels: [channel('translation', [1, 2], [4, 5, 6, 8, 9, 10], 3, 'STEP'), channel('weights', [0, 2], [0, 1, 1, 0], 2)],
    });
    const controller = new AnimationController({
      target: new SpatialModelAnimationTarget([node], new Map([[0, morph]])),
      states: { move: clip },
    });
    controller.update(0);
    expect([node.position.x, node.position.y, node.position.z]).toEqual([4, 5, 6]);
    expect(Array.from(morph.values)).toEqual([0, 1]);
    node.scale.set(7, 8, 9);
    node.rotation.setFromAxisAngle({ x: 1, y: 0, z: 0 }, 0.3);
    controller.seek(1.999).evaluate();
    expect([node.position.x, node.position.y, node.position.z]).toEqual([4, 5, 6]);
    expect(morph.values[0]).toBeCloseTo(0.9995, 6);
    expect(node.scale.x).toBe(7);
    expect(node.rotation.x).toBeCloseTo(Math.sin(0.15), 12);
    controller.seek(2).evaluate();
    expect([node.position.x, node.position.y, node.position.z]).toEqual([8, 9, 10]);
    expect(Array.from(morph.values)).toEqual([1, 0]);
    controller.destroy();
    node.destroy();
    morph.destroy();
  });

  test('cubic TRS and flattened morph keys scale in/out tangents by segment seconds', () => {
    const node = new Node3D();
    const morph = new MorphWeights3D(2);
    const clip = new SpatialAnimationClip({
      channels: [
        channel('translation', [1, 3], [0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0], 3, 'CUBICSPLINE'),
        channel('weights', [1, 3], [0, 0, 0, 1, 2, -2, 0, 0, 1, 0, 0, 0], 2, 'CUBICSPLINE'),
      ],
    });
    const controller = new AnimationController({
      target: new SpatialModelAnimationTarget([node], new Map([[0, morph]])),
      states: { curve: clip },
    });
    controller.update(0);
    expect(node.position.x).toBe(0);
    expect(Array.from(morph.values)).toEqual([0, 1]);
    controller.seek(2).evaluate();
    // At u=.5: h00=h01=.5, h10=.125, h11=-.125; a two-second outgoing tangent contributes .25*tangent.
    expect(node.position.x).toBe(2);
    expect(Array.from(morph.values)).toEqual([1, 0]);
    controller.seek(3).evaluate();
    expect(node.position.x).toBe(2);
    expect(Array.from(morph.values)).toEqual([1, 0]);
    controller.destroy();
    node.destroy();
    morph.destroy();
  });

  test('LINEAR quaternion sampling takes the short arc and cubic quaternion tangents retain their authored signs', () => {
    const node = new Node3D();
    const linear = new SpatialAnimationClip({
      channels: [channel('rotation', [0, 2], [...rotation((170 * Math.PI) / 180), ...rotation((-170 * Math.PI) / 180)], 4)],
    });
    const cubic = new SpatialAnimationClip({
      channels: [
        channel('rotation', [0, 2], [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0.5, 0.25, 0, 0, 0.6, -0.8, 0, 0, 0, 0], 4, 'CUBICSPLINE'),
      ],
    });
    const controller = new AnimationController({ target: new SpatialModelAnimationTarget([node]), states: { linear, cubic } });
    controller.update(1);
    expect(Math.abs(node.rotation.z)).toBeCloseTo(1, 12);
    expect(node.rotation.w).toBeCloseTo(0, 12);
    controller.play('cubic');
    controller.seek(1).evaluate();
    // Authoring has a negative key dot product. Cubic interpolation must not flip it or its derivatives.
    // Direct Hermite at u=.5 gives z=.3+.25-.125=.425, w=.5-.4-.0625=.0375 before normalization.
    const length = Math.hypot(0.425, 0.0375);
    expect(Math.abs(node.rotation.z)).toBeCloseTo(0.425 / length, 12);
    expect(Math.abs(node.rotation.w)).toBeCloseTo(0.0375 / length, 12);
    expect(Math.hypot(node.rotation.x, node.rotation.y, node.rotation.z, node.rotation.w)).toBeCloseTo(1, 14);
    controller.destroy();
    node.destroy();
  });

  test('shared clips and source snapshots create independent native controller playback and weights', () => {
    const times = [0, 2];
    const values = [0, 0, 0, 8, 0, 0];
    const clip = new SpatialAnimationClip({ channels: [channel('translation', times, values, 3), channel('weights', [0, 2], [0, 1], 1)] });
    times[1] = 100;
    values[3] = 100;
    const a = new Node3D();
    const b = new Node3D();
    const ma = new MorphWeights3D(1);
    const mb = new MorphWeights3D(1);
    const ca = new AnimationController({ target: new SpatialModelAnimationTarget([a], new Map([[0, ma]])), states: { move: clip } });
    const cb = new AnimationController({ target: new SpatialModelAnimationTarget([b], new Map([[0, mb]])), states: { move: clip } });
    ca.update(0.5);
    cb.update(1.5);
    expect(a.position.x).toBe(2);
    expect(b.position.x).toBe(6);
    expect(ma.values[0]).toBe(0.25);
    expect(mb.values[0]).toBe(0.75);
    ca.paused = true;
    ca.update(1);
    cb.update(0.5);
    expect(a.position.x).toBe(2);
    expect(b.position.x).toBe(8);
    ca.destroy();
    cb.destroy();
    a.destroy();
    b.destroy();
    ma.destroy();
    mb.destroy();
  });

  test('native override crossfades, whole-node masks, and fixed-clock events finalize model poses once', () => {
    const root = new Node3D();
    const hand = new Node3D('hand');
    const attachment = new Node3D().setPosition(1, 0, 0);
    root.addChild(hand);
    hand.addChild(attachment);
    const left = new SpatialAnimationClip({
      duration: 2,
      channels: [channel('rotation', [0], rotation((170 * Math.PI) / 180), 4, 'LINEAR', 1)],
    });
    const right = new SpatialAnimationClip({
      duration: 2,
      channels: [channel('rotation', [0], rotation((-170 * Math.PI) / 180), 4, 'LINEAR', 1)],
      events: [{ time: 0.4, name: 'grip' }],
    });
    const offset = new SpatialAnimationClip({
      duration: 2,
      channels: [channel('translation', [0], [100, 0, 0], 3), channel('translation', [0], [3, 0, 0], 3, 'LINEAR', 1)],
    });
    const target = new SpatialModelAnimationTarget([root, hand], new Map(), 'fixed');
    const controller = new AnimationController({
      target,
      states: { left, right },
      layers: { upper: { states: { offset }, initial: 'offset', mask: ['nodes/1/translation'] } },
    });
    const system = new AnimationSystem();
    const observed: number[] = [];
    controller.onEvent.add(() => {
      observed.push(attachment.getWorldMatrix().elements[12]!);
    });
    system.add(controller);
    system.preFrame(Time.seconds(0));
    system.fixedUpdate(Time.seconds(0));
    expect(root.position.x).toBe(0);
    expect(hand.position.x).toBe(3);
    controller.play('right', { fade: 1 });
    system.preFrame(Time.seconds(0.5));
    expect(observed).toHaveLength(0);
    system.fixedUpdate(Time.seconds(0.5));
    expect(Math.abs(hand.rotation.z)).toBeCloseTo(1, 12);
    expect(Math.abs(hand.rotation.w)).toBeCloseTo(0, 12);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toBeCloseTo(2, 12);
    controller.destroy();
    system.destroy();
    target.destroy();
    root.destroy();
  });

  test.each([1, -1])('a complete turn blends against rest quaternion sign %s without cancellation', restSign => {
    const node = new Node3D();
    node.rotation.set(0, 0, 0, restSign);
    const target = new SpatialModelAnimationTarget([node]);
    const spin = new SpatialAnimationClip({
      channels: [channel('rotation', [0, 1, 2], [0, 0, 0, restSign, 0, 0, restSign, 0, 0, 0, 0, -restSign], 4)],
    });
    const controller = createSpatialAnimationController({ target, states: { spin } });

    try {
      controller.evaluate();
      controller.seek(1).evaluate();
      controller.seek(1.5).evaluate();
      controller.seek(2).evaluate();
      expect(Math.abs(node.rotation.w)).toBeCloseTo(1, 12);
      controller.setLayerWeight('base', 0.5);
      expect(() => controller.update(0.01)).not.toThrow();
      expect(Math.abs(node.rotation.w)).toBeCloseTo(1, 12);
      controller.setLayerWeight('base', 1).update(0.01);
      controller.setLayerWeight('base', 0, 1);
      controller.update(0.5);
      expect(Math.abs(node.rotation.w)).toBeCloseTo(1, 12);
      controller.update(0.5);
      expect(Math.abs(node.rotation.w)).toBeCloseTo(1, 12);
    } finally {
      controller.destroy();
      target.destroy();
      node.destroy();
    }
  });

  test('partial quaternion layers and their crossfades use the current normalized orientation below', () => {
    const node = new Node3D();
    const target = new SpatialModelAnimationTarget([node]);
    const hold = (degrees: number): SpatialAnimationClip =>
      new SpatialAnimationClip({ duration: 2, channels: [channel('rotation', [0], rotation((degrees * Math.PI) / 180), 4)] });
    const controller = createSpatialAnimationController({
      target,
      states: { base: hold(170) },
      layers: {
        turn: { states: { right: hold(-170), left: hold(170) }, initial: 'right', weight: 0.5 },
        settle: { states: { rest: hold(0) }, initial: 'rest', weight: 0.25 },
      },
    });

    try {
      controller.evaluate();
      // The first two layers meet at 180 degrees; the third blends that unit
      // quaternion with identity. Using the unnormalized middle result would
      // change the configured 3:1 ratio.
      expect(node.rotation.z).toBeCloseTo(3 / Math.sqrt(10), 12);
      expect(node.rotation.w).toBeCloseTo(1 / Math.sqrt(10), 12);
      controller.play('left', { fade: 1 });
      controller.update(0.5);
      // Independent normalized blend of the normalized 175-degree lower result and identity.
      const z = 0.75 * Math.sin((175 * Math.PI) / 360);
      const w = 0.75 * Math.cos((175 * Math.PI) / 360) + 0.25;
      expect(node.rotation.z).toBeCloseTo(z / Math.hypot(z, w), 12);
      expect(node.rotation.w).toBeCloseTo(w / Math.hypot(z, w), 12);
    } finally {
      controller.destroy();
      target.destroy();
      node.destroy();
    }
  });

  test('invalid animation payloads fail explicitly and destroyed targets cannot receive animation', () => {
    expect(() => new SpatialAnimationClip({ channels: [channel('translation', [0, 0], [0, 0, 0, 1, 1, 1], 3)] })).toThrow('increasing');
    expect(() => new SpatialAnimationClip({ channels: [channel('rotation', [0], [0, 0, 0, 0], 4)] })).toThrow('nonzero');
    expect(
      () => new SpatialAnimationClip({ channels: [channel('translation', [0], new Array<number>(9).fill(0), 3, 'CUBICSPLINE')] }),
    ).toThrow('two keys');
    expect(() => new SpatialAnimationClip({ channels: [channel('weights', [0, 1], [1, 2, 3], 2)] })).toThrow('output count');
    expect(
      () => new SpatialAnimationClip({ channels: [channel('scale', [0], [1, 1, 1], 3), channel('scale', [1], [2, 2, 2], 3)] }),
    ).toThrow('twice');
    const node = new Node3D();
    const target = new SpatialModelAnimationTarget([node]);
    const clip = new SpatialAnimationClip({ channels: [channel('translation', [0], [1, 2, 3], 3)] });
    const controller = new AnimationController({ target, states: { move: clip } });
    controller.update(0);
    node.destroy();
    expect(() => controller.evaluate()).toThrow('destroyed');
    controller.destroy();
    target.destroy();
  });

  test('the native-controller factory rejects unsupported quaternion layer contracts before playback', () => {
    const node = new Node3D();
    const target = new SpatialModelAnimationTarget([node]);
    const spin = new SpatialAnimationClip({ channels: [channel('rotation', [0], rotation(0.5), 4)] });
    expect(() => createSpatialAnimationController({ target, states: { spin }, blend: 'additive' })).toThrow('Additive quaternion');
    expect(() => createSpatialAnimationController({ target, states: { spin }, mask: ['nodes/0/rotation/x'] })).toThrow('same weight');
    expect(() => createSpatialAnimationController({ target, states: { spin }, mask: path => (path.endsWith('/w') ? 0.5 : 1) })).toThrow(
      'same weight',
    );
    const move = new SpatialAnimationClip({ channels: [channel('translation', [0], [1, 2, 3], 3)] });
    const controller = createSpatialAnimationController({
      target,
      states: { spin },
      layers: { offset: { states: { move }, initial: 'move', blend: 'additive', mask: ['nodes/0/translation'] } },
    });
    controller.update(0);
    expect(controller).toBeInstanceOf(AnimationController);
    expect(node.position.x).toBe(1);
    expect(node.rotation.z).toBeCloseTo(Math.sin(0.25), 12);
    controller.destroy();
    target.destroy();
    node.destroy();
  });
});
