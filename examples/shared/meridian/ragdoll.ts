// Articulated body that takes over a figure, from the table of its cast entry.
import { CapsuleShape3D, ConeTwistJoint3D, PhysicsBody3D, type PhysicsWorld3D, RevoluteJoint3D } from '@codexo/exojs/physics/3d';

import { LAYER, type RagdollPartSpec } from './cast.js';
import type { Character } from './character.js';
import { clamp, type Joints, Q, V, wrap } from './pose.js';
import type { Quat, Vec3 } from './types.js';

interface Part extends RagdollPartSpec {
  body: PhysicsBody3D;
  align: Quat;
  offset: Vec3;
  at: Vec3;
  q: Quat;
  /** Direction of the bone in the frame of its joint. */
  bone: Vec3;
  /** Direction of the bone in the rest pose. */
  restBone: Vec3;
}

const vec = (a: Vec3) => ({ x: a[0], y: a[1], z: a[2] }),
  rotation = (q: Quat) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
const arr = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z],
  quat = (q: { x: number; y: number; z: number; w: number }): Quat => [q.x, q.y, q.z, q.w];

/** Swing limit about the centre direction, widened where needed to hold the pose the figure falls from. */
const cone = (
  swing: number | [number, number, number, number],
  centre: Vec3,
  bone: Vec3,
  front: Vec3,
  out: Vec3,
  axis: (v: Vec3) => { x: number; y: number; z: number },
) => {
  const z = V.dot(centre, bone),
    opening = Math.acos(clamp(z, -1, 1)) + 0.05;

  if (typeof swing === 'number') {
    return Math.min(Math.PI, Math.max(swing, opening));
  }

  const ahead = V.unit(V.sub(front, V.mul(centre, V.dot(front, centre)))),
    side = V.cross(centre, ahead),
    [fore, back, outer, inner] = swing,
    outwards = V.dot(side, out) > 0,
    limits = { positive: fore, negative: back, sidePositive: outwards ? outer : inner, sideNegative: outwards ? inner : outer };

  if (z <= 0.1) {
    return Math.min(Math.PI, Math.max(fore, back, outer, inner, opening));
  }

  const x = V.dot(ahead, bone),
    y = V.dot(side, bone),
    reach =
      Math.hypot(x / Math.tan(x < 0 ? limits.negative : limits.positive), y / Math.tan(y < 0 ? limits.sideNegative : limits.sidePositive)) /
      z;

  if (reach > 0.95) {
    for (const key of ['positive', 'negative', 'sidePositive', 'sideNegative'] as const) {
      limits[key] = Math.atan((Math.tan(limits[key]) * reach) / 0.95);
    }
  }

  return { direction: axis(ahead), ...limits };
};

export class Ragdoll {
  /** Reads the rest pose, which the limits refer to, and then builds bodies and joints for the current pose. */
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

    const flat = (v: Vec3): Vec3 => V.unit([v[0], 0, v[2]]),
      toes = (s: string): Vec3 => V.sub(j.position(`ball_${s}`), j.position(`foot_${s}`)),
      // Which way the figure faces and where its left is, from the rest pose.
      front = flat(V.add(toes('l'), toes('r'))),
      left = flat(V.sub(j.position('thigh_l'), j.position('thigh_r')));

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

      return { ...d, body, align, offset, at: a, q, bone: V.unit(local), restBone: V.unit(V.sub(b, a)) };
    });
    this.byJoint = new Map(this.parts.map(p => [p.joint, p]));
    const place = (part: Part, at: Vec3, q: Quat): void =>
      part.body.teleport(vec(V.add(at, Q.rot(q, part.offset))), rotation(Q.mul(q, part.align)));

    // Parents come before their children in the table. A joint is made with the parent in its current pose and the child in
    // the pose the limits are measured from, so the figure is within them the moment the bodies take over.
    for (const p of this.parts) {
      if (!p.parent) {
        continue;
      }

      const q = this.byJoint.get(p.parent)!,
        P = now.get(q.joint)!,
        C = now.get(p.joint)!,
        carry = Q.mul(P.q, Q.inv(q.q)),
        bone = Q.rot(C.q, p.bone);
      place(q, P.p, P.q);
      const local = (part: Part, point: Vec3) => vec(Q.rot(Q.inv(quat(part.body.rotation)), V.sub(point, arr(part.body.position)))),
        axis = (v: Vec3) => vec(Q.rot(Q.inv(quat(q.body.rotation)), v)),
        anchors = () => ({ a: q.body, b: p.body, anchorA: local(q, C.p), anchorB: local(p, C.p) });

      if (p.hinge) {
        const along = Q.rot(P.q, q.bone),
          folds = p.fold ? V.cross(q.restBone, V.mul(front, p.fold)) : V.cross(q.restBone, p.restBone),
          usual = Q.rot(carry, V.unit(folds)),
          normal = V.unit(V.sub(usual, V.mul(along, V.dot(usual, along)))),
          cross = V.cross(along, bone),
          // A bent joint keeps the bend plane of this very pose, or the hinge would move the figure as it takes over. The
          // anatomy only says whether that bend counts forwards or backwards. Near straight, the plane of the pose is
          // mostly noise, and a joint hinged in it would fold sideways.
          n = V.dot(along, bone) < 0.95 ? V.mul(V.unit(cross), V.dot(V.unit(cross), normal) < -0.5 ? -1 : 1) : normal,
          bend = Math.atan2(V.dot(cross, n), V.dot(along, bone));
        place(p, C.p, Q.mul(Q.between(bone, along), C.q));
        this.joints.push(
          physics.addJoint(
            new RevoluteJoint3D({
              ...anchors(),
              axis: axis(n),
              min: Math.min(p.hinge[0], bend - 0.02),
              max: Math.max(p.hinge[1], bend + 0.02),
            }),
          ),
        );

        continue;
      }

      const out = p.joint.endsWith('_r') ? V.mul(left, -1) : left,
        towards = (v: Vec3, to: Vec3, angle: number): Vec3 => (angle ? Q.rot(Q.axis(V.unit(V.cross(v, to)), angle), v) : v),
        [forward, sideways] = p.aim ?? [0, 0],
        centre = Q.rot(carry, towards(towards(p.restBone, front, forward), out, sideways)),
        rest = Q.mul(carry, p.q),
        frame = Q.mul(Q.between(Q.rot(rest, p.bone), centre), rest);
      const d = Q.mul(Q.mul(Q.inv(Q.between(centre, bone)), C.q), Q.inv(frame)),
        twisted = wrap(2 * Math.atan2(V.dot([d[0], d[1], d[2]], centre), d[3]));
      place(p, C.p, frame);
      this.joints.push(
        physics.addJoint(
          new ConeTwistJoint3D({
            ...anchors(),
            axis: axis(centre),
            swing: cone(p.swing!, centre, bone, Q.rot(carry, front), Q.rot(carry, out), axis),
            min: Math.max(-Math.PI, Math.min(-p.twist!, twisted - 0.1)),
            max: Math.min(Math.PI, Math.max(p.twist!, twisted + 0.1)),
          }),
        ),
      );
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
