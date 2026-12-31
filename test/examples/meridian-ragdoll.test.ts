import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { expect, it } from 'vitest';

import { CAST } from '../../examples/shared/meridian/cast';
import type { Character } from '../../examples/shared/meridian/character';
import { Joints, Q, V } from '../../examples/shared/meridian/pose';
import { Ragdoll } from '../../examples/shared/meridian/ragdoll';
import type { Quat, Vec3 } from '../../examples/shared/meridian/types';

// Name, parent, rest position in the parent. Upper arms and thighs carry a half turn about their bone, so that
// the local axes of the joints below them point the other way than the figure's.
const SKELETON: Array<[string, string, Vec3, boolean?]> = [
  ['pelvis', '', [0, 1, 0]],
  ['spine_01', 'pelvis', [0, 0.12, 0]],
  ['spine_02', 'spine_01', [0, 0.12, 0]],
  ['spine_03', 'spine_02', [0, 0.12, 0]],
  ['neck_01', 'spine_03', [0, 0.18, 0]],
  ['head', 'neck_01', [0, 0.1, 0]],
  ...['l', 'r'].flatMap((s): Array<[string, string, Vec3, boolean?]> => {
    const x = s === 'l' ? 1 : -1;

    return [
      [`upperarm_${s}`, 'spine_03', [0.2 * x, 0.12, 0], true],
      [`lowerarm_${s}`, `upperarm_${s}`, [0, -0.28, 0]],
      [`hand_${s}`, `lowerarm_${s}`, [0, -0.26, 0]],
      [`thigh_${s}`, 'pelvis', [0.11 * x, -0.05, 0], true],
      [`calf_${s}`, `thigh_${s}`, [0, -0.43, 0]],
      [`foot_${s}`, `calf_${s}`, [0, -0.42, 0]],
      [`ball_${s}`, `foot_${s}`, [0, -0.06, -0.14]],
    ];
  }),
];

const figure = (): Character => {
  const root = new Node3D(),
    nodes = new Map<string, Node3D>();

  for (const [name, parent, at, turned] of SKELETON) {
    const node = new Node3D();
    node.name = name;
    node.position.set(...at);

    if (turned) {
      node.rotation.set(0, 1, 0, 0);
    }

    (nodes.get(parent) ?? root).addChild(node);
    nodes.set(name, node);
  }

  return { root, nodes, joints: new Joints(root, nodes), restPelvis: [0, 1, 0], info: CAST.explorer } as unknown as Character;
};

const quat = (q: { x: number; y: number; z: number; w: number }): Quat => [q.x, q.y, q.z, q.w];

it.each([
  ['straight', 0, 0],
  ['bent', 1.6, 1.3],
])('keeps knees and elbows on their natural side when falling from a %s pose', (_, knee, elbow) => {
  for (const push of [-60, 60]) {
    const world = new PhysicsWorld3D({ substeps: 8 });
    world.add(
      new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: { x: 8, y: 0.2, z: 8 } }, position: { x: 0, y: -0.2, z: 0 } }),
    );
    const posed = figure();

    for (const s of ['l', 'r']) {
      posed.joints.turn(`calf_${s}`, Q.axis([1, 0, 0], knee));
      posed.joints.turn(`lowerarm_${s}`, Q.axis([1, 0, 0], -elbow));
    }

    const ragdoll = new Ragdoll(posed, world, [0, 0, 0], { impulse: [0, 0, push] });
    let low = Infinity,
      high = -Infinity,
      neck = 0;

    for (let frame = 0; frame < 240; frame++) {
      world.step(1 / 60);

      const chest = ragdoll.byJoint.get('spine_03')!,
        head = ragdoll.byJoint.get('head')!,
        rest = Q.rot(Q.mul(Q.mul(quat(chest.body.rotation), Q.inv(chest.align)), Q.inv(chest.q)), head.restBone);
      neck = Math.max(neck, Math.acos(Math.min(1, V.dot(rest, Q.rot(quat(head.body.rotation), [0, 1, 0])))));

      for (const s of ['l', 'r']) {
        for (const [parent, child, sign] of [
          [`thigh_${s}`, `calf_${s}`, 1],
          [`upperarm_${s}`, `lowerarm_${s}`, -1],
        ] as const) {
          const upper = ragdoll.byJoint.get(parent)!,
            lower = ragdoll.byJoint.get(child)!,
            along = Q.rot(quat(upper.body.rotation), [0, 1, 0]),
            bone = Q.rot(quat(lower.body.rotation), [0, 1, 0]),
            // The side axis of the figure, carried by the upper bone.
            side = Q.rot(Q.mul(Q.mul(quat(upper.body.rotation), Q.inv(upper.align)), Q.inv(upper.q)), [sign, 0, 0]),
            bend = Math.atan2(V.dot(V.cross(along, bone), side), V.dot(along, bone));
          low = Math.min(low, bend);
          high = Math.max(high, bend);
        }
      }
    }

    expect(low).toBeGreaterThan(-0.15);
    expect(high).toBeLessThan(2.8);
    // The joints still give way under the fall, and the head stays within its cone.
    expect(high).toBeGreaterThan(1);
    expect(neck).toBeLessThan(1);
    ragdoll.dispose();
  }
});

it('takes over a knee bent out of its usual plane without moving it', () => {
  const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 }, substeps: 8 }),
    posed = figure();
  posed.joints.turn('calf_l', Q.axis([0, 0, 1], 1.4));
  const ragdoll = new Ragdoll(posed, world),
    before = ragdoll.parts.map(p => quat(p.body.rotation));

  for (let frame = 0; frame < 20; frame++) {
    world.step(1 / 60);
  }

  ragdoll.parts.forEach((p, i) => {
    expect(Math.abs(quat(p.body.rotation).reduce((sum, v, k) => sum + v * before[i][k], 0))).toBeGreaterThan(0.999);
  });
  ragdoll.dispose();
});

it('folds a nearly straight knee to the front or back, not along the slight tilt of the pose', () => {
  for (const push of [-60, 60]) {
    const world = new PhysicsWorld3D({ substeps: 8 });
    world.add(
      new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: { x: 8, y: 0.2, z: 8 } }, position: { x: 0, y: -0.2, z: 0 } }),
    );
    const posed = figure();
    posed.joints.turn('calf_l', Q.axis([0, 0, 1], 0.1));
    const ragdoll = new Ragdoll(posed, world, [0, 0, 0], { impulse: [0, 0, push] }),
      thigh = ragdoll.byJoint.get('thigh_l')!,
      calf = ragdoll.byJoint.get('calf_l')!;
    let sideways = 0;

    for (let frame = 0; frame < 240; frame++) {
      world.step(1 / 60);
      const side = Q.rot(Q.mul(Q.mul(quat(thigh.body.rotation), Q.inv(thigh.align)), Q.inv(thigh.q)), [1, 0, 0]);
      sideways = Math.max(sideways, Math.abs(V.dot(side, Q.rot(quat(calf.body.rotation), [0, 1, 0]))));
    }

    expect(sideways).toBeLessThan(0.3);
    ragdoll.dispose();
  }
});
