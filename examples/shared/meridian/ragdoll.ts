// Articulated body that takes over a figure, from the table of its cast entry.
import { CapsuleShape3D, ConeTwistJoint3D, PhysicsBody3D, type PhysicsWorld3D, RevoluteJoint3D } from '@codexo/exojs/physics/3d';

import { LAYER, type RagdollPartSpec } from './cast.js';
import type { Character } from './character.js';
import { type Joints, Q, V } from './pose.js';
import type { Quat, Vec3 } from './types.js';

interface Part extends RagdollPartSpec {
  body: PhysicsBody3D;
  align: Quat;
  offset: Vec3;
  at: Vec3;
  q: Quat;
}

const vec = (a: Vec3) => ({ x: a[0], y: a[1], z: a[2] }),
  rotation = (q: Quat) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
const arr = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z],
  quat = (q: { x: number; y: number; z: number; w: number }): Quat => [q.x, q.y, q.z, q.w];

export class Ragdoll {
  /** Builds the joints in the rest pose, whose limits they are relative to, and then moves the bodies into the current pose. */
  readonly figure: Character;
  readonly physics: PhysicsWorld3D;
  readonly joints: Array<ReturnType<PhysicsWorld3D['addJoint']>>;
  readonly saved: Map<string, Quat>;
  readonly parts: Part[];
  readonly byJoint: Map<string, Part>;
  still = 0;
  floor?: number;
  private world?: Map<string, Quat>;

  constructor(
    figure: Character,
    physics: PhysicsWorld3D,
    velocity: Vec3 = [0, 0, 0],
    push: { joint?: string; impulse: Vec3 } | null = null,
  ) {
    const j = figure.joints,
      now = new Map(
        [...figure.nodes.keys()]
          .filter(n => !/lod/.test(n))
          .map((n): [string, { p: Vec3; q: Quat }] => [n, { p: j.position(n), q: j.rotation(n) }]),
      );
    this.figure = figure;
    this.physics = physics;
    this.joints = [];
    this.saved = new Map([...j.rest].map(([n]): [string, Quat] => [n, j.local(n)]));
    const pelvis = j.node('pelvis').position.clone();

    if (!figure.restPelvis) {
      throw new Error('A ragdoll needs the rest position of the pelvis.');
    }

    j.node('pelvis').position.set(...figure.restPelvis);

    for (const [n, q] of j.rest) {
      if (!/lod|eyes|eye_shade/.test(n)) {
        j.setLocal(n, q);
      }
    }

    this.parts = figure.info.ragdoll.map((d): Part => {
      const a = j.position(d.joint),
        q = j.rotation(d.joint),
        b = d.to ? j.position(d.to) : V.add(a, Q.rot(q, d.tip!)),
        local = Q.rot(Q.inv(q), V.sub(b, a)),
        l = V.len(local);
      // Capsules point along Y, so the body frame turns the bone direction onto it.
      const align = Q.between([0, 1, 0], V.unit(local)),
        offset = V.mul(local, 0.5);
      const body = physics.add(
        new PhysicsBody3D({
          shape: new CapsuleShape3D(d.r, Math.max(0.01, l / 2 - d.r * 0.6)),
          mass: d.mass,
          position: vec(V.add(a, Q.rot(q, offset))),
          rotation: rotation(Q.mul(q, align)),
          layer: LAYER.ragdoll,
          mask: LAYER.scene | LAYER.crate,
          friction: 0.7,
          linearDamping: 0.08,
          angularDamping: 1.2,
        }),
      );

      return { ...d, body, align, offset, at: a, q };
    });
    this.byJoint = new Map(this.parts.map(p => [p.joint, p]));

    for (const p of this.parts) {
      if (!p.parent) {
        continue;
      }

      const q = this.byJoint.get(p.parent)!,
        local = (part: Part, point: Vec3) => vec(Q.rot(Q.inv(quat(part.body.rotation)), V.sub(point, arr(part.body.position)))),
        axis = (v: Vec3) => vec(Q.rot(Q.inv(quat(q.body.rotation)), v));
      // Limits are symmetric about the pose in which a joint is made, so hips and spine are made bent forward.
      const lean = p.lean ? Q.axis([1, 0, 0], p.lean) : null,
        rest: [Vec3, Quat] = [arr(p.body.position), quat(p.body.rotation)];

      if (lean) {
        p.body.teleport(vec(V.add(p.at, Q.rot(lean, V.sub(rest[0], p.at)))), rotation(Q.mul(lean, rest[1])));
      }

      const anchors = { a: q.body, b: p.body, anchorA: local(q, p.at), anchorB: local(p, p.at) };
      this.joints.push(
        physics.addJoint(
          p.hinge
            ? new RevoluteJoint3D({ ...anchors, axis: axis(Q.rot(p.q, [1, 0, 0])), min: p.hinge[0], max: p.hinge[1] })
            : new ConeTwistJoint3D({
                ...anchors,
                axis: axis(Q.rot(Q.mul(lean ?? [0, 0, 0, 1], Q.mul(p.q, p.align)), [0, 1, 0])),
                swing: p.swing!,
                min: -p.twist!,
                max: p.twist!,
              }),
        ),
      );

      if (lean) {
        p.body.teleport(vec(rest[0]), rotation(rest[1]));
      }
    }

    for (const p of this.parts) {
      const n = now.get(p.joint)!;
      p.body.teleport(vec(V.add(n.p, Q.rot(n.q, p.offset))), rotation(Q.mul(n.q, p.align)));
      p.body.setVelocity(vec(velocity));
    }

    if (push) {
      this.byJoint.get(push.joint ?? 'spine_03')!.body.applyImpulse(vec(push.impulse));
    }

    j.node('pelvis').position.set(pelvis.x, pelvis.y, pelvis.z);

    for (const [n, q] of this.saved) {
      if (!/lod|eyes|eye_shade/.test(n)) {
        j.setLocal(n, q);
      }
    }
  }

  /** Copies the bodies onto the joints. Joints between two parts share the difference. */
  apply(dt: number): void {
    const j = this.figure.joints,
      turn = (p: Part): Quat => Q.mul(quat(p.body.rotation), Q.inv(p.align)),
      root = this.figure.root;
    const P = this.byJoint.get('pelvis')!,
      q = turn(P),
      at = V.sub(arr(P.body.position), Q.rot(q, P.offset));
    root.setPosition(at[0], this.floor ?? root.position.y, at[2]);
    const pr = j.parentRotation('pelvis'),
      pp = j.node('pelvis').parent!.getWorldMatrix().elements,
      local = Q.rot(Q.inv(pr), V.sub(at, [pp[12], pp[13], pp[14]]));
    j.node('pelvis').position.set(...local);
    j.setRotation('pelvis', q);

    const share = (names: string[], a: Part, b: Part): void => {
      const d = names.length + 1;
      names.forEach((n, i) => {
        if (j.has(n)) {
          j.setRotation(n, Q.mul(Q.mix(restDelta(a), restDelta(b), (i + 1) / d), restWorld(j, n)));
        }
      });
    };

    const restDelta = (part: Part): Quat => Q.mul(turn(part), Q.inv(part.q)),
      restWorld = (joints: Joints, n: string): Quat => {
        this.world ??= new Map();
        let known = this.world.get(n);

        if (!known) {
          let o: Joints['root'] | null = joints.node(n),
            w: Quat = [0, 0, 0, 1];

          for (; o && o !== root; o = o.parent) {
            w = Q.mul(joints.rest.get(o.name ?? '') ?? quat(o.rotation), w);
          }

          known = Q.mul(joints.nodeRotation(root), w);
          this.world.set(n, known);
        }

        return known;
      };

    const S = this.byJoint.get('spine_03')!;
    share(['spine_01', 'spine_02'], P, S);
    j.setRotation('spine_03', turn(S));
    const H = this.byJoint.get('head');

    if (H) {
      share(['neck_01'], S, H);
    }

    for (const p of this.parts) {
      if (!['pelvis', 'spine_03'].includes(p.joint)) {
        j.setRotation(p.joint, turn(p));
      }
    }

    const v = P.body.linearVelocity,
      w = S.body.linearVelocity;
    this.still = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) < 0.25 ? this.still + dt : 0;
  }

  dispose(): void {
    for (const x of this.joints) {
      if (!x.destroyed) {
        this.physics.removeJoint(x);
      }
    }

    for (const p of this.parts) {
      this.physics.remove(p.body);
    }
  }
}
